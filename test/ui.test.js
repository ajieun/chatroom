// UI 回归测试：加载真实 index.html + style.css + app.js（jsdom），
// 覆盖：弹窗修复、刷新自动进入、多房间、固定布局、图片/代码/文件消息、粘贴上传。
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

function makePage(storage = {}, cookies = {}, options = {}) {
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
        fire('joined', { room: room.id, roomInfo: room, users: [{ id: 'x', name: payload.name, color: '#718b79' }], history: [] });
      }, 5);
    }
  };
  const fire = (event, data) => (handlers[event] || []).forEach(fn => fn(data));
  const vc = new VirtualConsole();
  const dom = new JSDOM(baseHtml, { url: 'http://localhost:3000/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  w.io = () => socket;
  w.fetch = async (url, fetchOptions) => {
    if (String(url).includes('/api/rooms')) {
      return { ok: true, json: async () => ({ categories: catalog.CATEGORIES, rooms: catalog.ROOMS.map(r => ({ ...r, online: 0 })) }) };
    }
    if (String(url).includes('/api/upload')) {
      if (options.uploadFail) return { ok: false, status: 500, json: async () => ({ ok: false, error: '文件保存失败。' }) };
      const body = JSON.parse(fetchOptions.body);
      const isImage = String(body.data).startsWith('data:image/');
      return { ok: true, json: async () => ({ ok: true, url: isImage ? '/uploads/test-image.png' : '/uploads/test-file.txt', name: body.name, size: 128, kind: isImage ? 'image' : 'file' }) };
    }
    return { ok: false, json: async () => ({}) };
  };
  Object.entries(storage).forEach(([k, v]) => w.localStorage.setItem(k, v));
  Object.entries(cookies).forEach(([k, v]) => { w.document.cookie = `${k}=${v}; path=/; max-age=31536000`; });
  w.eval(appJs);
  return { w, emitted, fire };
}
const display = (w, id) => w.getComputedStyle(w.document.getElementById(id)).display;
const tick = ms => new Promise(r => setTimeout(r, ms));

test('弹窗、刷新、多房间与固定布局', async () => {
  const page = makePage();
  const { w } = page;
  await tick(60);
  assert.notEqual(display(w, 'join-modal'), 'none', '首访应显示昵称弹窗');
  assert.equal(w.document.querySelectorAll('.room').length, 50);
  assert.equal(w.document.querySelectorAll('.room-group').length, 8);
  assert.equal(w.getComputedStyle(w.document.body).overflow, 'hidden', '页面本身不能滚动');
  assert.equal(w.getComputedStyle(w.document.querySelector('.messages')).overflowY, 'auto', '只有消息区滚动');

  w.document.getElementById('name-input').value = '张静宇';
  w.document.getElementById('adult-consent').checked = true;
  w.document.getElementById('join-button').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(80);
  assert.equal(display(w, 'join-modal'), 'none', '点击进入后弹窗必须消失');
  assert.equal(w.document.getElementById('message-input').disabled, false);
  assert.match(w.document.cookie, /youyou\.name=/);

  const reloaded = makePage({ 'youyou.name': '张静宇', 'youyou.room': 'hello' });
  await tick(100);
  assert.equal(display(reloaded.w, 'join-modal'), 'none');
  assert.equal(reloaded.w.document.getElementById('my-name').textContent, '张静宇');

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

test('图片、代码、文件消息渲染与粘贴上传', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await tick(100);
  const { w, emitted, fire } = page;
  const base = { room: 'hello', user: { id: 'u', name: '海盐', color: '#718b79' }, time: new Date().toISOString() };

  fire('chat', { ...base, type: 'image', image: '/uploads/test-image.png', text: '看这张图' });
  const image = w.document.querySelector('.msg-image img');
  assert.ok(image, '应渲染图片消息');
  assert.equal(image.getAttribute('src'), '/uploads/test-image.png');
  assert.ok(w.document.querySelector('.msg-caption'), '图片说明应显示');

  fire('chat', { ...base, type: 'code', text: 'const a = 1;\nconsole.log(a);' });
  const code = w.document.querySelector('pre.msg-code code');
  assert.ok(code, '应渲染代码块');
  assert.match(code.textContent, /console\.log/);

  fire('chat', { ...base, type: 'file', file: { url: '/uploads/test-file.txt', name: 'demo.js', size: 2048 } });
  const file = w.document.querySelector('.msg-file');
  assert.ok(file, '应渲染文件消息');
  assert.match(file.textContent, /demo\.js/);

  // 消息出现后欢迎区隐藏，输入框仍在页面内（固定底部布局）
  assert.ok(w.document.querySelector('.messages-wrap').classList.contains('has-messages'));
  assert.equal(w.getComputedStyle(w.document.getElementById('welcome')).display, 'none');

  // 模拟粘贴一张图片
  const fileInput = w.document.getElementById('file-input');
  assert.ok(fileInput);
  const png = new w.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'paste.png', { type: 'image/png' });
  const paste = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => png }], getData: () => '' } });
  w.document.dispatchEvent(paste);
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 1, '粘贴后应出现附件预览');
  assert.equal(w.document.getElementById('attachment-bar').hidden, false);

  // 发送附件 → 应发出带 image 字段的消息
  w.document.getElementById('send-button').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(120);
  assert.ok(emitted.some(e => e.event === 'chat' && e.payload.image === '/uploads/test-image.png'), '应发送图片消息');
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 0, '发送后附件栏清空');
});

test('上传接口失败时小图片回退为内嵌 data URL 发送', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { uploadFail: true });
  await tick(100);
  const { w, emitted } = page;
  const png = new w.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'fallback.png', { type: 'image/png' });
  const paste = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { items: [{ kind: 'file', getAsFile: () => png }], getData: () => '' } });
  w.document.dispatchEvent(paste);
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 1, '上传失败后仍应有内嵌附件');
  w.document.getElementById('send-button').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await tick(80);
  const sent = emitted.find(e => e.event === 'chat' && e.payload.image);
  assert.ok(sent, '应发送图片消息');
  assert.match(sent.payload.image, /^data:image\/png;base64,/);
});
