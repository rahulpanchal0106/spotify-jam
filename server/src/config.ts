import 'dotenv/config';
import path from 'node:path';

/** Read a positive number from env, falling back when unset/invalid. */
function num(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const PORT = num(process.env.PORT, 8080);
const HOST = process.env.HOST?.trim() || '0.0.0.0';

/**
 * Spotify permits plain `http://` redirect URIs only for loopback addresses,
 * so keeping the callback local means a rotating cloudflared quick-tunnel URL
 * never invalidates the Spotify app configuration.
 */
const REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI?.trim() || `http://127.0.0.1:${PORT}/auth/callback`;

export const config = {
  host: HOST,
  port: PORT,
  jamSecret: process.env.JAM_SECRET?.trim() ?? '',
  /** Metro's port, used to build the one-scan join deep link. */
  expoPort: num(process.env.EXPO_PORT, 8081),
  /** Address phones should dial; empty means "use the first LAN IPv4". */
  publicHost: process.env.JOIN_HOST?.trim() ?? '',
  /** Public origin for join links when running behind a tunnel (https). */
  joinOrigin: process.env.JOIN_ORIGIN?.trim() ?? '',
  /** Public origin for Metro when running behind a tunnel (https). */
  expoOrigin: process.env.EXPO_ORIGIN?.trim() ?? '',
  /** Written by tools/tunnel.mjs while the Cloudflare tunnels are up. */
  tunnelFile: path.resolve(process.cwd(), '.data', 'tunnel.json'),
  /** Custom URL scheme the release APK registers (app.json `scheme`). */
  appScheme: process.env.APP_SCHEME?.trim() || 'spotifyjam',
  /** Android application id, needed for `intent://` links from a browser. */
  appPackage: process.env.APP_PACKAGE?.trim() || 'com.rahul.spotifyjam',
  /** Release APK served at /app.apk when present (drop it in .data/app.apk). */
  apkFile: path.resolve(process.cwd(), '.data', 'app.apk'),
  pollIntervalMs: num(process.env.POLL_INTERVAL_MS, 2000),
  /** Where the OAuth tokens are cached between restarts. */
  dataDir: path.resolve(process.cwd(), process.env.DATA_DIR?.trim() || '.data'),
  audio: {
    /**
     * `loopback` records whatever Windows is playing on the default playback
     * device, so the Host hears Spotify normally and no virtual cable, device
     * name or "Listen to this device" step is involved. `device` is the old
     * DirectShow path, used with a virtual cable (VB-CABLE).
     */
    capture: (process.env.AUDIO_SOURCE?.trim().toLowerCase() === 'device'
      ? 'device'
      : 'loopback') as 'loopback' | 'device',
    /** DirectShow capture device, only used when capture is `device`. */
    device: process.env.AUDIO_DEVICE_NAME?.trim() ?? '',
    ffmpegPath: process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
    bitrate: process.env.STREAM_BITRATE?.trim() || '160k',
  },
  spotify: {
    clientId: process.env.SPOTIFY_CLIENT_ID?.trim() ?? '',
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET?.trim() ?? '',
    redirectUri: REDIRECT_URI,
    defaultDeviceId: process.env.SPOTIFY_DEVICE_ID?.trim() || undefined,
  },
} as const;

/** Scopes the relay needs: read playback state and remote-control playback. */
export const SPOTIFY_SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
] as const;

export function spotifyConfigured(): boolean {
  return Boolean(config.spotify.clientId && config.spotify.clientSecret);
}

/**
 * The setup wizard saves credentials after boot. These mutators keep the single
 * loaded `config` object in sync so login works immediately, no restart needed.
 */
export function applySpotifyCredentials(clientId: string, clientSecret: string): void {
  const spotify = config.spotify as unknown as { clientId: string; clientSecret: string };
  spotify.clientId = clientId;
  spotify.clientSecret = clientSecret;
}

export function applyJamSecret(secret: string): void {
  (config as unknown as { jamSecret: string }).jamSecret = secret;
}
