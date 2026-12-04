# Private Spotify Jam

One laptop plays Spotify Premium; everyone's phone listens to the same audio and
controls the same queue. Self-hosted, no listener cap, no cloud bill, nothing
stored — the server captures the host's own output and relays it live.

[![Download APK](https://img.shields.io/badge/download-APK-1ed760?logo=android&logoColor=white)](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
[![Windows](https://img.shields.io/badge/host-Windows%2010%2F11-0078d4?logo=windows&logoColor=white)](QUICKSTART.md)
[![Node](https://img.shields.io/badge/node-%E2%89%A518.17-339933?logo=node.js&logoColor=white)](server/package.json)
[![Quick start](https://img.shields.io/badge/5--minute-setup-1a1a1a)](QUICKSTART.md)

**[Website](docs/index.html)** · **[Quick start](QUICKSTART.md)** · **[Server reference](server/README.md)** · **[Build the APK](mobile/RELEASE.md)**

## Install the server (Windows, one click)

1. Install [Node.js 18+](https://nodejs.org/).
2. Double-click **`server/start.bat`** in the cloned repo.

That is the whole install. It installs ffmpeg, creates `server/.env` with a fresh
`JAM_SECRET`, builds the server, opens a **setup wizard** in your browser and then
opens the public tunnel.

In the wizard you create a Spotify app, paste its **Client ID** and **Secret**
(it writes them to `.env` and applies them without a restart), and click **Log in
to Spotify**. No `.env` editing, no copying login URLs.

From a terminal, the launcher is:

```powershell
powershell -ExecutionPolicy Bypass -File server/start.ps1
```

## Pick your setup

| You want | Run |
| --- | --- |
| Same Wi-Fi only (fastest, no tunnel) | `server/start.ps1 -Local` |
| Guest elsewhere, quick tunnel | `server/start.ps1` (default), or `npm run tunnel:apk` in `server/` |
| A link that never rotates | Named Cloudflare tunnel or Tailscale + `JOIN_ORIGIN` in `server/.env` |
| Manual install (no launcher) | see [Manual install](#manual-install) |
| Fallback audio capture | `AUDIO_SOURCE=device` + VB-CABLE — see [server/README.md](server/README.md) |

Phone requirements: Android, arm64. The release APK needs no Expo Go and no Metro.

**Bandwidth:** one `STREAM_BITRATE` of upload per listener (160k ≈ 20 KB/s), so
five phones is ~100 KB/s up. Lower it to `96k` if a guest stutters.

## Install the app

Download the [latest APK](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
and open the join link or QR the server prints. The link carries the address and
the shared secret, so the app connects by itself.

Anyone holding the join link can control the jam. Ctrl+C in the server terminal
ends the tunnels and takes the jam off the internet.

## Manual install

```bash
cd server
cp .env.example .env      # JAM_SECRET, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
npm install
npm run dev
```

Add `http://127.0.0.1:8080/auth/callback` to the Spotify app's redirect URIs, then
open the login URL printed at startup. ffmpeg must be on `PATH` or in
`FFMPEG_PATH`. Endpoint, config and WebSocket reference:
[`server/README.md`](server/README.md).

## Build and publish the APK

```bash
cd mobile
bash scripts/build-apk.sh        # -> dist/spotify-jam-<version>-arm64.apk
bash scripts/publish-apk.sh      # -> permanent GitHub release link
```

Bump `version` and `versionCode` in `mobile/app.json` for every release; Android
rejects an update with the same or a lower `versionCode`. Keep
`mobile/credentials/` — updates must be signed with the same key. Signing and
toolchain details: [`mobile/RELEASE.md`](mobile/RELEASE.md).

## How it works

- **Login happens on the laptop.** Spotify only accepts plain `http` callbacks for
  loopback, so the callback stays on `127.0.0.1` and a rotating tunnel URL can
  never break it.
- **One Spotify poll, one capture.** The server polls `/me/player` once per
  interval and fans the result to all clients; one ffmpeg pipe serves every
  listener. Extra phones cost no extra requests or encoding.
- **Audio never touches disk.** ffmpeg reads the WASAPI loopback mix and writes
  MP3 straight into the HTTP responses.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `INVALID_CLIENT: Invalid redirect URI` | Dashboard URI must match `SPOTIFY_REDIRECT_URI` exactly. |
| `401 NOT_AUTHENTICATED` | Open the login link on the laptop. |
| Controls return `403` | The host account needs Spotify Premium. |
| Guest audio choppy | Lower `STREAM_BITRATE`, or improve the host's upload. |
| `/stream` returns `503` | Read `error` in `GET /api/stream/status`; more in [server/README.md](server/README.md#troubleshooting). |
