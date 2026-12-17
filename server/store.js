// Persistenza minimale: un unico documento JSON.
// - Se DATABASE_URL è impostata usa Postgres (tabella kv)
// - altrimenti un file JSON in DATA_DIR (default ./data)
const fs = require('fs');
const path = require('path');

function fileStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'db.json');
  const bdir = path.join(dir, 'blobs');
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
    // file cifrati dell'archivio (già cifrati dal telefono: qui sono byte illeggibili)
    async putBlob(id, buf) { fs.mkdirSync(bdir, { recursive: true }); fs.writeFileSync(path.join(bdir, id), buf); },
    async getBlob(id) { try { return fs.readFileSync(path.join(bdir, id)); } catch { return null; } },
    async delBlob(id) { try { fs.unlinkSync(path.join(bdir, id)); } catch {} },
    async listBlobs() {
      try { return fs.readdirSync(bdir).map(id => { const st = fs.statSync(path.join(bdir, id)); return { id, size: st.size, created: st.mtimeMs }; }); } catch { return []; }
    },
  };
}

function pgStore(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url,
    // TLS verso il database. Con PG_CA (certificato di Supabase: Project Settings › Database ›
    // SSL Configuration) il certificato del server viene verificato e nessuno in mezzo può
    // fingersi il database. Senza, la connessione è comunque cifrata ma non verificata.
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false
      : process.env.PG_CA ? { ca: process.env.PG_CA.replace(/\\n/g, '\n'), rejectUnauthorized: true }
      : { rejectUnauthorized: false },
  });
  // Supabase espone in automatico le tabelle dello schema "public" via API REST (ruoli anon /
  // authenticated). Le nostre tabelle non devono essere raggiungibili da lì: RLS attivo senza
  // regole = nessun accesso, e in più si tolgono i permessi a quei ruoli. Il server usa il
  // proprietario delle tabelle, che non è soggetto a RLS.
  const lockDown = `DO $$ BEGIN
    ALTER TABLE kv ENABLE ROW LEVEL SECURITY;
    ALTER TABLE blobs ENABLE ROW LEVEL SECURITY;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON TABLE kv, blobs FROM anon; END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON TABLE kv, blobs FROM authenticated; END IF;
  END $$`;
  let ready = pool.query('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v JSONB NOT NULL)')
    .then(() => pool.query('CREATE TABLE IF NOT EXISTS blobs (id TEXT PRIMARY KEY, data BYTEA NOT NULL, created BIGINT NOT NULL)'))
    .then(() => pool.query(lockDown).then(() => console.log('database: accesso via API pubblica bloccato (RLS)'), e => console.error('RLS non applicato:', e.message)));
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
    async putBlob(id, buf) { await ready; await pool.query('INSERT INTO blobs (id, data, created) VALUES ($1, $2, $3)', [id, buf, Date.now()]); },
    async getBlob(id) { await ready; const r = await pool.query('SELECT data FROM blobs WHERE id=$1', [id]); return r.rows[0] ? r.rows[0].data : null; },
    async delBlob(id) { await ready; await pool.query('DELETE FROM blobs WHERE id=$1', [id]); },
    async listBlobs() { await ready; const r = await pool.query('SELECT id, octet_length(data) AS size, created FROM blobs'); return r.rows.map(x => ({ id: x.id, size: Number(x.size), created: Number(x.created) })); },
  };
}

function createStore() {
  if (process.env.DATABASE_URL) return pgStore(process.env.DATABASE_URL);
  return fileStore(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
}

module.exports = { createStore };
