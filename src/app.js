import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionMiddleware, sameOriginOnly, requireUser } from './auth.js';
import { apiRouter } from './routes/api.js';
import { lastfmRouter, listenbrainzRouter, approvePendingToken } from './routes/scrobbler-apis.js';
import { createSpotifyLive } from './spotify-live.js';
import { createArtwork } from './artwork.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, '..', 'public');

export function loadConfig(env = process.env) {
  const port = Number(env.PORT) || 3000;
  return {
    port,
    dbFile: env.DATABASE_FILE || path.join(here, '..', 'data', 'trackfm.db'),
    publicUrl: (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    secureCookies: (env.PUBLIC_URL || '').startsWith('https://'),
    allowSignups: env.ALLOW_SIGNUPS !== 'false',
    maxUploadMb: Number(env.MAX_UPLOAD_MB) || 500,
    spotifyClientId: env.SPOTIFY_CLIENT_ID || '',
    spotifyClientSecret: env.SPOTIFY_CLIENT_SECRET || '',
    artwork: env.ARTWORK !== 'off',
    artworkContact: env.ARTWORK_CONTACT || '',
  };
}

export function createApp(db, config, { fetchImpl } = {}) {
  config.pendingTokens = config.pendingTokens || new Map();
  const spotify = createSpotifyLive(db, config, fetchImpl);
  const artwork = createArtwork(db, config, fetchImpl);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  // Scrobbler protocols: called by third-party apps, so no cookie session / origin check.
  app.use('/2.0', express.urlencoded({ extended: false, limit: '1mb' }), lastfmRouter(db, config));
  app.use('/1', express.json({ limit: '5mb' }), listenbrainzRouter(db));

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(sessionMiddleware(db));

  // Desktop scrobblers send you to <server>/api/auth/?token=… to approve them.
  app.get('/api/auth', (req, res) => res.redirect(`/authorize?token=${encodeURIComponent(String(req.query.token || ''))}`));
  app.post('/api/auth/approve', sameOriginOnly, requireUser, (req, res) => {
    if (!approvePendingToken(config, req.body.token, req.user.id)) return res.status(400).json({ error: 'That request has expired. Start again from your scrobbler app.' });
    res.json({ ok: true });
  });

  app.use('/api', sameOriginOnly, apiRouter(db, config, spotify, artwork));

  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
  // Single-page app: every other GET serves the shell.
  app.get('/{*path}', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

  app.use((err, req, res, _next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
  });

  return { app, spotify, artwork };
}
