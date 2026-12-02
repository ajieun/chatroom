const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);
const MAX_USERS = Number(process.env.MAX_USERS || 200);
const MAX_MESSAGES_PER_MINUTE = Number(process.env.MAX_MESSAGES_PER_MINUTE || 24);
const historyLimit = Number(process.env.HISTORY_LIMIT || 80);
const rooms = new Map();
const users = new Map();
const history = new Map();
const origins = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const io = new Server(server, {
  cors: origins.length ? { origin: origins } : undefined,
  maxHttpBufferSize: 16 * 1024,
  pingInterval: 25000,
  pingTimeout: 20000
});

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
app.get('/health', (_req, res) => res.json({ ok: true, users: users.size, rooms: rooms.size }));
app.get('/ready', (_req, res) => res.status(server.listening ? 200 : 503).json({ ready: server.listening }));

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[<>\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function roomUsers(room) {
  return [...(rooms.get(room) || [])].map(id => users.get(id)).filter(Boolean)
    .map(({ id, name, color }) => ({ id, name, color }));
}
function leave(socket, announce = true) {
  const user = users.get(socket.id), room = socket.data.room;
  if (!room) return;
  socket.data.room = null;
  if (rooms.has(room)) {
    rooms.get(room).delete(socket.id);
    if (!rooms.get(room).size) rooms.delete(room);
    if (announce && user) socket.to(room).emit('notice', { text: `${user.name} 离开了聊天室` });
    io.to(room).emit('presence', roomUsers(room));
  }
  socket.leave(room);
  users.delete(socket.id);
}
function sendError(socket, code, message) { socket.emit('app:error', { code, message }); }

io.on('connection', socket => {
  socket.on('join', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'JOIN_REJECTED', result.error); };
    if (socket.data.room) { reply({ ok: true, room: socket.data.room }); return; }
    if (users.size >= MAX_USERS) { reply({ ok: false, error: '房间人数已满，请稍后再试。' }); return; }
    const name = clean(payload.name, 24) || '新朋友';
    const requested = clean(payload.room, 32) || '随缘交友';
    const room = requested;
    const user = { id: socket.id, name, color: `hsl(${crypto.randomInt(0, 360)} 55% 43%)` };
    users.set(socket.id, user);
    socket.data.room = room;
    socket.data.rate = [];
    socket.join(room);
    if (!rooms.has(room)) rooms.set(room, new Set());
    rooms.get(room).add(socket.id);
    socket.emit('joined', { room, users: roomUsers(room), history: history.get(room) || [] });
    socket.to(room).emit('notice', { text: `${name} 加入了聊天室` });
    io.to(room).emit('presence', roomUsers(room));
    if (typeof ack === 'function') ack({ ok: true, room });
  });

  socket.on('chat', (payload = {}, ack) => {
    const user = users.get(socket.id), room = socket.data.room;
    const text = clean(payload.text, 1000);
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'MESSAGE_REJECTED', result.error); };
    if (!user || !room) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    if (!text) { reply({ ok: false, error: '消息不能为空。' }); return; }
    const now = Date.now();
    socket.data.rate = (socket.data.rate || []).filter(t => now - t < 60000);
    if (socket.data.rate.length >= MAX_MESSAGES_PER_MINUTE) {
      reply({ ok: false, error: '发送太频繁，请稍等片刻。' }); return;
    }
    socket.data.rate.push(now);
    const message = { id: crypto.randomUUID(), user: { id: user.id, name: user.name, color: user.color }, text, time: new Date(now).toISOString() };
    const list = history.get(room) || [];
    list.push(message);
    if (list.length > historyLimit) list.splice(0, list.length - historyLimit);
    history.set(room, list);
    io.to(room).emit('chat', message);
    reply({ ok: true, id: message.id });
  });

  socket.on('disconnect', () => leave(socket));
  socket.on('leave', () => leave(socket));
});

server.listen(PORT, '0.0.0.0', () => console.log(`Youyou chat listening on 0.0.0.0:${PORT}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
