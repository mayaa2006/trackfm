# TrackFM for Android

A standalone, single-person TrackFM. Everything runs on the phone: no server, no account.

- **Your history lives on the phone**, in the app's own SQLite database. Uninstalling deletes it, so use
  *Settings → Back up (JSON)* now and then. Backups land in Downloads and can be imported again.
- **Import your Spotify history** on the Import page: pick the zip (or the JSON files) from Spotify's
  "Extended streaming history" download.
- **Phone scrobbling.** With notification access turned on, TrackFM records what music apps on the
  phone play (Spotify, YouTube Music, Apple Music, Deezer, Tidal, Poweramp and others), even while
  TrackFM is closed. A song counts once half of it has played, or 4 minutes, whichever comes first;
  songs under 30 seconds never count. You can switch individual apps on or off in Settings.
- **Cover art** is looked up from Deezer, then iTunes. That's the only network use. Images are cached on
  the phone shrunk to screen size (250 px thumbnails, 500 px page headers) as WebP at quality 90, about
  11 KB and 34 KB each, and deleted after 30 days. *App info → Storage → Clear cache* empties it at any time.

## Install

1. Copy `TrackFM.apk` to the phone and open it. Allow installing from that source when asked.
2. Open TrackFM, pick a name, then go to **Settings → Phone scrobbling → Turn on** and switch TrackFM on.
3. **Android 13 and later:** the switch may be greyed out as a "Restricted setting", because the app
   didn't come from the Play Store. Tap **App info** in TrackFM's settings, then the **⋮** menu,
   then **Allow restricted settings**, and try again.
4. Some phones (Samsung, Xiaomi, OnePlus…) stop background services aggressively. If scrobbles go
   missing, set TrackFM's battery usage to *Unrestricted* in App info.

## How it works

The web UI from `public/` is bundled into the APK and served from `https://trackfm.local/`, an
address that only exists inside the app's WebView. The server's own route code (`src/routes/api.js`)
runs inside the page, built by `scripts/build-mobile.mjs` with small shims (`mobile/`) standing in
for Express and node:sqlite. Its database calls go synchronously through `window.TrackFMNative`
(`NativeBridge.java`) to Android's SQLite (`Db.java`).

`ScrobbleListener.java` is a notification listener that watches the phone's media sessions;
`PlayTracker.java` decides when a play counts and `Catalog.java` writes it into the same tables.

## Build

Needs Node 22, JDK 17+, Gradle 8.14 and the Android SDK (platform 35).

```sh
npm ci
npm run build:mobile                       # bundles the web app into app/src/main/assets
cd android
gradle testDebugUnitTest assembleDebug     # → app/build/outputs/apk/debug/app-debug.apk
```

`npm run preview:phone` runs the bundled app in a desktop browser with a fake phone bridge, which is
handy for working on the UI. The debug build is signed with `app/debug.keystore`, so updates install
over each other. For your own key set `TRACKFM_KEYSTORE`, `TRACKFM_KEYSTORE_PASSWORD`,
`TRACKFM_KEY_ALIAS` and `TRACKFM_KEY_PASSWORD` and run `gradle assembleRelease`.
