# Private Spotify Jam

One laptop plays the music from its own Spotify account; everyone's phone
listens to the exact same audio and controls the same queue. Self-hosted, no
listener cap, no cloud bill, nothing stored — the server captures the host's
sound-card output directly and relays it live. No third-party music service,
no missing tracks, no playlist migration.

[![Website](https://img.shields.io/badge/website-live-1ed760?logo=githubpages&logoColor=white)](https://rahulpanchal0106.github.io/spotify-jam/)
[![Download APK](https://img.shields.io/badge/download-APK-1ed760?logo=android&logoColor=white)](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
[![Windows](https://img.shields.io/badge/host-Windows%2010%2F11-0078d4?logo=windows&logoColor=white)](QUICKSTART.md)
[![Node](https://img.shields.io/badge/node-%E2%89%A518.17-339933?logo=node.js&logoColor=white)](server/package.json)
[![Quick start](https://img.shields.io/badge/5--minute-setup-1a1a1a)](QUICKSTART.md)

**[Website](https://rahulpanchal0106.github.io/spotify-jam/)** · **[Quick start](QUICKSTART.md)** · **[Server reference](server/README.md)** · **[Releases](https://github.com/rahulpanchal0106/spotify-jam/releases)**

## What you need

- A Windows 10/11 laptop playing something. **The relay captures the host's
  sound-card output directly** — whatever the laptop plays is what the room hears:
  Spotify Desktop, YouTube, Apple Music, local files or a game. The audio comes
  from *your* Spotify account through *your* sound card, not from a third-party
  music service, so every track, playlist and 320 kbps master plays exactly as
  Spotify intended. No Spotify account is needed just to relay audio.
- A **Spotify account** if you want the app's now-playing, search, queue and
  controls — that part talks to Spotify's Web API. **Premium** is what lets a phone
  skip, queue and change volume; on a free account audio still plays, the app just
  cannot drive it.
- **Node.js 18+**.
- **A Spotify API app** — free, made in a minute at the
  [Developer Dashboard](https://developer.spotify.com/dashboard). Its **Client ID**
  and **Client Secret** are what let the server read and control playback. There is
  no shared/bundled key: without your own, the app stays unlinked.
- Guests: Android 8.0+ on arm64, no Spotify account needed. The signed APK is on
  the [releases page](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
  — nobody has to build anything.

### Machine specs

|  | Minimum | Comfortable |
| --- | --- | --- |
| Host OS | Windows 10, 64-bit | Windows 11, 64-bit |
| CPU | any 2-core x64 (2015 or newer) | 4 cores+, recent i5 / Ryzen 5 |
| Memory | 4 GB total (relay + ffmpeg ≈ 200–300 MB) | 8 GB |
| Free disk | ~400 MB | 1 GB on an SSD |
| Upload | 2 Mbps up (≈ 8 listeners at `160k`) | 10 Mbps up, wired or 5 GHz |
| Node.js | 18.17 | 20 LTS or newer |
| Spotify | free account to listen; Premium to control from the phone | Premium + Desktop app open for an always-active device |
| Power | plugged in, sleep off for the jam | Ethernet to the router |

The laptop only encodes one MP3 stream no matter how many guests join; the real
limit is upload, at roughly 20 KB/s per listener when `STREAM_BITRATE=160k`.

## 1. Install the server (Windows, one click)

```bash
git clone https://github.com/rahulpanchal0106/spotify-jam.git
cd spotify-jam
powershell -ExecutionPolicy Bypass -File server/start.ps1
```

Run that in a terminal — VS Code's built-in terminal, Windows Terminal or Git Bash.
In File Explorer you can double-click `server/start.bat` instead, but **a double-click
inside an IDE only opens the file in the editor**, so use the command above there.

The launcher checks Node.js and ffmpeg (installing both with winget if missing),
creates `server/.env` with a fresh `JAM_SECRET`, builds the server, opens the setup
wizard at `/setup`, and then opens the public tunnel.

## 2. Spotify credentials (required)

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   and **Create app**. Any name; add the redirect URI below.
2. Add this redirect URI **exactly**:

   ```
   http://127.0.0.1:8080/auth/callback
   ```

   If you change `PORT`, change this too. Login happens on the laptop because
   Spotify only accepts plain `http` for loopback, so a rotating tunnel URL never
   breaks the callback.
3. Open the app's **Settings** and copy **Client ID** and **Client Secret**.

Paste both into the setup wizard; it writes them to `server/.env` and applies them
without a restart. To do it by hand, copy the template and fill the keys:

```bash
cd server
cp .env.example .env      # JAM_SECRET, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
```

`.env.example` documents every variable. `JAM_SECRET` is the shared secret every
client sends; if you leave it blank the server generates one on first boot.

## 3. Log in to Spotify (required)

The login is what actually connects the host account. In the wizard, click
**Log in to Spotify**. By hand, open this **on the laptop**, not on a phone:

```
http://127.0.0.1:8080/auth/login?key=<JAM_SECRET>
```

The startup banner prints the same link with the secret already filled in. Tokens
are stored in `server/.data/tokens.json` (git-ignored) and refresh themselves;
delete that file to unlink the account.

Skipping this step is the most common failure: the server runs, but every `/api/*`
request and `/ws` frame answers `401 NOT_AUTHENTICATED` because it has no host token.

## Pick your setup

| You want | Run |
| --- | --- |
| Same Wi-Fi only (fastest, no tunnel) | `server/start.ps1 -Local` |
| Guest elsewhere, quick tunnel | `server/start.ps1` (default), or `npm run tunnel:apk` in `server/` |
| A link that never rotates | Named Cloudflare tunnel or Tailscale + `JOIN_ORIGIN` in `server/.env` |
| Manual install (no launcher) | see [Manual install](#manual-install) |
| Fallback audio capture | `AUDIO_SOURCE=device` + VB-CABLE — see [server/README.md](server/README.md) |

**Bandwidth:** one `STREAM_BITRATE` of upload per listener (160k ≈ 20 KB/s), so
five phones is ~100 KB/s up. Lower it to `96k` if a guest stutters.

## Install the app

Download the [latest APK](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
and open the join link or QR the server prints. The link carries the address and
the shared secret, so the app connects by itself. That is the whole guest setup —
the release APK needs no Expo Go, no Metro and no build tools.

Anyone holding the join link can control the jam. Ctrl+C in the server terminal
ends the tunnels and takes the jam off the internet.

Building the APK is a maintainer task, not a guest task. Only if you change the
app: `bash scripts/build-apk.sh` then `bash scripts/publish-apk.sh` in `mobile/`
(details in [`mobile/RELEASE.md`](mobile/RELEASE.md)).

## Manual install

```bash
cd server
cp .env.example .env      # JAM_SECRET, SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET
npm install
npm run dev
```

Then, in order: add `http://127.0.0.1:8080/auth/callback` to the Spotify app's
redirect URIs, fill the credentials in `.env`, and open
`http://127.0.0.1:8080/auth/login?key=<JAM_SECRET>` on the laptop. ffmpeg must be
on `PATH` or in `FFMPEG_PATH`. Endpoint, config and WebSocket reference:
[`server/README.md`](server/README.md).

## How it works

- **Login happens on the laptop.** Spotify only accepts plain `http` callbacks for
  loopback, so the callback stays on `127.0.0.1` and a rotating tunnel URL can
  never break it.
- **One Spotify poll, one capture.** The server polls `/me/player` once per
  interval and fans the result to all clients; one ffmpeg pipe serves every
  listener. Extra phones cost no extra requests or encoding.
- **Audio never touches disk.** ffmpeg reads the WASAPI loopback mix and writes
  MP3 straight into the HTTP responses.
- **No third-party music service.** The audio is your own Spotify's actual
  stream, captured from the sound card. Every track, playlist and 320 kbps master
  plays exactly as Spotify intended — no missing tracks, no playlist migration,
  no approximate matches from Deezer or Piped.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `INVALID_CLIENT: Invalid redirect URI` | Dashboard URI must match `SPOTIFY_REDIRECT_URI` exactly. |
| `401 NOT_AUTHENTICATED` | Finish step 3: open `/auth/login?key=<JAM_SECRET>` on the laptop. |
| `/auth/login` returns `500` | `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` are empty in `server/.env`. |
| Controls return `403` | Playback control needs Spotify Premium; on a free account audio still relays. |
| Guest audio choppy | Lower `STREAM_BITRATE`, or improve the host's upload. |
| `/stream` returns `503` | Read `error` in `GET /api/stream/status`; more in [server/README.md](server/README.md#troubleshooting). |
