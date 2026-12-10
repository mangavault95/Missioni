// Persistenza minimale: un unico documento JSON.
// - Se DATABASE_URL è impostata usa Postgres (tabella kv)
// - altrimenti un file JSON in DATA_DIR (default ./data)
const fs = require('fs');
const path = require('path');

function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'db.json');
  return {
    kind: 'file:' + file,
    async load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    },
    async save(doc) {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(doc));
      fs.renameSync(tmp, file);
    },
  };
}

function pgStore(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
  });
  let ready = pool.query('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v JSONB NOT NULL)');
  return {
    kind: 'postgres',
    async load() {
      try {
        await ready;
        const r = await pool.query("SELECT v FROM kv WHERE k='db'");
        return r.rows[0] ? r.rows[0].v : null;
      } catch (e) {
        console.error('\n*** CONNESSIONE AL DATABASE FALLITA: ' + e.message);
        console.error('*** Controlla DATABASE_URL su Render. Con Supabase usa la stringa "Session pooler":');
        console.error('***   postgresql://postgres.<ID-PROGETTO>:<PASSWORD>@aws-0-<regione>.pooler.supabase.com:5432/postgres');
        console.error('*** (utente "postgres.<ID-PROGETTO>", password senza parentesi quadre; caratteri speciali vanno codificati)\n');
        throw e;
      }
    },
    async save(doc) {
      await ready;
      await pool.query(
        "INSERT INTO kv (k, v) VALUES ('db', $1) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v",
        [JSON.stringify(doc)]
      );
    },
  };
}

function createStore() {
  if (process.env.DATABASE_URL) return pgStore(process.env.DATABASE_URL);
  return fileStore(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
}

module.exports = { createStore };
