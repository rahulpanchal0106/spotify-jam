import fs from 'node:fs';
import os from 'node:os';
import { config } from '../config';

/** First non-loopback IPv4 address, i.e. the one the phone can reach. */
export function lanAddress(): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

/** The host a guest phone should use, even when the server binds 0.0.0.0. */
export function sharedHost(): string {
  if (config.publicHost) return config.publicHost;
  if (config.host === '0.0.0.0' || config.host === '::') return lanAddress();
  return config.host;
}

interface TunnelInfo {
  apiOrigin?: string;
  expoOrigin?: string;
}

export interface PublicOrigins {
  api: string;
  expo: string;
  /** True when a Cloudflare tunnel is substituting for the LAN address. */
  tunnel: boolean;
  /** True when Metro's origin comes from a tunnel/env rather than the LAN. */
  expoTunnel: boolean;
}

function cleanOrigin(value: unknown): string {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value.replace(/\/+$/, '') : '';
}

/**
 * `tools/tunnel.mjs` writes the two Cloudflare Quick Tunnel origins here while
 * it runs, so an already-started server picks them up without a restart.
 */
function readTunnelFile(): TunnelInfo {
  try {
    const parsed = JSON.parse(fs.readFileSync(config.tunnelFile, 'utf8')) as TunnelInfo & { updatedAt?: string };
    // A tunnel file left behind by a crashed tunnel run points at a dead origin.
    // Only trust one that has been refreshed recently (tunnel.mjs rewrites it).
    if (parsed.updatedAt) {
      const age = Date.now() - new Date(parsed.updatedAt).getTime();
      if (!Number.isFinite(age) || age > 2 * 60 * 1000) return {};
    }
    return { apiOrigin: cleanOrigin(parsed.apiOrigin), expoOrigin: cleanOrigin(parsed.expoOrigin) };
  } catch {
    return {};
  }
}

/** Resolves the public origins: env override, then tunnel file, then LAN. */
export function publicOrigins(): PublicOrigins {
  const tunnel = readTunnelFile();
  const apiOverride = cleanOrigin(config.joinOrigin) || tunnel.apiOrigin || '';
  const expoOverride = cleanOrigin(config.expoOrigin) || tunnel.expoOrigin || '';
  return {
    api: apiOverride || `http://${sharedHost()}:${config.port}`,
    expo: expoOverride || `http://${sharedHost()}:${config.expoPort}`,
    tunnel: Boolean(apiOverride),
    expoTunnel: Boolean(expoOverride),
  };
}

export interface JoinLinks {
  secret: string;
  origin: string;
  /** Open this in a browser on the phone (or share it). */
  joinUrl: string;
  /** Deep link for the installed release APK (`spotifyjam://join?…`). */
  appUrl: string;
  /** Same destination wrapped for Android browsers: `intent://…#Intent;…`. */
  intentUrl: string;
  /** Expo Go link, only meaningful while Metro is running (development). */
  expoUrl: string | null;
  /** True when the links point at a public tunnel rather than the LAN. */
  public: boolean;
}

/**
 * Every link carries the `JAM_SECRET`, so the guest never types anything: the
 * app reads the parameters out of the deep link and connects by itself.
 *
 * `appUrl` targets the installed release APK via its own scheme. `expoUrl` is
 * the Expo Go equivalent for development; over a Cloudflare tunnel Metro lives
 * on port 443, which Expo Go expects as a bare `exp://host` (no port).
 */
export function joinLinks(): JoinLinks {
  const origins = publicOrigins();
  const key = config.jamSecret;
  const query = `server=${encodeURIComponent(origins.api)}&key=${encodeURIComponent(key)}`;
  const expoHost = origins.expo.replace(/^https?:\/\//i, '');

  return {
    secret: key,
    origin: origins.api,
    joinUrl: `${origins.api}/join?key=${encodeURIComponent(key)}`,
    appUrl: `${config.appScheme}://join?${query}`,
    intentUrl: `intent://join?${query}#Intent;scheme=${config.appScheme};package=${config.appPackage};end`,
    expoUrl: origins.expoTunnel ? `exp://${expoHost}/--/join?${query}` : null,
    public: origins.tunnel,
  };
}
