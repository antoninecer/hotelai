'use strict';
// Reads the schema.org JSON-LD blocks that a hotel publishes on its own website (home page + up to 5 room/offer/service pages).
// SSRF-safe (safefetch). Returns only the raw JSON-LD strings; the browser extracts the facts.
const { fetchText } = require('./safefetch');
const LD = /<script\b[^>]*type\s*=\s*["']?\s*application\/ld\+json\s*["']?[^>]*>([\s\S]*?)<\/script>/gi;
const ROOMS = /(room|suite|pokoj|ubytov|zimmer|chambre|camera|habitaci|apartm|accommodation|rooms|kamer|pokoje|szoba|izba|soba|sobe|faq|restaurant|wellness|spa|parking|facilit|service|sluzb|služb|nabid|nabíd|offer|package)/i;
// broken JSON-LD blocks are kept: the browser repairs common quirks
const blocksOf = html => { const out = []; let m; LD.lastIndex = 0; while ((m = LD.exec(html)) && out.length < 12) { const s = m[1].trim(); if (s.length > 1 && s.length <= 300000 && /[{[]/.test(s)) out.push(s); } return out; };
const cleanDomain = d => { d = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, ''); return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?\.[a-z]{2,}$/.test(d) ? d : ''; };
// ---- fallback when a site has no usable JSON-LD: microdata (itemprop) and the visible text (title, description, headings, lists)
const strip = h => String(h).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|nav|footer|svg|form|select|button)\b[\s\S]*?<\/\1>/gi, ' ');
const dec = s => String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&rsquo;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
const BAD = /(cookie|privacy|gdpr|log ?in|sign in|newsletter|copyright|©|all rights|terms|skip to|book now|rezervovat|přihlás|souhlas|ochrana osob|obchodní podm|javascript|\bmenu\b)/i;
function pageFacts(html, acc) {
  const h = strip(html); let m;
  const mt = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html); if (mt && !acc.title) acc.title = dec(mt[1]).slice(0, 160);
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tg of metas) { const n = /(?:name|property)\s*=\s*["'](description|og:description)["']/i.exec(tg), c = /content\s*=\s*["']([^"']+)["']/i.exec(tg); if (n && c && !acc.description) acc.description = dec(c[1]).slice(0, 400); }
  const add = (set, v, lo, hi, cap) => { v = dec(v); if (v.length >= lo && v.length <= hi && !BAD.test(v) && set.length < cap && !set.includes(v)) set.push(v); };
  const re1 = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi; while ((m = re1.exec(h))) add(acc.headings, m[2], 3, 90, 40);
  const re2 = /<li\b[^>]*>([\s\S]*?)<\/li>/gi; while ((m = re2.exec(h))) add(acc.items, m[1], 3, 80, 80);
  const re3 = /<p\b[^>]*>([\s\S]*?)<\/p>/gi; while ((m = re3.exec(h))) add(acc.text, m[1], 40, 260, 12);
}
function microdata(html) {
  const props = {}; let ty = '', n = 0, m;
  const mt = /itemtype\s*=\s*["'][^"']*schema\.org\/(\w+)["']/i.exec(html); if (mt) ty = mt[1];
  const re = /<([a-z0-9]+)\b[^>]*\bitemprop\s*=\s*["'](\w+)["'][^>]*>/gi;
  while ((m = re.exec(html)) && n < 80) {
    const tag = m[0], key = m[2], c = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag);
    let v = c ? c[1] : dec(html.slice(m.index + tag.length, m.index + tag.length + 400).split(/<\/?(?:div|li|p|span|a|h\d|ul|section)\b/i)[0]);
    v = dec(v); if (v.length < 1 || v.length > 300) continue; (props[key] = props[key] || []).push(v); n++;
  }
  return n >= 2 ? JSON.stringify(Object.assign({ '@type': ty || 'Thing' }, props)) : null;
}
async function getBlocks(domainIn, opts = {}) {
  const d = cleanDomain(domainIn); if (!d) throw new Error('neplatná doména');
  const base = opts.base || 'https://' + d, hdr = { 'user-agent': 'HotelAI-SchemaReader/1.0 (reads public schema.org data of your own website)', accept: 'text/html,*/*' };
  let html = ''; const tried = [base + '/'];
  if (!opts.base) tried.push('https://www.' + d + '/');
  let lastErr;
  for (const u of tried) { try { html = await fetchText(u, { headers: hdr, maxBytes: 2.5e6, timeoutMs: 15000 }); break; } catch (e) { lastErr = e; } }
  if (!html) throw new Error('web nelze načíst: ' + (lastErr && lastErr.message));
  const blocks = blocksOf(html), seen = new Set([base + '/']), page = { title: '', description: '', headings: [], items: [], text: [] };
  pageFacts(html, page); { const md = microdata(html); if (md) blocks.push(md); }
  const links = []; let m; const re = /<a\s[^>]*href\s*=\s*["']([^"'#]+)["']/gi;
  while ((m = re.exec(html)) && links.length < 40) { try { const u = new URL(m[1], base + '/'); if (u.origin === new URL(base).origin && ROOMS.test(u.pathname) && !seen.has(u.href)) { seen.add(u.href); links.push(u.href); } } catch (e) { /* ignore */ } }
  let pages = 1;
  for (const u of links.slice(0, 5)) { try { const h = await fetchText(u, { headers: hdr, maxBytes: 2e6, timeoutMs: 12000 }); pages++; for (const b of blocksOf(h)) if (blocks.length < 24 && !blocks.includes(b)) blocks.push(b); pageFacts(h, page); const md2 = microdata(h); if (md2 && blocks.length < 24 && !blocks.includes(md2)) blocks.push(md2); } catch (e) { /* skip page */ } }
  return { domain: d, pages, blocks, page };
}
module.exports = { getBlocks, cleanDomain, blocksOf };
