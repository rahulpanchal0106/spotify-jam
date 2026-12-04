# Spotify Jam Relay — Laptop Server (Phases 1–2)

The laptop-side half of a private 2-person jam. It logs into the **Host's Spotify
Premium** account once, then lets both phones read playback state, search the
catalogue, queue tracks, control playback and **listen to the live audio**
through one shared secret. No audio is stored and no cloud service is involved.

> Phase 1: OAuth bridge, `/api/*` control endpoints, WebSocket broadcaster.
> Phase 2 (this folder): `/stream` — ffmpeg captures the virtual audio device and
> pipes MP3 to every listener. Phases 3–4 add the React Native client and the
> tunnel run scripts.

## 1. Create the Spotify app (one time)

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   and **Create app**.
2. Under *Redirect URIs* add this exact value (adjust the port if you change `PORT`):

   ```
   http://127.0.0.1:8080/auth/callback
   ```

   Spotify allows plain `http` for loopback addresses, which is why the login
   happens locally on the laptop: a rotating cloudflared URL can never break it.
3. Select **Web API** access, save, then open *Settings* to copy the
   **Client ID** and **Client secret**.

## 2. Configure

```bash
cd server
cp .env.example .env      # already done if .env exists
```

Fill in `server/.env`:

| Variable | Meaning |
| --- | --- |
| `JAM_SECRET` | Shared secret both phones send as `x-jam-secret`. A random one is generated for you. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | From the dashboard app above. |
| `PORT` / `HOST` | Defaults `8080` / `127.0.0.1` (fine when the tunnel runs on this laptop). |
| `POLL_INTERVAL_MS` | WebSocket broadcast cadence, default `2000`. |
| `SPOTIFY_DEVICE_ID` | Optional: pin control to the laptop's Spotify Desktop device. |
| `AUDIO_SOURCE` | Phase 2: `loopback` (default, records the default playback device) or `device` (DirectShow + virtual cable). |
| `AUDIO_DEVICE_NAME` | Phase 2, `AUDIO_SOURCE=device` only: the virtual cable endpoint ffmpeg captures. |

## 3. Run

```bash
npm install
npm run dev        # tsx watch, http://127.0.0.1:8080
# or: npm run build && npm start
```

## 4. Log the Host in (one time)

Open this on the laptop, replacing the key with your `JAM_SECRET`:

```
http://127.0.0.1:8080/auth/login?key=<JAM_SECRET>
```

Approve the Spotify consent screen. Tokens are written to `server/.data/tokens.json`
(mode `0600`, git-ignored) and **auto-refresh** on demand — the relay keeps working
for weeks without re-login. Delete that file to unlink the account.

> If Spotify omits the refresh token, remove the app under
> *Spotify → Account → Apps* and log in again with a new `state`.

## 5. Verify

```bash
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/health
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/now-playing
```

Start something playing in **Spotify Desktop** first; a free account will return
`403` for control calls (Premium is required for remote control).

## 6. Audio relay (Phase 2)

### Default — WASAPI loopback (`AUDIO_SOURCE=loopback`)

No virtual cable and no Windows settings to change. `tools/wasapi-loopback.ps1`
opens a loopback stream on the **default playback device** and pipes stereo
PCM (16/20/24/28/32-bit integer or 32-bit float) into ffmpeg:

```
Spotify ──▶ default speakers ──┬─▶ host hears it normally
                               └─▶ WASAPI loopback ─▶ ffmpeg ─▶ /stream ─▶ Guest phone
```

Set your normal speakers/headphones as the default device (**Settings → System →
Sound**), start something in **Spotify Desktop**, then load `/stream?key=…`.
`GET /api/stream/status` confirms it with `"source":"loopback"` and
`"running":true`.

- `Stereo Mix` is not usable for this — Windows never exposes it to DirectShow,
  which is exactly why the loopback helper exists.
- The Guest hears the whole output mix, system sounds included, not just Spotify.
- With nothing playing the helper emits silence, so the stream stays connected
  instead of timing out.
- PowerShell 5.1 (built into Windows) compiles the helper on first use, so the
  first `/stream` request takes about a second longer.

### Fallback — virtual cable (`AUDIO_SOURCE=device`)

Only if loopback does not work on your machine. Set `AUDIO_SOURCE=device` in
`server/.env` first; then the steps below apply.

**Step 1 — install a virtual cable (one time)**

Download [VB-CABLE](https://vb-audio.com/Cable/), unzip, right-click
`VBCABLE_Setup_x64.exe` → **Run as administrator**, then reboot. No donation or
license is needed for the standard cable.

**Step 2 — send Spotify into the cable**

Windows 11: **Settings → System → Sound → More sound settings** → **Playback**
tab → right-click **CABLE Input (VB-Audio Virtual Cable)** → **Set as Default
Device**. Spotify then plays into the cable instead of your speakers.

**Step 3 — keep the host hearing it too**

With Spotify on the default device, the laptop goes silent. Monitor the cable:

**More sound settings → Recording** tab → **CABLE Output (VB-Audio Virtual
Cable)** → **Properties → Listen** → tick **Listen to this device** → *Playback
through this device:* your headphones/speakers → **Apply**.

Two things make this fail without any error, so check both:

- The **Listen** tab lives on the *recording* device. Ticking it on
  `CABLE In 16ch` or on a playback device does nothing at all.
- Tick **Continue running when on battery power**. It is off by default on
  laptops, and monitoring then stops silently the moment the charger comes out.
- Pick a real output (`Speakers` / `Headphone`), never `CABLE Input` or
  `CABLE In 16ch` — that routes the cable back into itself and you hear silence.

Verify: play anything, and the **Levels** meter under `CABLE Output` must move
while sound comes out of the device you chose. If the meter moves but you hear
nothing, the *Playback through this device* dropdown is pointing somewhere dead.

That gives you the normal experience:

```
Spotify ──▶ CABLE Input ──▶ CABLE Output ─┬─▶ "Listen to this device" ─▶ host headphones
                                         └─▶ ffmpeg ─▶ /stream ─▶ Guest phone
```

The Windows *Listen* feature is handled by the audio engine, not DirectShow, so
it can read the cable at the same time ffmpeg does. Expect a few milliseconds of
extra delay in the host's own headphones — the Guest stream is unaffected.

> Want per-app routing instead of a system-wide default device? Use
> [Audio Router](https://github.com/audiorouterdev/audio-router) or EarTrumpet to
> send *only* Spotify to `CABLE Input`, and leave everything else on speakers.

**Step 4 — get the exact device name**

ffmpeg needs the DirectShow name character for character:

```bash
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/audio-devices
```

```json
{ "devices": [{ "name": "CABLE Output (VB-Audio Virtual Cable)", "alternative": "@device_cm_…" }], "configured": "CABLE Output (VB-Audio Virtual Cable)", "bitrate": "160k" }
```

Copy `name` into `AUDIO_DEVICE_NAME` in `server/.env` and restart the server.

### Step 5 — test the stream

```bash
# plays the Guest's audio locally so you can verify it works
ffplay -nodisp -autoexit "http://127.0.0.1:8080/stream?key=$JAM_SECRET"

# or just check that bytes are arriving
curl -s -o /tmp/jam.mp3 -w '%{size_download}\n' --max-time 5 \
  "http://127.0.0.1:8080/stream?key=$JAM_SECRET"
```

`GET /api/stream/status` reports whether the capture is running, how many
listeners are attached, `bytesSent` and the last error.

### How the stream behaves

- **One ffmpeg, many listeners.** DirectShow allows only one process to open the
device, so the capture is opened once and its MP3 frames are fanned out to every
`/stream` response. A second phone costs no extra encoding.
- **MP3 160 kbps / 44.1 kHz stereo** (`STREAM_BITRATE` overrides). Chosen because
`react-native-track-player` plays `audio/mpeg` from a plain URL with no manifest
or container support needed.
- **Capture survives a reconnect** for 15 s after the last listener leaves, so a
phone that sleeps and reconnects keeps the same encoder.
- **Latency** is roughly device buffer (100 ms) + MP3 frame + network. A slow
listener is never allowed to stall the others: if its socket backs up past
1.5 MB, chunks are dropped for that listener only (live audio, not a file).
- **No seeking.** It is a live source; `Accept-Ranges: none` is sent so players do
not attempt range requests.

## Endpoints

All `/api/*` routes require the `x-jam-secret` header (or `?key=` fallback).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | Liveness + whether the Host token is present. |
| GET | `/api/now-playing` | Normalised playback state (track, device, progress, shuffle/repeat). |
| GET | `/api/search?q=&limit=` | Track search, `limit` 1–50 (default 20). Add `&market=from_token` for local results. |
| GET | `/api/queue` | Upcoming queue plus the currently playing item. |
| POST | `/api/queue` | `{ "uri": "spotify:track:…" }` or `{ "uris": [...] }` (max 25) → `{ added: [], failed: [] }`. |
| POST | `/api/controls` | `{ "action": "play" \| "pause" \| "next" \| "previous" \| "seek" \| "volume" \| "shuffle" \| "repeat", … }`; `seek` takes `positionMs`, `volume` takes `volumePercent`, `shuffle`/`repeat` take `state`. Returns the refreshed state. |
| GET | `/api/devices` | Available Spotify devices + the pinned device id. |
| GET | `/api/audio-devices` | DirectShow capture devices (only used when `AUDIO_SOURCE=device`) — copy `name` into `AUDIO_DEVICE_NAME`. |
| GET | `/api/stream/status` | Capture running?, source (`loopback`/`device`), listener count, bytes sent, last error. |
| GET | `/stream` | **Phase 2.** Live MP3 (`audio/mpeg`) of the captured audio. `?key=` accepted because native players cannot set headers. `503` JSON when the capture cannot start. |
| GET | `/auth/login?key=` | Starts OAuth (secret required so nobody can re-link the Host account). |
| GET | `/auth/callback` | Spotify redirect target; guarded by the one-time `state`. |

`now-playing` shape:

```json
{
  "fetchedAt": 1764800000000,
  "isPlaying": true,
  "progressMs": 41200,
  "shuffle": false,
  "repeatMode": "off",
  "track": {
    "id": "…", "uri": "spotify:track:…", "name": "…",
    "artists": ["…"], "album": "…", "albumArt": "https://…",
    "durationMs": 215000, "explicit": false
  },
  "device": { "id": "…", "name": "…", "type": "Computer", "volumePercent": 62, "isActive": true, "isRestricted": false }
}
```

## WebSocket protocol (`/ws`)

Connect to `ws://127.0.0.1:8080/ws` (through the tunnel: `wss://<tunnel-host>/ws`)
with the header `x-jam-secret`, or `?key=<JAM_SECRET>` if the client cannot set
headers. Wrong or missing credentials are rejected with `401` before the upgrade.

Server → client frames, every `POLL_INTERVAL_MS` (one Spotify poll shared by all
clients, so extra listeners cost nothing):

```json
{ "type": "hello", "authenticated": true, "pollIntervalMs": 2000 }
{ "type": "now-playing", "data": { …same shape as /api/now-playing… } }
{ "type": "status", "authenticated": false, "message": "Host is not logged in…" }
{ "type": "error", "message": "…" }
```

The client smooths the progress bar locally:
`progress = data.progressMs + (data.isPlaying ? Date.now() - data.fetchedAt : 0)`.
Dead sockets are dropped after a missed ping (30 s heartbeat), so a phone that
slept reconnects instead of freezing on a stale track.

## Layout

```
server/
├── src/
│   ├── index.ts                  Express bootstrap, error mapping, shutdown
│   ├── config.ts                 env parsing + scope list
│   ├── stream.ts                 /stream: shared ffmpeg capture, MP3 fan-out
│   ├── ws.ts                     /ws broadcaster, auth, heartbeat
│   ├── routes/
│   │   ├── auth.ts               /auth/login, /auth/callback (state-guarded)
│   │   └── api.ts                /api/now-playing, search, queue, controls, devices
│   ├── middleware/requireJamSecret.ts
│   └── lib/
│       ├── spotify.ts            OAuth exchange, single-flight refresh, API caller
│       ├── nowPlaying.ts         Spotify → mobile payload mappers
│       ├── tokens.ts             atomic 0600 token file
│       └── secret.ts             timing-safe compare
└── .data/tokens.json             created on first login (git-ignored)
```

## Security notes

- The tunnel is public; `JAM_SECRET` is what makes it private. Use 24+ random
  bytes (`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`).
- Secrets are compared in constant time; `/auth/login` needs the secret so a
  stranger cannot re-link the Host account to their own Spotify.
- Tokens never leave the laptop and are never cached (`Cache-Control: no-store`).
- Restart after editing `.env` — values are read once at boot.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `INVALID_CLIENT: Invalid redirect URI` | Redirect URI in the dashboard must match `SPOTIFY_REDIRECT_URI` character for character. |
| `401 NOT_AUTHENTICATED` | Open the `/auth/login?key=…` link on the laptop. |
| `403 … needs Spotify Premium` | The Host account must be Premium for control calls. |
| `NO_ACTIVE_DEVICE` | Start a track in Spotify Desktop, then retry. |
| Search returns nothing | Pass `&market=from_token`. |
| `/stream` → `503 STREAM_UNAVAILABLE` | With `AUDIO_SOURCE=device`, `AUDIO_DEVICE_NAME` does not match a DirectShow device — run `/api/audio-devices` and copy `name` exactly. With `loopback`, read the `error` field: it comes from the PowerShell helper. |
| `/stream` → `No audio … after 8 s` | Spotify is not playing into the cable, or the cable is muted. Set `CABLE Input` as the default playback device. |
| Host hears nothing | With `AUDIO_SOURCE=loopback` this cannot happen — audio is not re-routed. With `AUDIO_SOURCE=device`, enable *Listen to this device* on `CABLE Output` and tick *Continue running when on battery power*. |
| `/stream` → `Loopback capture did not start` | No default playback device, or the device's mix format is not one of the supported formats (16/20/24/28/32-bit PCM or 32-bit float). Play something on the default device and check `GET /api/stream/status`. |
| `Could not start ffmpeg` | ffmpeg is not on `PATH`; set `FFMPEG_PATH` in `.env`. |
| Guest audio is choppy | Lower `STREAM_BITRATE` (e.g. `96k`) or improve the host's upload. |
