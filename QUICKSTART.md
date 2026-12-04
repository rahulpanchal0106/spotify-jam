# Quick start

## 1. Start the server

Specs in short: Windows 10/11 64-bit, 2 cores and 4 GB RAM minimum (4 cores / 8 GB
is comfortable), ~400 MB free disk, and 2 Mbps of upload for a handful of phones —
about 20 KB/s per listener at `160k`. Guests need no Spotify account.

You need Node.js 18+, and a **Spotify API app** (Client ID + Secret) — step 2.
Clone the repo and run the launcher in a terminal (VS Code terminal, Windows
Terminal or Git Bash):

```bash
git clone https://github.com/rahulpanchal0106/spotify-jam.git
cd spotify-jam
powershell -ExecutionPolicy Bypass -File server/start.ps1
```

Double-clicking `server/start.bat` also works from File Explorer, but a
double-click **inside an IDE only opens the file in the editor** — use the
command above there.

The launcher installs ffmpeg if needed, writes `server/.env` with a new
`JAM_SECRET`, builds the server, opens the **setup wizard** and then the public
tunnel. Same Wi-Fi only, skip the tunnel:

```powershell
powershell -ExecutionPolicy Bypass -File server/start.ps1 -Local
```

## 2. Spotify credentials and login (both required)

In the wizard at `/setup`:

1. Open [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard),
   create an app, and add the redirect URI it shows —
   `http://127.0.0.1:8080/auth/callback`, character for character.
2. Copy the app's **Client ID** and **Client Secret** into the wizard. They go to
   `server/.env` and apply without a restart.
3. Click **Log in to Spotify** and approve the consent screen.

Step 3 is the actual Spotify connection. Without it every API call returns
`401 NOT_AUTHENTICATED`. Doing it by hand means filling
`SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` in `server/.env` (copy
`server/.env.example`) and opening, on the laptop:

```
http://127.0.0.1:8080/auth/login?key=<JAM_SECRET>
```

Manual install: [`README.md` § Manual install](README.md#manual-install).

## 3. Start a jam

| Situation | Command (in `server/`) |
| --- | --- |
| Same Wi-Fi | `npm run dev` |
| Guest elsewhere | `npm run tunnel:apk` |
| Stable URL | Named tunnel / Tailscale + `JOIN_ORIGIN` in `.env` |

## 4. Guests join

Install the [latest APK](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
from the releases page — no Expo Go, no Metro, no build steps. Then open the link
the server prints, or scan the QR; it carries the address and secret, so the app
joins by itself.

The laptop must stay on and the terminal open for the whole jam. Lower
`STREAM_BITRATE` to `96k` if a guest stutters.

---

- Endpoint, config and capture reference: [`server/README.md`](server/README.md)
- Changing the app (maintainers): [`mobile/RELEASE.md`](mobile/RELEASE.md)
