'use strict';
// Fetching admin-supplied URLs (pricing pages, trend articles) must never reach internal services (SSRF):
// https only, every hop's host is resolved and refused when it points to a private, loopback or link-local address, redirects are followed manually (max 4).
const dns = require('node:dns').promises, net = require('node:net');
const isPrivate = ip => {
  if (net.isIPv6(ip)) { const l = ip.toLowerCase(); if (l.startsWith('::ffff:')) return isPrivate(l.slice(7)); return l === '::1' || l === '::' || /^f[cd]/.test(l) || /^fe[89ab]/.test(l); }
  const p = ip.split('.').map(Number); if (p.length !== 4 || p.some(x => !(x >= 0 && x <= 255))) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
};
const allowLocal = () => process.env.WATCH_ALLOW_LOCAL === '1' || process.env.DESIGN_ALLOW_LOCAL === '1';   // tests only
async function check(url) {
  const x = new URL(url), local = allowLocal() && /^(localhost|127\.0\.0\.1)$/.test(x.hostname);
  if (local) return x;
  if (x.protocol !== 'https:') throw new Error('povolen je jen https');
  if (x.username || x.password) throw new Error('adresa nesmí obsahovat přihlašovací údaje');
  const h = x.hostname.replace(/^\[|\]$/g, ''), addrs = net.isIP(h) ? [{ address: h }] : await dns.lookup(h, { all: true });
  if (!addrs.length || addrs.some(a => isPrivate(a.address))) throw new Error('adresa míří do vnitřní sítě');
  return x;
}
async function fetchText(url, { timeoutMs = 20000, maxBytes = 2e6, headers = {} } = {}) {
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    const x = await check(cur), c = new AbortController(), tm = setTimeout(() => c.abort(), timeoutMs);
    try {
      const r = await fetch(x, { signal: c.signal, redirect: 'manual', headers });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location'), x).toString(); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const reader = r.body.getReader(), chunks = []; let n = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; chunks.push(value); if (n > maxBytes) { c.abort(); break; } }
      return Buffer.concat(chunks).toString('utf8');
    } finally { clearTimeout(tm); }
  }
  throw new Error('příliš mnoho přesměrování');
}
module.exports = { fetchText, isPrivate, check };
