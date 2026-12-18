// テスト用の偽物の Google Drive（メモリの中だけ）。npm test（fetch の偽物）と e2e（Playwright の route）の両方で使う。
// drive-backup.js が使う呼び方だけをまねる：files.list（q でフォルダー／親で絞る）・フォルダーの作成・multipart の作成・
// media の上書き（PATCH）・ゴミ箱へ（PATCH {trashed:true}）・alt=media の読み取り。Authorization が合わなければ 401

export class FakeDrive {
  constructor({ token = 'tok' } = {}) {
    this.token = token;
    this.files = new Map(); // id → { id, name, mimeType, parents, content, trashed, modifiedTime }
    this.seq = 0;
    this.log = []; // { method, url, body }
    this.fail = null; // (method, url) => status か null
    this.clock = Date.parse('2026-12-18T00:00:00Z');
  }

  /** 最初から入れておくファイル（フォルダーの ID を返す／使う） */
  addFolder(name = 'Finance バックアップ') {
    return this.#put({ name, mimeType: 'application/vnd.google-apps.folder', parents: [] }).id;
  }

  addFile(name, content, parent, extra = {}) {
    return this.#put({ name, mimeType: 'application/json', parents: [parent], content, ...extra }).id;
  }

  #put(f) {
    const id = `f${++this.seq}`;
    const file = { id, trashed: false, content: '', modifiedTime: new Date((this.clock += 1000)).toISOString(), ...f };
    this.files.set(id, file);
    return file;
  }

  /** 生きている（ゴミ箱にない）ファイル */
  live() {
    return [...this.files.values()].filter((f) => !f.trashed);
  }

  /**
   * 1回の呼び出しを処理する。戻り値：{ status, body（文字列）, json（オブジェクトなら） }
   */
  handle(method, url, headers, body) {
    const u = new URL(url);
    this.log.push({ method, url, body });
    const auth = headers.authorization || headers.Authorization;
    if (auth !== `Bearer ${this.token}`) return { status: 401, json: { error: { code: 401 } } };
    const status = this.fail?.(method, url);
    if (status) return { status, json: { error: { code: status } } };

    const path = u.pathname;
    const fields = (f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime, size: String(f.content.length) });
    // 一覧
    if (method === 'GET' && path === '/drive/v3/files') {
      const q = u.searchParams.get('q') || '';
      let list = this.live();
      const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q);
      if (name) list = list.filter((f) => f.name === name[1].replace(/\\(.)/g, '$1'));
      if (q.includes("mimeType = 'application/vnd.google-apps.folder'")) list = list.filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
      const parent = /'([^']+)' in parents/.exec(q);
      if (parent) list = list.filter((f) => f.parents.includes(parent[1]));
      if (u.searchParams.get('orderBy') === 'name desc') list.sort((a, b) => (a.name < b.name ? 1 : -1));
      return { status: 200, json: { files: list.map(fields) } };
    }
    // フォルダーの作成
    if (method === 'POST' && path === '/drive/v3/files') {
      const meta = JSON.parse(body);
      return { status: 200, json: { id: this.#put({ name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [] }).id } };
    }
    // multipart の作成
    if (method === 'POST' && path === '/upload/drive/v3/files') {
      const boundary = /boundary=(.+)$/.exec(headers['content-type'] || headers['Content-Type'])[1];
      const parts = body.split(`--${boundary}`).slice(1, -1).map((p) => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''));
      const meta = JSON.parse(parts[0]);
      const f = this.#put({ name: meta.name, mimeType: meta.mimeType, parents: meta.parents || [], content: parts[1] });
      return { status: 200, json: { id: f.id, name: f.name } };
    }
    // media の上書き
    let m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (method === 'PATCH' && m) {
      const f = this.files.get(decodeURIComponent(m[1]));
      if (!f || f.trashed) return { status: 404, json: {} };
      f.content = body;
      f.modifiedTime = new Date((this.clock += 1000)).toISOString();
      return { status: 200, json: { id: f.id, name: f.name } };
    }
    m = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (m) {
      const f = this.files.get(decodeURIComponent(m[1]));
      if (!f) return { status: 404, json: {} };
      // ゴミ箱へ
      if (method === 'PATCH') {
        if (JSON.parse(body).trashed === true) f.trashed = true;
        return { status: 200, json: { id: f.id } };
      }
      // 中身
      if (method === 'GET' && u.searchParams.get('alt') === 'media') return { status: 200, body: f.content };
    }
    return { status: 400, json: { error: 'unknown' } };
  }

  /** fetch の偽物（npm test 用） */
  fetch = async (url, init = {}) => {
    const r = this.handle(init.method || 'GET', url, init.headers || {}, init.body);
    const text = r.body ?? JSON.stringify(r.json ?? {});
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => JSON.parse(text), text: async () => text };
  };
}
