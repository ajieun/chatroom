const socket = io({ reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 5000 });
const $ = id => document.getElementById(id);
const modal = $('join-modal'), input = $('message-input'), send = $('send-button'), voice = $('voice-button');
const STORAGE_NAME = 'youyou.name', STORAGE_ROOM = 'youyou.room';
let myName = '', currentRoom = '', joined = false, recognition = null, listening = false, speechBuffer = '', messageCount = 0;
let catalog = { categories: [], rooms: [] };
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
function setComposerEnabled(enabled) { input.disabled = !enabled; send.disabled = !enabled; voice.disabled = !enabled; }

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

/* ---------- 消息发送 ---------- */
function sendMessage() {
  const text = input.value.trim(); if (!text || !joined) return;
  send.disabled = true;
  socket.emit('chat', { text }, result => { send.disabled = !joined; if (!result?.ok) toast(result?.error || '发送失败，请重试'); });
  input.value = ''; input.style.height = '38px'; input.focus();
}
send.addEventListener('click', sendMessage);
input.addEventListener('input', () => { input.style.height = '38px'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; });
input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); } });
document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => {
  if (!joined) { openModal(); return; }
  input.value = button.textContent; input.focus(); input.dispatchEvent(new Event('input'));
}));
$('room-search').addEventListener('input', event => renderRoomList(event.target.value));

/* ---------- 渲染消息与成员 ---------- */
function addMessage(message) {
  const row = document.createElement('div'); row.className = 'message';
  const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(message.user.name); avatar.style.background = `${message.user.color}20`; avatar.style.color = message.user.color;
  const bubble = document.createElement('div'); bubble.className = 'bubble';
  const meta = document.createElement('div'); meta.className = 'msg-meta';
  const name = document.createElement('span'); name.textContent = message.user.name;
  const time = document.createElement('time'); time.dateTime = message.time; time.textContent = new Date(message.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const text = document.createElement('div'); text.className = 'msg-text'; text.textContent = message.text;
  meta.append(name, time); bubble.append(meta, text); row.append(avatar, bubble); $('messages').append(row); messageCount++;
  while (messageCount > MAX_RENDERED_MESSAGES) { const old = $('messages').querySelector('.message'); if (!old) break; old.remove(); messageCount--; }
  $('messages').scrollTop = $('messages').scrollHeight;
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
function addNotice(text) { const note = document.createElement('div'); note.className = 'notice'; note.textContent = text; $('messages').append(note); $('messages').scrollTop = $('messages').scrollHeight; }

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
