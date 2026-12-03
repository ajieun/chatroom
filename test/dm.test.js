const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const crypto = require('node:crypto');
const { io: connect } = require('socket.io-client');

const PORT = 4100 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const clients = [];
let serverProcess;
const newKey = () => crypto.randomUUID() + crypto.randomUUID();
const alice = { uid: crypto.randomUUID(), key: newKey() };
const bob = { uid: crypto.randomUUID(), key: newKey() };
const carol = { uid: crypto.randomUUID(), key: newKey() };
const dmIdOf = (a, b) => [a, b].sort().join('~');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let aliceSocket, bobSocket;

function once(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting ${event}`)), 6000);
    socket.once(event, data => { clearTimeout(timer); resolve(data); });
  });
}
const emitAck = (socket, event, payload) => new Promise(resolve => socket.emit(event, payload, resolve));
async function connectClient(identity, name) {
  const socket = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(socket);
  await once(socket, 'connect');
  const ack = await emitAck(socket, 'join', { name, room: 'hello', uid: identity.uid, key: identity.key });
  assert.equal(ack.ok, true);
  return socket;
}
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* 尚未启动 */ }
    await wait(150);
  }
  throw new Error('server did not start');
}

before(async () => {
  serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'inherit'
  });
  await waitForServer();
});
after(() => {
  clients.forEach(socket => socket.disconnect());
  serverProcess?.kill();
});

test('私信只在双方之间传递，同房间第三人收不到；typing 与会话列表正常', async () => {
  const a = await connectClient(alice, '晚风');
  const b = await connectClient(bob, '海盐');
  const c = await connectClient(carol, '路人');
  aliceSocket = a; bobSocket = b;
  const presence = once(a, 'presence');
  await emitAck(a, 'join', { name: '晚风', room: 'hello', uid: alice.uid, key: alice.key }); // 重新加入会广播 presence
  const users = (await presence).users;
  assert.ok(users.some(u => u.uid === bob.uid), '在线成员应包含稳定 uid');

  const opened = await emitAck(a, 'dm:open', { with: bob.uid });
  assert.equal(opened.ok, true);
  assert.equal(opened.dmId, dmIdOf(alice.uid, bob.uid));
  assert.equal(opened.partner.name, '海盐');
  assert.equal(opened.partner.online, true);
  assert.deepEqual(opened.messages, []);

  const typingB = once(b, 'dm:typing');
  a.emit('dm:typing', { with: bob.uid, typing: true });
  assert.equal((await typingB).name, '晚风');

  const receivedB = once(b, 'dm');
  const echoA = once(a, 'dm');
  const ack = await emitAck(a, 'dm:send', { to: bob.uid, text: '偷偷问你一件事 🤫' });
  assert.equal(ack.ok, true);
  const received = await receivedB;
  assert.equal(received.dmId, opened.dmId);
  assert.equal(received.text, '偷偷问你一件事 🤫');
  assert.equal(received.from.uid, alice.uid);
  assert.equal(received.to, bob.uid);
  assert.equal((await echoA).id, received.id, '发送方自己也应收到回显（多标签页同步）');

  let leaked = false;
  c.on('dm', () => { leaked = true; });
  await emitAck(b, 'dm:send', { to: alice.uid, text: '你说' });
  await wait(250);
  assert.equal(leaked, false, '同房间的其他人不应收到私信');

  const listB = await new Promise(resolve => b.emit('dm:list', resolve));
  assert.equal(listB.dms.length, 1);
  assert.equal(listB.dms[0].partner.uid, alice.uid);
  assert.equal(listB.dms[0].partner.online, true);
  assert.equal(listB.dms[0].last.text, '你说');

  // 同一封私信的校验：不能发给自己、不能发给不存在的 uid
  assert.equal((await emitAck(a, 'dm:send', { to: alice.uid, text: '自言自语' })).ok, false);
  assert.equal((await emitAck(a, 'dm:send', { to: crypto.randomUUID(), text: '发给空气' })).ok, false);
  assert.equal((await emitAck(a, 'dm:open', { with: crypto.randomUUID() })).ok, false);
  assert.equal((await emitAck(a, 'dm:send', { to: bob.uid, text: '   ' })).ok, false, '空私信被拒绝');
});

test('对方离线时私信留在服务端，重新上线后可取回；上线/下线会通知对方', async () => {
  const a = aliceSocket;
  const b = bobSocket;
  const offlineNotice = once(a, 'dm:presence');
  b.disconnect();
  const offline = await offlineNotice;
  assert.equal(offline.uid, bob.uid);
  assert.equal(offline.online, false);

  const ack1 = await emitAck(a, 'dm:send', { to: bob.uid, text: '离线留言 1' });
  const ack2 = await emitAck(a, 'dm:send', { to: bob.uid, text: '离线留言 2' });
  assert.equal(ack1.ok && ack2.ok, true, '对方离线时仍可发送');

  const onlineNotice = once(a, 'dm:presence');
  const b2 = await connectClient(bob, '海盐');
  const online = await onlineNotice;
  assert.equal(online.online, true);
  const list = await new Promise(resolve => b2.emit('dm:list', resolve));
  assert.equal(list.dms.length, 1);
  assert.equal(list.dms[0].last.text, '离线留言 2', '会话列表应带最新一条');
  const opened = await emitAck(b2, 'dm:open', { with: alice.uid });
  assert.deepEqual(opened.messages.map(m => m.text), ['偷偷问你一件事 🤫', '你说', '离线留言 1', '离线留言 2'], '历史私信全部取回');
  assert.equal(opened.partner.name, '晚风');
});

test('身份 key 不匹配时要求重置；无 uid 的旧客户端仍可聊天', async () => {
  const impostor = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(impostor);
  await once(impostor, 'connect');
  const ack = await emitAck(impostor, 'join', { name: '冒充者', room: 'hello', uid: bob.uid, key: newKey() });
  assert.equal(ack.ok, false);
  assert.equal(ack.code, 'IDENTITY_RESET');
  const rejected = await emitAck(impostor, 'dm:open', { with: alice.uid });
  assert.equal(rejected.ok, false, '未成功加入不能打开私信');

  const legacy = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(legacy);
  await once(legacy, 'connect');
  assert.equal((await emitAck(legacy, 'join', { name: '旧版', room: 'hello' })).ok, true);
  const sent = await emitAck(legacy, 'chat', { text: '旧版客户端照常聊天' });
  assert.equal(sent.ok, true);
  assert.equal((await emitAck(legacy, 'dm:open', { with: alice.uid })).ok, false, '没有身份的客户端不能使用私信');
});
