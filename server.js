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
// 私信依赖跨刷新/重连稳定的身份：uid 与校验 key 由浏览器本地生成并长期保存
const identities = new Map();   // uid -> { key, name, color, lastSeen }
const socketsByUid = new Map(); // uid -> Set<socket.id>，同一身份可开多个标签页
const dmHistory = new Map();    // dmId -> [message]
const dmIndex = new Map();      // uid -> Set<dmId>
const UID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_IDENTITIES = 20000;
const origins = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const io = new Server(server, {
  cors: origins.length ? { origin: origins } : undefined,
  maxHttpBufferSize: 2 * 1024 * 1024,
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
// 解析并校验一条消息的内容（房间消息与私信共用）
function buildContent(payload = {}) {
  const format = payload.format === 'code' ? 'code' : 'text';
  const text = cleanMultiline(payload.text, format === 'code' ? 4000 : 1000);
  const uploadedImage = typeof payload.image === 'string' && /^\/uploads\/[a-z0-9-]+\.(png|jpg|gif|webp)$/i.test(payload.image);
  const inlineImage = typeof payload.image === 'string' && payload.image.length <= 600 * 1024 && /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(payload.image);
  const image = uploadedImage || inlineImage ? payload.image : '';
  let file = null;
  if (payload.file && typeof payload.file.url === 'string' && /^\/uploads\/[a-z0-9-]+\.txt$/i.test(payload.file.url)) {
    file = { url: payload.file.url, name: clean(payload.file.name, 80) || '文件.txt', size: Math.max(0, Math.min(Number(payload.file.size) || 0, 50 * 1024 * 1024)) };
  }
  if (!text && !image && !file) return { ok: false, error: '消息不能为空。' };
  return { ok: true, text, format, image, file, type: image ? 'image' : file ? 'file' : format };
}
// 每个连接每分钟最多发送 MAX_MESSAGES_PER_MINUTE 条
function allowSend(socket) {
  const now = Date.now();
  socket.data.rate = (socket.data.rate || []).filter(t => now - t < 60000);
  if (socket.data.rate.length >= MAX_MESSAGES_PER_MINUTE) return false;
  socket.data.rate.push(now);
  return true;
}
function throttle(socket, key, ms) {
  const now = Date.now();
  if (now - (socket.data[key] || 0) < ms) return false;
  socket.data[key] = now;
  return true;
}
function pushCapped(map, key, message, limit) {
  const list = map.get(key) || [];
  list.push(message);
  if (list.length > limit) list.splice(0, list.length - limit);
  map.set(key, list);
}

function roomUsers(room) {
  return [...(rooms.get(room) || [])].map(id => users.get(id)).filter(Boolean)
    .map(({ id, uid, name, color }) => ({ id, uid, name, color }));
}
function presencePayload(room) { return { room, users: roomUsers(room) }; }
function broadcastPresence(room) { io.to(room).emit('presence', presencePayload(room)); }

/* ---------- 私信辅助 ---------- */
function dmIdOf(a, b) { return [a, b].sort().join('~'); }
function partnerOf(dmId, uid) { const [a, b] = dmId.split('~'); return a === uid ? b : a; }
function ensureDm(dmId, a, b) {
  if (!dmHistory.has(dmId)) dmHistory.set(dmId, []);
  if (!dmIndex.has(a)) dmIndex.set(a, new Set());
  if (!dmIndex.has(b)) dmIndex.set(b, new Set());
  dmIndex.get(a).add(dmId);
  dmIndex.get(b).add(dmId);
}
function socketsOf(uid) {
  return [...(socketsByUid.get(uid) || [])].map(id => io.sockets.sockets.get(id)).filter(Boolean);
}
function profileOf(uid) {
  const identity = identities.get(uid);
  if (!identity) return null;
  return { uid, name: identity.name, color: identity.color, online: socketsByUid.has(uid) };
}
// 身份上线/下线时，通知其所有私信伙伴
function announceDmPresence(uid) {
  const profile = profileOf(uid);
  if (!profile) return;
  for (const dmId of dmIndex.get(uid) || []) {
    for (const peer of socketsOf(partnerOf(dmId, uid))) peer.emit('dm:presence', profile);
  }
}
function trimIdentities() {
  const stale = [...identities.entries()]
    .filter(([uid]) => !socketsByUid.has(uid))
    .sort((a, b) => a[1].lastSeen - b[1].lastSeen);
  for (const [uid] of stale.slice(0, Math.max(1000, Math.floor(MAX_IDENTITIES / 10)))) identities.delete(uid);
}

/* ---------- 房间加入/离开 ---------- */
// 仅离开当前房间（切换房间时使用，保留用户与身份）
function leaveRoom(socket, announce) {
  const user = users.get(socket.id), room = socket.data.room;
  if (!room) return;
  socket.data.room = null;
  if (rooms.has(room)) {
    rooms.get(room).delete(socket.id);
    if (!rooms.get(room).size) rooms.delete(room);
    if (announce && user) socket.to(room).emit('notice', { text: `${user.name} 离开了聊天室` });
  }
  socket.leave(room);
  broadcastPresence(room);
}
// 断开连接：离开房间并注销身份的在线连接
function leave(socket) {
  const user = users.get(socket.id), uid = user?.uid || socket.data.uid;
  leaveRoom(socket, true);
  users.delete(socket.id);
  if (!uid) return;
  const set = socketsByUid.get(uid);
  if (set) {
    set.delete(socket.id);
    if (!set.size) socketsByUid.delete(uid);
  }
  const identity = identities.get(uid);
  if (identity) identity.lastSeen = Date.now();
  if (!set || !set.size) announceDmPresence(uid);
}
function sendError(socket, code, message) { socket.emit('app:error', { code, message }); }

io.on('connection', socket => {
  socket.on('join', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, result.code || 'JOIN_REJECTED', result.error); };
    const target = findRoom(payload.room) || findRoom(DEFAULT_ROOM_ID);
    if (!target) { reply({ ok: false, error: '聊天室不存在。' }); return; }
    const name = clean(payload.name, 24) || '新朋友';
    // 稳定身份：uid 让私信在刷新/重连后仍指向同一个人；key 防止他人冒用 uid 读取私信
    const uid = typeof payload.uid === 'string' && UID_RE.test(payload.uid) ? payload.uid : '';
    const key = typeof payload.key === 'string' ? payload.key.slice(0, 80) : '';
    let identity = null;
    if (uid) {
      identity = identities.get(uid);
      if (identity && identity.key && identity.key !== key) {
        reply({ ok: false, code: 'IDENTITY_RESET', error: '身份校验失败，已为你重新生成身份。' });
        return;
      }
      if (!identity) {
        if (identities.size >= MAX_IDENTITIES) trimIdentities();
        identity = { key: '', name, color: '', lastSeen: Date.now() };
        identities.set(uid, identity);
      }
      identity.name = name;
      identity.key = identity.key || key;
    }

    // 已在别的房间：先离开旧房间再进入新房间
    const previous = socket.data.room;
    if (previous && previous !== target.id) leaveRoom(socket, false);

    if (!socket.data.room) {
      if (users.size >= MAX_USERS) { reply({ ok: false, error: '当前在线人数已满，请稍后再试。' }); return; }
      const color = identity?.color || `hsl(${crypto.randomInt(0, 360)} 55% 43%)`;
      if (identity) identity.color = color;
      socket.data.uid = uid;
      users.set(socket.id, { id: socket.id, uid, name, color });
      socket.data.room = target.id;
      socket.data.rate = socket.data.rate || [];
      socket.join(target.id);
      if (!rooms.has(target.id)) rooms.set(target.id, new Set());
      rooms.get(target.id).add(socket.id);
      if (uid) {
        if (!socketsByUid.has(uid)) socketsByUid.set(uid, new Set());
        socketsByUid.get(uid).add(socket.id);
      }
      socket.to(target.id).emit('notice', { text: `${name} 加入了聊天室` });
      if (uid) announceDmPresence(uid);
    } else {
      const user = users.get(socket.id);
      if (user) user.name = name;
      if (uid) announceDmPresence(uid); // 改昵称后让私信伙伴看到新名字
    }

    socket.emit('joined', {
      room: target.id,
      roomInfo: target,
      you: { uid, name, color: users.get(socket.id)?.color || '' },
      users: roomUsers(target.id),
      history: history.get(target.id) || []
    });
    broadcastPresence(target.id);
    reply({ ok: true, room: target.id });
  });

  socket.on('chat', (payload = {}, ack) => {
    const user = users.get(socket.id), room = socket.data.room;
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'MESSAGE_REJECTED', result.error); };
    if (!user || !room) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    const content = buildContent(payload);
    if (!content.ok) { reply(content); return; }
    if (!allowSend(socket)) { reply({ ok: false, error: '发送太频繁，请稍等片刻。' }); return; }
    const message = {
      id: crypto.randomUUID(), room,
      user: { id: user.id, uid: user.uid, name: user.name, color: user.color },
      text: content.text, format: content.format, type: content.type, image: content.image, file: content.file,
      time: new Date().toISOString()
    };
    pushCapped(history, room, message, historyLimit);
    io.to(room).emit('chat', message);
    reply({ ok: true, id: message.id });
  });

  // 正在输入：仅转发给同房间的其他人，服务端限流避免刷屏
  socket.on('typing', (payload = {}) => {
    const user = users.get(socket.id), room = socket.data.room;
    if (!user || !room || !throttle(socket, 'typingAt', 700)) return;
    socket.to(room).emit('typing', { room, name: user.name, typing: payload.typing !== false });
  });

  /* ---------- 私信 ---------- */
  socket.on('dm:open', (payload = {}, ack) => {
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'DM_REJECTED', result.error); };
    const me = users.get(socket.id);
    if (!me || !me.uid) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    const target = typeof payload.with === 'string' && UID_RE.test(payload.with) ? payload.with : '';
    if (!target) { reply({ ok: false, error: '对方不存在。' }); return; }
    if (target === me.uid) { reply({ ok: false, error: '不能给自己发私信。' }); return; }
    if (!identities.has(target)) { reply({ ok: false, error: '对方不在线或已离开。' }); return; }
    const dmId = dmIdOf(me.uid, target);
    ensureDm(dmId, me.uid, target);
    reply({ ok: true, dmId, partner: profileOf(target), messages: dmHistory.get(dmId) });
  });

  socket.on('dm:list', ack => {
    if (typeof ack !== 'function') return;
    const me = users.get(socket.id);
    if (!me || !me.uid) { ack({ ok: true, dms: [] }); return; }
    const dms = [...(dmIndex.get(me.uid) || [])]
      .map(dmId => {
        const list = dmHistory.get(dmId) || [];
        return { dmId, partner: profileOf(partnerOf(dmId, me.uid)), last: list[list.length - 1] || null };
      })
      .filter(item => item.partner);
    dms.sort((a, b) => String(b.last?.time || '').localeCompare(String(a.last?.time || '')));
    ack({ ok: true, dms });
  });

  socket.on('dm:send', (payload = {}, ack) => {
    const me = users.get(socket.id);
    const reply = result => { if (typeof ack === 'function') ack(result); else if (!result.ok) sendError(socket, 'DM_REJECTED', result.error); };
    if (!me || !me.uid || !socket.data.room) { reply({ ok: false, error: '请先加入聊天室。' }); return; }
    const target = typeof payload.to === 'string' && UID_RE.test(payload.to) ? payload.to : '';
    if (!target || target === me.uid) { reply({ ok: false, error: '对方不存在。' }); return; }
    // 对方离线但身份仍已知时允许发送：消息留在服务端，等对方上线后拉取
    if (!identities.has(target)) { reply({ ok: false, error: '对方已离开，消息未送达。' }); return; }
    const content = buildContent(payload);
    if (!content.ok) { reply(content); return; }
    if (!allowSend(socket)) { reply({ ok: false, error: '发送太频繁，请稍等片刻。' }); return; }
    const dmId = dmIdOf(me.uid, target);
    ensureDm(dmId, me.uid, target);
    const message = {
      id: crypto.randomUUID(), dmId, to: target,
      from: { uid: me.uid, name: me.name, color: me.color },
      text: content.text, format: content.format, type: content.type, image: content.image, file: content.file,
      time: new Date().toISOString()
    };
    pushCapped(dmHistory, dmId, message, historyLimit);
    // 发给双方的所有标签页（包含发送方自己，便于多端同步）
    for (const peer of socketsOf(me.uid)) peer.emit('dm', message);
    for (const peer of socketsOf(target)) peer.emit('dm', message);
    reply({ ok: true, id: message.id });
  });

  socket.on('dm:typing', (payload = {}) => {
    const me = users.get(socket.id);
    const target = typeof payload.with === 'string' && UID_RE.test(payload.with) ? payload.with : '';
    if (!me || !me.uid || !target || target === me.uid || !throttle(socket, 'dmTypingAt', 700)) return;
    for (const peer of socketsOf(target)) peer.emit('dm:typing', { from: me.uid, name: me.name, typing: payload.typing !== false });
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
