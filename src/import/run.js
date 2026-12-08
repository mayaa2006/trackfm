import { transaction, now } from '../db.js';
import { insertScrobble, passesScrobbleRule } from '../scrobbles.js';
import { normaliseEntry, parseHistoryFiles, expandUploads } from './spotify.js';

export const DEFAULT_IMPORT_OPTIONS = {
  minSeconds: 30,           // ignore plays shorter than this
  skipSkipped: false,       // ignore plays Spotify marked as skipped
  dedupeWindow: 60,         // treat the same track within ±N seconds of an existing scrobble as a duplicate
};

export function parseImportOptions(body = {}) {
  const num = (v, d, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const bool = (v, d) => (v === undefined ? d : v === true || v === 'true' || v === 'on' || v === '1');
  return {
    minSeconds: num(body.minSeconds, DEFAULT_IMPORT_OPTIONS.minSeconds, 0, 600),
    skipSkipped: bool(body.skipSkipped, DEFAULT_IMPORT_OPTIONS.skipSkipped),
    dedupeWindow: num(body.dedupeWindow, DEFAULT_IMPORT_OPTIONS.dedupeWindow, 0, 3600),
  };
}

/**
 * The import itself, as a generator that pauses after each chunk with progress
 * ({ done, total }) and finally returns the summary. Shared by the sync (server) and
 * async (phone app, which must keep its UI responsive) entry points below.
 */
function* importSteps(db, userId, files, options, chunkSize) {
  const jsonFiles = expandUploads(files);
  if (jsonFiles.length === 0) {
    throw Object.assign(new Error('No streaming history files found. Upload the Streaming_History_Audio_*.json / StreamingHistory_music_*.json files, the whole Spotify .zip, or a TrackFM JSON export.'), { status: 400 });
  }
  const { entries, files: fileSummary } = parseHistoryFiles(jsonFiles);

  const stats = { entries: entries.length, imported: 0, skipped_short: 0, skipped_podcast: 0, skipped_duplicate: 0, skipped_invalid: 0, first_ts: null, last_ts: null };
  const minMs = options.minSeconds * 1000;

  // Sort oldest first so the fuzzy duplicate check sees earlier plays first.
  const plays = [];
  for (const raw of entries) {
    const r = normaliseEntry(raw);
    if (r.skip) { stats[`skipped_${r.skip}`]++; continue; }
    if (!passesScrobbleRule(r.play.msPlayed, null, minMs) || (options.skipSkipped && r.play.skipped)) {
      stats.skipped_short++;
      continue;
    }
    plays.push(r.play);
  }
  plays.sort((a, b) => a.ts - b.ts);

  const importId = Number(db.prepare(`INSERT INTO imports (user_id, kind, filenames, created_at, options)
    VALUES (?, 'spotify', ?, ?, ?)`).run(userId, JSON.stringify(fileSummary), now(), JSON.stringify(options)).lastInsertRowid);

  // Commit in chunks so one huge import doesn't hold one giant transaction.
  for (let i = 0; i < plays.length; i += chunkSize) {
    transaction(db, () => {
      for (const play of plays.slice(i, i + chunkSize)) {
        const result = insertScrobble(db, userId, { ...play, source: play.source || 'spotify-import', importId }, { dedupeWindow: options.dedupeWindow });
        if (result === 'inserted') {
          stats.imported++;
          if (stats.first_ts == null || play.ts < stats.first_ts) stats.first_ts = play.ts;
          if (stats.last_ts == null || play.ts > stats.last_ts) stats.last_ts = play.ts;
        } else {
          stats[`skipped_${result}`]++;
        }
      }
    });
    yield { done: Math.min(plays.length, i + chunkSize), total: plays.length };
  }

  db.prepare(`UPDATE imports SET entries = ?, imported = ?, skipped_short = ?, skipped_podcast = ?,
    skipped_duplicate = ?, skipped_invalid = ?, first_ts = ?, last_ts = ? WHERE id = ?`)
    .run(stats.entries, stats.imported, stats.skipped_short, stats.skipped_podcast, stats.skipped_duplicate,
      stats.skipped_invalid, stats.first_ts, stats.last_ts, importId);

  return { id: importId, files: fileSummary, ...stats };
}

/**
 * Import uploaded Spotify history files for a user.
 * files: [{ name, buffer }] — .json files or the .zip Spotify emails you.
 */
export function importSpotifyHistory(db, userId, files, options = DEFAULT_IMPORT_OPTIONS) {
  const it = importSteps(db, userId, files, options, 5000);
  for (;;) {
    const step = it.next();
    if (step.done) return step.value;
  }
}

/** Same, but yields to the event loop between chunks and reports progress. */
export async function importSpotifyHistoryAsync(db, userId, files, options = DEFAULT_IMPORT_OPTIONS, { onProgress, chunkSize = 1000 } = {}) {
  const it = importSteps(db, userId, files, options, chunkSize);
  for (;;) {
    const step = it.next();
    if (step.done) return step.value;
    onProgress?.(step.value);
    await new Promise((r) => setTimeout(r, 0));
  }
}

/** Undo an import: delete exactly the scrobbles it created. */
export function deleteImport(db, userId, importId) {
  const imp = db.prepare('SELECT id FROM imports WHERE id = ? AND user_id = ?').get(importId, userId);
  if (!imp) return false;
  transaction(db, () => {
    db.prepare('DELETE FROM scrobbles WHERE user_id = ? AND import_id = ?').run(userId, importId);
    db.prepare('DELETE FROM imports WHERE id = ?').run(importId);
  });
  return true;
}
