import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  jam,
  normaliseBaseUrl,
  type Connection,
  type ControlAction,
  type NowPlaying,
  type QueuePayload,
  type Track,
} from './api';
import { colors, radius, spacing } from './theme';
import { formatTime } from './useJam';
import {
  Card,
  Equalizer,
  ErrorText,
  GhostButton,
  Icon,
  IconButton,
  Label,
  PrimaryButton,
  ProgressBar,
  Screen,
  SectionTitle,
  Spinner,
} from './ui';

export interface AudioControls {
  playing: boolean;
  buffering: boolean;
  muted: boolean;
  onToggle: () => void;
  onToggleMute: () => void;
}

const inputStyles = StyleSheet.create({
  input: {
    backgroundColor: colors.cardAlt,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
    fontSize: 15,
    marginBottom: spacing.md,
  },
});

/* -------------------------------------------------------------------------- */
/* Setup                                                                       */
/* -------------------------------------------------------------------------- */

export function SetupScreen({
  initial,
  onConnected,
}: {
  initial?: Connection | null;
  onConnected: (conn: Connection) => void;
}) {
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [secret, setSecret] = useState(initial?.secret ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async () => {
    setError(null);
    const conn: Connection = { baseUrl: normaliseBaseUrl(baseUrl), secret: secret.trim() };
    if (!conn.baseUrl) {
      setError('Enter the server address.');
      return;
    }
    if (!conn.secret) {
      setError('Enter the JAM_SECRET printed by the server.');
      return;
    }
    setBusy(true);
    try {
      const health = await jam.health(conn);
      if (!health.ok) throw new Error('The server did not answer with ok.');
      onConnected(conn);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  }, [baseUrl, secret, onConnected]);

  return (
    <Screen>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerStyle={styles.setupContent} keyboardShouldPersistTaps="handled">
          <View style={styles.brandRow}>
            <View style={styles.brandMark}>
              <Icon name="musical-notes" size={22} color={colors.accent} />
            </View>
            <Text style={styles.brand}>Spotify Jam</Text>
          </View>
          <Text style={styles.brandSub}>Connect to the laptop that is hosting the jam.</Text>

          <Card>
            <Label>Server address</Label>
            <TextInput
              value={baseUrl}
              onChangeText={setBaseUrl}
              placeholder="http://192.168.1.6:8080"
              placeholderTextColor={colors.dim}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={inputStyles.input}
            />

            <Label>JAM_SECRET</Label>
            <TextInput
              value={secret}
              onChangeText={setSecret}
              placeholder="the key printed at startup"
              placeholderTextColor={colors.dim}
              autoCapitalize="none"
              autoCorrect={false}
              style={inputStyles.input}
            />

            {error ? <ErrorText>{error}</ErrorText> : null}

            <PrimaryButton
              label="Connect"
              busy={busy}
              onPress={connect}
              disabled={busy}
              style={{ marginTop: spacing.md }}
            />
          </Card>

          <Text style={styles.hint}>
            The address and secret are printed when the server starts. Both devices must be on the
            same Wi-Fi, or use the tunnel URL.
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

/* -------------------------------------------------------------------------- */
/* Now playing                                                                 */
/* -------------------------------------------------------------------------- */

export function NowPlayingScreen({
  conn,
  state,
  connected,
  audio,
  onControl,
  busyAction,
  onPlayTrack,
}: {
  conn: Connection;
  state: NowPlaying | null;
  connected: boolean;
  audio: AudioControls;
  onControl: (action: ControlAction) => void;
  busyAction: ControlAction | null;
  /** Resolves once the Host has started the track, so the queue can reload. */
  onPlayTrack?: (uri: string) => void | Promise<void>;
}) {
  const track = state?.track ?? null;

  // A small spring under the finger makes the biggest button feel physical.
  const playScale = useRef(new Animated.Value(1)).current;
  const pressPlay = (toValue: number) => {
    Animated.spring(playScale, {
      toValue,
      useNativeDriver: true,
      speed: 30,
      bounciness: 5,
    }).start();
  };
  const playBusy = busyAction === 'play' || busyAction === 'pause';

  // Tapping a track deep in the queue makes the server skip through the items
  // above it, which can take a couple of seconds. Show which row is starting so
  // the list does not look frozen while that happens.
  const [pendingUri, setPendingUri] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingUri) return;
    if (state?.track?.uri === pendingUri) {
      setPendingUri(null);
      return;
    }
    const timer = setTimeout(() => setPendingUri(null), 10_000);
    return () => clearTimeout(timer);
  }, [pendingUri, state?.track?.uri]);

  // Inline queue so the up-next tracks live on the same page as the player.
  const [queuePayload, setQueuePayload] = useState<QueuePayload | null>(null);
  const [queueBusy, setQueueBusy] = useState(false);
  const loadQueue = useCallback(async () => {
    setQueueBusy(true);
    try {
      setQueuePayload(await jam.queue(conn));
    } catch {
      /* ignore; queue is secondary */
    } finally {
      setQueueBusy(false);
    }
  }, [conn]);
  useEffect(() => {
    void loadQueue();
  }, [loadQueue, state?.track?.uri]);

  return (
    <ScrollView contentContainerStyle={styles.screenContent} showsVerticalScrollIndicator={false}>
      <View style={styles.artWrap}>
        {track?.albumArt ? (
          <Image source={{ uri: track.albumArt }} style={styles.art} />
        ) : (
          <View style={[styles.art, styles.artPlaceholder]}>
            <Icon name="musical-notes" size={72} color={colors.dim} />
          </View>
        )}
      </View>

      <Text numberOfLines={2} style={styles.trackName}>
        {track?.name ?? 'Nothing playing'}
      </Text>
      <Text numberOfLines={1} style={styles.trackArtist}>
        {track ? track.artists.join(', ') || track.album : connected ? 'Start a song on the laptop' : 'Connecting…'}
      </Text>

      <View style={styles.qualityWrap}>
        <Equalizer active={audio.playing && !audio.buffering} height={20} />
        <View style={{ flex: 1 }}>
          <Text style={styles.qualityLabel}>Audio quality</Text>
          <View style={styles.qualityValueRow}>
            {audio.buffering ? <ActivityIndicator size="small" color={colors.dim} /> : null}
            <Text style={[styles.qualityValue, { color: audio.buffering ? colors.dim : colors.accent }]}>
              {audio.buffering ? 'Buffering…' : audio.playing ? 'High · Live' : 'Paused'}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.controlsRow}>
        <IconButton
          icon="shuffle"
          label="Shuffle"
          size={22}
          color={state?.shuffle ? colors.accent : colors.dim}
          onPress={() => onControl('shuffle' as ControlAction)}
          disabled={busyAction !== null}
        />
        <IconButton
          icon="play-skip-back"
          label="Previous track"
          size={28}
          busy={busyAction === 'previous'}
          onPress={() => onControl('previous')}
          disabled={busyAction !== null}
        />
        <Animated.View style={{ transform: [{ scale: playScale }] }}>
          <Pressable
            onPressIn={() => pressPlay(0.9)}
            onPressOut={() => pressPlay(1)}
            onPress={() => onControl(state?.isPlaying ? 'pause' : 'play')}
            disabled={busyAction !== null}
            accessibilityRole="button"
            accessibilityLabel={state?.isPlaying ? 'Pause' : 'Play'}
            style={({ pressed }) => [
              styles.playButton,
              pressed ? styles.buttonPressed : null,
              busyAction !== null ? styles.buttonDisabled : null,
            ]}
          >
            {playBusy ? (
              <ActivityIndicator size="small" color="#04120a" />
            ) : (
              <Icon name={state?.isPlaying ? 'pause' : 'play'} size={26} color="#04120a" />
            )}
          </Pressable>
        </Animated.View>
        <IconButton
          icon="play-skip-forward"
          label="Next track"
          size={28}
          busy={busyAction === 'next'}
          onPress={() => onControl('next')}
          disabled={busyAction !== null}
        />
        <IconButton
          icon="repeat"
          label={`Repeat: ${state?.repeatMode ?? 'off'}`}
          size={22}
          color={(state?.repeatMode ?? 'off') !== 'off' ? colors.accent : colors.dim}
          onPress={() => onControl('repeat' as ControlAction)}
          disabled={busyAction !== null}
        />
      </View>

      <View style={styles.audioCard}>
        <View style={styles.audioRow}>
          <IconButton
            icon={audio.playing ? 'pause-circle' : 'play-circle'}
            label={audio.playing ? 'Pause the stream' : 'Play the stream'}
            size={36}
            color={colors.accent}
            onPress={audio.onToggle}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.audioTitle}>
              {audio.buffering ? 'Buffering stream…' : connected ? 'Live from device' : 'Reconnecting…'}
            </Text>
            <View style={styles.audioLiveRow}>
              <View
                style={[
                  styles.liveDot,
                  { backgroundColor: connected ? colors.accent : colors.danger },
                ]}
              />
              <Text style={styles.audioSub}>{state?.device?.name ?? 'Host'}</Text>
            </View>
          </View>
          <IconButton
            icon={audio.muted ? 'volume-mute' : 'volume-high'}
            label={audio.muted ? 'Unmute' : 'Mute'}
            size={24}
            color={audio.muted ? colors.accent : colors.dim}
            onPress={audio.onToggleMute}
          />
        </View>
      </View>

      <View style={{ marginTop: spacing.xl }}>
        <SectionTitle>Up next</SectionTitle>
        {queueBusy && !queuePayload ? <Spinner size="small" /> : null}
        {(queuePayload?.queue ?? []).length === 0 && !queueBusy ? (
          <Text style={styles.rowSub}>The queue is empty.</Text>
        ) : null}
        {(queuePayload?.queue ?? []).map((item, index) => (
          <Pressable
            key={`${item.uri}-${index}`}
            onPress={() => {
              setPendingUri(item.uri);
              // Reload once the Host has jumped: the queue is rebuilt on the
              // server, and this list is a snapshot taken before the jump.
              void Promise.resolve(onPlayTrack?.(item.uri)).then(() => loadQueue());
            }}
            style={styles.row}
          >
            {item.albumArt ? (
              <Image source={{ uri: item.albumArt }} style={styles.rowArt} />
            ) : (
              <View style={[styles.rowArt, styles.artPlaceholder]}>
                <Icon name="musical-notes" size={20} color={colors.dim} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={styles.rowTitle}>
                {item.name}
              </Text>
              <Text numberOfLines={1} style={styles.rowSub}>
                {item.artists.join(', ')}
              </Text>
            </View>
            <Text style={styles.rowSub}>{formatTime(item.durationMs)}</Text>
            {pendingUri === item.uri ? (
              <View style={styles.rowSpinner}>
                <ActivityIndicator size="small" color={colors.accent} />
              </View>
            ) : (
              <IconButton
                icon="play"
                label={`Play ${item.name}`}
                size={20}
                color={colors.accent}
                onPress={() => {
                  setPendingUri(item.uri);
                  onPlayTrack?.(item.uri);
                }}
              />
            )}
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

function Badge({ label, active }: { label: string; active: boolean }) {
  return (
    <View style={[styles.badge, active ? styles.badgeActive : null]}>
      <Text style={[styles.badgeText, active ? styles.badgeTextActive : null]}>{label}</Text>
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Search                                                                      */
/* -------------------------------------------------------------------------- */

export function SearchScreen({ conn, onQueued, onPlayTrack }: { conn: Connection; onQueued: () => void; onPlayTrack?: (uri: string) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Track[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queuedUri, setQueuedUri] = useState<string | null>(null);

  const search = useCallback(async () => {
    const value = query.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    setQueuedUri(null);
    try {
      const payload = await jam.search(conn, value);
      setResults(payload.tracks);
      if (!payload.tracks.length) setError('No tracks found.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setBusy(false);
    }
  }, [conn, query]);

  const enqueue = useCallback(
    async (track: Track) => {
      setQueuedUri(track.uri);
      setError(null);
      try {
        const result = await jam.enqueue(conn, track.uri);
        if (result.failed.length) throw new Error(result.failed[0].error);
        onQueued();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not queue that track.');
      }
    },
    [conn, onQueued],
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.searchBar}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search Spotify"
          placeholderTextColor={colors.dim}
          returnKeyType="search"
          onSubmitEditing={search}
          autoCorrect={false}
          style={[inputStyles.input, { flex: 1, marginBottom: 0 }]}
        />
        <PrimaryButton label="Go" onPress={search} disabled={busy} style={{ paddingHorizontal: spacing.lg }} />
      </View>

      {busy ? <Spinner /> : null}
      {error ? <ErrorText>{error}</ErrorText> : null}

      <FlatList
        data={results}
        keyExtractor={(item, index) => item.uri || String(index)}
        contentContainerStyle={{ paddingBottom: spacing.xl }}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Pressable onPress={() => onPlayTrack?.(item.uri)} style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: spacing.md }}>
              {item.albumArt ? (
                <Image source={{ uri: item.albumArt }} style={styles.rowArt} />
              ) : (
                <View style={[styles.rowArt, styles.artPlaceholder]}>
                  <Icon name="musical-notes" size={20} color={colors.dim} />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={styles.rowTitle}>
                  {item.name}
                </Text>
                <Text numberOfLines={1} style={styles.rowSub}>
                  {item.artists.join(', ')}
                </Text>
              </View>
            </Pressable>
            <IconButton
              icon={queuedUri === item.uri ? 'checkmark-circle' : 'add-circle'}
              label={`Add ${item.name} to the queue`}
              size={26}
              color={colors.accent}
              onPress={() => enqueue(item)}
            />
          </View>
        )}
      />
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Queue                                                                       */
/* -------------------------------------------------------------------------- */

export function QueueScreen({ conn, state, onPlayTrack }: { conn: Connection; state: NowPlaying | null; onPlayTrack?: (uri: string) => void }) {
  const [payload, setPayload] = useState<QueuePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setPayload(await jam.queue(conn));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the queue.');
    } finally {
      setBusy(false);
    }
  }, [conn]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = payload?.queue ?? [];

  return (
    <FlatList
      data={items}
      keyExtractor={(item, index) => `${item.uri}-${index}`}
      contentContainerStyle={styles.screenContent}
      refreshControl={<RefreshControl refreshing={busy} onRefresh={load} tintColor={colors.accent} />}
      ListHeaderComponent={
        <View style={{ marginBottom: spacing.md }}>
          <SectionTitle>Now playing</SectionTitle>
          <Text numberOfLines={1} style={styles.queueNow}>
            {state?.track?.name ?? payload?.currentlyPlaying?.name ?? 'Nothing playing'}
          </Text>
          {error ? <ErrorText>{error}</ErrorText> : null}
          <SectionTitle>Up next</SectionTitle>
        </View>
      }
      ListEmptyComponent={
        busy ? <Spinner size="small" /> : <Text style={styles.rowSub}>The queue is empty.</Text>
      }
      renderItem={({ item }) => (
        <View style={styles.row}>
          <Pressable onPress={() => onPlayTrack?.(item.uri)} style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: spacing.md }}>
            {item.albumArt ? (
              <Image source={{ uri: item.albumArt }} style={styles.rowArt} />
            ) : (
                              <View style={[styles.rowArt, styles.artPlaceholder]}>
                  <Icon name="musical-notes" size={20} color={colors.dim} />
                </View>
            )}
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={styles.rowTitle}>
                {item.name}
              </Text>
              <Text numberOfLines={1} style={styles.rowSub}>
                {item.artists.join(', ')}
              </Text>
            </View>
          </Pressable>
          <Text style={styles.rowSub}>{formatTime(item.durationMs)}</Text>
          <IconButton
            icon="play"
            label={`Play ${item.name}`}
            size={20}
            color={colors.accent}
            onPress={() => onPlayTrack?.(item.uri)}
          />
        </View>
      )}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export function SettingsScreen({
  conn,
  message,
  connected,
  onSave,
  onDisconnect,
}: {
  conn: Connection;
  message: string | null;
  connected: boolean;
  onSave: (conn: Connection) => void;
  onDisconnect: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState(conn.baseUrl);
  const [secret, setSecret] = useState(conn.secret);
  const [saved, setSaved] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.screenContent} keyboardShouldPersistTaps="handled">
      <Card>
        <Label>Server address</Label>
        <TextInput
          value={baseUrl}
          onChangeText={setBaseUrl}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          style={inputStyles.input}
        />
        <Label>JAM_SECRET</Label>
        <TextInput
          value={secret}
          onChangeText={setSecret}
          autoCapitalize="none"
          autoCorrect={false}
          style={inputStyles.input}
        />
        <PrimaryButton
          label={saved ? 'Saved' : 'Save and reconnect'}
          onPress={() => {
            onSave({ baseUrl: normaliseBaseUrl(baseUrl), secret: secret.trim() });
            setSaved(true);
          }}
        />
      </Card>

      <Card style={{ marginTop: spacing.md }}>
        <SectionTitle>Status</SectionTitle>
        <Text style={styles.statusLine}>Realtime: {connected ? 'connected' : 'reconnecting'}</Text>
        {message ? <Text style={styles.statusLine}>{message}</Text> : null}
        <GhostButton label="Disconnect" onPress={onDisconnect} style={{ marginTop: spacing.md }} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  setupContent: {
    padding: spacing.lg,
    justifyContent: 'center',
    flexGrow: 1,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 4,
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(29,185,84,0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(29,185,84,0.4)',
  },
  brand: {
    color: colors.text,
    fontSize: 34,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  brandSub: {
    color: colors.dim,
    fontSize: 14,
    marginTop: spacing.xs,
    marginBottom: spacing.lg,
  },
  hint: {
    color: colors.dim,
    fontSize: 12,
    lineHeight: 18,
    marginTop: spacing.md,
  },
  screenContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xl,
  },
  artWrap: {
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  art: {
    width: 300,
    height: 300,
    borderRadius: radius.md,
    backgroundColor: colors.card,
  },
  artPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  artPlaceholderText: {
    color: colors.dim,
    fontSize: 48,
  },
  trackName: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: spacing.md,
  },
  trackArtist: {
    color: colors.dim,
    fontSize: 15,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  progressWrap: {
    marginTop: spacing.lg,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
  },
  time: {
    color: colors.dim,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginTop: spacing.xl,
  },
  playButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: spacing.xs,
  },
  qualityWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.lg,
    paddingVertical: spacing.sm,
  },
  qualityValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  qualityLabel: {
    color: colors.dim,
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  qualityValue: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 2,
  },
  audioCard: {
    marginTop: spacing.xl,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  audioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  audioTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  audioSub: {
    color: colors.dim,
    fontSize: 12,
  },
  audioLiveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 3,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  metaRow: {
    color: colors.dim,
    fontSize: 12,
    marginTop: spacing.sm,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  badge: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  badgeActive: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(29,185,84,0.14)',
  },
  badgeText: {
    color: colors.dim,
    fontSize: 11,
    fontWeight: '600',
  },
  badgeTextActive: {
    color: colors.accent,
  },
  searchBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    alignItems: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
  },
  rowArt: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
  },
  rowTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  rowSub: {
    color: colors.dim,
    fontSize: 12,
    marginTop: 2,
  },
  rowAction: {
    paddingHorizontal: spacing.sm,
  },
  rowSpinner: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  queueNow: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    marginBottom: spacing.md,
  },
  statusLine: {
    color: colors.dim,
    fontSize: 13,
    lineHeight: 19,
  },
  buttonPressed: {
    opacity: 0.75,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
});
