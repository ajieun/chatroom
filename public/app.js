const socket = io({ reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 5000 });
const $ = id => document.getElementById(id);
const modal = $('join-modal'), input = $('message-input'), send = $('send-button'), voice = $('voice-button');
let myName = '', joined = false, recognition = null, listening = false, speechBuffer = '', messageCount = 0;
const MAX_RENDERED_MESSAGES = 250;
function toast(text) { const el = $('toast'); el.textContent = text; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2600); }
function initials(name) { return [...(name || '?')].slice(0, 1).join('') || '?'; }
function updateConnection(online, text) { $('connection-state').textContent = text; $('connection-state').classList.toggle('is-offline', !online); }
function joinRoom() {
  if (!myName || joined) return;
  socket.emit('join', { name: myName, room: '随缘交友' }, result => {
    if (!result || !result.ok) { toast(result?.error || '加入失败，请稍后重试'); return; }
    joined = true; modal.hidden = true; input.disabled = false; send.disabled = false; voice.disabled = false; input.focus();
  });
}
$('join-form').addEventListener('submit', event => {
  event.preventDefault(); myName = $('name-input').value.trim().slice(0,24) || '新朋友';
  $('my-name').textContent = myName; $('my-avatar').textContent = initials(myName); joinRoom();
});
$('profile-button').addEventListener('click', () => { if (!joined) { modal.hidden = false; $('name-input').focus(); } else toast(`你好，${myName}，祝你聊得愉快 ♡`); });
function sendMessage() {
  const text = input.value.trim(); if (!text || !joined) return;
  send.disabled = true;
  socket.emit('chat', { text }, result => { send.disabled = !joined; if (!result?.ok) toast(result?.error || '发送失败，请重试'); });
  input.value = ''; input.style.height = '38px'; input.focus();
}
send.addEventListener('click', sendMessage);
input.addEventListener('input', () => { input.style.height = '38px'; input.style.height = Math.min(input.scrollHeight,120) + 'px'; });
input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); } });
document.querySelectorAll('.suggestions button').forEach(button => button.addEventListener('click', () => { if (!joined) { modal.hidden = false; $('name-input').focus(); return; } input.value = button.textContent; input.focus(); input.dispatchEvent(new Event('input')); }));
function addMessage(message) {
  const row = document.createElement('div'); row.className = 'message';
  const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(message.user.name); avatar.style.background = `${message.user.color}20`; avatar.style.color = message.user.color;
  const bubble = document.createElement('div'); bubble.className = 'bubble';
  const meta = document.createElement('div'); meta.className = 'msg-meta';
  const name = document.createElement('span'); name.textContent = message.user.name;
  const time = document.createElement('time'); time.dateTime = message.time; time.textContent = new Date(message.time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  const text = document.createElement('div'); text.className = 'msg-text'; text.textContent = message.text;
  meta.append(name,time); bubble.append(meta,text); row.append(avatar,bubble); $('messages').append(row); messageCount++;
  while (messageCount > MAX_RENDERED_MESSAGES) { const old = $('messages').querySelector('.message'); if (!old) break; old.remove(); messageCount--; }
  $('messages').scrollTop = $('messages').scrollHeight;
}
function renderPeople(people) {
  $('people-count').textContent = people.length; const list = $('people-list'); list.replaceChildren();
  people.forEach(person => { const row = document.createElement('div'); row.className = 'person'; const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = initials(person.name); avatar.style.background = `${person.color}20`; avatar.style.color = person.color; const info = document.createElement('div'); const name = document.createElement('div'); name.className = 'person-name'; name.textContent = person.name + (person.name === myName ? '（我）' : ''); const state = document.createElement('div'); state.className = 'person-state'; state.textContent = '● 正在这里'; info.append(name,state); row.append(avatar,info); list.append(row); });
}
function addNotice(text) { const note = document.createElement('div'); note.className = 'notice'; note.textContent = text; $('messages').append(note); $('messages').scrollTop = $('messages').scrollHeight; }
socket.on('connect', () => { updateConnection(true, '已连接'); if (myName && !joined) joinRoom(); });
socket.on('disconnect', () => { joined = false; input.disabled = true; send.disabled = true; voice.disabled = true; updateConnection(false, '连接中断，正在重连…'); });
socket.on('joined', data => { messageCount = 0; $('messages').replaceChildren(); (data.history || []).forEach(addMessage); $('online-count').textContent = `${data.users.length} 位朋友在线`; renderPeople(data.users); });
socket.on('presence', people => { $('online-count').textContent = `${people.length} 位朋友在线`; renderPeople(people); });
socket.on('chat', addMessage);
socket.on('notice', data => addNotice(data.text));
socket.on('app:error', data => toast(data.message));
socket.on('connect_error', () => { updateConnection(false, '正在重新连接…'); toast('连接暂时中断，正在尝试重连…'); });
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SpeechRecognition) {
  recognition = new SpeechRecognition(); recognition.lang = 'zh-CN'; recognition.interimResults = true; recognition.continuous = false;
  recognition.onresult = event => {
    let finalText = '', interim = '';
    for (let i=event.resultIndex;i<event.results.length;i++) { const result = event.results[i]; if (result.isFinal) finalText += result[0].transcript; else interim += result[0].transcript; }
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
} else { voice.title = '当前浏览器暂不支持语音识别'; voice.addEventListener('click', () => toast('此浏览器暂不支持语音输入，建议使用最新版 Chrome')); }
