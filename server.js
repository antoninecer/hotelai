'use strict';
const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const overrides = new Map();                                    // editable in /admin (table settings, keys 'p:NAME'); win over .env
const env = new Proxy(process.env, { get: (t, k) => (typeof k === 'string' && overrides.has(k)) ? overrides.get(k) : t[k] });

const PROV = require('./providers');
const prov = c => env['PROVIDER_' + c.toUpperCase()] || PROV[c].default;
const BASE = (env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const SECURE = BASE.startsWith('https');
const TRIAL_TESTS = () => (env.TRIAL_TESTS !== undefined && env.TRIAL_TESTS !== '' && Number(env.TRIAL_TESTS) >= 0) ? Math.floor(Number(env.TRIAL_TESTS)) : 3;   // free tests for newly registered users
const CUR = 'eur';                                              // default currency
const CURRENCIES = ['eur', 'czk', 'usd'];                       // the client picks one; prices (VAT included) are edited by the admin
const PRICE_DEFAULT = { eur: 4900, czk: 119000, usd: 5500 };   // minor units per month, first start only
let billing = null;                                            // set by billing.js below
const productName = () => env.PRODUCT_NAME || 'Hotel AI Visibility Platform – měsíční předplatné';
const SESSION_DAYS = 30;
// Third-party clients are created lazily from the current settings, so a change in /admin (provider or key) applies at once.
let _st = null, _stk = null;
const stripeOn = () => prov('card') === 'stripe' && !!env.STRIPE_SECRET_KEY;
const stripe = new Proxy({}, { get: (_, k) => {
  if (k === 'on') return stripeOn;
  if (!stripeOn()) throw new Error('Platba kartou není nastavena.');
  if (_stk !== env.STRIPE_SECRET_KEY) { _st = require('stripe')(env.STRIPE_SECRET_KEY); _stk = env.STRIPE_SECRET_KEY; }
  return _st[k];
} });
let _mt = null, _mk = '';
const mailer = {
  get on() { return !!PROV.mailConfig(env).host; },
  sendMail(o) {
    const c = PROV.mailConfig(env), k = JSON.stringify(c);
    if (k !== _mk) { _mt = require('nodemailer').createTransport({ host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined }, { replyTo: env.SUPPORT_EMAIL || 'support@hotelai.cz' }); _mk = k; }
    return _mt.sendMail(o);
  },
  verify() { const c = PROV.mailConfig(env); return require('nodemailer').createTransport({ host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined, connectionTimeout: 15000 }).verify(); }
};

// ---------- database ----------
const dbFile = env.DB_FILE || path.join(__dirname, 'data', 'app.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, email TEXT NOT NULL, method TEXT NOT NULL, status TEXT NOT NULL,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, vs TEXT, stripe_session TEXT,
  consent_at INTEGER, created_at INTEGER NOT NULL, paid_at INTEGER);
CREATE TABLE IF NOT EXISTS licenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, email TEXT NOT NULL,
  code_hash TEXT, username TEXT UNIQUE, pass_hash TEXT, status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL, last_login INTEGER);
CREATE INDEX IF NOT EXISTS lic_code ON licenses(code_hash);
CREATE INDEX IF NOT EXISTS lic_email ON licenses(email);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, license_id INTEGER NOT NULL, expires INTEGER NOT NULL, created INTEGER NOT NULL);
`);
db.exec(`CREATE TABLE IF NOT EXISTS prices(currency TEXT PRIMARY KEY, amount INTEGER NOT NULL, updated INTEGER);
CREATE TABLE IF NOT EXISTS price_history(id INTEGER PRIMARY KEY AUTOINCREMENT, currency TEXT, amount INTEGER, at INTEGER);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);`);
for (const r of db.prepare("SELECT k,v FROM settings WHERE k LIKE 'p:%'").all()) if (!r.v.startsWith('enc:')) overrides.set(r.k.slice(2), r.v);
for (const c of CURRENCIES) if (!db.prepare('SELECT 1 FROM prices WHERE currency=?').get(c)) {
  const v = Number(env['PRICE_' + c.toUpperCase()]) || PRICE_DEFAULT[c];
  db.prepare('INSERT INTO prices(currency,amount,updated) VALUES(?,?,?)').run(c, v, Date.now()); db.prepare('INSERT INTO price_history(currency,amount,at) VALUES(?,?,?)').run(c, v, Date.now());
}
db.exec(`CREATE TABLE IF NOT EXISTS app_state(license_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)`);
const addCol = (t, c, d) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
addCol('sessions', 'last_seen', 'INTEGER'); addCol('sessions', 'ua', 'TEXT'); addCol('sessions', 'ip', 'TEXT');
addCol('licenses', 'totp_secret', 'TEXT'); addCol('licenses', 'price_amount', 'INTEGER'); addCol('licenses', 'price_currency', 'TEXT'); addCol('licenses', 'device_hash', 'TEXT'); addCol('licenses', 'device_label', 'TEXT'); addCol('licenses', 'device_at', 'INTEGER');  addCol('licenses', 'totp_pending', 'TEXT');
addCol('licenses', 'kind', "TEXT DEFAULT 'paid'"); addCol('licenses', 'trial_left', 'INTEGER'); addCol('licenses', 'hotel_name', 'TEXT'); addCol('licenses', 'billing', 'TEXT'); addCol('licenses', 'invoice_email', 'TEXT'); addCol('licenses', 'terms_at', 'INTEGER');
addCol('licenses', 'totp_enabled', 'INTEGER DEFAULT 0'); addCol('licenses', 'totp_last', 'INTEGER DEFAULT 0'); addCol('licenses', 'recovery', 'TEXT');

// ---------- device limit, 2FA settings and crypto ----------
const maxDevices = () => env.MAX_DEVICES === undefined ? 2 : (Number(env.MAX_DEVICES) || 0);   // 0 = unlimited
const idleDays = () => Number(env.IDLE_DAYS) || 14;           // a device not seen for this long no longer counts
const appName = () => env.APP_NAME || 'Hotel AI Visibility';
const require2fa = () => env.REQUIRE_2FA === '1';
const QRCode = require('qrcode');
const challenges = new Map();                            // pending 2FA logins (5 min)
const KEYFILE = path.join(path.dirname(dbFile), 'secret.key');
let KEY;
if (env.SECRET_KEY) KEY = crypto.createHash('sha256').update(env.SECRET_KEY).digest();
else { if (!fs.existsSync(KEYFILE)) fs.writeFileSync(KEYFILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); KEY = Buffer.from(fs.readFileSync(KEYFILE, 'utf8').trim(), 'hex'); }
const encrypt = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv), ct = Buffer.concat([c.update(t, 'utf8'), c.final()]); return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.'); };
const decryptSecrets = () => { for (const r of db.prepare("SELECT k,v FROM settings WHERE k LIKE 'p:%' AND v LIKE 'enc:%'").all()) { try { overrides.set(r.k.slice(2), decrypt(r.v.slice(4))); } catch (e) { console.error('Cannot decrypt setting', r.k, '- SECRET_KEY changed?'); } } };
const decrypt = s => { const [iv, tag, ct] = s.split('.').map(x => Buffer.from(x, 'base64')); const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv); d.setAuthTag(tag); return Buffer.concat([d.update(ct), d.final()]).toString('utf8'); };
decryptSecrets();
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32enc(buf) { let bits = 0, v = 0, o = ''; for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { o += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) o += B32[(v << (5 - bits)) & 31]; return o; }
function totp(sec, step) { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', sec).update(c).digest(), o = h[19] & 15; return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0'); }
function verifyTotp(sec, code, lastStep) {   // accepts previous/current/next 30 s step, never a step already used
  code = String(code || '').replace(/\s/g, ''); if (!/^\d{6}$/.test(code)) return null;
  const cur = Math.floor(Date.now() / 30000);
  for (const d of [-1, 0, 1]) { const st = cur + d; if (st > lastStep && crypto.timingSafeEqual(Buffer.from(totp(sec, st)), Buffer.from(code))) return st; }
  return null;
}
const deviceLabel = ua => { ua = String(ua || ''); const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Prohlížeč'; const o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''; return b + (o ? ' · ' + o : ''); };

// ---------- helpers ----------
const now = () => Date.now();
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('')).join('-');
const normCode = c => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashPw = pw => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); };
const DUMMY = hashPw('dummy-password');
function checkPw(pw, stored) {
  const [s, h] = String(stored || DUMMY).split(':');
  const got = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64), want = Buffer.from(h, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want) && !!stored;
}
const validEmail = e => { e = String(e || '').trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 200 ? e : null; };
const fmt = (a, c) => { const m = a / 100; return m.toFixed(m % 1 === 0 && c === 'czk' ? 0 : 2) + ' ' + c.toUpperCase(); };
const priceOf = c => { const r = db.prepare('SELECT amount FROM prices WHERE currency=?').get(c); return r ? r.amount : null; };
const getNote = () => { const r = db.prepare("SELECT v FROM settings WHERE k='price_note'").get(); return r ? r.v : (env.PRICE_NOTE || ''); };
const pickCur = v => CURRENCIES.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : CUR;

async function sendMail(to, subject, text, extra) {
  if (!mailer.on) { console.log(`\n[MAIL – SMTP not configured]\nTo: ${to}\nSubject: ${subject}\n${text}\n`); return; }
  try { await mailer.sendMail(Object.assign({ from: env.MAIL_FROM || env.SMTP_USER, to, subject, text }, extra || {})); }
  catch (e) { console.error('Mail failed for', to, e.message); }
}

// ---------- licensing ----------
function fulfill(orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!o) return { error: 'not_found' };
  if (o.status === 'paid') return { already: true };
  if (o.status !== 'pending') return { error: 'bad_status' };
  if (o.license_id) {   // a registered (trial) user pays: the existing account becomes a paid one, no new access code
    db.transaction(() => {
      db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=?").run(now(), orderId);
      db.prepare("UPDATE licenses SET order_id=?, kind='paid', trial_left=NULL WHERE id=?").run(orderId, o.license_id);
    })();
    return { upgraded: true, email: o.email };
  }
  const code = newCode();
  db.transaction(() => {
    db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=?").run(now(), orderId);
    db.prepare('INSERT INTO licenses(order_id,email,code_hash,created_at) VALUES(?,?,?,?)').run(orderId, o.email, sha(normCode(code)), now());
  })();
  return { code, email: o.email };
}
async function deliver(orderId) {
  const r = fulfill(orderId);
  if (r.code) await sendMail(r.email, 'Platba přijata – váš přístupový kód',
`Děkujeme, platba za licenci byla přijata.

Váš jedinečný přístupový kód:

    ${r.code}

Přihlaste se zde: ${BASE}/login
Po prvním přihlášení si v sekci Účet nastavte vlastní uživatelské jméno a heslo. Kód pak přestane fungovat.

Kód nikomu nesdělujte: umožňuje přístup k vaší licenci.`);
  return r;
}

// ---------- sessions (one session = one device) ----------
const idle = () => idleDays() * 864e5;
function sessionToken(req) { const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || ''); return m && m[1]; }
function startSession(req, res, licenseId) {
  const t = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token_hash,license_id,expires,created,last_seen,ua,ip) VALUES(?,?,?,?,?,?,?)')
    .run(sha(t), licenseId, now() + SESSION_DAYS * 864e5, now(), now(), String(req.get('user-agent') || '').slice(0, 300), req.ip || '');
  res.append('Set-Cookie', `sid=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${SECURE ? '; Secure' : ''}`);
}
const liveSessions = id => db.prepare('SELECT * FROM sessions WHERE license_id=? AND expires>? AND last_seen>? ORDER BY last_seen ASC').all(id, now(), now() - idle());
// Starts a session unless the device limit is reached. Returns false after sending a 409.
const bind = () => env.DEVICE_BIND !== '0';       // licence is bound to the first device (browser profile) it is used on; not transferable
const didOf = req => (/(?:^|;\s*)did=([a-f0-9]{48})/.exec(req.headers.cookie || '') || [])[1];
function admit(req, res, lic, replaceOldest) {
  const tester = lic.kind === 'tester';   // tester accounts: no device binding, no device limit, no 2FA requirement, no payment
  if (bind() && !tester) {
    const d = didOf(req);
    if (!lic.device_hash) {
      const nd = crypto.randomBytes(24).toString('hex');
      db.prepare('UPDATE licenses SET device_hash=?, device_label=?, device_at=? WHERE id=?').run(sha(nd), deviceLabel(req.get('user-agent')), now(), lic.id);
      res.append('Set-Cookie', `did=${nd}; HttpOnly; Path=/; SameSite=Lax; Max-Age=63072000${SECURE ? '; Secure' : ''}`);
    } else if (!d || sha(d) !== lic.device_hash) {
      res.status(403).json({ deviceBound: true, error: `Tato licence je vázána na jedno zařízení (${lic.device_label || 'první použité zařízení'}) a není přenosná. Pro další počítač je potřeba další licence. Změna zařízení: ${env.SUPPORT_EMAIL || 'support@hotelai.cz'}.` });
      return false;
    }
  }
  if (maxDevices() > 0 && !tester) {
    const live = liveSessions(lic.id);
    if (live.length >= maxDevices()) {
      if (!replaceOldest) { res.status(409).json({ deviceLimit: true, error: `Licence je přihlášena na ${live.length} zařízeních (limit ${maxDevices()}). Můžete se přihlásit a odhlásit nejstarší zařízení.` }); return false; }
      for (const x of live.slice(0, live.length - maxDevices() + 1)) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(x.token_hash);
    }
  }
  db.prepare('UPDATE licenses SET last_login=? WHERE id=?').run(now(), lic.id);
  startSession(req, res, lic.id);
  return true;
}
function auth(req) {
  const t = sessionToken(req); if (!t) return null;
  const h = sha(t), l = db.prepare("SELECT l.*, s.last_seen AS _seen FROM sessions s JOIN licenses l ON l.id=s.license_id WHERE s.token_hash=? AND s.expires>? AND s.last_seen>? AND l.status='active'").get(h, now(), now() - idle());
  if (l && now() - l._seen > 60000) db.prepare('UPDATE sessions SET last_seen=? WHERE token_hash=?').run(now(), h);
  if (l && bind() && l.kind !== 'tester' && l.device_hash) { const d = didOf(req); if (!d || sha(d) !== l.device_hash) return null; }
  return l || null;
}
// second factor: 6-digit authenticator code (each 30 s step usable once) or a single-use recovery code
function checkSecondFactor(lic, code) {
  const c = String(code || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    const st = verifyTotp(Buffer.from(decrypt(lic.totp_secret), 'hex'), c, lic.totp_last || 0);
    if (st == null) return false;
    db.prepare('UPDATE licenses SET totp_last=? WHERE id=?').run(st, lic.id); return true;
  }
  const n = c.toLowerCase().replace(/[^a-f0-9]/g, ''); if (n.length !== 10) return false;
  const list = JSON.parse(lic.recovery || '[]'), i = list.indexOf(sha(n)); if (i < 0) return false;
  list.splice(i, 1); db.prepare('UPDATE licenses SET recovery=? WHERE id=?').run(JSON.stringify(list), lic.id); return true;
}

// ---------- middleware ----------
const app = express();
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'");
  res.set('X-Frame-Options', 'DENY');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.path === '/app') { // sign-in popups for the optional guest profile (Google / Microsoft)
    res.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline' https://accounts.google.com https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://accounts.google.com; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-src https://accounts.google.com https://login.microsoftonline.com; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com; frame-ancestors 'none'");
    res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  }
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  res.set('X-Permitted-Cross-Domain-Policies', 'none');
  res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  if (req.path.startsWith('/api/') || req.path === '/app') res.set('Cache-Control', 'no-store');
  next();
});
app.disable('x-powered-by');
app.set('trust proxy', env.TRUST_PROXY === '1');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  if (SECURE) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
const hits = new Map();
const limit = (name, max, windowMs) => (req, res, next) => {
  const k = name + ':' + req.ip, t = now(), h = hits.get(k);
  if (!h || h.reset < t) hits.set(k, { n: 1, reset: t + windowMs });
  else if (++h.n > max) return res.status(429).json({ error: 'Příliš mnoho pokusů. Zkuste to později.' });
  next();
};
setInterval(() => { const t = now(); for (const [k, v] of hits) if (v.reset < t) hits.delete(k); db.prepare('DELETE FROM sessions WHERE expires<? OR last_seen<?').run(t, t - idle()); for (const [k, v] of challenges) if (v.expires < t) challenges.delete(k); }, 600000).unref();
const csrf = (req, res, next) => req.get('x-requested-with') === 'fetch' ? next() : res.status(403).json({ error: 'Forbidden' });
const json = express.json({ limit: '10kb' });

// ---------- Stripe webhook (raw body, before JSON parser) ----------
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe.on() || !env.STRIPE_WEBHOOK_SECRET) return res.sendStatus(503);
  let ev;
  try { ev = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], env.STRIPE_WEBHOOK_SECRET); }
  catch (e) { return res.status(400).send('Bad signature'); }
  try { if (billing) await billing.handle(ev); } catch (e) { console.error('billing event', ev.type, e); return res.sendStatus(500); }   // 500 -> Stripe retries
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(ev.type) && ev.data.object.mode !== 'subscription') {   // one-off (legacy) orders
    const s = ev.data.object, id = s.metadata && s.metadata.order_id;
    const o = id && db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    if (o && s.payment_status === 'paid' && s.amount_total === o.amount && String(s.currency).toLowerCase() === o.currency) await deliver(id);
    else if (o && s.payment_status === 'paid') console.error('Amount/currency mismatch for order', id);
  }
  res.json({ received: true });
});

// ---------- public API ----------
app.get('/api/config', (req, res) => res.json({
  prices: Object.fromEntries(CURRENCIES.map(c => [c, { amount: priceOf(c), label: fmt(priceOf(c), c) }])), note: getNote(), product: productName(), trial: TRIAL_TESTS(), card: stripe.on(),
  bank: !!env.BANK_IBAN }));

app.post('/api/checkout', json, csrf, limit('buy', 15, 3600e3), async (req, res) => {
  const tl = auth(req), trialLic = tl && tl.kind === 'trial' ? tl : null;   // a logged-in trial user upgrades the existing account
  const email = trialLic ? validEmail(trialLic.invoice_email || trialLic.email) : validEmail(req.body.email);
  if (!email) return res.status(400).json({ error: 'Zadejte platný e-mail.' });
  if (req.body.consent !== true) return res.status(400).json({ error: 'Potvrďte souhlas s obchodními podmínkami.' });
  if (!stripe.on()) return res.status(503).json({ error: 'Platba kartou zatím není nastavena.' });
  const id = crypto.randomUUID(), cur = pickCur(req.body.currency), amount = priceOf(cur);
  db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,consent_at,created_at,license_id) VALUES(?,?,?,?,?,?,?,?,?)").run(id, email, 'stripe', 'pending', amount, cur, now(), now(), trialLic ? trialLic.id : null);
  try {
    const s = await stripe.checkout.sessions.create({
      mode: 'subscription', customer_email: email, metadata: { order_id: id }, subscription_data: { metadata: { order_id: id } },
      line_items: [{ quantity: 1, price_data: { currency: cur, unit_amount: amount, recurring: { interval: 'month' }, product_data: { name: productName() } } }],
      billing_address_collection: 'required', tax_id_collection: { enabled: true },
      ...(env.STRIPE_TOS === '1' ? { consent_collection: { terms_of_service: 'required' } } : {}),
      success_url: BASE + '/?paid=1', cancel_url: BASE + '/',
      ...(env.STRIPE_PAYMENT_METHODS ? { payment_method_types: env.STRIPE_PAYMENT_METHODS.split(',').map(x => x.trim()) } : {}) });
    db.prepare('UPDATE orders SET stripe_session=? WHERE id=?').run(s.id, id);
    res.json({ url: s.url });
  } catch (e) { console.error('Stripe error', e.message); db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(id); res.status(502).json({ error: 'Nepodařilo se zahájit platbu.' }); }
});


// ---------- registration with free tests ----------
const MAILSTATEMENT = `E-mailové adresy používáme výhradně pro provoz služby: zaslání přístupu, odpovědi na vaše dotazy v podpoře (jen pokud nás sami kontaktujete), upozornění k účtu a placení a zaslání faktur. Nepoužijeme je k obchodním sdělením ani newsletterům a databázi uživatelů neposkytujeme třetím stranám (kromě zpracovatelů nezbytných pro platby a fakturaci, tedy Stripe a iDoklad, pouze v rozsahu potřebném k vystavení dokladu).`;
const addrOk = a => a && typeof a === 'object';
app.post('/api/register', json, csrf, limit('register', 6, 3600e3), async (req, res) => {
  const b = req.body || {}, email = validEmail(b.email), inv = validEmail(b.invoice_email);
  const hotel = String(b.hotel || '').trim().slice(0, 120), name = String(b.name || '').trim().slice(0, 120), country = String(b.country || '').trim().toUpperCase();
  const ad = b.address || {}, address = { line1: String(ad.line1 || '').trim().slice(0, 120), city: String(ad.city || '').trim().slice(0, 80), postal_code: String(ad.postal_code || '').trim().slice(0, 20), country };
  const vat = String(b.vat_id || '').replace(/\s/g, '').toUpperCase().slice(0, 20), ico = String(b.company_id || '').replace(/\s/g, '').slice(0, 20);
  if (!hotel) return res.status(400).json({ error: 'Vyplňte název hotelu.' });
  if (!email) return res.status(400).json({ error: 'Zadejte platný kontaktní e-mail.' });
  if (!inv) return res.status(400).json({ error: 'Zadejte platný e-mail pro zasílání faktur.' });
  if (!name || !address.line1 || !address.city || !/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: 'Vyplňte fakturační údaje: název nebo jméno, ulici, město a zemi (dvoupísmenný kód, např. CZ).' });
  if (b.consent_terms !== true || b.ack_fee !== true) return res.status(400).json({ error: 'Potvrďte souhlas s obchodními podmínkami a seznámení s pravidly bezplatných testů a placení.' });
  const cur = CUR, amount = priceOf(cur), n = TRIAL_TESTS();
  const prior = db.prepare('SELECT 1 FROM licenses WHERE lower(email)=? OR lower(invoice_email)=?').get(email, email);
  if (prior) {   // the same answer either way (no account enumeration); the existing owner is told
    await sendMail(email, 'Registrace: účet s touto adresou už existuje', `Dobrý den,\n\nněkdo (pravděpodobně vy) se znovu zaregistroval s touto adresou. Účet už existuje, nový přístup se nevytvořil.\nPřihlaste se na ${BASE}/login, případně použijte „Zapomenuté heslo“ (${BASE}/login).\n\n${MAILSTATEMENT}\n`);
    return res.json({ ok: true });
  }
  const oid = crypto.randomUUID(), code = newCode(), t0 = now();
  db.transaction(() => {
    db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,consent_at,created_at,name,address,vat_id,country) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(oid, email, 'trial', 'trial', 0, cur, t0, t0, name, JSON.stringify(address), vat, country);
    db.prepare("INSERT INTO licenses(order_id,email,code_hash,created_at,kind,trial_left,hotel_name,billing,invoice_email,terms_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(oid, email, sha(normCode(code)), t0, 'trial', n, hotel, JSON.stringify({ name, address, vat_id: vat, company_id: ico }), inv, t0);
  })();
  const price = amount ? fmt(amount, cur) + ' měsíčně (vč. DPH)' : 'dle ceníku';
  await sendMail(email, 'Registrace dokončena – váš přístupový kód', `Dobrý den,

děkujeme za registraci hotelu ${hotel}.

Váš jedinečný přístupový kód:

    ${code}

Přihlaste se zde: ${BASE}/login
Po prvním přihlášení si v sekci Účet nastavte vlastní uživatelské jméno a heslo. Kód pak přestane fungovat.

JAK TO FUNGUJE
• Máte ${n} testy (skeny) zdarma. Každé spuštění skenu v aplikaci spotřebuje jeden test.
• Poté je pro další používání nutné měsíční předplatné: ${price}.
• Po každé platbě vystavíme fakturu automaticky na vaše fakturační údaje (${name}, ${address.line1}, ${address.city}, ${country}${vat ? ', DIČ ' + vat : ''}) a pošleme ji na adresu ${inv}.

VAŠE E-MAILOVÉ ADRESY
Kontaktní e-mail: ${email} (přístup, podpora, upozornění k účtu).
Fakturační e-mail: ${inv} (faktury).
${MAILSTATEMENT}

Podrobnosti: ${BASE}/terms
Podpora: ${env.SUPPORT_EMAIL || 'support@hotelai.cz'} (odpovídáme jen na vaše dotazy).
Kód nikomu nesdělujte: umožňuje přístup k vašemu účtu.`);
  res.json({ ok: true });
});
const trialInfo = l => l.kind === 'trial' ? { kind: 'trial', left: Math.max(0, l.trial_left || 0), total: TRIAL_TESTS() } : { kind: 'paid' };
app.post('/api/trial/consume', json, csrf, (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  if (l.kind !== 'trial') return res.json({ ok: true, kind: 'paid' });
  const r = db.prepare("UPDATE licenses SET trial_left=trial_left-1 WHERE id=? AND kind='trial' AND trial_left>0").run(l.id);
  const left = db.prepare('SELECT trial_left FROM licenses WHERE id=?').get(l.id).trial_left;
  if (!r.changes) return res.status(402).json({ error: 'Bezplatné testy jsou vyčerpané. Pro další skeny aktivujte měsíční předplatné v sekci Účet.', needsPayment: true, left: 0 });
  res.json({ ok: true, kind: 'trial', left });
});

app.post('/api/login', json, csrf, limit('login', 20, 15 * 60e3), (req, res) => {
  const { code, username, password, replaceOldest } = req.body || {};
  let lic = null;
  if (code) lic = db.prepare("SELECT * FROM licenses WHERE code_hash=? AND status='active'").get(sha(normCode(code)));
  else if (username && password) {
    const u = db.prepare("SELECT * FROM licenses WHERE username=? AND status='active'").get(String(username).toLowerCase().trim());
    if (checkPw(String(password), u && u.pass_hash)) lic = u;
  }
  if (!lic) return res.status(401).json({ error: 'Neplatné přihlašovací údaje.' });
  if (lic.totp_enabled) {   // applies to code logins too, so a reset code cannot bypass 2FA
    const ticket = crypto.randomBytes(24).toString('hex');
    challenges.set(sha(ticket), { licId: lic.id, expires: now() + 5 * 60e3, tries: 0, verified: false, viaCode: !!code });
    return res.json({ needs2fa: true, ticket });
  }
  if (admit(req, res, lic, !!replaceOldest)) res.json({ ok: true, needsSetup: !lic.username || !!code });   // code login always leads to the account page
});
app.post('/api/login/2fa', json, csrf, limit('login2fa', 30, 15 * 60e3), (req, res) => {
  const { ticket, code, replaceOldest } = req.body || {};
  const k = sha(String(ticket || '')), ch = challenges.get(k);
  if (!ch || ch.expires < now()) return res.status(401).json({ error: 'Platnost přihlášení vypršela, začněte znovu.' });
  const lic = db.prepare("SELECT * FROM licenses WHERE id=? AND status='active'").get(ch.licId);
  if (!lic) return res.status(401).json({ error: 'Neplatné přihlašovací údaje.' });
  if (!ch.verified) {
    if (++ch.tries > 5) { challenges.delete(k); return res.status(429).json({ error: 'Příliš mnoho pokusů. Začněte znovu.' }); }
    if (!checkSecondFactor(lic, code)) return res.status(401).json({ error: 'Neplatný ověřovací kód.' });
    ch.verified = true;
  }
  if (!admit(req, res, lic, !!replaceOldest)) return;   // 409: ticket stays valid, the code is not asked again
  challenges.delete(k);
  res.json({ ok: true, needsSetup: !lic.username || ch.viaCode });
});

app.post('/api/forgot', json, csrf, limit('forgot', 5, 3600e3), async (req, res) => {
  const email = validEmail(req.body.email);
  if (email) {
    for (const l of db.prepare("SELECT * FROM licenses WHERE email=? AND status='active'").all(email)) {
      const code = newCode();
      db.prepare('UPDATE licenses SET code_hash=? WHERE id=?').run(sha(normCode(code)), l.id);
      await sendMail(email, 'Nový přístupový kód',
`Požádali jste o obnovení přístupu.

Jednorázový přístupový kód: ${code}

Přihlaste se na ${BASE}/login pomocí kódu a v sekci Účet nastavte nové jméno a heslo.
Pokud jste o obnovení nežádali, tento e-mail ignorujte (stávající heslo zůstává platné, dokud kód nepoužijete).`);
    }
  }
  res.json({ ok: true });   // always the same answer
});

// ---------- authenticated API ----------
app.get('/healthz', (req, res) => { try { db.prepare('SELECT 1').get(); res.send('ok'); } catch { res.status(500).send('db'); } });
app.get('/api/me', (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  res.json({ device: l.device_label ? { label: l.device_label, at: l.device_at } : null, subscription: l.stripe_customer ? (l.sub_status || 'active') : null, email: l.email, username: l.username, hasCredentials: !!l.username, trial: trialInfo(l), hotel: l.hotel_name || null, invoiceEmail: l.invoice_email || null, billing: l.kind === 'trial' && l.billing ? JSON.parse(l.billing) : null, totp: !!l.totp_enabled, require2fa: require2fa(), maxDevices: maxDevices() });
});
app.get('/api/schema', limit('schema', 30, 3600e3), async (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  try { res.json(await require('./schemafetch').getBlocks(req.query.domain)); }
  catch (e) { res.status(422).json({ error: String(e.message || e).slice(0, 160) }); }
});
// Prompt writing uses the configured local OpenAI-compatible model API. Measurement calls still go to the selected public models.
app.post('/api/local/generate', express.json({ limit: '64kb' }), csrf, limit('local_prompt', 240, 3600e3), async (req, res) => {
  if (!auth(req)) return res.status(401).json({ error: 'Nepřihlášen.' });
  const prompt = String(req.body?.prompt || '').trim();
  const kind = req.body?.kind === 'translation' ? 'translation' : 'prompts';
  const count = Math.floor(Number(req.body?.count) || 0);
  if (!prompt || prompt.length > 14000 || count < 1 || count > 100) return res.status(400).json({ error: 'Neplatný požadavek na lokální model.' });
  const model = String(env.PROMPT_MODEL || 'prelude').trim();
  let endpoint;
  try {
    const base = new URL(String(env.PROMPT_API_BASE_URL || ''));
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('invalid URL');
    base.pathname = base.pathname.replace(/\/+$/, '') + '/chat/completions'; base.search = ''; endpoint = base.toString();
  } catch { return res.status(503).json({ error: 'Lokální OpenAI kompatibilní model není nakonfigurovaný.' }); }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 120000);
  try {
    const upstream = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'You are a careful multilingual assistant. Reply only to the current user request. If asked for JSON, return only valid JSON. Do not continue the conversation with invented messages.' },
        { role: 'user', content: prompt }
      ],
      stream: false, temperature: 0.2, top_p: 0.85,
      max_tokens: Math.min(1200, Math.max(256, count * 45)),
      stop: ['<|im_start|>', '<|im_end|>']
    }), signal: controller.signal });
    const raw = await upstream.text(); let data = null;
    try { data = JSON.parse(raw); } catch { /* do not echo raw upstream contents */ }
    if (!upstream.ok) {
      console.warn(`[prompt-inference] requested=${model} http=${upstream.status}`);
      return res.status(502).json({ error: `Local model API returned HTTP ${upstream.status}.` });
    }
    let response = data?.choices?.[0]?.message?.content;
    if (typeof response !== 'string' || response.length > 50000) {
      console.warn(`[prompt-inference] requested=${model} reported=${String(data?.model || 'unknown')} invalid_response=1`);
      return res.status(502).json({ error: 'Local model returned an unreadable response.' });
    }
    const actualModel = typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : 'unknown';
    console.info(`[prompt-inference] requested=${model} reported=${actualModel} status=ok`);
    response = response.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<\|(?:im_start|im_end|think)\|>/gi, '').trim();
    res.json({ response, model: actualModel, requestedModel: model, backend: 'local-openai-compatible' });
  } catch (e) {
    console.error(`[prompt-inference] requested=${model} error=${e.name === 'AbortError' ? 'timeout' : 'unreachable'}`);
    res.status(e.name === 'AbortError' ? 504 : 502).json({ error: e.name === 'AbortError' ? 'Lokální model překročil časový limit.' : 'Lokální model API není ze serveru dostupné.' });
  } finally { clearTimeout(timer); }
});
app.post('/api/logout', csrf, (req, res) => {
  const t = sessionToken(req); if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
  res.append('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true });
});
app.post('/api/account/credentials', json, csrf, limit('cred', 20, 3600e3), (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  const u = String(req.body.username || '').toLowerCase().trim(), p = String(req.body.password || '');
  if (!/^[a-z0-9._-]{3,32}$/.test(u)) return res.status(400).json({ error: 'Uživatelské jméno: 3–32 znaků (a–z, 0–9, tečka, pomlčka, podtržítko).' });
  if (p.length < 10 || p.length > 200) return res.status(400).json({ error: 'Heslo musí mít alespoň 10 znaků.' });
  if (db.prepare('SELECT id FROM licenses WHERE username=? AND id!=?').get(u, l.id)) return res.status(409).json({ error: 'Toto uživatelské jméno je obsazené.' });
  db.prepare('UPDATE licenses SET username=?, pass_hash=?, code_hash=NULL WHERE id=?').run(u, hashPw(p), l.id);
  // sign out other devices, keep this one
  db.prepare('DELETE FROM sessions WHERE license_id=? AND token_hash!=?').run(l.id, sha(sessionToken(req)));
  res.json({ ok: true });
});

// ---------- per-account app data (hotels, scans, history, own prompts; never API keys) ----------
const bigJson = express.json({ limit: '25mb' });
// Data at rest: AES-256-GCM. Secrets (MCP tokens, API keys) are stripped even if a client ever sent them.
const SECRET_KEYS = /^(tok|te|token|access_token|refresh_token|authorization|apikey|api_key|secret|password|pw)$/i;
const stripSecrets = v => { if (Array.isArray(v)) return v.map(stripSecrets); if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) if (!SECRET_KEYS.test(k)) o[k] = stripSecrets(x); return o; } return v; };
const ENC = 'enc1:';
const readState = d => d == null ? null : d.startsWith(ENC) ? decrypt(d.slice(ENC.length)) : d;
for (const r of db.prepare('SELECT license_id, data FROM app_state').all()) if (!r.data.startsWith(ENC)) db.prepare('UPDATE app_state SET data=? WHERE license_id=?').run(ENC + encrypt(r.data), r.license_id);
app.get('/api/state', (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  const r = db.prepare('SELECT data, updated FROM app_state WHERE license_id=?').get(l.id);
  res.set('Cache-Control', 'no-store'); res.json({ uid: l.id, updated: r ? r.updated : 0, data: r ? readState(r.data) : null });
});
app.put('/api/state', bigJson, csrf, limit('state', 600, 3600e3), (req, res) => {
  const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
  const d = req.body && req.body.data; if (typeof d !== 'string' || d.length > 24e6) return res.status(400).json({ error: 'Bad data' });
  let clean; try { clean = JSON.stringify(stripSecrets(JSON.parse(d))); } catch { return res.status(400).json({ error: 'Bad data' }); }
  db.prepare('INSERT INTO app_state(license_id,data,updated) VALUES(?,?,?) ON CONFLICT(license_id) DO UPDATE SET data=excluded.data, updated=excluded.updated').run(l.id, ENC + encrypt(clean), now());
  res.json({ ok: true });
});

// ---------- devices and two-factor authentication ----------
const need = (req, res) => { const l = auth(req); if (!l) res.status(401).json({ error: 'Nepřihlášen.' }); return l; };
app.get('/api/account/devices', (req, res) => {
  const l = need(req, res); if (!l) return; const cur = sha(sessionToken(req));
  res.json(liveSessions(l.id).reverse().map(s => ({ id: s.token_hash.slice(0, 12), label: deviceLabel(s.ua), ip: s.ip, last_seen: s.last_seen, current: s.token_hash === cur })));
});
app.post('/api/account/devices/revoke', json, csrf, (req, res) => {
  const l = need(req, res); if (!l) return; const id = String(req.body.id || '');
  if (!/^[a-f0-9]{12}$/.test(id)) return res.status(400).json({ error: 'Neplatné zařízení.' });
  db.prepare('DELETE FROM sessions WHERE license_id=? AND substr(token_hash,1,12)=? AND token_hash!=?').run(l.id, id, sha(sessionToken(req)));
  res.json({ ok: true });
});
app.post('/api/account/2fa/setup', json, csrf, limit('2fa', 20, 3600e3), async (req, res) => {
  const l = need(req, res); if (!l) return;
  if (!l.username) return res.status(400).json({ error: 'Nejdřív nastavte uživatelské jméno a heslo.' });
  if (l.totp_enabled) return res.status(409).json({ error: 'Dvoufázové ověření je již zapnuté.' });
  const secret = crypto.randomBytes(20);
  db.prepare('UPDATE licenses SET totp_pending=? WHERE id=?').run(encrypt(secret.toString('hex')), l.id);
  const b32 = b32enc(secret), uri = `otpauth://totp/${encodeURIComponent(appName() + ':' + l.username)}?secret=${b32}&issuer=${encodeURIComponent(appName())}&digits=6&period=30`;
  res.json({ secret: b32, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});
app.post('/api/account/2fa/enable', json, csrf, limit('2fa', 20, 3600e3), (req, res) => {
  const l = need(req, res); if (!l) return;
  if (!l.totp_pending) return res.status(400).json({ error: 'Nejdřív spusťte nastavení.' });
  const sec = Buffer.from(decrypt(l.totp_pending), 'hex'), st = verifyTotp(sec, req.body.code, 0);
  if (st == null) return res.status(401).json({ error: 'Neplatný kód. Zkontrolujte čas v telefonu a zkuste to znovu.' });
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex').replace(/^(.{5})(.{5})$/, '$1-$2'));
  db.prepare('UPDATE licenses SET totp_secret=?, totp_pending=NULL, totp_enabled=1, totp_last=?, recovery=? WHERE id=?')
    .run(encrypt(sec.toString('hex')), st, JSON.stringify(codes.map(c => sha(c.replace('-', '')))), l.id);
  db.prepare('DELETE FROM sessions WHERE license_id=? AND token_hash!=?').run(l.id, sha(sessionToken(req)));
  res.json({ ok: true, recoveryCodes: codes });
});
app.post('/api/account/2fa/disable', json, csrf, limit('2fa', 20, 3600e3), (req, res) => {
  const l = need(req, res); if (!l) return;
  if (!l.totp_enabled) return res.status(400).json({ error: 'Dvoufázové ověření není zapnuté.' });
  if (require2fa()) return res.status(403).json({ error: 'Dvoufázové ověření je u této služby povinné.' });
  if (!checkPw(String(req.body.password || ''), l.pass_hash) || !checkSecondFactor(l, req.body.code)) return res.status(401).json({ error: 'Heslo nebo kód nesouhlasí.' });
  db.prepare('UPDATE licenses SET totp_enabled=0, totp_secret=NULL, totp_pending=NULL, recovery=NULL, totp_last=0 WHERE id=?').run(l.id);
  res.json({ ok: true });
});

// ---------- admin API (e-mail + password, session cookie) ----------
const adminAuth = require('./adminauth')({ app, db, env, encrypt, decrypt, b32enc, verifyTotp, sendMail, sha, hashPw, checkPw, limit, csrf, json, now, SECURE, BASE });
const admin = adminAuth.mw;
app.get('/api/admin/orders', admin, (req, res) => res.json(db.prepare(
  "SELECT o.*, l.id AS license_id, l.username, l.status AS license_status, l.last_login FROM orders o LEFT JOIN licenses l ON l.order_id=o.id ORDER BY o.created_at DESC LIMIT 500").all()));
app.post('/api/admin/licenses/:id/revoke', admin, (req, res) => {
  db.prepare("UPDATE licenses SET status='revoked', code_hash=NULL WHERE id=?").run(req.params.id);
  db.prepare('DELETE FROM sessions WHERE license_id=?').run(req.params.id);
  res.json({ ok: true });
});
app.post('/api/admin/licenses/:id/reissue', admin, async (req, res) => {
  const l = db.prepare("SELECT * FROM licenses WHERE id=? AND status='active'").get(req.params.id);
  if (!l) return res.status(404).json({ error: 'not_found' });
  const code = newCode(); db.prepare('UPDATE licenses SET code_hash=? WHERE id=?').run(sha(normCode(code)), l.id);
  await sendMail(l.email, 'Nový přístupový kód', `Váš nový jednorázový přístupový kód: ${code}\nPřihlaste se na ${BASE}/login a nastavte nové jméno a heslo v sekci Účet.`);
  res.json({ ok: true });
});

app.post('/api/admin/licenses/:id/reset-device', admin, (req, res) => {   // approved device change (e.g. new PC after a failure)
  db.prepare('UPDATE licenses SET device_hash=NULL, device_label=NULL, device_at=NULL WHERE id=?').run(req.params.id);
  db.prepare('DELETE FROM sessions WHERE license_id=?').run(req.params.id); res.json({ ok: true });
});
app.post('/api/admin/licenses/:id/reset2fa', admin, (req, res) => {   // lost phone and recovery codes
  db.prepare('UPDATE licenses SET totp_enabled=0, totp_secret=NULL, totp_pending=NULL, recovery=NULL, totp_last=0 WHERE id=?').run(req.params.id);
  db.prepare('DELETE FROM sessions WHERE license_id=?').run(req.params.id);
  res.json({ ok: true });
});

billing = require('./billing')({ app, db, stripe, env, mailer, sendMail, auth, admin, csrf, json, limit, BASE, now, deliver, priceOf, fmt, CURRENCIES, getNote });
const bank = require('./bank')({ auth, app, db, env, mailer, sendMail, admin, json, csrf, limit, BASE, now, deliver, billing, priceOf, fmt, CURRENCIES, pickCur, CUR, validEmail });

require('./admin')({ encrypt, readState, app, db, env, overrides, admin, json, now, sendMail, billing, bank, deliver, priceOf, fmt, CURRENCIES, stripe, BASE });
require('./designs')({ app, db, env, admin, json, sendMail, now, BASE });
require('./topup')({ app, db, env, admin, json, sendMail, now });
require('./watch')({ app, db, env, overrides, PROV, prov, admin, json, mailer, stripe, sendMail, now, PARAMS: require('./admin').PARAMS });

// ---------- pages ----------
const PUB = path.join(__dirname, 'public');
app.get('/register', (req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(path.join(PUB, 'register.html')); });
app.get('/app', (req, res) => {
  const lic = auth(req);
  if (!lic) return res.redirect('/login');
  if (require2fa() && !lic.totp_enabled && lic.kind !== 'tester') return res.redirect('/account?need2fa=1');
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'private', 'app.html'));
});
app.get('/admin/join', (req, res) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); res.sendFile(path.join(PUB, 'admin-join.html')); });
app.get('/admin', (req, res) => { res.set('Cache-Control', 'no-store'); res.sendFile(path.join(PUB, 'admin.html')); });
app.get('/login', (req, res) => res.sendFile(path.join(PUB, 'login.html')));
app.get('/account', (req, res) => { if (!auth(req)) return res.redirect('/login'); res.sendFile(path.join(PUB, 'account.html')); });
app.use(express.static(PUB, { index: 'index.html', extensions: ['html'] }));
app.use((req, res) => res.status(404).send('Not found'));

const PORT = Number(env.PORT) || 3000;
app.listen(PORT, () => console.log(`Server running at ${BASE} (port ${PORT}). Stripe: ${stripe.on() ? 'on' : 'off'}, SMTP: ${mailer.on ? 'on' : 'off (emails printed here)'}, bank: ${env.BANK_IBAN ? 'on' : 'off'}`));
