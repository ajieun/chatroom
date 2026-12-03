const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { CATEGORIES, ROOMS, DEFAULT_ROOM_ID, ROOM_IDS, findRoom } = require('./rooms');

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);
const MAX_USERS = Number(process.env.MAX_USERS || 200);
const MAX_MESSAGES_PER_MINUTE = Number(process.env.MAX_MESSAGES_PER_MINUTE || 24);
const historyLimit = Number(process.env.HISTORY_LIMIT || 80);
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, 'uploads');
const MAX_IMAGE_BYTES = Number(process.env.MAX_IMAGE_MB || 5) * 1024 * 1024;
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_KB || 512) * 1024;
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
try { fs.accessSync(UPLOAD_DIR, fs.constants.W_OK); } catch { console.warn(`[warn] 上传目录不可写：${UPLOAD_DIR}`); }
const rooms = new Map();
const users = new Map();
const history = new Map();
const origins = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const io = new Server(server, {
  cors: origins.length ? { origin: origins } : undefined,
  maxHttpBufferSize: 1024 * 1024,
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
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  maxAge: 0,
  setHeaders(res, filePath) {
    // 前端资源每次协商缓存，部署后无需强刷即可拿到新版本
    res.setHeader('Cache-Control', 'no-cache');
  }
}));
app.use('/uploads', express.static(UPLOAD_DIR, {
  maxAge: '7d',
  immutable: true,
  index: false,
  setHeaders(res, filePath) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // 非图片一律作为附件下载，避免上传的 HTML/SVG 在本站域内执行脚本
    if (!/\.(png|jpe?g|gif|webp)$/i.test(filePath)) {
      res.setHeader('Content-Disposition', 'attachment');
      res.setHeader('Content-Type', 'application/octet-stream');
    }
  }
}));
app.get('/health', (_req, res) => res.json({ ok: true, users: users.size, rooms: rooms.size }));
app.get('/ready', (_req, res) => res.status(server.listening ? 200 : 503).json({ ready: server.listening }));
app.get('/api/rooms', (_req, res) => {
  res.json({
    categories: CATEGORIES,
    rooms: ROOMS.map(room => ({ ...room, online: (rooms.get(room.id) || new Set()).size }))
  });
});

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'css', 'scss', 'html', 'htm', 'xml', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'go', 'rs', 'sh', 'bash', 'sql', 'yml', 'yaml', 'log', 'csv', 'ini', 'toml']);
function detectImage(buffer) {
  if (buffer.length > 8 && buffer[0] === 0x89 && buffer.subarray(1, 4).toString('ascii') === 'PNG') return 'png';
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length > 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'gif';
  if (buffer.length > 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}
app.post('/api/upload', express.json({ limit: '8mb' }), (req, res) => {
  const { name, data } = req.body || {};
  if (typeof data !== 'string') return res.status(400).json({ ok: false, error: '缺少文件内容。' });
  const match = data.match(/^data:[\w./+-]+;base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) return res.status(400).json({ ok: false, error: '文件格式不正确。' });
  let buffer;
  try { buffer = Buffer.from(match[1], 'base64'); } catch { return res.status(400).json({ ok: false, error: '文件解析失败。' }); }
  const original = clean(String(name || '文件'), 80).replace(/[\\/:*?"|]/g, '_') || '文件';
  const imageExt = detectImage(buffer);
  let storedName, kind, mime;
  if (imageExt) {
    if (buffer.length > MAX_IMAGE_BYTES) return res.status(413).json({ ok: false, error: `图片不能超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)}MB。` });
    storedName = `${crypto.randomUUID()}.${imageExt}`;
    kind = 'image';
    mime = `image/${imageExt === 'jpg' ? 'jpeg' : imageExt}`;
  } else {
    const ext = (original.split('.').pop() || '').toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) return res.status(415).json({ ok: false, error: '仅支持图片或常见文本/代码文件。' });
    if (buffer.length > MAX_FILE_BYTES) return res.status(413).json({ ok: false, error: `文件不能超过 ${Math.round(MAX_FILE_BYTES / 1024)}KB。` });
    if (buffer.subarray(0, 4096).includes(0)) return res.status(415).json({ ok: false, error: '文件内容不是文本。' });
    storedName = `${crypto.randomUUID()}.txt`;
    kind = 'file';
    mime = 'text/plain';
  }
  try { fs.writeFileSync(path.join(UPLOAD_DIR, storedName), buffer); } catch {
    return res.status(500).json({ ok: false, error: '文件保存失败。' });
  }
  return res.json({ ok: true, url: `/uploads/${storedName}`, name: original, size: buffer.length, kind, mime });
});

function clean(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[<>\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
// 消息正文保留换行（代码块需要），但仍移除 HTML 尖括号与控制字符。
function cleanMultiline(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}
function roomUsers(room) {
  return [...(rooms.get(room) || [])].map(id => users.get(id)).filter(Boolean)
    .map(({ id, name, color }) => ({ id, name, color }));
}
function roomCount(room) { return (rooms.get(room) || new Set()).size; }
function presencePayload(room) { return { room, users: roomUsers(room) }; }
function broadcastPresence(room) { io.to(room).emit('presence', presencePayload(room)); }
function leave(socket, announce = true) {
  const user = users.get(socket.id), room = socket.data.room;
  if (!room) return;
  socket.data.room = null;
  if (rooms.has(room)) {
    rooms.get(room).delete(socket.id);
    if (!rooms.get(room).size) rooms.delete(room);
    if (announce && user) socket.to(room).emit('notice', { text: `${user.name} 离开了聊天室` });
  }
  socket.leave(room);
  users.delete(socket.id);
  broadcastPresence(room);
}
function sendError(socket, code, message) { socket.emit('app:error', { code, message }); }

io.on('connection', socket => {
  socket.on('join', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'JOIN_REJECTED', result.error); };
    const target = findRoom(payload.room) || findRoom(DEFAULT_ROOM_ID);
    if (!target) { reply({ ok: false, error: '聊天室不存在。' }); return; }
    const name = clean(payload.name, 24) || '新朋友';

    // 已在别的房间：先离开旧房间再进入新房间
    const previous = socket.data.room;
    if (previous && previous !== target.id) leave(socket, false);

    if (!socket.data.room) {
      if (users.size >= MAX_USERS) { reply({ ok: false, error: '当前在线人数已满，请稍后再试。' }); return; }
      users.set(socket.id, { id: socket.id, name, color: `hsl(${crypto.randomInt(0, 360)} 55% 43%)` });
      socket.data.room = target.id;
      socket.data.rate = socket.data.rate || [];
      socket.join(target.id);
      if (!rooms.has(target.id)) rooms.set(target.id, new Set());
      rooms.get(target.id).add(socket.id);
      socket.to(target.id).emit('notice', { text: `${name} 加入了聊天室` });
    } else {
      const user = users.get(socket.id);
      if (user) user.name = name;
    }

    socket.emit('joined', {
      room: target.id,
      roomInfo: target,
      users: roomUsers(target.id),
      history: history.get(target.id) || []
    });
    broadcastPresence(target.id);
    reply({ ok: true, room: target.id });
  });

  socket.on('chat', (payload = {}, ack) => {
    const user = users.get(socket.id), room = socket.data.room;
    const format = payload.format === 'code' ? 'code' : 'text';
    const text = cleanMultiline(payload.text, format === 'code' ? 4000 : 1000);
    const uploadedImage = typeof payload.image === 'string' && /^\/uploads\/[a-z0-9-]+\.(png|jpg|gif|webp)$/i.test(payload.image);
    const inlineImage = typeof payload.image === 'string' && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(payload.image) && payload.image.length <= 600 * 1024;
    const image = uploadedImage || inlineImage ? payload.image : '';
    let file = null;
    if (payload.file && typeof payload.file.url === 'string' && /^\/uploads\/[a-z0-9-]+\.txt$/i.test(payload.file.url)) {
      file = { url: payload.file.url, name: clean(payload.file.name, 80) || '文件.txt', size: Math.max(0, Math.min(Number(payload.file.size) || 0, 50 * 1024 * 1024)) };
    }
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'MESSAGE_REJECTED', result.error); };
    if (!user || !room) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    if (!text && !image && !file) { reply({ ok: false, error: '消息不能为空。' }); return; }
    const now = Date.now();
    socket.data.rate = (socket.data.rate || []).filter(t => now - t < 60000);
    if (socket.data.rate.length >= MAX_MESSAGES_PER_MINUTE) {
      reply({ ok: false, error: '发送太频繁，请稍等片刻。' }); return;
    }
    socket.data.rate.push(now);
    const type = image ? 'image' : file ? 'file' : format === 'code' ? 'code' : 'text';
    const message = {
      id: crypto.randomUUID(), room,
      user: { id: user.id, name: user.name, color: user.color },
      text, format, type, image, file,
      time: new Date(now).toISOString()
    };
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

server.listen(PORT, '0.0.0.0', () => console.log(`Youyou chat listening on 0.0.0.0:${PORT} (${ROOMS.length} rooms / ${ROOM_IDS.size} ids)`));
// 上传请求体过大或 JSON 解析失败时也返回 JSON，方便前端提示
app.use((err, _req, res, _next) => {
  if (!err) return;
  if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: '文件过大，最大 8MB。' });
  console.error('request error:', err.message);
  return res.status(400).json({ ok: false, error: '请求格式不正确。' });
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
