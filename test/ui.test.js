// UI 回归测试：加载真实 index.html + style.css + store.js + app.js（jsdom），
// 覆盖：弹窗、刷新自动进入、多房间、固定布局、图片/代码/文件消息、粘贴上传（多种来源）、
// 复制兜底、IndexedDB 聊天缓存、1v1 私信、正在输入。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const catalog = require('../rooms');
const { createFakeIndexedDB } = require('./helpers/fake-indexeddb');

const PUBLIC = path.join(__dirname, '..', 'public');
const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
const baseHtml = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
  .replace(/<link rel="stylesheet" href="\/style\.css[^"]*">/, `<style>${css}</style>`);
const storeJs = fs.readFileSync(path.join(PUBLIC, 'store.js'), 'utf8');
const appJs = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const PEER = { id: 'p1', uid: 'peer-uid-000000000000001', name: '海盐', color: '#718b79' };
const PNG_BYTES = [137, 80, 78, 71, 13, 10, 26, 10];

function makePage(storage = {}, cookies = {}, options = {}) {
  const handlers = {};
  const emitted = [];
  let myUid = '';
  const dmIdOf = uid => [uid, myUid].sort().join('~');
  const socket = {
    connected: true,
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); return socket; },
    emit(event, payload, ack) {
      emitted.push({ event, payload });
      if (event === 'join') {
        myUid = payload.uid;
        const room = catalog.ROOMS.find(r => r.id === payload.room || r.name === payload.room) || catalog.ROOMS[0];
        setTimeout(() => {
          if (ack) ack({ ok: true, room: room.id });
          fire('joined', {
            room: room.id, roomInfo: room,
            you: { uid: myUid, name: payload.name, color: '#718b79' },
            users: [{ id: 'x', uid: myUid, name: payload.name, color: '#718b79' }],
            history: options.history || []
          });
        }, 5);
        return;
      }
      const replies = {
        'dm:open': () => ({ ok: true, dmId: dmIdOf(payload.with), partner: { ...PEER, uid: payload.with, online: true }, messages: options.dmHistory || [] }),
        'dm:list': () => ({ ok: true, dms: [] }),
        'dm:send': () => ({ ok: true, id: 'mock-id' }),
        'chat': () => (options.failChat ? { ok: false, error: '发送太频繁，请稍等片刻。' } : { ok: true, id: 'mock-id' })
      };
      setTimeout(() => { if (ack) ack(replies[event] ? replies[event]() : { ok: true }); }, 5);
    }
  };
  const fire = (event, data) => (handlers[event] || []).forEach(fn => fn(data));
  const dom = new JSDOM(baseHtml, { url: 'http://localhost:3000/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const w = dom.window;
  const indexedDB = options.indexedDB || createFakeIndexedDB();
  w.indexedDB = indexedDB;
  w.IDBKeyRange = indexedDB.IDBKeyRange;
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
  w.eval(storeJs);
  w.eval(appJs);
  return { w, emitted, fire };
}
const display = (w, id) => w.getComputedStyle(w.document.getElementById(id)).display;
const click = (w, target) => target.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const texts = w => [...w.document.querySelectorAll('.msg-text')].map(el => el.textContent);
const tick = ms => new Promise(r => setTimeout(r, ms));
// 等待页面完成启动与加入（输入框可用）或弹窗出现，避免固定等待带来的时序抖动
async function waitFor(condition, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error('waitFor timeout');
    await tick(10);
  }
}
const waitJoined = w => waitFor(() => w.document.getElementById('message-input').disabled === false);
const waitModal = w => waitFor(() => display(w, 'join-modal') !== 'none');
const pasteWith = (w, clipboardData) => {
  const paste = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: clipboardData });
  w.document.dispatchEvent(paste);
  return paste;
};
const pngFile = (w, name = 'paste.png') => new w.File([new Uint8Array(PNG_BYTES)], name, { type: 'image/png' });

test('弹窗、刷新、多房间与固定布局', async () => {
  const page = makePage();
  const { w } = page;
  await waitModal(w);
  assert.notEqual(display(w, 'join-modal'), 'none', '首访应显示昵称弹窗');
  assert.equal(w.document.querySelectorAll('.room').length, 50);
  assert.equal(w.document.querySelectorAll('.room-group').length, 8);
  assert.equal(w.getComputedStyle(w.document.body).overflow, 'hidden', '页面本身不能滚动');
  assert.equal(w.getComputedStyle(w.document.querySelector('.messages')).overflowY, 'auto', '只有消息区滚动');

  w.document.getElementById('name-input').value = '张静宇';
  w.document.getElementById('adult-consent').checked = true;
  click(w, w.document.getElementById('join-button'));
  await waitJoined(w);
  assert.equal(display(w, 'join-modal'), 'none', '点击进入后弹窗必须消失');
  assert.equal(w.document.getElementById('message-input').disabled, false);
  assert.match(w.document.cookie, /youyou\.name=/);
  const join = page.emitted.find(e => e.event === 'join');
  assert.match(join.payload.uid, /^[A-Za-z0-9_-]{16,64}$/, '加入时应携带稳定身份');
  assert.ok(join.payload.key.length >= 16, '加入时应携带身份校验 key');
  assert.equal(w.document.cookie.includes(`youyou.uid=${encodeURIComponent(join.payload.uid)}`), true, '身份写入本地存储');

  const reloaded = makePage({ 'youyou.name': '张静宇', 'youyou.room': 'hello' });
  await waitJoined(reloaded.w);
  assert.equal(display(reloaded.w, 'join-modal'), 'none');
  assert.equal(reloaded.w.document.getElementById('my-name').textContent, '张静宇');
  assert.match(reloaded.emitted.find(e => e.event === 'join').payload.uid, /^[A-Za-z0-9_-]{16,64}$/, '刷新后重新生成身份并保存');

  const roomsPage = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await waitJoined(roomsPage.w);
  const rp = roomsPage.w;
  click(rp, rp.document.querySelector('[data-room-id="playlist"]'));
  await waitFor(() => rp.document.getElementById('room-title').textContent === '歌单交换');
  assert.equal(rp.document.getElementById('room-title').textContent, '歌单交换');
  assert.equal(display(rp, 'join-modal'), 'none');
  rp.document.getElementById('room-search').value = '咖啡';
  rp.document.getElementById('room-search').dispatchEvent(new rp.Event('input', { bubbles: true }));
  await tick(10);
  assert.deepEqual([...rp.document.querySelectorAll('.room')].map(el => el.dataset.roomId), ['coffee']);
});

test('图片、代码、文件消息渲染与粘贴上传', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await waitJoined(page.w);
  const { w, emitted, fire } = page;
  const base = { room: 'hello', user: { id: 'u', name: '海盐', color: '#718b79' }, time: new Date().toISOString() };

  fire('chat', { ...base, id: 'i1', type: 'image', image: '/uploads/test-image.png', text: '看这张图' });
  const image = w.document.querySelector('.msg-image img');
  assert.ok(image, '应渲染图片消息');
  assert.equal(image.getAttribute('src'), '/uploads/test-image.png');
  assert.ok(w.document.querySelector('.msg-caption'), '图片说明应显示');

  fire('chat', { ...base, id: 'c1', type: 'code', text: 'const a = 1;\nconsole.log(a);' });
  const code = w.document.querySelector('pre.msg-code code');
  assert.ok(code, '应渲染代码块');
  assert.match(code.textContent, /console\.log/);

  fire('chat', { ...base, id: 'f1', type: 'file', file: { url: '/uploads/test-file.txt', name: 'demo.js', size: 2048 } });
  const file = w.document.querySelector('.msg-file');
  assert.ok(file, '应渲染文件消息');
  assert.match(file.textContent, /demo\.js/);

  fire('chat', { ...base, id: 'd1', type: 'text', text: '同一条消息重复推送也不应重复渲染' });
  fire('chat', { ...base, id: 'd1', type: 'text', text: '同一条消息重复推送也不应重复渲染' });
  assert.equal(texts(w).filter(t => t.includes('重复推送')).length, 1, '消息按 id 去重');

  // 消息出现后欢迎区隐藏，输入框仍在页面内（固定底部布局）
  assert.ok(w.document.querySelector('.messages-wrap').classList.contains('has-messages'));
  assert.equal(w.getComputedStyle(w.document.getElementById('welcome')).display, 'none');

  // 粘贴来源 1：clipboardData.items
  const fileInput = w.document.getElementById('file-input');
  assert.ok(fileInput);
  const pasteItems = pasteWith(w, { items: [{ kind: 'file', getAsFile: () => pngFile(w) }], files: [], getData: () => '' });
  assert.equal(pasteItems.defaultPrevented, true, '粘贴图片应阻止默认行为');
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 1, '粘贴后应出现附件预览');
  assert.equal(w.document.getElementById('attachment-bar').hidden, false);

  // 粘贴来源 2：只有 clipboardData.files
  pasteWith(w, { items: [], files: [pngFile(w, 'from-files.png')], getData: () => '' });
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 2, 'files 来源的粘贴也应识别');

  // 粘贴来源 3：富文本里内嵌的 data URL 图片（从网页/文档复制图文时常见）
  const dataUrl = `data:image/png;base64,${Buffer.from(new Uint8Array(PNG_BYTES)).toString('base64')}`;
  pasteWith(w, { items: [], files: [], getData: () => `<p>说明</p><img src="${dataUrl}">` });
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 3, 'HTML 内嵌 data URL 图片也应识别');

  // 发送全部附件 → 应发出带 image 字段的消息
  click(w, w.document.getElementById('send-button'));
  await tick(150);
  const imageMessages = emitted.filter(e => e.event === 'chat' && e.payload.image);
  assert.equal(imageMessages.length, 3, '应发送 3 条图片消息');
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 0, '发送后附件栏清空');
  assert.equal(w.document.getElementById('send-button').disabled, false, '发送按钮应恢复可用');
});

test('上传接口失败时图片回退为内嵌 data URL 发送', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { uploadFail: true });
  await waitJoined(page.w);
  const { w, emitted } = page;
  pasteWith(w, { items: [{ kind: 'file', getAsFile: () => pngFile(w, 'fallback.png') }], files: [], getData: () => '' });
  await tick(150);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 1, '上传失败后仍应有内嵌附件');
  assert.match(w.document.querySelector('.attachment-chip small').textContent, /内嵌/);
  click(w, w.document.getElementById('send-button'));
  await tick(80);
  const sent = emitted.find(e => e.event === 'chat' && e.payload.image);
  assert.ok(sent, '应发送图片消息');
  assert.match(sent.payload.image, /^data:image\/png;base64,/);
  assert.equal(w.document.getElementById('send-button').disabled, false);
});

test('未加入聊天室时粘贴图片给出提示而不是静默忽略', async () => {
  const page = makePage();
  await waitModal(page.w);
  const { w } = page;
  pasteWith(w, { items: [{ kind: 'file', getAsFile: () => pngFile(w) }], files: [], getData: () => '' });
  await tick(30);
  assert.equal(w.document.querySelectorAll('.attachment-chip').length, 0);
  assert.match(w.document.getElementById('toast').textContent, /请先加入聊天室/);
});

test('HTTP 下没有 navigator.clipboard 时复制回退到 execCommand', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await waitJoined(page.w);
  const { w, fire } = page;
  fire('chat', { room: 'hello', user: { id: 'u', name: '海盐', color: '#718b79' }, id: 'c1', type: 'code', text: 'console.log("hi")', time: new Date().toISOString() });
  fire('chat', { room: 'hello', user: { id: 'u', name: '海盐', color: '#718b79' }, id: 't1', type: 'text', text: '一段需要复制的话', time: new Date().toISOString() });
  let copied = null;
  w.document.execCommand = command => {
    if (command !== 'copy') return false;
    copied = w.document.querySelector('.clip-helper').value;
    return true;
  };
  click(w, w.document.querySelector('.copy-code'));
  await tick(20);
  assert.equal(copied, 'console.log("hi")', '代码块复制应走 execCommand 兜底');
  assert.equal(w.document.querySelector('.copy-code').textContent, '已复制');
  click(w, w.document.querySelector('.copy-text'));
  await tick(20);
  assert.equal(copied, '一段需要复制的话', '文本消息也可复制');
  assert.equal(w.document.querySelector('.clip-helper'), null, '临时文本框应被移除');
});

test('聊天记录缓存到 IndexedDB：刷新后恢复、与服务端历史去重、可清除', async () => {
  const indexedDB = createFakeIndexedDB();
  const first = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { indexedDB });
  await waitJoined(first.w);
  const base = { room: 'hello', user: { id: 'u', name: '海盐', color: '#718b79' } };
  const older = new Date(Date.now() - 86400000).toISOString();
  first.fire('chat', { ...base, id: 'c1', type: 'text', text: '昨天的消息', time: older });
  first.fire('chat', { ...base, id: 'c2', type: 'text', text: '今天的消息', time: new Date().toISOString() });
  await tick(60);

  // 模拟刷新：新页面共用同一个 IndexedDB 与同一份身份（localStorage）
  const identity = first.emitted.find(e => e.event === 'join').payload;
  const second = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello', 'youyou.uid': identity.uid, 'youyou.key': identity.key }, {}, { indexedDB });
  await waitJoined(second.w);
  await waitFor(() => texts(second.w).length === 2);
  assert.deepEqual(texts(second.w), ['昨天的消息', '今天的消息'], '刷新后应从本地缓存恢复');
  const dividers = [...second.w.document.querySelectorAll('.day-divider')].map(el => el.textContent);
  assert.ok(dividers.length >= 2, '跨天消息应有日期分隔');
  assert.equal(dividers.at(-1), '今天');

  // 服务端历史（含缓存里已有与没有的消息）应去重合并
  second.fire('joined', { room: 'hello', roomInfo: catalog.ROOMS[0], you: {}, users: [], history: [
    { ...base, id: 'c2', type: 'text', text: '今天的消息', time: new Date().toISOString() },
    { ...base, id: 'c3', type: 'text', text: '离线期间的留言', time: new Date().toISOString() }
  ] });
  await tick(80);
  assert.deepEqual(texts(second.w), ['昨天的消息', '今天的消息', '离线期间的留言']);

  // 清除本地缓存：个人菜单里二次确认
  const clearButton = second.w.document.getElementById('menu-clear-cache');
  click(second.w, clearButton);
  assert.match(clearButton.textContent, /再点一次/);
  click(second.w, clearButton);
  await tick(120);
  assert.equal(second.w.document.querySelectorAll('.message').length, 0, '清除后消息区应为空');
  assert.match(second.w.document.getElementById('toast').textContent, /已清除/);

  const third = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { indexedDB });
  await waitJoined(third.w);
  await tick(50);
  assert.equal(third.w.document.querySelectorAll('.message').length, 0, '清除后刷新不应再恢复');
});

test('1v1 私信：点击成员发起、发送走私信通道、未读角标、缓存恢复', async () => {
  const indexedDB = createFakeIndexedDB();
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { indexedDB });
  await waitJoined(page.w);
  const { w, emitted, fire } = page;
  const identity = emitted.find(e => e.event === 'join').payload;
  const myUid = identity.uid;
  const dmId = [PEER.uid, myUid].sort().join('~');
  fire('presence', { room: 'hello', users: [{ id: 'x', uid: myUid, name: '晚风', color: '#718b79' }, PEER] });
  await tick(10);
  const rows = [...w.document.querySelectorAll('#people-list .person')];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].disabled, true, '不能给自己发私信');
  click(w, rows[1]);
  await tick(60);
  const open = emitted.find(e => e.event === 'dm:open');
  assert.equal(open.payload.with, PEER.uid);
  assert.equal(w.document.getElementById('room-title').textContent, '海盐');
  assert.match(w.document.getElementById('room-headline').textContent, /和 海盐 的私密对话/);
  assert.equal(w.document.getElementById('message-input').placeholder, '给 海盐 发条私信…（可粘贴图片）');

  // 发送私信：走 dm:send 而不是房间 chat
  w.document.getElementById('message-input').value = '嗨，你好呀';
  click(w, w.document.getElementById('send-button'));
  await tick(60);
  const sent = emitted.find(e => e.event === 'dm:send');
  assert.equal(sent.payload.to, PEER.uid);
  assert.equal(sent.payload.text, '嗨，你好呀');
  assert.equal(emitted.some(e => e.event === 'chat'), false, '私信不应出现在房间频道');

  // 对方来信：正在看这个会话 → 立即渲染且不计未读
  fire('dm', { id: 'm1', dmId, to: myUid, from: PEER, type: 'text', text: '你好呀 👋', time: new Date().toISOString() });
  fire('dm', { id: 'm2', dmId, to: PEER.uid, from: { uid: myUid, name: '晚风', color: '#718b79' }, type: 'text', text: '嗨，你好呀', time: new Date().toISOString() });
  await tick(20);
  assert.deepEqual(texts(w), ['你好呀 👋', '嗨，你好呀']);
  assert.ok(w.document.querySelector('.message.mine'), '自己的消息应标记为 mine');
  assert.equal(w.document.querySelector('.dm-badge'), null);

  // 正在输入
  fire('dm:typing', { from: PEER.uid, name: '海盐', typing: true });
  assert.match(w.document.getElementById('typing-hint').textContent, /海盐 正在输入/);

  // 切到别的房间后收到私信 → 未读 +1、标题带计数
  click(w, w.document.querySelector('[data-room-id="today"]'));
  await waitFor(() => w.document.getElementById('room-title').textContent === '今天发生了什么');
  assert.equal(w.document.getElementById('room-title').textContent, '今天发生了什么');
  fire('dm', { id: 'm3', dmId, to: myUid, from: PEER, type: 'text', text: '在吗？', time: new Date().toISOString() });
  await tick(20);
  assert.equal(w.document.querySelector('.dm-row .dm-badge').textContent, '1');
  assert.equal(w.document.title, '(1) 今天发生了什么 · 遇见');
  assert.equal(texts(w).length, 0, '私信不应混入房间消息');
  fire('typing', { room: 'today', name: '路人甲', typing: true });
  assert.match(w.document.getElementById('typing-hint').textContent, /路人甲 正在输入/);

  // 点开私信：从本地缓存恢复全部消息，未读清零
  click(w, w.document.querySelector('.dm-row'));
  await waitFor(() => texts(w).length === 3);
  assert.deepEqual(texts(w), ['你好呀 👋', '嗨，你好呀', '在吗？']);
  assert.equal(w.document.querySelector('.dm-badge'), null, '打开会话后未读清零');
  assert.equal(w.document.title, '与 海盐 的私信 · 遇见');

  // 刷新：私信列表与会话内容都来自 IndexedDB
  w.dispatchEvent(new w.Event('pagehide')); // 模拟关闭页面前把防抖中的会话列表落盘
  await tick(30);
  const reloaded = makePage({
    'youyou.name': '晚风', 'youyou.room': 'hello', 'youyou.uid': identity.uid, 'youyou.key': identity.key,
    'youyou.view': w.localStorage.getItem('youyou.view')
  }, {}, { indexedDB });
  await waitJoined(reloaded.w);
  await waitFor(() => texts(reloaded.w).length === 3);
  assert.equal(reloaded.w.document.querySelectorAll('#dm-list .dm-row').length, 1, '刷新后私信列表仍在');
  assert.equal(reloaded.w.document.querySelector('#dm-list .dm-row .dm-body b').textContent, '海盐');
  assert.equal(reloaded.w.document.querySelectorAll('#sheet-dm-list .dm-row').length, 1, '手机端面板同步渲染私信列表');
  assert.deepEqual(texts(reloaded.w), ['你好呀 👋', '嗨，你好呀', '在吗？'], '刷新后恢复私信内容');
});

test('粘贴代码块自动切换为代码格式，失败时保留输入内容', async () => {
  const page = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' });
  await waitJoined(page.w);
  const { w, emitted } = page;
  const input = w.document.getElementById('message-input');
  const paste = new w.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { items: [], files: [], getData: () => '```js\nconst a = 1;\n```' } });
  input.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, true);
  assert.equal(input.value, 'const a = 1;');
  assert.ok(w.document.getElementById('code-button').classList.contains('active'), '应切换为代码模式');
  click(w, w.document.getElementById('send-button'));
  await tick(60);
  const sent = emitted.find(e => e.event === 'chat');
  assert.equal(sent.payload.format, 'code');
  assert.equal(sent.payload.text, 'const a = 1;');
  assert.equal(input.value, '', '发送成功后清空');

  // 服务端拒绝时文字不应丢失
  const failing = makePage({ 'youyou.name': '晚风', 'youyou.room': 'hello' }, {}, { failChat: true });
  await waitJoined(failing.w);
  const failingInput = failing.w.document.getElementById('message-input');
  failingInput.value = '这条会被拒绝';
  click(failing.w, failing.w.document.getElementById('send-button'));
  await tick(60);
  assert.equal(failingInput.value, '这条会被拒绝', '发送失败时保留文字');
  assert.match(failing.w.document.getElementById('toast').textContent, /发送太频繁/);
  assert.equal(failing.w.document.getElementById('send-button').disabled, false);
});
