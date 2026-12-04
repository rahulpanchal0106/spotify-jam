import React, { useCallback, useEffect, useState } from 'react';
import {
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
import { formatTime, progressFor } from './useJam';
import { Card, ErrorText, GhostButton, Label, PrimaryButton, ProgressBar, Screen, SectionTitle, Spinner } from './ui';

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
          <Text style={styles.brand}>Spotify Jam</Text>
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
              label={busy ? 'Connecting…' : 'Connect'}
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
  state,
  now,
  connected,
  audio,
  onControl,
  busyAction,
}: {
  state: NowPlaying | null;
  now: number;
  connected: boolean;
  audio: AudioControls;
  onControl: (action: ControlAction) => void;
  busyAction: ControlAction | null;
}) {
  const { positionMs, ratio } = progressFor(state, now);
  const track = state?.track ?? null;

  return (
    <ScrollView contentContainerStyle={styles.screenContent}>
      <View style={styles.artWrap}>
        {track?.albumArt ? (
          <Image source={{ uri: track.albumArt }} style={styles.art} />
        ) : (
          <View style={[styles.art, styles.artPlaceholder]}>
            <Text style={styles.artPlaceholderText}>♪</Text>
          </View>
        )}
      </View>

      <Text numberOfLines={2} style={styles.trackName}>
        {track?.name ?? 'Nothing playing'}
      </Text>
      <Text numberOfLines={1} style={styles.trackArtist}>
        {track ? track.artists.join(', ') || track.album : connected ? 'Start a song on the laptop' : 'Connecting…'}
      </Text>

      <View style={styles.progressWrap}>
        <ProgressBar ratio={ratio} height={5} />
        <View style={styles.timeRow}>
          <Text style={styles.time}>{formatTime(positionMs)}</Text>
          <Text style={styles.time}>{formatTime(track?.durationMs ?? 0)}</Text>
        </View>
      </View>

      <View style={styles.controlsRow}>
        <GhostButton
          label="⏮"
          onPress={() => onControl('previous')}
          disabled={busyAction !== null}
          style={styles.controlButton}
        />
        <PrimaryButton
          label={state?.isPlaying ? '⏸  Pause' : '▶  Play'}
          onPress={() => onControl(state?.isPlaying ? 'pause' : 'play')}
          disabled={busyAction !== null}
          style={styles.playButton}
        />
        <GhostButton
          label="⏭"
          onPress={() => onControl('next')}
          disabled={busyAction !== null}
          style={styles.controlButton}
        />
      </View>

      <Card style={{ marginTop: spacing.lg }}>
        <SectionTitle>Phone audio</SectionTitle>
        <View style={styles.audioRow}>
          <GhostButton
            label={audio.playing ? 'Pause stream' : 'Play stream'}
            onPress={audio.onToggle}
            active={audio.playing && !audio.muted}
            style={{ flex: 1 }}
          />
          <GhostButton
            label={audio.muted ? 'Unmute' : 'Mute'}
            onPress={audio.onToggleMute}
            active={!audio.muted}
            style={{ flex: 1 }}
          />
        </View>
        <Text style={styles.metaRow}>
          {audio.buffering
            ? 'Buffering the stream…'
            : connected
              ? `Live from ${state?.device?.name ?? 'the Host laptop'}`
              : 'Reconnecting to the server…'}
        </Text>
      </Card>

      <View style={styles.badgeRow}>
        <Badge label={`Shuffle ${state?.shuffle ? 'on' : 'off'}`} active={Boolean(state?.shuffle)} />
        <Badge label={`Repeat ${state?.repeatMode ?? 'off'}`} active={(state?.repeatMode ?? 'off') !== 'off'} />
        <Badge label={connected ? 'Live' : 'Offline'} active={connected} />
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

export function SearchScreen({ conn, onQueued }: { conn: Connection; onQueued: () => void }) {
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
          <Pressable onPress={() => enqueue(item)} style={styles.row}>
            {item.albumArt ? (
              <Image source={{ uri: item.albumArt }} style={styles.rowArt} />
            ) : (
              <View style={[styles.rowArt, styles.artPlaceholder]} />
            )}
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={styles.rowTitle}>
                {item.name}
              </Text>
              <Text numberOfLines={1} style={styles.rowSub}>
                {item.artists.join(', ')}
              </Text>
            </View>
            <Text style={styles.rowAction}>{queuedUri === item.uri ? 'Queued' : '+'}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

/* -------------------------------------------------------------------------- */
/* Queue                                                                       */
/* -------------------------------------------------------------------------- */

export function QueueScreen({ conn, state }: { conn: Connection; state: NowPlaying | null }) {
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
          {item.albumArt ? (
            <Image source={{ uri: item.albumArt }} style={styles.rowArt} />
          ) : (
            <View style={[styles.rowArt, styles.artPlaceholder]} />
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
    width: 260,
    height: 260,
    borderRadius: radius.lg,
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
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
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
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  controlButton: {
    width: 64,
  },
  playButton: {
    flex: 1,
    maxWidth: 220,
  },
  audioRow: {
    flexDirection: 'row',
    gap: spacing.sm,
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
    color: colors.accent,
    fontSize: 20,
    paddingHorizontal: spacing.sm,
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
});
