'use strict';
// Subscription billing: Stripe (payments) -> iDoklad (invoices) -> monthly accounting report.
// Plugged into server.js via init(). Every payment is stored first, invoicing is retried from a queue, nothing is lost.
const EU = { AT: 20, BE: 21, BG: 20, HR: 25, CY: 19, CZ: 21, DK: 25, EE: 24, FI: 25.5, FR: 20, DE: 19, GR: 24, HU: 27, IE: 23, IT: 22, LV: 21, LT: 21, LU: 17, MT: 18, NL: 21, PL: 23, PT: 23, RO: 21, SK: 23, SI: 22, ES: 21, SE: 25 };
const r2 = n => Math.round(n * 100) / 100;
const csvCell = v => { v = v == null ? '' : String(v); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const toCsv = (cols, rows) => '﻿' + [cols.join(';'), ...rows.map(r => cols.map(c => csvCell(r[c])).join(';'))].join('\r\n') + '\r\n';
const dt = ms => ms ? new Date(ms).toISOString().slice(0, 10) : '';

module.exports = function init({ app, db, stripe, env, mailer, sendMail, auth, admin, csrf, json, limit, BASE, now, deliver, priceOf, fmt, CURRENCIES, getNote }) {
  const rates = () => { let x = {}; try { x = env.VAT_RATES_JSON ? JSON.parse(env.VAT_RATES_JSON) : {}; } catch {} return Object.assign({}, EU, x); };
  const sellerCountry = () => (env.SELLER_COUNTRY || 'CZ').toUpperCase();
  db.exec(`
  CREATE TABLE IF NOT EXISTS stripe_events(id TEXT PRIMARY KEY, type TEXT, at INTEGER);
  CREATE TABLE IF NOT EXISTS payments(
    id TEXT PRIMARY KEY, license_id INTEGER, email TEXT, name TEXT, paid_at INTEGER, period_start INTEGER, period_end INTEGER,
    currency TEXT, gross REAL, net REAL, vat REAL, vat_rate REAL, regime TEXT, country TEXT, vat_id TEXT,
    address TEXT, kind TEXT DEFAULT 'payment', ref TEXT, method TEXT DEFAULT 'card',
    idoklad_id INTEGER, doc_number TEXT, inv_status TEXT DEFAULT 'pending', error TEXT, attempts INTEGER DEFAULT 0, next_try INTEGER DEFAULT 0);
  CREATE INDEX IF NOT EXISTS pay_paid ON payments(paid_at);
  CREATE TABLE IF NOT EXISTS reports(month TEXT PRIMARY KEY, sent_at INTEGER);`);
  const addCol = (t, c, d) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
  addCol('licenses', 'stripe_customer', 'TEXT'); addCol('licenses', 'stripe_sub', 'TEXT'); addCol('licenses', 'sub_status', 'TEXT'); addCol('licenses', 'sub_end', 'INTEGER'); addCol('licenses', 'ido_partner', 'INTEGER'); addCol('payments', 'method', "TEXT DEFAULT 'card'");
  db.exec('CREATE INDEX IF NOT EXISTS lic_cust ON licenses(stripe_customer)');

  // ---------- tax regime decision ----------
  function regime(country, vatId) {
    country = String(country || '').toUpperCase();
    if (country === sellerCountry()) return { regime: 'domestic', rate: rates()[sellerCountry()] || 21 };
    if (rates()[country]) return vatId ? { regime: 'reverse_charge', rate: 0 } : { regime: 'oss', rate: rates()[country] };   // EU B2B / EU consumer (OSS)
    return { regime: 'export', rate: 0 };                                                                                 // outside the EU
  }

  // ---------- Stripe event handling ----------
  const subOf = inv => inv.subscription || (inv.parent && inv.parent.subscription_details && inv.parent.subscription_details.subscription) || null;
  const licBy = (cust, sub) => (cust && db.prepare('SELECT * FROM licenses WHERE stripe_customer=?').get(cust)) || (sub && db.prepare('SELECT * FROM licenses WHERE stripe_sub=?').get(sub)) || null;
  async function onCheckout(s) {
    if (s.mode !== 'subscription') return false;
    const id = s.metadata && s.metadata.order_id, o = id && db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    if (!o) return true;
    const paid = s.payment_status === 'paid' || s.payment_status === 'no_payment_required';
    if (paid && (s.amount_total !== o.amount || String(s.currency).toLowerCase() !== o.currency)) { console.error('Amount/currency mismatch for order', id); return true; }
    const r = paid ? await deliver(id) : null;           // SEPA debit: the licence is issued when async_payment_succeeded / invoice.paid arrives
    const l = db.prepare('SELECT * FROM licenses WHERE order_id=?').get(id);
    if (l) db.prepare("UPDATE licenses SET stripe_customer=?, stripe_sub=?, sub_status='active', price_amount=COALESCE(price_amount,?), price_currency=COALESCE(price_currency,?) WHERE id=?").run(s.customer, s.subscription, o.amount, o.currency, l.id);
    else db.prepare('UPDATE orders SET stripe_session=? WHERE id=?').run(s.id, id);
    return true;
  }
  function onInvoicePaid(inv) {
    if (!(inv.amount_paid > 0)) return;
    if (db.prepare('SELECT 1 FROM payments WHERE id=?').get(inv.id)) return;
    const sub = subOf(inv);
    let l = licBy(inv.customer, sub);
    if (!l) {   // first invoice can arrive before checkout.session.completed was processed: pair by the order in the subscription metadata
      const oid = inv.subscription_details && inv.subscription_details.metadata && inv.subscription_details.metadata.order_id || (inv.lines && inv.lines.data && inv.lines.data[0] && inv.lines.data[0].metadata && inv.lines.data[0].metadata.order_id);
      const o = oid && db.prepare('SELECT * FROM orders WHERE id=?').get(oid);
      if (o) { const dl = deliver(oid); /* async mail, licence row created synchronously inside */ l = db.prepare('SELECT * FROM licenses WHERE order_id=?').get(oid); if (l) db.prepare("UPDATE licenses SET stripe_customer=?, stripe_sub=?, sub_status='active', price_amount=COALESCE(price_amount,?), price_currency=COALESCE(price_currency,?) WHERE id=?").run(inv.customer, sub, o.amount, o.currency, l.id); }
    }
    const addr = inv.customer_address || {}, tax = (inv.customer_tax_ids || [])[0], reg = regime(addr.country, tax && tax.value);
    const gross = inv.amount_paid / 100, net = r2(gross / (1 + reg.rate / 100));
    const line = inv.lines && inv.lines.data && inv.lines.data[0] && inv.lines.data[0].period;
    db.prepare(`INSERT INTO payments(id,license_id,email,name,paid_at,period_start,period_end,currency,gross,net,vat,vat_rate,regime,country,vat_id,address,ref,inv_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(inv.id, l && l.id, inv.customer_email || (l && l.email), inv.customer_name || '', now(),
      line ? line.start * 1000 : null, line ? line.end * 1000 : null, String(inv.currency).toUpperCase(), gross, net, r2(gross - net), reg.rate, reg.regime,
      String(addr.country || ''), tax ? tax.value : '', JSON.stringify(addr), inv.number || '', reg.regime === 'oss' ? 'manual' : 'pending');
    if (l && l.status === 'suspended') db.prepare("UPDATE licenses SET status='active' WHERE id=?").run(l.id);
    if (l) db.prepare("UPDATE licenses SET sub_status='active', kind='paid', trial_left=NULL WHERE id=?").run(l.id);
    if (reg.regime === 'oss') notifyOwner('Platba vyžaduje ruční fakturu (OSS)', `Platba ${inv.id} od ${inv.customer_email} (${addr.country}) ${gross} ${inv.currency.toUpperCase()}: spotřebitel z jiného státu EU, DPH ${reg.rate} % dle sazby cílové země. Vystavte fakturu ručně a zahrňte ji do OSS přiznání.`);
    setImmediate(() => processQueue().catch(e => console.error('queue', e.message)));
  }
  async function onPaymentFailed(inv) {
    const l = licBy(inv.customer, subOf(inv)); if (!l) return;
    db.prepare("UPDATE licenses SET sub_status='past_due' WHERE id=?").run(l.id);
    await sendMail(l.email, 'Platba předplatného se nezdařila', `Platbu za předplatné se nepodařilo strhnout. Aktualizujte platební metodu zde: ${BASE}/account (Spravovat předplatné a platby). Platbu zkusíme opakovat automaticky; při trvalém neúspěchu bude přístup pozastaven, data zůstanou zachována.`);
  }
  function onSubscription(sub, deleted) {
    const l = licBy(sub.customer, sub.id); if (!l) return;
    const dead = deleted || ['canceled', 'unpaid', 'incomplete_expired'].includes(sub.status);
    db.prepare('UPDATE licenses SET sub_status=?, sub_end=? WHERE id=?').run(deleted ? 'canceled' : sub.status + (sub.cancel_at_period_end ? ':ending' : ''), sub.current_period_end ? sub.current_period_end * 1000 : (sub.items && sub.items.data[0] && sub.items.data[0].current_period_end * 1000) || null, l.id);
    if (dead && l.status === 'active') { db.prepare("UPDATE licenses SET status='suspended' WHERE id=?").run(l.id); db.prepare('DELETE FROM sessions WHERE license_id=?').run(l.id); }
  }
  function onRefund(ch) {
    const inv = ch.invoice, p = inv && db.prepare('SELECT * FROM payments WHERE id=?').get(typeof inv === 'string' ? inv : inv.id); if (!p) return;
    const amt = (ch.amount_refunded || 0) / 100, id = p.id + ':refund:' + ch.id;
    const already = db.prepare("SELECT COALESCE(SUM(-gross),0) s FROM payments WHERE kind='refund' AND ref=?").get(ch.id).s;
    if (amt - already <= 0.004) return;
    const d = r2(amt - already), net = r2(d / (1 + p.vat_rate / 100));
    db.prepare(`INSERT OR IGNORE INTO payments(id,license_id,email,name,paid_at,currency,gross,net,vat,vat_rate,regime,country,vat_id,address,kind,ref,inv_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'refund',?, 'manual')`).run(id + ':' + Date.now(), p.license_id, p.email, p.name, now(), p.currency, -d, -net, -r2(d - net), p.vat_rate, p.regime, p.country, p.vat_id, p.address, ch.id);
    notifyOwner('Vrácená platba – vystavte dobropis', `Vráceno ${d} ${p.currency} k platbě ${p.id} (${p.email}). Dobropis k faktuře ${p.doc_number || '(bez čísla)'} vystavte v iDokladu.`);
  }
  async function notifyOwner(subject, text) { if (env.OWNER_EMAIL) await sendMail(env.OWNER_EMAIL, '[Billing] ' + subject, text); else console.warn('[billing]', subject, text); }

  async function handle(ev) {
    if (db.prepare('SELECT 1 FROM stripe_events WHERE id=?').get(ev.id)) return;
    const o = ev.data.object;
    switch (ev.type) {
      case 'checkout.session.completed': case 'checkout.session.async_payment_succeeded': await onCheckout(o); break;
      case 'invoice.paid': case 'invoice.payment_succeeded': onInvoicePaid(o); break;
      case 'invoice.payment_failed': await onPaymentFailed(o); break;
      case 'customer.subscription.updated': onSubscription(o, false); break;
      case 'customer.subscription.deleted': onSubscription(o, true); break;
      case 'charge.refunded': onRefund(o); break;
      default: return;
    }
    db.prepare('INSERT OR IGNORE INTO stripe_events(id,type,at) VALUES(?,?,?)').run(ev.id, ev.type, now());
  }

  // ---------- iDoklad ----------
  const IDO = (env.IDOKLAD_API || 'https://api.idoklad.cz/v3').replace(/\/$/, ''), IDT = env.IDOKLAD_TOKEN_URL || 'https://identity.idoklad.net/connect/token';
  let tok = null, cache = {};
  async function idoToken() {
    if (tok && tok.exp > now() + 60000) return tok.v;
    const r = await fetch(IDT, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.IDOKLAD_CLIENT_ID, client_secret: env.IDOKLAD_CLIENT_SECRET, scope: 'idoklad_api' }) });
    if (!r.ok) throw new Error('iDoklad login ' + r.status);
    const j = await r.json(); tok = { v: j.access_token, exp: now() + (j.expires_in || 3600) * 1000 }; return tok.v;
  }
  async function ido(method, p, body, raw) {
    const r = await fetch(IDO + p, { method, headers: { authorization: 'Bearer ' + await idoToken(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 429) throw new Error('iDoklad rate limit');
    if (!r.ok) throw new Error(`iDoklad ${method} ${p} ${r.status} ${(await r.text()).slice(0, 300)}`);
    if (raw) return Buffer.from(await r.arrayBuffer());
    const t = await r.text(); const j = t ? JSON.parse(t) : {}; return j.Data !== undefined ? j.Data : j;
  }
  const items = d => Array.isArray(d) ? d : (d && d.Items) || [];
  async function lookup(kind, match) {
    if (!cache[kind]) cache[kind] = items(await ido('GET', '/' + kind));
    return cache[kind].find(match);
  }
  async function rateCzk(cur, date) {   // CNB daily rate (needed for VAT in CZK on EUR/USD invoices)
    if (env[cur + '_CZK_FIXED']) return Number(env[cur + '_CZK_FIXED']);
    const d = new Date(date), s = `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
    const r = await fetch('https://www.cnb.cz/cs/financni-trhy/devizovy-trh/kurzy-devizoveho-trhu/kurzy-devizoveho-trhu/denni_kurz.txt?date=' + s);
    if (!r.ok) throw new Error('CNB rate ' + r.status);
    const l = (await r.text()).split('\n').find(x => x.split('|')[3] === cur); if (!l) throw new Error('CNB rate: ' + cur + ' missing');
    return Number(l.split('|')[4].replace(',', '.')) / Number(l.split('|')[2]);
  }
  async function issue(p) {
    const addr = JSON.parse(p.address || '{}'), cc = String(p.country || sellerCountry()).toUpperCase();
    const country = await lookup('Countries', c => String(c.Code || c.ShortCode || '').toUpperCase() === cc || String(c.Name || '').toUpperCase() === cc);
    const cur = await lookup('Currencies', c => String(c.Code).toUpperCase() === p.currency);
    if (!cur) throw new Error('iDoklad: currency ' + p.currency + ' not found');
    const card = await lookup('PaymentOptions', c => (p.method === 'bank' ? /bank|převod|prevod|transfer/i : /card|karta|kart/i).test(c.Name || ''));
    const isCompany = !!p.vat_id || /s\.r\.o|a\.s\.|gmbh|ltd|inc|llc|spol|hotel/i.test(p.name);
    const lic = p.license_id && db.prepare('SELECT ido_partner FROM licenses WHERE id=?').get(p.license_id);
    const contact = lic && lic.ido_partner ? { Id: lic.ido_partner } : await ido('POST', '/Contacts', { CompanyName: p.name || p.email, CountryId: country && country.Id, City: addr.city || '', Street: [addr.line1, addr.line2].filter(Boolean).join(', '), PostalCode: addr.postal_code || '', Email: p.email, VatIdentificationNumber: p.vat_id || '' });
    if (p.license_id && !(lic && lic.ido_partner)) db.prepare('UPDATE licenses SET ido_partner=? WHERE id=?').run(contact.Id, p.license_id);
    const d = await ido('GET', '/IssuedInvoices/Default');
    const rate = p.currency === 'CZK' ? 1 : await rateCzk(p.currency, p.paid_at);
    const inv = Object.assign(d || {}, {
      PartnerId: contact.Id, DateOfIssue: dt(p.paid_at), DateOfTaxing: dt(p.paid_at), DateOfMaturity: dt(p.paid_at), DateOfPayment: dt(p.paid_at),
      CurrencyId: cur.Id, ExchangeRate: p.currency === 'CZK' ? 1 : rate, ExchangeRateAmount: 1,
      PaymentOptionId: card ? card.Id : (d && d.PaymentOptionId), VariableSymbol: p.method === 'bank' ? String(p.ref || '').replace(/\D/g, '').slice(0, 10) : String(p.id).replace(/\D/g, '').slice(-10),
      Description: `${env.INVOICE_TEXT || 'Předplatné Hotel AI Visibility Platform'} ${dt(p.period_start)} – ${dt(p.period_end)}` + (p.regime === 'reverse_charge' ? '\nPřenesení daňové povinnosti (reverse charge), čl. 196 směrnice 2006/112/ES.' : p.regime === 'export' ? '\nSlužba mimo působnost DPH (místo plnění mimo ČR).' : ''),
      Items: [{ Name: env.INVOICE_ITEM || 'Předplatné Hotel AI Visibility Platform (měsíc)', Amount: 1, Unit: 'ks', UnitPrice: p.regime === 'domestic' ? p.gross : p.net, PriceType: p.regime === 'domestic' ? 1 : 0, VatRateType: p.regime === 'domestic' ? 1 : 0, IsTaxMovement: false }] });
    const created = await ido('POST', '/IssuedInvoices', inv);
    try { await ido('PUT', `/IssuedInvoices/${created.Id}/FullyPay`, { DateOfPayment: dt(p.paid_at) }); }
    catch (e) { try { await ido('POST', `/IssuedInvoices/${created.Id}/FullyPay`, { DateOfPayment: dt(p.paid_at) }); } catch (e2) { throw new Error('invoice ' + created.Id + ' created but not marked paid: ' + e2.message); } }
    db.prepare("UPDATE payments SET idoklad_id=?, doc_number=?, inv_status='done', error=NULL WHERE id=?").run(created.Id, created.DocumentNumber || '', p.id);
    if (env.IDOKLAD_EMAIL_PDF === '1') try { const pdf = await ido('GET', `/IssuedInvoices/${created.Id}/GetPdf`, null, true);
      if (mailer.on) await mailer.sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to: p.email, subject: 'Faktura za předplatné ' + (created.DocumentNumber || ''), text: 'V příloze naleznete fakturu (již uhrazeno).', attachments: [{ filename: `faktura-${created.DocumentNumber || created.Id}.pdf`, content: pdf }] });
    } catch (e) { console.error('invoice mail', e.message); }
  }
  let running = false;
  async function processQueue() {
    if (running || !env.IDOKLAD_CLIENT_ID || env.PROVIDER_INVOICING === 'none') return; running = true;
    try {
      for (let rows; (rows = db.prepare("SELECT * FROM payments WHERE inv_status IN ('pending','error') AND kind='payment' AND next_try<=? AND attempts<12 ORDER BY paid_at LIMIT 20").all(now())).length;) for (const p of rows) {
        try { await issue(p); }
        catch (e) {
          const n = p.attempts + 1; db.prepare("UPDATE payments SET inv_status='error', attempts=?, error=?, next_try=? WHERE id=?").run(n, String(e.message).slice(0, 500), now() + Math.min(6 * 3600e3, 60e3 * 2 ** n), p.id);
          if (n === 12) await notifyOwner('Fakturu se nepodařilo vystavit', `Platba ${p.id} (${p.email}): ${e.message}. Vystavte ji ručně nebo ji znovu zařaďte do fronty (POST /api/admin/payments/${p.id}/retry).`);
        }
      }
    } finally { running = false; }
  }
  setInterval(() => processQueue().catch(() => {}), 5 * 60e3).unref();

  // ---------- reports ----------
  const COLS = ['date', 'document_number', 'stripe_invoice', 'client', 'email', 'country', 'vat_id', 'regime', 'currency', 'net', 'vat_rate', 'vat', 'gross', 'invoice_status', 'type'];
  const monthRange = m => { const [y, mo] = m.split('-').map(Number); return [Date.UTC(y, mo - 1, 1), Date.UTC(y, mo, 1)]; };
  async function buildReport(month) {
    const [a, b] = monthRange(month);
    const rows = db.prepare('SELECT * FROM payments WHERE paid_at>=? AND paid_at<? ORDER BY paid_at').all(a, b).map(p => ({ date: dt(p.paid_at), document_number: p.doc_number, stripe_invoice: p.ref && p.kind === 'payment' ? p.ref : p.id.split(':')[0], client: p.name, email: p.email, country: p.country, vat_id: p.vat_id, regime: p.regime, currency: p.currency, net: p.net.toFixed(2), vat_rate: p.vat_rate, vat: p.vat.toFixed(2), gross: p.gross.toFixed(2), invoice_status: p.inv_status, type: p.kind }));
    const files = [{ filename: `platby-${month}.csv`, content: toCsv(COLS, rows) }];
    let sum = { payments: rows.filter(r => r.type === 'payment').length, gross: rows.reduce((s, r) => s + Number(r.gross), 0), fees: null };
    if (stripe.on()) try {
      const pay = await stripe.payouts.list({ arrival_date: { gte: a / 1000, lt: b / 1000 }, limit: 100 }).autoPagingToArray({ limit: 1000 });
      files.push({ filename: `vyplaty-${month}.csv`, content: toCsv(['arrival_date', 'payout_id', 'currency', 'amount', 'status'], pay.map(x => ({ arrival_date: dt(x.arrival_date * 1000), payout_id: x.id, currency: x.currency.toUpperCase(), amount: (x.amount / 100).toFixed(2), status: x.status }))) });
      const bt = await stripe.balanceTransactions.list({ created: { gte: a / 1000, lt: b / 1000 }, limit: 100 }).autoPagingToArray({ limit: 10000 });
      sum.fees = r2(bt.filter(x => x.type !== 'payout').reduce((s, x) => s + x.fee, 0) / 100);
    } catch (e) { console.error('report stripe', e.message); }
    return { files, sum, rows };
  }
  async function sendReport(month) {
    const { files, sum } = await buildReport(month);
    const text = `Měsíční přehled plateb ${month}\nPlateb: ${sum.payments}\nCelkem vybráno: ${sum.gross.toFixed(2)}\nPoplatky Stripe: ${sum.fees == null ? 'n/a' : sum.fees.toFixed(2)}\n\nPřílohy: platby (CSV, středník, UTF-8) a výplaty (pro párování s bankou).`;
    if (mailer.on && env.REPORT_EMAIL) await mailer.sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to: env.REPORT_EMAIL, subject: `Platby ${month}`, text, attachments: files });
    else console.log('[report]', text);
    db.prepare('INSERT OR REPLACE INTO reports(month,sent_at) VALUES(?,?)').run(month, now());
  }
  setInterval(() => { const d = new Date(); if (d.getUTCDate() < 1 || d.getUTCHours() < 5) return;
    const p = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)), m = p.toISOString().slice(0, 7);
    if (!db.prepare('SELECT 1 FROM reports WHERE month=?').get(m)) sendReport(m).catch(e => console.error('report', e.message)); }, 3600e3).unref();

  // ---------- routes ----------
  app.get('/api/admin/payments.csv', admin, async (req, res) => {
    const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
    const { files } = await buildReport(m); const f = files.find(x => x.filename.startsWith(req.query.file === 'payouts' ? 'vyplaty' : 'platby'));
    res.set({ 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${f.filename}"` }).send(f.content);
  });
  app.post('/api/admin/reports/:month/send', admin, async (req, res) => { if (!/^\d{4}-\d{2}$/.test(req.params.month)) return res.status(400).json({ error: 'month' }); await sendReport(req.params.month); res.json({ ok: true }); });
  app.get('/api/admin/payments', admin, (req, res) => res.json(db.prepare('SELECT * FROM payments ORDER BY paid_at DESC LIMIT 500').all()));
  app.post('/api/admin/payments/:id/retry', admin, (req, res) => { db.prepare("UPDATE payments SET inv_status='pending', attempts=0, next_try=0 WHERE id=? AND inv_status IN ('error','pending')").run(req.params.id); processQueue(); res.json({ ok: true }); });
  app.post('/api/admin/payments/:id/manual', admin, (req, res) => { db.prepare("UPDATE payments SET inv_status='done', doc_number=? WHERE id=?").run(String((req.body && req.body.number) || ''), req.params.id); res.json({ ok: true }); });
  app.post('/api/billing/portal', csrf, limit('portal', 20, 3600e3), async (req, res) => {
    const l = auth(req); if (!l) return res.status(401).json({ error: 'Nepřihlášen.' });
    if (!stripe.on() || !l.stripe_customer) return res.status(400).json({ error: 'K tomuto účtu není vedeno předplatné.' });
    try { const s = await stripe.billingPortal.sessions.create({ customer: l.stripe_customer, return_url: BASE + '/account' }); res.json({ url: s.url }); }
    catch (e) { console.error('portal', e.message); res.status(502).json({ error: 'Portál se nepodařilo otevřít.' }); }
  });
  // ---------- editable prices and price increases for existing subscribers ----------
  db.exec(`CREATE TABLE IF NOT EXISTS price_changes(id INTEGER PRIMARY KEY AUTOINCREMENT, license_id INTEGER, currency TEXT, old_amount INTEGER, new_amount INTEGER, notice_at INTEGER, effective_at INTEGER, status TEXT DEFAULT 'pending')`);
  app.get('/api/admin/prices', admin, (req, res) => res.json({ prices: Object.fromEntries(CURRENCIES.map(c => [c, priceOf(c) / 100])), note: getNote(), history: db.prepare('SELECT currency, amount/100.0 AS amount, at FROM price_history ORDER BY at DESC LIMIT 100').all(), pending_changes: db.prepare("SELECT currency, new_amount/100.0 AS amount, effective_at, COUNT(*) AS licences FROM price_changes WHERE status='pending' GROUP BY currency, new_amount, effective_at").all() }));
  // New orders use the new price at once. Existing subscribers keep their agreed price until raise-existing is used.
  app.put('/api/admin/prices', admin, json, (req, res) => {
    const b = req.body || {}, out = {};
    for (const c of CURRENCIES) if (b[c] != null) {
      const v = Math.round(Number(b[c]) * 100); if (!(v >= 100 && v <= 10000000)) return res.status(400).json({ error: 'bad amount for ' + c });
      if (v !== priceOf(c)) { db.prepare('UPDATE prices SET amount=?, updated=? WHERE currency=?').run(v, now(), c); db.prepare('INSERT INTO price_history(currency,amount,at) VALUES(?,?,?)').run(c, v, now()); }
      out[c] = v / 100;
    }
    if (typeof b.note === 'string') db.prepare("INSERT INTO settings(k,v) VALUES('price_note',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(b.note.slice(0, 400));
    res.json({ ok: true, prices: out });
  });
  // Raises the price of existing subscribers of one currency to the current list price after a notice period (default 30 days).
  app.post('/api/admin/prices/raise-existing', admin, json, async (req, res) => {
    const c = String((req.body || {}).currency || '').toLowerCase(), days = Math.max(14, Number((req.body || {}).days) || 30);
    if (!CURRENCIES.includes(c)) return res.status(400).json({ error: 'currency' });
    const target = priceOf(c), eff = now() + days * 864e5; let n = 0;
    for (const l of db.prepare("SELECT * FROM licenses WHERE status IN ('active','suspended') AND price_currency=? AND price_amount<?").all(c, target)) {
      if (db.prepare("SELECT 1 FROM price_changes WHERE license_id=? AND status='pending'").get(l.id)) continue;
      db.prepare('INSERT INTO price_changes(license_id,currency,old_amount,new_amount,notice_at,effective_at) VALUES(?,?,?,?,?,?)').run(l.id, c, l.price_amount, target, now(), eff); n++;
      await sendMail(l.email, 'Změna ceny předplatného', `Od ${new Date(eff).toISOString().slice(0, 10)} se cena měsíčního předplatného mění z ${fmt(l.price_amount, c)} na ${fmt(target, c)} (včetně DPH). Pokud s novou cenou nesouhlasíte, můžete předplatné do tohoto data zrušit v sekci Účet (Spravovat předplatné a platby) nebo napsat na ${env.SUPPORT_EMAIL || 'support@hotelai.cz'}. Bez zrušení se nová cena použije od první platby po tomto datu.`);
    }
    res.json({ ok: true, notified: n, effective: new Date(eff).toISOString().slice(0, 10) });
  });
  async function applyPriceChanges() {
    for (const ch of db.prepare("SELECT * FROM price_changes WHERE status='pending' AND effective_at<=?").all(now())) {
      const l = db.prepare('SELECT * FROM licenses WHERE id=?').get(ch.license_id);
      if (!l || ['revoked'].includes(l.status) || l.sub_status === 'canceled') { db.prepare("UPDATE price_changes SET status='skipped' WHERE id=?").run(ch.id); continue; }
      try {
        if (l.stripe_sub && stripe.on()) {
          const sub = await stripe.subscriptions.retrieve(l.stripe_sub), item = sub.items.data[0];
          await stripe.subscriptions.update(sub.id, { items: [{ id: item.id, price_data: { currency: ch.currency, product: item.price.product, unit_amount: ch.new_amount, recurring: { interval: 'month' } } }], proration_behavior: 'none' });
        }
        db.prepare('UPDATE licenses SET price_amount=? WHERE id=?').run(ch.new_amount, l.id);
        db.prepare("UPDATE price_changes SET status='done' WHERE id=?").run(ch.id);
      } catch (e) { console.error('price change', ch.id, e.message); await notifyOwner('Změna ceny se nezdařila', `Licence ${ch.license_id}: ${e.message}`); db.prepare("UPDATE price_changes SET effective_at=? WHERE id=?").run(now() + 6 * 3600e3, ch.id); }
    }
  }
  setInterval(() => applyPriceChanges().catch(() => {}), 3600e3).unref();
  setTimeout(() => processQueue().catch(() => {}), 5000).unref();
  return { handle, regime, processQueue, buildReport, sendReport, notifyOwner, r2, applyPriceChanges };
};
