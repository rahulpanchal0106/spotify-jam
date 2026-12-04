import { existsSync } from 'node:fs';
import { Router } from 'express';
import { config } from '../config';
import { joinLinks } from '../lib/join';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * A single page the Host can share. It is intentionally public on the LAN: the
 * only thing it reveals is the jam secret, which is the point of the link.
 *
 * The primary button is an Android `intent://` URL, which Chrome hands straight
 * to the installed APK; the plain custom-scheme link is shown as a fallback.
 */
export function joinRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const links = joinLinks();
    const installBlock = existsSync(config.apkFile)
      ? `<a class="button install" href="/app.apk">1. Install the app (APK)</a>
  <p class="hint">Android will ask to allow installs from this source once. Then tap the green button below.</p>`
      : '';
    const expoCard = links.expoUrl
      ? `<div class="card">
    <div class="label">Developing in Expo Go?</div>
    <code>${escapeHtml(links.expoUrl)}</code>
  </div>`
      : '';

    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Join the Jam</title>
<style>
  :root { color-scheme: dark; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #0b0b0d; color: #f2f2f4;
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 24px;
  }
  main { width: 100%; max-width: 420px; }
  h1 { font-size: 26px; margin: 0 0 6px; letter-spacing: -0.02em; }
  p { margin: 0 0 18px; color: #a8a8b3; }
  a.button {
    display: block; text-align: center; text-decoration: none; font-weight: 600;
    background: #1ed760; color: #06120a; padding: 16px; border-radius: 999px;
  }
  a.button.install { background: #2a2a31; color: #f2f2f4; margin-bottom: 10px; }
  .hint { font-size: 13px; margin: 0 0 14px; }
  .card { background: #131316; border: 1px solid #26262c; border-radius: 16px; padding: 18px; margin-top: 16px; }
  .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #7c7c88; margin-bottom: 6px; }
  code { display: block; background: #0b0b0d; border: 1px solid #26262c; border-radius: 10px;
    padding: 12px; font-size: 13px; word-break: break-all; color: #d7d7de; }
  ol { margin: 0; padding-left: 20px; color: #a8a8b3; }
  li { margin-bottom: 8px; }
</style>
</head>
<body>
<main>
  <h1>Join the Jam</h1>
  <p>This page carries everything the app needs — no addresses or secrets to type.</p>

  ${installBlock}
  <a class="button" href="${escapeHtml(links.intentUrl)}">Open the Jam app</a>

  <div class="card">
    <ol>
      <li>Tap the green button. Android hands it straight to the Jam app.</li>
      <li>The app joins this jam automatically — no address, no secret.</li>
      <li>Nothing happens? The app is not installed yet — install it, then tap again.</li>
    </ol>
  </div>

  <div class="card">
    <div class="label">App link (paste into Chrome's address bar if the button fails)</div>
    <code>${escapeHtml(links.appUrl)}</code>
  </div>
${expoCard}
  <div class="card">
    <div class="label">Secret, in case the app asks</div>
    <code>${escapeHtml(links.secret)}</code>
  </div>
</main>
</body>
</html>`);
  });

  return router;
}
