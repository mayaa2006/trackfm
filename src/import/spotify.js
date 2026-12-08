// Parsers for the data Spotify sends when you request your data at
// https://www.spotify.com/account/privacy/
//
// Two formats exist:
//  * "Extended streaming history" (Streaming_History_Audio_2019-2021_0.json, or the
//    older endsong_0.json). Covers your whole account lifetime. Each entry:
//      { ts: "2021-03-04T18:22:01Z" (when playback ENDED, UTC), ms_played,
//        master_metadata_track_name, master_metadata_album_artist_name,
//        master_metadata_album_album_name, spotify_track_uri, episode_name, ... }
//  * "Account data" (StreamingHistory_music_0.json, or older StreamingHistory0.json).
//    Only the last year. Each entry:
//      { endTime: "2023-01-01 12:34" (UTC), artistName, trackName, msPlayed }
//    StreamingHistory_podcast_*.json holds podcasts in the same shape (podcastName/episodeName).
import { unzipSync, strFromU8 } from 'fflate';

const AUDIO_FILE = /\.json$/i;

/** Accepts uploaded files ({ name, buffer }), expanding any .zip archives. Returns JSON files. */
export function expandUploads(files) {
  const out = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const entries = unzipSync(new Uint8Array(f.buffer), {
        filter: (file) => AUDIO_FILE.test(file.name) && isHistoryFilename(file.name),
      });
      for (const [name, data] of Object.entries(entries)) {
        out.push({ name: name.split('/').pop(), text: strFromU8(data) });
      }
    } else if (AUDIO_FILE.test(f.name)) {
      out.push({ name: f.name, text: f.buffer.toString('utf8') });
    }
  }
  return out;
}

function isHistoryFilename(name) {
  const base = name.split('/').pop();
  return /^(Streaming_History|StreamingHistory|endsong)/i.test(base);
}

/** Normalise one raw entry to a play, or describe why it was skipped. */
export function normaliseEntry(e) {
  if (!e || typeof e !== 'object') return { skip: 'invalid' };

  // TrackFM's own JSON export ({ ts (unix seconds, start), artist, track, album, ms_played, source })
  if (typeof e.ts === 'number' && typeof e.artist === 'string' && typeof e.track === 'string') {
    return {
      play: {
        artist: e.artist, track: e.track, album: e.album || null, ts: e.ts,
        msPlayed: e.ms_played ?? null, spotifyUri: null, skipped: false, source: e.source || 'trackfm-import',
      },
    };
  }

  // Extended streaming history
  if ('ts' in e && ('ms_played' in e || 'master_metadata_track_name' in e)) {
    const track = e.master_metadata_track_name;
    const artist = e.master_metadata_album_artist_name;
    if (!track || !artist) {
      // Podcasts and audiobooks have no track metadata
      if (e.episode_name || e.episode_show_name || e.spotify_episode_uri || e.audiobook_title) return { skip: 'podcast' };
      return { skip: 'invalid' };
    }
    const endMs = Date.parse(e.ts);
    if (!Number.isFinite(endMs)) return { skip: 'invalid' };
    const msPlayed = Number(e.ms_played) || 0;
    return {
      play: {
        artist,
        track,
        album: e.master_metadata_album_album_name || null,
        ts: Math.floor((endMs - msPlayed) / 1000),
        msPlayed,
        spotifyUri: e.spotify_track_uri || null,
        skipped: e.skipped === true,
      },
    };
  }

  // Basic "account data" history
  if ('endTime' in e && ('msPlayed' in e)) {
    if (e.podcastName || e.episodeName) return { skip: 'podcast' };
    if (!e.trackName || !e.artistName) return { skip: 'invalid' };
    // "2023-01-01 12:34" in UTC
    const endMs = Date.parse(String(e.endTime).replace(' ', 'T') + (String(e.endTime).length <= 16 ? ':00Z' : 'Z'));
    if (!Number.isFinite(endMs)) return { skip: 'invalid' };
    const msPlayed = Number(e.msPlayed) || 0;
    return {
      play: {
        artist: e.artistName,
        track: e.trackName,
        album: null,
        ts: Math.floor((endMs - msPlayed) / 1000),
        msPlayed,
        spotifyUri: null,
        skipped: false,
      },
    };
  }

  return { skip: 'invalid' };
}

/** Parse a set of JSON files into a list of raw entries (with a per-file summary). */
export function parseHistoryFiles(jsonFiles) {
  const entries = [];
  const files = [];
  for (const f of jsonFiles) {
    let data;
    try {
      data = JSON.parse(f.text.replace(/^﻿/, ''));
    } catch {
      files.push({ name: f.name, entries: 0, error: 'Not valid JSON' });
      continue;
    }
    if (!Array.isArray(data)) {
      files.push({ name: f.name, entries: 0, error: 'Not a Spotify streaming history file' });
      continue;
    }
    files.push({ name: f.name, entries: data.length });
    for (const e of data) entries.push(e);
  }
  return { entries, files };
}
