// A tiny in-memory imitation of the Notion API, for testing sync locally (never used online).
let seq = 0;
const nid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const now = () => new Date(Date.now() + seq).toISOString(); // strictly increasing edit times

const db = {
  LOG: { props: { Day: { id: 'title', type: 'title' } } },
  TASKS: { props: { Name: { id: 'title', type: 'title' } } },
};
const pages = {}; // id -> { db, archived, edited, values: { propName: notionValue } }
for (const d of Object.values(db)) for (const [n, p] of Object.entries(d.props)) p.name = n;

function propsOut(d) { const o = {}; for (const [n, p] of Object.entries(d.props)) o[n] = { id: p.id, name: n, type: p.type }; return o; }
function resolve(d, key) { if (d.props[key]) return key; const e = Object.entries(d.props).find(([, p]) => p.id === key); return e && e[0]; }
function pageOut(id) {
  const p = pages[id], d = db[p.db], properties = {};
  for (const [n, prop] of Object.entries(d.props)) {
    const v = p.values[n];
    const base = { id: prop.id, type: prop.type };
    if (prop.type === 'title' || prop.type === 'rich_text') base[prop.type] = (v || []).map((x) => ({ plain_text: x.text ? x.text.content : x.plain_text }));
    else base[prop.type] = v === undefined ? (prop.type === 'checkbox' ? false : null) : v;
    properties[n] = base;
  }
  return { id, created_time: p.created || p.edited, last_edited_time: p.edited, properties };
}
function match(p, f) {
  if (!f) return true;
  if (f.or) return f.or.some((x) => match(p, x));
  if (f.timestamp) return p.edited >= f.last_edited_time.on_or_after;
  const v = p.values[f.property];
  if (f.date) {
    const s = v && v.start;
    if (f.date.equals) return s === f.date.equals;
    if (f.date.on_or_after) return !!s && s >= f.date.on_or_after;
    if (f.date.is_empty) return !s;
  }
  if (f.rich_text) return (v || []).map((x) => x.text.content).join('') === f.rich_text.equals;
  return false;
}

async function handle(method, path, body) {
  let m;
  if ((m = path.match(/^\/databases\/(\w+)$/))) {
    const d = db[m[1]];
    if (method === 'PATCH') {
      for (const [key, cfg] of Object.entries(body.properties)) {
        const name = resolve(d, key);
        const type = Object.keys(cfg).find((k) => k !== 'name');
        if (name) {
          const p = d.props[name];
          if (type) p.type = type;
          if (cfg.name && cfg.name !== name) { d.props[cfg.name] = p; delete d.props[name]; for (const pg of Object.values(pages)) if (name in pg.values) { pg.values[cfg.name] = pg.values[name]; delete pg.values[name]; } }
        } else d.props[key] = { id: 'p' + ++seq, type };
      }
    }
    return { properties: propsOut(d) };
  }
  if ((m = path.match(/^\/databases\/(\w+)\/query$/))) {
    const all = Object.keys(pages).filter((id) => pages[id].db === m[1] && !pages[id].archived && match(pages[id], body.filter)).sort();
    const start = body.start_cursor ? Number(body.start_cursor) : 0, size = body.page_size || 100;
    const slice = all.slice(start, start + size);
    return { results: slice.map(pageOut), has_more: start + size < all.length, next_cursor: start + size < all.length ? String(start + size) : null };
  }
  if ((m = path.match(/^\/blocks\/(\w+)\/children/))) return { results: (extraPages[m[1]] || {}).blocks || [] };
  if ((m = path.match(/^\/pages\/(\w+)$/)) && extraPages[m[1]]) return { id: m[1], last_edited_time: extraPages[m[1]].edited };
  if (path === '/pages' && method === 'POST') {
    const id = nid(), d = body.parent.database_id;
    pages[id] = { db: d, archived: false, edited: now(), created: now(), values: {} };
    write(id, body.properties);
    return pageOut(id);
  }
  if ((m = path.match(/^\/pages\/([\w-]+)$/))) {
    const p = pages[m[1]];
    if (!p || p.archived) return { status: p ? 400 : 404, message: p ? "Can't edit block that is archived." : 'Not found' };
    if (body.archived) { p.archived = true; p.edited = now(); return pageOut(m[1]); }
    write(m[1], body.properties);
    return pageOut(m[1]);
  }
  return { status: 400, message: 'mock: unknown ' + method + ' ' + path };
}
function write(id, props) {
  const p = pages[id], d = db[p.db];
  for (const [key, val] of Object.entries(props || {})) {
    const name = resolve(d, key);
    if (!name) throw Object.assign(new Error('Unknown property ' + key), { status: 400 });
    const type = d.props[name].type;
    if (!(type in val)) throw Object.assign(new Error(`${name} is expected to be ${type}`), { status: 400 });
    p.values[name] = val[type];
  }
  p.edited = now();
}

// fake lesson + brief pages for the preview
const rt = (t, href) => ({ plain_text: t, href: href || null });
const extraPages = {
  LESSON: { edited: new Date().toISOString(), blocks: [
    { type: 'heading_2', heading_2: { rich_text: [rt('Test small budgets before you scale')] } },
    { type: 'paragraph', paragraph: { rich_text: [rt('Run two ads with one change each, give them three days, keep the winner. '), rt('Source', 'https://example.com/lesson')] } },
    { type: 'bulleted_list_item', bulleted_list_item: { rich_text: [rt('Change one thing at a time')] } } ] },
  BRIEF: { edited: new Date(Date.now() - 864e5).toISOString(), blocks: [
    { type: 'paragraph', paragraph: { rich_text: [rt('Three things worth knowing this morning.')] } },
    { type: 'bulleted_list_item', bulleted_list_item: { rich_text: [rt('Example news line one')] } } ] },
};

// A fetch() that answers Notion URLs from memory.
async function mockFetch(url, init = {}) {
  const path = url.replace('https://api.notion.com/v1', '');
  let out;
  try { out = await handle(init.method || 'GET', path, init.body ? JSON.parse(init.body) : {}); }
  catch (e) { out = { status: e.status || 500, message: e.message }; }
  const status = out.status || 200;
  return new Response(JSON.stringify(out), { status, headers: { 'content-type': 'application/json' } });
}

// test helpers (only for the local preview)
function editTask(match, changes) {
  const id = Object.keys(pages).find((k) => pages[k].db === 'TASKS' && (pages[k].values.Name || []).map((x) => x.text.content).join('') === match);
  if (!id) return false;
  if (changes.archived) pages[id].archived = true;
  if (changes.title) pages[id].values.Name = [{ text: { content: changes.title } }];
  if (changes.done !== undefined) pages[id].values.Done = changes.done;
  pages[id].edited = now();
  return true;
}
function addTask(title, date) {
  const id = nid();
  pages[id] = { db: 'TASKS', archived: false, edited: now(), values: { Name: [{ text: { content: title } }], Date: date ? { start: date } : null, Done: false, 'Deep work': true, Minutes: 90 } };
  return id;
}
function state() {
  return {
    logColumns: Object.fromEntries(Object.entries(db.LOG.props).map(([n, p]) => [n, p.type])),
    logRows: Object.values(pages).filter((p) => p.db === 'LOG' && !p.archived).length,
    tasks: Object.values(pages).filter((p) => p.db === 'TASKS' && !p.archived).map((p) => (p.values.Name || []).map((x) => x.text.content).join('')),
  };
}
module.exports = { mockFetch, editTask, addTask, state };
