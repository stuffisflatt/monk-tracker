'use strict';
/* Monk Mode v4 – offline-first task list + tracker.
   Today = your top 3, the day's tasks, an inbox, and your daily routine. Unfinished tasks
   move to today by themselves. Everything saves on the phone first; when online it syncs
   with Notion and sends reminder times to the server (/api/sync). */

// ================================================================ state
const KEY = 'monk-v2';
const VAPID = 'BJEAKn04cJfqvxilSKgyx6ADOrDaHr5RcVyeim0Tz9MWM2f-PY3WksDnpfdLnlg4gyEHMmpqMemlbiF_P0w55eg';
const DEFAULT_SETTINGS = {
  wake: '', bed: '', offDay: '', ceiling: 240, screenGoal: 60,
  driftMin: 60, driftDays: 2, riseDays: 3, missDays: 2, passcode: '', remind: false,
};
const BUILTIN = [
  { id: 'bed', name: 'Bedtime', type: 'time', when: 'morning' },
  { id: 'wake', name: 'Wake time', type: 'time', when: 'morning' },
  { id: 'screen', name: 'Screen time', type: 'duration', when: 'morning' }, // counts for yesterday
  { id: 'move', name: 'Movement', type: 'yesno', when: 'evening' },
  { id: 'energy', name: 'Energy', type: 'scale', when: 'evening' },
  { id: 'sharp', name: 'Sharpest block', type: 'choice', when: 'evening', options: ['Morning', 'Midday', 'Afternoon'] },
];
const BUILTIN_IDS = BUILTIN.map((t) => t.id);
const ANCHORS = ['bed', 'wake', 'screen']; // shown at the top of Today, not in a card
const TYPES = { time: 'Time', duration: 'Duration', number: 'Number', scale: '1–10', yesno: 'Yes / No', choice: 'Pick one' };
const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const LENS = [15, 30, 45, 60, 90, 120];

function fresh() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    trackers: BUILTIN.map((t) => ({ ...t })),
    days: {},      // date -> { v: {trackerId: value}, off, notes: [{t, text}], nid, at }
    tasks: {},     // id -> { title, date, time, len, deep, remind, done, top, created, doneAt, first, carried, nid, at, del }
                   //   date null = inbox · first = the day it was first planned · carried = times it moved to a later day
    blocks: [],    // repeating blocks: { id, title, time, len, deep, remind, days: [0..6] }
    over: {},      // date -> { blockId: { time, len, skip } }   (today-only changes to repeating blocks)
    done: {},      // date -> { blockId: 1 }
    outbox: {},    // 'd:<date>' / 't:<id>' -> 1   (changes waiting for Notion)
    sync: { since: null, ok: null, err: null, remHash: null, subEnd: null },
    extras: { at: 0, lesson: null, brief: null, setup: false }, // daily lesson + news brief, read from Notion
  };
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return upgrade(JSON.parse(raw));
    const old = localStorage.getItem('monk-state-v1');
    if (old) return upgrade(fromV1(JSON.parse(old)));
  } catch (e) { /* start fresh */ }
  return fresh();
}
function upgrade(s) {
  const f = fresh();
  s = { ...f, ...s, settings: { ...f.settings, ...s.settings }, sync: { ...f.sync, ...s.sync } };
  if (s.routine) { // v2 routine checklist -> repeating blocks
    s.blocks = s.blocks.concat(s.routine.map((r) => ({ id: r.id, title: r.title, time: null, len: 30, deep: false, remind: false, days: r.days || [] })));
    delete s.routine;
  }
  for (const t of Object.values(s.tasks)) {
    if (t.deep === undefined) { t.deep = t.min > 0; t.len = t.min || null; t.time = t.time || null; delete t.min; }
    if (t.created === undefined) { // v4 fields
      t.created = t.at || Date.now(); t.first = t.date || null; t.carried = 0; t.top = false;
      t.doneAt = t.done ? t.at || Date.now() : null;
    }
  }
  s.extras = { ...f.extras, ...s.extras };
  return s;
}
// Moves data from the first version of the app.
function fromV1(o) {
  const s = fresh(), os = o.settings || {};
  Object.assign(s.settings, {
    wake: os.wakeTarget || '', bed: os.bedTarget || '', offDay: os.offDayWeekday ?? '',
    ceiling: os.deepCeilingMin || 240, driftMin: os.wakeDriftMin || 60, driftDays: os.wakeDriftDays || 2,
    riseDays: os.screenRiseDays || 3, missDays: os.missedDays || 2, passcode: os.passcode || '',
  });
  s.trackers = (o.trackers || []).map((t) => ({ id: t.id, name: t.name, type: t.type, options: t.options || [], when: t.moment === 'morning' ? 'morning' : 'evening', paused: t.active === false, pid: t.notionPropId || null }));
  for (const b of BUILTIN) if (!s.trackers.some((t) => t.id === b.id)) s.trackers.push({ ...b });
  for (const [d, e] of Object.entries(o.entries || {})) { s.days[d] = { v: e.values || {}, off: !!e.offDay, nid: e.notionId || null, at: e.updatedAt || 0 }; if (e.dirty) s.outbox['d:' + d] = 1; }
  for (const t of o.tasks || []) { s.tasks[t.id] = { title: t.title, date: t.date || null, done: !!t.done, min: t.deep ? t.minutes || 60 : 0, nid: t.notionId || null, at: t.updatedAt || 0, del: !!t.deleted }; if (t.dirty) s.outbox['t:' + t.id] = 1; }
  s.routine = (o.routine || []).map((r) => ({ id: r.id, title: r.title, days: r.days || [] }));
  s.done = o.routineDone || {};
  s.sync.since = (o.sync && o.sync.lastSync) || null;
  return s;
}

let S = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Could not save: phone storage is full'); } };
save();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ================================================================ helpers
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const pad = (n) => String(n).padStart(2, '0');
const dkey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return dkey(d); };
const today = () => dkey(new Date());
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const wday = (k) => parse(k).getDay();
const short = (k) => parse(k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const range = (end, n) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1));
const toMin = (t) => { if (!t) return null; const [h, m] = String(t).split(':').map(Number); return isNaN(h) ? null : h * 60 + (m || 0); };
const clock = (m) => { m = ((Math.round(m) % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
const dur = (m) => { if (m == null) return '–'; m = Math.round(m); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(mean(a.map((x) => (x - m) ** 2))) : 0; };
const off = (a, b) => { let d = a - b; while (d > 720) d -= 1440; while (d < -720) d += 1440; return d; };
const r1 = (x) => Math.round(x * 10) / 10;
const tr = (id) => S.trackers.find((t) => t.id === id);
const live = (id) => { const t = tr(id); return t && !t.paused ? t : null; };
const st = S.settings;

// ================================================================ data
const vday = (t, d) => (t.id === 'screen' ? addDays(d, -1) : d); // screen time counts for yesterday
const val = (t, d) => S.days[d]?.v?.[t.id];
const getDay = (d) => (S.days[d] ||= { v: {}, off: false, nid: null, at: 0 });
function markDay(d) { getDay(d).at = Date.now(); S.outbox['d:' + d] = 1; }
function markTask(id) { S.tasks[id].at = Date.now(); S.outbox['t:' + id] = 1; }
function commit() { save(); queueSync(); }

function setVal(t, viewD, v) {
  const d = vday(t, viewD), day = getDay(d);
  if (v === undefined || v === null || v === '' || Number.isNaN(v)) delete day.v[t.id]; else day.v[t.id] = v;
  markDay(d); commit();
}

// ---------- the day's blocks (repeating + one-off) ----------
function items(d) {
  const out = [], ov = S.over[d] || {}, dn = S.done[d] || {};
  for (const b of S.blocks) {
    if (!b.days.includes(wday(d))) continue;
    const o = ov[b.id] || {};
    if (o.skip) continue;
    out.push({ kind: 'b', id: b.id, title: b.title, time: o.time ?? b.time, len: o.len ?? b.len, deep: b.deep, remind: b.remind, done: !!dn[b.id] });
  }
  for (const [id, t] of Object.entries(S.tasks)) {
    if (t.del || t.date !== d) continue;
    out.push({ kind: 't', id, title: t.title, time: t.time || null, len: t.len || null, deep: !!t.deep, remind: t.remind ?? !!t.deep, done: !!t.done });
  }
  return out;
}
const L = (it) => it.len || 30;
const timed = (list) => list.filter((x) => x.time).sort((a, b) => toMin(a.time) - toMin(b.time));
function setItem(d, it, changes) {
  if (it.kind === 't') { Object.assign(S.tasks[it.id], changes); markTask(it.id); }
  else { const ov = (S.over[d] ||= {}); ov[it.id] = { ...ov[it.id], ...changes }; }
  Object.assign(it, changes);
  if (it.deep) deepChanged(d);
}
// After a change at position i, push later blocks so nothing overlaps.
function ripple(d, list, i) {
  for (let j = Math.max(1, i + 1); j < list.length; j++) {
    const end = toMin(list[j - 1].time) + L(list[j - 1]);
    if (toMin(list[j].time) < end) setItem(d, list[j], { time: clock(end) });
  }
}
const blocksOf = (d) => items(d).filter((x) => x.kind === 'b');
function moveItem(d, from, to) {
  const list = timed(blocksOf(d));
  const [it] = list.splice(from, 1);
  list.splice(to, 0, it);
  const start = to > 0 ? toMin(list[to - 1].time) + L(list[to - 1]) : list[1] ? toMin(list[1].time) - L(it) : toMin(it.time);
  setItem(d, it, { time: clock(Math.max(toMin(st.wake) ?? 0, start)) }); // never before wake time
  ripple(d, list, to);
  commit();
}
function extend(d, id, add) {
  const list = timed(blocksOf(d)), i = list.findIndex((x) => x.id === id);
  if (i < 0) return;
  setItem(d, list[i], { len: L(list[i]) + add });
  ripple(d, list, i);
  commit();
}
function deep(d) {
  let min = 0, blocks = 0, planned = 0;
  for (const it of items(d)) if (it.deep) { planned += L(it); if (it.done) { min += L(it); blocks++; } }
  return { min, blocks, planned };
}
function hasData(d) {
  const day = S.days[d];
  if (day && (day.off || day.notes?.length || Object.keys(day.v).some((k) => k !== 'screen'))) return true;
  return deep(d).blocks > 0 || Object.values(S.tasks).some((t) => !t.del && t.done && t.date === d);
}
function deepChanged(date) { if (date && date <= today()) markDay(date); }

// ---------- tasks ----------
const dayTasks = (d) => Object.entries(S.tasks).filter(([, t]) => !t.del && t.date === d).map(([id, t]) => ({ id, ...t }));
const inbox = () => Object.entries(S.tasks).filter(([, t]) => !t.del && !t.date && !t.done).map(([id, t]) => ({ id, ...t })).sort((a, b) => (a.created || 0) - (b.created || 0));
const byOrder = (a, b) => (toMin(a.time) ?? 9999) - (toMin(b.time) ?? 9999) || (a.created || 0) - (b.created || 0);
const topCount = (d) => dayTasks(d).filter((t) => t.top).length;
function newTask(title, date) {
  let deepT = false, top = false, m;
  while ((m = title.match(/^(d|!)\s+/i))) { if (m[1] === '!') top = true; else deepT = true; title = title.slice(m[0].length); }
  if (top && date && topCount(date) >= 3) { top = false; toast('Top 3 is full, added as a normal task'); }
  const id = uid();
  S.tasks[id] = { title, date, time: null, len: deepT ? 90 : null, deep: deepT, remind: false, done: false, top: !!(top && date),
    created: Date.now(), doneAt: null, first: date, carried: 0, nid: null, at: 0 };
  markTask(id); commit();
  return id;
}
// move a task to another day (null = inbox); moving an open task later counts as "pushed"
function moveTask(id, date) {
  const t = S.tasks[id], old = t.date;
  if (old === date) return;
  if (!t.done && old && date && date > old) t.carried = (t.carried || 0) + 1;
  t.date = date; t.first = t.first || date;
  if (!date) t.top = false;
  if (date !== old) { t.time = null; t.remind = false; }
  if (date && t.top && topCount(date) >= 3) t.top = false;
  markTask(id); deepChanged(old); deepChanged(date);
}
function setDone(id, done) {
  const t = S.tasks[id];
  t.done = done; t.doneAt = done ? Date.now() : null;
  if (done && !t.date) { t.date = today(); t.first = t.first || t.date; } // done from the inbox counts for today
  markTask(id); if (t.deep) deepChanged(t.date);
}
// Unfinished tasks from the last 30 days move to today by themselves.
function rollOver() {
  const now = today(), from = addDays(now, -30);
  let n = 0;
  for (const [id, t] of Object.entries(S.tasks)) {
    if (t.del || t.done || !t.date || t.date >= now || t.date < from) continue;
    moveTask(id, now); n++;
  }
  if (n) { commit(); toast(`${n} unfinished task${n > 1 ? 's' : ''} moved to today`); }
  return n;
}

function num(t, v) {
  if (v === undefined || v === null) return null;
  if (t.type === 'time') { let m = toMin(v); if (m != null && t.id === 'bed' && m < 720) m += 1440; return m; }
  if (t.type === 'yesno') return v ? 1 : 0;
  if (t.type === 'choice') return null;
  return Number(v);
}
function show(t, v) {
  if (v === undefined || v === null) return '–';
  if (t.type === 'duration') return dur(v);
  if (t.type === 'yesno') return v ? 'yes' : 'no';
  if (t.type === 'scale') return `${v}/10`;
  return String(v);
}
function sleep(d) {
  const b = toMin(val(tr('bed'), d)), w = toMin(val(tr('wake'), d));
  return b == null || w == null ? null : (w - b + 1440) % 1440;
}

// ================================================================ warnings
function warnings() {
  const out = [], now = today(), w = live('wake'), s = live('screen');
  const target = toMin(st.wake);
  if (w && target != null) {
    const n = range(now, 7).filter((d) => { const m = toMin(val(w, d)); return m != null && Math.abs(off(m, target)) > st.driftMin; }).length;
    if (n >= st.driftDays) out.push(`Leak: wake drifted ${st.driftMin}+ min from ${st.wake} on ${n} of 7 days.`);
  }
  if (s && st.riseDays > 0) {
    const v = range(addDays(now, -1), st.riseDays + 1).map((d) => val(s, d));
    if (v.every((x) => x != null) && v.every((x, i) => !i || x > v[i - 1])) out.push(`Leak: screen time up ${st.riseDays} days running (${dur(v[0])} → ${dur(v[v.length - 1])}).`);
  }
  const first = Object.keys(S.days).filter(hasData).sort()[0];
  if (first && !hasData(now)) {
    let n = 0, d = addDays(now, -1);
    while (d >= first && !hasData(d) && n < 60) { n++; d = addDays(d, -1); }
    if (n >= st.missDays) out.push(`${n} days missed. Restart tomorrow${st.wake ? ` — wake at ${st.wake}` : ''}.`);
  }
  return out;
}

// ================================================================ week summary + export
function summary(days) {
  const s = { logged: days.filter(hasData).length, off: days.filter((d) => S.days[d]?.off) };
  const w = days.map((d) => toMin(val(tr('wake'), d))).filter((x) => x != null);
  if (w.length) { const t = toMin(st.wake); s.wake = { avg: mean(w), sd: sd(w), out: t == null ? null : w.filter((x) => Math.abs(off(x, t)) > st.driftMin).length }; }
  const sl = days.map(sleep).filter((x) => x != null);
  if (sl.length) s.sleep = mean(sl);
  const sc = days.map((d) => val(tr('screen'), d)).filter((x) => x != null);
  if (sc.length) s.screen = mean(sc);
  const en = days.map((d) => val(tr('energy'), d)).filter((x) => x != null);
  if (en.length) s.energy = mean(en);
  const work = days.filter((d) => !S.days[d]?.off), dw = days.map(deep);
  s.blocks = dw.reduce((a, x) => a + x.blocks, 0);
  s.deep = dw.reduce((a, x) => a + x.min, 0);
  s.deepAvg = work.length ? work.reduce((a, d) => a + deep(d).min, 0) / work.length : 0;
  s.over = dw.filter((x) => x.min > st.ceiling).length;
  return s;
}
function other(t, days) {
  const v = days.map((d) => val(t, d)).filter((x) => x !== undefined && x !== null);
  if (!v.length) return '–';
  if (t.type === 'yesno') return `${v.filter(Boolean).length} of ${v.length} days`;
  if (t.type === 'choice') { const c = {}; v.forEach((x) => (c[x] = (c[x] || 0) + 1)); return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}×`).join(', '); }
  if (t.type === 'time') return 'avg ' + clock(mean(v.map((x) => num(t, x))));
  if (t.type === 'duration') return 'avg ' + dur(mean(v));
  return 'avg ' + r1(mean(v.map(Number)));
}
// Work: plain numbers about what got done and how fast.
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const span = (ms) => (ms == null ? '–' : ms < 3600000 ? 'under 1h' : ms < 86400000 ? `${Math.round(ms / 3600000)}h` : `${r1(ms / 86400000)} days`);
const doneOn = (d) => Object.values(S.tasks).filter((t) => !t.del && t.done && t.doneAt && dkey(new Date(t.doneAt)) === d).length;
function workStats(days) {
  const set = new Set(days), all = Object.values(S.tasks).filter((t) => !t.del);
  const doneIn = all.filter((t) => t.done && t.doneAt && set.has(dkey(new Date(t.doneAt))));
  const openIn = all.filter((t) => !t.done && t.first && set.has(t.first));
  const work = days.filter((d) => !S.days[d]?.off && d <= today()).length || 1;
  const topDone = doneIn.filter((t) => t.top).length;
  return {
    done: doneIn.length, perDay: doneIn.length / work, added: all.filter((t) => t.created && set.has(dkey(new Date(t.created)))).length,
    onTime: doneIn.filter((t) => !t.carried).length, open: openIn.length,
    pushed: [...doneIn, ...openIn].reduce((a, t) => a + (t.carried || 0), 0),
    topDone, topAll: topDone + openIn.filter((t) => t.top).length,
    speed: median(doneIn.filter((t) => t.created && t.doneAt >= t.created).map((t) => t.doneAt - t.created)),
  };
}
const customs = () => S.trackers.filter((t) => !t.paused && !['bed', 'wake', 'screen', 'energy'].includes(t.id));

function exportText(n) {
  const end = today(), days = range(end, n), s = summary(days), p = summary(range(addDays(end, -n), n));
  const out = [`Monk mode — last ${n} days (${short(days[0])} – ${short(end)})`];
  out.push(`Targets: wake ${st.wake || '–'}, bed ${st.bed || '–'}, screen time ${dur(st.screenGoal)}, deep work ceiling ${dur(st.ceiling)}/day`);
  out.push(`Check-ins ${s.logged}/${n} · off days ${s.off.length}`);
  if (s.wake) out.push(`Wake: avg ${clock(s.wake.avg)}, varies ±${Math.round(s.wake.sd)} min${s.wake.out != null ? `, ${s.wake.out} day(s) >${st.driftMin} min off target` : ''}`);
  if (s.sleep) out.push(`Sleep: avg ${dur(s.sleep)}`);
  if (s.screen != null) out.push(`Screen time (both phones): avg ${dur(s.screen)}/day${p.screen != null ? ` (before: ${dur(p.screen)})` : ''}`);
  if (s.energy != null) out.push(`Energy: avg ${r1(s.energy)}/10${p.energy != null ? ` (before: ${r1(p.energy)})` : ''}`);
  out.push(`Deep work: ${s.blocks} blocks, ${dur(s.deep)}, avg ${dur(s.deepAvg)} per work day${s.over ? `, over ceiling ${s.over}×` : ''}`);
  const w0 = workStats(days), w1 = workStats(range(addDays(end, -n), n));
  out.push(`Tasks: ${w0.done} done (before: ${w1.done}), ${r1(w0.perDay)} per work day, ${w0.added} added, ${w0.onTime} done on the day planned, pushed to a later day ${w0.pushed}×, ${w0.open} still open`);
  out.push(`Top 3: ${w0.topDone} of ${w0.topAll} done · typical time from adding to done: ${span(w0.speed)}`);
  for (const t of customs()) out.push(`${t.name}: ${other(t, days)}`);
  const w = warnings();
  out.push(`Warnings: ${w.length ? w.join(' | ') : 'none'}`, '', 'Day by day:');
  for (const d of days) {
    const parts = [short(d)];
    for (const t of S.trackers.filter((x) => !x.paused)) { const v = val(t, d); if (v !== undefined && v !== null) parts.push(`${t.name.toLowerCase()} ${show(t, v)}`); }
    const its = items(d).filter((x) => x.done).map((x) => x.title + (x.deep ? ` (deep ${dur(L(x))})` : '') + (x.kind === 't' && S.tasks[x.id].top ? ' [top 3]' : ''));
    const left = dayTasks(d).filter((t) => !t.done).map((t) => t.title);
    if (left.length && d === today()) parts.push('still open: ' + left.join(', '));
    if (its.length) parts.push('done: ' + its.join(', '));
    if (S.days[d]?.off) parts.push('OFF DAY');
    if (!hasData(d)) parts.push('no check-in');
    out.push(parts.join(' · '));
    for (const nt of S.days[d]?.notes || []) out.push(`    note ${nt.t} ${nt.text}`);
  }
  return out.join('\n');
}

// ================================================================ ui state
let tab = 'today', viewD = today(), seenDay = viewD, weekOff = 0;
const opened = {};
let dirtyView = false;
const view = $('#view');

const isField = (el) => el && /INPUT|TEXTAREA|SELECT/.test(el.tagName);
function render() {
  dirtyView = false;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.body.classList.toggle('on-today', tab === 'today');
  view.innerHTML = tab === 'today' ? todayView() : tab === 'week' ? weekView() : setupView();
  status();
}
function refresh() { if (isField(document.activeElement) && document.activeElement.closest('#view,#notebar')) dirtyView = true; else render(); }

let toastTimer;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 2200);
}

// ================================================================ Today
function todayView() {
  const d = viewD, now = today(), dw = deep(d), ts = dayTasks(d), nd = ts.filter((t) => t.done).length;
  const label = d === now ? 'Today' : d === addDays(now, 1) ? 'Tomorrow' : d === addDays(now, -1) ? 'Yesterday' : '';
  let h = `<div class="datebar"><button data-a="prev" aria-label="Previous day">‹</button>
    <button class="date" data-a="now">${label ? `<b>${label}</b> · ` : ''}${esc(short(d))}</button>
    <button data-a="next" aria-label="Next day">›</button></div>
    <div class="dmeta ${dw.planned > st.ceiling ? 'warn' : ''}">${ts.length ? `${nd} of ${ts.length} tasks done · ` : ''}deep work ${dur(dw.min)}${dw.planned ? ` of ${dur(dw.planned)}` : ''}</div>`;
  if (d === now) h += warnings().map((w) => `<div class="banner">${esc(w)}</div>`).join('') + extrasView();
  h += tasksView(d);
  if (d === now) h += inboxView();
  h += anchors(d) + timeline(d) + card('morning', 'Morning', d) + card('evening', 'Evening', d);
  const day = S.days[d], planned = st.offDay !== '' && Number(st.offDay) === wday(d);
  h += `<button class="link" data-a="off">${day?.off ? 'Off day ✓ — undo' : planned ? 'Planned off day — mark it' : 'Mark as off day'}</button>`;
  return h;
}

function taskRow(t, extra = '') {
  const meta = [t.time || '', t.deep ? `deep ${dur(t.len || 60)}` : '', t.carried ? `moved ${t.carried}×` : ''].filter(Boolean).join(' · ');
  return `<div class="task ${t.done ? 'done' : ''}">
    <button class="tick" data-a="tick" data-k="t" data-id="${t.id}" aria-label="${t.done ? 'Mark not done' : 'Mark done'}"><span class="box"></span></button>
    <button class="tmain" data-a="tedit" data-id="${t.id}"><span class="btitle">${esc(t.title)}</span>${meta ? `<small>${esc(meta)}</small>` : ''}</button>
    ${extra || `<button class="star ${t.top ? 'on' : ''}" data-a="star" data-id="${t.id}" aria-label="${t.top ? 'Remove from top 3' : 'Make it a top 3'}">${t.top ? '★' : '☆'}</button>`}
  </div>`;
}

// Top 3 first, then the rest; finished tasks fold away at the bottom.
function tasksView(d) {
  const list = dayTasks(d).sort(byOrder), top = list.filter((t) => t.top), rest = list.filter((t) => !t.top);
  const open = rest.filter((t) => !t.done), done = rest.filter((t) => t.done), showDone = opened['done' + d];
  const topDone = top.filter((t) => t.done).length;
  let h = `<div class="label">Top 3${top.length ? ` <span class="meta ${topDone === top.length ? 'good' : ''}">${topDone} of ${top.length}</span>` : ''}</div>
    <div class="card">${top.map((t) => taskRow(t)).join('') || '<p class="empty pad">Tap ☆ on a task to make it one of the 3 that matter most.</p>'}</div>`;
  h += `<div class="label">Tasks${list.length ? ` <span class="meta">${list.filter((t) => t.done).length} of ${list.length} done</span>` : ''}</div><div class="card">
    ${open.map((t) => taskRow(t)).join('')}
    <form class="add" data-f="task"><input name="title" placeholder="+ Add task   (“! ” top 3, “d ” deep work)" autocomplete="off" enterkeyhint="done"></form>
    ${done.length ? `<button class="addrow" data-a="showdone">${showDone ? 'Hide' : 'Show'} ${done.length} done</button>${showDone ? done.map((t) => taskRow(t)).join('') : ''}` : ''}
  </div>`;
  return h;
}

function inboxView() {
  const list = inbox(), on = opened.inbox;
  let h = `<div class="label"><button class="lbtn" data-a="inbox">Inbox ${on ? '⌄' : '›'}</button><span class="meta">${list.length ? `${list.length} without a day` : 'empty'}</span></div>`;
  if (!on) return h;
  return h + `<div class="card">${list.map((t) => taskRow(t, `<button class="mini" data-a="totoday" data-id="${t.id}">Today</button>`)).join('')}
    <form class="add" data-f="inbox"><input name="title" placeholder="+ Add to inbox (no day yet)" autocomplete="off" enterkeyhint="done"></form></div>`;
}

// Daily lesson + news brief, written to Notion each morning and shown here.
function extrasView() {
  const x = S.extras, out = [];
  for (const [k, title] of [['lesson', 'Today’s lesson'], ['brief', 'Your brief']]) {
    const it = x[k];
    if (!it || !it.lines?.length) continue;
    const fresh = it.edited && dkey(new Date(it.edited)) === today(), on = opened[k];
    out.push(`<div class="label"><button class="lbtn" data-a="extra" data-k="${k}">${title} ${on ? '⌄' : '›'}</button><span class="meta">${fresh ? 'new today' : it.edited ? 'from ' + esc(short(dkey(new Date(it.edited)))) : ''}</span></div>
      ${on ? `<div class="card read">${it.lines.map(line).join('')}</div>` : `<button class="card closed" data-a="extra" data-k="${k}">${esc(firstText(it.lines))}</button>`}`);
  }
  return out.join('');
}
const firstText = (lines) => { const l = lines.find((x) => x.k !== 'h') || lines[0]; return l.parts.map((p) => p.t).join('').slice(0, 140); };
function line(l) {
  const inner = l.parts.map((p) => (p.href && /^https:\/\//.test(p.href) ? `<a href="${esc(p.href)}" target="_blank" rel="noopener noreferrer">${esc(p.t)}</a>` : esc(p.t))).join('');
  return l.k === 'h' ? `<h3>${inner}</h3>` : l.k === 'li' ? `<p class="li">${inner}</p>` : `<p>${inner}</p>`;
}

// Sleep and screen time: goal next to what really happened.
function anchors(d) {
  const row = (id, label, goal, shown, bad) => {
    const t = tr(id);
    if (!t || t.paused) return '';
    const v = val(t, vday(t, d));
    return `<button class="row" data-a="wheel" data-t="${id}"><span>${label}<small>${goal}</small></span>
      <span class="val ${v == null ? 'blank' : bad && bad(v) ? 'bad' : ''}">${v == null ? 'Set' : shown(v)}</span></button>`;
  };
  const late = (goal) => (v) => goal && Math.abs(off(toMin(v), toMin(goal))) > st.driftMin;
  return `<div class="card">
    ${row('bed', 'Went to bed', st.bed ? `goal ${st.bed} · last night` : 'last night', esc, late(st.bed))}
    ${row('wake', 'Woke up', st.wake ? `goal ${st.wake}` : '', esc, late(st.wake))}
    ${row('screen', 'Screen time', `goal ${dur(st.screenGoal)} · yesterday, both phones`, dur, (v) => v > st.screenGoal)}
  </div>`;
}

// Daily routine (repeating blocks) on a timeline you can drag, with today's notes.
function timeline(d) {
  const all = blocksOf(d), list = timed(all), any = all.filter((x) => !x.time);
  const notes = [...(S.days[d]?.notes || [])].map((n, i) => ({ ...n, i })).sort((a, b) => toMin(a.t) - toMin(b.t));
  if (!all.length && !notes.length) return '';
  const bed = toMin(st.bed), nm = d === today() ? nowMin() : null, dn = all.filter((x) => x.done).length;
  const noteRow = (n) => `<div class="note"><span>${esc(n.t)}</span>${esc(n.text)}<button class="x" data-a="unnote" data-i="${n.i}" aria-label="Delete note">×</button></div>`;
  let h = `<div class="label">${all.length ? 'Routine' : 'Notes'}${all.length ? ` <span class="meta">${dn} of ${all.length}</span>` : ''}</div><div class="card tl" id="tl">`, ni = 0;
  list.forEach((it, i) => {
    while (ni < notes.length && toMin(notes[ni].t) < toMin(it.time)) h += noteRow(notes[ni++]);
    const s = toMin(it.time), e = s + L(it);
    const cur = nm != null && nm >= s && nm < e && !it.done;
    const late = bed != null && e > bed && bed > 720;
    h += `<div class="blk ${it.done ? 'done' : ''} ${it.deep ? 'deep' : ''} ${cur ? 'cur' : ''}" data-i="${i}">
      <button class="tick" data-a="tick" data-k="b" data-id="${it.id}" aria-label="Done"><span class="box"></span></button>
      <button class="bmain" data-a="bedit" data-k="b" data-id="${it.id}"><span class="btime ${late ? 'bad' : ''}">${it.time}–${clock(e)}</span><span class="btitle">${esc(it.title)}</span>${it.deep ? '<span class="tag">deep</span>' : ''}</button>
      ${cur ? `<button class="plus" data-a="plus" data-id="${it.id}">+15m</button>` : ''}
      <span class="grip" data-drag="${i}" aria-label="Drag to move">⠿</span></div>`;
  });
  while (ni < notes.length) h += noteRow(notes[ni++]);
  h += any.map((it) => `<div class="blk ${it.done ? 'done' : ''}">
      <button class="tick" data-a="tick" data-k="b" data-id="${it.id}" aria-label="Done"><span class="box"></span></button>
      <button class="bmain" data-a="bedit" data-k="b" data-id="${it.id}"><span class="btime">anytime</span><span class="btitle">${esc(it.title)}</span>${it.deep ? '<span class="tag">deep</span>' : ''}</button></div>`).join('');
  h += '</div>';
  if (st.bed) h += `<p class="endday">Bed ${st.bed} · screens off ${clock(toMin(st.bed) - 60)}</p>`;
  return h;
}

function card(when, title, d) {
  const list = S.trackers.filter((t) => !t.paused && t.when === when && !ANCHORS.includes(t.id));
  if (!list.length) return '';
  const need = list.filter((t) => t.type !== 'choice');
  const full = need.length && need.every((t) => val(t, d) != null);
  if (full && !opened[when + d]) {
    const parts = list.map((t) => { const v = val(t, d); if (v == null) return null; return t.type === 'choice' ? esc(v) : t.type === 'yesno' ? `${esc(t.name.toLowerCase())} ${v ? '✓' : '✗'}` : `${esc(t.name.toLowerCase())} ${esc(show(t, v))}`; }).filter(Boolean);
    return `<div class="label">${title}</div><button class="card closed" data-a="open" data-k="${when}">${parts.join(' · ')}</button>`;
  }
  return `<div class="label">${title}${full ? ` <button class="mini" data-a="close" data-k="${when}">Done</button>` : ''}</div><div class="card">${list.map((t) => field(t, d)).join('')}</div>`;
}

function field(t, d) {
  const v = val(t, vday(t, d));
  const seg = (opts) => `<div class="seg">${opts.map(([x, l]) => `<button class="${v === x ? 'on' : ''}" data-a="pick" data-t="${t.id}" data-v="${esc(JSON.stringify(x))}">${esc(l)}</button>`).join('')}</div>`;
  const wheelRow = (shown) => `<button class="row" data-a="wheel" data-t="${t.id}"><span>${esc(t.name)}</span><span class="val ${v == null ? 'blank' : ''}">${v == null ? 'Set' : shown}</span></button>`;
  switch (t.type) {
    case 'time': return wheelRow(esc(v));
    case 'duration': return wheelRow(dur(v));
    case 'number': return `<label class="row"><span>${esc(t.name)}</span><input class="in" inputmode="decimal" autocomplete="off" data-t="${t.id}" data-kind="num" value="${v ?? ''}" placeholder="–"></label>`;
    case 'scale': return `<div class="row col"><span>${esc(t.name)}</span>${seg(Array.from({ length: 10 }, (_, i) => [i + 1, String(i + 1)]))}</div>`;
    case 'yesno': return `<div class="row"><span>${esc(t.name)}</span>${seg([[true, 'Yes'], [false, 'No']])}</div>`;
    default: return `<div class="row col"><span>${esc(t.name)}</span>${seg((t.options || []).map((o) => [o, o]))}</div>`;
  }
}

// ---------- drag to move (grip handle only, so the page still scrolls) ----------
let drag = null;
view.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('[data-drag]');
  if (!g) return;
  e.preventDefault();
  const rows = [...view.querySelectorAll('#tl .blk[data-i]')];
  const from = Number(g.dataset.drag), el = rows[from];
  drag = { from, to: from, el, rows, startY: e.clientY, scroll0: scrollY, mids: rows.map((r) => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 + scrollY; }), h: el.getBoundingClientRect().height, y: e.clientY };
  try { g.setPointerCapture(e.pointerId); } catch (err) { /* moves still reach the page */ }
  el.classList.add('lift');
  autoScroll();
});
view.addEventListener('pointermove', (e) => { if (drag) { drag.y = e.clientY; place(); } });
function place() {
  const { el, rows, mids, from, h } = drag;
  const dy = drag.y - drag.startY + (scrollY - drag.scroll0);
  el.style.transform = `translateY(${dy}px)`;
  const y = mids[from] + dy;
  let to = 0;
  mids.forEach((m, i) => { if (i !== from && y > m) to = i >= from ? i : i + 1; });
  if (y < mids[0]) to = 0;
  to = Math.min(to, rows.length - 1);
  drag.to = to;
  rows.forEach((r, i) => {
    if (i === from) return;
    r.style.transform = from < to && i > from && i <= to ? `translateY(${-h}px)` : from > to && i >= to && i < from ? `translateY(${h}px)` : '';
  });
}
function autoScroll() {
  if (!drag) return;
  const edge = 70, vh = innerHeight - 70;
  if (drag.y < edge) scrollBy(0, -Math.ceil((edge - drag.y) / 6));
  else if (drag.y > vh - edge) scrollBy(0, Math.ceil((drag.y - (vh - edge)) / 6));
  place();
  requestAnimationFrame(autoScroll);
}
function endDrag(ok) {
  if (!drag) return;
  const { from, to } = drag;
  drag = null;
  if (ok && to !== from) { moveItem(viewD, from, to); toast('Moved — later blocks shifted'); }
  render();
}
view.addEventListener('pointerup', () => endDrag(true));
view.addEventListener('pointercancel', () => endDrag(false));

// ================================================================ Week
function weekView() {
  const end = addDays(today(), -7 * weekOff), days = range(end, 7), s = summary(days), p = summary(range(addDays(end, -7), 7));
  const vs = (a, b, f, lowerBetter) => (a == null || b == null || Math.round(a) === Math.round(b) ? '' : ` <small class="${(a < b) === lowerBetter ? 'good' : 'bad'}">${a < b ? '↓' : '↑'} from ${f(b)}</small>`);
  let h = `<div class="datebar"><button data-a="wprev" aria-label="Earlier week">‹</button><span class="date">${esc(short(days[0]))} – ${esc(short(end))}</span>
    <button data-a="wnext" ${weekOff ? '' : 'disabled'} aria-label="Later week">›</button></div>`;
  if (!weekOff) h += warnings().map((w) => `<div class="banner">${esc(w)}</div>`).join('');
  const row = (k, v) => `<div class="row"><span>${k}</span><span class="ro">${v}</span></div>`;
  const w = workStats(days), pw = workStats(range(addDays(end, -7), 7));
  h += `<div class="label">Work</div><div class="card">
    ${row('Tasks done', `${w.done}${vs(w.done, pw.done, String, false)}`)}
    ${row('Per work day', r1(w.perDay) + vs(w.perDay * 10, pw.perDay * 10, (x) => r1(x / 10), false))}
    ${row('Top 3 done', w.topAll ? `${w.topDone} of ${w.topAll}` : '–')}
    ${row('Done on the day planned', w.done ? `${w.onTime} of ${w.done}` : '–')}
    ${row('Pushed to a later day', `${w.pushed}×`)}
    ${row('Adding → done', span(w.speed) + (w.speed != null && pw.speed != null && Math.round(w.speed / 36e5) !== Math.round(pw.speed / 36e5) ? ` <small class="${w.speed < pw.speed ? 'good' : 'bad'}">${w.speed < pw.speed ? 'faster' : 'slower'} than ${span(pw.speed)}</small>` : ''))}
    ${row('Tasks added', String(w.added))}
    ${row('Still open from this week', String(w.open))}
    ${row('Deep work', `${dur(s.deep)} · ${s.blocks} blocks${s.over ? ` <small class="bad">${s.over}× over</small>` : ''}`)}
  </div><div class="label">Habits</div>`;
  h += `<div class="card">
    ${row('Check-ins', `${s.logged} / 7`)}
    ${row('Off day', s.off.length ? s.off.map(short).join(', ') : '<span class="bad">none</span>')}
    ${row('Wake', s.wake ? `${clock(s.wake.avg)} ±${Math.round(s.wake.sd)}m${s.wake.out ? ` <small class="bad">${s.wake.out}× off</small>` : ''}` : '–')}
    ${row('Sleep', s.sleep ? dur(s.sleep) + vs(s.sleep, p.sleep, dur, false) : '–')}
    ${row('Screen', s.screen != null ? dur(s.screen) + vs(s.screen, p.screen, dur, true) : '–')}
    ${row('Energy', s.energy != null ? r1(s.energy) + vs(s.energy * 10, p.energy != null ? p.energy * 10 : null, (x) => r1(x / 10), false) : '–')}
    ${customs().map((t) => row(esc(t.name), esc(other(t, days)))).join('')}
  </div>`;
  const d28 = range(end, 28), series = (t) => d28.map((d) => num(t, val(t, d))), tw = toMin(st.wake);
  h += `<div class="label">Tasks done <span class="meta">4 weeks</span></div>` + chart(d28.map((d) => (d > today() ? null : doneOn(d))), { fmt: String, bars: true, zero: true });
  h += `<div class="label">Wake time</div>` + chart(series(tr('wake')), { fmt: clock, band: tw != null ? [tw - st.driftMin, tw + st.driftMin] : null });
  h += `<div class="label">Screen time</div>` + chart(series(tr('screen')), { fmt: dur, zero: true, line: st.screenGoal });
  h += `<div class="label">Energy</div>` + chart(series(tr('energy')), { fmt: String, lo: 1, hi: 10 });
  h += `<div class="label">Deep work</div>` + chart(d28.map((d) => (S.days[d]?.off ? null : deep(d).min)), { fmt: dur, bars: true, line: st.ceiling, zero: true });
  for (const t of customs().filter((t) => !['yesno', 'choice'].includes(t.type) && !BUILTIN_IDS.includes(t.id))) {
    h += `<div class="label">${esc(t.name)}</div>` + chart(series(t), { fmt: t.type === 'time' ? clock : t.type === 'duration' ? dur : String, lo: t.type === 'scale' ? 1 : undefined, hi: t.type === 'scale' ? 10 : undefined });
  }
  h += `<div class="label">For Claude</div><div class="btns"><button class="btn" data-a="copy" data-n="7">Copy 7 days</button><button class="btn" data-a="copy" data-n="14">Copy 14 days</button></div>`;
  return h;
}

function chart(vals, o) {
  const pts = vals.map((v, i) => [i, v]).filter((p) => p[1] != null);
  if (pts.length < 2) return '<p class="empty">A line appears after 2 check-ins.</p>';
  const W = 340, H = 96, Lp = 4, R = 44, T = 8, B = 8;
  let lo = o.lo ?? Math.min(...pts.map((p) => p[1])), hi = o.hi ?? Math.max(...pts.map((p) => p[1]));
  if (o.band) { lo = Math.min(lo, o.band[0]); hi = Math.max(hi, o.band[1]); }
  if (o.line != null) hi = Math.max(hi, o.line);
  if (o.zero) lo = 0;
  if (hi === lo) hi = lo + 1;
  const x = (i) => Lp + (i * (W - Lp - R)) / (vals.length - 1), y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  let g = '';
  if (o.band) g += `<rect class="band" x="${Lp}" width="${W - Lp - R}" y="${y(o.band[1]).toFixed(1)}" height="${(y(o.band[0]) - y(o.band[1])).toFixed(1)}"/>`;
  if (o.bars) {
    const bw = Math.max(2, (W - Lp - R) / vals.length - 3);
    g += pts.map(([i, v]) => `<rect class="${v > o.line ? 'over' : 'bar'}" x="${(x(i) - bw / 2).toFixed(1)}" width="${bw.toFixed(1)}" y="${y(v).toFixed(1)}" height="${(y(lo) - y(v)).toFixed(1)}" rx="1"/>`).join('');
  } else {
    let path = '', pen = false;
    vals.forEach((v, i) => { if (v == null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    g += `<path class="ln" d="${path}"/>`;
  }
  if (o.line != null) g += `<line class="ref" x1="${Lp}" x2="${W - R}" y1="${y(o.line).toFixed(1)}" y2="${y(o.line).toFixed(1)}"/>`;
  const [li, lv] = pts[pts.length - 1];
  g += `<circle class="dot" cx="${x(li).toFixed(1)}" cy="${y(lv).toFixed(1)}" r="3"/><text class="ax" x="${W - R + 6}" y="${(y(lv) + 4).toFixed(1)}">${esc(o.fmt(lv))}</text>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${g}</svg>`;
}

// ================================================================ Setup
function setupView() {
  const set = (label, key) => `<button class="row" data-a="swheel" data-s="${key}"><span>${label}</span>
    <span class="val ${st[key] === '' ? 'blank' : ''}">${esc(SETTING_WHEELS[key].show(st[key]))}</span></button>`;
  let h = `<div class="label">Targets</div><div class="card">
    ${set('Wake time', 'wake')}${set('Bedtime', 'bed')}${set('Screen time goal', 'screenGoal')}
    <label class="row"><span>Off day</span><select class="in" data-s="offDay"><option value="">None</option>${WEEK.map(([n, l]) => `<option value="${n}" ${String(st.offDay) === String(n) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${set('Deep work ceiling', 'ceiling')}</div>`;

  h += `<div class="label">Daily routine <span class="meta">repeats on the days you pick</span></div><div class="card">${S.blocks.map((b) => `<div class="row list">
      <button class="tt" data-a="rblock" data-id="${b.id}">${esc(b.title)}<small>${b.time ? `${b.time} · ${dur(L(b))}` : 'anytime'}${b.deep ? ' · deep' : ''} · ${b.days.length === 7 ? 'every day' : WEEK.filter(([n]) => b.days.includes(n)).map(([, l]) => l).join(' ') || 'no days'}${b.remind ? ' · 🔔' : ''}</small></button></div>`).join('')}
    <button class="addrow" data-a="rblock">+ Add to routine</button></div>`;

  h += `<div class="label">Trackers</div><div class="card">${S.trackers.map((t, i) => `<div class="row list ${t.paused ? 'paused' : ''}">
      <button class="tt" data-a="tracker" data-id="${t.id}">${esc(t.name)}<small>${TYPES[t.type]} · ${ANCHORS.includes(t.id) ? 'top of Today' : t.when}${t.paused ? ' · paused' : ''}</small></button>
      <button class="mv" data-a="up" data-l="trackers" data-id="${t.id}" ${i ? '' : 'disabled'} aria-label="Move up">↑</button></div>`).join('')}
    <button class="addrow" data-a="tracker">+ Add tracker</button></div>`;

  h += `<div class="label">Reminders</div><div class="card">
    <div class="row"><span>${st.remind ? 'On' : 'Off'}<small>Morning check-in 30 min after wake time · blocks with 🔔 · screens off 1h before bed</small></span>
    ${st.remind ? '<button class="mini" data-a="ptest">Test</button><button class="mini" data-a="poff">Turn off</button>' : '<button class="mini" data-a="pon">Turn on</button>'}</div></div>`;

  h += `<details class="label-d"><summary>Warning thresholds</summary><div class="card">
    ${set('Wake drift', 'driftMin')}${set('…on days out of 7', 'driftDays')}${set('Screen rising (days)', 'riseDays')}${set('Restart after missed days', 'missDays')}</div></details>`;

  h += `<div class="label">Notion</div><div class="card">
    <label class="row"><span>Passcode</span><input class="in" type="password" data-s="passcode" value="${esc(st.passcode)}" autocomplete="off"></label>
    <div class="row"><span class="${S.sync.err ? 'bad' : 'faint'}">${esc(syncText())}</span><button class="mini" data-a="sync">Sync now</button></div></div>`;

  h += `<div class="label">Daily lesson and brief</div><div class="card"><div class="row"><span class="faint">${S.extras.setup ? 'Connected. They show at the top of Today.' : 'Not set up yet.'}</span><button class="mini" data-a="xload">Check now</button></div></div>`;

  h += `<div class="label">Backup</div><p class="empty">Notion keeps your days and tasks. This file also keeps trackers, blocks and settings.</p>
    <div class="btns"><button class="btn" data-a="backup">Save backup</button><button class="btn" data-a="restore">Load backup</button></div>`;
  return h;
}

// ================================================================ sheets
const sheet = $('#sheet');
function openSheet(html, onSave, onDelete, delLabel = 'Delete') {
  sheet.innerHTML = `<div class="scrim" data-a="x"></div><form class="panel">${html}<div class="btns end">${onDelete ? `<button type="button" class="btn danger" data-a="del">${delLabel}</button><span style="flex:1"></span>` : ''}<button type="button" class="btn ghost" data-a="x">Cancel</button><button class="btn primary">Save</button></div></form>`;
  sheet.hidden = false;
  const form = $('form', sheet);
  form.onsubmit = (e) => { e.preventDefault(); const err = onSave(form.elements, form); if (err) toast(err); else { closeSheet(); render(); } };
  sheet.onclick = (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'x') closeSheet();
    if (a.dataset.a === 'del') {
      if (a.dataset.armed) { onDelete(); closeSheet(); render(); }
      else { a.dataset.armed = '1'; a.textContent = 'Tap again'; }
    }
    if (a.dataset.a === 'opt') a.parentNode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === a));
    if (a.dataset.a === 'tog') a.parentNode.querySelectorAll('input').forEach(() => {});
  };
}
const closeSheet = () => { sheet.hidden = true; sheet.innerHTML = ''; };
const segPick = (form, name) => { const b = form.querySelector(`[data-name="${name}"] .on`); return b ? b.dataset.v : null; };
const lenSeg = (len) => `<div class="field">Length<div class="seg" data-name="len">${LENS.map((m) => `<button type="button" data-a="opt" data-v="${m}" class="${(len || 60) === m ? 'on' : ''}">${dur(m)}</button>`).join('')}</div></div>`;
const timeField = (t) => `<label class="field">Start<input class="in" type="time" name="time" value="${esc(t || '')}"><small>Leave empty for “anytime”</small></label>`;

// a repeating block's version for one day
function editBlock(kind, id) {
  const it = blocksOf(viewD).find((x) => x.id === id);
  if (!it) return;
  openSheet(`<input class="big" name="title" value="${esc(it.title)}" readonly>
    <p class="empty">Daily routine — changes here are for this day only. Edit it in Setup to change every day.</p>
    ${timeField(it.time)}${lenSeg(it.len)}`,
  (f, form) => {
    const len = Number(segPick(form, 'len') || 60), time = f.time.value || null;
    setItem(viewD, it, { time, len });
    if (time) { const list = timed(blocksOf(viewD)); ripple(viewD, list, list.findIndex((x) => x.id === id)); }
    commit();
  }, () => { setItem(viewD, it, { skip: true }); commit(); }, 'Skip today');
}

// one task
function editTask(id) {
  const t = S.tasks[id];
  if (!t) return;
  const when = t.date === today() ? 'today' : t.date === addDays(today(), 1) ? 'tomorrow' : !t.date ? 'inbox' : 'keep';
  const opts = [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['inbox', 'Inbox']];
  if (when === 'keep') opts.unshift(['keep', short(t.date)]);
  openSheet(`<input class="big" name="title" value="${esc(t.title)}" maxlength="300">
    <div class="field">Day<div class="seg" data-name="when">${opts.map(([v, l]) => `<button type="button" data-a="opt" data-v="${v}" class="${when === v ? 'on' : ''}">${esc(l)}</button>`).join('')}</div></div>
    <label class="check"><input type="checkbox" name="top" ${t.top ? 'checked' : ''}> One of the top 3</label>
    <label class="check"><input type="checkbox" name="deep" ${t.deep ? 'checked' : ''}> Deep work</label>
    ${lenSeg(t.len)}
    ${timeField(t.time)}
    <label class="check"><input type="checkbox" name="remind" ${t.remind ? 'checked' : ''}> Remind me at the start time 🔔</label>
    ${t.created ? `<p class="empty">Added ${esc(short(dkey(new Date(t.created))))}${t.carried ? ` · moved ${t.carried}×` : ''}${t.doneAt ? ` · done ${esc(short(dkey(new Date(t.doneAt))))}` : ''}</p>` : ''}`,
  (f, form) => {
    const title = f.title.value.trim();
    if (!title) return 'Give it a name';
    const pick = segPick(form, 'when'), oldDate = t.date;
    const date = pick === 'today' ? today() : pick === 'tomorrow' ? addDays(today(), 1) : pick === 'inbox' ? null : t.date;
    moveTask(id, date);
    Object.assign(t, { title, time: f.time.value || null, len: Number(segPick(form, 'len') || 60), deep: f.deep.checked, remind: f.remind.checked && !!f.time.value });
    if (f.top.checked && !t.top) { if (!t.date) toast('Inbox tasks can’t be top 3'); else if (topCount(t.date) >= 3) toast('Top 3 is full'); else t.top = true; }
    if (!f.top.checked) t.top = false;
    markTask(id); deepChanged(oldDate); deepChanged(t.date);
    commit();
  }, () => { if (t.nid) { t.del = true; markTask(id); } else { delete S.tasks[id]; delete S.outbox['t:' + id]; } deepChanged(t.date); commit(); });
}

// a repeating block's template (Setup)
function editRepeat(id) {
  const b = id ? S.blocks.find((x) => x.id === id) : null;
  const cur = b || { title: '', time: null, len: 60, deep: false, remind: false, days: [0, 1, 2, 3, 4, 5, 6] };
  openSheet(`<input class="big" name="title" value="${esc(cur.title)}" placeholder="e.g. Walk + push-ups" maxlength="120">
    ${timeField(cur.time)}${lenSeg(cur.len)}
    <div class="field">Days<div class="seg multi">${WEEK.map(([n, l]) => `<label><input type="checkbox" name="day" value="${n}" ${cur.days.includes(n) ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
    <label class="check"><input type="checkbox" name="deep" ${cur.deep ? 'checked' : ''}> Deep work</label>
    <label class="check"><input type="checkbox" name="remind" ${cur.remind ? 'checked' : ''}> Remind me at the start 🔔</label>`,
  (f, form) => {
    const title = f.title.value.trim();
    if (!title) return 'Give it a name';
    const data = { title, time: f.time.value || null, len: Number(segPick(form, 'len') || 60), deep: f.deep.checked, remind: f.remind.checked, days: [...form.querySelectorAll('[name=day]:checked')].map((i) => Number(i.value)) };
    if (b) Object.assign(b, data); else S.blocks.push({ id: uid(), ...data });
    commit();
  }, b ? () => { S.blocks = S.blocks.filter((x) => x !== b); commit(); } : null);
}

// ---------- Apple-style scroll wheels ----------
const ITEM = 40; // must match .wi height in CSS
const nums = (a, b, step = 1) => { const r = []; for (let x = a; x <= b; x += step) r.push(x); return r; };
const nearest = (list, v) => list.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(list[best] - v) ? i : best), 0);
function timeCols(v) {
  const m = toMin(v) ?? 420;
  return [{ values: nums(0, 23), labels: nums(0, 23).map(pad), index: Math.floor(m / 60) },
    { values: nums(0, 59), labels: nums(0, 59).map(pad), index: m % 60, before: ':' }];
}
function durCols(m) {
  m = m ?? 120;
  return [{ values: nums(0, 16), labels: nums(0, 16).map(String), index: Math.min(16, Math.floor(m / 60)), after: 'h' },
    { values: nums(0, 59), labels: nums(0, 59).map(String), index: m % 60, after: 'min' }];
}
function openWheel(title, cols, onDone, onClear) {
  sheet.innerHTML = `<div class="scrim" data-a="x"></div><div class="panel wpanel">
    <div class="whead"><button type="button" class="wbtn" data-a="x">Cancel</button><b>${esc(title)}</b><button type="button" class="wbtn strong" data-a="ok">Done</button></div>
    <div class="wheels"><div class="wband"></div>${cols.map((c, i) => `${c.before ? `<span class="wsep">${c.before}</span>` : ''}
      <div class="wheel ${cols.length === 1 ? 'wide' : ''}" data-i="${i}">${c.labels.map((l, j) => `<div class="wi" data-j="${j}">${esc(l)}</div>`).join('')}</div>
      ${c.after ? `<span class="wsep small">${c.after}</span>` : ''}`).join('')}</div>
    ${onClear ? '<button type="button" class="wclear" data-a="clear">Clear</button>' : ''}</div>`;
  sheet.hidden = false;
  const wheels = [...sheet.querySelectorAll('.wheel')];
  wheels.forEach((w, i) => {
    w.scrollTop = cols[i].index * ITEM;
    const mark = () => { const j = Math.round(w.scrollTop / ITEM); w.querySelectorAll('.wi').forEach((el, k) => el.classList.toggle('sel', k === j)); };
    w.addEventListener('scroll', mark, { passive: true });
    mark();
  });
  sheet.onclick = (e) => {
    const item = e.target.closest('.wi');
    if (item) { item.parentNode.scrollTo({ top: Number(item.dataset.j) * ITEM, behavior: 'smooth' }); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'ok') {
      const picked = wheels.map((w, i) => cols[i].values[Math.max(0, Math.min(cols[i].values.length - 1, Math.round(w.scrollTop / ITEM)))]);
      closeSheet(); onDone(picked); render();
    } else if (a.dataset.a === 'clear') { closeSheet(); onClear(); render(); }
    else if (a.dataset.a === 'x') closeSheet();
  };
}
const SETTING_WHEELS = {
  wake: { title: 'Wake time', time: '07:00', show: (v) => v || 'Set' },
  bed: { title: 'Bedtime', time: '22:30', show: (v) => v || 'Set' },
  screenGoal: { title: 'Screen time goal', values: nums(15, 240, 15), label: dur, show: dur },
  ceiling: { title: 'Deep work ceiling', values: nums(60, 480, 30), label: dur, show: dur },
  driftMin: { title: 'Wake drift', values: [15, 30, 45, 60, 75, 90, 120], label: (m) => `${m} min`, show: (m) => `${m} min` },
  driftDays: { title: 'Days out of 7', values: nums(1, 7), label: String, show: String },
  riseDays: { title: 'Screen rising', values: nums(2, 10), label: (d) => `${d} days`, show: (d) => `${d} days` },
  missDays: { title: 'Missed days', values: nums(1, 7), label: (d) => `${d} days`, show: (d) => `${d} days` },
};
function trackerWheel(t) {
  const v = val(t, vday(t, viewD)), clear = v != null ? () => setVal(t, viewD, undefined) : null;
  if (t.type === 'time') {
    const near = viewD === today() && t.id === 'wake' ? clock(nowMin()) : null; // waking up now? start the wheel at the current time
    const start = v || (t.id === 'wake' ? (near && st.wake && Math.abs(off(nowMin(), toMin(st.wake))) < 180 ? near : st.wake || '07:00') : t.id === 'bed' ? st.bed || '22:30' : '12:00');
    openWheel(t.name, timeCols(start), ([h, m]) => setVal(t, viewD, `${pad(h)}:${pad(m)}`), clear);
  } else openWheel(t.name, durCols(v), ([h, m]) => setVal(t, viewD, h * 60 + m), clear);
}
function settingWheel(k) {
  const w = SETTING_WHEELS[k];
  const after = () => { save(); S.sync.remHash = null; queueSync(); };
  if (w.time) return openWheel(w.title, timeCols(st[k] || w.time), ([h, m]) => { st[k] = `${pad(h)}:${pad(m)}`; after(); }, st[k] ? () => { st[k] = ''; after(); } : null);
  openWheel(w.title, [{ values: w.values, labels: w.values.map(w.label), index: nearest(w.values, st[k]) }], ([x]) => { st[k] = x; after(); });
}

function editTracker(id) {
  const t = id ? tr(id) : null, cur = t || { type: 'number', when: 'evening', options: [] };
  const used = t && Object.values(S.days).some((d) => d.v[t.id] !== undefined);
  const locked = used || (t && BUILTIN_IDS.includes(t.id));
  openSheet(`<input class="big" name="name" value="${esc(cur.name || '')}" placeholder="Tracker name" maxlength="60">
    <label class="field">Type<select class="in" name="type" ${locked ? 'disabled' : ''}>${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${cur.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Choices <small>for “Pick one”, comma separated</small><input class="in" name="options" value="${esc((cur.options || []).join(', '))}"></label>
    <div class="field">When<div class="seg" data-name="when">${['morning', 'evening'].map((w) => `<button type="button" data-a="opt" data-v="${w}" class="${cur.when === w ? 'on' : ''}">${w[0].toUpperCase() + w.slice(1)}</button>`).join('')}</div></div>
    ${t ? `<label class="check"><input type="checkbox" name="paused" ${t.paused ? 'checked' : ''}> Paused (hidden, history kept)</label>` : ''}`,
  (f, form) => {
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!name) return 'Give the tracker a name';
    if (/^(date|off day|deep work \(min\)|deep blocks|day|notes)$/i.test(name)) return 'That name is used by the app';
    if (S.trackers.some((x) => x !== t && x.name.toLowerCase() === name.toLowerCase())) return 'Another tracker has that name';
    const type = locked ? t.type : f.type.value;
    const options = [...new Set(f.options.value.split(',').map((s) => s.trim()).filter(Boolean))];
    if (type === 'choice' && !options.length) return 'Add at least one choice';
    const data = { name, type, options, when: segPick(form, 'when') || 'evening', paused: f.paused ? f.paused.checked : false };
    if (t) Object.assign(t, data); else S.trackers.push({ id: uid(), ...data });
    commit();
  }, t && !used && !BUILTIN_IDS.includes(t.id) ? () => { S.trackers = S.trackers.filter((x) => x !== t); commit(); } : null);
}

// ================================================================ events
view.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.t) { const t = tr(el.dataset.t), v = el.value.replace(',', '.').trim(); setVal(t, viewD, v === '' ? undefined : Number(v)); dirtyView = true; }
  if (el.dataset.s) { st[el.dataset.s] = el.value.trim(); save(); }
});
view.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.s === 'offDay') { st.offDay = el.value; save(); }
  if (el.dataset.s === 'passcode') { S.sync.err = null; syncNow(); }
});
view.addEventListener('focusout', () => setTimeout(() => { if (dirtyView && !isField(document.activeElement)) render(); }, 0));

view.addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  const id = b.dataset.id;
  switch (b.dataset.a) {
    case 'prev': viewD = addDays(viewD, -1); break;
    case 'next': viewD = addDays(viewD, 1); break;
    case 'now': viewD = today(); break;
    case 'open': opened[b.dataset.k + viewD] = 1; break;
    case 'close': delete opened[b.dataset.k + viewD]; break;
    case 'pick': { const t = tr(b.dataset.t), v = JSON.parse(b.dataset.v); setVal(t, viewD, val(t, vday(t, viewD)) === v ? undefined : v); break; }
    case 'off': { const d = getDay(viewD); d.off = !d.off; markDay(viewD); commit(); break; }
    case 'tick': {
      if (b.dataset.k === 't') setDone(id, !S.tasks[id].done);
      else { const m = (S.done[viewD] ||= {}); if (m[id]) delete m[id]; else m[id] = 1; if (S.blocks.find((x) => x.id === id)?.deep) deepChanged(viewD); }
      commit(); break;
    }
    case 'plus': extend(viewD, id, 15); break;
    case 'unnote': { const n = S.days[viewD]?.notes; if (n) { n.splice(Number(b.dataset.i), 1); markDay(viewD); commit(); } break; }
    case 'bedit': return editBlock(b.dataset.k, id);
    case 'tedit': return editTask(id);
    case 'star': {
      const t = S.tasks[id];
      if (!t.top && topCount(t.date) >= 3) { toast('Top 3 is full. Unstar one first.'); return; }
      t.top = !t.top; markTask(id); commit(); break;
    }
    case 'totoday': moveTask(id, today()); commit(); toast('Moved to today'); break;
    case 'showdone': opened['done' + viewD] = !opened['done' + viewD]; break;
    case 'inbox': opened.inbox = !opened.inbox; break;
    case 'extra': opened[b.dataset.k] = !opened[b.dataset.k]; break;
    case 'rblock': return editRepeat(id);
    case 'wheel': return trackerWheel(tr(b.dataset.t));
    case 'swheel': return settingWheel(b.dataset.s);
    case 'tracker': return editTracker(id);
    case 'up': { const l = S[b.dataset.l], i = l.findIndex((x) => x.id === id); if (i > 0) [l[i - 1], l[i]] = [l[i], l[i - 1]]; save(); break; }
    case 'wprev': weekOff++; break;
    case 'wnext': weekOff = Math.max(0, weekOff - 1); break;
    case 'copy': copy(exportText(Number(b.dataset.n))); return;
    case 'sync': S.sync.err = null; syncNow(); break;
    case 'xload': loadExtras(true).then(() => toast(S.extras.setup ? 'Lesson and brief checked' : 'Not set up yet')); return;
    case 'pon': pushOn(); return;
    case 'poff': pushOff(); return;
    case 'ptest': pushTest(); return;
    case 'backup': backup(); return;
    case 'restore': $('#file').click(); return;
    default: return;
  }
  render();
});

// add a task (to the day you're looking at, or to the inbox)
view.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.dataset.f;
  if (f !== 'task' && f !== 'inbox') return;
  const title = e.target.elements.title.value.trim();
  if (!title) return;
  newTask(title, f === 'inbox' ? null : viewD);
  render();
  $(`[data-f=${f}] input`)?.focus();
});

// notes bar (fixed at the bottom of Today)
$('#notebar').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.elements.note, text = input.value.trim();
  if (!text) return;
  const day = getDay(viewD);
  (day.notes ||= []).push({ t: clock(nowMin()), text });
  markDay(viewD); commit();
  input.value = ''; input.blur();
  render();
});

$('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  if (b.dataset.tab === 'today' && tab === 'today') viewD = today();
  tab = b.dataset.tab; render(); scrollTo(0, 0);
});
$('#status').addEventListener('click', () => { if (S.sync.err) toast(S.sync.err); S.sync.err = null; syncNow(); });

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
  toast('Copied — paste it into Claude');
}
async function backup() {
  const data = JSON.parse(JSON.stringify(S)); data.settings.passcode = '';
  const name = `monk-backup-${today()}.json`, text = JSON.stringify(data);
  try {
    const file = new File([text], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text])), download: name });
  a.click();
}
$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!d.trackers || !d.days) throw new Error();
    const pass = st.passcode;
    S = upgrade(d); Object.assign(st, S.settings, { passcode: pass }); S.settings = st;
    save(); render(); toast('Backup loaded');
  } catch { toast('That is not a Monk backup file'); }
});

window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (seenDay !== today()) { seenDay = today(); viewD = seenDay; weekOff = 0; rollOver(); }
  refresh(); syncNow(); checkPush(); loadExtras();
});
window.addEventListener('online', () => syncNow());
window.addEventListener('offline', status);

// ================================================================ reminders (push)
function reminderList() {
  const out = [], now = Date.now();
  for (let i = 0; i < 7; i++) {
    const d = addDays(today(), i);
    const at = (m) => { const x = parse(d); x.setHours(0, m, 0, 0); return x.getTime(); };
    if (st.wake) out.push({ id: d + ':w', at: at(toMin(st.wake) + 30), title: 'Morning check-in', body: 'Bedtime, wake time and yesterday’s screen time.' });
    for (const it of items(d)) if (it.time && it.remind && !it.done) out.push({ id: `${d}:${it.id}`, at: at(toMin(it.time)), title: `Now: ${it.title}`, body: `${it.time}–${clock(toMin(it.time) + L(it))}${it.deep ? ' · deep work' : ''}` });
    if (st.bed) out.push({ id: d + ':s', at: at(toMin(st.bed) - 60), title: 'Screens off', body: `Bed at ${st.bed}. Phones out of the bedroom.` });
  }
  return out.filter((r) => r.at > now).sort((a, b) => a.at - b.at).slice(0, 80);
}
const b64bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function api(path, body) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch(path, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-passcode': st.passcode }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ error: `Server error ${res.status}` }));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  } finally { clearTimeout(t); }
}
async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(VAPID) }));
  if (sub.endpoint !== S.sync.subEnd) { await api('/api/push', { sub: sub.toJSON() }); S.sync.subEnd = sub.endpoint; save(); }
}
async function pushOn() {
  if (!st.passcode) return toast('Enter your Notion passcode first');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast('Open Monk from the Home Screen icon (iOS 16.4+)');
  try {
    if ((await Notification.requestPermission()) !== 'granted') return toast('Notifications are blocked in iPhone Settings › Monk');
    await subscribe();
    st.remind = true; S.sync.remHash = null; save(); render(); syncNow(); toast('Reminders on');
  } catch (e) { toast('Could not turn on: ' + e.message); }
}
async function pushOff() {
  try { await api('/api/push', { off: true }); const reg = await navigator.serviceWorker.ready; (await reg.pushManager.getSubscription())?.unsubscribe(); } catch (e) { /* ignore */ }
  st.remind = false; S.sync.subEnd = null; save(); render(); toast('Reminders off');
}
async function pushTest() {
  try { const r = await api('/api/push', { test: true }); toast(r.ok ? 'Sent — it should arrive in a few seconds' : 'Could not send: ' + (r.error || 'unknown')); }
  catch (e) { toast('Could not send: ' + e.message); }
}
// keep the server's copy of the subscription fresh (iOS can replace it)
function checkPush() { if (st.remind && st.passcode && navigator.onLine && 'PushManager' in window && Notification.permission === 'granted') subscribe().catch(() => {}); }

// ================================================================ sync
let syncing = false, again = false, timer = null;
const pending = () => Object.keys(S.outbox).length;
const queueSync = () => { clearTimeout(timer); timer = setTimeout(syncNow, 3000); status(); };
function syncText() {
  const n = pending();
  if (!st.passcode) return 'Not connected';
  if (syncing) return 'Syncing…';
  if (!navigator.onLine) return n ? `Offline · ${n} waiting` : 'Offline';
  if (S.sync.err) return S.sync.err;
  if (n) return `${n} waiting`;
  return S.sync.ok ? 'Synced ' + new Date(S.sync.ok).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Not synced yet';
}
function status() {
  const el = $('#status'), n = pending();
  const showIt = st.passcode && (syncing || S.sync.err || n);
  el.textContent = showIt ? (S.sync.err ? 'Sync problem' : syncText()) : '';
  el.className = S.sync.err ? 'bad' : '';
}
const notesText = (d) => (S.days[d]?.notes || []).map((n) => `${n.t} ${n.text}`).join('\n');
const notesParse = (s) => String(s || '').split('\n').map((l) => l.match(/^(\d\d:\d\d) (.*)$/)).filter(Boolean).map((m) => ({ t: m[1], text: m[2] }));

async function syncNow() {
  if (!st.passcode || !navigator.onLine) return status();
  if (syncing) { again = true; return; }
  syncing = true; status();
  const failed = new Set();
  let firstErr = null;
  try {
    const since = S.sync.since ? new Date(Date.parse(S.sync.since) - 120000).toISOString() : null;
    let logCursor = null, taskCursor = null, now = null;
    let rem = null, remHash = null;
    if (st.remind) { rem = reminderList(); remHash = JSON.stringify(rem.map((r) => [r.id, r.at, r.title])); if (remHash === S.sync.remHash) rem = null; }
    for (let round = 0; round < 40; round++) {
      const keys = Object.keys(S.outbox).filter((k) => !failed.has(k));
      const dk = keys.filter((k) => k[0] === 'd').slice(0, 8), tk = keys.filter((k) => k[0] === 't').slice(0, 12);
      const sent = {};
      const days = dk.map((k) => { const date = k.slice(2), d = getDay(date), dw = deep(date); sent[k] = d.at; return { date, nid: d.nid, v: d.v, off: d.off, notes: notesText(date), deepMin: dw.min, deepBlocks: dw.blocks }; });
      const tasks = tk.filter((k) => S.tasks[k.slice(2)]).map((k) => { const id = k.slice(2), t = S.tasks[id]; sent[k] = t.at; return { id, nid: t.nid, title: t.title, date: t.date, time: t.time, len: t.len, deep: t.deep, done: t.done, del: t.del, top: !!t.top, doneAt: t.doneAt || null, first: t.first || null, carried: t.carried || 0 }; });
      tk.forEach((k) => { if (!S.tasks[k.slice(2)]) delete S.outbox[k]; });

      const r = await api('/api/sync', { since, today: today(), logCursor, taskCursor, days, tasks, reminders: round === 0 ? rem : null,
        trackers: S.trackers.map((t) => ({ id: t.id, name: t.name, type: t.type, options: t.options || [], pid: t.pid || null })) });
      now = now || r.now;
      if (round === 0 && rem) S.sync.remHash = remHash;
      for (const t of S.trackers) if (r.pids[t.id]) t.pid = r.pids[t.id];

      for (const [date, nid] of Object.entries(r.ack.days)) { const d = S.days[date]; d.nid = nid; if (d.at === sent['d:' + date]) delete S.outbox['d:' + date]; }
      for (const [id, nid] of Object.entries(r.ack.tasks)) {
        const t = S.tasks[id]; if (!t) continue;
        if (nid === 'gone') { delete S.tasks[id]; delete S.outbox['t:' + id]; continue; }
        t.nid = nid; if (t.at === sent['t:' + id]) delete S.outbox['t:' + id];
      }
      for (const [k, msg] of Object.entries(r.failed)) { failed.add(k); firstErr = firstErr || msg; }

      for (const x of r.days) {
        if (S.outbox['d:' + x.date]) { getDay(x.date).nid ||= x.nid; continue; }
        const cur = S.days[x.date], keep = {};
        if (cur) for (const [k, v] of Object.entries(cur.v)) if (!tr(k)?.pid) keep[k] = v;
        S.days[x.date] = { v: { ...keep, ...x.v }, off: x.off, notes: notesParse(x.notes), nid: x.nid, at: x.at };
      }
      for (const x of r.tasks) {
        const id = (x.appId && S.tasks[x.appId] && x.appId) || Object.keys(S.tasks).find((k) => S.tasks[k].nid === x.nid) || x.appId || 'n' + x.nid.replace(/-/g, '');
        if (S.outbox['t:' + id]) { S.tasks[id].nid ||= x.nid; continue; }
        const old = S.tasks[id] || {};
        S.tasks[id] = { ...old, title: x.title, date: x.date, time: x.time, len: x.len, deep: x.deep, done: x.done, top: x.top, carried: x.carried || 0,
          first: x.first || old.first || x.date, created: old.created || x.created || x.at, doneAt: x.done ? x.doneAt || old.doneAt || x.at : null, nid: x.nid, at: x.at };
      }
      if (r.live) {
        const alive = new Set(r.live.ids);
        for (const [id, t] of Object.entries(S.tasks)) if (t.nid && !S.outbox['t:' + id] && (!t.date || t.date >= r.live.from) && !alive.has(t.nid)) delete S.tasks[id];
      }
      save();
      logCursor = r.logCursor; taskCursor = r.taskCursor;
      if (!logCursor && !taskCursor && !Object.keys(S.outbox).some((k) => !failed.has(k))) break;
    }
    S.sync.since = now;
    S.sync.ok = Date.now();
    S.sync.err = firstErr ? 'Some changes were refused: ' + firstErr : null;
  } catch (e) {
    S.sync.err = e.name === 'AbortError' ? 'Connection too slow' : e.name === 'TypeError' ? 'Could not reach the server' : e.message;
  } finally {
    syncing = false; save(); rollOver(); refresh();
  }
  if (again) { again = false; setTimeout(syncNow, 500); }
}

// ---------- daily lesson + news brief (read from Notion, at most every 30 min) ----------
async function loadExtras(force) {
  if (!st.passcode || !navigator.onLine) return;
  if (!force && Date.now() - (S.extras.at || 0) < 30 * 60000) return;
  try {
    const r = await api('/api/extras', {});
    S.extras = { at: Date.now(), lesson: r.lesson || null, brief: r.brief || null, setup: !!r.setup };
    save(); refresh();
  } catch (e) { /* try again next open */ }
}

// ================================================================ start
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
rollOver();
render();
syncNow();
checkPush();
loadExtras();
