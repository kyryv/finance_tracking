'use strict';
/*
 * Finance Tracker — local server.
 *
 * Start it with "Finance Tracker.vbs" (double-click) or:  node server.js
 * Your data lives in  data\finance.db  (SQLite) next to this file.
 * A dated copy is written to  data\backups\  every day the app is opened.
 *
 * No npm packages: only Node.js (22.13+) built-ins.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const seed = require('./seed');

const HOST = '127.0.0.1';
const PORT = 8765;
const ORIGIN = `http://${HOST}:${PORT}`;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_PATH = path.join(DATA_DIR, 'finance.db');
const PUBLIC_DIR = path.join(ROOT, 'public');
const KEEP_BACKUPS = 60;
const IDLE_EXIT_MS = 3 * 60 * 1000; // quit when no window has checked in for 3 minutes
const KINDS = ['Surviving', 'Living', 'Income'];

fs.mkdirSync(BACKUP_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = FULL;

  CREATE TABLE IF NOT EXISTS categories (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT NOT NULL UNIQUE COLLATE NOCASE,
    kind  TEXT NOT NULL CHECK (kind IN ('Surviving','Living','Income')),
    sort  INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    month       TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
    day         INTEGER CHECK (day IS NULL OR day BETWEEN 1 AND 31),
    item        TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    kind        TEXT NOT NULL CHECK (kind IN ('Surviving','Living','Income')),
    amount      REAL NOT NULL CHECK (amount >= 0),
    note        TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS tx_month ON transactions(month);

  CREATE TABLE IF NOT EXISTS savings (
    month    TEXT NOT NULL,
    currency TEXT NOT NULL,
    amount   REAL NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (month, currency)
  );
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Fill a brand-new database with the default categories.
if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
  tx(() => {
    const addCat = db.prepare('INSERT INTO categories (name, kind, sort) VALUES (?, ?, ?)');
    seed.categories.forEach(([name, kind], i) => addCat.run(name, kind, i));
    const catId = Object.fromEntries(db.prepare('SELECT id, name FROM categories').all().map(r => [r.name, r.id]));
    const addTx = db.prepare('INSERT INTO transactions (month, item, category_id, kind, amount) VALUES (?, ?, ?, ?, ?)');
    for (const [month, item, cat, kind, amount] of seed.transactions) {
      if (!catId[cat]) throw new Error('seed: unknown category ' + cat);
      addTx.run(month, item, catId[cat], kind, amount);
    }
    const addSav = db.prepare('INSERT INTO savings (month, currency, amount) VALUES (?, ?, ?)');
    for (const [month, cur, amount] of seed.savings) addSav.run(month, cur, amount);
  });
  console.log('Created a new database.');
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------
const pad = n => String(n).padStart(2, '0');
function stamp(withTime) {
  const d = new Date();
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${day}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}` : day;
}

function listBackups() {
  return fs.readdirSync(BACKUP_DIR).filter(f => /^finance-.*\.db$/.test(f)).sort();
}

function backup(manual) {
  const file = path.join(BACKUP_DIR, `finance-${stamp(manual)}.db`);
  if (fs.existsSync(file)) return path.basename(file);
  // VACUUM INTO writes a consistent snapshot even while the app is in use.
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const all = listBackups();
  for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) {
    fs.unlinkSync(path.join(BACKUP_DIR, old));
  }
  return path.basename(file);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------
class BadRequest extends Error {}
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function num(v, what) {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0) {
    throw new BadRequest(`${what} must be a number, 0 or more`);
  }
  return Math.round(n * 100) / 100;
}

function parseTransaction(b) {
  if (!b || typeof b !== 'object') throw new BadRequest('expected an object');
  const month = String(b.month || '');
  if (!MONTH_RE.test(month)) throw new BadRequest('month must look like 2026-11');
  let day = b.day === '' || b.day === null || b.day === undefined ? null : Number(b.day);
  if (day !== null && !(Number.isInteger(day) && day >= 1 && day <= 31)) throw new BadRequest('day must be 1–31');
  const item = String(b.item || '').trim().slice(0, 200);
  if (!item) throw new BadRequest('describe what it was');
  const cat = db.prepare('SELECT id, kind FROM categories WHERE id = ?').get(Number(b.category_id));
  if (!cat) throw new BadRequest('unknown category');
  const kind = KINDS.includes(b.kind) ? b.kind : cat.kind;
  if ((kind === 'Income') !== (cat.kind === 'Income')) throw new BadRequest('income and expense categories cannot be mixed');
  const amount = num(b.amount, 'amount');
  const note = String(b.note || '').trim().slice(0, 500);
  return { month, day, item, category_id: cat.id, kind, amount, note };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
function allData() {
  const backups = listBackups();
  return {
    categories: db.prepare('SELECT id, name, kind FROM categories ORDER BY sort, id').all(),
    transactions: db.prepare(
      'SELECT id, month, day, item, category_id, kind, amount, note FROM transactions ORDER BY month, day, id').all(),
    savings: db.prepare('SELECT month, currency, amount FROM savings ORDER BY month, currency').all(),
    meta: { dataFile: DB_PATH, lastBackup: backups[backups.length - 1] || null, backups: backups.length },
  };
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv() {
  const rows = db.prepare(`
    SELECT t.month, t.day, t.item, c.name AS category, t.kind, t.amount, t.note
    FROM transactions t JOIN categories c ON c.id = t.category_id
    ORDER BY t.month, t.day, t.id`).all();
  const head = ['Month', 'Day', 'Item', 'Category', 'Type', 'Amount (CZK)', 'Note'];
  const lines = [head, ...rows.map(r => [r.month, r.day, r.item, r.category, r.kind, r.amount, r.note])];
  return '\uFEFF' + lines.map(l => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

let lastSeen = Date.now();

function send(res, status, body, type, extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.end(buf);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 1e6) { reject(new BadRequest('request too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new BadRequest('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  // Only answer this machine's own page: blocks other websites and DNS-rebinding tricks.
  if (req.headers.host !== `${HOST}:${PORT}` && req.headers.host !== `localhost:${PORT}`) {
    return json(res, 403, { error: 'forbidden' });
  }
  const url = new URL(req.url, ORIGIN);
  const p = url.pathname;
  const m = req.method;

  if (m === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, file)), type);
  }

  if (!p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
  if (m !== 'GET') {
    const origin = req.headers.origin;
    if ((origin && origin !== ORIGIN && origin !== `http://localhost:${PORT}`) ||
        !(req.headers['content-type'] || '').startsWith('application/json')) {
      return json(res, 403, { error: 'forbidden' });
    }
  }
  lastSeen = Date.now();

  if (m === 'GET' && p === '/api/data') return json(res, 200, allData());
  if (m === 'POST' && p === '/api/ping') return json(res, 200, { ok: true });

  if (m === 'GET' && p === '/api/export.csv') {
    return send(res, 200, exportCsv(), 'text/csv; charset=utf-8',
      { 'Content-Disposition': `attachment; filename="finance-${stamp()}.csv"` });
  }

  if (m === 'POST' && p === '/api/transactions') {
    const t = parseTransaction(await readBody(req));
    const r = db.prepare(`INSERT INTO transactions (month, day, item, category_id, kind, amount, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(t.month, t.day, t.item, t.category_id, t.kind, t.amount, t.note);
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }

  let hit = p.match(/^\/api\/transactions\/(\d+)$/);
  if (hit && m === 'PUT') {
    const t = parseTransaction(await readBody(req));
    const r = db.prepare(`UPDATE transactions SET month=?, day=?, item=?, category_id=?, kind=?, amount=?, note=?,
      updated_at=datetime('now','localtime') WHERE id=?`)
      .run(t.month, t.day, t.item, t.category_id, t.kind, t.amount, t.note, Number(hit[1]));
    return json(res, r.changes ? 200 : 404, { updated: r.changes });
  }
  if (hit && m === 'DELETE') {
    const r = db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(hit[1]));
    return json(res, r.changes ? 200 : 404, { deleted: r.changes });
  }

  if (m === 'POST' && p === '/api/categories') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw new BadRequest('category name is required');
    if (!KINDS.includes(b.kind)) throw new BadRequest('pick Surviving, Living or Income');
    if (db.prepare('SELECT 1 FROM categories WHERE name = ?').get(name)) throw new BadRequest('that category already exists');
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM categories').get().s;
    const r = db.prepare('INSERT INTO categories (name, kind, sort) VALUES (?, ?, ?)').run(name, b.kind, sort);
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }

  hit = p.match(/^\/api\/savings\/(\d{4}-\d{2})$/);
  if (hit && m === 'PUT') {
    const month = hit[1];
    if (!MONTH_RE.test(month)) throw new BadRequest('bad month');
    const b = await readBody(req);
    const entries = Object.entries(b.balances || {});
    const clean = entries.map(([cur, v]) => {
      const c = String(cur).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) throw new BadRequest('currency must be a 3-letter code like EUR');
      return [c, v === '' || v === null ? null : num(v, c)];
    });
    tx(() => {
      for (const [c, v] of clean) {
        if (v === null) db.prepare('DELETE FROM savings WHERE month = ? AND currency = ?').run(month, c);
        else db.prepare(`INSERT INTO savings (month, currency, amount) VALUES (?, ?, ?)
          ON CONFLICT(month, currency) DO UPDATE SET amount = excluded.amount`).run(month, c, v);
      }
    });
    return json(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/backup') return json(res, 200, { file: backup(true) });

  if (m === 'POST' && p === '/api/open-folder') {
    spawn('explorer.exe', [DATA_DIR], { detached: true, stdio: 'ignore' }).unref();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'not found' });
}

function openWindow() {
  // A clean app-style window (no tabs or address bar) when Edge is present; otherwise the default browser.
  const edge = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ].find(f => fs.existsSync(f));
  if (process.platform === 'win32' && edge) {
    spawn(edge, [`--app=${ORIGIN}/`, '--window-size=1180,900'], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', `${ORIGIN}/`], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [`${ORIGIN}/`], { detached: true, stdio: 'ignore' }).unref();
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    if (err instanceof BadRequest) return json(res, 400, { error: err.message });
    console.error(err);
    json(res, 500, { error: 'something went wrong: ' + err.message });
  });
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    // Already running (e.g. double-clicked twice): just open another window onto it.
    console.log(`Finance Tracker is already running at ${ORIGIN}`);
    if (!process.argv.includes('--no-open')) openWindow();
    db.close();
    process.exit(0);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  try { backup(false); } catch (e) { console.error('Backup failed:', e.message); }
  console.log(`Finance Tracker running at ${ORIGIN}`);
  console.log(`Data file: ${DB_PATH}`);
  if (!process.argv.includes('--no-open')) openWindow();
});

// Stop quietly once every window has been closed for a while.
const stay = process.argv.includes('--stay');
setInterval(() => {
  if (!stay && Date.now() - lastSeen > IDLE_EXIT_MS) shutdown();
}, 30 * 1000).unref();

function shutdown() {
  server.close();
  try { db.close(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
