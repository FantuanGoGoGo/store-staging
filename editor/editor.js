'use strict';
// The theme store's editor (docs/xcore/store-editor.md). One page, no build step: it asks store_editor.py for the
// store's source files and for the front page a phone would show, and sends back what was changed. Every rule about
// order lives on the server (shelf.py, held to the phone's Catalog.front); this page only edits lists and draws.
//
// Three languages — English (the first a page opens in), Chinese, and German as written in Austria: every word on the
// page is written L('中文', 'English', 'Deutsch'); the server answers in the language each call names (its warnings,
// its lines of changes, its errors). The phone's own store is English in all three.
//
// Who answers the calls: store_editor.py on this Mac (POST /api/<name>), or — on the static site, where there is no
// server (export_static.py --editor, docs/xcore/store-editor.md §12) — the same Python run in the browser, which
// web.js sets up before this file as window.StoreEditorBackend. What differs on the page then is asked of WEB below.
(() => {
  const $ = (id) => document.getElementById(id);

  // ---- language ---------------------------------------------------------------------------------------------------

  // (A key of its own since 2026-11-28, when English became the language a page opens in: a choice made before, when
  // Chinese was, is not carried over.)
  const LANG_KEY = 'store-editor-language';
  /** The languages: its short name on the switch, the page's lang attribute in it, and its own name for itself. */
  const LANGS = [['en', 'EN', 'en', 'English'], ['zh', '中文', 'zh-CN', '中文'], ['de', 'DE-AT', 'de-AT', 'Deutsch (Österreich)']];
  let LANG = 'en';
  try { const v = localStorage.getItem(LANG_KEY); if (LANGS.some(([k]) => k === v)) LANG = v; } catch (e) { /* (a private window: English) */ }
  const L = (zh, en, de) => (LANG === 'zh' ? zh : LANG === 'de' && de != null ? de : en);
  const LIST = () => L('、', ', ', ', ');

  /** The static site's backend (web.js), or null on the Mac. It says its words through this page's L. */
  const WEB = window.StoreEditorBackend ? window.StoreEditorBackend({ L }) : null;
  const TOKEN = WEB ? '' : document.querySelector('meta[name="editor-token"]').content;
  /** Where a picture of the store is: the Mac's server has them at its root, the site one folder up from the editor. */
  const PIC = (path) => (WEB ? WEB.picture(path) : '/' + path);

  function setLang(lang) {
    if (LANG === lang) return;
    LANG = lang;
    try { localStorage.setItem(LANG_KEY, lang); } catch (e) { /* (kept for this visit only) */ }
    applyChrome();
    renderAll();
    refresh(true);
    loadPhone();
  }

  /** What the page says outside its parts: its language, its title, its landmarks. */
  function applyChrome() {
    document.documentElement.lang = LANGS.find(([k]) => k === LANG)[2];
    document.title = L('主题商店排序', 'Theme store order', "Reihung im Theme-Store");
    $('nav').setAttribute('aria-label', L('商店的各个位置', 'Places in the store', "Bereiche des Stores"));
    $('preview').setAttribute('aria-label', L('手机预览', 'Phone preview', "Handy-Vorschau"));
  }

  async function api(name, body = {}) {
    if (WEB) return WEB.call(name, { ...body, lang: LANG });
    let r;
    try {
      r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Editor-Token': TOKEN }, body: JSON.stringify({ ...body, lang: LANG }) });
    } catch (e) {
      throw new Error(L('编辑器的服务没有回应：它还在运行吗？（python3 tools/xcore_store/store_editor.py）', "The editor's server does not answer: is it running? (python3 tools/xcore_store/store_editor.py)", "Der Server des Editors antwortet nicht: Läuft er? (python3 tools/xcore_store/store_editor.py)"));
    }
    const data = await r.json().catch(() => ({ error: L('服务的回答看不懂', "The server's answer could not be read", "Die Antwort des Servers konnte nicht gelesen werden") }));
    if (!r.ok) throw new Error(data.error || r.statusText);
    return data;
  }

  // ---- building the page ------------------------------------------------------------------------------------------

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'checked' || k === 'disabled' || k === 'value') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
    return el;
  }
  const ICONS = {
    grip: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01"/></svg>',
    x: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    search: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>',
    undo: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5L2 6.5l3 3"/><path d="M2 6.5h7.5a4 4 0 010 8H7"/></svg>',
    phone: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="2"/><path d="M7 12h2"/></svg>',
    up: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 11V2M4.5 5.5L8 2l3.5 3.5M3 14h10"/></svg>',
    check: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#1D7A46" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>',
    warn: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2l6.5 11.5h-13z"/><path d="M8 6.5v3M8 11.8h.01"/></svg>',
    clock: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
    play: '<svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1.2v7.6L8.6 5z" fill="currentColor"/></svg>',
    logo: '<svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true"><rect x="1" y="1" width="26" height="26" rx="8" fill="#15171A"/><rect x="7" y="7" width="6" height="14" rx="2" fill="#fff"/><rect x="15" y="7" width="6" height="6" rx="2" fill="#fff"/><rect x="15" y="15" width="6" height="6" rx="2" fill="#8FA9F5"/></svg>',
  };
  function icon(name) {
    const t = document.createElement('template');
    t.innerHTML = ICONS[name];
    return t.content.firstChild;
  }

  let toastTimer = 0;
  function toast(text, long) {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), long ? 9000 : 4200);
  }

  // ---- state ------------------------------------------------------------------------------------------------------

  const S = {
    disk: null,        // ranking / pricing / promo as saved
    cfg: null,         // as being edited
    undo: [],
    section: 'picks',
    sim: { day: '', state: '', bought: false },
    pv: null,          // the server's answer: the front page for cfg on sim.day
    pvError: null,
    targets: {},
    phone: null,
    busy: '',
    focusId: null,
    windowAt: 0,
    scrolledFor: null,
    tab: 'All',        // the label pressed over the phone's page (Catalog.Front.tabs): All, Hot (shown as Picks), Live, a group, Free
    tabMoved: false,
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const R = () => S.cfg.ranking;
  const P = () => S.cfg.promo;
  const dirty = () => !!S.cfg && (!same(S.cfg.ranking, S.disk.ranking) || !same(S.cfg.promo, S.disk.promo));
  const card = (id) => (S.pv && S.pv.cards[id]) || { id, title: id, group: '', price: null };
  const title = (id) => card(id).title;
  const move = (a, from, to) => { const b = a.slice(); const [x] = b.splice(from, 1); b.splice(to, 0, x); return b; };

  function change(fn) {
    S.undo.push(clone({ ranking: S.cfg.ranking, promo: S.cfg.promo }));
    if (S.undo.length > 200) S.undo.shift();
    fn();
    renderAll();
    refresh();
  }

  function undo() {
    const u = S.undo.pop();
    if (!u) return;
    S.cfg.ranking = u.ranking;
    S.cfg.promo = u.promo;
    renderAll();
    refresh();
  }

  let pvTimer = 0;
  let pvSeq = 0;
  function refresh(now) {
    clearTimeout(pvTimer);
    pvTimer = setTimeout(async () => {
      const seq = ++pvSeq;
      document.querySelector('.phone')?.classList.add('stale');
      try {
        const pv = await api('preview', { ranking: S.cfg.ranking, promo: S.cfg.promo, pricing: S.cfg.pricing, day: S.sim.day, state: S.sim.state || null });
        if (seq !== pvSeq) return;
        S.pv = pv;
        S.pvError = null;
        // (A label that is no longer there — its group emptied — gives way to All, as a phone's page would.)
        if (S.tab !== 'All' && !(pv.tab && S.tab in pv.tab)) S.tab = 'All';
      } catch (e) {
        if (seq !== pvSeq) return;
        S.pvError = e.message;
      }
      renderAll();
    }, now ? 0 : 140);
  }

  // ---- the lists as the store arranges them ----------------------------------------------------------------------

  const groupsSeen = () => (S.pv ? S.pv.groupsSeen : []);

  /** Every group, in the order of the rows (ranking.json's groups, then any it leaves out). */
  function groupsAll(r = R()) {
    const listed = (r.groups || []).slice();
    return listed.concat(groupsSeen().filter((g) => !listed.includes(g)));
  }

  /** A group's themes in the order the build gives them: as ranking.json's order says, then the rest newest first. */
  function groupOrder(g, r = R()) {
    if (!S.pv) return [];
    const inGroup = Object.values(S.pv.cards).filter((c) => c.group === g);
    const order = ((r.order || {})[g] || []).filter((id) => inGroup.some((c) => c.id === id));
    const rest = inGroup.filter((c) => !order.includes(c.id)).sort((a, b) => (b.added || '').localeCompare(a.added || ''));
    return order.concat(rest.map((c) => c.id));
  }

  /** What changed in a list, as lines (store_editor.list_change does the same for publishing). */
  function listChange(area, key, old, now, name = title) {
    const out = [];
    now.forEach((id, i) => { if (!old.includes(id)) out.push({ area, key, kind: 'add', text: L(`${name(id)} 加到第 ${i + 1} 位`, `${name(id)} added at #${i + 1}`, `${name(id)} an Position ${i + 1} hinzugefügt`) }); });
    old.forEach((id, i) => { if (!now.includes(id)) out.push({ area, key, kind: 'remove', text: L(`${name(id)} 移出（原第 ${i + 1} 位）`, `${name(id)} removed (was #${i + 1})`, `${name(id)} entfernt (war an Position ${i + 1})`) }); });
    const a = old.filter((id) => now.includes(id));
    const b = now.filter((id) => old.includes(id));
    if (!same(a, b)) {
      // (Moved = out of its order among the ones in both lists; its places as they are in each list.)
      const moved = b.filter((id, i) => a.indexOf(id) !== i);
      out.push({ area, key, kind: 'move', text: L('顺序：', 'Order: ', "Reihenfolge: ") + moved.slice(0, 5).map((id) => `${name(id)} ${old.indexOf(id) + 1}→${now.indexOf(id) + 1}`).join(LIST()) + (moved.length > 5 ? ' …' : '') });
    }
    return out;
  }

  function changes() {
    if (!S.cfg || !S.pv) return [];
    const d = S.disk;
    const out = [];
    out.push(...listChange('Our picks', 'picks', d.ranking.picks || [], R().picks || []));
    out.push(...listChange('Live wallpapers', 'live', d.ranking.live || [], R().live || []));
    out.push(...listChange(L('橱窗', 'Window', "Auslage"), 'window', d.promo.hero || [], P().hero || []));
    out.push(...listChange(L('分类行', 'Rows', "Reihen"), 'groups', groupsAll(d.ranking), groupsAll(), (g) => g));
    out.push(...listChange(L('收起成入口卡', 'Folded into one card', "Zu einer Karte zusammengefasst"), 'folded', d.ranking.folded || [], R().folded || [], (g) => g));
    for (const g of groupsSeen()) out.push(...listChange(L(`${g} 行`, `${g} row`, `Reihe ${g}`), 'group:' + g, groupOrder(g, d.ranking), groupOrder(g)));
    const names = { holidayInSeason: L('当季节日排前', 'Holiday in season first', "Feiertag in der Saison zuerst"), userState: L('用户的州排前', "User's state first", "Bundesstaat des Nutzers zuerst"), freeFirst: L('免费的排前', 'Free first', "Kostenlose zuerst") };
    for (const k of Object.keys(names)) {
      const was = (d.ranking.auto || {})[k] !== false;
      const is = (R().auto || {})[k] !== false;
      if (was !== is) out.push({ area: L('自动规则', 'Automatic rules', "Automatische Regeln"), key: 'auto', kind: 'move', text: L(`${names[k]}：${is ? '开' : '关'}`, `${names[k]}: ${is ? 'on' : 'off'}`, `${names[k]}: ${is ? 'ein' : 'aus'}`) });
    }
    const bo = d.promo.badges || {};
    const bn = P().badges || {};
    const badges = L('角标', 'Badges', "Badges");
    if (bo.newDays !== bn.newDays || bo.since !== bn.since) {
      out.push({ area: badges, key: 'badges', kind: 'move', text: L(`New：上架后 ${bn.newDays} 天，${bn.since || '不限'} 之后上架的`, `New: ${bn.newDays} days after a theme is added, for themes added after ${bn.since || 'any day'}`, `New: ${bn.newDays} Tage nach dem Hinzufügen, für Themes ab ${bn.since || 'jedem Datum'}`) });
    }
    const mo = bo.manual || {};
    const mn = bn.manual || {};
    for (const id of new Set([...Object.keys(mo), ...Object.keys(mn)])) {
      if (mo[id] !== mn[id]) out.push({ area: badges, key: 'badges', kind: mn[id] ? (mo[id] ? 'move' : 'add') : 'remove', text: L(`${title(id)}：${mo[id] || '无'} → ${mn[id] || '无'}`, `${title(id)}: ${mo[id] || 'none'} → ${mn[id] || 'none'}`, `${title(id)}: ${mo[id] || 'keines'} → ${mn[id] || 'keines'}`) });
    }
    return out;
  }

  /** Put an area back as it was saved. */
  function revert(key) {
    change(() => {
      const d = clone(S.disk);
      if (key === 'picks' || key === 'live' || key === 'groups' || key === 'auto' || key === 'folded') {
        if (key in d.ranking) R()[key] = d.ranking[key]; else delete R()[key];
      } else if (key === 'window') {
        P().hero = d.promo.hero || [];
      } else if (key === 'badges') {
        P().badges = d.promo.badges;
      } else if (key.startsWith('group:')) {
        const g = key.slice(6);
        R().order = R().order || {};
        if (d.ranking.order && d.ranking.order[g]) R().order[g] = d.ranking.order[g]; else delete R().order[g];
      }
    });
  }

  // ---- top bar ----------------------------------------------------------------------------------------------------

  /** A target this editor has (the static site has staging alone: its state says production is not set up). */
  const hasTarget = (name) => !(S.targets[name] && S.targets[name].unset);

  function renderTop() {
    const top = $('top');
    const n = changes().length;
    const t = S.targets;
    const rev = (x) => (x && x.revision != null ? 'rev ' + x.revision : L('还没发布', 'not published', "nicht veröffentlicht"));
    const blocked = !!S.pvError || !S.pv;
    const prod = hasTarget('prod');
    // (Some of the bar is not always there — production, the sign-in: what is null is left out.)
    top.replaceChildren(...[
      h('div', { class: 'brand' }, icon('logo'), L('主题商店 · 排序', 'Theme store · Order', "Theme-Store · Reihung")),
      h('div', { class: 'revs' }, h('span', null, 'Staging ', h('b', null, rev(t.staging))), prod ? [h('span', null, '·'), h('span', null, 'Production ', h('b', null, rev(t.prod)))] : null),
      h('div', { class: 'spacer' }),
      dirty() ? h('span', { class: 'pill warn' }, L(`${n || '有'} 处未保存`, `${n || 'Some'} unsaved`, `${n || 'Einige'} nicht gespeichert`)) : h('span', { class: 'pill good' }, L('已保存', 'Saved', "Gespeichert")),
      h('button', { class: 'btn', type: 'button', onclick: undo, disabled: !S.undo.length, title: '⌘Z' }, icon('undo'), L('撤销', 'Undo', "Rückgängig")),
      h('button', { class: 'btn', type: 'button', onclick: () => save().catch((e) => toast(e.message, true)), disabled: !dirty() || blocked || !!S.busy, title: '⌘S' }, L('保存', 'Save', "Speichern")),
      h('button', { class: 'btn soft', type: 'button', onclick: pushStaging, disabled: blocked || !!S.busy }, icon('phone'),
        S.busy === 'staging' ? L('正在推…', 'Pushing…', "Wird übertragen …") : dirty() ? L('保存并推到 Staging', 'Save & push to staging', "Speichern & auf Staging") : L('推到 Staging 手机看', 'Push to staging', "Auf Staging")),
      prod ? h('button', { class: 'btn primary', type: 'button', onclick: publishDialog, disabled: blocked || !!S.busy }, icon('up'), L('发布到 Production…', 'Publish to production…', "Auf Production …")) : null,
      h('button', { class: 'btn', type: 'button', onclick: historyDialog, 'aria-label': L('发布记录', 'Publish history', "Veröffentlichungsverlauf") }, icon('clock'), L('记录', 'History', "Verlauf")),
      WEB ? signedAs() : null,
      h('div', { class: 'lang', role: 'group', 'aria-label': L('界面语言', 'Language', "Sprache") },
        LANGS.map(([k, short, tag, full]) => h('button', { type: 'button', 'aria-pressed': String(LANG === k), lang: tag, title: full, 'aria-label': full, onclick: () => setLang(k) }, short))),
    ].filter(Boolean));
  }

  // ---- nav --------------------------------------------------------------------------------------------------------

  function renderNav() {
    const changed = new Set(changes().map((c) => c.key));
    const item = (key, label, count, disabled) => h('button', {
      type: 'button', 'aria-current': S.section === key ? 'true' : 'false', disabled,
      onclick: () => { S.section = key; S.scrolledFor = null; S.tab = 'All'; renderAll(); $('main').scrollTop = 0; },
    }, h('span', null, label, changed.has(key) ? h('span', { class: 'dot', title: L('有未保存的改动', 'Unsaved changes', "Nicht gespeicherte Änderungen") }) : null), h('span', { class: 'n' }, count));
    const auto = R().auto || {};
    const on = ['holidayInSeason', 'userState', 'freeFirst'].filter((k) => auto[k] !== false).length;
    const rows = S.pv ? Object.fromEntries(S.pv.rows.map((r) => [r.group, r.items.length])) : {};
    const hand = (P().hero || []).length;
    const days = (P().badges || {}).newDays ?? 0;
    $('nav').replaceChildren(
      h('div', { class: 'group' }, h('h2', null, L('商店首页', 'Store front', "Startseite des Stores")),
        item('window', L('橱窗', 'Window', "Auslage"), hand ? L(`手放 ${hand}`, `${hand} by hand`, `${hand} von Hand`) : L('自动', 'auto', "automatisch")),
        item('picks', 'Our picks', (R().picks || []).length),
        item('live', 'Live wallpapers', (R().live || []).length),
        item('groups', L('分类行的顺序', 'Order of rows', "Reihenfolge der Reihen"), groupsAll().length)),
      h('div', { class: 'group' }, h('h2', null, L('分类里的顺序', 'Order within groups', "Reihenfolge in den Gruppen")), groupsAll().map((g) => item('group:' + g, g, rows[g] ?? ''))),
      h('div', { class: 'group' }, h('h2', null, L('规则', 'Rules', "Regeln")),
        item('auto', L('自动规则', 'Automatic rules', "Automatische Regeln"), L(`${on} / 3 开`, `${on} / 3 on`, `${on} / 3 aktiv`)),
        item('badges', L('角标', 'Badges', "Badges"), L(`New ${days} 天`, `New ${days} days`, `New ${days} Tage`)),
        item('search', L('搜索关键词', 'Search keywords', "Suchbegriffe"), S.search ? S.search.keywords : ''),
        item('pricing', L('价格', 'Prices', "Preise"), L('二期', 'later', "später"), true)),
    );
  }

  // ---- main: the editors ------------------------------------------------------------------------------------------

  function tagsFor(c) {
    return h('div', { class: 'tags' },
      c.price ? h('span', { class: 'tag' }, c.price) : h('span', { class: 'tag free' }, L('免费', 'Free', "Gratis")),
      c.moving ? h('span', { class: 'tag live' }, icon('play'), 'Live') : null,
      c.badge && c.badge !== 'New' ? h('span', { class: c.inSeason ? 'tag season' : 'tag' }, c.badge) : null,
      c.new ? h('span', { class: 'tag new' }, 'New') : null);
  }

  /** A list that is put in order by dragging (or the arrow keys on a row's handle). */
  function sortable({ ids, original, label, onChange, remove, where, row }) {
    const ol = h('ol', { class: 'list', 'aria-label': label });
    ids.forEach((id, i) => {
      const isNew = original && !original.includes(id);
      const moved = original && !isNew && original.indexOf(id) !== i;
      const li = h('li', { class: 'row' + (isNew || moved ? ' changed' : ''), draggable: 'true', 'data-i': i, 'data-id': id });
      const grip = h('button', {
        type: 'button', class: 'grip', 'aria-label': L(`拖动 ${row.name(id)}（也可以按方向键上下移动）`, `Drag ${row.name(id)} (or use the up and down arrow keys)`, `${row.name(id)} ziehen (oder mit den Pfeiltasten nach oben und unten)`),
        onkeydown: (e) => {
          const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -1;
          if (to < 0 || to >= ids.length) return;
          e.preventDefault();
          S.focusId = 'grip:' + id;
          onChange(move(ids, i, to));
        },
      }, icon('grip'));
      grip.id = 'grip:' + id;
      const w = where ? where(id) : null;
      li.append(...[
        grip,
        h('span', { class: 'rank' }, i + 1),
        row.thumb ? row.thumb(id) : null,
        h('div', { class: 'who' }, h('span', { class: 'name' }, row.name(id), isNew ? h('span', { class: 'tag solid' }, L('新加入', 'New here', "Neu hier")) : null), h('span', { class: 'sub' }, row.sub(id))),
        row.tags ? row.tags(id) : null,
        where ? h('span', { class: 'where', title: L('用右边的模拟日期和州算出来的', 'Worked out for the day and state on the right', "Berechnet für den Tag und den Bundesstaat rechts") }, w == null ? L('手机上不显示', 'Not shown', "Nicht angezeigt") : L(`手机上第 ${w}`, `#${w} on phone`, `Nr. ${w} am Handy`)) : null,
        remove ? h('button', { type: 'button', class: 'x', 'aria-label': L(`把 ${row.name(id)} 移出`, `Remove ${row.name(id)}`, `${row.name(id)} entfernen`), onclick: () => remove(id) }, icon('x')) : null,
      ].filter(Boolean));
      ol.append(li);
    });
    let from = -1;
    const clear = () => ol.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    ol.addEventListener('dragstart', (e) => {
      const li = e.target.closest('.row');
      if (!li || e.target.closest('input')) return;
      from = +li.dataset.i;
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', li.dataset.id);
    });
    ol.addEventListener('dragover', (e) => {
      if (from < 0) return;
      e.preventDefault();
      const li = e.target.closest('.row');
      clear();
      if (!li) return;
      const r = li.getBoundingClientRect();
      li.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    ol.addEventListener('dragleave', (e) => { if (!ol.contains(e.relatedTarget)) clear(); });
    ol.addEventListener('drop', (e) => {
      e.preventDefault();
      const li = e.target.closest('.row');
      if (!li || from < 0) return;
      let to = +li.dataset.i + (li.classList.contains('drop-after') ? 1 : 0);
      const f = from;
      from = -1;
      clear();
      if (to > f) to -= 1;
      if (to !== f) onChange(move(ids, f, to));
    });
    ol.addEventListener('dragend', () => { from = -1; clear(); ol.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging')); });
    return ol;
  }

  const themeRow = {
    name: (id) => title(id),
    sub: (id) => { const c = card(id); return [c.group, c.state, c.holiday ? L('节日', 'holiday', "Feiertag") : null].filter(Boolean).join(' · '); },
    thumb: (id) => { const c = card(id); return c.picture ? h('img', { class: 'thumb', src: PIC(c.picture), alt: '', loading: 'lazy' }) : h('span', { class: 'thumb' }); },
    tags: (id) => tagsFor(card(id)),
  };

  /** A search box that adds a theme. */
  function adder(key, candidates, onPick, placeholder) {
    placeholder = placeholder || L('添加主题：输入名字或分类', 'Add a theme: its name or group', "Theme hinzufügen: Name oder Gruppe");
    const wrap = h('div', { class: 'adder' });
    const input = h('input', { type: 'search', id: 'adder:' + key, placeholder, autocomplete: 'off', 'aria-label': placeholder });
    const menu = h('div', { class: 'menu', role: 'listbox', hidden: true });
    let at = 0;
    let found = [];
    const show = () => {
      const q = input.value.trim().toLowerCase();
      found = candidates().filter((id) => { const c = card(id); return !q || c.title.toLowerCase().includes(q) || id.includes(q) || (c.group || '').toLowerCase().includes(q); }).slice(0, 40);
      at = Math.min(at, Math.max(0, found.length - 1));
      menu.replaceChildren(...(found.length ? found.map((id, i) => {
        const c = card(id);
        return h('button', { type: 'button', role: 'option', class: i === at ? 'on' : '', onmousedown: (e) => { e.preventDefault(); pick(id); } },
          themeRow.thumb(id), h('span', { class: 'who' }, h('span', { class: 'name' }, c.title), h('span', { class: 'sub' }, c.group)), tagsFor(c));
      }) : [h('div', { class: 'empty' }, L('没有可以加的主题', 'No theme to add', "Kein Theme zum Hinzufügen"))]));
      menu.hidden = false;
    };
    const pick = (id) => { input.value = ''; menu.hidden = true; onPick(id); };
    input.addEventListener('focus', show);
    input.addEventListener('input', () => { at = 0; show(); });
    input.addEventListener('blur', () => setTimeout(() => { menu.hidden = true; }, 120));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { at = Math.min(at + 1, found.length - 1); show(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { at = Math.max(at - 1, 0); show(); e.preventDefault(); }
      else if (e.key === 'Enter' && found[at]) { pick(found[at]); e.preventDefault(); }
      else if (e.key === 'Escape') { menu.hidden = true; }
    });
    wrap.append(icon('search'), input, menu);
    return wrap;
  }

  const head = (t, p, side) => h('div', { class: 'card-head' }, h('div', { class: 't' }, h('h1', null, t), p ? h('p', null, p) : null), side || null);
  const allIds = () => (S.pv ? Object.keys(S.pv.cards) : []);
  const posIn = (list) => (id) => { const i = list.indexOf(id); return i < 0 ? null : i + 1; };

  function sectionPicks() {
    const ids = R().picks || [];
    const set = (v) => change(() => { R().picks = v; });
    return [h('section', { class: 'card' },
      head('Our picks', L('商店第一行（手机上叫 Picks），也是所有主题里排在最前的一组。拖动排序；建议 6–10 个，放收费的新作和旗舰。当季节日、用户的州会排在这一行的最前面（自动规则）。',
        'The first row of the store (called Picks on the phone), and the themes that stand first in the whole store. Drag to order; 6–10 is a good number, the new and best paid themes. A holiday in season and the user\'s own state go to the front of this row (automatic rules).', "Die erste Reihe des Stores (am Handy „Picks“) und die Themes, die im ganzen Store vorne stehen. Zum Ordnen ziehen; 6–10 sind eine gute Anzahl, die neuen und besten kostenpflichtigen Themes. Ein Feiertag in der Saison und der Bundesstaat des Nutzers kommen in dieser Reihe nach vorne (automatische Regeln)."),
      adder('picks', () => allIds().filter((id) => !ids.includes(id)), (id) => set(ids.concat(id)))),
      ids.length ? sortable({ ids, original: S.disk.ranking.picks || [], label: L('Our picks 的顺序', 'Order of Our picks', "Reihenfolge von Our picks"), onChange: set, remove: (id) => set(ids.filter((x) => x !== id)), where: posIn(S.pv.picks), row: themeRow })
        : h('div', { class: 'empty-list' }, L('没有推荐：这一行不会出现', 'No picks: the row is not shown', "Keine Picks: Die Reihe wird nicht angezeigt")))];
  }

  function sectionLive() {
    const ids = R().live || [];
    const set = (v) => change(() => { R().live = v; });
    const unlisted = S.pv.live.filter((id) => !ids.includes(id));
    return [h('section', { class: 'card' },
      head('Live wallpapers', L('有动态壁纸的主题一行。这里列出的按这个顺序排在前面；没列出的动态主题跟在后面。只能放真有动态壁纸的主题。',
        'The row of themes whose wallpaper moves. The ones listed here come first, in this order; the moving themes not listed follow them. Only themes with a moving wallpaper can go here.', "Die Reihe der Themes mit bewegtem Hintergrund. Die hier aufgeführten kommen zuerst, in dieser Reihenfolge; nicht aufgeführte bewegte Themes folgen danach. Nur Themes mit bewegtem Hintergrund können hier stehen."),
      adder('live', () => allIds().filter((id) => card(id).moving && !ids.includes(id)), (id) => set(ids.concat(id)), L('添加动态主题', 'Add a moving theme', "Bewegtes Theme hinzufügen"))),
      ids.length ? sortable({ ids, original: S.disk.ranking.live || [], label: L('Live 行的顺序', 'Order of the Live row', "Reihenfolge der Live-Reihe"), onChange: set, remove: (id) => set(ids.filter((x) => x !== id)), where: posIn(S.pv.live), row: themeRow })
        : h('div', { class: 'empty-list' }, L('空着：所有动态主题按免费的在前排', 'Empty: every moving theme, free ones first', "Leer: alle bewegten Themes, kostenlose zuerst")),
      unlisted.length ? h('p', { class: 'note dim' }, L('跟在后面的（没列出）：', 'Following (not listed): ', "Danach (nicht aufgeführt): ") + unlisted.map(title).join(LIST())) : null)];
  }

  function whyWindow(id) {
    const c = card(id);
    const r = [];
    if ((P().hero || []).includes(id)) r.push(L('手放', 'by hand', "von Hand"));
    if (c.state && c.state === S.sim.state) r.push(L('用户的州', "user's state", "Bundesstaat des Nutzers"));
    if (c.inSeason) r.push(L('当季节日', 'holiday in season', "Feiertag in der Saison"));
    if ((R().picks || []).includes(id)) r.push('Our picks');
    if (c.badge) r.push(L(`角标「${c.badge}」`, `badge "${c.badge}"`, `Badge „${c.badge}“`));
    return r.join(' · ') || '—';
  }

  function sectionWindow() {
    const ids = P().hero || [];
    const set = (v) => change(() => { P().hero = v; });
    const now = S.pv.window;
    return [
      h('section', { class: 'card' },
        head(L('橱窗', 'Window', "Auslage"), L('商店最上面的轮播，最多 5 个。手放的排在最前（免费的也可以放）；其余由自动规则按这个顺序挑收费的：当季节日、Our picks、带角标的。手放的没有到期时间，记得撤。',
          'The carousel at the top of the store, five at most. Themes placed by hand come first (free ones too); the rules fill the rest with paid themes, in this order: the holiday in season, Our picks, those with a badge. A theme placed by hand has no end date: remember to take it out.', "Die Auslage oben im Store: ein Karussell mit höchstens fünf Themes. Von Hand platzierte Themes kommen zuerst (auch kostenlose); die Regeln füllen den Rest mit kostenpflichtigen Themes, in dieser Reihenfolge: der Feiertag in der Saison, Our picks, die mit einem Badge. Ein von Hand platziertes Theme hat kein Enddatum: Denken Sie daran, es wieder herauszunehmen."),
        adder('window', () => allIds().filter((id) => !ids.includes(id)), (id) => set(ids.concat(id)), L('手放一个主题', 'Place a theme by hand', "Theme von Hand platzieren"))),
        ids.length ? sortable({ ids, original: S.disk.promo.hero || [], label: L('橱窗手放的顺序', 'Order of the themes placed by hand', "Reihenfolge der von Hand platzierten Themes"), onChange: set, remove: (id) => set(ids.filter((x) => x !== id)), where: posIn(now), row: themeRow })
          : h('div', { class: 'empty-list' }, L('没有手放：橱窗由自动规则决定', 'Nothing placed by hand: the rules fill the window', "Nichts von Hand platziert: Die Regeln füllen die Auslage"))),
      h('section', { class: 'card' },
        h('h2', null, L(`这一天手机上的橱窗（${now.length} 个）`, `The window on the phone that day (${now.length})`, `Die Auslage am Handy an diesem Tag (${now.length})`)),
        now.length ? h('ol', { class: 'list' }, now.map((id, i) => h('li', { class: 'row' }, h('span', { class: 'rank' }, i + 1), themeRow.thumb(id),
          h('div', { class: 'who' }, h('span', { class: 'name' }, title(id)), h('span', { class: 'sub' }, L('为什么在这：', 'Why: ', "Warum: ") + whyWindow(id))), tagsFor(card(id)))))
          : h('div', { class: 'empty-list' }, L('这一天橱窗是空的', 'The window is empty that day', "Die Auslage ist an diesem Tag leer"))),
    ];
  }

  function sectionGroups() {
    const ids = groupsAll();
    const free = new Set(((S.cfg.pricing || {}).free || {}).groups || []);
    const rowSize = Object.fromEntries(S.pv.rows.map((r) => [r.group, r.items.length]));
    const set = (v) => change(() => { R().groups = v; });
    const folded = new Set(R().folded || []);
    const fold = (g, on) => change(() => { const now = (R().folded || []).filter((x) => x !== g); if (on) now.push(g); if (now.length) R().folded = now; else delete R().folded; });
    return [h('section', { class: 'card' },
      head(L('分类行的顺序', 'Order of rows', "Reihenfolge der Reihen"), L('商店里 Picks、Live 之后，每个分类一行，按这个顺序往下排。整组免费的（50 States、Clean、Material）一般放最后：它们不需要推销，用户所在的州会被自动规则顶到前面。',
        "After Picks and Live, one row per group, top to bottom in this order. Groups that are free as a whole (50 States, Clean, Material) usually go last: they need no selling, and the user's own state is brought forward by the rules.", "Nach Picks und Live eine Reihe pro Gruppe, von oben nach unten in dieser Reihenfolge. Gruppen, die ganz kostenlos sind (50 States, Clean, Material), kommen meist zuletzt: Sie müssen nicht verkauft werden, und der Bundesstaat des Nutzers wird von den Regeln nach vorne geholt.")),
      sortable({ ids, original: groupsAll(S.disk.ranking), label: L('分类行的顺序', 'Order of rows', "Reihenfolge der Reihen"), onChange: set, where: posIn(S.pv.rows.map((r) => r.group)), row: {
        name: (g) => g,
        sub: (g) => L(`${rowSize[g] ?? 0} 个主题`, `${rowSize[g] ?? 0} themes`, `${rowSize[g] ?? 0} Themes`) + (free.has(g) ? L(' · 整组免费', ' · all free', " · alle kostenlos") : '') + (folded.has(g) ? L(' · 收起成入口卡', ' · one card', " · eine Karte") : ''),
      } })),
      // Folding: a group shown as one card on the store's front page, the whole group a tap away (Catalog.folded).
      h('section', { class: 'card' },
        head(L('收起成入口卡', 'Fold into one card', "Zu einer Karte zusammenfassen"), L('勾上的分类在商店首页只占一张卡：知道用户的州就是「Your state」那一个州，不知道就是「Find your state」，点进去才是整组。顶部筛选和 Free 里也不再列出它。需要新版本 App；老版本照旧整行显示。',
          "A ticked group takes one card on the store's front page: the user's own state where it is known (\"Your state\"), else \"Find your state\"; the whole group is a tap away. It leaves the filters and Free too. Needs the new app; older ones still show the whole row.", "Eine angehakte Gruppe nimmt auf der Startseite des Stores nur eine Karte ein: den Bundesstaat des Nutzers, wo er bekannt ist („Your state“), sonst „Find your state“; die ganze Gruppe ist einen Tipp entfernt. Sie verschwindet auch aus den Reitern und aus Free. Braucht die neue App; ältere zeigen weiterhin die ganze Reihe.")),
        h('div', { class: 'fold-list' }, ids.map((g) => h('label', { class: 'fold' },
          h('input', { type: 'checkbox', checked: folded.has(g), onchange: (e) => fold(g, e.target.checked) }),
          h('span', null, g), h('em', null, L(`${rowSize[g] ?? 0} 个主题`, `${rowSize[g] ?? 0} themes`, `${rowSize[g] ?? 0} Themes`))))))];
  }

  function sectionGroup(g) {
    const ids = groupOrder(g);
    const row = (S.pv.rows.find((r) => r.group === g) || { items: [] }).items;
    const auto = R().auto || {};
    const rules = [auto.userState !== false ? L('用户的州', "the user's state", "den Bundesstaat des Nutzers") : null, auto.holidayInSeason !== false ? L('当季节日', 'the holiday in season', "den Feiertag in der Saison") : null,
      auto.freeFirst !== false ? L('免费的', 'free themes', "kostenlose Themes") : null].filter(Boolean);
    const set = (v) => change(() => { R().order = R().order || {}; R().order[g] = v; });
    return [h('section', { class: 'card' },
      head(g, (rules.length ? L(`手机上这一行先按自动规则把 ${rules.join(' → ')} 提到前面，再按这里的顺序。`, `On the phone the rules first bring ${rules.join(', then ')} to the front of this row; then this order.`, `Am Handy holen die Regeln zuerst ${rules.join(', dann ')} an den Anfang dieser Reihe; danach gilt diese Reihenfolge.`)
        : L('自动规则都关着：手机上完全按这里的顺序。', 'The automatic rules are off: the phone keeps exactly this order.', "Die automatischen Regeln sind aus: Das Handy behält genau diese Reihenfolge.")) + L(' 右边「手机上第几」就是最后的结果。', ' The "# on phone" column is the result.', " Die Spalte „Nr. am Handy“ zeigt das Ergebnis.")),
      sortable({ ids, original: groupOrder(g, S.disk.ranking), label: L(`${g} 行的顺序`, `Order of the ${g} row`, `Reihenfolge der Reihe ${g}`), onChange: set, where: posIn(row), row: themeRow }))];
  }

  function sectionAuto() {
    const auto = R().auto || {};
    const set = (k, v) => change(() => { R().auto = Object.assign({ holidayInSeason: true, userState: true, freeFirst: true }, R().auto || {}, { [k]: v }); });
    const cards = Object.values(S.pv.cards);
    const season = cards.filter((c) => c.inSeason).map((c) => L(`${c.title}（${c.badge || ''}）`, `${c.title} (${c.badge || ''})`, `${c.title} (${c.badge || ''})`));
    const st = S.sim.state ? cards.find((c) => c.state === S.sim.state) : null;
    const sw = (k, label, text, example) => h('div', { class: 'switch-row' },
      h('div', { class: 't' }, h('b', null, label), h('span', null, text), example ? h('em', null, example) : null),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: auto[k] !== false, 'aria-label': label, onchange: (e) => set(k, e.target.checked) }), h('span')));
    return [h('section', { class: 'card' },
      head(L('自动规则', 'Automatic rules', "Automatische Regeln"), L('在你排好的顺序之上，手机按当天的日期和用户自动调整的三条规则。关掉哪条，那部分就完全按手排的顺序。',
        'Three rules the phone applies on top of your order, by the day and the user. Turn one off and that part keeps exactly the order you gave.', "Drei Regeln, die das Handy je nach Tag und Nutzer zusätzlich zu Ihrer Reihenfolge anwendet. Ist eine aus, behält dieser Teil genau Ihre Reihenfolge.")),
      sw('holidayInSeason', L('当季节日排最前', 'Holiday in season first', "Feiertag in der Saison zuerst"),
        L('节日主题在它的季节里（节日前几周到节日当天）排到整个商店最前面、进橱窗，并显示倒计时；其他节日按日子远近排。',
          "A holiday's theme in its season (some weeks before the day, through the day) goes to the very front of the store and into the window, with a countdown; other holidays by how near their day is.", "Das Theme eines Feiertags kommt in seiner Saison (einige Wochen vor dem Tag bis zum Tag selbst) ganz an den Anfang des Stores und in die Auslage, mit Countdown; andere Feiertage danach, je nachdem, wie nahe ihr Tag ist."),
        season.length ? L('这一天在季节里：', 'In season that day: ', "An diesem Tag in der Saison: ") + season.join(LIST()) : L('这一天没有节日在季节里', 'No holiday is in season that day', "An diesem Tag ist kein Feiertag in der Saison")),
      sw('userState', L('用户所在的州排最前', "The user's state first", "Der Bundesstaat des Nutzers zuerst"),
        L('知道用户在哪个州时，那个州的主题排在 50 States 行和整个商店列表的最前面；只知道时区时，那个时区的几个州排前。（州主题是免费的，所以不会自动进橱窗。）',
          "Where the launcher knows the user's state, its theme stands first in the 50 States row and in the store's list; where it only knows the time zone, that zone's states come first. (State themes are free, so they never enter the window by themselves.)", "Wo der Launcher den Bundesstaat des Nutzers kennt, steht dessen Theme an erster Stelle in der Reihe 50 States und in der Liste des Stores; kennt er nur die Zeitzone, kommen die Bundesstaaten dieser Zone zuerst. (Bundesstaat-Themes sind kostenlos und kommen daher nie von selbst in die Auslage.)"),
        S.sim.state ? (st ? L(`模拟用户在 ${S.sim.state}：${st.title} 排最前`, `User in ${S.sim.state}: ${st.title} comes first`, `Nutzer in ${S.sim.state}: ${st.title} kommt zuerst`) : '') : L('右边选一个州就能看到效果', 'Pick a state on the right to see it', "Wählen Sie rechts einen Bundesstaat, um es zu sehen")),
      sw('freeFirst', L('每个分类里免费的排最前', 'Free first in every group', "Kostenlose zuerst in jeder Gruppe"),
        L('让用户在第一个价格之前，先看到能直接用的几个（每类点名的 2 个免费试用）。', 'The user sees what can be used at once (the two free tasters of each group) before the first price.', "Der Nutzer sieht zuerst, was sofort verwendbar ist (die zwei kostenlosen Kostproben jeder Gruppe), und erst dann den ersten Preis.")))];
  }

  function sectionBadges() {
    const b = P().badges || {};
    const manual = b.manual || {};
    const setB = (fn) => change(() => { P().badges = Object.assign({}, P().badges || {}); fn(P().badges); });
    const ids = Object.keys(manual);
    return [h('section', { class: 'card' },
      head(L('角标', 'Badges', "Badges"), L('主题卡片左上角的字。「New」自动加在新上架的主题上；节日在季节里时自动显示倒计时（In 7 days / Tomorrow / Now），比这里写的优先。',
        'The word on the corner of a card. "New" comes by itself on newly added themes; a holiday in season shows its countdown (In 7 days / Tomorrow / Now), which wins over a word written here.', "Das Wort in der Ecke einer Karte. „New“ erscheint von selbst bei neu hinzugefügten Themes; ein Feiertag in der Saison zeigt seinen Countdown (In 7 days / Tomorrow / Now), der Vorrang vor einem hier eingetragenen Wort hat.")),
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, L('New 显示多少天（上架后）', 'Days a theme says New (after it is added)', "Tage, an denen ein Theme „New“ zeigt (ab dem Hinzufügen)"), h('input', { type: 'number', min: 0, max: 90, id: 'badge:days', value: String(b.newDays ?? 0),
          onchange: (e) => { const v = Math.max(0, Math.min(90, parseInt(e.target.value || '0', 10) || 0)); setB((x) => { x.newDays = v; }); } })),
        h('label', { class: 'field' }, L('只算这一天之后上架的（开张那批不算新）', 'Only themes added after this day (the opening shelf is not new)', "Nur Themes, die nach diesem Tag hinzugefügt wurden (das Startangebot ist nicht neu)"), h('input', { type: 'date', id: 'badge:since', value: b.since || '',
          onchange: (e) => setB((x) => { if (e.target.value) x.since = e.target.value; else delete x.since; }) }))),
    ), h('section', { class: 'card' },
      head(L('自己写的角标', 'Words of your own', "Eigene Wörter"), L('一个词，最多 12 个字母，比如 Seasonal、Sale。', 'One word, 12 letters at most, such as Seasonal or Sale.', "Ein Wort, höchstens 12 Buchstaben, etwa Seasonal oder Sale."),
        adder('badges', () => allIds().filter((id) => !(id in manual)), (id) => setB((x) => { x.manual = Object.assign({}, x.manual || {}, { [id]: 'Seasonal' }); }), L('给一个主题加角标', 'Give a theme a word', "Einem Theme ein Wort geben"))),
      ids.length ? h('ol', { class: 'list' }, ids.map((id) => h('li', { class: 'row' }, themeRow.thumb(id),
        h('div', { class: 'who' }, h('span', { class: 'name' }, title(id)), h('span', { class: 'sub' }, card(id).group)),
        h('input', { class: 'word', id: 'word:' + id, maxlength: 12, value: manual[id], 'aria-label': L(`${title(id)} 的角标`, `${title(id)}'s word`, `Wort für ${title(id)}`),
          onchange: (e) => { const v = e.target.value.trim().slice(0, 12); setB((x) => { x.manual = Object.assign({}, x.manual); if (v) x.manual[id] = v; else delete x.manual[id]; }); } }),
        h('button', { type: 'button', class: 'x', 'aria-label': L(`去掉 ${title(id)} 的角标`, `Remove ${title(id)}'s word`, `Wort von ${title(id)} entfernen`), onclick: () => setB((x) => { x.manual = Object.assign({}, x.manual); delete x.manual[id]; }) }, icon('x')))))
        : h('div', { class: 'empty-list' }, L('没有自己写的角标', 'No words of your own', "Keine eigenen Wörter")))];
  }

  /** What the phone's search finds (docs/xcore/theme-search.md). Only shown here: keywords are edited in search.json. */
  let searchTimer = null;
  function runSearch(q) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      try { S.search = await api('search', { q }); S.searchError = null; } catch (e) { S.searchError = e.message; }
      renderAll();
    }, 220);
  }

  function sectionSearch() {
    if (!S.search && !S.searchError) runSearch('');
    const r = S.search || { q: '', meant: [], suggest: [], found: [] };
    const chip = (k) => h('button', { type: 'button', class: 'tag', onclick: () => { const el = $('search-q'); if (el) el.value = k.label; runSearch(k.label); } }, k.label);
    return [h('section', { class: 'card' },
      head(L('搜索关键词', 'Search keywords', "Suchbegriffe"), L('手机上主题商店的搜索按关键词找，不只按名字：输入 cute 出可爱的、city 出建筑街景的。这里输入一个词，看手机会找到哪些、按什么顺序；关键词在 xcore/store-src/search.json 里改（每个主题必须有关键词，新主题没写会在构建时报错），改完推 Staging 就生效。',
        "The phone's store search finds by keywords, not only names: cute finds the cute ones, city the streets and buildings. Type a word to see what the phone finds and in what order. Keywords are edited in xcore/store-src/search.json (every theme must have some: a new theme without them stops the build); push to Staging and they are live.", "Die Store-Suche am Handy findet über Suchbegriffe, nicht nur über Namen: cute findet die niedlichen, city Straßen und Gebäude. Geben Sie ein Wort ein, um zu sehen, was das Handy findet und in welcher Reihenfolge. Die Suchbegriffe werden in xcore/store-src/search.json bearbeitet (jedes Theme braucht welche: Ein neues Theme ohne Suchbegriffe hält den Build an); nach dem Übertragen auf Staging sind sie aktiv.")),
      h('label', { class: 'field' }, L('搜索', 'Search', "Suchen"), h('input', { type: 'search', id: 'search-q', value: r.q, placeholder: 'cute, city, cats, blue, texas…', autocomplete: 'off',
        oninput: (e) => runSearch(e.target.value) })),
      h('div', { class: 'tags', style: 'flex-wrap: wrap; margin-top: 10px' }, h('span', { class: 'note dim' }, L('手机上推荐的词：', 'Offered on the phone:', "Am Handy vorgeschlagen:")), (r.suggest || []).map(chip)),
      S.searchError ? h('div', { class: 'error-box' }, S.searchError) : null,
      r.meant.length ? h('p', { class: 'note' }, r.meant.map((m) => `${m.word} → ${m.keywords.length ? m.keywords.map((k) => k.label).join(' / ') : L('（不是关键词，按名字和简介找）', '(no keyword: matched to names and lines)', "(kein Suchbegriff: mit Namen und Beschreibungen abgeglichen)")}`).join(L('；', '; ', "; "))) : null,
    ), h('section', { class: 'card' },
      head(r.q.trim() ? L(`找到 ${r.found.length} 个`, `${r.found.length} found`, `${r.found.length} gefunden`) : L('输入一个词', 'Type a word', "Wort eingeben"), r.q.trim() && !r.found.length ? L('手机上会显示「Nothing for …」和推荐词。这个词值得加进 search.json。', 'The phone says "Nothing for …" and offers its keywords. A word worth adding to search.json.', "Das Handy zeigt „Nothing for …“ und bietet seine Suchbegriffe an. Ein Wort, das sich für search.json lohnt.") : null),
      r.found.length ? h('ol', { class: 'list' }, r.found.map((t, i) => h('li', { class: 'row' }, h('span', { class: 'n' }, String(i + 1)), themeRow.thumb(t.id),
        h('div', { class: 'who' }, h('span', { class: 'name' }, t.title), h('span', { class: 'sub' }, `${t.group} · ${t.tags.join(', ')}`))))) : null)];
  }

  function bottomCards() {
    const list = changes();
    const areas = [...new Set(list.map((c) => c.key))];
    const warnings = (S.pv && S.pv.warnings) || [];
    const unbuilt = (S.pv && S.pv.unbuilt) || [];
    return h('div', { class: 'grid2' },
      h('section', { class: 'card', 'aria-labelledby': 'chg-h' },
        h('h2', { id: 'chg-h' }, L(`未保存的改动 · ${list.length}`, `Unsaved changes · ${list.length}`, `Nicht gespeicherte Änderungen · ${list.length}`)),
        list.length ? areas.map((key) => {
          const lines = list.filter((c) => c.key === key);
          return h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
            h('div', { class: 'line' }, h('span', { class: 'area' }, lines[0].area), h('span', { style: 'flex:1' }), h('button', { type: 'button', class: 'btn small quiet', onclick: () => revert(key) }, L('撤回这块', 'Undo this', "Rückgängig machen"))),
            lines.map((c) => h('div', { class: 'line' }, h('span', { class: 'k ' + c.kind }, c.kind === 'add' ? '+' : c.kind === 'remove' ? '−' : '↕'), h('span', null, c.text))));
        }) : h('p', { class: 'note dim' }, L('和文件里的一样。', 'Same as the files.', "Gleich wie die Dateien."))),
      h('section', { class: 'card', 'aria-labelledby': 'chk-h' },
        h('h2', { id: 'chk-h' }, L('检查', 'Checks', "Prüfungen")),
        S.pvError ? h('div', { class: 'error-box' }, L('有错误，不能保存：\n', 'An error; this cannot be saved:\n', "Ein Fehler; so kann nicht gespeichert werden:\n") + S.pvError) : null,
        warnings.map((w) => h('div', { class: 'line warn' }, icon('warn'), h('span', null, w))),
        unbuilt.length ? h('div', { class: 'line warn' }, icon('warn'), h('span', null, WEB
          ? L(`${unbuilt.join('、')} 的主题包还不在这个网站上：预览里没有，也不能发布（先在 Mac 上构建并导出）`, `${unbuilt.join(', ')}: no pack on this site yet, so not in the preview, and nothing can be published (build and export from the Mac first)`, `${unbuilt.join(', ')}: noch kein Paket auf dieser Website, daher nicht in der Vorschau, und es kann nichts veröffentlicht werden (zuerst am Mac bauen und exportieren)`)
          : L(`${unbuilt.join('、')} 还没构建，预览里没有（运行 build_store.py --dist-only）`, `${unbuilt.join(', ')} not built yet, so not in the preview (run build_store.py --dist-only)`, `${unbuilt.join(', ')} noch nicht gebaut, daher nicht in der Vorschau (build_store.py --dist-only ausführen)`))) : null,
        !S.pvError && !warnings.length && !unbuilt.length ? h('div', { class: 'line ok' }, icon('check'), h('span', null, L('没有问题', 'No problems', "Keine Probleme"))) : null),
    );
  }

  function renderMain() {
    const main = $('main');
    if (!S.pv) {
      main.replaceChildren(S.pvError ? h('div', { class: 'error-box' }, S.pvError) : h('p', { class: 'note' }, L('正在读商店…', 'Reading the store…', "Store wird gelesen …")));
      return;
    }
    // (A rebuild keeps the field one is typing in.)
    const active = document.activeElement && document.activeElement.id ? { id: document.activeElement.id, value: document.activeElement.value, sel: document.activeElement.selectionStart } : null;
    const k = S.section;
    const parts = k === 'picks' ? sectionPicks() : k === 'live' ? sectionLive() : k === 'window' ? sectionWindow() : k === 'groups' ? sectionGroups()
      : k === 'auto' ? sectionAuto() : k === 'badges' ? sectionBadges() : k === 'search' ? sectionSearch() : k.startsWith('group:') ? sectionGroup(k.slice(6)) : sectionPicks();
    main.replaceChildren(...parts, bottomCards());
    const want = S.focusId || (active && active.id);
    if (want) {
      const el = document.getElementById(want);
      if (el) {
        el.focus({ preventScroll: !S.focusId });
        if (active && active.id === want && 'value' in el && el.type !== 'number' && el.type !== 'date') {
          el.value = active.value;
          try { el.setSelectionRange(active.sel, active.sel); } catch (e) { /* (not a text field) */ }
        }
      }
    }
    S.focusId = null;
  }

  // ---- the phone --------------------------------------------------------------------------------------------------

  // A theme as the phone's store shows it (ThemeStorePage's ThemeCard): its phone standing on the shelf with the store's
  // marks — the picks' flame ("Pick" where there is no word), the catalogue's word, Live at its foot — then its name, the
  // line under it and what can be done with it. Its standing as the phone's (Standing): for sale — paid, billing on, not
  // bought — the line is its group and its price is on a tag, filled in the picks; otherwise it is the user's to use
  // (billing off: every theme is), the line its price, Bought or Free, and the button Use. (The phone says Download
  // instead where the pack is not on it yet, and On for the theme it wears: what the editor cannot know.)
  function picOf(id, ring) {
    const c = card(id);
    const hot = !!(S.pv && S.pv.picks.includes(id));
    return h('div', { class: 's-pic' + (ring ? ' ring' : '') }, c.picture ? h('img', { src: PIC(c.picture), alt: c.title, loading: 'lazy' }) : null,
      h('div', { class: 'marks' }, hot ? h('span', { class: 'hot' }, c.badge ? '★' : '★ Pick') : null, c.badge ? h('span', { class: 'b' }, c.badge) : null),
      c.moving ? h('span', { class: 'l' }, '▶ Live') : null);
  }

  function capOf(id, loud) {
    const c = card(id);
    const bought = !!(S.sim.bought && c.price);
    const forSale = !!(c.price && S.pv && S.pv.billing && !bought);
    return h('div', { class: 's-cap' },
      h('span', { class: 's-name' }, c.title),
      h('span', { class: 's-sub' + (bought ? ' good' : '') }, bought ? 'Bought' : forSale ? c.group || ' ' : c.price || 'Free'),
      forSale ? h('span', { class: 's-tag' + (loud ? ' loud' : '') }, c.price) : h('span', { class: 's-use' }, 'Use'));
  }

  function phoneCard(id, big, ring) {
    return h('div', { class: 's-card' + (big ? ' big' : '') }, picOf(id, ring), h('div', { class: 's-plank' }), capOf(id, big));
  }

  /** A label's grid, as the phone's: three a line, a shelf under each line from one edge of the screen to the other. */
  function gridOf(ids, loud, ring) {
    const lines = [];
    for (let i = 0; i < ids.length; i += 3) {
      const three = ids.slice(i, i + 3);
      lines.push(h('div', { class: 's-gline' },
        h('div', { class: 's-g3' }, three.map((id) => picOf(id, ring.has(id)))),
        h('div', { class: 's-plank wide' }),
        h('div', { class: 's-g3' }, three.map((id) => capOf(id, loud)))));
    }
    return lines;
  }

  /** Presses a label over the phone's page; the page goes back up to the labels if it was further down (as the phone's). */
  function openTab(t) {
    S.tab = t;
    S.tabMoved = true;
    renderPhone();
  }

  /** The labels (Catalog.Front.tabs, from the server): a folded group's own shows next to All while it is open. */
  function filtersOf(pv) {
    const labels = (pv.tabs || ['All']).slice();
    if (S.tab !== 'All' && !labels.includes(S.tab) && pv.tab && pv.tab[S.tab]) labels.splice(1, 0, S.tab);
    return sideways(h('div', { class: 's-filters', role: 'tablist', 'aria-label': L('手机上的标签', "The phone's labels", "Die Reiter am Handy") },
      labels.map((t) => h('button', { type: 'button', role: 'tab', class: t === S.tab ? 'on' : '', 'aria-selected': t === S.tab ? 'true' : 'false', onclick: () => openTab(t) },
        t === 'Hot' ? h('i', { class: 'flame', 'aria-hidden': 'true' }, '★') : null, t === 'Hot' ? 'Picks' : t))), 'labels');
  }

  /**
   * A row that goes sideways (the labels, a row of themes) with an arrow at each end: pressed, the row moves on by most
   * of its width. An arrow shows only where there is more that way. (On the phone a finger does it; here the arrows, the
   * mouse dragging, or the wheel over the labels.)
   */
  function sideways(row, kind) {
    const go = (dir) => row.scrollBy({ left: dir * Math.max(120, Math.round(row.clientWidth * 0.7)), behavior: 'smooth' });
    const wrap = h('div', { class: 's-side ' + kind }, row,
      h('button', { type: 'button', class: 's-arrow left', hidden: true, 'aria-label': L('往左', 'Scroll left', "Nach links blättern"), onclick: () => go(-1) }, '‹'),
      h('button', { type: 'button', class: 's-arrow right', hidden: true, 'aria-label': L('往右', 'Scroll right', "Nach rechts blättern"), onclick: () => go(1) }, '›'));
    row.addEventListener('scroll', () => arrows(wrap), { passive: true });
    return wrap;
  }

  /** Shows a sideways row's arrows where there is more to see that way. */
  function arrows(wrap) {
    const row = wrap.firstChild;
    const [left, right] = wrap.querySelectorAll('.s-arrow');
    left.hidden = row.scrollLeft <= 2;
    right.hidden = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
  }

  /** A row's head: its name, and See all — the row's own label. */
  const rowHead = (name, tab, flame) => h('div', { class: 's-head' },
    h('b', null, flame ? h('i', { class: 'flame', 'aria-hidden': 'true' }, '★ ') : null, name),
    h('button', { type: 'button', class: 'see', onclick: () => openTab(tab) }, 'See all'));

  function changedIn(key) {
    const was = key === 'picks' ? S.disk.ranking.picks || [] : key === 'live' ? S.disk.ranking.live || [] : key === 'window' ? S.disk.promo.hero || []
      : key.startsWith('group:') ? groupOrder(key.slice(6), S.disk.ranking) : null;
    const now = key === 'picks' ? R().picks || [] : key === 'live' ? R().live || [] : key === 'window' ? P().hero || []
      : key.startsWith('group:') ? groupOrder(key.slice(6)) : null;
    if (!was) return new Set();
    return new Set(now.filter((id, i) => was.indexOf(id) !== i));
  }

  function renderPhone() {
    const box = $('preview');
    const states = S.pv ? Object.values(S.pv.cards).filter((c) => c.state).sort((a, b) => a.title.localeCompare(b.title)) : [];
    const oldScreen = box.querySelector('.screen');
    const keep = oldScreen ? oldScreen.scrollTop : 0;
    const oldLabels = box.querySelector('.s-filters');
    const keepX = oldLabels ? oldLabels.scrollLeft : 0;
    const rowsX = new Map([...box.querySelectorAll('.s-row[data-key]')].map((r) => [r.dataset.key, r.scrollLeft]));
    const status = S.phone;
    const asks = status && status.phoneAsks;
    const statusLine = !status ? '…' : WEB ? [
      // (The static site: no adb and no tunnel to report; what a phone reads is the site itself.)
      L('这个网站：', 'This site: ', "Diese Website: "), h('b', null, status.site),
      L(' · 手机的商店地址填它，读的就是这里的 catalog.json', ' · a phone given this address reads the catalog.json here', " · ein Handy mit dieser Adresse liest die catalog.json hier"),
      status.deploying ? L(' · 最新一版还在部署，约一分钟后生效（这里显示的已经是最新的）', ' · the latest version is still being deployed, about a minute (what is shown here is already the latest)', " · die neueste Version wird noch bereitgestellt, etwa eine Minute (hier ist bereits die neueste zu sehen)") : '',
    ] : [
      status.serving ? h('span', null, L('本地 CDN 在服务 ', 'Local CDN serving ', "Lokales CDN liefert "), h('b', null, status.serving)) : h('span', null, L('本地 CDN 没在运行', 'Local CDN not running', "Lokales CDN läuft nicht")),
      status.tunnel ? L(' · 隧道开着', ' · tunnel open', " · Tunnel offen") : '',
      asks === false ? L(' · 手机没连在这台 Mac 上', ' · no phone on this Mac', " · kein Handy an diesem Mac")
        : !asks ? L(' · 手机用 App 自带的商店', " · phone on the app's own store", " · Handy auf dem eingebauten Store der App")
          : asks === status.tunnel ? L(' · 手机连着隧道', ' · phone on the tunnel', " · Handy über den Tunnel")
            : /^http:\/\/(localhost|127\.0\.0\.1)/.test(asks) ? L(' · 手机连着本地 CDN', ' · phone on the local CDN', " · Handy am lokalen CDN")
              : L(' · 手机连着 ', ' · phone on ', " · Handy auf ") + asks.replace(/^https?:\/\//, '').slice(0, 30),
    ];
    const kids = [
      h('div', { class: 'head' }, h('h2', null, L('手机预览', 'Phone preview', "Handy-Vorschau")),
        h('p', null, L('和 App 用同一份排序规则算出来（Catalog.front），所见即所得', 'Worked out by the same rules as the app (Catalog.front): what you see is what the phone shows', "Nach denselben Regeln berechnet wie in der App (Catalog.front): Was Sie sehen, zeigt auch das Handy"))),
      h('div', { class: 'sim' },
        h('label', { class: 'field' }, L('模拟日期', 'Day', "Tag"), h('input', { type: 'date', id: 'sim:day', value: S.sim.day, onchange: (e) => { S.sim.day = e.target.value; refresh(true); } })),
        h('label', { class: 'field' }, L('用户所在州', "User's state", "Bundesstaat des Nutzers"), h('select', { id: 'sim:state', onchange: (e) => { S.sim.state = e.target.value; refresh(true); } },
          h('option', { value: '' }, L('不知道', 'Unknown', "Unbekannt")), states.map((c) => h('option', { value: c.state, selected: c.state === S.sim.state ? true : null }, L(`${c.title}（${c.state}）`, `${c.title} (${c.state})`, `${c.title} (${c.state})`)))))),
      h('div', { class: 'sim-more' },
        h('label', null, h('input', { type: 'checkbox', checked: S.sim.bought, onchange: (e) => { S.sim.bought = e.target.checked; renderPhone(); } }), L('已买全套', 'Bought everything', "Alles gekauft")),
        h('button', { type: 'button', class: 'btn small quiet', onclick: () => { S.sim.day = new Date().toISOString().slice(0, 10); refresh(true); } }, L('回到今天', 'Today', "Heute"))),
      h('p', { class: 'phone-status' }, statusLine),
    ];
    const phone = h('div', { class: 'phone' + (S.pvError ? ' stale' : '') });
    const screen = h('div', { class: 'screen', lang: 'en' });
    if (S.pv) screen.append(...storeScreen());
    phone.append(screen);
    kids.push(phone);
    box.replaceChildren(...kids);
    const focus = screen.querySelector('.s-section.focus');
    if (focus && S.scrolledFor !== S.section) {
      // (A section near the top is shown with what is above it; one further down is brought up.)
      S.scrolledFor = S.section;
      screen.scrollTop = focus.offsetTop + 120 > screen.clientHeight ? Math.max(0, focus.offsetTop - 10) : 0;
    } else {
      screen.scrollTop = keep;
    }
    const labels = screen.querySelector('.s-filters');
    if (labels) labels.scrollLeft = keepX;
    screen.querySelectorAll('.s-row[data-key]').forEach((r) => { if (rowsX.has(r.dataset.key)) r.scrollLeft = rowsX.get(r.dataset.key); });
    screen.querySelectorAll('.s-side').forEach(arrows);
    if (S.tabMoved && labels) {
      S.tabMoved = false;
      // (A group opened from far down the page — its See all, a folded group's card — starts at the labels.)
      const at = labels.getBoundingClientRect().top - screen.getBoundingClientRect().top + screen.scrollTop;
      if (screen.scrollTop > at - 8) screen.scrollTop = Math.max(0, at - 8);
    }
  }

  function storeScreen() {
    const pv = S.pv;
    const sec = S.section;
    // (The phone's head: back, Store over Library, search.)
    const out = [h('div', { class: 's-top', 'aria-hidden': 'true' }, h('span', { class: 'back' }, '←'), h('span', { class: 'tab on' }, 'Store'), h('span', { class: 'tab' }, 'Library'), h('span', { class: 'find' }, icon('search')))];
    const ring = changedIn(sec);
    if (pv.window.length) {
      // (The shop's window, as the phone's Hero: an awning; on the left a card — the window's word for the look on show
      // (Catalog.spotlightAt, else its badge, its group, "Featured"), its name and line, See it; on the right the look as a
      // phone between its neighbours, its price on a tag.)
      const n = pv.window.length;
      const at = S.windowAt % n;
      const c = card(pv.window[at]);
      const sp = pv.spotlight && pv.spotlight.theme === c.id ? pv.spotlight : null;
      const over = (sp && sp.title) || c.badge || c.group || 'Featured';
      const about = (sp && sp.text) || c.tagline || '';
      const phoneAt = (k, cls) => { const x = card(pv.window[(at + k + n) % n]); return x.picture ? h('img', { class: cls, src: PIC(x.picture), alt: k ? '' : x.title }) : h('span', { class: cls }); };
      out.push(h('div', { class: 's-section' + (sec === 'window' ? ' focus' : '') },
        h('div', { class: 's-shop' }, h('div', { class: 'awning' }),
          h('div', { class: 'card' }, h('i', null, over), h('b', null, c.title), about ? h('span', null, about) : null, h('em', null, 'See it →')),
          h('div', { class: 'phones' }, n > 1 ? phoneAt(-1, 'next') : null, phoneAt(0, 'lead'), n > 1 ? phoneAt(1, 'next') : null),
          h('span', { class: 'tag' }, c.price || 'Free'),
          h('div', { class: 'sill' })),
        n > 1 ? h('div', { class: 's-dots' }, pv.window.map((id, i) => h('button', { type: 'button', class: i === at ? 'on' : '', 'aria-label': L(`橱窗第 ${i + 1} 个：${title(id)}`, `Window ${i + 1}: ${title(id)}`, `Auslage ${i + 1}: ${title(id)}`), onclick: () => { S.windowAt = i; renderPhone(); } }, h('span')))) : null));
    }
    out.push(filtersOf(pv));
    const bundle = pv.bundle && !S.sim.bought && Object.values(pv.cards).some((c) => c.price)
      ? h('div', { class: 's-bundle', style: 'margin-left:14px;margin-right:14px' }, h('div', null, h('b', null, pv.bundle.title || 'Everything pack'), h('div', null, 'Every paid theme, and the ones to come.')), h('span', { class: 's-price buy' }, pv.bundle.price))
      : null;
    if (S.tab !== 'All') {
      // A label's grid (Catalog.Front.tab), then the pack of all while there is something to buy.
      out.push(h('div', { class: 's-section s-grid' }, gridOf((pv.tab && pv.tab[S.tab]) || [], S.tab === 'Hot', changedIn(S.tab === 'Hot' ? 'picks' : S.tab === 'Live' ? 'live' : S.tab === 'Free' ? '' : 'group:' + S.tab))));
      if (bundle) out.push(bundle);
      out.push(h('p', { class: 's-note' }, 'Changing themes never moves your icons or widgets.'));
      return out;
    }
    if (pv.picks.length) {
      out.push(h('div', { class: 's-section' + (sec === 'picks' ? ' focus' : '') },
        rowHead('Our picks', 'Hot', true), h('div', { class: 's-line' }, 'Where we would start.'),
        sideways(h('div', { class: 's-row', 'data-key': 'picks' }, pv.picks.map((id) => phoneCard(id, true, ring.has(id)))), 'cards')));
    }
    if (bundle) out.push(bundle);
    if (pv.live.length) {
      out.push(h('div', { class: 's-section' + (sec === 'live' ? ' focus' : '') },
        rowHead('Live wallpapers', 'Live'), h('div', { class: 's-line' }, 'Their wallpaper moves on your home screen.'),
        sideways(h('div', { class: 's-row', 'data-key': 'live' }, pv.live.map((id) => phoneCard(id, false, ring.has(id)))), 'cards')));
    }
    pv.rows.forEach((r, i) => {
      const focus = sec === 'group:' + r.group || (sec === 'groups' && i === 0);
      if (r.folded) {
        // (One card, as ThemeStorePage's FoldedCard: the user's state where it is known, else the way in.)
        const lead = r.lead ? card(r.lead) : null;
        const fan = [r.lead, ...r.items.filter((id) => id !== r.lead)].filter(Boolean).slice(0, 3).map((id) => card(id));
        const states = r.items.some((id) => card(id).state);
        out.push(h('div', { class: 's-section' + (focus ? ' focus' : '') },
          h('div', { class: 's-fold', role: 'button', tabindex: '0', title: L(`打开 ${r.group}（手机上点这张卡）`, `Open ${r.group} (as the card does on the phone)`, `${r.group} öffnen (wie die Karte am Handy)`), onclick: () => openTab(r.group), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTab(r.group); } } },
            h('div', { class: 'txt' },
              lead ? [h('i', null, states ? 'YOUR STATE' : r.group.toUpperCase()), h('b', null, lead.title), h('span', null, lead.tagline || '')]
                : [h('b', null, states ? 'Find your state' : r.group), h('span', null, r.line || '')],
              h('em', { class: lead ? 'soft' : 'go' }, lead ? (states ? `All ${r.items.length} states →` : `All of ${r.group} →`) : (states ? 'Find your state' : `All of ${r.group}`))),
            h('div', { class: 'fan' }, fan.map((c, k) => c.picture ? h('img', { src: PIC(c.picture), alt: '', style: `left:${4 + k * 26}px;transform:rotate(${lead && k === 0 ? 0 : (k - (fan.length - 1) / 2) * 9}deg);z-index:${lead && k === 0 ? 3 : 1}` }) : null)))));
        return;
      }
      out.push(h('div', { class: 's-section' + (focus ? ' focus' : '') },
        rowHead(r.group, r.group), r.line ? h('div', { class: 's-line' }, r.line) : null,
        sideways(h('div', { class: 's-row', 'data-key': 'group:' + r.group }, r.items.map((id) => phoneCard(id, false, ring.has(id)))), 'cards')));
    });
    out.push(h('p', { class: 's-note' }, 'Changing themes never moves your icons or widgets.'));
    return out;
  }

  function renderAll() {
    if (!S.cfg) return;
    renderTop();
    renderNav();
    renderMain();
    renderPhone();
  }

  // ---- saving, publishing -----------------------------------------------------------------------------------------

  async function save() {
    if (!mayWrite()) return false;
    const sent = clone({ ranking: S.cfg.ranking, promo: S.cfg.promo });
    const r = await api('save', sent);
    S.disk.ranking = sent.ranking;
    S.disk.promo = sent.promo;
    toast(r.saved.length ? L('已保存：', 'Saved: ', "Gespeichert: ") + r.saved.join(LIST()) : L('没有改动', 'Nothing changed', "Nichts geändert"));
    renderAll();
    return true;
  }

  async function loadTargets() {
    const st = await api('state');
    S.targets = st.targets;
  }

  async function loadPhone() {
    try { S.phone = await api('phone'); } catch (e) { S.phone = null; }
    renderPhone();
  }

  async function pushStaging() {
    if (S.pvError) return toast(L('有错误，先改好再推', 'Fix the error first', "Zuerst den Fehler beheben"));
    if (!mayWrite()) return;
    S.busy = 'staging';
    renderTop();
    try {
      if (WEB) {
        // (The static site: what is being edited goes with the publish — the catalogue and the two files it was made
        // from are one commit there, so the site never has one without the other and deploys once.)
        const sent = clone({ ranking: S.cfg.ranking, promo: S.cfg.promo });
        const r = await api('publish', { target: 'staging', ...sent });
        S.disk.ranking = sent.ranking;
        S.disk.promo = sent.promo;
        await loadTargets();
        await loadPhone();
        toast(r.changed.length ? L(`Staging 已更新到 rev ${r.revision}。网站大约一分钟后生效（GitHub Pages 要部署），之后手机打开商店就是新顺序。`, `Staging is now rev ${r.revision}. The site serves it in about a minute (GitHub Pages deploys it); a phone that opens the store after that has the new order.`, `Staging ist jetzt Rev. ${r.revision}. Die Website liefert es in etwa einer Minute aus (GitHub Pages stellt es bereit); ein Handy, das den Store danach öffnet, hat die neue Reihenfolge.`) : r.log, true);
        return;
      }
      if (dirty()) await save();
      const r = await api('publish', { target: 'staging' });
      await loadTargets();
      await loadPhone();
      const serving = S.phone && S.phone.serving === 'staging';
      toast(L(`Staging 已更新到 rev ${r.revision}。`, `Staging is now rev ${r.revision}. `, `Staging ist jetzt Rev. ${r.revision}. `) + (serving ? L('手机打开商店就能看到。', 'Open the store on the phone to see it.', "Öffnen Sie den Store am Handy, um es zu sehen.")
        : L('\n本地 CDN 没在服务 staging：运行 python3 tools/xcore_store/local_cdn.py start staging', '\nThe local CDN is not serving staging: run python3 tools/xcore_store/local_cdn.py start staging', "\nDas lokale CDN liefert Staging nicht aus: python3 tools/xcore_store/local_cdn.py start staging ausführen")), !serving);
    } catch (e) {
      toast(e.message, true);
    } finally {
      S.busy = '';
      renderAll();
    }
  }

  /** A long list shows its first [n] lines; the rest on asking. */
  function folded(lines, n) {
    const hidden = lines.slice(n);
    hidden.forEach((l) => { l.hidden = true; });
    const more = hidden.length ? h('button', { type: 'button', class: 'more', onclick: (e) => { hidden.forEach((l) => { l.hidden = false; }); e.target.remove(); } }, L(`还有 ${hidden.length} 条`, `${hidden.length} more`, `${hidden.length} weitere`)) : null;
    return [...lines, more];
  }

  function openDialog(...kids) {
    const d = $('dialog');
    d.replaceChildren(...kids);
    if (!d.open) d.showModal();
    return d;
  }
  const closeDialog = () => $('dialog').close();
  const closeButton = () => h('button', { class: 'btn', type: 'button', onclick: closeDialog }, L('关闭', 'Close', "Schließen"));

  async function publishDialog() {
    const heading = L('发布到 Production', 'Publish to production', "In Production veröffentlichen");
    if (dirty()) {
      openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, L('先保存', 'Save first', "Zuerst speichern")), h('p', null, L('发布的是保存在文件里的版本。现在有未保存的改动。', 'What is published is the saved files, and there are unsaved changes.', "Veröffentlicht werden die gespeicherten Dateien, und es gibt nicht gespeicherte Änderungen."))),
        h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', type: 'button', onclick: closeDialog }, L('取消', 'Cancel', "Abbrechen")),
          h('button', { class: 'btn primary', type: 'button', onclick: async () => { try { await save(); publishDialog(); } catch (e) { toast(e.message, true); } } }, L('保存并继续', 'Save and go on', "Speichern und weiter"))));
      return;
    }
    openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, heading), h('p', null, L('正在比较线上的版本…', 'Comparing with what is live…', "Vergleich mit der Live-Version …"))));
    let p;
    let s;
    try {
      [p, s] = await Promise.all([api('diff', { target: 'prod' }), api('diff', { target: 'staging' })]);
    } catch (e) {
      openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, heading), h('div', { class: 'error-box' }, e.message)),
        h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }), closeButton()));
      return;
    }
    const from = p.revision == null ? L('还没发布', 'not published', "nicht veröffentlicht") : 'rev ' + p.revision;
    if (p.same) {
      openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, heading, h('span', { class: 'pill good' }, from)), h('p', null, L('线上已经是这一版，没有要发布的。', 'Production already has this version: nothing to publish.', "Production hat diese Version bereits: nichts zu veröffentlichen."))),
        h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }), closeButton()));
      return;
    }
    const areas = [...new Set(p.changes.map((c) => c.area))];
    const stagingOk = s.same;
    const ack = h('input', { type: 'checkbox' });
    const word = h('input', { type: 'text', placeholder: 'publish', 'aria-label': L('输入 publish 确认改价格', 'Type publish to confirm the price change', "Zum Bestätigen der Preisänderung publish eingeben") });
    const go = h('button', { class: 'btn primary', type: 'button' }, L(`发布 rev ${p.next ?? 1}`, `Publish rev ${p.next ?? 1}`, `Rev. ${p.next ?? 1} veröffentlichen`));
    const log = h('pre', { class: 'log', hidden: true });
    const ready = () => { go.disabled = !((stagingOk || ack.checked) && (!p.selling.length || word.value.trim() === 'publish')); };
    ack.addEventListener('change', ready);
    word.addEventListener('input', ready);
    go.addEventListener('click', async () => {
      go.disabled = true;
      go.textContent = L('正在发布…', 'Publishing…', "Wird veröffentlicht …");
      try {
        const r = await api('publish', { target: 'prod', confirm: word.value.trim() });
        await loadTargets();
        renderAll();
        log.hidden = false;
        log.textContent = r.log;
        go.textContent = L(`已发布 rev ${r.revision}`, `Published rev ${r.revision}`, `Rev. ${r.revision} veröffentlicht`);
        toast(L(`Production 已发布 rev ${r.revision}`, `Production is now rev ${r.revision}`, `Production ist jetzt Rev. ${r.revision}`));
      } catch (e) {
        log.hidden = false;
        log.textContent = e.message;
        go.textContent = L('重试', 'Try again', "Erneut versuchen");
        go.disabled = false;
      }
    });
    ready();
    openDialog(
      h('div', { class: 'd-sec d-head' }, h('h1', null, heading, h('span', { class: 'pill warn' }, `${from} → rev ${p.next ?? 1}`)),
        h('p', null, L(`发到 ${p.where}。所有版本的 App 读的都是这一份 catalog：用户下次打开商店就看到新顺序（服务器缓存最多 5 分钟），不用发版。`,
          `To ${p.where}. Every version of the app reads this one catalogue: users see the new order the next time they open the store (the server caches it 5 minutes at most). No app release.`, `Nach ${p.where}. Jede Version der App liest diesen einen Katalog: Nutzer sehen die neue Reihenfolge, wenn sie den Store das nächste Mal öffnen (der Server hält ihn höchstens 5 Minuten im Cache). Kein App-Release nötig.`))),
      h('div', { class: 'd-sec' }, h('h2', null, L('改动', 'Changes', "Änderungen")),
        p.first ? h('p', { class: 'note' }, L('Production 还没发布过：这是第一版。', 'Nothing published to production yet: this is the first.', "Noch nichts in Production veröffentlicht: Das ist die erste Version.")) : areas.length ? areas.map((a) => {
          const lines = p.changes.filter((c) => c.area === a).map((c) => h('div', { class: 'line' }, h('span', { class: 'k ' + c.kind }, c.kind === 'add' ? '+' : c.kind === 'remove' ? '−' : '↕'), h('span', null, c.text)));
          return h('div', { style: 'display:flex;flex-direction:column;gap:5px' }, h('span', { class: 'note dim' }, a), folded(lines, 4));
        })
          : h('p', { class: 'note' }, L('顺序没变（其他字段有变化，比如主题包或图片）。', 'The order is the same (other things changed, such as a pack or a picture).', "Die Reihenfolge ist gleich (anderes hat sich geändert, etwa ein Paket oder ein Bild)."))),
      h('div', { class: 'd-sec' }, h('h2', null, L('价格 · 免费名单', 'Prices · free list', "Preise · Gratis-Liste")),
        p.selling.length ? [folded(p.selling.map((l) => h('div', { class: 'line warn' }, icon('warn'), h('span', null, l))), 6),
          h('label', { class: 'confirm-box' }, L(`这次会改 ${p.selling.length} 处价格：输入 publish 确认`, `This changes ${p.selling.length} price(s): type publish to confirm`, `Das ändert ${p.selling.length} Preis(e): zum Bestätigen publish eingeben`), word)]
          : h('div', { class: 'line ok' }, icon('check'), h('span', null, L('没有变化', 'No change', "Keine Änderung")))),
      h('div', { class: 'd-sec' }, h('h2', null, L('发布前检查', 'Before publishing', "Vor dem Veröffentlichen")),
        stagingOk ? h('div', { class: 'line ok' }, icon('check'), h('span', null, L(`Staging 上就是这一版（rev ${s.revision}），可以在手机上先看过`, `Staging has this very version (rev ${s.revision}): it can be seen on a phone first`, `Staging hat genau diese Version (Rev. ${s.revision}): Sie kann zuerst am Handy angeschaut werden`)))
          : [h('div', { class: 'line warn' }, icon('warn'), h('span', null, L('Staging 上还不是这一版：建议先「推到 Staging」在手机上看一眼', 'Staging does not have this version yet: push it to staging and look on a phone first', "Staging hat diese Version noch nicht: zuerst auf Staging übertragen und am Handy anschauen"))),
            h('label', { class: 'confirm-box' }, ack, L('不看 Staging，直接发布', 'Publish without staging', "Ohne Staging veröffentlichen"))],
        ((S.pv && S.pv.warnings) || []).map((w) => h('div', { class: 'line warn' }, icon('warn'), h('span', null, w + L('（提醒，不拦）', ' (a note, not a stop)', " (ein Hinweis, kein Halt)"))))),
      h('div', { class: 'd-sec' }, h('h2', null, L('发错了怎么办', 'If it was a mistake', "Falls es ein Fehler war")),
        h('p', { class: 'note' }, L('点右上角「记录」，选之前的版本「回到这一版」：它的内容会用新的版本号重新发布（手机不接受比手上旧的版本号）。',
          'Open History (top right) and pick an earlier version: its content is published again under a new revision (phones take no catalogue older than the one they have).', "Öffnen Sie den Verlauf (rechts oben) und wählen Sie eine frühere Version: Ihr Inhalt wird unter einer neuen Revision erneut veröffentlicht (Handys übernehmen keinen Katalog, der älter ist als ihr eigener)."))),
      log,
      h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }, L('同 publish_store.py prod', 'Same as publish_store.py prod', "Gleich wie publish_store.py prod")), closeButton(), go),
    );
  }

  async function historyDialog() {
    const heading = L('发布记录', 'Publish history', "Veröffentlichungsverlauf");
    openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, heading), h('p', null, L('正在读…', 'Reading…', "Wird gelesen …"))));
    let hs;
    try {
      hs = await Promise.all(['staging', 'prod'].filter(hasTarget).map((target) => api('history', { target })));
    } catch (e) {
      openDialog(h('div', { class: 'd-sec' }, h('div', { class: 'error-box' }, e.message)), h('div', { class: 'd-sec d-foot' }, closeButton()));
      return;
    }
    const col = (x) => h('div', null, h('h2', null, x.target === 'prod' ? 'Production' : 'Staging'),
      x.note ? h('p', { class: 'note' }, x.note) : null,
      x.revisions.length ? x.revisions.map((r) => h('div', { class: 'h' }, h('span', { class: 'r' }, 'rev ' + r.revision), h('span', { class: 'p', title: r.picks.join(LIST()) }, `${r.time} · ${r.picks.slice(0, 4).join(LIST())}`),
        r.live ? h('span', { class: 'pill good' }, L('线上', 'live', "live")) : h('button', { type: 'button', class: 'btn small quiet', onclick: () => rollback(x.target, r.revision) }, L('回到这一版', 'Go back to this', "Hierher zurück"))))
        : h('p', { class: 'note dim' }, L('还没有记录', 'Nothing yet', "Noch nichts")));
    openDialog(h('div', { class: 'd-sec d-head' }, h('h1', null, heading), h('p', null, L('每次发布都留一份。回到某一版 = 把它的内容用新的版本号再发一次。', 'Every publish is kept. Going back to one = publishing its content again under a new revision.', "Jede Veröffentlichung wird aufbewahrt. Zu einer zurückkehren = ihren Inhalt unter einer neuen Revision erneut veröffentlichen."))),
      h('div', { class: 'd-sec' }, h('div', { class: 'hist' + (hs.length === 1 ? ' one' : '') }, hs.map(col))),
      h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }), closeButton()));
  }

  async function rollback(target, revision) {
    if (!mayWrite()) return;
    const name = target === 'prod' ? 'Production' : 'Staging';
    if (!confirm(L(`把 ${name} 回到 rev ${revision} 的内容？\n会用新的版本号重新发布，手机下次打开商店就是那一版。`,
      `Put ${name} back to the content of rev ${revision}?\nIt is published again under a new revision; phones get it the next time the store opens.`, `${name} auf den Inhalt von Rev. ${revision} zurücksetzen?\nEr wird unter einer neuen Revision erneut veröffentlicht; Handys bekommen ihn beim nächsten Öffnen des Stores.`))) return;
    try {
      const r = await api('rollback', { target, revision });
      toast(L(`${name} 回到了 rev ${revision} 的内容（现在是 rev ${r.revision}）`, `${name} is back to the content of rev ${revision} (now rev ${r.revision})`, `${name} hat wieder den Inhalt von Rev. ${revision} (jetzt Rev. ${r.revision})`));
      await loadTargets();
      renderAll();
      historyDialog();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---- signing in (the static site) -------------------------------------------------------------------------------

  // The static site is public and has no server, so the sign-in hides nothing: everything the page shows is on the site
  // for anyone. What the user name and password do is open the token the page writes to the site's repository with
  // (editor/auth.json, sealed by web_editor_auth.py; web.js opens it and keeps it in memory for this visit only).
  // Without them — or on a site where no sign-in is set up — the page shows and previews everything and changes nothing.

  /** True where a change may be sent. On the static site without the sign-in: asks for it, or says there is none. */
  function mayWrite() {
    if (!WEB) return true;
    const st = WEB.auth.state();
    if (st === 'in') return true;
    if (st === 'out') signInDialog();
    else if (st === 'none') toast(L('这个网站没有设置登录，所以只能看：保存、发布、回到旧版本都不能用。要设置，在 Mac 上运行 python3 tools/xcore_store/web_editor_auth.py，再导出一次。',
      'Signing in is not set up on this site, so it is read-only: nothing can be saved, published or put back. To set it up, run python3 tools/xcore_store/web_editor_auth.py on the Mac, then export again.',
      "Auf dieser Website ist keine Anmeldung eingerichtet, sie ist daher nur zum Ansehen: Speichern, Veröffentlichen und Zurücksetzen gehen nicht. Zum Einrichten am Mac python3 tools/xcore_store/web_editor_auth.py ausführen und erneut exportieren."), true);
    return false;
  }

  /** The top bar's word on the sign-in: the way in, the way out, or that the site is read-only. */
  function signedAs() {
    const st = WEB.auth.state();
    if (st === 'in') return h('button', { class: 'btn', type: 'button', id: 'signout', onclick: () => { WEB.auth.signOut(); renderAll(); signInDialog(); } }, L('退出登录', 'Sign out', "Abmelden"));
    if (st === 'out') return h('button', { class: 'btn soft', type: 'button', id: 'signin', onclick: signInDialog }, L('登录', 'Sign in', "Anmelden"));
    if (st === 'none') return h('span', { class: 'pill warn', id: 'readonly', title: L('这个网站没有设置登录：能看、能预览，不能保存和发布', 'No sign-in is set up on this site: it can be seen and previewed, not saved or published', "Auf dieser Website ist keine Anmeldung eingerichtet: ansehen und Vorschau ja, speichern und veröffentlichen nein") }, L('只读', 'Read-only', "Nur lesen"));
    return null;
  }

  function signInDialog() {
    const signIn = () => L('登录', 'Sign in', "Anmelden");
    const user = h('input', { type: 'text', id: 'signin:user', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
    const pass = h('input', { type: 'password', id: 'signin:pass', name: 'password', autocomplete: 'current-password', required: true });
    const says = h('p', { class: 'note bad', id: 'signin:says', role: 'alert' });
    const go = h('button', { class: 'btn primary', type: 'submit', id: 'signin:go' }, signIn());
    let timer = 0;
    // (After a wrong try the way in is shut for a while, longer each time: web.js counts.)
    const wait = () => {
      clearInterval(timer);
      const tick = () => {
        const s = WEB.auth.wait();
        go.disabled = s > 0;
        go.textContent = s > 0 ? L(`${s} 秒后再试`, `Try again in ${s} s`, `Erneut in ${s} s`) : signIn();
        if (s <= 0) clearInterval(timer);
      };
      timer = setInterval(tick, 250);
      tick();
    };
    const form = h('form', { class: 'signin', onsubmit: async (e) => {
      e.preventDefault();
      if (WEB.auth.wait() > 0) return;
      go.disabled = true;
      go.textContent = L('正在核对…', 'Checking…', "Wird geprüft …");
      says.textContent = '';
      let ok = false;
      try { ok = await WEB.auth.signIn(user.value, pass.value); } catch (x) { says.textContent = x.message; }
      pass.value = '';
      if (ok) {
        clearInterval(timer);
        $('dialog').oncancel = null;
        document.body.classList.remove('locked');
        closeDialog();
        renderAll();
        toast(L('已登录：可以保存和发布了', 'Signed in: saving and publishing are on', "Angemeldet: Speichern und Veröffentlichen sind möglich"));
        return;
      }
      if (!says.textContent) says.textContent = L('用户名或密码不对', 'Wrong user name or password', "Benutzername oder Passwort falsch");
      wait();
      pass.focus();
    } },
    h('div', { class: 'd-sec d-head' }, h('h1', null, signIn()),
      h('p', null, L('请输入用户名和密码打开这个后台。', 'Enter the user name and password to open the editor.', "Benutzername und Passwort eingeben, um den Editor zu öffnen."))),
    h('div', { class: 'd-sec' },
      h('label', { class: 'field' }, L('用户名', 'User name', "Benutzername"), user),
      h('label', { class: 'field' }, L('密码', 'Password', "Passwort"), pass),
      says),
    h('div', { class: 'd-sec d-foot' }, h('span', { class: 'spacer' }),
      go));
    // (Where the site has a sign-in it is the only way in: no button round it, Escape does not close it, and the
    // page behind is not shown until it is passed. This keeps the page shut, not the site's files: those are public.)
    openDialog(form).oncancel = (e) => e.preventDefault();
    document.body.classList.add('locked');
    wait();
    user.focus();
  }

  // ---- the phone under the mouse ----------------------------------------------------------------------------------

  // A phone's rows go sideways under a finger — the labels, every row of themes — and its window turns to the next look
  // when swiped. Here the mouse drags them the same way (a press that does not move is still a press: a label, a card).
  function phoneDrag() {
    const box = $('preview');
    let drag = null;
    box.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const row = e.target.closest('.s-filters, .s-row, .s-shop');
      if (row) drag = { row, x: e.clientX, left: row.scrollLeft, moved: false, shop: row.classList.contains('s-shop') };
    });
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 5) return;
      drag.moved = true;
      drag.row.classList.add('dragging');
      if (!drag.shop) drag.row.scrollLeft = drag.left - dx;
      e.preventDefault();
    });
    const end = (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      d.row.classList.remove('dragging');
      if (!d.moved) return;
      // (What was dragged is not pressed as well.)
      const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
      const n = S.pv ? S.pv.window.length : 0;
      if (d.shop && n > 1 && e.type === 'pointerup' && Math.abs(e.clientX - d.x) > 40) {
        S.windowAt = ((S.windowAt % n) + (e.clientX < d.x ? 1 : -1) + n) % n;
        renderPhone();
      }
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    // (A mouse's wheel over the labels moves them sideways: the row is thin, the page scrolls everywhere else.)
    box.addEventListener('wheel', (e) => {
      const row = e.target.closest('.s-filters');
      if (!row || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const most = row.scrollWidth - row.clientWidth;
      if (most <= 0) return;
      row.scrollLeft = Math.min(most, Math.max(0, row.scrollLeft + e.deltaY));
      e.preventDefault();
    }, { passive: false });
  }

  // ---- start ------------------------------------------------------------------------------------------------------

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (dirty() && !S.pvError) save().catch((x) => toast(x.message, true));
    } else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      undo();
    }
  });
  window.addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  applyChrome();
  phoneDrag();
  (async () => {
    try {
      if (WEB) {
        // (The static site: Python is fetched and started in the browser first, and the page opens with the sign-in
        // where the site has one.)
        const says = (text) => { if (!S.cfg) $('main').replaceChildren(h('p', { class: 'note' }, text)); };
        WEB.start(says);
        WEB.auth.ready.then((st) => { if (st === 'out') signInDialog(); });
      }
      const st = await api('state');
      S.disk = clone(st.config);
      S.cfg = clone(st.config);
      S.targets = st.targets;
      S.sim.day = st.today;
      renderAll();
      refresh(true);
      loadPhone();
    } catch (e) {
      $('main').replaceChildren(h('div', { class: 'error-box' }, e.message));
    }
  })();
})();
