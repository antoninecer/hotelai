async function api(path, body, method) {
  const r = await fetch(path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) throw Object.assign(new Error(j.error || 'Chyba ' + r.status), { status: r.status, data: j });
  return j;
}
function say(id, text, cls) { const e = document.getElementById(id); e.textContent = text; e.className = 'msg ' + (cls || ''); }
