import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { config, spotifyConfigured } from '../config';
import { requireJamSecret } from '../middleware/requireJamSecret';
import type { SpotifyClient } from '../lib/spotify';

const STATE_TTL_MS = 10 * 60 * 1000;
/** One-time OAuth `state` values, kept in memory only. */
const pendingStates = new Map<string, number>();

function pruneStates(): void {
  const now = Date.now();
  for (const [state, expiresAt] of pendingStates) {
    if (expiresAt <= now) pendingStates.delete(state);
  }
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center;
         font:16px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif;
         background:#121212; color:#fff; padding:24px; }
  main { max-width: 560px; }
  h1 { font-size: 1.6rem; margin: 0 0 .5rem; color:#1db954; }
  p { color:#b3b3b3; margin:.4rem 0; }
  code { background:#1e1e1e; padding:.15rem .35rem; border-radius:4px; color:#fff; }
</style></head>
<body><main><h1>${title}</h1>${body}</main></body></html>`;
}

export function authRouter(spotify: SpotifyClient): Router {
  const router = Router();

  // Protected so a stranger who guesses the tunnel URL cannot re-link the
  // Host's Spotify account to their own. Open it with ?key=<JAM_SECRET>.
  router.get('/login', requireJamSecret, (_req, res) => {
    if (!spotifyConfigured()) {
      res.status(500).json({
        error: 'Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in server/.env first.',
      });
      return;
    }

    pruneStates();
    const state = randomBytes(24).toString('hex');
    pendingStates.set(state, Date.now() + STATE_TTL_MS);

    res.redirect(spotify.buildAuthorizeUrl(state));
  });

  // Spotify redirects the browser here (no custom headers possible), so the
  // one-time `state` value is what authenticates this leg of the flow.
  router.get('/callback', async (req, res) => {
    const error = typeof req.query.error === 'string' ? req.query.error : undefined;
    const code = typeof req.query.code === 'string' ? req.query.code : undefined;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;

    if (error) {
      res.status(400).send(
        page(
          'Spotify login cancelled',
          `<p>Spotify returned: <code>${error}</code></p><p>Restart the login from the laptop.</p>`,
        ),
      );
      return;
    }

    if (!code || !state) {
      res.status(400).send(page('Login failed', '<p>Missing <code>code</code> or <code>state</code>.</p>'));
      return;
    }

    const expiresAt = pendingStates.get(state);
    pendingStates.delete(state);
    if (!expiresAt || expiresAt <= Date.now()) {
      res.status(400).send(
        page(
          'Login link expired',
          '<p>Start again from <code>http://127.0.0.1:' + config.port + '/auth/login?key=…</code></p>',
        ),
      );
      return;
    }

    try {
      await spotify.exchangeCode(code);
      res.send(
        page(
          'Host account connected',
          `<p>The relay can now read and control playback on the Host's Spotify account.</p>
           <p>You can close this tab and return to the jam app.</p>`,
        ),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      console.error('[auth] token exchange failed:', message);
      res.status(502).send(page('Could not finish login', `<p><code>${message}</code></p>`));
    }
  });

  return router;
}
