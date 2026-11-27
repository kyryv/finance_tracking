// Data layer: Google sign-in + Cloud Firestore.
//
// Each person's data lives under users/{uid}/ and only they can read or write it
// (see firestore.rules):
//   users/{uid}                      { createdAt }
//   users/{uid}/categories/{id}      { name, kind, sort }
//   users/{uid}/transactions/{id}    { month, day, item, categoryId, kind, amount, note, createdAt, updatedAt }
//   users/{uid}/savings/{MONTH_CUR}  { month, currency, amount }
//
// Firestore keeps a copy in the browser, so the app opens instantly and keeps
// working offline; changes sync when the connection comes back.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut as fbSignOut, onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, getDoc, getDocs, writeBatch, setDoc, updateDoc, deleteDoc, serverTimestamp, Timestamp,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

export const KINDS = ['Surviving', 'Living', 'Income'];
export const DEFAULT_CATEGORIES = [
  ['Rent', 'Surviving'], ['Groceries', 'Surviving'], ['SIM', 'Surviving'], ['House / Personal Care', 'Surviving'],
  ['Transportation', 'Living'], ['Café/Restaurants', 'Living'], ['Education', 'Living'], ['Charity', 'Living'],
  ['Entertainment', 'Living'], ['Home & Tools', 'Living'], ['Electronics & Tech', 'Living'], ['Hobbies', 'Living'],
  ['Personal & Clothing', 'Living'], ['Services & Admin', 'Living'], ['Earnings', 'Income'], ['Other income', 'Income'],
];

export const configured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let app, auth, db, uid = null;
if (configured) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
}

const userDoc = () => doc(db, 'users', uid);
const col = name => collection(db, 'users', uid, name);

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export function onUser(cb) {
  if (!configured) return cb(null);
  onAuthStateChanged(auth, user => { uid = user ? user.uid : null; cb(user); });
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      return signInWithRedirect(auth, provider);
    }
    if (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    throw e;
  }
}

export const signOut = () => fbSignOut(auth);

// ---------------------------------------------------------------------------
// Live data
// ---------------------------------------------------------------------------
// Calls cb(data) with { categories, transactions, savings, meta } on every change.
export function subscribe(cb, onError) {
  const state = { categories: null, transactions: null, savings: null, pending: false };
  const emit = () => {
    if (!state.categories || !state.transactions || !state.savings) return;
    cb({
      categories: state.categories,
      transactions: state.transactions,
      savings: state.savings,
      meta: { pendingWrites: state.pending },
    });
  };
  const opts = { includeMetadataChanges: true };
  const unsubs = [
    onSnapshot(col('categories'), opts, snap => {
      state.categories = snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name));
      emit();
    }, onError),
    onSnapshot(col('transactions'), opts, snap => {
      state.pending = snap.metadata.hasPendingWrites;
      state.transactions = snap.docs.map(d => {
        const t = d.data();
        return { id: d.id, month: t.month, day: t.day ?? null, item: t.item, category_id: t.categoryId,
          kind: t.kind, amount: t.amount, note: t.note || '', created: t.createdAt?.toMillis?.() ?? 0 };
      }).sort((a, b) => a.month.localeCompare(b.month) || (a.day || 0) - (b.day || 0) || a.created - b.created);
      emit();
    }, onError),
    onSnapshot(col('savings'), opts, snap => {
      state.savings = snap.docs.map(d => d.data()).sort((a, b) => a.month.localeCompare(b.month) || a.currency.localeCompare(b.currency));
      emit();
    }, onError),
  ];
  return () => unsubs.forEach(u => u());
}

// First sign-in: create the user record and the default categories once.
export async function ensureUser() {
  const snap = await getDoc(userDoc());
  if (snap.exists()) return false;
  const batch = writeBatch(db);
  batch.set(userDoc(), { createdAt: serverTimestamp() });
  DEFAULT_CATEGORIES.forEach(([name, kind], i) => batch.set(doc(col('categories')), { name, kind, sort: i }));
  await batch.commit();
  return true;
}

// ---------------------------------------------------------------------------
// Writes. They resolve once saved in the local cache; Firestore syncs them.
// We don't await the server round-trip, so the app stays fast offline.
// ---------------------------------------------------------------------------
const txFields = t => ({
  month: t.month, day: t.day ?? null, item: t.item, categoryId: t.category_id,
  kind: t.kind, amount: t.amount, note: t.note || '',
});

export function addTransaction(t) {
  const ref = doc(col('transactions'));
  setDoc(ref, { ...txFields(t), createdAt: serverTimestamp(), updatedAt: serverTimestamp() }).catch(reportWriteError);
  return ref.id;
}
export function updateTransaction(id, t) {
  updateDoc(doc(col('transactions'), id), { ...txFields(t), updatedAt: serverTimestamp() }).catch(reportWriteError);
}
export function deleteTransaction(id) {
  deleteDoc(doc(col('transactions'), id)).catch(reportWriteError);
}
export function addCategory(name, kind, sort) {
  const ref = doc(col('categories'));
  setDoc(ref, { name, kind, sort }).catch(reportWriteError);
  return ref.id;
}
export function setSavings(month, balances) {
  const batch = writeBatch(db);
  for (const [currency, amount] of Object.entries(balances)) {
    const ref = doc(col('savings'), `${month}_${currency}`);
    if (amount === null) batch.delete(ref);
    else batch.set(ref, { month, currency, amount });
  }
  batch.commit().catch(reportWriteError);
}

let writeErrorHandler = e => console.error(e);
export const onWriteError = fn => { writeErrorHandler = fn; };
function reportWriteError(e) { writeErrorHandler(e); }

// ---------------------------------------------------------------------------
// Backup & restore (JSON, version 1, same format as the old desktop app)
// ---------------------------------------------------------------------------
export function makeBackup(data) {
  const catName = Object.fromEntries(data.categories.map(c => [c.id, c.name]));
  return {
    app: 'finance-tracker',
    version: 1,
    exportedAt: new Date().toISOString(),
    categories: data.categories.map(c => ({ name: c.name, kind: c.kind, sort: c.sort ?? 0 })),
    transactions: data.transactions.map(t => ({
      id: t.id, month: t.month, day: t.day, item: t.item, category: catName[t.category_id] || 'Unknown',
      kind: t.kind, amount: t.amount, note: t.note,
    })),
    savings: data.savings.map(s => ({ month: s.month, currency: s.currency, amount: s.amount })),
  };
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// Checks a backup file and returns a cleaned copy, or throws with a readable reason.
export function readBackup(json) {
  if (!json || json.app !== 'finance-tracker' || !Array.isArray(json.transactions)) {
    throw new Error('This is not a Finance Tracker backup file.');
  }
  const categories = (json.categories || []).map((c, i) => {
    if (!c || typeof c.name !== 'string' || !c.name.trim() || !KINDS.includes(c.kind)) throw new Error(`Category #${i + 1} is invalid.`);
    return { name: c.name.trim().slice(0, 60), kind: c.kind, sort: Number.isFinite(c.sort) ? c.sort : i };
  });
  const known = new Map(categories.map(c => [c.name.toLowerCase(), c]));
  const transactions = json.transactions.map((t, i) => {
    const where = `Entry #${i + 1}`;
    if (!t || !MONTH_RE.test(t.month)) throw new Error(`${where}: month must look like 2026-11.`);
    if (!KINDS.includes(t.kind)) throw new Error(`${where}: unknown type “${t.kind}”.`);
    const amount = Number(t.amount);
    if (!Number.isFinite(amount) || amount < 0) throw new Error(`${where}: amount must be 0 or more.`);
    const day = t.day === null || t.day === undefined || t.day === '' ? null : Number(t.day);
    if (day !== null && !(Number.isInteger(day) && day >= 1 && day <= 31)) throw new Error(`${where}: day must be 1–31.`);
    const item = String(t.item ?? '').trim().slice(0, 200);
    if (!item) throw new Error(`${where}: missing description.`);
    const category = String(t.category || 'Other').trim().slice(0, 60);
    if (!known.has(category.toLowerCase())) {
      const c = { name: category, kind: t.kind === 'Income' ? 'Income' : 'Living', sort: categories.length };
      categories.push(c); known.set(category.toLowerCase(), c);
    }
    return { month: t.month, day, item, category: known.get(category.toLowerCase()).name, kind: t.kind,
      amount: Math.round(amount * 100) / 100, note: String(t.note ?? '').slice(0, 500) };
  });
  const savings = (json.savings || []).map((s, i) => {
    const currency = String(s?.currency || '').toUpperCase();
    const amount = Number(s?.amount);
    if (!MONTH_RE.test(s?.month) || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(amount) || amount < 0) {
      throw new Error(`Savings balance #${i + 1} is invalid.`);
    }
    return { month: s.month, currency, amount };
  });
  return { categories, transactions, savings };
}

// Replaces everything in the signed-in account with the backup's contents.
// New data is written first and old data deleted after, so an interrupted restore
// can leave duplicates (fixed by restoring again) but never loses anything.
export async function restoreBackup(backup, onProgress = () => {}) {
  const old = [];
  for (const name of ['transactions', 'categories', 'savings']) {
    const snap = await getDocs(col(name));
    snap.forEach(d => old.push(d.ref.path));
  }
  const ops = [];
  const keep = new Set();
  const catIds = new Map();
  const base = Date.now() - backup.transactions.length;
  backup.categories.forEach(c => {
    const ref = doc(col('categories'));
    catIds.set(c.name.toLowerCase(), ref.id);
    ops.push(b => b.set(ref, { name: c.name, kind: c.kind, sort: c.sort }));
  });
  backup.transactions.forEach((t, i) => {
    const ref = doc(col('transactions'));
    const created = Timestamp.fromMillis(base + i); // keeps the backup's order
    ops.push(b => b.set(ref, {
      month: t.month, day: t.day, item: t.item, categoryId: catIds.get(t.category.toLowerCase()),
      kind: t.kind, amount: t.amount, note: t.note, createdAt: created, updatedAt: created,
    }));
  });
  backup.savings.forEach(s => {
    const ref = doc(col('savings'), `${s.month}_${s.currency}`);
    keep.add(ref.path);
    ops.push(b => b.set(ref, s));
  });
  ops.push(b => b.set(userDoc(), { restoredAt: serverTimestamp() }, { merge: true }));
  for (const path of old) if (!keep.has(path)) ops.push(b => b.delete(doc(db, path)));

  // Firestore allows 500 writes per batch; wait for the server on each one.
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(op => op(batch));
    await batch.commit();
    onProgress(Math.min(i + 400, ops.length), ops.length);
  }
}
