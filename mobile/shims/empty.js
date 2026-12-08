// Stands in for node:sqlite, node:fs and node:path, which the phone app never calls.
export class DatabaseSync { constructor() { throw new Error('Use the native SQLite bridge.'); } }
export default {};
