// Local preview with a FAKE Notion (nothing leaves the computer):
//   node scripts/serve.js  ->  http://localhost:8787/public/index.html   (passcode: test)
const http = require('http');
const fs = require('fs');
const path = require('path');
const mock = require('./mock-notion.js');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const kv = {};
const env = { APP_PASSCODE: 'test', NOTION_TOKEN: 'mock', LOG_DB_ID: 'LOG', TASKS_DB_ID: 'TASKS', LESSON_PAGE_ID: 'LESSON', BRIEF_PAGE_ID: 'BRIEF',
  REM: { get: async (k) => (kv[k] ? JSON.parse(kv[k]) : null), put: async (k, v) => { kv[k] = v; } } };

let worker;
const realFetch = global.fetch;
global.fetch = (url, init) => (String(url).startsWith('https://api.notion.com') ? mock.mockFetch(String(url), init) : realFetch(url, init));

const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
const send = (res, status, data, type = 'application/json') => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(data); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/api/sync') || p.endsWith('/api/push') || p.endsWith('/api/extras')) {
    worker = worker || (await import('../worker/index.js')).default;
    const r = await worker.fetch(new Request('http://x' + p, { method: req.method, headers: req.headers, body: req.method === 'POST' ? await body(req) : undefined }), env);
    return send(res, r.status, await r.text());
  }
  if (p === '/mock/state') return send(res, 200, JSON.stringify({ ...mock.state(), reminders: kv.state ? JSON.parse(kv.state).reminders : [] }));
  if (p === '/mock/edit') return send(res, 200, JSON.stringify(mock.editTask(url.searchParams.get('title'), JSON.parse(url.searchParams.get('changes') || '{}'))));
  if (p === '/mock/add') return send(res, 200, JSON.stringify(mock.addTask(url.searchParams.get('title'), url.searchParams.get('date'))));
  if (p === '/') p = '/public/index.html';
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, path.normalize(p));
  if (!file.startsWith(root)) return send(res, 403, '');
  fs.readFile(file, (err, data) => (err ? send(res, 404, 'Not found', 'text/plain') : send(res, 200, data, types[path.extname(file)] || 'application/octet-stream')));
}).listen(8787, () => console.log('Preview on http://localhost:8787/public/index.html (fake Notion, passcode: test)'));
