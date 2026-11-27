// Converts a database from the old desktop version (data/finance.db or any file in
// data/backups/) into a JSON backup that the web app can restore.
//
//   node tools/export-local-db.js "D:\FinanceTracker\data\finance.db" my-backup.json
//
// Needs Node.js 22.13+ (built-in SQLite). Never commit the output: it is your data.
'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');

const [dbPath, outPath = `finance-backup-${new Date().toISOString().slice(0, 10)}.json`] = process.argv.slice(2);
if (!dbPath) { console.error('Usage: node tools/export-local-db.js <finance.db> [output.json]'); process.exit(1); }

const db = new DatabaseSync(dbPath, { readOnly: true });
const categories = db.prepare('SELECT id, name, kind, sort FROM categories ORDER BY sort, id').all();
const nameOf = Object.fromEntries(categories.map(c => [c.id, c.name]));
const transactions = db.prepare(
  'SELECT id, month, day, item, category_id, kind, amount, note FROM transactions ORDER BY month, day, id').all()
  .map(t => ({ id: String(t.id), month: t.month, day: t.day, item: t.item, category: nameOf[t.category_id],
               kind: t.kind, amount: t.amount, note: t.note }));
const savings = db.prepare('SELECT month, currency, amount FROM savings ORDER BY month, currency').all();

fs.writeFileSync(outPath, JSON.stringify({
  app: 'finance-tracker', version: 1, exportedAt: new Date().toISOString(),
  categories: categories.map(c => ({ name: c.name, kind: c.kind, sort: c.sort })),
  transactions, savings: savings.map(s => ({ ...s })),
}, null, 2));
console.log(`Wrote ${outPath}: ${transactions.length} entries, ${categories.length} categories, ${savings.length} balances`);
