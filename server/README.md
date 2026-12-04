# Server reference

The laptop-side relay: Spotify OAuth, `/api/*` control endpoints, a `/ws`
broadcaster and `/stream` live audio. No audio is stored and no cloud service is
involved.

**Just installing? Use [`server/start.bat`](start.bat)** and the browser wizard.
Double-click it in File Explorer, or run
`powershell -ExecutionPolicy Bypass -File server/start.ps1` from a terminal — a
double-click inside an IDE only opens the file in an editor. The steps below are
the manual path (`.env` + `/auth/login`) and the full reference.

## 1. Spotify app (one time)

1. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Add this redirect URI exactly (change the port if you change `PORT`):

   ```
   http://127.0.0.1:8080/auth/callback
   ```

   Spotify accepts plain `http` for loopback, which is why login happens on the
   laptop — a rotating tunnel URL can never break it.
3. Enable **Web API** access, then copy the **Client ID** and **Client secret**.

Both are required. With them empty, `/auth/login` answers `500` and every
`/api/*` call fails with `401 NOT_AUTHENTICATED`.

## 2. Configure

```bash
cd server
cp .env.example .env
```

| Variable | Meaning |
| --- | --- |
| `JAM_SECRET` | Shared secret every client sends as `x-jam-secret`. Generated for you on first boot if missing. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | From the dashboard app above. |
| `PORT` / `HOST` | Defaults `8080` / `127.0.0.1` (correct when the tunnel runs here). |
| `POLL_INTERVAL_MS` | WebSocket broadcast cadence, default `2000`. Keep ≥ `1000` — Spotify rate-limits per app. |
| `STREAM_BITRATE` | MP3 bitrate, default `160k`. Drop to `96k` for slow guest links. |
| `AUDIO_SOURCE` | `loopback` (default) or `device` for the virtual-cable fallback. |
| `AUDIO_DEVICE_NAME` | `AUDIO_SOURCE=device` only: exact DirectShow name of the cable. |
| `SPOTIFY_DEVICE_ID` | Optional: pin control to the laptop's Spotify Desktop device. |
| `JOIN_ORIGIN` / `EXPO_ORIGIN` | Set when using a stable tunnel so printed links use it. |
| `FFMPEG_PATH` | Only if ffmpeg is not on `PATH`. |

Values are read once at boot — restart after editing `.env`.

## 3. Run and log in

```bash
npm install
npm run dev        # tsx watch, http://127.0.0.1:8080
# or: npm run build && npm start
```

**Required step — nothing talks to Spotify until it is done.** Open
`http://127.0.0.1:8080/auth/login?key=<JAM_SECRET>` on the laptop and approve the
consent screen. The startup banner prints the same URL with the secret filled in,
and the setup wizard's *Log in to Spotify* button is this endpoint. Tokens land in
`server/.data/tokens.json` (mode `0600`, git-ignored) and auto-refresh; delete that
file to unlink the account.

Check it:

```bash
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/health
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/stream/status
```

## 4. Audio capture

### Default — WASAPI loopback

The captured source is whatever the laptop plays, so Spotify Desktop is optional:
a browser, a local player or a game relays just as well. Spotify is only required
for the `/api/now-playing`, `/api/queue` and `/api/controls` endpoints.

No virtual cable, no Windows settings. `tools/wasapi-loopback.ps1` opens a
loopback stream on the **default playback device** and pipes stereo PCM
(16/20/24/28/32-bit integer or 32-bit float) into ffmpeg:

```
Spotify --> default speakers -->(also)--> WASAPI loopback --> ffmpeg --> /stream
```

The host keeps hearing everything normally. Set your normal speakers/headphones
as the default device, play something in Spotify Desktop, then load
`/stream?key=…` — or let the app do it. `GET /api/stream/status` should report
`"source":"loopback"` and `"running":true`.

- The guest hears the whole output mix, system sounds included.
- `Stereo Mix` is not usable — Windows never exposes it to DirectShow.
- Silence is emitted when nothing is playing, so the stream does not time out.
- The helper is compiled on first use, so the first `/stream` request is ~1 s slower.

### Fallback — virtual cable (`AUDIO_SOURCE=device`)

Only if loopback does not work on your machine. Install [VB-CABLE](https://vb-audio.com/Cable/)
as administrator, reboot, set **CABLE Input** as the default playback device, then
open **More sound settings → Recording → CABLE Output → Properties → Listen** and
tick **Listen to this device** with your headphones as the playback target. Tick
*Continue running when on battery power*, and never point it back at the cable.

Get the exact device name and put it in `AUDIO_DEVICE_NAME`:

```bash
curl -H "x-jam-secret: $JAM_SECRET" http://127.0.0.1:8080/api/audio-devices
```

## Endpoints

All `/api/*` routes require `x-jam-secret` (or `?key=` where headers are impossible).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | Liveness + whether the host token exists. |
| GET | `/api/now-playing` | Normalised playback state (track, device, progress, shuffle/repeat). |
| GET | `/api/search?q=&limit=` | Track search, `limit` 1–50. Add `&market=from_token` for local results. |
| GET | `/api/queue` | Upcoming queue plus the current item. |
| POST | `/api/queue` | `{ "uri": "spotify:track:…" }` or `{ "uris": [...] }` (max 25). |
| POST | `/api/controls` | `action`: `play`, `pause`, `next`, `previous`, `seek` (`positionMs`), `volume` (`volumePercent`), `shuffle`/`repeat` (`state`), `playTrack` (`uri`). |
| GET | `/api/devices` | Spotify devices + the pinned id. |
| GET | `/api/audio-devices` | DirectShow devices for `AUDIO_SOURCE=device`. |
| GET | `/api/stream/status` | Running?, source, listeners, bytes sent, last error. |
| GET | `/stream` | Live `audio/mpeg`. `?key=` accepted; `503` JSON if capture cannot start. |
| GET | `/auth/login?key=` | Starts OAuth (secret required so nobody re-links the host account). |
| GET | `/auth/callback` | Spotify redirect target, guarded by the one-time `state`. |
| GET | `/setup?token=` | First-run wizard. Token is printed at boot and required. |
| WS | `/ws` | Frames: `hello`, `now-playing`, `status`, `error` — one shared Spotify poll for all clients. |

Clients smooth the progress bar locally:
`progress = progressMs + (isPlaying ? Date.now() - fetchedAt : 0)`. Dead sockets
are dropped after a missed 30 s heartbeat, so a phone that slept reconnects.

### Stream behaviour

- One ffmpeg capture fans out to every listener; extra phones cost no encoding.
- Capture survives a reconnect for 15 s after the last listener leaves.
- A slow listener is dropped chunks past 1.5 MB — it never stalls the others.
- Live source: `Accept-Ranges: none`, no seeking.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `INVALID_CLIENT: Invalid redirect URI` | Dashboard URI must match `SPOTIFY_REDIRECT_URI` character for character. |
| `401 NOT_AUTHENTICATED` | Open the login link on the laptop. |
| `403 … needs Spotify Premium` | Skip/queue/volume need Premium on the host account; relaying audio does not. |
| `NO_ACTIVE_DEVICE` | Start a track in Spotify Desktop, then retry. |
| Search returns nothing | Add `&market=from_token`. |
| `/stream` → `503 STREAM_UNAVAILABLE` | `device`: name mismatch, re-run `/api/audio-devices`. `loopback`: read `error`, it comes from the PowerShell helper. |
| `/stream` → `Loopback capture did not start` | No default playback device, or an unsupported mix format. Play something and check `/api/stream/status`. |
| `Could not start ffmpeg` | Set `FFMPEG_PATH` in `.env`. |
| Guest audio choppy | Lower `STREAM_BITRATE` or improve the host's upload. |

## Security

The tunnel is public — `JAM_SECRET` is what keeps it private. Use 24+ random bytes:

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Secrets are compared in constant time, tokens never leave the laptop, and API
responses are `Cache-Control: no-store`.
