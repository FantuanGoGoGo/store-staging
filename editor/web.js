'use strict';
// The store editor's backend on the static site (docs/xcore/store-editor.md §12; put there by export_static.py --editor).
//
// There is no server: this answers editor.js's calls in the browser. The order, the arranging and the checks are the
// Mac's own Python (store_editor.py, build_store.py, shelf.py — py/ beside this file), run by Pyodide over the store's
// source files (src/) held in memory; web_backend.py maps the calls. What this file adds is what Python in a page
// cannot do: fetching the files, the sign-in, and writing to the site's repository on GitHub.
//
// Writing: one commit a save or a publish (Git Data API: blobs, a tree, a commit, the branch moved forward — never
// forced). Before it, the three files the editor writes (catalog.json and src/ranking.json, src/promo.json) must still
// be on the repository what this page read: if someone else published meanwhile, nothing is written.
//
// The sign-in (editor/auth.json, web_editor_auth.py): a static site keeps no secret and checks no password, so the
// token is in the file sealed (AES-256-GCM) with a key made from the user name and password (PBKDF2-HMAC-SHA256, the
// rounds and salt the file names). The right pair opens it; the token then lives in this closure for the visit — never
// in storage, never on window — and goes only to the API address of site.json. With no auth.json the page is read-only
// and sends nothing but reads.
(() => {
  // Python: one version of Pyodide, every file of it held to the hash of the day it was pinned (a file that differs
  // is not run). To move to another version: change the version and take the hashes anew
  // (openssl dgst -sha384 -binary FILE | openssl base64 -A), then run check_web_editor.py.
  const PYODIDE = {
    version: '0.29.5',
    base: 'https://cdn.jsdelivr.net/pyodide/v0.29.5/full/',
    files: {
      'pyodide.js': 'sha384-VR47TfKeAmT7vMej7bwOVg0tHTQLLGMSIpsXtFMCZG5OpKZSIXoSLtGY//qHcxc6',
      'pyodide.asm.js': 'sha384-8mBRd9rjeP9blbPmWuCum2qq484+GPVFDSaebLOh+ryUrQZz9SJ4v2dh4STKX9Jo',
      'pyodide.asm.wasm': 'sha384-8LoW84uYNGn2avpfQNVvzVXqylKrFwJgbBNJ87g6D5Ud+8bzAJzOV38jQkOpVBq7',
      'python_stdlib.zip': 'sha384-qFTVfVvRHvt1V/9yXR9tJ0uAKF7men+qhxh13+YPQPYWYMAq4dKaaL6N+/DIo4gR',
      'pyodide-lock.json': 'sha384-xDHcZeNLjl7+brzrlYDRbrxe3I9kROtVuWNljcqvsUtLl47M+jg2UGQ13S7KV5Xc',
    },
  };
  const HERE = new URL('.', document.baseURI);          // …/editor/
  const SITE = new URL('..', HERE);                     // the site's root: catalog.json, packs/, previews/
  const PY_DIR = '/repo/tools/xcore_store';             // (build_store.py finds the store's files from where it is)
  const CATALOG = 'catalog.json';
  const SRC = 'editor/src/';
  // What a commit of this page may hold, and nothing else (web_backend.WRITES).
  const WRITES = [CATALOG, SRC + 'ranking.json', SRC + 'promo.json'];
  const AAD = 'xcore-store-editor/auth/v1';             // (web_editor_auth.py has the same)
  const ROUNDS = [600000, 10000000];                    // the fewest rounds a file may name, and the most this page will do
  const FAILS_KEY = 'store-editor-signin-fails';
  const SEEN_KEY = 'store-editor-history';
  const HISTORY = 12;                                   // commits the history looks at

  const plainFetch = window.fetch.bind(window);
  // Pyodide's loader fetches the rest of itself (the wasm, the standard library, its lock file) without a hash of its
  // own: every request to its folder is given the pinned one, and a file that is not pinned is refused. The page
  // fetches them first itself (a file that is not the pinned one is then an error it can show: the loader, left to
  // find out, waits for ever) and hands the loader what it fetched.
  const fetched = new Map();
  function pinned(name) {
    const hash = PYODIDE.files[name];
    if (!hash) return Promise.reject(new TypeError('not a pinned file: ' + name));
    // (A fetch that fails says only that it failed: which file it was is what there is to tell.)
    if (!fetched.has(name)) fetched.set(name, plainFetch(PYODIDE.base + name, { integrity: hash, mode: 'cors', credentials: 'omit' }).catch(() => { throw new Error(name); }));
    return fetched.get(name).then((r) => r.clone());
  }
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return url.startsWith(PYODIDE.base) ? pinned(url.slice(PYODIDE.base.length)) : plainFetch(input, init);
  };

  const utf8 = (s) => new TextEncoder().encode(s);
  const text = (b) => new TextDecoder('utf-8', { fatal: true }).decode(b);
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
  const joined = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };
  /** The name git gives a file's content: what the repository's tree lists for it. */
  async function blobSha(bytes) {
    const d = await crypto.subtle.digest('SHA-1', joined(utf8(`blob ${bytes.length}\0`), bytes));
    return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  const script = (name) => new Promise((ok, no) => {
    const el = document.createElement('script');
    el.src = PYODIDE.base + name;
    el.integrity = PYODIDE.files[name];
    el.crossOrigin = 'anonymous';
    el.onload = ok;
    el.onerror = () => no(new Error(name));
    document.head.append(el);
  });

  function make({ L }) {
    let site = null;            // site.json: { api, owner, repo, branch }
    let sealed;                 // auth.json; null where the site has none (undefined: not read yet)
    let token = null;           // the opened token: here, for this visit, and nowhere else
    let python = null;          // web_backend.call
    let runs = null;            // what answers: { pyodide, python } (their versions), once it has started
    let ahead = false;          // the repository was ahead of what the site served when this page read it
    let wrote = 0;              // when this page last committed (the site serves it a minute or so later)
    const loaded = new Map();   // the three files this page may write: the repository's name for each, as read
    const revisions = new Map();  // the history's revisions: the commit each is in
    let says = () => {};

    // ---- the files ------------------------------------------------------------------------------------------------

    async function bytesOf(path) {
      const r = await plainFetch(new URL(path, HERE), { cache: 'no-store' });
      if (!r.ok) throw new Error(L(`网站上读不到 ${path}（${r.status}）：从 Mac 上重新导出一次`, `The site gave no ${path} (${r.status}): export again from the Mac`, `Die Website lieferte ${path} nicht (${r.status}): am Mac erneut exportieren`));
      return new Uint8Array(await r.arrayBuffer());
    }
    const jsonOf = async (path) => JSON.parse(text(await bytesOf(path)));

    async function readSite() {
      const s = await jsonOf('site.json');
      const name = /^[A-Za-z0-9._-]+$/;
      let api = null;
      try { api = new URL(String(s.api)); } catch (e) { /* (said below) */ }
      // (The token goes to this address: https, or this computer for a test — and the page's own policy names it too.)
      const ok = api && (api.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(api.hostname)) && name.test(s.owner) && name.test(s.repo) && /^[A-Za-z0-9._/-]+$/.test(s.branch);
      if (!ok) throw new Error(L('site.json 的内容不对：从 Mac 上用 export_static.py --editor --repo OWNER/NAME 重新导出', 'site.json is not right: export again from the Mac with export_static.py --editor --repo OWNER/NAME', "site.json stimmt nicht: am Mac mit export_static.py --editor --repo OWNER/NAME erneut exportieren"));
      site = { api: api.href.replace(/\/$/, ''), owner: s.owner, repo: s.repo, branch: s.branch };
    }

    async function readAuth() {
      try {
        const r = await plainFetch(new URL('auth.json', HERE), { cache: 'no-store' });
        sealed = r.ok ? JSON.parse(text(new Uint8Array(await r.arrayBuffer()))) : null;
      } catch (e) {
        sealed = null;
      }
      return state();
    }

    // ---- GitHub ---------------------------------------------------------------------------------------------------

    /** One request to the repository's API. Reads go without the token while nobody is signed in; a write never does. */
    async function gh(path, { method = 'GET', body, raw = false } = {}) {
      if (method !== 'GET' && !token) throw new Error(needSignIn());
      const headers = { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
      if (token) headers.Authorization = 'Bearer ' + token;
      if (body) headers['Content-Type'] = 'application/json';
      let r;
      try {
        r = await plainFetch(`${site.api}/repos/${site.owner}/${site.repo}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      } catch (e) {
        throw new Error(L('连不上 GitHub：网络通吗？', 'GitHub does not answer: is the network there?', "GitHub antwortet nicht: Besteht eine Netzwerkverbindung?"));
      }
      if (r.ok) return raw ? new Uint8Array(await r.arrayBuffer()) : r.json();
      const said = await r.json().then((j) => j.message || '', () => '');
      if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
        const at = new Date(Number(r.headers.get('x-ratelimit-reset')) * 1000);
        const when = Number.isNaN(at.getTime()) ? '' : ` ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
        throw new Error(token ? L(`GitHub 的请求次数用完了，${when} 之后再试`, `GitHub's allowance of requests is used up: try again after${when}`, `Das Anfragekontingent von GitHub ist aufgebraucht: nach${when} erneut versuchen`)
          : L(`不登录时 GitHub 每小时只让读 60 次，已经用完：登录，或${when} 之后再试`, `Without signing in GitHub allows 60 reads an hour, and they are used up: sign in, or try again after${when}`, `Ohne Anmeldung erlaubt GitHub 60 Lesezugriffe pro Stunde, und sie sind aufgebraucht: anmelden oder nach${when} erneut versuchen`));
      }
      if (r.status === 401) {
        throw new Error(L('GitHub 不认这个令牌了（过期或被撤销）：在 Mac 上用 web_editor_auth.py 换一个新的，再导出一次', 'GitHub no longer takes the token (it ended or was taken back): seal a new one with web_editor_auth.py on the Mac and export again',
          "GitHub akzeptiert das Token nicht mehr (abgelaufen oder widerrufen): am Mac mit web_editor_auth.py ein neues versiegeln und erneut exportieren"));
      }
      if (method !== 'GET' && (r.status === 403 || r.status === 404)) {
        throw new Error(L('这个令牌不能写这个仓库：它要有这个仓库的「Contents: Read and write」权限', 'The token may not write to this repository: it needs "Contents: Read and write" on it',
          "Das Token darf nicht in dieses Repository schreiben: Es braucht dort „Contents: Read and write“"));
      }
      const e = new Error(`GitHub: ${r.status} ${said}`.trim());
      e.status = r.status;
      throw e;
    }

    /** The repository's branch now: its commit, that commit's tree, and every file with the name git gives its content. */
    async function head() {
      const ref = await gh(`git/ref/heads/${site.branch}`);
      const commit = await gh(`git/commits/${ref.object.sha}`);
      return { commit: ref.object.sha, tree: commit.tree.sha, blobs: await blobsOf(commit.tree.sha) };
    }

    async function blobsOf(tree) {
      const t = await gh(`git/trees/${tree}?recursive=1`);
      if (t.truncated) throw new Error(L('仓库的文件太多，列不全', 'The repository has more files than GitHub lists at once', "Das Repository hat mehr Dateien, als GitHub auf einmal auflistet"));
      return new Map(t.tree.filter((x) => x.type === 'blob').map((x) => [x.path, x.sha]));
    }

    /** One commit of [plan.files] on top of [at]: nothing is written unless the repository still has what this page read. */
    async function commit(plan, at) {
      if (!token) throw new Error(needSignIn());
      for (const path of WRITES) {
        if (at.blobs.get(path) !== loaded.get(path)) {
          throw new Error(L('你打开这个页面之后，网站上的商店又变过了（别人发布过，或者刚发布的还在部署）：什么都没写。刷新页面，再改一次。',
            'The store on the site has changed since this page was opened (someone else published, or a publish is still being deployed): nothing was written. Reload the page and make the change again.',
            "Der Store auf der Website hat sich geändert, seit diese Seite geöffnet wurde (jemand anderer hat veröffentlicht, oder eine Veröffentlichung wird noch bereitgestellt): Es wurde nichts geschrieben. Seite neu laden und die Änderung erneut vornehmen."));
        }
      }
      const tree = [];
      const names = new Map();
      for (const [path, content] of Object.entries(plan.files)) {
        if (!WRITES.includes(path)) throw new Error('not a file the editor writes: ' + path);
        const bytes = utf8(content);
        const name = await blobSha(bytes);
        const made = await gh('git/blobs', { method: 'POST', body: { content: b64(bytes), encoding: 'base64' } });
        if (made.sha !== name) throw new Error(L(`GitHub 存下的 ${path} 和发过去的不一样：什么都没发布`, `GitHub kept ${path} differently from what was sent: nothing was published`, `GitHub hat ${path} anders gespeichert als gesendet: Es wurde nichts veröffentlicht`));
        tree.push({ path, mode: '100644', type: 'blob', sha: name });
        names.set(path, name);
      }
      const t = await gh('git/trees', { method: 'POST', body: { base_tree: at.tree, tree } });
      const c = await gh('git/commits', { method: 'POST', body: { message: plan.message, tree: t.sha, parents: [at.commit] } });
      try {
        await gh(`git/refs/heads/${site.branch}`, { method: 'PATCH', body: { sha: c.sha, force: false } });
      } catch (e) {
        if (e.status !== 409 && e.status !== 422) throw e;
        throw new Error(L('就在刚才有人往仓库里提交了别的改动：什么都没写。刷新页面，再改一次。', 'Someone else committed to the repository just now: nothing was written. Reload the page and make the change again.',
          "Jemand anderer hat soeben in das Repository geschrieben: Es wurde nichts geschrieben. Seite neu laden und die Änderung erneut vornehmen."));
      }
      names.forEach((name, path) => loaded.set(path, name));
      wrote = Date.now();
    }

    // ---- Python ---------------------------------------------------------------------------------------------------

    function py(name, body) {
      const out = JSON.parse(python(name, JSON.stringify(body || {})));
      if ('error' in out) throw new Error(out.error);
      return out.data;
    }

    async function boot() {
      says(L('正在启动浏览器里的 Python（第一次要下载约 5 MB，之后有缓存）…', 'Starting Python in the browser (about 5 MB the first time; kept by the browser after that)…', "Python wird im Browser gestartet (beim ersten Mal etwa 5 MB; danach im Cache des Browsers) …"));
      const runtime = (async () => {
        try {
          await Promise.all([script('pyodide.asm.js'), script('pyodide.js'), pinned('pyodide.asm.wasm'), pinned('python_stdlib.zip'), pinned('pyodide-lock.json')]);
          const pyodide = await window.loadPyodide({ indexURL: PYODIDE.base });
          fetched.clear();
          return pyodide;
        } catch (e) {
          throw new Error(L(`Python（Pyodide ${PYODIDE.version}）没能从 cdn.jsdelivr.net 加载（连不上，或者文件和钉住的那一份不一样）：`, `Python (Pyodide ${PYODIDE.version}) could not be loaded from cdn.jsdelivr.net (no connection, or not the file that was pinned): `,
            `Python (Pyodide ${PYODIDE.version}) konnte nicht von cdn.jsdelivr.net geladen werden (keine Verbindung, oder nicht die festgelegte Datei): `) + e.message);
        }
      })();
      runtime.catch(() => {});     // (told below, with the rest)
      await readSite();
      const list = await jsonOf('manifest.json');
      const files = new Map();     // what Python gets: its sources under py/, the store's files by their names
      const wanted = [...list.python.map((n) => ['py/' + n, 'editor/py/' + n]), ...list.inputs.map((n) => ['src/' + n, SRC + n]), ['../' + CATALOG, CATALOG]];
      await Promise.all(wanted.map(async ([path, inRepo]) => files.set(inRepo, await bytesOf(path))));
      // The site serves a publish a minute or so after the repository has it, and keeps files for some minutes more.
      // So each file is held to the repository's name for it, and one that differs is read from the repository: a
      // page opened right after a publish shows that publish, not the one before. (Where the repository cannot be
      // asked — offline, GitHub's hourly allowance — the site's files stand; a write checks them again anyway.)
      let repo = null;
      try { repo = await blobsOf(encodeURIComponent(site.branch)); } catch (e) { /* (the site's files stand) */ }
      for (const [inRepo, bytes] of files) {
        let name = await blobSha(bytes);
        const there = repo && repo.get(inRepo);
        if (there && there !== name) {
          try {
            files.set(inRepo, await gh(`git/blobs/${there}`, { raw: true }));
            name = there;
            ahead = true;
          } catch (e) { /* (the site's file stands) */ }
        }
        if (WRITES.includes(inRepo)) loaded.set(inRepo, name);
      }
      const pyodide = await runtime;
      if (pyodide.version !== PYODIDE.version) throw new Error(`Pyodide ${pyodide.version}`);
      says(L('正在读商店的文件…', "Reading the store's files…", "Die Dateien des Stores werden gelesen …"));
      pyodide.FS.mkdirTree(PY_DIR);
      for (const n of list.python) pyodide.FS.writeFile(`${PY_DIR}/${n}`, files.get('editor/py/' + n));
      pyodide.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(PY_DIR)})\nimport web_backend`);
      const backend = pyodide.pyimport('web_backend');
      backend.site(SITE.href);
      for (const n of list.inputs) backend.mount(n, text(files.get(SRC + n)));
      backend.mount(CATALOG, text(files.get(CATALOG)));
      python = (name, body) => backend.call(name, body);
      runs = { pyodide: pyodide.version, python: pyodide.runPython('import platform; platform.python_version()') };
    }

    let started = null;
    let authKnown;
    const authReady = new Promise((ok) => { authKnown = ok; });
    /** Starts Python and reads the store, once; [tell] is told what is going on meanwhile. Every call waits for it. */
    function start(tell) {
      if (started) return;
      says = tell || says;
      started = boot();
      started.catch(() => {});
      readAuth().then(authKnown);
    }
    function ready() {
      start();
      return started.catch((e) => { throw new Error(L('编辑器没能启动：', 'The editor could not start: ', "Der Editor konnte nicht starten: ") + e.message); });
    }

    // ---- the calls ------------------------------------------------------------------------------------------------

    // (One change at a time: a second press waits for the first.)
    let queue = Promise.resolve();
    const inTurn = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };

    function needSignIn() {
      return sealed ? L('先登录，才能保存和发布', 'Sign in first to save or publish', "Zum Speichern oder Veröffentlichen zuerst anmelden")
        : L('这个网站没有设置登录，只能看：保存、发布、回到旧版本都不能用', 'Signing in is not set up on this site, so it is read-only: nothing can be saved, published or put back', "Auf dieser Website ist keine Anmeldung eingerichtet, sie ist daher nur zum Ansehen: Speichern, Veröffentlichen und Zurücksetzen gehen nicht");
    }

    /** save, publish: Python says what the commit holds (and refuses what the Mac would refuse); this makes it. */
    async function write(name, body) {
      if (!token) throw new Error(needSignIn());        // (nothing is asked of GitHub without the sign-in)
      const at = await head();
      const plan = py(name, { ...body, paths: [...at.blobs.keys()] });
      if (plan.commit) {
        await commit(plan.commit, at);
        py('done', { files: plan.commit.files });
      }
      return plan.answer;
    }

    function seen() {
      try { return JSON.parse(sessionStorage.getItem(SEEN_KEY)) || {}; } catch (e) { return {}; }
    }

    /** The repository's commits that changed catalog.json: each one's revision and picks, read once a commit. */
    async function history(body) {
      const list = await gh(`commits?sha=${encodeURIComponent(site.branch)}&path=${CATALOG}&per_page=${HISTORY}`);
      const known = seen();
      const two = (n) => String(n).padStart(2, '0');
      const commits = await Promise.all(list.map(async (c) => {
        if (!known[c.sha]) {
          // (A commit that took catalog.json away has no catalogue to show: it is left out.)
          const raw = await gh(`contents/${CATALOG}?ref=${c.sha}`, { raw: true }).catch((e) => { if (e.status === 404) return null; throw e; });
          if (raw === null) return { sha: c.sha, revision: null, picks: [] };
          known[c.sha] = py('glance', { catalog: text(raw) });
        }
        const d = new Date(c.commit.committer.date);
        return { ...known[c.sha], sha: c.sha, time: `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` };
      }));
      try { sessionStorage.setItem(SEEN_KEY, JSON.stringify(known)); } catch (e) { /* (read again next time) */ }
      revisions.clear();
      commits.slice().reverse().forEach((c) => { if (c.revision != null) revisions.set(c.revision, c.sha); });
      return py('history', { ...body, commits });
    }

    async function rollback(body) {
      if (!token) throw new Error(needSignIn());
      if (!revisions.has(body.revision)) await history({ target: body.target, lang: body.lang });
      const sha = revisions.get(body.revision);
      if (!sha) throw new Error(L(`记录里没有 rev ${body.revision}`, `The history has no revision ${body.revision}`, `Der Verlauf hat keine Revision ${body.revision}`));
      const old = text(await gh(`contents/${CATALOG}?ref=${sha}`, { raw: true }));
      const at = await head();
      const plan = py('rollback', { ...body, catalog: old, paths: [...at.blobs.keys()] });
      await commit(plan.commit, at);
      py('done', { files: plan.commit.files });
      return plan.answer;
    }

    async function call(name, body) {
      await ready();
      if (name === 'save' || name === 'publish') return inTurn(() => write(name, body));
      if (name === 'rollback') return inTurn(() => rollback(body));
      if (name === 'history') return history(body);
      if (name === 'phone') return { ...py('phone', body), deploying: ahead || Date.now() - wrote < 120000 };
      if (['state', 'preview', 'diff', 'search'].includes(name)) return py(name, body);
      throw new Error('no such call');
    }

    // ---- the sign-in ----------------------------------------------------------------------------------------------

    const state = () => (sealed === undefined ? 'unknown' : sealed === null ? 'none' : token ? 'in' : 'out');

    // Wrong tries shut the form for a while, longer each time (1 s, 2 s, 4 s … five minutes at most), and a reload
    // does not open it again. (It slows the form only: see the note on auth.json at the top.)
    function fails() {
      try { const f = JSON.parse(localStorage.getItem(FAILS_KEY)); return f && f.n > 0 ? f : { n: 0, until: 0 }; } catch (e) { return { n: 0, until: 0 }; }
    }
    let failed = fails();
    const wait = () => Math.max(0, Math.ceil((failed.until - Date.now()) / 1000));
    function count(wrong) {
      failed = wrong ? { n: failed.n + 1, until: Date.now() + 1000 * Math.min(300, 2 ** failed.n) } : { n: 0, until: 0 };
      try { if (wrong) localStorage.setItem(FAILS_KEY, JSON.stringify(failed)); else localStorage.removeItem(FAILS_KEY); } catch (e) { /* (counted for this visit) */ }
    }

    /** True if the user name and password open the token (kept in memory from then on). */
    async function signIn(user, password) {
      if (!sealed || wait() > 0) return false;
      // (Inside another site's page, what is typed and pressed here may not be the user's own doing: no sign-in there.)
      if (window.top !== window.self) throw new Error(L('这个页面被嵌在别的网页里：直接打开它再登录', 'This page is shown inside another page: open it by itself to sign in', "Diese Seite wird innerhalb einer anderen Seite angezeigt: Zum Anmelden direkt öffnen"));
      const damaged = () => new Error(L('这个网站的登录文件（auth.json）坏了：在 Mac 上用 web_editor_auth.py 重新生成', "The site's sign-in file (auth.json) is damaged: write it again with web_editor_auth.py on the Mac", "Die Anmeldedatei der Website (auth.json) ist beschädigt: am Mac mit web_editor_auth.py neu schreiben"));
      let parts;
      try {
        if (sealed.v !== 1 || sealed.kdf !== 'PBKDF2-HMAC-SHA256' || sealed.cipher !== 'AES-256-GCM' || !Number.isInteger(sealed.iterations) || sealed.iterations < ROUNDS[0] || sealed.iterations > ROUNDS[1]) throw 0;
        parts = { salt: unb64(sealed.salt), iv: unb64(sealed.iv), data: unb64(sealed.sealed) };
        if (parts.salt.length !== 16 || parts.iv.length !== 12 || parts.data.length <= 16) throw 0;
      } catch (e) {
        throw damaged();
      }
      // (The user name is part of the salt: a wrong one gives another key, exactly as a wrong password does.)
      const salt = joined(parts.salt, utf8(user.trim().normalize('NFC')));
      const from = await crypto.subtle.importKey('raw', utf8(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: sealed.iterations }, from, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      let opened;
      try {
        opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: parts.iv, additionalData: utf8(AAD), tagLength: 128 }, key, parts.data);
      } catch (e) {
        count(true);
        return false;
      }
      try { token = String(JSON.parse(text(new Uint8Array(opened))).token); } catch (e) { throw damaged(); }
      count(false);
      return true;
    }

    return {
      start,
      call,
      runs: () => runs,
      picture: (path) => '../' + path,
      auth: { ready: authReady, state, wait, signIn, signOut() { token = null; } },
    };
  }

  // (One backend a page: asked for again, the same one is given.)
  let made = null;
  window.StoreEditorBackend = (options) => made || (made = make(options));
})();
