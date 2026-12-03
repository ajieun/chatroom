const socket = io({ reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 5000 });
const $ = id => document.getElementById(id);
const modal = $('join-modal'), input = $('message-input'), send = $('send-button'), voice = $('voice-button');
const attachButton = $('attach-button'), codeButton = $('code-button'), fileInput = $('file-input');
const attachmentBar = $('attachment-bar'), dropOverlay = $('drop-overlay');
const STORAGE_NAME = 'youyou.name', STORAGE_ROOM = 'youyou.room';
let myName = '', currentRoom = '', joined = false, recognition = null, listening = false, speechBuffer = '', messageCount = 0;
let catalog = { categories: [], rooms: [] };
let attachments = [], codeMode = false, uploading = 0;
const MAX_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_RENDERED_MESSAGES = 250;

function toast(text) { const el = $('toast'); el.textContent = text; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2600); }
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
function roomById(id) { return catalog.rooms.find(room => room.id === id); }
function openModal(editing = false) {
  $('join-title').textContent = editing ? '想换个昵称吗' : '来认识一些新朋友吧';
  $('join-subtitle').textContent = editing ? '修改后其他朋友会看到新昵称。' : '选一个你喜欢的称呼，轻松加入聊天室。';
  modal.hidden = false;
  $('name-input').focus();
  $('name-input').select();
}
function closeModal() { modal.hidden = true; }
function setComposerEnabled(enabled) {
  input.disabled = !enabled; send.disabled = !enabled; voice.disabled = !enabled;
  attachButton.disabled = !enabled; codeButton.disabled = !enabled;
}
function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function updateWelcomeState() {
  const wrap = $('messages').closest('.messages-wrap');
  if (wrap) wrap.classList.toggle('has-messages', $('messages').children.length > 0);
}

/* ---------- 聊天室目录与侧栏 ---------- */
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
      button.className = 'room' + (room.id === currentRoom ? ' active' : '');
      button.dataset.roomId = room.id;
      const icon = document.createElement('span'); icon.className = 'room-icon'; icon.textContent = room.emoji;
      const body = document.createElement('span'); body.className = 'room-body';
      const name = document.createElement('b'); name.textContent = room.name;
      const desc = document.createElement('small'); desc.textContent = room.desc;
      body.append(name, desc);
      const count = document.createElement('i'); count.className = 'room-count'; count.textContent = room.online ? String(room.online) : '';
      button.append(icon, body, count);
      button.addEventListener('click', () => { if (room.id === currentRoom) return; switchRoom(room.id); });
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
  select.value = currentRoom;
}
function refreshRoomCounts() { loadCatalog(); }

/* ---------- 房间切换 ---------- */
function applyRoomHeader(roomId) {
  const room = roomById(roomId);
  currentRoom = roomId;
  if (room) {
    $('room-title').textContent = room.name;
    $('room-emoji').textContent = room.emoji;
    $('room-headline').textContent = room.name;
    $('room-desc').textContent = room.desc;
    document.title = `${room.name} · 遇见`;
  }
  const mobileSelect = $('mobile-room-select'); if (mobileSelect) mobileSelect.value = roomId;
  renderRoomList($('room-search').value);
}
function joinRoom(roomId) {
  if (!myName) { openModal(); return; }
  const target = roomId || currentRoom || safeGet(STORAGE_ROOM) || 'hello';
  if (!socket.connected) {
    // 连接尚未就绪时先记下目标房间，连上后自动加入
    currentRoom = target;
    updateConnection(false, '正在连接服务器…');
    toast('正在连接服务器，请稍候…');
    return;
  }
  setJoinPending(true);
  socket.emit('join', { name: myName, room: target }, result => {
    setJoinPending(false);
    if (!result || !result.ok) { toast(result?.error || '加入失败，请稍后重试'); return; }
    joined = true;
    closeModal();
    setComposerEnabled(true);
    input.focus();
  });
}
function setJoinPending(pending) {
  const button = $('join-button');
  button.disabled = pending;
  button.textContent = pending ? '正在进入…' : '进入聊天室 →';
}
function switchRoom(roomId) {
  if (!myName) { safeSet(STORAGE_ROOM, roomId); applyRoomHeader(roomId); openModal(); return; }
  applyRoomHeader(roomId);
  safeSet(STORAGE_ROOM, roomId);
  messageCount = 0;
  $('messages').replaceChildren();
  updateWelcomeState();
  joinRoom(roomId);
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
  joinRoom(currentRoom);
}
$('join-form').addEventListener('submit', submitJoin);
$('join-button').addEventListener('click', submitJoin);
$('name-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submitJoin(); }
});
$('adult-consent').addEventListener('change', event => { if (event.target.checked) $('name-input').focus(); });
$('profile-button').addEventListener('click', () => {
  $('name-input').value = myName || $('name-input').value;
  openModal(Boolean(myName));
});
modal.addEventListener('click', event => { if (event.target === modal && joined) closeModal(); });

/* ---------- 附件上传 / 粘贴 / 拖拽 ---------- */
function addAttachment(meta) {
  if (attachments.length >= MAX_ATTACHMENTS) { toast(`一次最多发送 ${MAX_ATTACHMENTS} 个附件`); return; }
  attachments.push(meta);
  renderAttachments();
}
function removeAttachment(index) { attachments.splice(index, 1); renderAttachments(); }
function renderAttachments() {
  if (!attachments.length) { attachmentBar.hidden = true; attachmentBar.replaceChildren(); return; }
  attachmentBar.hidden = false;
  attachmentBar.replaceChildren();
  attachments.forEach((item, index) => {
    const chip = document.createElement('div'); chip.className = 'attachment-chip';
    if (item.kind === 'image') {
      const img = document.createElement('img'); img.src = item.url; img.alt = item.name; chip.append(img);
    } else {
      const icon = document.createElement('span'); icon.className = 'attach-icon'; icon.textContent = '📄'; chip.append(icon);
    }
    const name = document.createElement('span'); name.className = 'attach-name'; name.textContent = item.name; name.title = item.name;
    const size = document.createElement('small'); size.textContent = formatSize(item.size);
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = '移除';
    remove.addEventListener('click', () => removeAttachment(index));
    chip.append(name, size, remove);
    attachmentBar.append(chip);
  });
}
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}
const TEXT_FILE_RE = /\.(txt|md|markdown|js|mjs|cjs|ts|tsx|jsx|json|css|scss|html|htm|xml|py|java|c|h|cpp|hpp|go|rs|sh|bash|sql|yml|yaml|log|csv|ini|toml)$/i;
async function prepareImage(file) {
  const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(file.name || '');
  if (!isImage) return file;
  // 动图/未知格式不压缩；浏览器能解码的常见位图超过 800KB 时压缩到最长边 1600px
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) return file;
  if (file.size <= 800 * 1024) return file;
  if (typeof window.createImageBitmap !== 'function') return file;
  let bitmap;
  try { bitmap = await window.createImageBitmap(file); } catch { return file; }
  try {
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size) return file;
    const base = (file.name || 'image').replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
  } catch { return file; }
  finally { if (bitmap && bitmap.close) bitmap.close(); }
}
async function uploadPrepared(file) {
  const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/i.test(file.name || '');
  const supportedImage = /^image\/(png|jpe?g|gif|webp)$/i.test(file.type) || /\.(png|jpe?g|gif|webp)$/i.test(file.name || '');
  if (isImage && !supportedImage) { toast('暂不支持该图片格式，请转成 JPG/PNG 后发送'); return null; }
  const limit = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (file.size > limit) { toast(`${file.name} 超过 ${formatSize(limit)}，无法上传`); return null; }
  if (!isImage && !TEXT_FILE_RE.test(file.name)) { toast('仅支持图片或常见文本/代码文件'); return null; }
  let data;
  try { data = await fileToDataUrl(file); } catch { toast('读取文件失败'); return null; }
  try {
    const response = await fetch('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name || '图片', data })
    });
    if (response.status === 404) { toast('服务器版本过旧，请重新部署后上传图片'); return null; }
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) { toast(result.error || '上传失败'); return null; }
    return result;
  } catch {
    toast('上传失败，请检查网络');
    return null;
  }
}
async function handleFiles(files) {
  if (!joined) { toast('请先加入聊天室'); return; }
  const list = [...files].slice(0, Math.max(0, MAX_ATTACHMENTS - attachments.length));
  if (!list.length) { toast(`一次最多发送 ${MAX_ATTACHMENTS} 个附件`); return; }
  uploading += list.length;
  send.disabled = true;
  for (const original of list) {
    const file = await prepareImage(original);
    let meta = await uploadPrepared(file);
    // 上传接口不可用时，小图片直接内嵌发送（服务端支持 data URL）
    if (!meta && file.type.startsWith('image/') && file.size <= 320 * 1024) {
      try {
        const data = await fileToDataUrl(file);
        meta = { ok: true, url: data, name: file.name || '图片', size: file.size, kind: 'image', fallback: true };
      } catch { /* 忽略回退失败 */ }
    }
    if (meta) addAttachment(meta);
    uploading -= 1;
  }
  uploading = Math.max(0, uploading);
  send.disabled = !joined;
  input.focus();
}

/* ---------- 消息发送 ---------- */
function setCodeMode(enabled) {
  codeMode = Boolean(enabled);
  codeButton.classList.toggle('active', codeMode);
  input.placeholder = codeMode ? '粘贴或输入代码，将以代码块发送…' : '说点什么，开启一场有趣的对话…（可直接粘贴图片）';
}
async function sendMessage() {
  if (!joined || uploading > 0) return;
  const text = input.value.trim();
  if (!text && !attachments.length) return;
  send.disabled = true;
  if (attachments.length) {
    const list = attachments.slice();
    attachments = [];
    renderAttachments();
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      await new Promise(resolve => {
        socket.emit('chat', {
          text: i === 0 ? text : '',
          image: item.kind === 'image' ? item.url : '',
          file: item.kind === 'file' ? { url: item.url, name: item.name, size: item.size } : null
        }, result => { if (!result?.ok) toast(result?.error || '发送失败，请重试'); resolve(); });
      });
    }
  } else if (text) {
    socket.emit('chat', { text, format: codeMode ? 'code' : 'text' }, result => {
      if (!result?.ok) toast(result?.error || '发送失败，请重试');
    });
  }
  input.value = ''; input.style.height = '38px'; setCodeMode(false);
  send.disabled = !joined; input.focus();
}
send.addEventListener('click', sendMessage);
attachButton.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = ''; });
codeButton.addEventListener('click', () => setCodeMode(!codeMode));
input.addEventListener('input', () => { input.style.height = '38px'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; });
input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); } });

function clipboardFiles(event) {
  const items = event.clipboardData?.items || [];
  const files = [];
  for (const item of items) if (item.kind === 'file') { const file = item.getAsFile(); if (file) files.push(file); }
  return files;
}
document.addEventListener('paste', event => {
  if (!joined) return;
  const files = clipboardFiles(event);
  if (files.length) { event.preventDefault(); handleFiles(files); return; }
  if (event.target === input) {
    const text = event.clipboardData?.getData('text/plain') || '';
    const fence = text.trim().match(/^```([\w+#.-]*)\r?\n([\s\S]*?)\r?\n```$/);
    if (fence) { event.preventDefault(); input.value = fence[2]; setCodeMode(true); toast('已识别为代码块'); }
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
  if (!joined) return;
  const files = event.dataTransfer?.files;
  if (files && files.length) { event.preventDefault(); dragDepth = 0; dropOverlay.hidden = true; handleFiles(files); }
});

document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => {
  if (!joined) { openModal(); return; }
  input.value = button.textContent; input.focus(); input.dispatchEvent(new Event('input'));
}));
$('room-search').addEventListener('input', event => renderRoomList(event.target.value));
$('mobile-room-select').addEventListener('change', event => switchRoom(event.target.value));

/* ---------- 渲染消息与成员 ---------- */
function addMessage(message) {
  const row = document.createElement('div'); row.className = 'message';
  const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(message.user.name); avatar.style.background = `${message.user.color}20`; avatar.style.color = message.user.color;
  const bubble = document.createElement('div'); bubble.className = 'bubble';
  const meta = document.createElement('div'); meta.className = 'msg-meta';
  const name = document.createElement('span'); name.textContent = message.user.name;
  const time = document.createElement('time'); time.dateTime = message.time; time.textContent = new Date(message.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  meta.append(name, time);
  bubble.append(meta);

  const type = message.type || (message.image ? 'image' : message.file ? 'file' : message.format === 'code' ? 'code' : 'text');
  if (type === 'image' && message.image) {
    const wrap = document.createElement('div'); wrap.className = 'msg-image';
    const img = document.createElement('img'); img.src = message.image; img.alt = message.text || '图片'; img.loading = 'lazy';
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
      try { await navigator.clipboard.writeText(message.text); copy.textContent = '已复制'; setTimeout(() => { copy.textContent = '复制'; }, 1500); }
      catch { toast('复制失败，请手动选择文本'); }
    });
    const pre = document.createElement('pre'); pre.className = 'msg-code';
    const code = document.createElement('code'); code.textContent = message.text; pre.append(code);
    wrap.append(copy, pre); bubble.append(wrap);
  } else {
    const text = document.createElement('div'); text.className = 'msg-text'; text.textContent = message.text; bubble.append(text);
  }
  if (type !== 'text' && message.text) {
    const caption = document.createElement('div'); caption.className = 'msg-caption'; caption.textContent = message.text; bubble.append(caption);
  }

  row.append(avatar, bubble); $('messages').append(row); messageCount++;
  while (messageCount > MAX_RENDERED_MESSAGES) { const old = $('messages').querySelector('.message'); if (!old) break; old.remove(); messageCount--; }
  $('messages').scrollTop = $('messages').scrollHeight;
  updateWelcomeState();
}
function renderPeople(people) {
  $('people-count').textContent = people.length;
  $('online-count').textContent = `${people.length} 位朋友在线`;
  const list = $('people-list'); list.replaceChildren();
  people.forEach(person => {
    const row = document.createElement('div'); row.className = 'person';
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(person.name); avatar.style.background = `${person.color}20`; avatar.style.color = person.color;
    const info = document.createElement('div');
    const name = document.createElement('div'); name.className = 'person-name'; name.textContent = person.name + (person.name === myName ? '（我）' : '');
    const state = document.createElement('div'); state.className = 'person-state'; state.textContent = '● 正在这里';
    info.append(name, state); row.append(avatar, info); list.append(row);
  });
}
function addNotice(text) { const note = document.createElement('div'); note.className = 'notice'; note.textContent = text; $('messages').append(note); $('messages').scrollTop = $('messages').scrollHeight; updateWelcomeState(); }

/* ---------- Socket 事件 ---------- */
socket.on('connect', () => {
  updateConnection(true, '已连接');
  setJoinPending(false);
  if (myName) joinRoom(currentRoom || safeGet(STORAGE_ROOM) || 'hello');
});
socket.on('disconnect', () => { joined = false; setComposerEnabled(false); setJoinPending(false); updateConnection(false, '连接中断，正在重连…'); });
socket.on('joined', data => {
  joined = true;
  setJoinPending(false);
  closeModal();
  setComposerEnabled(true);
  applyRoomHeader(data.room);
  safeSet(STORAGE_ROOM, data.room);
  messageCount = 0;
  $('messages').replaceChildren();
  updateWelcomeState();
  (data.history || []).forEach(addMessage);
  renderPeople(data.users || []);
  refreshRoomCounts();
});
socket.on('presence', data => {
  if (data.room !== currentRoom) return;
  renderPeople(data.users || []);
});
socket.on('chat', message => { if (message.room === currentRoom) addMessage(message); });
socket.on('notice', data => addNotice(data.text));
socket.on('app:error', data => toast(data.message));
socket.on('connect_error', () => { updateConnection(false, '正在重新连接…'); toast('连接暂时中断，正在尝试重连…'); });

/* ---------- 语音输入 ---------- */
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SpeechRecognition) {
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

/* ---------- 启动 ---------- */
(async function start() {
  await loadCatalog();
  const savedName = safeGet(STORAGE_NAME);
  const savedRoom = safeGet(STORAGE_ROOM) || 'hello';
  applyRoomHeader(roomById(savedRoom) ? savedRoom : 'hello');
  if (savedName) {
    // 有历史记录：直接进入，不再弹昵称框
    myName = savedName;
    $('name-input').value = savedName;
    $('my-name').textContent = myName;
    $('my-avatar').textContent = initials(myName);
    $('adult-consent').checked = true;
    closeModal();
    joinRoom(savedRoom);
  } else {
    openModal();
  }
})();
