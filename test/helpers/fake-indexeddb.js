'use strict';
// 极简 IndexedDB 内存实现：只覆盖 public/store.js 用到的 API，供 jsdom 测试使用。
// 多个页面共用同一个实例，即可模拟“刷新后缓存仍在”。
function createFakeIndexedDB() {
  const databases = new Map();
  const tick = fn => setTimeout(fn, 0);
  function request(action) {
    const req = { result: undefined, error: undefined, onsuccess: null, onerror: null, readyState: 'pending' };
    tick(() => {
      try { req.result = action(); req.readyState = 'done'; req.onsuccess?.({ target: req }); }
      catch (error) { req.error = error; req.onerror?.({ target: req }); }
    });
    return req;
  }
  class FakeIndex {
    constructor(store, index) { this.store = store; this.index = index; }
    entries(range) {
      const list = [...this.store.records.values()].filter(record => !range || record[this.index.keyPath] === range.lower);
      return list.sort((a, b) => String(a[this.store.keyPath]).localeCompare(String(b[this.store.keyPath])));
    }
    count(range) { return request(() => this.entries(range).length); }
    getAll(range) { return request(() => this.entries(range)); }
    openCursor(range) {
      const entries = this.entries(range);
      const req = { result: undefined, onsuccess: null, onerror: null };
      let position = 0;
      const fire = () => {
        const record = entries[position];
        if (!record) { req.result = undefined; req.onsuccess?.({ target: req }); return; }
        req.result = {
          value: record,
          key: record[this.store.keyPath],
          delete: () => { this.store.records.delete(record[this.store.keyPath]); },
          continue: () => { position += 1; tick(fire); }
        };
        req.onsuccess?.({ target: req });
      };
      tick(fire);
      return req;
    }
  }
  class FakeStore {
    constructor(store) { Object.assign(this, store); }
    put(value) { const key = value[this.keyPath]; this.records.set(key, value); return request(() => key); }
    get(key) { const record = this.records.get(key); return request(() => record); }
    delete(key) { this.records.delete(key); return request(() => undefined); }
    index(name) { return new FakeIndex(this, this.indexes.get(name)); }
  }
  class FakeTransaction {
    constructor(db) {
      this.db = db;
      this.onerror = null;
      this.onabort = null;
      this._oncomplete = null;
      this._completed = false;
      tick(() => { this._completed = true; this._oncomplete?.({ target: this }); });
    }
    set oncomplete(fn) { this._oncomplete = fn; if (this._completed) tick(fn); }
    get oncomplete() { return this._oncomplete; }
    objectStore(name) { return new FakeStore(this.db.stores.get(name)); }
  }
  class FakeDatabase {
    constructor() { this.stores = new Map(); this.closed = false; }
    get objectStoreNames() { return { contains: name => this.stores.has(name) }; }
    createObjectStore(name, options) {
      const store = { keyPath: options.keyPath, indexes: new Map(), records: new Map() };
      this.stores.set(name, store);
      return { createIndex: (indexName, keyPath) => { store.indexes.set(indexName, { keyPath }); } };
    }
    transaction() { return new FakeTransaction(this); }
    close() { this.closed = true; }
  }
  return {
    IDBKeyRange: { only: value => ({ lower: value, upper: value, only: true }) },
    open(name) {
      const req = { result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      tick(() => {
        const exists = databases.has(name);
        const db = exists ? databases.get(name) : new FakeDatabase();
        databases.set(name, db);
        req.result = db;
        if (!exists) req.onupgradeneeded?.({ target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
    deleteDatabase(name) {
      const req = { onsuccess: null, onerror: null, onblocked: null };
      tick(() => { databases.delete(name); req.onsuccess?.({ target: req }); });
      return req;
    }
  };
}
module.exports = { createFakeIndexedDB };
