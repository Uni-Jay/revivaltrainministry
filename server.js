// Revival Train Ministry: web server + database API.
// Serves the website and stores everything (content, registrations, prayer
// requests, orders, uploads) in Postgres.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const MAX_UPLOAD = 32 * 1024 * 1024;

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) { console.error('DATABASE_URL is not set'); process.exit(1); }
const pool = new Pool({
  connectionString: dbUrl,
  ssl: /localhost|127\.0\.0\.1/.test(dbUrl) || !/\./.test(new URL(dbUrl).hostname) ? false : { rejectUnauthorized: false },
});

// ---- access rules (mirror of the Claude app's rules) ----
const PUBLIC = new Set(['programs', 'sermons', 'books', 'posts', 'settings']);
const SELF = new Set(['registrations', 'prayers', 'orders']); // visitors read/write their own doc
const ADMIN_ONLY = new Set(['bookFiles']);
const KNOWN = new Set([...PUBLIC, ...SELF, ...ADMIN_ONLY]);
const ID_RE = /^[\w-]{1,80}$/;

// ---- cookies ----
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
function setCookie(res, name, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// visitor identity + admin session
app.use((req, res, next) => {
  const c = parseCookies(req);
  let vid = c.vid && /^[a-f0-9]{32}$/.test(c.vid) ? c.vid : null;
  if (!vid) { vid = crypto.randomBytes(16).toString('hex'); setCookie(res, 'vid', vid, 60 * 60 * 24 * 365 * 2); }
  req.vid = vid;
  const [exp, sig] = String(c.adm || '').split('.');
  req.admin = false;
  if (ADMIN_PASSWORD && exp && /^[a-f0-9]{64}$/.test(sig || '') && +exp > Date.now())
    req.admin = crypto.timingSafeEqual(Buffer.from(sign('admin.' + exp + '.' + ADMIN_PASSWORD), 'hex'), Buffer.from(sig, 'hex'));
  next();
});

const json = express.json({ limit: '2mb' });
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'server_error' }); });

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/me', (req, res) => res.json({ id: req.vid, admin: req.admin, loginEnabled: !!ADMIN_PASSWORD }));

// simple brute-force brake for login
const tries = new Map();
app.post('/api/login', json, (req, res) => {
  const ip = req.ip || 'x', t = tries.get(ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 15 * 60 * 1000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ error: 'too_many_attempts' });
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'login_not_configured' });
  const given = String((req.body || {}).password || '');
  const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) { t.n++; tries.set(ip, t); return res.status(401).json({ error: 'wrong_password' }); }
  tries.delete(ip);
  const exp = String(Date.now() + 1000 * 60 * 60 * 24 * 14);
  setCookie(res, 'adm', exp + '.' + sign('admin.' + exp + '.' + ADMIN_PASSWORD), 60 * 60 * 24 * 14);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { setCookie(res, 'adm', '', 0); res.json({ ok: true }); });

const canRead = (req, coll, id) => PUBLIC.has(coll) || req.admin || (SELF.has(coll) && id === req.vid);
const canWrite = (req, coll, id) => req.admin || (SELF.has(coll) && id === req.vid);

app.get('/api/col/:coll', wrap(async (req, res) => {
  const { coll } = req.params;
  if (!KNOWN.has(coll)) return res.status(404).json({ error: 'unknown' });
  if (!PUBLIC.has(coll) && !req.admin) return res.status(403).json({ error: 'forbidden' });
  const r = await pool.query('SELECT id, data FROM docs WHERE coll=$1 ORDER BY updated_at DESC', [coll]);
  res.json({ docs: r.rows });
}));

app.get('/api/doc/:coll/:id', wrap(async (req, res) => {
  const { coll, id } = req.params;
  if (!KNOWN.has(coll) || !ID_RE.test(id)) return res.status(404).json({ error: 'unknown' });
  if (!canRead(req, coll, id)) return res.status(403).json({ error: 'forbidden' });
  const r = await pool.query('SELECT data FROM docs WHERE coll=$1 AND id=$2', [coll, id]);
  res.json(r.rows[0] ? { exists: true, data: r.rows[0].data } : { exists: false });
}));

app.put('/api/doc/:coll/:id', json, wrap(async (req, res) => {
  const { coll, id } = req.params;
  if (!KNOWN.has(coll) || !ID_RE.test(id)) return res.status(404).json({ error: 'unknown' });
  if (!canWrite(req, coll, id)) return res.status(403).json({ error: 'forbidden' });
  let data = (req.body || {}).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return res.status(400).json({ error: 'bad_data' });
  // visitors may only place orders; payment status and the e-book file are set by admins
  if (coll === 'orders' && !req.admin) {
    const cur = await pool.query('SELECT data FROM docs WHERE coll=$1 AND id=$2', [coll, id]);
    const prev = (cur.rows[0] && cur.rows[0].data.items) || {};
    const items = {};
    for (const [k, v] of Object.entries(data.items || {})) {
      if (!ID_RE.test(k) || !v || typeof v !== 'object' || !String(v.name || '').trim()) continue;
      if (prev[k] && prev[k].status && prev[k].status !== 'pending' && prev[k].status !== 'rejected') { items[k] = prev[k]; continue; }
      const { pdf, decidedAt, ...rest } = v;
      items[k] = { ...rest, status: 'pending' };
    }
    data = { ...data, items };
  }
  if (coll === 'prayers' && !req.admin && Array.isArray(data.items)) data.items = data.items.slice(-50);
  await pool.query(`INSERT INTO docs(coll,id,data,updated_at) VALUES($1,$2,$3,now())
    ON CONFLICT (coll,id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`, [coll, id, data]);
  res.json({ ok: true });
}));

app.delete('/api/doc/:coll/:id', wrap(async (req, res) => {
  const { coll, id } = req.params;
  if (!req.admin) return res.status(403).json({ error: 'forbidden' });
  await pool.query('DELETE FROM docs WHERE coll=$1 AND id=$2', [coll, id]);
  res.json({ ok: true });
}));

// uploads (admins only)
const ALLOWED = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm)|audio\/(mpeg|mp3|mp4|x-m4a|wav|x-wav|aac|ogg)|application\/pdf)$/;
app.post('/api/upload', express.raw({ type: () => true, limit: MAX_UPLOAD }), wrap(async (req, res) => {
  if (!req.admin) return res.status(403).json({ error: 'forbidden' });
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED.test(type)) return res.status(415).json({ error: 'file_type_not_allowed' });
  if (!req.body || !req.body.length) return res.status(400).json({ error: 'empty' });
  const id = crypto.randomBytes(16).toString('hex');
  await pool.query('INSERT INTO files(id,type,data) VALUES($1,$2,$3)', [id, type, req.body]);
  res.json({ id, url: '/_blob/' + id, sizeBytes: req.body.length, contentType: type });
}));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'file_too_large', message: 'The limit is 32 MB per file.' });
  next(err);
});

// file serving with byte ranges (for video/audio seeking)
app.get('/_blob/:id', wrap(async (req, res) => {
  const { id } = req.params;
  if (!ID_RE.test(id)) return res.status(404).end();
  const r = await pool.query('SELECT type, data FROM files WHERE id=$1', [id]);
  if (!r.rows[0]) return res.status(404).end();
  const { type, data } = r.rows[0], size = data.length;
  res.set({ 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    let start = m[1] ? +m[1] : size - +m[2], end = m[1] && m[2] ? +m[2] : size - 1;
    if (!m[1]) end = size - 1;
    if (start >= size || start < 0 || end < start) return res.status(416).set('Content-Range', `bytes */${size}`).end();
    end = Math.min(end, size - 1);
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return res.end(data.subarray(start, end + 1));
  }
  res.set('Content-Length', size).end(data);
}));

app.use((req, res, next) => /^\/(server\.js|package(-lock)?\.json|render\.yaml|node_modules|README\.md)/.test(req.path) ? res.status(404).end() : next());
app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'ignore',
  setHeaders: (res, p) => { if (/\.(html|json)$/.test(p)) res.set('Cache-Control', 'no-cache'); } }));

// ---- database setup + first-run seed from data.json ----
async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS docs(coll text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(coll,id));
    CREATE TABLE IF NOT EXISTS files(id text PRIMARY KEY, type text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());`);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM docs');
  if (rows[0].n > 0) return;
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json'), 'utf8'));
  const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
  for (const [id, rel] of Object.entries(seed.files || {})) {
    const buf = fs.readFileSync(path.join(__dirname, rel));
    await pool.query('INSERT INTO files(id,type,data) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING', [id, mime[path.extname(rel).toLowerCase()] || 'application/octet-stream', buf]);
  }
  if (seed.settings) await pool.query('INSERT INTO docs(coll,id,data) VALUES($1,$2,$3)', ['settings', 'site', seed.settings]);
  for (const c of ['programs', 'sermons', 'books', 'posts'])
    for (const { id, ...d } of seed[c] || []) await pool.query('INSERT INTO docs(coll,id,data) VALUES($1,$2,$3)', [c, id, d]);
  console.log('Seeded database from data.json');
}

init().then(() => app.listen(PORT, () => console.log('Revival Train listening on ' + PORT)))
  .catch(e => { console.error('Startup failed', e); process.exit(1); });
