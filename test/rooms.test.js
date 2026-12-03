const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io: connect } = require('socket.io-client');
const { ROOMS, CATEGORIES } = require('../rooms');

const PORT = 3400 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const clients = [];
let serverProcess;

function once(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting ${event}`)), 6000);
    socket.once(event, data => { clearTimeout(timer); resolve(data); });
  });
}
function emitAck(socket, event, payload) {
  return new Promise(resolve => socket.emit(event, payload, resolve));
}
async function connectClient() {
  const socket = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(socket);
  await once(socket, 'connect');
  return socket;
}
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(`${BASE}/health`);
      if (response.ok) return;
    } catch { /* 尚未启动 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}

test.before(async () => {
  // 沙箱内子进程无法继承被过滤的 stdio，这里用 inherit 启动真实服务
  serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'inherit'
  });
  await waitForServer();
});

test.after(() => {
  clients.forEach(socket => socket.disconnect());
  serverProcess?.kill();
});

test('catalog exposes 50 rooms across 8 categories', async () => {
  const response = await fetch(`${BASE}/api/rooms`);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.rooms.length, 50);
  assert.equal(data.categories.length, 8);
  assert.equal(new Set(data.rooms.map(r => r.id)).size, 50);
  assert.deepEqual(data.rooms.map(r => r.id).sort(), ROOMS.map(r => r.id).sort());
  assert.ok(data.categories.every(c => data.rooms.some(r => r.category === c.id)));
  assert.ok(data.rooms.every(r => typeof r.online === 'number'));
});

test('join closes modal flow, persists across reconnect, and isolates rooms', async () => {
  const alice = await connectClient();
  const joinedAlice = once(alice, 'joined');
  const ackAlice = await emitAck(alice, 'join', { name: '晚风', room: 'playlist' });
  assert.equal(ackAlice.ok, true);
  assert.equal(ackAlice.room, 'playlist');
  const welcome = await joinedAlice;
  assert.equal(welcome.room, 'playlist');
  assert.equal(welcome.roomInfo.name, '歌单交换');
  assert.equal(welcome.users.length, 1);

  const bob = await connectClient();
  const joinedBob = once(bob, 'joined');
  const presenceAlice = once(alice, 'presence');
  assert.equal((await emitAck(bob, 'join', { name: '海盐', room: '歌单交换' })).ok, true);
  const bobWelcome = await joinedBob;
  assert.equal(bobWelcome.room, 'playlist', '按房间名称也能加入');

  const presence = await presenceAlice;
  assert.equal(presence.room, 'playlist');
  assert.equal(presence.users.length, 2);

  const received = once(bob, 'chat');
  assert.equal((await emitAck(alice, 'chat', { text: '这首单曲循环三天了 🎧' })).ok, true);
  const message = await received;
  assert.equal(message.room, 'playlist');
  assert.equal(message.text, '这首单曲循环三天了 🎧');

  // 另一个房间不应收到消息
  const carol = await connectClient();
  const joinedCarol = once(carol, 'joined');
  await emitAck(carol, 'join', { name: '小满', room: 'moba' });
  assert.equal((await joinedCarol).room, 'moba');
  let leaked = false;
  carol.on('chat', () => { leaked = true; });
  await emitAck(alice, 'chat', { text: '只应出现在歌单交换' });
  await new Promise(r => setTimeout(r, 250));
  assert.equal(leaked, false, '不同房间的消息不能串台');

  // 同一连接切换房间：旧房间人数减少，新房间收到加入
  const mobaPresence = once(carol, 'presence');
  const switched = once(alice, 'joined');
  assert.equal((await emitAck(alice, 'join', { name: '晚风', room: 'moba' })).ok, true);
  assert.equal((await switched).room, 'moba');
  const mobaUsers = await mobaPresence;
  assert.equal(mobaUsers.room, 'moba');
  assert.equal(mobaUsers.users.length, 2);

  // 断线重连后按保存的房间重新加入，历史消息仍在
  alice.disconnect();
  const rejoin = await connectClient();
  const rejoinEvent = once(rejoin, 'joined');
  assert.equal((await emitAck(rejoin, 'join', { name: '晚风', room: 'playlist' })).ok, true);
  const restored = await rejoinEvent;
  assert.equal(restored.room, 'playlist');
  assert.equal(restored.history.length, 2);
  assert.equal(restored.history[0].text, '这首单曲循环三天了 🎧');
});

test('invalid room falls back to default and empty messages are rejected', async () => {
  const dave = await connectClient();
  const joined = once(dave, 'joined');
  const ack = await emitAck(dave, 'join', { name: '路人', room: '不存在的房间' });
  assert.equal(ack.ok, true);
  assert.equal(ack.room, 'hello');
  assert.equal((await joined).roomInfo.name, '随缘交友');
  assert.equal((await emitAck(dave, 'chat', { text: '   ' })).ok, false);
  const sanitized = once(dave, 'chat');
  await emitAck(dave, 'chat', { text: '<b>你好</b>' });
  assert.equal((await sanitized).text, 'b你好/b');
});
