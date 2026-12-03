const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { io: connect } = require('socket.io-client');
const express = require('express');
const { Server } = require('socket.io');
const crypto = require('node:crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map(), users = new Map(), history = new Map();
const clean = (value, max) => typeof value === 'string' ? value.replace(/[<>\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
function roomUsers(room) { return [...(rooms.get(room) || [])].map(id => users.get(id)).filter(Boolean).map(({ id, name, color }) => ({ id, name, color })); }
function leave(socket) { const room = socket.data.room; if (!room) return; socket.data.room = null; rooms.get(room)?.delete(socket.id); if (!rooms.get(room)?.size) rooms.delete(room); io.to(room).emit('presence', { room, users: roomUsers(room) }); socket.leave(room); users.delete(socket.id); }
io.on('connection', socket => {
  socket.on('join', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) socket.emit('app:error', { message: result.error }); };
    if (socket.data.room) { reply({ ok: true, room: socket.data.room }); return; }
    const name = clean(payload.name, 24) || '新朋友', room = clean(payload.room, 32) || 'hello';
    users.set(socket.id, { id: socket.id, name, color: '#718b79' }); socket.data.room = room; socket.data.rate = []; socket.join(room);
    if (!rooms.has(room)) rooms.set(room, new Set()); rooms.get(room).add(socket.id);
    socket.emit('joined', { room, users: roomUsers(room), history: history.get(room) || [] });
    io.to(room).emit('presence', { room, users: roomUsers(room) }); reply({ ok: true, room });
  });
  socket.on('chat', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) socket.emit('app:error', { message: result.error }); };
    const user = users.get(socket.id), room = socket.data.room, text = clean(payload.text, 1000);
    if (!user || !room) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    if (!text) { reply({ ok: false, error: '消息不能为空。' }); return; }
    const now = Date.now(); socket.data.rate = (socket.data.rate || []).filter(t => now - t < 60000);
    if (socket.data.rate.length >= 24) { reply({ ok: false, error: '发送太频繁，请稍等片刻。' }); return; }
    socket.data.rate.push(now);
    const message = { id: crypto.randomUUID(), room, user: { id: user.id, name: user.name, color: user.color }, text, time: new Date(now).toISOString() };
    const list = history.get(room) || []; list.push(message); if (list.length > 80) list.splice(0, list.length - 80); history.set(room, list);
    io.to(room).emit('chat', message); reply({ ok: true, id: message.id });
  });
  socket.on('disconnect', () => leave(socket));
});
let port, clientA, clientB;
function once(socket, event) { return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(`timeout ${event}`)), 4000); socket.once(event, data => { clearTimeout(timer); resolve(data); }); }); }
function emitAck(socket, event, payload) { return new Promise(resolve => socket.emit(event, payload, resolve)); }
async function connectClient() { const socket = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false }); await once(socket, 'connect'); return socket; }
test('two members exchange messages; sanitizing and room history work', async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); port = server.address().port;
  clientA = await connectClient(); assert.equal((await emitAck(clientA, 'join', { name: '晚风', room: 'hello' })).ok, true);
  clientB = await connectClient(); const presenceB = once(clientB, 'presence'); const joinedB = once(clientB, 'joined'); assert.equal((await emitAck(clientB, 'join', { name: '<海盐>', room: 'hello' })).ok, true); assert.equal((await presenceB).users.length, 2);
  const welcomeB = await joinedB; assert.equal(welcomeB.users[1].name, '海盐');
  const received = once(clientB, 'chat'); const ack = await emitAck(clientA, 'chat', { text: '你好，今天听了首歌 😊' }); assert.equal(ack.ok, true); assert.equal((await received).text, '你好，今天听了首歌 😊');
  assert.equal((await emitAck(clientA, 'chat', { text: '   ' })).ok, false);
  assert.equal((await emitAck(clientA, 'chat', { text: '长消息'.repeat(200) })).ok, true);
  const latest = once(clientB, 'chat'); await emitAck(clientA, 'chat', { text: '截断测试'.repeat(300) }); assert.ok((await latest).text.length <= 1000);
  clientA.disconnect(); clientA = await connectClient(); const historyEvent = once(clientA, 'joined'); assert.equal((await emitAck(clientA, 'join', { name: '晚风', room: 'hello' })).ok, true); const restored = await historyEvent; assert.equal(restored.history.length, 3); assert.ok(restored.history[0].text.length <= 1000);
});
after(() => { clientA?.disconnect(); clientB?.disconnect(); io.close(); if (server.listening) server.close(); });
