# Private Spotify Jam

A zero-cloud-cost way for a group to listen to the same music: the Host's laptop
plays Spotify Premium and relays both the audio and the controls to everyone's
phones.

There is no listener cap — the server fans one capture out to as many phones as
connect. Each phone costs one `STREAM_BITRATE` of upstream bandwidth (160k ≈
20 KB/s), so a group of 5 is about 100 KB/s up.

**Install the app:** [latest APK](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)

**Start here:** [`QUICKSTART.md`](QUICKSTART.md) — five steps, in order.

```
┌──────────────── Host laptop (Windows) ────────────────┐
│  Spotify Desktop  ──audio──▶  default speakers        │
│        ▲                          │                   │
│        │ Spotify Web API           │ WASAPI loopback   │
│  server/  /api/*  /ws  /stream ◀───┘  → ffmpeg       │
└────────────────────────┬──────────────────────────────┘
                         │ cloudflared tunnel (Phase 4)
                   ┌─────▼──────┐
                   │  mobile/   │  React Native + RN Track Player (Phase 3)
                   └────────────┘
```

## Layout

| Path | Status | What it is |
| --- | --- | --- |
| `server/` | **Phases 1–2 complete** | Express + TypeScript relay: Spotify OAuth with auto-refresh, `/api/now-playing`, `/api/search`, `/api/queue`, `/api/controls`, WebSocket broadcaster every 2 s, shared-secret auth, and `/stream` (live MP3 captured from the default playback device via ffmpeg). |
| `mobile/` | **Phase 3 + APK release** | Expo app: setup screen, Now Playing with live progress, remote controls, search, queue, and the audio stream via `expo-audio`. Ships as a signed release APK (`mobile/RELEASE.md`). |
| scripts | Phase 4 | One-command launch of the server + `cloudflared` quick tunnel. |

## Quick start (Phases 1–2)

**Windows, one click:** install [Node.js 18+](https://nodejs.org/), then
double-click **`server/start.bat`**. It sets up ffmpeg, builds the server, opens
a browser setup wizard (create the Spotify app, paste the Client ID/Secret, log
in) and opens the public tunnel. Nothing else to configure by hand.

Manual path:

```bash
cd server
# 1. put JAM_SECRET + SPOTIFY_CLIENT_ID/SECRET in .env
# 2. add http://127.0.0.1:8080/auth/callback to your Spotify app's redirect URIs
npm install
npm run dev
# 3. open the Login URL printed at startup — the secret is already in it
# 4. leave your normal speakers/headphones as the default device — /stream
#    records that output mix directly (no virtual cable needed)
```

Full details, endpoint reference and WebSocket protocol: [`server/README.md`](server/README.md).

## Run the app on your phone (Phase 3)

```bash
# terminal 1 — server on the LAN so the phone can reach it
cd server
HOST=0.0.0.0 npm run dev      # prints the join URL + join QR

# terminal 2 — Metro / Expo dev server (needs Node 22+)
cd mobile
bash start-app.sh             # or: npx expo start --lan
```

1. Install **Expo Go** on the Android phone and join the same Wi-Fi.
2. On the laptop, scan the **join QR** the server prints (or open the printed
   `http://<laptop-ip>:8080/join?key=…` URL and share it with the guest).
3. That link already carries the address and `JAM_SECRET`, so the app connects
   and joins the jam by itself — nothing to type.
4. Play something in Spotify Desktop on the laptop: the phone mirrors it and the
   **Now** tab plays the live stream.

The QR encodes `exp://<laptop-ip>:8081/--/join?server=…&key=…`, so the phone must
be able to reach **both** 8080 (server) and 8081 (Metro). If `EXPO_PORT` differs
from 8081, set it in `server/.env` so the join link points at the right port.
Manual entry still works from the app's setup screen as a fallback.

## Join from anywhere (Cloudflare Quick Tunnel)

The server must stay on the laptop — it captures the laptop's own audio — so
internet access is a tunnel, not a deployment.

```bash
# one command: Metro tunnel → Metro → API tunnel → jam server → join QR
cd server
npm run tunnel
```

It prints the two random `https://….trycloudflare.com` origins plus a join link
and QR:

```
Guest link  https://<random>.trycloudflare.com/join?key=…
App link    exp://<random>.trycloudflare.com/--/join?server=https%3A%2F%2F…&key=…
```

Send the guest link (or let them scan the QR) and the app joins over the
internet — the phone can be on mobile data, no shared Wi-Fi needed.

With the release APK installed nobody needs Metro, so only one tunnel is needed:

```bash
cd server
npm run tunnel:apk     # one tunnel on 8080; the QR opens the join page
```

- In Expo Go mode (`npm run tunnel`) two tunnels are required: **8081** serves the
  JS bundle (Metro) and **8080** serves the API, the WebSocket and the audio
  stream. `EXPO_PACKAGER_PROXY_URL` makes Metro advertise the tunnel host instead
  of the LAN IP, so Expo Go never tries to reach `192.168.x.x`.
- Quick-tunnel URLs are random and rotate on every run, so each session has a new
  QR. For stable links use a named Cloudflare tunnel or Tailscale and set
  `JOIN_ORIGIN` / `EXPO_ORIGIN` in `server/.env` instead.
- Metro must **not** already be running: it has to start with the tunnel URL, so
  stop any `expo start` first. The command reuses a server already on 8080.
- Anyone holding the link can control the jam (the secret travels inside it).
  Ctrl+C ends the tunnels and takes the jam off the internet.
- 160 kbps is ~20 KB/s upstream; drop `STREAM_BITRATE` to `96k` if the far end
  stutters, and expect a few extra seconds of first-buffer delay.
- `cloudflared` is bundled at `server/tools/cloudflared.exe` (git-ignored).

## Build the release APK

The guest runs an installed app, so neither Expo Go nor Metro is involved.

```bash
cd mobile
bash scripts/build-apk.sh        # → dist/spotify-jam-<version>-arm64.apk
bash scripts/publish-apk.sh      # → permanent GitHub release download link
```

`build-apk.sh` builds inside `%TEMP%\jam-apk\mobile`: this workspace path is long
enough that CMake/ninja fail with *"Filename longer than 260 characters"*, and
Java resolves `subst` drives back to the real path, so a short build directory is
the only reliable fix. `publish-apk.sh --create-repo` does the one-time repo
creation; see [`mobile/RELEASE.md`](mobile/RELEASE.md) for Android Studio and
signing details, and [`QUICKSTART.md`](QUICKSTART.md) §4 for the link options.

- Identity lives in `mobile/app.json`: **Spotify Jam**, package
  `com.rahul.spotifyjam`, deep-link scheme `spotifyjam`, version `1.0.0` /
  `versionCode 1`. Bump both for a new release; Android refuses to update an
  installed app with the same or lower `versionCode`.
- Signing: `mobile/credentials/release.keystore` and `keystore.properties`
  (git-ignored, 4096-bit RSA, 30 years). **Keep them** — updates must be signed
  with the same key or Android rejects them. If the properties file is missing,
  `assembleRelease` falls back to the debug key.
- Native project: `mobile/android/` is generated by
  `npx expo prebuild --platform android`. The release signing block is patched
  into `android/app/build.gradle`, so `prebuild --clean` would remove it.
- Toolchain used: JDK 17, SDK platform 37 + build-tools 37.0.0, NDK
  27.1.12297006, CMake 3.22.1 and Node 22 for the bundle step — `build-apk.sh`
  exports all of that. The APK is arm64-only.
- Join links: `spotifyjam://join?server=…&key=…`, plus an `intent://` variant the
  `/join` page uses so Chrome hands the link to the installed app.

Windows Firewall must allow inbound TCP **8080** (server) and **8081** (Metro) on
the private network. `AUDIO_SOURCE` stays `loopback`, so nothing is re-routed and
the laptop keeps playing through its own speakers as usual.

## Design decisions

- **Login happens on the laptop, not through the tunnel.** Spotify only accepts
  `http` redirect URIs for loopback addresses, so the callback stays at
  `http://127.0.0.1:8080/auth/callback` and a rotating quick-tunnel URL never
  invalidates the app configuration.
- **One Spotify poll for everyone.** The server polls `/me/player` once per
  interval and fans the result out over `/ws`, so N listeners still cost one
  request.
- **Progress is extrapolated on the client** from `fetchedAt`, so the bar moves
  smoothly between 2-second frames.
- **Audio never touches disk**: ffmpeg reads the WASAPI loopback mix and writes
  straight into the HTTP responses — no file, no buffered segments.
- **One capture, many listeners.** Windows DirectShow lets a single process own
  the device, so the relay opens ffmpeg once and fans its MP3 frames out to every
  `/stream` client instead of spawning one encoder per phone.
- **MP3, not Opus.** `react-native-track-player` plays `audio/mpeg` from a URL
  with no container or manifest handling; the bandwidth difference over a 2-person
  stream does not justify that complexity.
