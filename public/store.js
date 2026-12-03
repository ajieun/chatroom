/* 聊天记录本地缓存（IndexedDB）：
 * - messages：每条消息一条记录，key = 会话|时间|消息id，便于按会话取出并按时间排序、裁剪最旧的记录
 * - meta：小键值（私信会话列表、身份归属等）
 * 浏览器不支持或隐私模式禁用时所有操作静默降级为内存回退。 */
(function (global) {
  'use strict';
  const DB_NAME = 'youyou-chat';
  const DB_VERSION = 1;
  const MSG_STORE = 'messages';
  const META_STORE = 'meta';
  const CAP_PER_CONVERSATION = 500;
  const memory = new Map(); // 不可用时的内存回退：key -> value
  let dbPromise = null;

  function available() { return Boolean(global.indexedDB); }

  function open() {
    if (!available()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(resolve => {
      let request;
      try { request = global.indexedDB.open(DB_NAME, DB_VERSION); } catch { resolve(null); return; }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(MSG_STORE)) {
          db.createObjectStore(MSG_STORE, { keyPath: 'key' }).createIndex('conv', 'conv', { unique: false });
        }
        if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'key' });
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => { /* 其他标签页占用旧版本时等待 */ };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
    return dbPromise;
  }

  function settle(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function done(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  function recordKey(conv, message) { return `${conv}|${message.time}|${message.id}`; }

  async function append(conv, messages) {
    if (!conv || !Array.isArray(messages) || !messages.length) return;
    const db = await open();
    if (!db) {
      const list = memory.get(conv) || [];
      messages.forEach(message => { if (!list.some(item => item.id === message.id)) list.push(message); });
      memory.set(conv, list.slice(-CAP_PER_CONVERSATION));
      return;
    }
    try {
      const tx = db.transaction(MSG_STORE, 'readwrite');
      const store = tx.objectStore(MSG_STORE);
      for (const message of messages) {
        if (!message || !message.id) continue;
        store.put({ key: recordKey(conv, message), conv, time: message.time, message });
      }
      // 超出上限时按时间顺序删除最旧的记录
      const count = await settle(store.index('conv').count(global.IDBKeyRange.only(conv)));
      if (count > CAP_PER_CONVERSATION) {
        let extra = count - CAP_PER_CONVERSATION;
        await new Promise(resolve => {
          const cursorRequest = store.index('conv').openCursor(global.IDBKeyRange.only(conv));
          cursorRequest.onerror = () => resolve();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor || extra <= 0) { resolve(); return; }
            cursor.delete();
            extra -= 1;
            cursor.continue();
          };
        });
      }
      await done(tx);
    } catch { /* 存储失败（如配额已满）不影响聊天 */ }
  }

  async function load(conv, limit = CAP_PER_CONVERSATION) {
    const db = await open();
    if (!db) return (memory.get(conv) || []).slice(-limit);
    try {
      const tx = db.transaction(MSG_STORE, 'readonly');
      const records = await settle(tx.objectStore(MSG_STORE).index('conv').getAll(global.IDBKeyRange.only(conv)));
      return records.map(record => record.message).slice(-limit);
    } catch { return []; }
  }

  async function metaGet(key) {
    const db = await open();
    if (!db) return memory.get(`meta:${key}`);
    try {
      const tx = db.transaction(META_STORE, 'readonly');
      const record = await settle(tx.objectStore(META_STORE).get(key));
      return record ? record.value : undefined;
    } catch { return undefined; }
  }

  async function metaSet(key, value) {
    const db = await open();
    if (!db) { memory.set(`meta:${key}`, value); return; }
    try {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put({ key, value });
      await done(tx);
    } catch { /* 忽略 */ }
  }

  async function metaDelete(key) {
    const db = await open();
    if (!db) { memory.delete(`meta:${key}`); return; }
    try {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).delete(key);
      await done(tx);
    } catch { /* 忽略 */ }
  }

  // 清空整个本地缓存（消息与元信息）
  async function clear() {
    memory.clear();
    const db = await open();
    if (db) { db.close(); dbPromise = null; }
    if (!available()) return;
    await new Promise(resolve => {
      let request;
      try { request = global.indexedDB.deleteDatabase(DB_NAME); } catch { resolve(); return; }
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  }

  global.ChatStore = { append, load, metaGet, metaSet, metaDelete, clear, available, DB_NAME, CAP: CAP_PER_CONVERSATION };
})(typeof window !== 'undefined' ? window : globalThis);
