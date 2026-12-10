'use strict';
// Monthly subscription paid by bank transfer: order -> QR code (Czech QR Platba + SEPA/EPC) -> payment matched by variable symbol
// (optional Fio API polling or manual confirmation) -> licence extended by one month -> invoice in iDoklad via billing.js.
const crypto = require('node:crypto');
const QRCode = require('qrcode');

module.exports = function init({ auth, app, db, env, mailer, sendMail, admin, json, csrf, limit, BASE, now, deliver, billing, priceOf, fmt, CURRENCIES, pickCur, CUR, validEmail }) {
  const addCol = (t, c, d) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
  addCol('orders', 'name', 'TEXT'); addCol('orders', 'address', 'TEXT'); addCol('orders', 'vat_id', 'TEXT'); addCol('orders', 'country', 'TEXT'); addCol('orders', 'license_id', 'INTEGER');
  addCol('licenses', 'bank', 'INTEGER DEFAULT 0'); addCol('licenses', 'bank_until', 'INTEGER'); addCol('licenses', 'bank_remind', 'INTEGER DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS bank_tx(id TEXT PRIMARY KEY, at INTEGER, vs TEXT, amount REAL, currency TEXT, sender TEXT, message TEXT, order_id TEXT)`);
  db.exec(`CREATE INDEX IF NOT EXISTS ord_vs ON orders(vs)`);
  const D = 864e5, pnum = (k, d) => { const n = Number(env[k]); return Number.isFinite(n) && env[k] !== undefined && env[k] !== '' ? n : d; };
  const MONTH = () => pnum('BANK_PERIOD_DAYS', 30) * D, GRACE = () => pnum('BANK_GRACE_DAYS', 5) * D, REMIND = () => pnum('BANK_REMIND_DAYS', 7) * D;
  const acct = () => ({ iban: String(env.BANK_IBAN || '').replace(/\s/g, ''), bic: env.BANK_BIC || '', holder: env.BANK_HOLDER || 'REVPAR s.r.o.' });
  const amt = o => (o.amount / 100).toFixed(2), cc = o => String(o.currency).toUpperCase();

  // ---------- QR codes ----------
  const noDia = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .,\-]/g, '').trim();
  function spayd(o) { const a = acct(); return `SPD*1.0*ACC:${a.iban}*AM:${amt(o)}*CC:${cc(o)}*X-VS:${o.vs}*MSG:${noDia('REVPAR licence ' + o.email).slice(0, 60)}*RN:${noDia(a.holder).slice(0, 35)}`; }
  function epc(o) { if (cc(o) !== 'EUR') return null; const a = acct(); return ['BCD', '002', '1', 'SCT', a.bic, a.holder.slice(0, 70), a.iban, 'EUR' + amt(o), '', '', `VS${o.vs} ${o.email}`.slice(0, 140), ''].join('\n'); }
  const png = t => QRCode.toBuffer(t, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
  const url = async t => 'data:image/png;base64,' + (await png(t)).toString('base64');

  async function instructions(o, renewal) {
    const a = acct(), qs = await url(spayd(o)), e = epc(o), qe = e ? await url(e) : null;
    const text = `${renewal ? 'Obnovení měsíčního předplatného' : 'Děkujeme za objednávku předplatného'}.

Částka: ${amt(o)} ${cc(o)}
IBAN: ${a.iban}${a.bic ? '\nBIC/SWIFT: ' + a.bic : ''}
Příjemce: ${a.holder}
Variabilní symbol / reference: ${o.vs}
Zpráva pro příjemce: REVPAR licence ${o.email}

Platbu můžete provést naskenováním QR kódu v příloze (česká QR platba nebo SEPA QR) nebo ručně dle údajů výše. Variabilní symbol je důležitý, podle něj platbu spárujeme.
${renewal ? `Platbu uhraďte do konce aktuálního období, jinak se přístup pozastaví.` : `Po připsání platby vám e-mailem pošleme přístupový kód. Obvykle do 1 pracovního dne.`}

Licence je určena pro jedno zařízení a není přenosná. Pro další počítač je potřeba další licence.`;
    return { text, qr: { spayd: qs, epc: qe }, info: { amount: amt(o) + ' ' + cc(o), iban: a.iban, bic: a.bic, holder: a.holder, vs: o.vs } };
  }
  async function mailInstructions(o, renewal) {
    const r = await instructions(o, renewal), subj = renewal ? 'Obnovení předplatného – platební údaje a QR kód' : 'Objednávka přijata – platební údaje a QR kód';
    if (mailer.on) { try { await mailer.sendMail({ from: env.MAIL_FROM || env.SMTP_USER, to: o.email, subject: subj, text: r.text, attachments: [{ filename: 'qr-platba-cz.png', content: await png(spayd(o)) }, ...(epc(o) ? [{ filename: 'qr-platba-sepa.png', content: await png(epc(o)) }] : [])] }); } catch (e) { console.error('bank mail', e.message); } }
    else console.log(`\n[MAIL – SMTP not configured]\nTo: ${o.email}\nSubject: ${subj}\n${r.text}\n`);
    return r;
  }
  const newVs = () => { for (;;) { const v = String(crypto.randomInt(1e9, 1e10)); if (!db.prepare('SELECT 1 FROM orders WHERE vs=?').get(v)) return v; } };

  // ---------- order ----------
  app.post('/api/bank-order', json, csrf, limit('buy', 15, 3600e3), async (req, res) => {
    const tl = auth(req), trialLic = tl && tl.kind === 'trial' ? tl : null, b = req.body || {};
    const email = trialLic ? validEmail(trialLic.invoice_email || trialLic.email) : validEmail(req.body.email);
    if (!email) return res.status(400).json({ error: 'Zadejte platný e-mail.' });
    if (b.consent !== true) return res.status(400).json({ error: 'Potvrďte souhlas s obchodními podmínkami.' });
    if (!acct().iban) return res.status(503).json({ error: 'Bankovní převod zatím není nastaven.' });
    const name = String(b.name || '').trim().slice(0, 120), country = String(b.country || '').trim().toUpperCase();
    const ad = b.address || {}, address = { line1: String(ad.line1 || '').slice(0, 120), city: String(ad.city || '').slice(0, 80), postal_code: String(ad.postal_code || '').slice(0, 20), country };
    if (!name || !/^[A-Z]{2}$/.test(country) || !address.line1 || !address.city) return res.status(400).json({ error: 'Vyplňte název/jméno, adresu (ulice, město) a zemi, jsou potřeba pro fakturu.' });
    const cur = pickCur(b.currency), amount = priceOf(cur);
    const vat = String(b.vat_id || '').replace(/\s/g, '').toUpperCase().slice(0, 20), id = crypto.randomUUID(), vs = newVs();
    db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,vs,consent_at,created_at,name,address,vat_id,country) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, email, 'bank', 'pending', amount, cur, vs, now(), now(), name, JSON.stringify(address), vat, country);
    if (trialLic) db.prepare('UPDATE orders SET license_id=? WHERE id=?').run(trialLic.id, id);
    const r = await mailInstructions({ vs, email, amount, currency: cur }, false);
    res.json({ ...r.info, qr: r.qr });
  });
  app.get('/api/config-bank', (req, res) => res.json({ bank: !!acct().iban }));

  // ---------- payment confirmation (Fio poller, admin) ----------
  async function markPaid(orderId, amountPaid) {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
    if (!o || o.method !== 'bank') return { error: 'not_found' };
    if (o.status === 'paid') return { already: true };
    if (o.status !== 'pending') return { error: 'bad_status' };
    if (amountPaid != null && amountPaid + 0.004 < o.amount / 100) { await billing.notifyOwner('Nedoplatek', `Objednávka VS ${o.vs} (${o.email}): přijato ${amountPaid}, požadováno ${(o.amount / 100).toFixed(2)}.`); return { error: 'underpaid' }; }
    let lic;
    if (o.license_id) {
      db.prepare("UPDATE orders SET status='paid', paid_at=? WHERE id=?").run(now(), o.id);
      lic = db.prepare('SELECT * FROM licenses WHERE id=?').get(o.license_id);
    } else { await deliver(o.id); lic = db.prepare('SELECT * FROM licenses WHERE order_id=?').get(o.id); }
    if (!lic) return { error: 'no_license' };
    db.prepare('UPDATE licenses SET price_amount=COALESCE(price_amount,?), price_currency=COALESCE(price_currency,?) WHERE id=?').run(o.amount, o.currency, lic.id);
    const from = Math.max(lic.bank_until || 0, now()), until = from + MONTH();
    db.prepare("UPDATE licenses SET kind='paid', trial_left=NULL, bank=1, bank_until=?, bank_remind=0, status=CASE WHEN status='suspended' THEN 'active' ELSE status END WHERE id=?").run(until, lic.id);
    const addr = JSON.parse(o.address || '{}'), reg = billing.regime(o.country, o.vat_id), gross = o.amount / 100, net = billing.r2(gross / (1 + reg.rate / 100));
    db.prepare(`INSERT OR IGNORE INTO payments(id,license_id,email,name,paid_at,period_start,period_end,currency,gross,net,vat,vat_rate,regime,country,vat_id,address,ref,method,inv_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'bank',?)`).run('bank:' + o.id, lic.id, o.email, o.name, now(), from, until, o.currency.toUpperCase(), gross, net, billing.r2(gross - net), reg.rate, reg.regime, o.country, o.vat_id || '', JSON.stringify(addr), o.vs, reg.regime === 'oss' ? 'manual' : 'pending');
    if (reg.regime === 'oss') await billing.notifyOwner('Platba vyžaduje ruční fakturu (OSS)', `Bankovní platba VS ${o.vs} (${o.email}, ${o.country}): spotřebitel z jiného státu EU, vystavte fakturu ručně.`);
    setImmediate(() => billing.processQueue().catch(() => {}));
    if (o.license_id) await sendMail(o.email, 'Platba přijata – předplatné prodlouženo', `Děkujeme, platba byla přijata. Předplatné je prodlouženo do ${new Date(until).toISOString().slice(0, 10)}. Fakturu pošleme e-mailem.`);
    return { ok: true, until };
  }
  async function fioPoll() {
    if (!env.FIO_TOKEN || env.PROVIDER_BANK === 'manual') return;
    const r = await fetch(`${env.FIO_API || 'https://fioapi.fio.cz/v1/rest'}/last/${env.FIO_TOKEN}/transactions.json`);
    if (!r.ok) throw new Error('Fio ' + r.status);
    const list = ((await r.json()).accountStatement || {}).transactionList; const tx = (list && list.transaction) || [];
    for (const t of tx) {
      const g = k => t[k] && t[k].value, id = String(g('column22') || ''), value = Number(g('column1')), cur = String(g('column14') || '').toUpperCase(), vs = String(g('column5') || '').replace(/^0+/, '');
      if (!id || !(value > 0) || db.prepare('SELECT 1 FROM bank_tx WHERE id=?').get(id)) continue;
      const o = vs && db.prepare("SELECT * FROM orders WHERE method='bank' AND vs=? AND status='pending'").get(vs);
      db.prepare('INSERT INTO bank_tx(id,at,vs,amount,currency,sender,message,order_id) VALUES(?,?,?,?,?,?,?,?)').run(id, now(), vs, value, cur, String(g('column10') || g('column7') || ''), String(g('column16') || g('column7') || ''), o ? o.id : null);
      if (o && cur === o.currency.toUpperCase()) await markPaid(o.id, value);
    }
  }
  setInterval(() => fioPoll().catch(e => console.error('fio', e.message)), 10 * 60e3).unref();

  // ---------- renewals and suspension ----------
  async function lifecycle() {
    for (const l of db.prepare("SELECT * FROM licenses WHERE bank=1 AND status='active' AND bank_until IS NOT NULL").all()) {
      if (now() > l.bank_until + GRACE()) {
        db.prepare("UPDATE licenses SET status='suspended' WHERE id=?").run(l.id); db.prepare('DELETE FROM sessions WHERE license_id=?').run(l.id);
        await sendMail(l.email, 'Předplatné bylo pozastaveno', `Platba za další období nebyla připsána, proto jsme přístup pozastavili. Data zůstala zachována a po úhradě se přístup obnoví. Platební údaje najdete v posledním e-mailu s QR kódem, nebo napište na ${env.SUPPORT_EMAIL || 'support@hotelai.cz'}.`);
      } else if (now() > l.bank_until - REMIND() && !l.bank_remind) {
        const prev = db.prepare("SELECT * FROM orders WHERE method='bank' AND (license_id=? OR id=?) AND name IS NOT NULL ORDER BY created_at DESC LIMIT 1").get(l.id, l.order_id); if (!prev) continue;
        const id = crypto.randomUUID(), vs = newVs(), cur = l.price_currency || prev.currency, amount = l.price_amount || prev.amount;
        db.prepare("INSERT INTO orders(id,email,method,status,amount,currency,vs,consent_at,created_at,name,address,vat_id,country,license_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, l.email, 'bank', 'pending', amount, cur, vs, now(), now(), prev.name, prev.address, prev.vat_id, prev.country, l.id);
        db.prepare('UPDATE licenses SET bank_remind=1 WHERE id=?').run(l.id);
        await mailInstructions({ vs, email: l.email, amount, currency: cur }, true);
      }
    }
  }
  setInterval(() => lifecycle().catch(e => console.error('lifecycle', e.message)), 3600e3).unref();
  setTimeout(() => lifecycle().catch(() => {}), 8000).unref();

  app.post('/api/admin/orders/:id/paid', admin, async (req, res) => {   // overrides the legacy route: bank order by id
    const o = db.prepare('SELECT method FROM orders WHERE id=?').get(req.params.id); if (!o) return res.status(404).json({ error: 'not_found' });
    const r = o.method === 'bank' ? await markPaid(req.params.id, null) : await deliver(req.params.id);
    if (r.error) return res.status(400).json(r); res.json({ ok: true, ...r });
  });
  app.post('/api/admin/bank/:vs/paid', admin, async (req, res) => {
    const o = db.prepare("SELECT id FROM orders WHERE vs=? AND status='pending'").get(String(req.params.vs)); if (!o) return res.status(404).json({ error: 'not_found' });
    res.json(await markPaid(o.id, null));
  });
  app.post('/api/admin/bank/poll', admin, async (req, res) => { try { await fioPoll(); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: e.message }); } });
  // Statement import (any bank): CSV export of account movements -> payments matched by variable symbol.
  const parseCsv = (txt) => {
    txt = String(txt).replace(/^﻿/, ''); const first = txt.split(/\r?\n/)[0] || '', d = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < txt.length; i++) { const c = txt[i];
      if (q) { if (c === '"' && txt[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"') q = true; else if (c === d) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += c; }
    if (cell || row.length) { row.push(cell); rows.push(row); } return rows;
  };
  const norm = h => String(h).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const num = v => Number(String(v).replace(/\s/g, '').replace(/ /g, '').replace(',', '.'));
  app.post('/api/admin/bank/import', admin, require('express').text({ type: '*/*', limit: '2mb' }), async (req, res) => {
    const rows = parseCsv(req.body || ''); if (rows.length < 2) return res.status(400).json({ error: 'Prázdný nebo neplatný CSV soubor.' });
    const H = rows[0].map(norm), col = f => H.findIndex(f);
    const iVs = col(h => h === 'vs' || h.includes('variabil')), iAmt = col(h => /^(zauctovana )?castka|amount|objem/.test(h)), iCur = col(h => h === 'mena' || h.includes('mena uctu') || h === 'currency');
    if (iVs < 0 || iAmt < 0) return res.status(400).json({ error: 'V CSV chybí sloupec s variabilním symbolem nebo částkou.', header: rows[0] });
    const out = { matched: 0, unmatched: 0, skipped: 0, underpaid: 0 };
    for (const r of rows.slice(1)) {
      const vs = String(r[iVs] || '').replace(/\D/g, '').replace(/^0+/, ''), value = num(r[iAmt]), cur = (iCur >= 0 ? String(r[iCur] || '') : CUR).trim().toUpperCase() || CUR.toUpperCase();
      if (!vs || !(value > 0)) { out.skipped++; continue; }
      const id = 'csv:' + crypto.createHash('sha1').update(r.join('|')).digest('hex');
      if (db.prepare('SELECT 1 FROM bank_tx WHERE id=?').get(id)) { out.skipped++; continue; }
      const o = db.prepare("SELECT * FROM orders WHERE method='bank' AND vs=? AND status='pending'").get(vs);
      db.prepare('INSERT INTO bank_tx(id,at,vs,amount,currency,sender,message,order_id) VALUES(?,?,?,?,?,?,?,?)').run(id, now(), vs, value, cur, '', '', o ? o.id : null);
      if (!o) { out.unmatched++; continue; }
      if (cur !== o.currency.toUpperCase()) { out.unmatched++; continue; }
      const m = await markPaid(o.id, value); if (m.ok) out.matched++; else if (m.error === 'underpaid') out.underpaid++; else out.unmatched++;
    }
    res.json(out);
  });
  app.get('/api/admin/bank-tx', admin, (req, res) => res.json(db.prepare('SELECT * FROM bank_tx ORDER BY at DESC LIMIT 300').all()));
  return { markPaid, fioPoll, lifecycle };
};
