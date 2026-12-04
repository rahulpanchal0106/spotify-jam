import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import qrcode from 'qrcode-terminal';
import { config, spotifyConfigured } from './config';
import { joinLinks, lanAddress } from './lib/join';
import { TokenStore } from './lib/tokens';
import { NotAuthenticatedError, SpotifyApiError, SpotifyClient } from './lib/spotify';
import { requireJamSecret } from './middleware/requireJamSecret';
import { apiRouter } from './routes/api';
import { authRouter } from './routes/auth';
import { joinRouter } from './routes/join';
import { ensureJamSecret, setupRouter, setupToken } from './routes/setup';
import { AudioRelay } from './stream';
import { attachJamSocket } from './ws';

async function main(): Promise<void> {
  // A normal install must not require hand-editing .env: mint the shared
  // secret on first boot if the file has none yet.
  ensureJamSecret();

  const tokenStore = new TokenStore(config.dataDir);
  const spotify = await new SpotifyClient(tokenStore).init();
  const relay = new AudioRelay();

  const app = express();
  app.disable('x-powered-by');
  // Track metadata and tokens must never be cached by a proxy or the phone.
  app.use((_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/', (_req, res) => {
    res.json({
      name: 'spotify-jam-relay',
      phase: 2,
      authenticated: spotify.isAuthenticated,
      endpoints: ['/setup', '/auth/login', '/api/*', '/ws', '/stream'],
    });
  });

  // Mounted under /auth so these routes are NOT behind the API secret;
  // /auth/login enforces the secret itself and /auth/callback is state-guarded.
  app.use('/auth', authRouter(spotify));
  // First-run wizard: create the Spotify app + paste credentials without
  // touching .env. Token-guarded so a tunnel guest can never reach it.
  app.use('/setup', setupRouter(spotify, relay));
  // Filled in once the socket exists; controls use it to push state instantly.
  let pushPlayerUpdate: () => void = () => undefined;
  app.use('/api', apiRouter(spotify, relay, () => pushPlayerUpdate()));

  // One link/QR that carries the address and the secret, so the app joins itself.
  app.use('/join', joinRouter());

  // Install link: serves the release APK when one has been dropped in .data/.
  app.get('/app.apk', (req, res) => {
    if (!existsSync(config.apkFile)) {
      res.status(404).json({ error: 'No APK uploaded yet (.data/app.apk).' });
      return;
    }
    res.download(config.apkFile, 'spotify-jam.apk');
  });

  // `?key=` works here too because native audio players cannot set headers.
  // /stream is kept as an alias that redirects to the HLS playlist so old
  // clients (and the join page) still land on playable audio.
  app.get('/stream', requireJamSecret, (req, res) => {
    const key = String(req.query.key ?? '');
    res.redirect(302, `/hls/playlist.m3u8${key ? `?key=${encodeURIComponent(key)}` : ''}`);
  });

  // HLS audio relay (Option B): playlist + segments served over HTTP so the
  // stream survives a Cloudflare quick tunnel and buffers stably on phones.
  app.get('/hls/playlist.m3u8', requireJamSecret, (req, res) => {
    void relay.ensureCapture().then(() => relay.handleFile(req, res, path.join(relay.hlsDir, 'playlist.m3u8'))).catch((err) => {
      if (!res.headersSent) res.status(503).json({ error: err instanceof Error ? err.message : 'Audio capture failed', code: 'STREAM_UNAVAILABLE' });
    });
  });
  // Segments are fetched by the media player, which cannot attach the jam secret
  // to those requests, so they are served without it (the playlist URL carries
  // the secret and is the only entry point).
  app.get('/hls/:name', (req, res) => {
    const name = path.basename(String(req.params.name));
    void relay.ensureCapture().then(() => relay.handleFile(req, res, path.join(relay.hlsDir, name))).catch((err) => {
      if (!res.headersSent) res.status(503).json({ error: err instanceof Error ? err.message : 'Audio capture failed', code: 'STREAM_UNAVAILABLE' });
    });
  });

  // Convenience alias: /api/auth-status is handy for the mobile setup screen.
  app.get('/auth/status', requireJamSecret, (_req, res) => {
    res.json({ authenticated: spotify.isAuthenticated });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof NotAuthenticatedError) {
      res.status(401).json({ error: err.message, code: 'NOT_AUTHENTICATED' });
      return;
    }
    if (err instanceof SpotifyApiError) {
      res.status(err.status === 400 ? 400 : err.status).json({ error: err.message, code: 'SPOTIFY_ERROR' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    console.error('[server] unhandled error:', err);
    res.status(500).json({ error: message });
  });

  const server = http.createServer(app);
  const socket = attachJamSocket(server, spotify);
  pushPlayerUpdate = socket.refresh;

  // tools/tunnel.mjs prints its own join links/QR and the next steps, so it sets
  // this to keep the console to one block instead of two overlapping banners.
  const quiet = process.env.JAM_QUIET === '1';

  server.listen(config.port, config.host, () => {
    const origin = `http://${config.host}:${config.port}`;
    if (quiet) {
      console.log(`[server] listening on ${origin} (message log suppressed by the tunnel)`);
      return;
    }
    const key = config.jamSecret || '<JAM_SECRET>';
    const links = joinLinks();
    console.log('');
    console.log('  Spotify Jam relay — Phase 2');
    console.log('  ---------------------------');
    console.log(`  API      ${origin}/api`);
    console.log(`  Socket   ws://${config.host}:${config.port}/ws`);
    console.log(`  Stream   ${origin}/stream?key=${key}`);
    console.log(`  Login    ${origin}/auth/login?key=${key}`);
    console.log(`  Join     ${links.joinUrl}`);
    console.log(`  App      ${links.appUrl}`);
    if (!spotify.isAuthenticated) {
      console.log(`  Setup    ${origin}/setup?token=${setupToken()}`);
    }
    if (links.public) console.log(`  Tunnel   internet guests use ${links.origin}`);
    console.log(
      `  Audio    ${config.audio.capture === 'loopback' ? 'WASAPI loopback of the default playback device' : `DirectShow device "${config.audio.device}"`}`,
    );
    console.log('');

    if (config.jamSecret) {
      // The QR opens the join page, which then hands off to the installed app.
      console.log('  Scan with the phone camera — the join page opens the app for you:');
      console.log('');
      qrcode.generate(links.joinUrl, { small: true }, (qr: string) => console.log(qr));
    }

    if ((config.host === '0.0.0.0' || config.host === '::') && !config.publicHost) {
      console.log(`  Guest phone URL: http://${lanAddress()}:${config.port}`);
      console.log('');
    }

    if (!config.jamSecret) {
      console.warn('  ! JAM_SECRET is empty — every request will be rejected.');
      console.warn('    Copy server/.env.example to server/.env and set it.');
    }
    if (config.audio.capture === 'device' && !config.audio.device) {
      console.warn('  ! AUDIO_SOURCE=device but AUDIO_DEVICE_NAME is empty — /stream will fail.');
    }
    if (quiet) return;
    if (!spotifyConfigured()) {
      console.warn('  ! SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are missing.');
    } else if (!spotify.isAuthenticated) {
      console.warn(`  ! No Host token yet. Open ${origin}/auth/login?key=${key}`);
    } else {
      console.log(`  Host Spotify account: connected (tokens in ${tokenStore.location})`);
    }
  });

  const shutdown = (signal: string) => {
    console.log(`\n[server] ${signal} received, shutting down…`);
    socket.dispose();
    relay.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
