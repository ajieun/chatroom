const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { io: connect } = require('socket.io-client');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-uploads-'));
let serverProcess;
const clients = [];

function once(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 6000);
    socket.once(event, data => { clearTimeout(timer); resolve(data); });
  });
}
const emitAck = (socket, event, payload) => new Promise(resolve => socket.emit(event, payload, resolve));
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('server did not start');
}
async function upload(name, dataUrl) {
  const response = await fetch(`${BASE}/api/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, data: dataUrl })
  });
  return { status: response.status, body: await response.json() };
}

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

before(async () => {
  serverProcess = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), UPLOAD_DIR },
    stdio: 'inherit'
  });
  await waitForServer();
});
after(() => {
  clients.forEach(socket => socket.disconnect());
  serverProcess?.kill();
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
});

test('上传接口接受图片与代码文件，拒绝不支持的类型', async () => {
  const image = await upload('粘贴图片.png', PNG_1X1);
  assert.equal(image.status, 200, JSON.stringify(image.body));
  assert.equal(image.body.ok, true);
  assert.equal(image.body.kind, 'image');
  assert.match(image.body.url, /^\/uploads\/[a-z0-9-]+\.png$/);
  assert.ok(fs.existsSync(path.join(UPLOAD_DIR, path.basename(image.body.url))));

  const code = await upload('demo.js', `data:text/plain;base64,${Buffer.from('console.log("hi")').toString('base64')}`);
  assert.equal(code.status, 200, JSON.stringify(code.body));
  assert.equal(code.body.kind, 'file');
  assert.match(code.body.url, /\.txt$/);

  const svg = await upload('x.svg', `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}`);
  assert.equal(svg.status, 415);
  assert.equal(svg.body.ok, false);

  const exe = await upload('evil.exe', `data:application/octet-stream;base64,${Buffer.from('MZ').toString('base64')}`);
  assert.equal(exe.status, 415);

  const bad = await upload('x.png', 'not-a-data-url');
  assert.equal(bad.status, 400);
});

test('图片与代码消息可实时广播，图片 URL 会校验', async () => {
  const alice = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(alice);
  await once(alice, 'connect');
  await emitAck(alice, 'join', { name: '晚风', room: 'hello' });
  const bob = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(bob);
  await once(bob, 'connect');
  const joinedBob = once(bob, 'joined');
  await emitAck(bob, 'join', { name: '海盐', room: 'hello' });
  await joinedBob;

  const image = await upload('图.png', PNG_1X1);
  const imageMessage = once(bob, 'chat');
  const ackImage = await emitAck(alice, 'chat', { text: '看这张图', image: image.body.url });
  assert.equal(ackImage.ok, true);
  const receivedImage = await imageMessage;
  assert.equal(receivedImage.type, 'image');
  assert.equal(receivedImage.image, image.body.url);
  assert.equal(receivedImage.text, '看这张图');

  const codeMessage = once(bob, 'chat');
  const ackCode = await emitAck(alice, 'chat', { text: 'const a = 1;\nconsole.log(a);', format: 'code' });
  assert.equal(ackCode.ok, true);
  const receivedCode = await codeMessage;
  assert.equal(receivedCode.type, 'code');
  assert.match(receivedCode.text, /console\.log/);

  // 上传接口不可用时前端会回退成内嵌 data URL，服务端必须接受小图内嵌
  const inlineMessage = once(bob, 'chat');
  const ackInline = await emitAck(alice, 'chat', { text: '内嵌图', image: PNG_1X1 });
  assert.equal(ackInline.ok, true);
  const receivedInline = await inlineMessage;
  assert.equal(receivedInline.type, 'image');
  assert.match(receivedInline.image, /^data:image\/png;base64,/);

  const ackBad = await emitAck(alice, 'chat', { image: 'https://evil.example/x.png' });
  assert.equal(ackBad.ok, false);

  bob.disconnect();
  const bob2 = connect(BASE, { transports: ['websocket'], reconnection: false, forceNew: true });
  clients.push(bob2);
  await once(bob2, 'connect');
  const history = once(bob2, 'joined');
  await emitAck(bob2, 'join', { name: '海盐', room: 'hello' });
  const restored = await history;
  assert.ok(restored.history.some(m => m.type === 'image'));
  assert.ok(restored.history.some(m => m.type === 'code'));
});
