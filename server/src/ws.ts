import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from './config';
import { fetchNowPlaying, type NowPlayingState } from './lib/nowPlaying';
import { safeEqual } from './lib/secret';
import type { SpotifyClient } from './lib/spotify';

export type JamSocketMessage =
  | { type: 'hello'; authenticated: boolean; pollIntervalMs: number }
  | { type: 'now-playing'; data: NowPlayingState }
  | { type: 'status'; authenticated: boolean; message: string }
  | { type: 'error'; message: string };

interface AliveSocket extends WebSocket {
  isAlive?: boolean;
}

/**
 * Attaches the realtime channel at `/ws`.
 *
 * Clients authenticate with the `x-jam-secret` header (React Native can set
 * headers on WebSocket) or `?key=` as a fallback, then receive a
 * `now-playing` frame every POLL_INTERVAL_MS (default 2s).
 */
export interface JamSocketHandle {
  dispose(): void;
  /** Poll Spotify now instead of waiting for the next tick (after a control). */
  refresh(): void;
}

export function attachJamSocket(server: Server, spotify: SpotifyClient): JamSocketHandle {
  const wss = new WebSocketServer({ noServer: true });

  let lastState: NowPlayingState | null = null;
  let polling = false;

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    if (!config.jamSecret) {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
      return;
    }

    const header = req.headers['x-jam-secret'];
    const provided = (Array.isArray(header) ? header[0] : header) ?? url.searchParams.get('key') ?? '';
    if (!provided || !safeEqual(provided, config.jamSecret)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  function broadcast(message: JamSocketMessage): void {
    const payload = JSON.stringify(message);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    }
  }

  wss.on('connection', (socket) => {
    const ws = socket as AliveSocket;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    console.log(`[ws] client connected (${wss.clients.size} total)`);

    ws.send(
      JSON.stringify({
        type: 'hello',
        authenticated: spotify.isAuthenticated,
        pollIntervalMs: config.pollIntervalMs,
      } satisfies JamSocketMessage),
    );
    if (lastState) {
      ws.send(JSON.stringify({ type: 'now-playing', data: lastState } satisfies JamSocketMessage));
    }

    ws.on('close', () => console.log(`[ws] client disconnected (${wss.clients.size} left)`));
    ws.on('error', (err) => console.warn('[ws] client error:', err.message));
  });

  // Drop clients that stopped answering pings (phone slept, tunnel died).
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const ws = socket as AliveSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);

  const poll = async () => {
    if (!spotify.isAuthenticated) {
      broadcast({
        type: 'status',
        authenticated: false,
        message: 'Host is not logged in to Spotify. Open /auth/login on the laptop.',
      });
      return;
    }
    try {
      lastState = await fetchNowPlaying(spotify);
      broadcast({ type: 'now-playing', data: lastState });
    } catch (err) {
      broadcast({ type: 'error', message: err instanceof Error ? err.message : 'Unknown error' });
    }
  };

  const runPoll = () => {
    if (polling || wss.clients.size === 0) return;
    polling = true;
    poll().finally(() => {
      polling = false;
    });
  };

  // The broadcast loop: one Spotify poll per interval, shared by all clients.
  const poller = setInterval(runPoll, config.pollIntervalMs);

  // A control command used to wait up to POLL_INTERVAL_MS before the phone saw
  // the result, which made the play button feel dead and invited a second tap
  // that undid the first one. Bursts collapse into one poll.
  let refreshTimer: NodeJS.Timeout | null = null;
  const refresh = () => {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      runPoll();
    }, 60);
  };

  return {
    refresh,
    dispose: () => {
      clearInterval(heartbeat);
      clearInterval(poller);
      if (refreshTimer) clearTimeout(refreshTimer);
      for (const client of wss.clients) client.close(1001, 'Server shutting down');
      wss.close();
    },
  };
}
