import { openDatabase } from './db.js';
import { createApp, loadConfig } from './app.js';

const config = loadConfig();
const db = openDatabase(config.dbFile);
const { app, spotify } = createApp(db, config);

app.listen(config.port, () => {
  console.log(`TrackFM running at ${config.publicUrl} (database: ${config.dbFile})`);
  if (spotify.enabled) {
    spotify.start();
    console.log('Spotify live scrobbling enabled.');
  }
});
