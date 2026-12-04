import type { SpotifyClient } from './spotify';

export interface SpotifyTrack {
  id: string | null;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  albumArt: string | null;
  durationMs: number;
  explicit: boolean;
}

export interface JamDevice {
  id: string | null;
  name: string;
  type: string;
  volumePercent: number | null;
  isActive: boolean;
  isRestricted: boolean;
}

export interface NowPlayingState {
  /** Epoch ms when the data was read from Spotify (used to extrapolate progress). */
  fetchedAt: number;
  isPlaying: boolean;
  progressMs: number;
  shuffle: boolean;
  repeatMode: 'off' | 'track' | 'context';
  track: SpotifyTrack | null;
  device: JamDevice | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type RawItem = any;
type RawPlayer = any;

export function mapTrack(item: RawItem): SpotifyTrack | null {
  if (!item || (!item.uri && !item.id)) return null;

  if (item.type === 'episode') {
    return {
      id: item.id ?? null,
      uri: item.uri,
      name: item.name ?? 'Unknown episode',
      artists: item.show?.name ? [item.show.name] : [],
      album: item.show?.name ?? '',
      albumArt: item.images?.[0]?.url ?? item.show?.images?.[0]?.url ?? null,
      durationMs: item.duration_ms ?? 0,
      explicit: Boolean(item.explicit),
    };
  }

  return {
    id: item.id ?? null,
    uri: item.uri,
    name: item.name ?? 'Unknown track',
    artists: (item.artists ?? []).map((artist: any) => artist?.name).filter(Boolean),
    album: item.album?.name ?? '',
    albumArt: item.album?.images?.[0]?.url ?? null,
    durationMs: item.duration_ms ?? 0,
    explicit: Boolean(item.explicit),
  };
}

export function mapDevice(device: RawPlayer): JamDevice | null {
  if (!device) return null;
  return {
    id: device.id ?? null,
    name: device.name ?? 'Unknown device',
    type: device.type ?? 'Unknown',
    volumePercent: typeof device.volume_percent === 'number' ? device.volume_percent : null,
    isActive: Boolean(device.is_active),
    isRestricted: Boolean(device.is_restricted),
  };
}

const EMPTY_STATE = (): NowPlayingState => ({
  fetchedAt: Date.now(),
  isPlaying: false,
  progressMs: 0,
  shuffle: false,
  repeatMode: 'off',
  track: null,
  device: null,
});

/** Reads /me/player (204 when nothing is active) into a compact mobile-friendly shape. */
export async function fetchNowPlaying(spotify: SpotifyClient): Promise<NowPlayingState> {
  const player = await spotify.api<RawPlayer>('/me/player');
  if (!player) return EMPTY_STATE();

  const repeat = player.repeat_state;
  return {
    fetchedAt: Date.now(),
    isPlaying: Boolean(player.is_playing),
    progressMs: player.progress_ms ?? 0,
    shuffle: Boolean(player.shuffle_state),
    repeatMode: repeat === 'track' || repeat === 'context' ? repeat : 'off',
    track: mapTrack(player.item),
    device: mapDevice(player.device),
  };
}

/** Maps a /v1/search response to a flat list of playable tracks. */
export function mapSearchResults(payload: any): SpotifyTrack[] {
  const items: RawItem[] = payload?.tracks?.items ?? [];
  return items.map(mapTrack).filter((track): track is SpotifyTrack => track !== null);
}

/** Maps a /v1/me/player/queue response. */
export function mapQueue(payload: any): { currentlyPlaying: SpotifyTrack | null; queue: SpotifyTrack[] } {
  const queue: RawItem[] = payload?.queue ?? [];
  return {
    currentlyPlaying: mapTrack(payload?.currently_playing),
    queue: queue.map(mapTrack).filter((track): track is SpotifyTrack => track !== null),
  };
}
