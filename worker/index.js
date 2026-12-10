// Monk Mode – sync server (Cloudflare Worker, free plan).
// Serves the app files and syncs with Notion in ONE request: POST /api/sync.
// Secrets (set with `npx wrangler secret put`): NOTION_TOKEN, APP_PASSCODE.

const NOTION = 'https://api.notion.com/v1';
const VERSION = '2022-06-28';
// Free plan allows 50 outgoing requests per call. Fixed cost is at most 9,
// plus about one write per item: 8 days + 12 tasks keeps us well under.
const MAX_DAYS = 8, MAX_TASKS = 12;

const LOG_FIXED = {
  'Date': { date: {} },
  'Off day': { checkbox: {} },
  'Deep work (min)': { number: {} },
  'Deep blocks': { number: {} },
  'Notes': { rich_text: {} },
};
const TASK_FIXED = {
  'Date': { date: {} },
  'Done': { checkbox: {} },
  'Deep work': { checkbox: {} },
  'Minutes': { number: {} },
  'App ID': { rich_text: {} },
  'Time': { rich_text: {} },
  'Top 3': { checkbox: {} },
  'Done at': { date: {} },
  'First planned': { date: {} },
  'Moved': { number: {} },
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!['/api/sync', '/api/push', '/api/extras'].includes(url.pathname)) return env.ASSETS.fetch(req);
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
    if (!env.APP_PASSCODE || req.headers.get('x-passcode') !== env.APP_PASSCODE) return json({ error: 'Wrong passcode' }, 401);
    try {
      const body = await req.json();
      if (url.pathname === '/api/push') return json(await pushSettings(env, body));
      if (url.pathname === '/api/extras') return json(await extras(client(env.NOTION_TOKEN), env));
      if (body.reminders) await saveReminders(env, body.reminders);
      return json(await sync(client(env.NOTION_TOKEN), env, body));
    } catch (e) {
      schemas = null; // re-read the Notion columns next time
      return json({ error: e.message || String(e) }, 502);
    }
  },
  // every 5 minutes (see wrangler.toml): send reminders that are due
  async scheduled(event, env, ctx) { ctx.waitUntil(sendDue(env)); },
};

// ---------- reminders ----------
// One KV entry: { sub, reminders: [{id, at, title, body}], lastSent }
const loadRem = async (env) => (await env.REM.get('state', 'json')) || { sub: null, reminders: [], lastSent: 0 };

async function saveReminders(env, reminders) {
  const s = await loadRem(env);
  s.reminders = reminders.filter((r) => r.at > (s.lastSent || 0)).slice(0, 100);
  await env.REM.put('state', JSON.stringify(s));
}

async function pushSettings(env, b) {
  const s = await loadRem(env);
  if (b.sub) { s.sub = b.sub; await env.REM.put('state', JSON.stringify(s)); }
  if (b.off) { s.sub = null; s.reminders = []; await env.REM.put('state', JSON.stringify(s)); }
  if (b.test) {
    if (!s.sub) return { ok: false, error: 'not subscribed' };
    const status = await webPush(env, s.sub, { title: 'Monk', body: 'Reminders are working.', tag: 'test' });
    return status < 300 ? { ok: true } : { ok: false, error: 'push service said ' + status };
  }
  return { ok: true };
}

async function sendDue(env) {
  const s = await loadRem(env);
  if (!s.sub || !s.reminders.length) return;
  const now = Date.now();
  const due = s.reminders.filter((r) => r.at <= now && r.at > (s.lastSent || 0) && now - r.at < 15 * 60000);
  const left = s.reminders.filter((r) => r.at > now);
  if (!due.length && left.length === s.reminders.length) return; // nothing to do: no KV write
  for (const r of due) {
    const status = await webPush(env, s.sub, { title: r.title, body: r.body, tag: r.id });
    if (status === 404 || status === 410) { s.sub = null; break; } // subscription gone; the app re-subscribes on next open
  }
  s.lastSent = now;
  s.reminders = left;
  await env.REM.put('state', JSON.stringify(s));
}

// Web Push (RFC 8291 payload encryption + RFC 8292 VAPID), WebCrypto only.
const te = new TextEncoder();
const cat = (...a) => { const n = new Uint8Array(a.reduce((x, y) => x + y.length, 0)); let o = 0; for (const x of a) { n.set(x, o); o += x.length; } return n; };
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
async function vapidJWT(env, aud) {
  const head = b64u(te.encode('{"typ":"JWT","alg":"ES256"}'));
  const claims = b64u(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://monk-tracker.workers.dev' })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head + '.' + claims));
  return head + '.' + claims + '.' + b64u(sig);
}
async function encrypt(sub, text) {
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(te.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct); // salt | record size 4096 | key id length | key id | data
}
async function webPush(env, sub, payload) {
  const jwt = await vapidJWT(env, new URL(sub.endpoint).origin);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC}`, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high' },
    body: await encrypt(sub, JSON.stringify(payload)),
  });
  return res.status;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

function client(token) {
  return async function call(method, path, body, retried) {
    const res = await fetch(NOTION + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Notion-Version': VERSION, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && !retried) {
      await new Promise((r) => setTimeout(r, 1000 * Number(res.headers.get('retry-after') || 1)));
      return call(method, path, body, true);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error('Notion: ' + (data.message || res.status));
      err.gone = res.status === 404 || /archived|trash/i.test(data.message || '');
      throw err;
    }
    return data;
  };
}

// ---------- columns ----------
function config(t) {
  if (t.type === 'time') return { rich_text: {} };
  if (t.type === 'yesno') return { select: { options: [{ name: 'Yes' }, { name: 'No' }] } };
  if (t.type === 'choice') return { select: { options: (t.options || []).map((name) => ({ name })) } };
  return { number: {} }; // number, scale, duration (minutes)
}
const titleOf = (props) => Object.values(props).find((p) => p.type === 'title').name;

async function logSchema(n, env, trackers) {
  let db = await n('GET', `/databases/${env.LOG_DB_ID}`);
  const props = db.properties, byId = {}, patch = {};
  for (const p of Object.values(props)) byId[p.id] = p;
  for (const [name, cfg] of Object.entries(LOG_FIXED)) if (!props[name]) patch[name] = cfg;
  for (const t of trackers) {
    const want = config(t);
    const ex = (t.pid && byId[t.pid]) || props[t.name];
    if (!ex) { patch[t.name] = want; continue; }
    const change = {};
    if (ex.name !== t.name) change.name = t.name;
    if (ex.type !== Object.keys(want)[0]) Object.assign(change, want); // type changed in the app
    if (Object.keys(change).length) patch[ex.id] = change;
  }
  if (Object.keys(patch).length) db = await n('PATCH', `/databases/${env.LOG_DB_ID}`, { properties: patch });
  const pids = {};
  for (const t of trackers) if (db.properties[t.name]) pids[t.id] = db.properties[t.name].id;
  return { title: titleOf(db.properties), pids };
}

async function taskSchema(n, env) {
  let db = await n('GET', `/databases/${env.TASKS_DB_ID}`);
  const patch = {};
  for (const [name, cfg] of Object.entries(TASK_FIXED)) if (!db.properties[name]) patch[name] = cfg;
  if (Object.keys(patch).length) db = await n('PATCH', `/databases/${env.TASKS_DB_ID}`, { properties: patch });
  return { title: titleOf(db.properties) };
}

// ---------- values ----------
const plainRaw = (rich) => (rich || []).map((r) => r.plain_text).join('');
const plain = (rich) => plainRaw(rich).trim();
// Notion allows 2000 characters per text piece
const chunks = (s) => (s ? String(s).match(/[\s\S]{1,2000}/g).map((c) => ({ text: { content: c } })) : []);
const isEmpty = (v) => v === undefined || v === null || v === '';

function toProp(t, v) {
  if (t.type === 'time') return { rich_text: isEmpty(v) ? [] : [{ text: { content: String(v) } }] };
  if (t.type === 'yesno') return { select: v === true ? { name: 'Yes' } : v === false ? { name: 'No' } : null };
  if (t.type === 'choice') return { select: isEmpty(v) ? null : { name: String(v).replace(/,/g, ' ') } };
  return { number: isEmpty(v) ? null : Number(v) };
}
function fromProp(t, p) {
  if (!p) return undefined;
  if (t.type === 'time') return plain(p.rich_text) || undefined;
  if (t.type === 'yesno') { const s = p.select && p.select.name; return s === 'Yes' ? true : s === 'No' ? false : undefined; }
  if (t.type === 'choice') return (p.select && p.select.name) || undefined;
  return typeof p.number === 'number' ? p.number : undefined;
}
const dateOf = (p) => (p && p.date && p.date.start ? p.date.start.slice(0, 10) : null);

// The column lists rarely change, so keep them for 10 minutes instead of
// asking Notion twice on every sync (makes each sync faster).
let schemas = null;
async function getSchemas(n, env, trackers) {
  const key = JSON.stringify(trackers.map((t) => [t.id, t.name, t.type, t.options, t.pid]));
  if (schemas && schemas.key === key && Date.now() - schemas.at < 10 * 60000) return schemas;
  const [log, tsk] = await Promise.all([logSchema(n, env, trackers), taskSchema(n, env)]);
  schemas = { key, at: Date.now(), log, tsk };
  return schemas;
}

// ---------- daily lesson + news brief ----------
// Each lives on one Notion page that a daily Claude run rewrites. Page IDs go in
// wrangler.toml as LESSON_PAGE_ID and BRIEF_PAGE_ID; empty means "not set up yet".
async function extras(n, env) {
  const out = { setup: !!(env.LESSON_PAGE_ID || env.BRIEF_PAGE_ID), lesson: null, brief: null };
  const read = async (id) => {
    const [page, kids] = await Promise.all([n('GET', `/pages/${id}`), n('GET', `/blocks/${id}/children?page_size=100`)]);
    const lines = [];
    for (const b of kids.results || []) {
      const v = b[b.type];
      if (!v || !Array.isArray(v.rich_text)) continue;
      const parts = v.rich_text.map((r) => ({ t: r.plain_text || '', href: r.href || null })).filter((p) => p.t);
      if (!parts.length) continue;
      const k = /^heading_/.test(b.type) ? 'h' : /list_item|to_do/.test(b.type) ? 'li' : 'p';
      lines.push({ k, parts });
    }
    return { edited: Date.parse(page.last_edited_time), lines };
  };
  const jobs = [];
  if (env.LESSON_PAGE_ID) jobs.push(read(env.LESSON_PAGE_ID).then((x) => (out.lesson = x)));
  if (env.BRIEF_PAGE_ID) jobs.push(read(env.BRIEF_PAGE_ID).then((x) => (out.brief = x)));
  await Promise.all(jobs);
  return out;
}

// ---------- one sync round ----------
async function sync(n, env, b) {
  const { since = null, today, trackers = [], days = [], tasks = [], logCursor = null, taskCursor = null } = b;
  if (days.length > MAX_DAYS || tasks.length > MAX_TASKS) throw new Error('Too many changes in one round');
  const out = { now: new Date().toISOString(), pids: {}, ack: { days: {}, tasks: {} }, failed: {}, days: [], tasks: [], live: null, logCursor: null, taskCursor: null };

  const { log, tsk } = await getSchemas(n, env, trackers);
  out.pids = log.pids;

  // push days (one row per date)
  const lookD = days.filter((d) => !d.nid);
  const foundD = {};
  if (lookD.length) {
    const q = await n('POST', `/databases/${env.LOG_DB_ID}/query`, { page_size: 100, filter: { or: lookD.map((d) => ({ property: 'Date', date: { equals: d.date } })) } });
    for (const p of q.results) foundD[dateOf(p.properties.Date)] = p.id;
  }
  for (const d of days) {
    try {
      const properties = {
        [log.title]: { title: [{ text: { content: d.date } }] },
        'Date': { date: { start: d.date } },
        'Off day': { checkbox: !!d.off },
        'Deep work (min)': { number: d.deepMin || 0 },
        'Deep blocks': { number: d.deepBlocks || 0 },
        'Notes': { rich_text: chunks(d.notes) },
      };
      for (const t of trackers) if (log.pids[t.id]) properties[log.pids[t.id]] = toProp(t, d.v[t.id]);
      out.ack.days[d.date] = await upsert(n, env.LOG_DB_ID, d.nid || foundD[d.date], properties);
    } catch (e) { out.failed['d:' + d.date] = e.message; }
  }

  // push tasks (matched by App ID so a lost reply never duplicates)
  const lookT = tasks.filter((t) => !t.nid);
  const foundT = {};
  if (lookT.length) {
    const q = await n('POST', `/databases/${env.TASKS_DB_ID}/query`, { page_size: 100, filter: { or: lookT.map((t) => ({ property: 'App ID', rich_text: { equals: t.id } })) } });
    for (const p of q.results) foundT[plain(p.properties['App ID'].rich_text)] = p.id;
  }
  for (const t of tasks) {
    try {
      const id = t.nid || foundT[t.id];
      if (t.del) {
        if (id) await n('PATCH', `/pages/${id}`, { archived: true }).catch((e) => { if (!e.gone) throw e; });
        out.ack.tasks[t.id] = 'gone';
        continue;
      }
      const properties = {
        [tsk.title]: { title: [{ text: { content: t.title || '' } }] },
        'Date': { date: t.date ? { start: t.date } : null },
        'Done': { checkbox: !!t.done },
        'Deep work': { checkbox: !!t.deep },
        'Minutes': { number: t.len || null },
        'Time': { rich_text: chunks(t.time) },
        'App ID': { rich_text: [{ text: { content: t.id } }] },
        'Top 3': { checkbox: !!t.top },
        'Done at': { date: t.doneAt ? { start: new Date(t.doneAt).toISOString() } : null },
        'First planned': { date: t.first ? { start: t.first } : null },
        'Moved': { number: t.carried || 0 },
      };
      if (id) {
        try { await n('PATCH', `/pages/${id}`, { properties }); out.ack.tasks[t.id] = id; }
        catch (e) { if (!e.gone) throw e; out.ack.tasks[t.id] = 'gone'; } // deleted in Notion
      } else {
        out.ack.tasks[t.id] = (await n('POST', '/pages', { parent: { database_id: env.TASKS_DB_ID }, properties })).id;
      }
    } catch (e) { out.failed['t:' + t.id] = e.message; }
  }

  // pull changes since last sync (rows can page; the phone repeats with the cursor)
  const changed = since ? { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } } : undefined;
  if (!taskCursor || logCursor) {
    const q = await n('POST', `/databases/${env.LOG_DB_ID}/query`, { page_size: 100, filter: changed, start_cursor: logCursor || undefined });
    out.logCursor = q.has_more ? q.next_cursor : null;
    for (const p of q.results) {
      const date = dateOf(p.properties.Date) || plain(p.properties[log.title] && p.properties[log.title].title).slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d$/.test(date)) continue;
      const byId = {};
      for (const x of Object.values(p.properties)) byId[x.id] = x;
      const v = {};
      for (const t of trackers) { const val = fromProp(t, byId[log.pids[t.id]]); if (val !== undefined) v[t.id] = val; }
      out.days.push({ date, nid: p.id, v, off: !!(p.properties['Off day'] && p.properties['Off day'].checkbox), notes: p.properties.Notes ? plainRaw(p.properties.Notes.rich_text) : '', at: Date.parse(p.last_edited_time) });
    }
  }
  if (!logCursor || taskCursor) {
    const q = await n('POST', `/databases/${env.TASKS_DB_ID}/query`, { page_size: 100, filter: changed, start_cursor: taskCursor || undefined });
    out.taskCursor = q.has_more ? q.next_cursor : null;
    for (const p of q.results) out.tasks.push(readTask(p, tsk.title));
  }

  // which recent tasks still exist (to remove ones deleted in Notion)
  if (!logCursor && !taskCursor && today) {
    const from = new Date(Date.parse(today) - 14 * 864e5).toISOString().slice(0, 10);
    const q = await n('POST', `/databases/${env.TASKS_DB_ID}/query`, {
      page_size: 100,
      filter: { or: [{ property: 'Date', date: { on_or_after: from } }, { property: 'Date', date: { is_empty: true } }] },
    });
    if (!q.has_more) out.live = { from, ids: q.results.map((p) => p.id) };
  }
  return out;
}

async function upsert(n, dbId, id, properties) {
  if (id) {
    try { await n('PATCH', `/pages/${id}`, { properties }); return id; }
    catch (e) { if (!e.gone) throw e; }
  }
  return (await n('POST', '/pages', { parent: { database_id: dbId }, properties })).id;
}

function readTask(p, title) {
  const x = p.properties;
  return {
    appId: x['App ID'] ? plain(x['App ID'].rich_text) : '',
    nid: p.id,
    title: plain(x[title] && x[title].title),
    date: dateOf(x.Date),
    done: !!(x.Done && x.Done.checkbox),
    time: x.Time ? plain(x.Time.rich_text) || null : null,
    len: (x.Minutes && x.Minutes.number) || null,
    deep: !!(x['Deep work'] && x['Deep work'].checkbox),
    top: !!(x['Top 3'] && x['Top 3'].checkbox),
    doneAt: x['Done at'] && x['Done at'].date ? Date.parse(x['Done at'].date.start) || null : null,
    first: dateOf(x['First planned']),
    carried: (x.Moved && x.Moved.number) || 0,
    created: Date.parse(p.created_time) || null,
    at: Date.parse(p.last_edited_time),
  };
}
