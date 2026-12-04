# Quick start

## 1. Start a jam (same Wi-Fi)

```bash
cd server
npm run dev
```

Open the link it prints, or scan the QR.

## 2. Start a jam (guest is elsewhere)

```bash
cd server
npm run tunnel:apk
```

Send the guest the link it prints. Keeps working while the command runs.

## 3. Build the app

```bash
cd mobile
bash scripts/build-apk.sh
```

APK lands in `mobile/dist/`.

## 4. Share a permanent install link

```bash
cd mobile
bash scripts/publish-apk.sh
```

Prints a GitHub download link that never expires. First time only: add
`--create-repo`.

## 5. Update the app

1. In `mobile/app.json`, bump `version` and `versionCode`.
2. Run step 3.
3. Run step 4.

---

**Rules of thumb**

- No limit on listeners: share the join link with the whole group.
- The laptop must be running for a jam. Only the app download is permanent.
- `mobile/credentials/` = signing key. Never delete, never commit.
- Build details and Android Studio: [`mobile/RELEASE.md`](mobile/RELEASE.md).
