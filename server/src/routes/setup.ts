import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { applyJamSecret, applySpotifyCredentials, config, spotifyConfigured } from '../config';
import { setEnvValues } from '../lib/envFile';
import { safeEqual } from '../lib/secret';
import type { SpotifyClient } from '../lib/spotify';
import type { AudioRelay } from '../stream';

/**
 * The setup wizard can write Spotify credentials and re-link the Host account,
 * so it must never be reachable by a guest who holds the tunnel URL. A random
 * token is generated on boot (or supplied via SETUP_TOKEN by start.ps1) and is
 * only ever printed to the laptop's console / opened by the launcher.
 */
const SETUP_TOKEN = process.env.SETUP_TOKEN?.trim() || randomBytes(12).toString('hex');

export function setupToken(): string {
  return SETUP_TOKEN;
}

/** Generate and persist JAM_SECRET on first run so the server is usable at once. */
export function ensureJamSecret(): void {
  if (config.jamSecret) return;
  const secret = randomBytes(24).toString('hex');
  try {
    setEnvValues({ JAM_SECRET: secret });
  } catch {
    /* .env may be read-only; the runtime secret still works for this session */
  }
  applyJamSecret(secret);
}

function tokenOk(req: Request): boolean {
  const header = req.get('x-setup-token');
  const query = typeof req.query.token === 'string' ? req.query.token : '';
  const provided = header ?? query;
  return Boolean(provided) && safeEqual(provided, SETUP_TOKEN);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function renderPage(spotify: SpotifyClient, relay: AudioRelay): string {
  const configured = spotifyConfigured();
  const authenticated = spotify.isAuthenticated;
  const stream = relay.status();
  const redirectUri = escapeHtml(config.spotify.redirectUri);
  const clientId = escapeHtml(config.spotify.clientId);

  const done = authenticated;

  const successBlock = `
<div class="step done">
  <p class="big">&#10003;</p>
  <p><strong>Spotify account connected.</strong></p>
  <p>The relay is ready. ${stream.running ? 'Audio capture is live.' : 'Audio starts when a phone opens the stream.'}</p>
  <p>You can close this tab. Start a track in Spotify Desktop and share the join link from the console.</p>
</div>
<div class="step">
  <h2>Status</h2>
  <p class="pill"><span class="dot ok"></span> Spotify connected</p>
  <p class="pill"><span class="dot ${stream.running ? 'ok' : 'warn'}"></span> Audio capture ${stream.running ? 'running' : 'idle'} (${escapeHtml(stream.source)}, ${escapeHtml(stream.bitrate)})</p>
</div>`;

  const wizardBlock = `
<div class="step">
  <h2><span class="n">1</span> Create a Spotify app</h2>
  <p>Open <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">developer.spotify.com/dashboard</a>, create an app, and add this exact Redirect URI:</p>
  <p><code id="redirect">${redirectUri}</code></p>
  <div class="row"><button class="ghost" type="button" id="copy">Copy redirect URI</button></div>
  <details><summary>Where do I get the Client ID and Secret?</summary>
    <p>In the app's <strong>Settings</strong> page: copy <strong>Client ID</strong> and <strong>Client Secret</strong>.</p>
  </details>
</div>

<div class="step">
  <h2><span class="n">2</span> Paste your credentials</h2>
  <label for="clientId">Client ID</label>
  <input id="clientId" autocomplete="off" spellcheck="false" value="${clientId}" placeholder="e.g. 4f0a..." />
  <label for="clientSecret">Client Secret</label>
  <input id="clientSecret" type="password" autocomplete="off" spellcheck="false" placeholder="********" />
  <div class="row">
    <button id="save" type="button" disabled>Save credentials</button>
    <span class="pill"><span class="dot ${configured ? 'ok' : 'warn'}"></span> ${configured ? 'Credentials saved' : 'Not saved yet'}</span>
  </div>
  <div class="msg" id="msg"></div>
</div>

<div class="step">
  <h2><span class="n">3</span> Log in to Spotify</h2>
  <p>Approve the consent screen with the Spotify account that plays music on this laptop. Premium is only needed to skip, queue and control playback from the app &mdash; audio relays either way.</p>
  <div class="row"><button id="login" type="button" ${configured ? '' : 'disabled'}>Log in to Spotify</button></div>
</div>

<div class="step">
  <h2>Status</h2>
  <p class="pill"><span class="dot ${configured ? 'ok' : 'warn'}"></span> Spotify credentials ${configured ? 'set' : 'missing'}</p>
  <p class="pill"><span class="dot ${authenticated ? 'ok' : 'warn'}"></span> ${authenticated ? 'Account connected' : 'Not logged in yet'}</p>
  <p class="pill"><span class="dot ${stream.running ? 'ok' : ''}"></span> Audio capture ${stream.running ? 'running' : 'idle'}</p>
</div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Spotify Jam - Host setup</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:#121212;color:#fff;
       font:15px/1.55 -apple-system,"Segoe UI",Roboto,sans-serif;padding:32px}
  main{max-width:640px;margin:0 auto}
  h1{font-size:1.7rem;margin:0 0 .25rem;color:#1db954}
  .sub{color:#b3b3b3;margin:0 0 1.5rem}
  .step{background:#181818;border:1px solid #282828;border-radius:12px;padding:18px 20px;margin:0 0 16px}
  .step h2{font-size:1.05rem;margin:0 0 .6rem;display:flex;align-items:center;gap:10px}
  .n{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:50%;
     background:#1db954;color:#000;font-weight:700;font-size:.85rem}
  p{margin:.4rem 0;color:#c9c9c9}
  code{background:#000;border:1px solid #2a2a2a;padding:.2rem .4rem;border-radius:6px;
       font-size:.85em;word-break:break-all}
  a{color:#1db954}
  label{display:block;font-size:.8rem;text-transform:uppercase;letter-spacing:.04em;color:#9a9a9a;margin:.7rem 0 .25rem}
  input{width:100%;padding:10px 12px;border-radius:8px;border:1px solid #333;background:#0f0f0f;color:#fff;font:inherit}
  button{cursor:pointer;border:0;border-radius:999px;padding:11px 22px;font:inherit;font-weight:700;background:#1db954;color:#000}
  button:disabled{opacity:.5;cursor:default}
  button.ghost{background:transparent;border:1px solid #444;color:#fff;font-weight:600}
  .row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}
  .pill{display:inline-flex;align-items:center;gap:7px;font-size:.82rem;color:#9a9a9a;margin-right:16px}
  .dot{width:9px;height:9px;border-radius:50%;background:#555}
  .dot.ok{background:#1db954}.dot.warn{background:#f5c451}
  .msg{margin-top:12px;font-size:.9rem;min-height:1.2em}
  .msg.err{color:#ff6b6b}.msg.ok{color:#1db954}
  .done{text-align:center;padding:8px 0}
  .done .big{font-size:2.4rem;color:#1db954;margin:0}
  details{margin-top:10px;color:#9a9a9a}
  summary{cursor:pointer}
</style></head>
<body><main>
<h1>${done ? 'You are all set' : 'Set up the Spotify Jam host'}</h1>
<p class="sub">This page runs on your laptop only. Guests never see it.</p>
${done ? successBlock : wizardBlock}
<p class="sub" style="margin-top:22px;font-size:.8rem">Setup link is per-session: keep this tab on the laptop. Restarting the server prints a new one.</p>
</main>
<script>
  var token = new URLSearchParams(location.search).get('token') || '';
  function api(path) { return path + '?token=' + encodeURIComponent(token); }
  function $(id) { return document.getElementById(id); }

  var copy = $('copy');
  if (copy) copy.onclick = async function () {
    try { await navigator.clipboard.writeText($('redirect').textContent); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Select it and copy'; }
  };

  var save = $('save');
  var msg = $('msg');
  var idEl = $('clientId');
  var secretEl = $('clientSecret');
  function sync() { if (save) save.disabled = !(idEl.value.trim() && secretEl.value.trim()); }
  if (idEl) { idEl.oninput = sync; secretEl.oninput = sync; sync(); }

  if (save) save.onclick = async function () {
    save.disabled = true; msg.className = 'msg'; msg.textContent = 'Saving...';
    try {
      var res = await fetch(api('/setup/credentials'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: idEl.value.trim(), clientSecret: secretEl.value.trim() })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      msg.className = 'msg ok'; msg.textContent = 'Saved. Reloading...';
      setTimeout(function () { location.reload(); }, 600);
    } catch (err) {
      msg.className = 'msg err'; msg.textContent = err.message || 'Could not save';
      save.disabled = false;
    }
  };

  var login = $('login');
  if (login) login.onclick = function () { location.href = api('/setup/login'); };
</script>
</body></html>`;
}

export function setupRouter(spotify: SpotifyClient, relay: AudioRelay): Router {
  const router = Router();

  const deny = (res: Response) => {
    res
      .status(403)
      .type('text/plain')
      .send('Setup is only available from the laptop. Open the setup link printed in the server console.');
  };

  router.get('/', (req, res) => {
    if (!tokenOk(req)) {
      deny(res);
      return;
    }
    ensureJamSecret();
    res.type('html').send(renderPage(spotify, relay));
  });

  router.get('/status', (req, res) => {
    if (!tokenOk(req)) {
      deny(res);
      return;
    }
    res.json({
      configured: spotifyConfigured(),
      authenticated: spotify.isAuthenticated,
      stream: relay.status(),
    });
  });

  router.post('/credentials', (req, res) => {
    if (!tokenOk(req)) {
      deny(res);
      return;
    }
    const body = (req.body ?? {}) as { clientId?: unknown; clientSecret?: unknown };
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    if (!clientId || !clientSecret) {
      res.status(400).json({ error: 'Both Client ID and Client Secret are required.' });
      return;
    }
    try {
      setEnvValues({ SPOTIFY_CLIENT_ID: clientId, SPOTIFY_CLIENT_SECRET: clientSecret });
    } catch (err) {
      res.status(500).json({
        error: `Could not write server/.env: ${err instanceof Error ? err.message : 'unknown error'}`,
      });
      return;
    }
    applySpotifyCredentials(clientId, clientSecret);
    res.json({ ok: true, configured: true });
  });

  router.get('/login', (req, res) => {
    if (!tokenOk(req)) {
      deny(res);
      return;
    }
    ensureJamSecret();
    res.redirect(`/auth/login?key=${encodeURIComponent(config.jamSecret)}`);
  });

  return router;
}
