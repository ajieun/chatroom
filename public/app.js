'use strict';

/* ================= 基础工具 ================= */
const socket = io({ reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 5000 });
const $ = id => document.getElementById(id);
const modal = $('join-modal'), input = $('message-input'), send = $('send-button'), voice = $('voice-button');
const attachButton = $('attach-button'), codeButton = $('code-button'), fileInput = $('file-input');
const attachmentBar = $('attachment-bar'), dropOverlay = $('drop-overlay'), messagesEl = $('messages');
const messagesWrap = messagesEl.closest('.messages-wrap'), typingHint = $('typing-hint'), newMessagesButton = $('new-messages');
const STORAGE_NAME = 'youyou.name', STORAGE_ROOM = 'youyou.room', STORAGE_VIEW = 'youyou.view', STORAGE_UID = 'youyou.uid', STORAGE_KEY = 'youyou.key';
const MAX_ATTACHMENTS = 4, MAX_IMAGE_BYTES = 5 * 1024 * 1024, MAX_FILE_BYTES = 512 * 1024, MAX_RENDERED_MESSAGES = 300;
const INLINE_IMAGE_BYTES = 300 * 1024, COMPRESS_THRESHOLD = 800 * 1024;
const TEXT_FILE_RE = /\.(txt|md|markdown|js|mjs|cjs|ts|tsx|jsx|json|css|scss|html|htm|xml|py|java|c|h|cpp|hpp|go|rs|sh|bash|sql|yml|yaml|log|csv|ini|toml)$/i;
const SERVER_IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;
const UID_RE = /^[A-Za-z0-9_-]{16,64}$/;

let myName = '', myUid = '', myKey = '', currentRoom = '', joined = false, identityResetting = false, identityResets = 0;
let view = { kind: 'room', id: 'hello' }; // 当前会话：房间（room）或私信（dm）
let catalog = { categories: [], rooms: [] };
let attachments = [], codeMode = false, uploading = 0;
let shown = []; // 当前视图已加载的消息（按时间排序）
const renderedIds = new Set();
let renderedCount = 0, lastDayKey = '', stickToBottom = true, unreadBelow = 0;
const conversations = new Map(); // dmId -> { dmId, partner, lastTime, lastText, unread }
let lastPeople = [];
let typingTimer = 0, typingSentAt = 0, typingStopTimer = 0, connectErrorAt = 0, clearConfirmTimer = 0;
let recognition = null, listening = false, speechBuffer = '';
let baseTitle = '遇见';

function toast(text) { const el = $('toast'); el.textContent = text; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2800); }
function initials(name) { return [...(name || '?')].slice(0, 1).join('') || '?'; }
function updateConnection(online, text) { $('connection-state').textContent = text; $('connection-state').classList.toggle('is-offline', !online); }
function readCookie(name) {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const item = part.trim();
    if (item.startsWith(prefix)) {
      try { return decodeURIComponent(item.slice(prefix.length)); } catch { return ''; }
    }
  }
  return '';
}
function safeGet(key) {
  try { const value = localStorage.getItem(key); if (value) return value; } catch { /* 隐私模式回退 cookie */ }
  return readCookie(key);
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 隐私模式忽略 */ }
  document.cookie = `${key}=${encodeURIComponent(value)}; path=/; max-age=31536000; SameSite=Lax`;
}
// 生成 UUID：HTTP（IP 直连）下没有 crypto.randomUUID，用 getRandomValues 兜底
function randomId() {
  if (window.crypto) {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
// 复制文本：HTTPS 用 Clipboard API；HTTP（IP 直连）下 navigator.clipboard 不存在，回退 execCommand
async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* 回退 */ }
  }
  const area = document.createElement('textarea');
  area.value = text; area.setAttribute('readonly', ''); area.className = 'clip-helper';
  document.body.append(area);
  area.select(); area.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}
function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/* ================= 稳定身份（私信依赖） ================= */
function ensureIdentity() {
  myUid = safeGet(STORAGE_UID);
  myKey = safeGet(STORAGE_KEY);
  if (!UID_RE.test(myUid)) { myUid = randomId(); safeSet(STORAGE_UID, myUid); }
  if (myKey.length < 16) { myKey = randomId() + randomId(); safeSet(STORAGE_KEY, myKey); }
}
// 服务端判定身份被冒用/失效时：换一套新身份，并清掉旧身份的私信缓存
async function resetIdentity() {
  myUid = randomId(); myKey = randomId() + randomId();
  safeSet(STORAGE_UID, myUid); safeSet(STORAGE_KEY, myKey);
  conversations.clear();
  await ChatStore.clear();
  await ChatStore.metaSet('dmOwner', myUid);
  if (view.kind === 'dm') { view = { kind: 'room', id: currentRoom || 'hello' }; applyRoomHeader(view.id); }
  shown = []; rebuild();
  renderDmList();
}

/* ================= 会话/视图辅助 ================= */
function convIdOf(kind, id) { return kind === 'dm' ? `dm:${id}` : `room:${id}`; }
function currentConv() { return convIdOf(view.kind, view.id); }
function isViewing(kind, id) { return view.kind === kind && view.id === id; }
function currentPartner() { return view.kind === 'dm' ? conversations.get(view.id)?.partner || null : null; }
function targetRoom() { return view.kind === 'room' ? view.id : (currentRoom || safeGet(STORAGE_ROOM) || 'hello'); }
function parseView(value, fallbackRoom) {
  const match = /^(room|dm):([A-Za-z0-9_~-]+)$/.exec(value || '');
  return match ? { kind: match[1], id: match[2] } : { kind: 'room', id: fallbackRoom };
}
function totalUnread() { let total = 0; conversations.forEach(conv => { total += conv.unread || 0; }); return total; }
function setTitle() { const total = totalUnread(); document.title = total ? `(${total}) ${baseTitle}` : baseTitle; }

/* ================= 加入弹窗 / 个人菜单 ================= */
function openModal(editing = false) {
  closeMenu();
  $('join-title').textContent = editing ? '想换个昵称吗' : '来认识一些新朋友吧';
  $('join-subtitle').textContent = editing ? '修改后其他朋友会看到新昵称。' : '选一个你喜欢的称呼，轻松加入聊天室。';
  modal.hidden = false;
  $('name-input').focus();
  $('name-input').select();
}
function closeModal() { modal.hidden = true; }
function closeMenu() { $('profile-menu').hidden = true; resetClearButton(); }
function resetClearButton() {
  clearTimeout(clearConfirmTimer);
  const button = $('menu-clear-cache');
  button.classList.remove('confirming');
  button.textContent = '清除本地聊天缓存';
}
function roomById(id) { return catalog.rooms.find(room => room.id === id); }

/* ================= 输入区状态 ================= */
function setComposerEnabled(enabled) {
  const on = Boolean(enabled);
  input.disabled = !on; voice.disabled = !on; attachButton.disabled = !on; codeButton.disabled = !on;
  if (!on) showTyping('');
  refreshComposer();
}
function refreshComposer() { send.disabled = !joined || uploading > 0; renderAttachments(); }
function autosize() { input.style.height = '38px'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; }
function setCodeMode(enabled) {
  codeMode = Boolean(enabled);
  codeButton.classList.toggle('active', codeMode);
  updatePlaceholder();
}
function updatePlaceholder() {
  const partner = currentPartner();
  const base = partner ? `给 ${partner.name} 发条私信…（可粘贴图片）` : '说点什么，开启一场有趣的对话…（可直接粘贴图片）';
  input.placeholder = codeMode ? '粘贴或输入代码，将以代码块发送…' : base;
}

/* ================= 聊天室目录与侧栏 ================= */
function renderRoomList(filter = '') {
  const keyword = filter.trim().toLowerCase();
  const list = $('room-list');
  list.replaceChildren();
  catalog.categories.forEach(category => {
    const rooms = catalog.rooms.filter(room => room.category === category.id &&
      (!keyword || room.name.toLowerCase().includes(keyword) || room.desc.toLowerCase().includes(keyword)));
    if (!rooms.length) return;
    const group = document.createElement('div'); group.className = 'room-group';
    const title = document.createElement('div'); title.className = 'room-group-title';
    title.textContent = `${category.emoji} ${category.name}`;
    group.append(title);
    rooms.forEach(room => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'room' + (isViewing('room', room.id) ? ' active' : '');
      button.dataset.roomId = room.id;
      const icon = document.createElement('span'); icon.className = 'room-icon'; icon.textContent = room.emoji;
      const body = document.createElement('span'); body.className = 'room-body';
      const name = document.createElement('b'); name.textContent = room.name;
      const desc = document.createElement('small'); desc.textContent = room.desc;
      body.append(name, desc);
      const count = document.createElement('i'); count.className = 'room-count'; count.textContent = room.online ? String(room.online) : '';
      button.append(icon, body, count);
      button.addEventListener('click', () => { if (isViewing('room', room.id)) return; switchRoom(room.id); });
      group.append(button);
    });
    list.append(group);
  });
  if (!list.children.length) {
    const empty = document.createElement('p'); empty.className = 'room-empty'; empty.textContent = '没有匹配的聊天室';
    list.append(empty);
  }
}
async function loadCatalog() {
  try {
    const response = await fetch('/api/rooms');
    if (!response.ok) throw new Error('catalog');
    catalog = await response.json();
  } catch {
    toast('聊天室列表加载失败，正在重试…');
    setTimeout(loadCatalog, 3000);
    return;
  }
  renderRoomList($('room-search').value);
  renderMobileRoomSelect();
}
function renderMobileRoomSelect() {
  const select = $('mobile-room-select'); if (!select) return;
  select.replaceChildren();
  catalog.categories.forEach(category => {
    const group = document.createElement('optgroup'); group.label = `${category.emoji} ${category.name}`;
    catalog.rooms.filter(room => room.category === category.id).forEach(room => {
      const option = document.createElement('option'); option.value = room.id; option.textContent = room.name;
      group.append(option);
    });
    select.append(group);
  });
  select.value = view.kind === 'room' ? view.id : currentRoom;
}
function refreshRoomCounts() { loadCatalog(); }

/* ================= 视图切换 ================= */
function applyRoomHeader(roomId) {
  const room = roomById(roomId);
  if (room) {
    $('room-title').textContent = room.name;
    $('room-emoji').textContent = room.emoji;
    $('room-headline').textContent = room.name;
    $('room-desc').textContent = room.desc;
  }
  baseTitle = `${room?.name || '聊天室'} · 遇见`;
  setTitle();
  const mobileSelect = $('mobile-room-select'); if (mobileSelect) mobileSelect.value = roomId;
  renderRoomList($('room-search').value);
}
function applyDmHeader(conv) {
  const partner = conv.partner || { name: '对方', online: false };
  $('room-title').textContent = partner.name;
  $('room-emoji').textContent = initials(partner.name);
  $('room-headline').textContent = `和 ${partner.name} 的私密对话`;
  $('room-desc').textContent = '这里只有你们两个人，聊点想聊的吧。';
  $('online-count').textContent = partner.online ? '对方在线' : '对方离线，消息会在上线后收到';
  baseTitle = `与 ${partner.name} 的私信 · 遇见`;
  setTitle();
  renderRoomList($('room-search').value);
}
// 进入房间视图：先渲染本地缓存（秒开），再加入房间并合并服务端历史
async function openRoomView(roomId) {
  view = { kind: 'room', id: roomId };
  safeSet(STORAGE_VIEW, `room:${roomId}`);
  closeSheet(); closeMenu();
  applyRoomHeader(roomId);
  safeSet(STORAGE_ROOM, roomId);
  renderPeople(lastPeople);
  updatePlaceholder();
  shown = [];
  rebuild();
  const cached = await ChatStore.load(currentConv());
  if (!isViewing('room', roomId)) return;
  // 服务端历史可能已先一步到达：只补充缓存里更早的消息，避免覆盖
  if (shown.length) mergeMessages(cached, { cache: false });
  else { shown = cached; rebuild(); }
}
function switchRoom(roomId) {
  if (!roomById(roomId)) return;
  openRoomView(roomId);
  if (!myName) openModal();
  else joinRoom(roomId);
}
function joinRoom(target) {
  if (!myName) { openModal(); return; }
  const room = roomById(target) ? target : (targetRoom() || 'hello');
  if (!socket.connected) {
    updateConnection(false, '正在连接服务器…');
    toast('正在连接服务器，请稍候…');
    return;
  }
  setJoinPending(true);
  socket.emit('join', { name: myName, room, uid: myUid, key: myKey }, result => {
    setJoinPending(false);
    if (!result) { toast('加入失败，请稍后重试'); return; }
    if (result.code === 'IDENTITY_RESET' && !identityResetting && identityResets < 2) {
      identityResetting = true;
      identityResets += 1;
      resetIdentity().finally(() => { identityResetting = false; joinRoom(room); });
      return;
    }
    if (!result.ok) { toast(result.error || '加入失败，请稍后重试'); return; }
    joined = true;
    closeModal();
    setComposerEnabled(true);
    if (view.kind === 'room') input.focus();
  });
}
function setJoinPending(pending) {
  const button = $('join-button');
  button.disabled = pending;
  button.textContent = pending ? '正在进入…' : '进入聊天室 →';
}

/* ---------- 加入弹窗 ---------- */
function submitJoin(event) {
  if (event) event.preventDefault();
  const name = $('name-input').value.trim().slice(0, 24);
  if (!name) { toast('请先填写昵称'); $('name-input').focus(); return; }
  if (!$('adult-consent').checked) { toast('请先勾选“我已年满 18 周岁”'); return; }
  myName = name;
  safeSet(STORAGE_NAME, myName);
  $('my-name').textContent = myName;
  $('my-avatar').textContent = initials(myName);
  joinRoom(targetRoom());
}

/* ================= 附件：选择 / 粘贴 / 拖拽 / 上传 ================= */
function addAttachment(meta) {
  if (attachments.length >= MAX_ATTACHMENTS) { toast(`一次最多发送 ${MAX_ATTACHMENTS} 个附件`); return; }
  attachments.push(meta);
  renderAttachments();
}
function removeAttachment(index) { attachments.splice(index, 1); renderAttachments(); }
function renderAttachments() {
  attachmentBar.replaceChildren();
  if (!attachments.length && !uploading) { attachmentBar.hidden = true; return; }
  attachmentBar.hidden = false;
  attachments.forEach((item, index) => {
    const chip = document.createElement('div'); chip.className = 'attachment-chip';
    if (item.kind === 'image') {
      const img = document.createElement('img'); img.src = item.url; img.alt = item.name; chip.append(img);
    } else {
      const icon = document.createElement('span'); icon.className = 'attach-icon'; icon.textContent = '📄'; chip.append(icon);
    }
    const name = document.createElement('span'); name.className = 'attach-name'; name.textContent = item.name; name.title = item.name;
    const size = document.createElement('small'); size.textContent = formatSize(item.size) + (item.inline ? ' · 内嵌' : '');
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = '移除';
    remove.addEventListener('click', () => removeAttachment(index));
    chip.append(name, size, remove);
    attachmentBar.append(chip);
  });
  if (uploading) {
    const status = document.createElement('div'); status.className = 'upload-status'; status.textContent = `正在处理 ${uploading} 个文件…`;
    attachmentBar.append(status);
  }
}
function fileToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('读取失败'));
    reader.readAsDataURL(blob);
  });
}
function isImageFile(file) { return /^image\//i.test(file.type || '') || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(file.name || ''); }
function canRasterize() { return typeof document.createElement('canvas').getContext === 'function'; }
// 解码图片：优先 createImageBitmap，不支持时用 <img>
async function decodeImage(file) {
  if (typeof window.createImageBitmap === 'function') {
    try { return await window.createImageBitmap(file); } catch { /* 继续尝试 <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('decode failed'));
      img.src = url;
    });
  } finally { URL.revokeObjectURL(url); }
}
function rasterize(source, { maxDim = 1600, type = 'image/jpeg', quality = 0.85, background = null } = {}) {
  const scale = Math.min(1, maxDim / Math.max(source.width || 1, source.height || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((source.width || 1) * scale));
  canvas.height = Math.max(1, Math.round((source.height || 1) * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}
// 把各种来源的图片（截图、剪贴板、相册、SVG/BMP/AVIF）统一成服务端接受的格式与体积
async function normalizeImage(file) {
  if (!isImageFile(file)) return file;
  const type = (file.type || '').toLowerCase();
  if (type === 'image/gif') {
    if (file.size > MAX_IMAGE_BYTES) { toast(`动图超过 ${formatSize(MAX_IMAGE_BYTES)}，无法发送`); return null; }
    return file; // 动图不转码，保留动画
  }
  const supported = SERVER_IMAGE_TYPES.test(type);
  if (supported && file.size <= COMPRESS_THRESHOLD) return file; // 已经够小，直接上传
  if (!canRasterize()) {
    if (supported && file.size <= MAX_IMAGE_BYTES) return file;
    toast('当前浏览器无法处理这张图片，请转成 JPG/PNG 后发送');
    return null;
  }
  let source = null;
  try { source = await decodeImage(file); } catch { source = null; }
  if (!source || !source.width || !source.height) {
    if (source && source.close) source.close();
    toast('图片解码失败，请换一张试试');
    return null;
  }
  try {
    const keepAlpha = /png|svg/.test(type) || !type;
    let blob = keepAlpha ? await rasterize(source, { type: 'image/png' }) : null;
    if (!blob || blob.size > COMPRESS_THRESHOLD) blob = await rasterize(source, { type: 'image/jpeg', quality: 0.85, background: '#fff' });
    if (blob && blob.size > MAX_IMAGE_BYTES) blob = await rasterize(source, { maxDim: 1024, type: 'image/jpeg', quality: 0.7, background: '#fff' });
    if (!blob || blob.size > MAX_IMAGE_BYTES) { toast(`图片压缩后仍超过 ${formatSize(MAX_IMAGE_BYTES)}，无法发送`); return null; }
    if (supported && blob.size >= file.size) return file; // 没压小就用原图
    const base = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${base}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, { type: blob.type, lastModified: Date.now() });
  } finally { if (source.close) source.close(); }
}
async function uploadFile(file) {
  const image = isImageFile(file);
  if (image && !SERVER_IMAGE_TYPES.test(file.type)) { toast('暂不支持该图片格式，请转成 JPG/PNG 后发送'); return null; }
  const limit = image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (file.size > limit) { toast(`${file.name || '文件'} 超过 ${formatSize(limit)}，无法上传`); return null; }
  if (!image && !TEXT_FILE_RE.test(file.name)) { toast('仅支持图片或常见文本/代码文件'); return null; }
  let data;
  try { data = await fileToDataUrl(file); } catch { toast('读取文件失败'); return null; }
  try {
    const response = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name || '图片', data })
    });
    if (response.status === 404) { toast('服务器版本过旧，请重新部署后再上传'); return null; }
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) { toast(result.error || '上传失败'); return null; }
    return result;
  } catch {
    toast('上传失败，请检查网络');
    return null;
  }
}
function inlineMeta(file, data, size = file.size) { return { ok: true, url: data, name: file.name || '图片', size, kind: 'image', inline: true }; }
// 上传接口不可用时的兜底：把图片压到很小，直接以 data URL 内嵌在消息里发送
async function inlineFallback(file) {
  if (!isImageFile(file) || !canRasterize()) return null;
  let source = null;
  try {
    if (file.size <= INLINE_IMAGE_BYTES && SERVER_IMAGE_TYPES.test(file.type)) return inlineMeta(file, await fileToDataUrl(file));
    source = await decodeImage(file);
    if (!source || !source.width) return null;
    for (const options of [{ maxDim: 1280, quality: 0.7 }, { maxDim: 960, quality: 0.55 }, { maxDim: 720, quality: 0.45 }]) {
      const blob = await rasterize(source, { type: 'image/jpeg', background: '#fff', ...options });
      if (blob && blob.size <= INLINE_IMAGE_BYTES) return inlineMeta(file, await fileToDataUrl(blob), blob.size);
    }
    return null;
  } catch { return null; } finally { if (source && source.close) source.close(); }
}
async function handleFiles(fileList) {
  if (!joined) { toast('请先加入聊天室再发送文件'); return; }
  const incoming = [...fileList].filter(file => file && file.size > 0);
  if (!incoming.length) { toast('没有可发送的文件'); return; }
  const slots = Math.max(0, MAX_ATTACHMENTS - attachments.length);
  if (!slots) { toast(`一次最多发送 ${MAX_ATTACHMENTS} 个附件`); return; }
  const list = incoming.slice(0, slots);
  if (incoming.length > slots) toast(`一次最多发送 ${MAX_ATTACHMENTS} 个附件，已取前 ${slots} 个`);
  uploading += list.length;
  refreshComposer();
  try {
    for (const original of list) {
      const file = await normalizeImage(original);
      if (!file) continue;
      let meta = await uploadFile(file);
      if (!meta && isImageFile(file)) meta = await inlineFallback(file);
      if (meta) addAttachment(meta);
    }
  } finally {
    uploading = Math.max(0, uploading - list.length);
    refreshComposer();
    if (joined) input.focus();
  }
}
function dataUrlToFile(dataUrl) {
  const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl || '');
  if (!match) return null;
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const type = match[1].toLowerCase();
    const ext = type === 'image/jpeg' ? 'jpg' : type === 'svg+xml' ? 'svg' : type.split('/')[1];
    return new File([bytes], `粘贴图片.${ext}`, { type });
  } catch { return null; }
}
// 从剪贴板事件里尽量提取图片：items、files、以及富文本 HTML 里的 data URL 图片
function clipboardFiles(event) {
  const data = event.clipboardData;
  if (!data) return [];
  const files = [];
  for (const item of data.items || []) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (file && file.size > 0) files.push(file);
  }
  for (const file of data.files || []) if (file && file.size > 0 && !files.includes(file)) files.push(file);
  if (!files.length) {
    const html = typeof data.getData === 'function' ? data.getData('text/html') : '';
    for (const match of (html || '').matchAll(/<img[^>]+src=["'](data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]+)["']/gi)) {
      const file = dataUrlToFile(match[1]);
      if (file) files.push(file);
    }
  }
  return files;
}

/* ================= 消息发送 ================= */
function emitChat(payload) {
  return new Promise(resolve => {
    const partner = currentPartner();
    socket.emit(partner ? 'dm:send' : 'chat', partner ? { to: partner.uid, ...payload } : payload, resolve);
  });
}
async function sendMessage() {
  if (!joined || uploading > 0 || !socket.connected) return;
  const draft = input.value.trim();
  if (!draft && !attachments.length) return;
  if (view.kind === 'dm' && !currentPartner()) { toast('对方信息缺失，无法发送私信'); return; }
  send.disabled = true;
  const list = attachments.slice();
  attachments = [];
  const failedItems = [];
  let failedText = false;
  try {
    if (list.length) {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const withText = i === 0 ? draft : '';
        const result = await emitChat({
          text: withText,
          image: item.kind === 'image' ? item.url : '',
          file: item.kind === 'file' ? { url: item.url, name: item.name, size: item.size } : null
        });
        if (!result?.ok) { failedItems.push(item); if (withText) failedText = true; toast(result?.error || '发送失败'); }
      }
    } else {
      const result = await emitChat({ text: draft, format: codeMode ? 'code' : 'text' });
      if (!result?.ok) { failedText = true; toast(result?.error || '发送失败，请重试'); }
    }
  } finally {
    // 失败时把文字与附件留在输入区，避免内容丢失
    if (!failedText && input.value.trim() === draft) input.value = '';
    failedItems.forEach(addAttachment);
    if (!failedText) setCodeMode(false);
    emitTyping(false);
    autosize();
    refreshComposer();
    input.focus();
  }
}
function emitTyping(flag) {
  if (!joined || !socket.connected) return;
  const partner = currentPartner();
  if (partner) socket.emit('dm:typing', { with: partner.uid, typing: flag });
  else socket.emit('typing', { typing: flag });
}

/* ================= 消息渲染 ================= */
function messageAuthor(message) { return message.user || message.from || { name: '有人', color: '#718b79', uid: '' }; }
function isMine(message) {
  const author = messageAuthor(message);
  return author.uid ? author.uid === myUid : author.name === myName;
}
function dayKey(time) { const d = new Date(time); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(time) {
  const now = new Date();
  if (dayKey(time) === dayKey(now)) return '今天';
  if (dayKey(time) === dayKey(new Date(now.getTime() - 86400000))) return '昨天';
  return new Date(time).toLocaleDateString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
}
function buildMessageNode(message) {
  const author = messageAuthor(message), mine = isMine(message);
  const row = document.createElement('div');
  row.className = 'message' + (mine ? ' mine' : '');
  row.dataset.id = message.id;
  const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(author.name); avatar.style.background = `${author.color}20`; avatar.style.color = author.color;
  const bubble = document.createElement('div'); bubble.className = 'bubble';
  const meta = document.createElement('div'); meta.className = 'msg-meta';
  const name = document.createElement('span'); name.textContent = mine ? '我' : author.name;
  const time = document.createElement('time'); time.dateTime = message.time; time.textContent = new Date(message.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  meta.append(name, time);
  bubble.append(meta);

  const type = message.type || (message.image ? 'image' : message.file ? 'file' : message.format === 'code' ? 'code' : 'text');
  if (type === 'image' && message.image) {
    const wrap = document.createElement('div'); wrap.className = 'msg-image';
    const img = document.createElement('img'); img.src = message.image; img.alt = message.text || '图片'; img.loading = 'lazy'; img.decoding = 'async';
    img.addEventListener('load', () => { if (stickToBottom) scrollToBottom(); });
    img.addEventListener('error', () => { wrap.classList.add('is-broken'); });
    img.addEventListener('click', () => window.open(message.image, '_blank', 'noopener'));
    wrap.append(img); bubble.append(wrap);
  } else if (type === 'file' && message.file) {
    const link = document.createElement('a'); link.className = 'msg-file'; link.href = message.file.url; link.download = message.file.name || '文件';
    const icon = document.createElement('span'); icon.className = 'file-icon'; icon.textContent = '📄';
    const info = document.createElement('span');
    const fileName = document.createElement('b'); fileName.textContent = message.file.name || '文件';
    const fileSize = document.createElement('small'); fileSize.textContent = formatSize(message.file.size);
    info.append(fileName, fileSize); link.append(icon, info); bubble.append(link);
  } else if (type === 'code') {
    const wrap = document.createElement('div'); wrap.className = 'msg-code-wrap';
    const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'copy-code'; copy.textContent = '复制';
    copy.addEventListener('click', async () => {
      const ok = await copyText(message.text);
      copy.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { copy.textContent = '复制'; }, 1500);
      if (!ok) toast('复制失败，请手动选择文本');
    });
    const pre = document.createElement('pre'); pre.className = 'msg-code';
    const code = document.createElement('code'); code.textContent = message.text; pre.append(code);
    wrap.append(copy, pre); bubble.append(wrap);
  } else {
    const wrap = document.createElement('div'); wrap.className = 'msg-text-wrap';
    const text = document.createElement('div'); text.className = 'msg-text'; text.textContent = message.text;
    const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'copy-text'; copy.textContent = '复制';
    copy.addEventListener('click', async () => {
      const ok = await copyText(message.text || '');
      copy.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { copy.textContent = '复制'; }, 1500);
      if (!ok) toast('复制失败，请手动选择文本');
    });
    wrap.append(text, copy); bubble.append(wrap);
  }
  if ((type === 'image' || type === 'file') && message.text) {
    const caption = document.createElement('div'); caption.className = 'msg-caption'; caption.textContent = message.text; bubble.append(caption);
  }
  row.append(avatar, bubble);
  return row;
}
function appendNode(message) {
  const key = dayKey(message.time);
  if (key !== lastDayKey) {
    lastDayKey = key;
    const divider = document.createElement('div'); divider.className = 'day-divider'; divider.textContent = dayLabel(message.time);
    messagesEl.append(divider);
  }
  messagesEl.append(buildMessageNode(message));
  renderedIds.add(message.id);
  renderedCount++;
}
function trimRendered() {
  while (renderedCount > MAX_RENDERED_MESSAGES) {
    const old = messagesEl.querySelector('.message');
    if (!old) break;
    renderedIds.delete(old.dataset.id);
    old.remove();
    renderedCount--;
  }
  while (messagesEl.firstElementChild?.classList.contains('day-divider') && messagesEl.firstElementChild.nextElementSibling?.classList.contains('day-divider')) {
    messagesEl.firstElementChild.remove();
  }
}
function updateWelcomeState() { messagesWrap.classList.toggle('has-messages', shown.length > 0); }
function atBottom() { return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80; }
function scrollToBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }
function showNewMessages() { newMessagesButton.hidden = false; newMessagesButton.textContent = unreadBelow > 1 ? `↓ ${unreadBelow} 条新消息` : '↓ 有新消息'; }
function hideNewMessages() { newMessagesButton.hidden = true; }
function rebuild() {
  messagesEl.replaceChildren();
  renderedIds.clear();
  renderedCount = 0;
  lastDayKey = '';
  unreadBelow = 0;
  hideNewMessages();
  for (const message of shown) appendNode(message);
  updateWelcomeState();
  stickToBottom = true;
  scrollToBottom();
}
const byTime = (a, b) => String(a.time).localeCompare(String(b.time)) || String(a.id).localeCompare(String(b.id));
// 合并新消息：去重、按时间排序、写缓存；默认只追加，乱序时整体重绘
function mergeMessages(incoming, { cache = true } = {}) {
  const known = new Set(shown.map(message => message.id));
  const fresh = (incoming || []).filter(message => message && message.id && !known.has(message.id));
  if (!fresh.length) return;
  const lastTime = shown.length ? shown[shown.length - 1].time : '';
  shown = shown.concat(fresh).sort(byTime);
  if (shown.length > MAX_RENDERED_MESSAGES) shown = shown.slice(-MAX_RENDERED_MESSAGES);
  if (cache) ChatStore.append(currentConv(), fresh);
  if (renderedCount === 0 || fresh.some(message => message.time < lastTime)) { rebuild(); return; }
  const stick = stickToBottom;
  for (const message of fresh) appendNode(message);
  trimRendered();
  updateWelcomeState();
  if (stick) scrollToBottom(); else { unreadBelow += fresh.length; showNewMessages(); }
}
function addNotice(text) {
  if (view.kind !== 'room') return;
  const note = document.createElement('div'); note.className = 'notice'; note.textContent = text;
  messagesEl.append(note);
  if (stickToBottom) scrollToBottom();
}
function showTyping(text) {
  clearTimeout(typingTimer);
  typingHint.textContent = text;
  typingHint.classList.toggle('show', Boolean(text));
  if (text) typingTimer = setTimeout(() => showTyping(''), 2600);
}

/* ================= 在线成员 ================= */
function personRow(person) {
  const mine = person.uid ? person.uid === myUid : person.name === myName;
  const row = document.createElement('button'); row.type = 'button';
  row.className = 'person' + (mine ? ' me' : '');
  row.disabled = mine || !person.uid;
  if (!mine && person.uid) { row.title = `给 ${person.name} 发私信`; row.addEventListener('click', () => openDmWith(person)); }
  const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(person.name); avatar.style.background = `${person.color}20`; avatar.style.color = person.color;
  const info = document.createElement('div');
  const name = document.createElement('div'); name.className = 'person-name'; name.textContent = person.name + (mine ? '（我）' : '');
  const state = document.createElement('div'); state.className = 'person-state'; state.textContent = mine ? '这是我' : person.uid ? '点击发私信' : '在线';
  const action = document.createElement('span'); action.className = 'person-action'; action.textContent = '✉';
  info.append(name, state); row.append(avatar, info, action);
  return row;
}
function renderPeople(people) {
  lastPeople = people || [];
  if (view.kind === 'room') {
    $('people-count').textContent = lastPeople.length;
    $('online-count').textContent = `${lastPeople.length} 位朋友在线`;
  }
  const list = $('people-list'); list.replaceChildren();
  const sheetList = $('sheet-people'); sheetList.replaceChildren();
  lastPeople.forEach(person => { list.append(personRow(person)); sheetList.append(personRow(person)); });
  if (!lastPeople.length) {
    const empty = document.createElement('p'); empty.className = 'dm-empty'; empty.textContent = '暂时没有其他人在线';
    list.append(empty); sheetList.append(empty.cloneNode(true));
  }
}

/* ================= 私信 ================= */
function previewOf(message) {
  if (!message) return '';
  if (message.type === 'image') return message.text ? `[图片] ${message.text}` : '[图片]';
  if (message.type === 'file') return `[文件] ${message.file?.name || ''}`;
  return String(message.text || '').replace(/\s+/g, ' ').slice(0, 40);
}
function dmRow(conv) {
  const partner = conv.partner || { name: '对方', color: '#718b79', online: false };
  const row = document.createElement('button'); row.type = 'button';
  row.className = 'dm-row' + (isViewing('dm', conv.dmId) ? ' active' : '') + (conv.unread ? ' unread' : '');
  row.dataset.dmId = conv.dmId;
  const avatar = document.createElement('span'); avatar.className = 'avatar' + (partner.online ? ' online' : ''); avatar.textContent = initials(partner.name); avatar.style.background = `${partner.color}20`; avatar.style.color = partner.color;
  const body = document.createElement('span'); body.className = 'dm-body';
  const name = document.createElement('b'); name.textContent = partner.name;
  const preview = document.createElement('small'); preview.textContent = conv.lastText || '点击开始聊天';
  body.append(name, preview);
  row.append(avatar, body);
  if (conv.unread) {
    const badge = document.createElement('i'); badge.className = 'dm-badge'; badge.textContent = conv.unread > 99 ? '99+' : String(conv.unread);
    row.append(badge);
  } else if (conv.lastTime) {
    const time = document.createElement('time'); time.className = 'dm-time'; time.textContent = new Date(conv.lastTime).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    row.append(time);
  }
  row.addEventListener('click', () => showDm(conv.dmId));
  return row;
}
function renderDmList() {
  const items = [...conversations.values()].sort((a, b) => String(b.lastTime || '').localeCompare(String(a.lastTime || '')));
  const fill = container => {
    container.replaceChildren();
    if (!items.length) {
      const hint = document.createElement('p'); hint.className = 'dm-empty'; hint.textContent = '点击在线成员，即可发起 1v1 私信';
      container.append(hint);
      return;
    }
    items.forEach(conv => container.append(dmRow(conv)));
  };
  fill($('dm-list'));
  fill($('sheet-dm-list'));
  const total = totalUnread();
  const badge = $('dm-unread-total');
  badge.hidden = !total;
  badge.textContent = total > 99 ? '99+' : String(total);
  const sheetButton = $('dm-sheet-button');
  sheetButton.classList.toggle('has-unread', total > 0);
  sheetButton.dataset.unread = total ? (total > 99 ? '99+' : String(total)) : '';
  setTitle();
}
let persistTimerId = 0;
function persistConversations() {
  clearTimeout(persistTimerId);
  persistTimerId = setTimeout(flushConversations, 300);
}
function flushConversations() {
  clearTimeout(persistTimerId);
  ChatStore.metaSet('dmConversations', [...conversations]);
}
// 关闭/切到后台时立即落盘，避免防抖窗口内的最后一次更新丢失
window.addEventListener('pagehide', flushConversations);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushConversations(); });
async function loadConversations() {
  const owner = await ChatStore.metaGet('dmOwner');
  // 换了身份（清过浏览器数据/被重置）时，旧身份的私信缓存不再属于当前用户
  if (owner && owner !== myUid) await ChatStore.clear();
  await ChatStore.metaSet('dmOwner', myUid);
  const saved = owner && owner !== myUid ? null : await ChatStore.metaGet('dmConversations');
  conversations.clear();
  (saved || []).forEach(([dmId, conv]) => conversations.set(dmId, conv));
}
function loadDmList() {
  if (!socket.connected || !joined) return;
  socket.emit('dm:list', result => {
    if (!result?.ok) return;
    let changed = false;
    for (const item of result.dms || []) {
      if (!item.partner) continue;
      const conv = conversations.get(item.dmId) || { dmId: item.dmId, partner: item.partner, lastTime: '', lastText: '', unread: 0 };
      conv.partner = { ...conv.partner, ...item.partner };
      const last = item.last;
      if (last && last.time > (conv.lastTime || '')) {
        const mine = last.from?.uid === myUid;
        conv.lastTime = last.time;
        conv.lastText = (mine ? '我：' : '') + previewOf(last);
        if (!mine && !isViewing('dm', item.dmId)) conv.unread = (conv.unread || 0) + 1;
      }
      conversations.set(item.dmId, conv);
      changed = true;
    }
    if (changed) { renderDmList(); persistConversations(); }
  });
}
function markDmRead(dmId) {
  const conv = conversations.get(dmId);
  if (!conv || !conv.unread) return;
  conv.unread = 0;
  renderDmList();
  persistConversations();
}
function openDmWith(person) {
  if (!person?.uid) { toast('对方暂不支持私信'); return; }
  socket.emit('dm:open', { with: person.uid }, result => {
    if (!result?.ok) { toast(result?.error || '无法发起私信'); return; }
    const conv = conversations.get(result.dmId) || { dmId: result.dmId, partner: result.partner, lastTime: '', lastText: '', unread: 0 };
    conv.partner = { ...conv.partner, ...result.partner };
    conversations.set(result.dmId, conv);
    persistConversations();
    showDm(result.dmId, result.messages || []);
  });
}
async function showDm(dmId, serverMessages) {
  const conv = conversations.get(dmId);
  if (!conv) return;
  view = { kind: 'dm', id: dmId };
  safeSet(STORAGE_VIEW, `dm:${dmId}`);
  applyDmHeader(conv);
  closeSheet();
  closeMenu();
  conv.unread = 0;
  renderDmList();
  persistConversations();
  updatePlaceholder();
  shown = [];
  rebuild();
  const cached = await ChatStore.load(currentConv());
  if (!isViewing('dm', dmId)) return;
  if (shown.length) mergeMessages(cached, { cache: false });
  else { shown = cached; rebuild(); }
  if (serverMessages?.length) mergeMessages(serverMessages);
  else openCurrentDm();
}
// 向服务端拉取当前私信的最新历史与对方在线状态
function openCurrentDm() {
  if (view.kind !== 'dm' || !joined || !socket.connected) return;
  const dmId = view.id, conv = conversations.get(dmId);
  if (!conv) return;
  socket.emit('dm:open', { with: conv.partner.uid }, result => {
    if (!result?.ok) { if (result) toast(result.error || '无法打开私信'); return; }
    const latest = conversations.get(dmId);
    if (!latest) return;
    latest.partner = { ...latest.partner, ...result.partner };
    persistConversations();
    renderDmList();
    if (!isViewing('dm', dmId)) return;
    applyDmHeader(latest);
    mergeMessages(result.messages || []);
    markDmRead(dmId);
  });
}

/* ================= Socket 事件 ================= */
socket.on('connect', () => {
  updateConnection(true, '已连接');
  setJoinPending(false);
  if (myName) joinRoom(targetRoom());
});
socket.on('disconnect', () => {
  joined = false;
  setComposerEnabled(false);
  setJoinPending(false);
  showTyping('');
  updateConnection(false, '连接中断，正在重连…');
});
socket.on('joined', data => {
  joined = true;
  setJoinPending(false);
  closeModal();
  setComposerEnabled(true);
  currentRoom = data.room;
  safeSet(STORAGE_ROOM, data.room);
  if (view.kind === 'room' && view.id !== data.room) { view = { kind: 'room', id: data.room }; safeSet(STORAGE_VIEW, `room:${data.room}`); }
  if (view.kind === 'room') {
    applyRoomHeader(data.room);
    ChatStore.load(currentConv()).then(cached => {
      if (!isViewing('room', data.room)) return;
      if (!shown.length) { shown = cached; rebuild(); }
      else mergeMessages(cached, { cache: false });
      mergeMessages(data.history || []);
    });
  } else {
    ChatStore.append(`room:${data.room}`, data.history || []);
    openCurrentDm();
  }
  renderPeople(data.users || []);
  refreshRoomCounts();
  loadDmList();
});
socket.on('presence', data => {
  if (data.room === currentRoom) renderPeople(data.users || []);
});
socket.on('chat', message => {
  if (!message || message.room !== currentRoom) return;
  if (isViewing('room', message.room)) mergeMessages([message]);
  else ChatStore.append(`room:${message.room}`, [message]);
});
socket.on('dm', message => {
  if (!message?.dmId) return;
  const mine = message.from?.uid === myUid;
  let conv = conversations.get(message.dmId);
  if (!conv) {
    conv = { dmId: message.dmId, partner: mine ? null : { ...message.from, online: true }, lastTime: '', lastText: '', unread: 0 };
    conversations.set(message.dmId, conv);
  }
  conv.lastTime = message.time;
  conv.lastText = (mine ? '我：' : '') + previewOf(message);
  if (!mine && !isViewing('dm', message.dmId)) conv.unread = (conv.unread || 0) + 1;
  ChatStore.append(`dm:${message.dmId}`, [message]);
  renderDmList();
  persistConversations();
  if (isViewing('dm', message.dmId)) { mergeMessages([message]); if (!mine) markDmRead(message.dmId); }
  else if (!mine) toast(`${message.from?.name || '对方'}：${previewOf(message)}`);
});
socket.on('dm:presence', profile => {
  if (!profile?.uid) return;
  let changed = false;
  conversations.forEach(conv => {
    if (conv.partner?.uid === profile.uid) { conv.partner = { ...conv.partner, ...profile }; changed = true; }
  });
  if (!changed) return;
  renderDmList();
  persistConversations();
  if (view.kind === 'dm' && conversations.get(view.id)?.partner?.uid === profile.uid) applyDmHeader(conversations.get(view.id));
});
socket.on('typing', data => {
  if (view.kind === 'room' && data.room === view.id && data.typing) showTyping(`${data.name} 正在输入…`);
});
socket.on('dm:typing', data => {
  const conv = conversations.get(view.id);
  if (view.kind === 'dm' && data.typing && conv && conv.partner?.uid === data.from) showTyping(`${data.name} 正在输入…`);
});
socket.on('notice', data => addNotice(data.text));
socket.on('app:error', data => toast(data.message));
socket.on('connect_error', () => {
  updateConnection(false, '正在重新连接…');
  const now = Date.now();
  if (now - connectErrorAt > 5000) { connectErrorAt = now; toast('连接暂时中断，正在尝试重连…'); }
});

/* ================= 事件绑定 ================= */
send.addEventListener('click', sendMessage);
attachButton.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = ''; });
codeButton.addEventListener('click', () => setCodeMode(!codeMode));
input.addEventListener('input', () => {
  autosize();
  if (!joined || !input.value) return;
  const now = Date.now();
  if (now - typingSentAt > 1500) { typingSentAt = now; emitTyping(true); }
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(() => { if (!input.value) emitTyping(false); }, 3000);
});
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendMessage(); }
});
messagesEl.addEventListener('scroll', () => {
  stickToBottom = atBottom();
  if (stickToBottom) { unreadBelow = 0; hideNewMessages(); }
});
newMessagesButton.addEventListener('click', () => { scrollToBottom(); stickToBottom = true; unreadBelow = 0; hideNewMessages(); });

$('join-form').addEventListener('submit', submitJoin);
$('join-button').addEventListener('click', submitJoin);
$('name-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submitJoin(); }
});
$('adult-consent').addEventListener('change', event => { if (event.target.checked) $('name-input').focus(); });
modal.addEventListener('click', event => { if (event.target === modal && joined) closeModal(); });

document.addEventListener('paste', event => {
  if (!joined) { if (clipboardFiles(event).length) toast('请先加入聊天室再粘贴图片'); return; }
  const files = clipboardFiles(event);
  if (files.length) { event.preventDefault(); handleFiles(files); return; }
  if (event.target !== input) return;
  const text = event.clipboardData?.getData('text/plain') || '';
  const fence = text.trim().match(/^```([\w+#.-]*)\r?\n([\s\S]*?)\r?\n```$/);
  if (fence) {
    event.preventDefault();
    input.value = input.value ? `${input.value.trimEnd()}\n${fence[2]}` : fence[2];
    autosize();
    setCodeMode(true);
    toast('已识别为代码块，将按代码格式发送');
  }
});
let dragDepth = 0;
document.addEventListener('dragenter', event => {
  if (!joined || ![...(event.dataTransfer?.types || [])].includes('Files')) return;
  event.preventDefault(); dragDepth += 1; dropOverlay.hidden = false;
});
document.addEventListener('dragover', event => {
  if (!joined) return;
  if ([...(event.dataTransfer?.types || [])].includes('Files')) { event.preventDefault(); dropOverlay.hidden = false; }
});
document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropOverlay.hidden = true; });
document.addEventListener('drop', event => {
  dragDepth = 0; dropOverlay.hidden = true;
  if (!joined) return;
  const files = event.dataTransfer?.files;
  if (files && files.length) { event.preventDefault(); handleFiles(files); }
});
window.addEventListener('dragend', () => { dragDepth = 0; dropOverlay.hidden = true; });

document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => {
  if (!joined) { openModal(); return; }
  input.value = button.textContent; input.focus(); input.dispatchEvent(new Event('input'));
}));
$('room-search').addEventListener('input', event => renderRoomList(event.target.value));
$('mobile-room-select').addEventListener('change', event => switchRoom(event.target.value));

/* ---------- 个人菜单 ---------- */
$('profile-button').addEventListener('click', event => {
  event.stopPropagation();
  if (!myName) { openModal(); return; }
  const menu = $('profile-menu');
  if (menu.hidden) closeSheet();
  menu.hidden = !menu.hidden;
  if (!menu.hidden) resetClearButton();
});
document.addEventListener('click', event => { if (!$('profile-menu').hidden && !event.target.closest('.top-actions')) closeMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); closeSheet(); } });
$('menu-edit-name').addEventListener('click', () => {
  closeMenu();
  $('name-input').value = myName;
  openModal(true);
});
$('menu-clear-cache').addEventListener('click', async () => {
  const button = $('menu-clear-cache');
  if (!button.classList.contains('confirming')) {
    button.classList.add('confirming');
    button.textContent = '再点一次确认清除';
    clearConfirmTimer = setTimeout(resetClearButton, 4000);
    return;
  }
  resetClearButton();
  closeMenu();
  await ChatStore.clear();
  shown = [];
  rebuild();
  if (view.kind === 'dm') {
    view = { kind: 'room', id: currentRoom || 'hello' };
    applyRoomHeader(view.id);
    updatePlaceholder();
  }
  await loadConversations();
  renderDmList();
  if (joined) joinRoom(view.id); // 重新拉取服务端仍保留的最近历史
  toast('本地聊天缓存已清除');
});

/* ---------- 手机端私信面板 ---------- */
function openSheet() { $('dm-sheet').hidden = false; }
function closeSheet() { $('dm-sheet').hidden = true; }
$('dm-sheet-button').addEventListener('click', () => { closeMenu(); openSheet(); });
$('dm-sheet-close').addEventListener('click', closeSheet);
$('dm-sheet').addEventListener('click', event => { if (event.target === $('dm-sheet')) closeSheet(); });
document.querySelectorAll('.sheet-tabs button').forEach(button => button.addEventListener('click', () => {
  document.querySelectorAll('.sheet-tabs button').forEach(tab => tab.classList.toggle('active', tab === button));
  const tab = button.dataset.tab;
  $('sheet-dm-list').hidden = tab !== 'dms';
  $('sheet-people').hidden = tab !== 'people';
}));

/* ================= 语音输入 ================= */
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!window.isSecureContext) {
  // IP 直连的 HTTP 页面不是安全上下文，浏览器禁用麦克风
  voice.classList.add('is-unavailable');
  voice.title = '语音输入需要 HTTPS（域名）访问，当前为 IP 直连，暂不可用';
  voice.addEventListener('click', () => toast('语音输入需要 HTTPS 访问；当前为 IP 直连，暂不可用'));
} else if (SpeechRecognition) {
  recognition = new SpeechRecognition(); recognition.lang = 'zh-CN'; recognition.interimResults = true; recognition.continuous = false;
  recognition.onresult = event => {
    let finalText = '', interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) { const result = event.results[i]; if (result.isFinal) finalText += result[0].transcript; else interim += result[0].transcript; }
    if (finalText) speechBuffer += finalText;
    input.value = (speechBuffer ? (input.dataset.speechPrefix || '') + speechBuffer : '') + interim;
    input.dispatchEvent(new Event('input'));
  };
  recognition.onerror = event => { listening = false; voice.classList.remove('listening'); toast(event.error === 'not-allowed' ? '请允许浏览器使用麦克风' : '语音识别没有成功，请再试一次'); };
  recognition.onend = () => { listening = false; voice.classList.remove('listening'); voice.querySelector('small').textContent = '语音输入'; };
  voice.addEventListener('click', () => {
    if (listening) { recognition.stop(); return; }
    try { speechBuffer = ''; input.dataset.speechPrefix = input.value ? input.value.trimEnd() + ' ' : ''; recognition.start(); listening = true; voice.classList.add('listening'); voice.querySelector('small').textContent = '正在聆听'; }
    catch { toast('语音识别启动失败，请重试'); }
  });
} else {
  voice.title = '当前浏览器暂不支持语音识别';
  voice.addEventListener('click', () => toast('此浏览器暂不支持语音输入，建议使用最新版 Chrome'));
}

/* ================= 启动 ================= */
(async function start() {
  ensureIdentity();
  baseTitle = document.title || '遇见';
  await loadCatalog();
  await loadConversations();
  const savedRoom = roomById(safeGet(STORAGE_ROOM)) ? safeGet(STORAGE_ROOM) : 'hello';
  const savedView = parseView(safeGet(STORAGE_VIEW), savedRoom);
  view = savedView.kind === 'dm' && conversations.has(savedView.id) ? savedView : { kind: 'room', id: savedRoom };
  renderDmList();
  const savedName = safeGet(STORAGE_NAME);
  if (savedName) {
    // 有历史记录：直接进入，不再弹昵称框
    myName = savedName;
    $('name-input').value = savedName;
    $('my-name').textContent = myName;
    $('my-avatar').textContent = initials(myName);
    $('adult-consent').checked = true;
    closeModal();
  } else {
    openModal();
  }
  if (view.kind === 'dm') await showDm(view.id);
  else await openRoomView(savedRoom);
  if (myName) joinRoom(savedRoom);
})();
