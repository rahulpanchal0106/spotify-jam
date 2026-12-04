import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { jam, parseJoinUrl, streamUrl, type Connection, type ControlAction, type NowPlaying } from './src/api';
import {
  NowPlayingScreen,
  SettingsScreen,
  SetupScreen,
  type AudioControls,
} from './src/screens';
import { colors, spacing } from './src/theme';
import { loadConnection, saveConnection, useJamSocket, useNow } from './src/useJam';
import { Spinner } from './src/ui';

type Tab = 'now' | 'settings';

const TABS: { id: Tab; icon: string; label: string }[] = [
  { id: 'now', icon: '🏠', label: 'Now' },
  { id: 'settings', icon: '⚙', label: 'Setup' },
];

export default function App() {
  const [conn, setConn] = useState<Connection | null>(null);
  const [loaded, setLoaded] = useState(false);

  // A join link (the host's QR or /join page) carries the address and secret,
  // so opening it is enough: save it and go straight to the jam.
  useEffect(() => {
    let alive = true;

    const apply = (url: string | null | undefined) => {
      const joined = parseJoinUrl(url);
      if (!joined) return false;
      void saveConnection(joined).then(() => {
        if (alive) setConn(joined);
      });
      return true;
    };

    void (async () => {
      const initial = await Linking.getInitialURL().catch(() => null);
      if (apply(initial)) {
        if (alive) setLoaded(true);
        return;
      }
      const saved = await loadConnection().catch(() => null);
      if (!alive) return;
      setConn(saved);
      setLoaded(true);
    })();

    const subscription = Linking.addEventListener('url', ({ url }) => {
      apply(url);
    });

    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);


  const handleConnected = useCallback(async (next: Connection) => {
    await saveConnection(next);
    setConn(next);
  }, []);

  const handleDisconnect = useCallback(async () => {
    await saveConnection(null);
    setConn(null);
  }, []);

  if (!loaded) {
    return (
      <View style={styles.loading}>
        <StatusBar style="light" />
        <Spinner />
      </View>
    );
  }

  if (!conn) {
    return (
      <>
        <StatusBar style="light" />
        <SetupScreen onConnected={handleConnected} />
      </>
    );
  }

  // `key` gives a fresh audio player when the server changes.
  return (
    <>
      <StatusBar style="light" />
      <Main key={`${conn.baseUrl}|${conn.secret}`} conn={conn} onDisconnect={handleDisconnect} />
    </>
  );
}

function Main({ conn, onDisconnect }: { conn: Connection; onDisconnect: () => void }) {
  const [tab, setTab] = useState<Tab>('now');
  const [busyAction, setBusyAction] = useState<ControlAction | null>(null);
  const [muted, setMuted] = useState(false);
  // What the button should show the instant it is tapped, before Spotify answers.
  const [pendingPlay, setPendingPlay] = useState<{ playing: boolean; at: number } | null>(null);

  const { state, connected, message } = useJamSocket(conn);
  const now = useNow();

  // 3 s forward buffer: ExoPlayer only starts playing once the buffer reaches
  // bufferForPlaybackMs (2.5 s default); a 0.5 s max buffer can never get there,
  // so the player stayed stuck buffering and stuttered/speeded up to catch up.
  const player = useAudioPlayer(
    { uri: streamUrl(conn) },
    // A larger forward buffer smooths over PC-side jitter and segment
    // boundary gaps; 8 s is a good trade-off between stability and latency.
    { preferredForwardBufferDuration: 8.0, updateInterval: 250 },
  );
  const status = useAudioPlayerStatus(player);

  useEffect(() => {
    setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    }).catch(() => {
      /* older builds may not support the option */
    });
  }, []);

  // The stream is the point of the app: start it as soon as the screen mounts.
  useEffect(() => {
    player.play();
  }, [player]);

  // Keep playback alive in the background (lock screen / minimized). Without
  // this the OS suspends the audio after a short grace period.
  useEffect(() => {
    try {
      (player as any).setActiveForLockScreen(true, {
        title: state?.track?.name ?? 'Spotify Jam',
        artist: state?.track?.artists?.join(', ') ?? 'Host',
        albumTitle: state?.track?.album,
        artworkUrl: state?.track?.albumArt ?? undefined,
      });
    } catch {
      /* older builds may not expose lock-screen controls */
    }
  }, [player, state?.track]);

  // Android parks JS while the app is in the background, so the player keeps a
  // stale buffer and the phone comes back seconds behind the laptop. Reopening
  // the app reconnects to the live edge instead of replaying the backlog.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      try {
        player.replace({ uri: `${streamUrl(conn)}&live=${Date.now()}` });
        player.play();
      } catch {
        /* the player will retry on the next foreground */
      }
    });
    return () => sub.remove();
  }, [player, conn]);

  useEffect(() => {
    player.volume = muted ? 0 : 1;
  }, [player, muted]);

  // Safety net for the live-speed-up bug: if ExoPlayer ever adjusts the
  // playback rate away from 1.0 (its live catch-up controller), force it back.
  useEffect(() => {
    if (status?.playbackRate && Math.abs(status.playbackRate - 1) > 0.001) {
      try {
        player.playbackRate = 1;
      } catch {
        /* ignore */
      }
    }
  }, [status?.playbackRate, player]);

  // Reconnect the audio stream to the live edge, dropping the queued buffer so
  // a control action is heard within ~network latency instead of buffer time.
  const flushToLive = useCallback(() => {
    try {
      player.replace({ uri: `${streamUrl(conn)}&live=${Date.now()}` });
      player.play();
    } catch {
      /* the player will retry on the next control or foreground */
    }
  }, [player, conn]);

  const control = useCallback(
    async (action: ControlAction, extra?: Record<string, unknown>) => {
      setBusyAction(action);
      // Show the new state immediately; a 2 s wait made people tap twice, and
      // the second tap undid the first command.
      if (action === 'play' || action === 'pause') {
        setPendingPlay({ playing: action === 'play', at: Date.now() });
      }

      if (action === 'shuffle') {
        try {
          await jam.control(conn, 'shuffle', { state: !(state?.shuffle) });
        } catch {
          setPendingPlay(null);
        } finally {
          setBusyAction(null);
        }
        return;
      }

      if (action === 'repeat') {
        const current = state?.repeatMode ?? 'off';
        const next = current === 'off' ? 'context' : current === 'context' ? 'track' : 'off';
        try {
          await jam.control(conn, 'repeat', { state: next });
        } catch {
          setPendingPlay(null);
        } finally {
          setBusyAction(null);
        }
        return;
      }

      if (action === 'playTrack') {
        const uri = typeof extra?.uri === 'string' ? extra.uri : '';
        if (uri) {
          try {
            await jam.playTrack(conn, uri);
          } catch {
            /* ignore */
          }
        }
        setBusyAction(null);
        flushToLive();
        return;
      }

      // Fast-forward / rewind by 15 s on the host, then drop the stale buffer
      // so the new position is heard immediately instead of after buffer drain.
      if (action === 'seekForward' || action === 'seekBackward') {
        const base = state
          ? state.progressMs + (state.isPlaying ? Date.now() - state.fetchedAt : 0)
          : 0;
        const duration = state?.track?.durationMs ?? 0;
        const delta = action === 'seekForward' ? 15_000 : -15_000;
        const target = Math.min(
          Math.max(0, base + delta),
          duration > 0 ? duration : Number.MAX_SAFE_INTEGER,
        );
        try {
          await jam.seek(conn, target);
        } catch {
          setPendingPlay(null);
        } finally {
          setBusyAction(null);
        }
        flushToLive();
        return;
      }
      // Pause is local and instant: stop the buffered audio right away instead
      // of waiting for the buffer to drain.
      if (action === 'pause') {
        try {
          player.pause();
        } catch {
          /* ignore */
        }
      }
      try {
        await jam.control(conn, action);
      } catch {
        setPendingPlay(null);
      } finally {
        setBusyAction(null);
      }
      // For play / next / previous, drop the stale buffer and re-buffer from
      // the live edge so the new state/track is heard immediately.
      if (action === 'play' || action === 'next' || action === 'previous') {
        flushToLive();
      }
    },
    [conn, player, flushToLive, state],
  );

  // Drop the optimistic value as soon as the server reports anything newer.
  useEffect(() => {
    if (pendingPlay && state && state.fetchedAt > pendingPlay.at) setPendingPlay(null);
  }, [pendingPlay, state]);

  const shownState: NowPlaying | null =
    pendingPlay && state ? { ...state, isPlaying: pendingPlay.playing } : state;

  const audio: AudioControls = {
    playing: Boolean(status?.playing),
    buffering: Boolean(status?.isBuffering) && !status?.playing,
    muted,
    onToggle: () => {
      if (status?.playing) player.pause();
      else player.play();
    },
    onToggleMute: () => setMuted((value) => !value),
  };

  return (
    <View style={styles.root}>
      <View style={styles.body}>
        {tab === 'now' ? (
          <NowPlayingScreen
            conn={conn}
            state={shownState}
            now={now}
            connected={connected}
            audio={audio}
            onControl={control}
            busyAction={busyAction}
            onPlayTrack={(uri) => control('playTrack', { uri })}
          />
        ) : null}
        {tab === 'settings' ? (
          <SettingsScreen
            conn={conn}
            message={message}
            connected={connected}
            onSave={() => {
              /* the parent reconnects with the new values on next launch */
            }}
            onDisconnect={onDisconnect}
          />
        ) : null}
      </View>

      <View style={styles.tabBar}>
        {TABS.map((item) => {
          const active = tab === item.id;
          return (
            <Pressable key={item.id} onPress={() => setTab(item.id)} style={styles.tabButton}>
              <Text style={{ fontSize: 20, color: active ? colors.accent : colors.dim }}>{item.icon}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  root: {
    flex: 1,
    backgroundColor: colors.bg,
    paddingTop: spacing.xl,
  },
  body: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
    paddingBottom: spacing.md,
    paddingTop: spacing.sm,
  },
  tabButton: {
    flex: 1,
    alignItems: 'center',
    gap: spacing.xs,
  },
  tabLabel: {
    color: colors.dim,
    fontSize: 12,
    fontWeight: '600',
  },
  tabLabelActive: {
    color: colors.text,
  },
  tabDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'transparent',
  },
  tabDotActive: {
    backgroundColor: colors.accent,
  },
});
