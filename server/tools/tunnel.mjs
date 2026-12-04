#!/usr/bin/env node
/**
 * One command that puts the jam on the internet with Cloudflare Quick Tunnels.
 *
 *   cd server && npm run tunnel
 *
 * It brings up, in order:
 *   1. a quick tunnel for Metro (8081) — its URL must exist *before* Metro starts,
 *      because Expo bakes it into the app URL via EXPO_PACKAGER_PROXY_URL;
 *   2. Metro on Node 22, advertising that tunnel URL;
 *   3. the API server on 8080 (reused if already running) and a quick tunnel for it;
 *   4. `.data/tunnel.json`, which the server reads so /join and the QR point at the
 *      public URLs instead of the LAN IP.
 *
 * URLs change every run (that is how quick tunnels work), so scan the QR each time.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const qrcode = require('qrcode-terminal');
const { ensureCloudflared } = await import('./ensure-cloudflared.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '..');
const repoRoot = path.resolve(serverDir, '..');
const mobileDir = path.join(repoRoot, 'mobile');
const dataDir = path.join(serverDir, '.data');
const tunnelFile = path.join(dataDir, 'tunnel.json');

// The join link needs the same JAM_SECRET the server loads from server/.env.
require('dotenv').config({ path: path.join(serverDir, '.env') });

const windows = process.platform === 'win32';
const cloudflaredBin = path.join(here, windows ? 'cloudflared.exe' : 'cloudflared');
// server/.env leaves PORT/HOST blank, so treat an empty value as "unset".
function portFromEnv(value, fallback) {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 ? port : fallback;
}

const API_PORT = portFromEnv(process.env.PORT, 8080);
const METRO_PORT = portFromEnv(process.env.METRO_PORT, 8081);
// --api-only: the guest runs the release APK, so Metro is not needed at all.
const API_ONLY = process.argv.includes('--api-only');
const APP_SCHEME = process.env.APP_SCHEME || 'spotifyjam';
// Always bind all interfaces here: cloudflared reaches 127.0.0.1 anyway, and the
// LAN join link keeps working while the tunnel is up.
const API_HOST = '0.0.0.0';

const children = [];
let shuttingDown = false;
let tunnelHeartbeat = null;
// Only set when this run starts the server, so its /setup wizard link is known.
let setupTokenForRun = null;

function log(...args) {
  console.log('[tunnel]', ...args);
}

function pipeWithPrefix(child, prefix) {
  const forward = (stream, out) => {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) out.write(`${prefix} ${line}\n`);
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function waitForHttp(url, timeoutMs, wantText) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      const text = await response.text();
      if (response.ok && (!wantText || text.includes(wantText))) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

/** Highest installed Node 22+ (nvm4w layout), so Metro never runs on Node 20. */
function findNode22() {
  if (process.env.EXPO_NODE && fs.existsSync(process.env.EXPO_NODE)) return process.env.EXPO_NODE;

  if (windows) {
    const nvmRoot = path.join(process.env.LOCALAPPDATA ?? '', 'nvm');
    try {
      // Expo 58 supports 22 and 24; prefer those over newer majors like 25.
      const versions = fs
        .readdirSync(nvmRoot)
        .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
        .map((name) => ({ name, major: Number(name.slice(1).split('.')[0]) }))
        .filter((entry) => entry.major >= 22)
        .sort((a, b) => {
          const supported = (major) => (major === 22 || major === 24 ? 1 : 0);
          const diff = supported(b.major) - supported(a.major);
          return diff !== 0 ? diff : b.name.localeCompare(a.name, undefined, { numeric: true });
        });
      for (const entry of versions) {
        const exe = path.join(nvmRoot, entry.name, 'node.exe');
        if (fs.existsSync(exe)) return exe;
      }
    } catch {
      /* no nvm, fall through */
    }
  }

  if (Number(process.versions.node.split('.')[0]) >= 22) return process.execPath;
  throw new Error(
    'Metro needs Node 22+ (Expo 58). Install Node 22 (nvm install 22) or set EXPO_NODE to its node binary.',
  );
}

function startCloudflared(port, name) {
  if (!fs.existsSync(cloudflaredBin)) {
    throw new Error(`cloudflared not found at ${cloudflaredBin}`);
  }

  const logFile = path.join(dataDir, `cloudflared-${name}.log`);
  fs.writeFileSync(logFile, '');

  const child = spawn(
    cloudflaredBin,
    ['tunnel', '--url', `http://localhost:${port}`, '--no-autoupdate', '--logfile', logFile, '--loglevel', 'info'],
    { stdio: 'ignore', windowsHide: true },
  );
  children.push(child);

  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      let text = '';
      try {
        text = fs.readFileSync(logFile, 'utf8');
      } catch {
        /* log not written yet */
      }
      const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (match) {
        clearInterval(timer);
        resolve(match[0]);
        return;
      }
      if (Date.now() - started > 45_000) {
        clearInterval(timer);
        reject(new Error(`cloudflared (${name}) never reported a URL — see ${logFile}`));
      }
    }, 400);

    child.on('exit', (code) => {
      clearInterval(timer);
      reject(new Error(`cloudflared (${name}) exited with code ${code} — see ${logFile}`));
    });
  });
}

async function startMetro(expoOrigin) {
  const cli = path.join(mobileDir, 'node_modules', 'expo', 'bin', 'cli');
  if (!fs.existsSync(cli)) throw new Error(`Expo CLI not found at ${cli} — run npm install in mobile/`);

  const node = findNode22();

  const child = spawn(node, [cli, 'start', '--lan', '--port', String(METRO_PORT)], {
    cwd: mobileDir,
    env: {
      ...process.env,
      // Freebuff injects a loopback-forcing require hook; Metro must bind normally.
      NODE_OPTIONS: '',
      EXPO_PACKAGER_PROXY_URL: expoOrigin,
    },
    windowsHide: true,
  });
  children.push(child);
  pipeWithPrefix(child, '[metro]');

  const ready = await waitForHttp(`http://127.0.0.1:${METRO_PORT}/status`, 120_000, 'packager-status:running');
  if (!ready) throw new Error(`Metro did not report ready on port ${METRO_PORT}`);
}

async function startApiServer() {
  if (!(await portFree(API_PORT))) {
    log(`reusing the jam server already listening on ${API_PORT}`);
    return;
  }

  const entry = path.join(serverDir, 'dist', 'index.js');
  if (!fs.existsSync(entry)) throw new Error(`server build missing at ${entry} — run npm run build in server/`);

  setupTokenForRun = randomBytes(8).toString('hex');
  const child = spawn(process.execPath, [entry], {
    cwd: serverDir,
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      HOST: API_HOST,
      PORT: String(API_PORT),
      SETUP_TOKEN: setupTokenForRun,
      // This command prints the one banner and the QR, so keep the server quiet.
      JAM_QUIET: '1',
    },
    // server/.env is read by the child, but HOST above wins for HOST only.
    windowsHide: true,
  });
  children.push(child);
  pipeWithPrefix(child, '[server]');

  if (!(await waitForHttp(`http://127.0.0.1:${API_PORT}/`, 30_000))) {
    throw new Error('the jam server did not answer on port 8080');
  }
}

/** true = linked, false = not linked, null = could not ask the server. */
async function spotifyLinked(secret) {
  try {
    const response = await fetch(`http://127.0.0.1:${API_PORT}/api/health`, {
      headers: { 'x-jam-secret': secret },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return Boolean(body?.authenticated);
  } catch {
    return null;
  }
}

function writeTunnelFile(apiOrigin, expoOrigin) {
  fs.mkdirSync(dataDir, { recursive: true });
  const payload = { apiOrigin, updatedAt: new Date().toISOString() };
  if (expoOrigin) payload.expoOrigin = expoOrigin;
  fs.writeFileSync(tunnelFile, JSON.stringify(payload, null, 2));
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (tunnelHeartbeat) {
    clearInterval(tunnelHeartbeat);
    tunnelHeartbeat = null;
  }
  for (const child of children) {
    if (!child.pid || child.killed) continue;
    if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill();
  }
  try {
    fs.unlinkSync(tunnelFile);
  } catch {
    /* nothing to clean */
  }
  process.exit(code);
}

async function main() {
  if (!API_ONLY && !(await portFree(METRO_PORT))) {
    throw new Error(
      `Port ${METRO_PORT} is already in use. Stop the running Metro (Ctrl+C in that terminal) and run this again — ` +
        'Metro has to be started with the tunnel URL from the beginning. ' +
        'If the guest uses the release APK, run `npm run tunnel:apk` instead (no Metro needed).',
    );
  }

  fs.mkdirSync(dataDir, { recursive: true });
  try {
    fs.unlinkSync(tunnelFile);
  } catch {
    /* first run */
  }

  await ensureCloudflared();

  let expoOrigin = null;
  if (!API_ONLY) {
    expoOrigin = await startCloudflared(METRO_PORT, 'metro');
    await startMetro(expoOrigin);
  }

  const apiOrigin = await startCloudflared(API_PORT, 'api');

  // Written before the server boots so its own banner shows the public links.
  writeTunnelFile(apiOrigin, expoOrigin);
  // Keep the file fresh so a server started later can tell a live tunnel from a
  // stale one left behind by a crashed run.
  tunnelHeartbeat = setInterval(() => writeTunnelFile(apiOrigin, expoOrigin), 30_000);
  tunnelHeartbeat.unref();
  await startApiServer();

  const secret = process.env.JAM_SECRET ?? '';
  const query = `server=${encodeURIComponent(apiOrigin)}&key=${encodeURIComponent(secret)}`;
  const joinUrl = `${apiOrigin}/join?key=${encodeURIComponent(secret)}`;
  const shareUrl = expoOrigin ? `exp://${expoOrigin.replace(/^https?:\/\//, '')}/--/join?${query}` : `${APP_SCHEME}://join?${query}`;

  console.log('');
  console.log('  Jam is live on the internet');
  console.log('  ---------------------------');
  console.log(`  Guest link  ${joinUrl}`);
  console.log(`  App link    ${shareUrl}`);
  console.log('');
  qrcode.generate(API_ONLY ? joinUrl : shareUrl, { small: true }, (qr) => console.log(qr));

  // The Spotify login is the step people skip, so print it here rather than
  // pointing at a docs page they will never open.
  const loginUrl = `http://127.0.0.1:${API_PORT}/auth/login?key=${encodeURIComponent(secret)}`;
  const setupUrl = setupTokenForRun
    ? `http://127.0.0.1:${API_PORT}/setup?token=${setupTokenForRun}`
    : null;
  const linked = await spotifyLinked(secret);

  console.log('  Next steps');
  console.log('  ----------');
  if (linked === false) {
    console.log('  1. Link Spotify once, in a browser on this laptop:');
    console.log(`     ${loginUrl}`);
    if (setupUrl) console.log(`     No credentials yet? Wizard: ${setupUrl}`);
    console.log('     Until then every API call answers 401 NOT_AUTHENTICATED.');
  } else if (linked) {
    console.log('  1. Spotify is linked — press play in Spotify Desktop.');
  } else {
    console.log(`  1. Check the host login: ${loginUrl}`);
  }
  console.log(
    API_ONLY
      ? '  2. Guests scan the QR — the join page opens the installed app.'
      : '  2. Guests scan with Expo Go, or open the guest link.',
  );
  console.log('  3. Keep this terminal open for the whole jam; Ctrl+C closes the tunnels.');
  console.log('');
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

main().catch((err) => {
  console.error('[tunnel]', err instanceof Error ? err.message : err);
  shutdown(1);
});
