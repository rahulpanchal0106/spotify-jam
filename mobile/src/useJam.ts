import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import type { Connection, NowPlaying } from './api';
import { socketUrl } from './api';

const STORAGE_KEY = 'spotify-jam.connection.v1';

export async function loadConnection(): Promise<Connection | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Connection>;
    if (!parsed.baseUrl || !parsed.secret) return null;
    return { baseUrl: parsed.baseUrl, secret: parsed.secret };
  } catch {
    return null;
  }
}

export async function saveConnection(value: Connection | null): Promise<void> {
  if (!value) {
    await AsyncStorage.removeItem(STORAGE_KEY);
    return;
  }
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export interface SocketState {
  state: NowPlaying | null;
  connected: boolean;
  message: string | null;
}

/**
 * Keeps a `/ws` connection open and reconnects with a small backoff. The server
 * pushes `now-playing` every POLL_INTERVAL_MS, so the app never polls Spotify.
 */
export function useJamSocket(conn: Connection | null): SocketState {
  const [state, setState] = useState<NowPlaying | null>(null);
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const baseUrl = conn?.baseUrl ?? null;
  const secret = conn?.secret ?? null;

  useEffect(() => {
    if (!baseUrl || !secret) {
      setConnected(false);
      return;
    }

    let closed = false;
    let attempt = 0;
    // Frames can arrive out of order (a control push races the 2 s tick);
    // never let an older snapshot overwrite a newer one.
    let newest = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let socket: WebSocket | null = null;

    const connect = () => {
      if (closed) return;
      socket = new WebSocket(socketUrl({ baseUrl, secret }));

      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        setMessage(null);
      };
      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            type?: string;
            data?: NowPlaying;
            message?: string;
          };
          if (payload.type === 'now-playing' && payload.data && payload.data.fetchedAt >= newest) {
            newest = payload.data.fetchedAt;
            setState(payload.data);
          }
          else if (payload.type === 'status') setMessage(payload.message ?? null);
          else if (payload.type === 'error') setMessage(payload.message ?? null);
        } catch {
          /* a malformed frame is not worth a crash */
        }
      };
      socket.onerror = () => {
        /* onclose schedules the retry */
      };
      socket.onclose = () => {
        setConnected(false);
        if (closed) return;
        attempt += 1;
        retry = setTimeout(connect, Math.min(1000 * attempt, 5000));
      };
    };

    connect();

    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    };
  }, [baseUrl, secret]);

  return { state, connected, message };
}

/** Ticks a few times a second so the progress bar moves between server frames. */
export function useNow(intervalMs = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function progressFor(state: NowPlaying | null, now: number): { positionMs: number; ratio: number } {
  if (!state?.track) return { positionMs: 0, ratio: 0 };
  const drift = state.isPlaying ? Math.max(0, now - state.fetchedAt) : 0;
  const duration = state.track.durationMs || 0;
  const raw = state.progressMs + drift;
  const positionMs = duration ? Math.min(raw, duration) : raw;
  return { positionMs, ratio: duration ? Math.min(1, positionMs / duration) : 0 };
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
