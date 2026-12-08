# TrackFM

A self-hosted music scrobbler and listening-stats app, in the spirit of Last.fm. It can also **import your complete listening history from the data Spotify gives you on request**.

## Features

- **Spotify history import.** Upload the `.zip` Spotify emails you, or the JSON files inside it. Both export formats work:
  - *Extended streaming history* (`Streaming_History_Audio_*.json` / `endsong_*.json`) covers your whole account lifetime and includes albums.
  - *Account data* (`StreamingHistory_music_*.json` / `StreamingHistory*.json`) covers only the last year.

  Podcasts, audiobooks and plays under 30 seconds are skipped (the threshold is configurable). Each scrobble is stamped with the track's *start* time. Re-importing the same files never creates duplicates, and plays already scrobbled another way are matched within a configurable window. Every import can be undone.
- **Scrobbling.**
  - **Last.fm-compatible API** at `/2.0/`: `auth.getMobileSession`, the browser `auth.getToken`/`auth.getSession` flow, `track.scrobble`, `track.updateNowPlaying`, `track.love`/`unlove` and `user.getInfo`.
  - **ListenBrainz-compatible API** at `/1/`: `submit-listens` and `validate-token`. This works with the Web Scrobbler browser extension, Navidrome, Jellyfin, multi-scrobbler and others.
  - **Live Spotify sync** (optional): polls each connected user's recently played tracks every 3 minutes.
  - **Manual scrobbles**, plus editing and deleting scrobbles.
- **Library and charts.** Recent tracks with "now playing", top artists/albums/tracks for 7/30/90/180/365 days, all time or any year, and loved tracks.
- **Stats.** Totals, listening time, scrobbles over time, listening clock, days of the week, year by year, artists discovered and scrobble sources.
- **Artist, album and track pages.** Listener and scrobble counts, your own history, top listeners, and "similar artists". Similar artists are learned from what people on this server play within half an hour of each other, so they work even with one user.
- **Social.** Follow people, a feed of what they're playing, taste compatibility scores, server-wide charts, user tags on artists, and private profiles.
- **Cover art and artist pictures.** These come from Spotify (if keys are set), Deezer, iTunes and MusicBrainz/Cover Art Archive. Only the image URLs are stored in SQLite; images load straight from those services.
- **Android app.** A standalone app in [`android/`](android/README.md): everything runs and is stored on the phone, no server needed, and it scrobbles what your music apps play automatically.
- **Your data.** CSV/JSON export, delete all scrobbles, delete account.

## Running it

Requires Node.js 22.13+. It uses the built-in `node:sqlite`, so there's no native build step.

```sh
npm install
npm start          # http://localhost:3000
npm test
```

### Configuration (environment variables)

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `PUBLIC_URL` | `http://localhost:PORT` | The URL people use to reach the server. Used for links and the Spotify redirect. Cookies are marked `Secure` when this is `https://`. |
| `DATABASE_FILE` | `data/trackfm.db` | SQLite database file. Back this file up. |
| `ALLOW_SIGNUPS` | `true` | Set `false` to allow only the first account (a personal server). |
| `MAX_UPLOAD_MB` | `500` | Per-file upload limit for imports. |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | — | Enable live Spotify scrobbling (see below). Also used as the first source for artwork. |
| `ARTWORK` | on | Set `off` to stop looking up cover art from outside services. |
| `ARTWORK_CONTACT` | — | Optional contact (email or URL) sent in the User-Agent to MusicBrainz, which asks clients to identify themselves. |

### Live Spotify scrobbling (optional)

1. Create an app at <https://developer.spotify.com/dashboard>.
2. Add the redirect URI `PUBLIC_URL/api/spotify/callback`.
3. Set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.

Users can then connect Spotify from **Settings**. In development mode, Spotify only allows users you add to the app's allowlist.

## Connecting scrobblers

All of this is also shown, with your own URLs, on the Settings page.

- **Web Scrobbler** (browser extension): add a custom ListenBrainz account with API URL `PUBLIC_URL/1/submit-listens` and your scrobble token from Settings.
- **ListenBrainz-capable apps**: API root `PUBLIC_URL/1/` and your scrobble token.
- **Last.fm / GNU FM-compatible apps**: API URL `PUBLIC_URL/2.0/`, then log in with your TrackFM username and password.

Request signatures (`api_sig`) are not checked, because TrackFM has no registered API keys. Sessions are authenticated by password or token instead.

## Layout

```
src/
  server.js            entry point
  app.js               Express app, config
  db.js                SQLite schema
  auth.js              accounts, sessions, CSRF origin check
  scrobbles.js         catalog + the single insertScrobble() all sources use
  stats.js             charts, stats, similar artists, compatibility
  spotify-live.js      Spotify Web API polling
  import/spotify.js    Spotify export parsers (both formats, zip handling)
  import/run.js        import pipeline, undo
  routes/api.js        JSON API for the web UI
  routes/scrobbler-apis.js  Last.fm 2.0 + ListenBrainz compatible endpoints
  artwork.js           cover art / artist picture lookup + cache
public/                single-page web UI (no build step)
android/               standalone Android app (bundled web UI, SQLite, phone scrobbler)
mobile/                shims that run the server's routes inside the app
test/                  node:test suite
```

## Limits and ideas for next steps

- No artist bios. Artwork matching is by name, so an obscure artist that shares a name with a better-known one can show the wrong picture. Lookups that find nothing are retried after a week.
- Artist names are matched case-insensitively but not otherwise corrected. Spotify's export credits only the album artist, so featured artists aren't split out.
- Listening-clock and per-day buckets use your browser's current UTC offset, so historical plays from across a daylight-saving change can shift by an hour.
- Imports run inside the upload request. Very large exports (hundreds of thousands of plays) take some seconds, which is fine behind most proxies but could move to a background job.
- Possible additions: an importer for existing Last.fm history, and weekly email reports.
