# SINGO — Social, Reels, Voice & Movies

SINGO is a mobile-first social media platform delivered as an installable web app (PWA) and a
native-shell-ready project (Capacitor Android/iOS source). Branding, icons, typography and UI
are original SINGO — no third-party watermarks or demo branding appear anywhere in the interface
or in exported media.

## Features

| Area | What is implemented |
| --- | --- |
| Accounts | Register/login (email or phone), hashed passwords, follow, private accounts with follow requests, block, profile editing |
| Multi-account | Long-press the profile avatar → animated switcher: switch account, add existing account, create new account; separate profile/messages/posts per account |
| Posts & Reels | Photo carousel, video posts, 9:16 reels, captions, tags/mentions, collaboration posts, likes, saves, shares, comments, view tracking, explore grids |
| Stories | Photo/video/text stories with music, reactions, replies, 24h expiry |
| AI content animation | Real signal extraction in the browser (frame motion, brightness, colourfulness, audio energy, beat peaks, speech ratio) + caption keywording → server classifier (comedy, action, gaming, romance, cinematic, music, lifestyle, food/travel…) → synchronized emoji/sticker/text cue timeline. Owner can toggle each cue, change motion/intensity or disable effects before publishing; playback is synced to real media time |
| Voice messaging | Real microphone recording (MediaRecorder), live waveform capture, duration, play/pause, playback speed (1×/1.5×/2×), realtime delivery via Socket.IO, stored audio served back for both sender and receiver |
| Chat | Text, emoji, GIF/stickers, images, video, shared posts/reels (tap to open), voice notes, gifts, replies, reactions, typing indicators, online presence, read receipts |
| Virtual gifts | Animated gift catalog, inventory, sending inside chat, history, realtime gift banner + notification |
| Push notifications | VAPID web-push with service worker (`sw.js`), background delivery, deep links to post/reel/profile/chat, per-type preferences, unread counters |
| Recommendations | Weighted scoring from watch/completion, likes, comments, saves, shares, interest profile, content category, creator affinity, freshness and skip penalties, with new-creator boost and de-duplication of seen posts |
| Music | Spotify Client Credentials flow using the credentials from the supplied PDF; track search, 30s preview playback + Spotify embed in Reels, plus uploaded-audio fallback with start/end trim |
| Movies | Full-movie viewer backed by the Internet Archive public-domain catalog: browse, search, paging, detail, poster, metadata and in-page streaming player |
| UI/UX | AMOLED dark + light themes, soft-bubble glass cards, floating pill bottom nav, micro-animations, loading skeletons, reduced-motion and low-data settings |

## Run locally

```bash
npm install
npm start            # http://localhost:3000
npm test             # end-to-end API checks (spawns a real server on a temp data dir)
```

Node 20+ is required. Data (SQLite file + uploads) is stored in `./data`; override with `DATA_DIR`.

## Environment variables

All optional — sensible defaults are built in for the supplied credentials.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 3000) |
| `DATA_DIR` | SQLite + uploads directory |
| `AUTH_SECRET` | HMAC secret for session tokens (auto-generated if absent) |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | Spotify app credentials (defaults come from the supplied PDF 3) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Web-push keys (auto-generated if absent) |
| `MAX_UPLOAD_MB` | Upload limit (default 150) |

On AppJet hosting, add these under **Settings → Environment variables** if you want to rotate the
Spotify credentials or set a fixed `AUTH_SECRET`; the deployed app receives saved values automatically.

## Get the Android APK

The Android build is automated on GitHub Actions — no Android SDK needed on your computer:

1. Push any commit to the `appjet` branch, or open the repo's **Actions** tab → *Build SINGO Android APK* → **Run workflow**.
2. When the run is green, download **`app-debug.apk`** from the run's **Artifacts** section, or from the rolling **Releases → "SINGO Android APK (debug)"** page.
3. Copy the APK to your Android phone, allow "install from unknown sources" and install it. The shell opens the live hosting URL from `capacitor.config.json` (`server.url`), so app updates ship instantly without reinstalling.

The workflow (`.github/workflows/android-apk.yml`) installs Capacitor 9 and the Android SDK on the
runner, replaces the launcher icons with the SINGO icon set from `public/icons/`, syncs and runs
`./gradlew assembleDebug`. It produces a **debug** APK for direct install/testing; publishing to the
Play Store additionally requires a signed release keystore.

If the hosted URL ever changes, update `server.url` in `capacitor.config.json` and let the workflow
rebuild. With no GitHub at all: open the hosted URL on the phone and use **Add to Home screen**
(full PWA with standalone icon and offline shell), or paste the URL into pwabuilder.com to download
a signed APK/AAB.

## Native Android / iOS shell (manual build, source-only)

Native compilation is not performed by AppJet — build the shell on a machine with the Android SDK / Xcode:

```bash
npm i -D @capacitor/cli @capacitor/core @capacitor/android
npx cap add android
# set server.url in capacitor.config.json to your deployed SINGO URL (live-updating shell)
npx cap sync android
npx cap open android      # then Build → Generate Signed APK in Android Studio
```

The launcher icon set is in `public/icons/` (`icon-192.png`, `icon-512.png`,
`icon-maskable-512.png`); copy them into `android/app/src/main/res/mipmap-*` after `cap add`.

For the fastest phone install without a build machine, open the hosted URL in Chrome/Safari and
choose **Add to Home screen** — SINGO is a full PWA with standalone display, icons and offline shell.
