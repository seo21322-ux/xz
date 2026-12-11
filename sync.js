/* 小舟記帳・離線版：手機端的暫存與同步
 * - 每一筆記帳在手機上產生獨一無二的識別碼（id），先存在手機的 IndexedDB。
 * - 有網路時送到 Google Apps Script；伺服器用 id 判斷，已經寫過的會回「dup」，不會再寫。
 * - 只有收到伺服器「added」或「dup」的確認，才從手機暫存刪掉；沒收到回應就留著下次再送。
 * - 上傳、修改或刪除暫存紀錄都在同一把鎖裡做，不會一邊上傳一邊被改。
 */
(function (g) {
  'use strict';
  const DB_NAME = 'xz-ledger', DB_VER = 1;
  let dbP = null;
  const idb = () => g.indexedDB;

  function openDB() {
    if (dbP) return dbP;
    dbP = new Promise((res, rej) => {
      const r = idb().open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => { db.close(); dbP = null; };
        db.onclose = () => { dbP = null; };
        res(db);
      };
      r.onerror = () => { dbP = null; rej(r.error); };
      r.onblocked = () => {};
    });
    return dbP;
  }
  async function tx(store, mode, fn) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode), s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then(v => { out = v; }, rej);
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('aborted'));
    });
  }
  const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  const qAll = () => tx('queue', 'readonly', s => req(s.getAll())).then(a => a.sort((x, y) => (x.t0 || 0) - (y.t0 || 0)));
  const qGet = id => tx('queue', 'readonly', s => req(s.get(id)));
  const qPut = item => tx('queue', 'readwrite', s => req(s.put(item)));
  const qDel = id => tx('queue', 'readwrite', s => req(s.delete(id)));
  const kvGet = k => tx('kv', 'readonly', s => req(s.get(k)));
  const kvSet = (k, v) => tx('kv', 'readwrite', s => req(s.put(v, k)));

  function newId() {
    const c = g.crypto;
    if (c && c.randomUUID) return c.randomUUID().replace(/-/g, '');
    const b = new Uint8Array(16); c.getRandomValues(b);
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  }

  // 同一個網址（同一支手機的 App 或分頁）同時只會有一個上傳／修改在進行
  let localChain = Promise.resolve();
  function withLock(fn) {
    const L = g.navigator && g.navigator.locks;
    if (L && L.request) return L.request('xz-sync', () => fn());
    const run = localChain.then(() => fn());
    localChain = run.catch(() => {});
    return run;
  }

  async function enqueue(rows, label, ts) {
    const now = Date.now();
    const item = { id: newId(), rows, label, ts, t0: now, state: 'pending' };
    await qPut(item);
    return item;
  }
  // 修改還沒上傳的紀錄：同一個 id，內容換掉。若已經上傳了就回傳 false
  function editPending(id, rows, label, ts) {
    return withLock(async () => {
      const it = await qGet(id);
      if (!it) return false;
      it.rows = rows; it.label = label; if (ts) it.ts = ts; it.state = 'pending'; delete it.err;
      await qPut(it);
      return true;
    });
  }
  function deletePending(id) {
    return withLock(async () => {
      const it = await qGet(id);
      if (!it) return false;
      await qDel(id);
      return true;
    });
  }

  // api(op, payload) 會回傳伺服器的 JSON，連線失敗時丟出錯誤
  function flush(api, opt) {
    const batchSize = (opt && opt.batch) || 40;
    return withLock(async () => {
      const items = (await qAll()).filter(x => x.state !== 'invalid');
      let up = 0, dup = 0, bad = 0;
      for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);
        const res = await api('push', { entries: batch.map(x => ({ id: x.id, rows: x.rows })) });
        if (!res || !res.ok || !Array.isArray(res.results)) {
          const e = new Error((res && (res.message || res.error)) || 'bad_response'); e.code = (res && res.error) || 'bad_response'; throw e;
        }
        for (const r of res.results) {
          const it = batch.find(x => x.id === r.id);
          if (!it) continue;
          if (r.status === 'added') { await qDel(it.id); up++; }
          else if (r.status === 'dup') { await qDel(it.id); dup++; }
          else if (r.status === 'invalid') { it.state = 'invalid'; it.err = r.message || '資料格式不對'; await qPut(it); bad++; }
        }
      }
      const left = (await qAll()).length;
      return { up, dup, bad, left };
    });
  }

  const api = { openDB, qAll, qGet, qPut, qDel, kvGet, kvSet, newId, withLock, enqueue, editPending, deletePending, flush };
  g.XZSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
