# TrackFM for Android

A small native app (about 20 KB, no third-party libraries) that wraps your TrackFM server's web app
in a full-screen Android WebView. All your data stays on your server; the app is a window onto it.

- First launch asks for the server address, e.g. `http://192.168.1.20:3000` on your home Wi-Fi, or
  `https://trackfm.example.com` for a hosted server. You can change it later in **Settings → Change server**.
- File uploads (Spotify import), CSV/JSON export downloads, the Android back button,
  and Spotify sign-in all work inside the app. Other links open in your browser.
- Needs Android 8.0 or newer.

## Install

Copy `app-debug.apk` to your phone and open it. Android will ask you to allow installs from
that source (your browser or file manager) the first time.

## Build

Needs JDK 17+, Gradle 8.13+ and the Android SDK (platform 35, build-tools 35).

```sh
cd android
echo "sdk.dir=/path/to/android-sdk" > local.properties   # or set ANDROID_HOME
gradle assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

Every push that changes `android/` also builds the APK in GitHub Actions. Download it from the
run's **Artifacts**.

### Signing

Debug builds use the committed `app/debug.keystore`. Its password (`android`) is deliberately public,
so every build can be installed over the last one, whoever built it. That's fine for
installing on your own phone. Before you give the app to other people or publish it, sign a release build with your own
private key:

```sh
keytool -genkeypair -keystore ~/trackfm-release.jks -alias trackfm -keyalg RSA -keysize 2048 -validity 10000
TRACKFM_KEYSTORE=~/trackfm-release.jks TRACKFM_KEYSTORE_PASSWORD=… gradle assembleRelease
```
