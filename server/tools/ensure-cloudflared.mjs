import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const cloudflaredBin = path.join(here, windows ? 'cloudflared.exe' : 'cloudflared');

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const get = (u) => {
      https.get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          get(new URL(res.headers.location, u).href);
          return;
        }
        if (res.statusCode !== 200) {
          file.close();
          try { fs.unlinkSync(dest); } catch { /* ignore */ }
          reject(new Error(`cloudflared download failed: HTTP ${res.statusCode}`));
          return;
        }
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      }).on('error', (err) => {
        file.close();
        try { fs.unlinkSync(dest); } catch { /* ignore */ }
        reject(err);
      });
    };
    get(url);
  });
}

export async function ensureCloudflared() {
  if (fs.existsSync(cloudflaredBin)) return cloudflaredBin;

  if (!windows) {
    throw new Error(
      'cloudflared not found. Install it first: macOS `brew install cloudflared`, ' +
        'Debian/Ubuntu `sudo apt install cloudflared` (or download from ' +
        'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).',
    );
  }

  const url =
    'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
  console.log('[tunnel] cloudflared not found, downloading it (one-time, ~30 MB)…');
  fs.mkdirSync(here, { recursive: true });
  await downloadFile(url, cloudflaredBin);
  console.log('[tunnel] cloudflared downloaded to', cloudflaredBin);
  return cloudflaredBin;
}

// Allow `node tools/ensure-cloudflared.mjs` to be run on its own (postinstall).
if (process.argv[1] && process.argv[1].endsWith('ensure-cloudflared.mjs')) {
  try {
    await ensureCloudflared();
  } catch (err) {
    console.error('[tunnel]', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
