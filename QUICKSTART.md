# Quick start

## 1. Install the server (Windows, one click)

1. Install [Node.js 18+](https://nodejs.org/).
2. Double-click **`server/start.bat`**, or run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File server/start.ps1
   ```

It installs ffmpeg, writes `server/.env` with a new `JAM_SECRET`, builds the
server, opens the **setup wizard** and then the public tunnel.

In the wizard: create a Spotify app, paste the **Client ID** and **Secret**, add
the redirect URI it shows, click **Log in to Spotify**. No `.env` editing, no
login URL to copy.

Same Wi-Fi only — skip the tunnel:

```powershell
powershell -ExecutionPolicy Bypass -File server/start.ps1 -Local
```

Manual install: [`README.md` § Manual install](README.md#manual-install).

## 2. Start a jam

| Situation | Command (in `server/`) |
| --- | --- |
| Same Wi-Fi | `npm run dev` |
| Guest elsewhere | `npm run tunnel:apk` |
| Stable URL | Named tunnel / Tailscale + `JOIN_ORIGIN` in `.env` |

Open the link it prints, or scan the QR. Guests install the
[latest APK](https://github.com/rahulpanchal0106/spotify-jam/releases/latest)
first; the link carries the address and secret, so the app joins by itself.

The laptop must stay on and the terminal open for the whole jam. Lower
`STREAM_BITRATE` to `96k` if a guest stutters.

## 3. Build and publish the app

```bash
cd mobile
bash scripts/build-apk.sh        # -> dist/spotify-jam-<version>-arm64.apk
bash scripts/publish-apk.sh      # -> permanent GitHub release link (--create-repo first time)
```

Bump `version` and `versionCode` in `mobile/app.json` before each release.

---

- Endpoint, config and capture reference: [`server/README.md`](server/README.md)
- Signing, toolchain, Android Studio: [`mobile/RELEASE.md`](mobile/RELEASE.md)
- Never delete or commit `mobile/credentials/` — it is the signing key.
