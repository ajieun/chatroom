// UI 回归测试：加载真实 index.html + style.css + app.js（jsdom），
// 重点覆盖：加入后弹窗必须真正隐藏、刷新后凭记录自动进入、改名、多房间切换。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const catalog = require('../rooms');

const PUBLIC = path.join(__dirname, '..', 'public');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const baseHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
  .replace(/<link rel="stylesheet" href="\/style\.css[^"]*">/, `<style>${css}</style>`);
const appJs = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');

function makePage(storage = {}, cookies = {}) {
  const handlers = {};
  const emitted = [];
  const socket = {
    connected: true,
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); return socket; },
    emit(event, payload, ack) {
      emitted.push({ event, payload });
      if (event !== 'join') return;
      const room = catalog.ROOMS.find(r => r.id === payload.room || r.name === payload.room) || catalog.ROOMS[0];
      setTimeout(() => {
        if (ack) ack({ ok: true, room: room.id });
        (handlers.joined || []).forEach(fn => fn({ room: room.id, roomInfo: room, users: [{ id: 'x', name: payload.name, color: '#718b79' }], history: [] }));
      }, 5);
    }
  };
  const vc = new VirtualConsole();
  const dom = new JSDOM(baseHtml, { url: 'http://localhost:3000/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  w.io = () => socket;
  w.fetch = async url => String(url).includes('/api/rooms')
    ? { ok: true, json: async () => ({ categories: catalog.CATEGORIES, rooms: catalog.ROOMS.map(r => ({ ...r, online: 0 })) }) }
    : { ok: false, json: async () => ({}) };
  Object.entries(storage).forEach(([k, v]) => w.localStorage.setItem(k, v));
  Object.entries(cookies).forEach(([k, v]) => { w.document.cookie = `${k}=${v}; path=/; max-age=31536000`; });
  w.eval(appJs);
  return { w, emitted };
}
const display = (w, id) => w.getComputedStyle(w.document.getElementById(id)).display;
const tick = ms => new Promise(r => setTimeout(r, ms));

test('加入后弹窗隐藏，刷新后自动进入，支持改名与多房间', async () => {
  // 首访：无记录，弹窗可见；目录完整
  const page = makePage();
  const { w } = page;
  await tick(60);
  assert.notEqual(display(w, 'join-modal'), 'none', '首访应显示昵称弹窗');
  assert.equal(w.document.querySelectorAll('.room').length, 50);
  assert.equal(w.document.querySelectorAll('.room-group').length, 8);

  // 点击进入：弹窗必须计算为 display:none（此前 CSS display:grid 覆盖 hidden 的 bug）
  w.document.getElementById('name-input').value = '张静宇';
  w.document.getElementById('adult-consent').checked = true;
  w.document.getElementById('join-button').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(80);
  assert.equal(display(w, 'join-modal'), 'none', '点击进入后弹窗必须消失');
  assert.equal(w.document.getElementById('message-input').disabled, false);
  assert.equal(w.localStorage.getItem('youyou.name'), '张静宇');
  assert.match(w.document.cookie, /youyou\.name=/);

  // 刷新：同一 localStorage 下自动进入，不再弹窗
  const reloaded = makePage({ 'youyou.name': '张静宇', 'youyou.room': 'hello' });
  await tick(100);
  assert.equal(display(reloaded.w, 'join-modal'), 'none', '有记录时刷新不应弹窗');
  assert.equal(reloaded.w.document.getElementById('my-name').textContent, '张静宇');
  assert.ok(reloaded.emitted.some(e => e.event === 'join'));

  // localStorage 被禁用时，cookie 记录仍生效
  const cookieOnly = makePage({}, { 'youyou.name': '饼干', 'youyou.room': 'coffee' });
  await tick(100);
  assert.equal(display(cookieOnly.w, 'join-modal'), 'none', '仅有 cookie 也不应弹窗');
  assert.equal(cookieOnly.w.document.getElementById('my-name').textContent, '饼干');

  // 改名
  const renamePage = makePage({ 'youyou.name': '张静宇', 'youyou.room': 'hello' });
  await tick(100);
  const rw = renamePage.w;
  rw.document.getElementById('profile-button').dispatchEvent(new rw.MouseEvent('click', { bubbles: true }));
  await tick(30);
  assert.notEqual(display(rw, 'join-modal'), 'none');
  rw.document.getElementById('name-input').value = '新名字';
  rw.document.getElementById('join-button').dispatchEvent(new rw.MouseEvent('click', { bubbles: true }));
  await tick(80);
  assert.equal(display(rw, 'join-modal'), 'none');
  assert.equal(rw.localStorage.getItem('youyou.name'), '新名字');

  // 多房间切换与搜索
  const roomsPage = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await tick(100);
  const rp = roomsPage.w;
  rp.document.querySelector('[data-room-id="playlist"]').dispatchEvent(new rp.MouseEvent('click', { bubbles: true }));
  await tick(80);
  assert.equal(rp.document.getElementById('room-title').textContent, '歌单交换');
  assert.equal(display(rp, 'join-modal'), 'none');
  rp.document.getElementById('room-search').value = '咖啡';
  rp.document.getElementById('room-search').dispatchEvent(new rp.Event('input', { bubbles: true }));
  await tick(10);
  assert.deepEqual([...rp.document.querySelectorAll('.room')].map(el => el.dataset.roomId), ['coffee']);
});
