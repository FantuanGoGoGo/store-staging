''
import base64
import contextlib
import copy
import datetime
import hashlib
import hmac
import http.server
import io
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_store
import publish_store
import shelf

PORT = 8766
PAGE_DIR = os.path.join(HERE, 'editor')
TOKEN = secrets.token_urlsafe(24)
EDITED = ('ranking', 'promo')
READ = ('ranking', 'pricing', 'promo')
LOCAL_CDN = os.path.expanduser('~/xcore-store-cdn')
MAX_BODY = 512 * 1024
LOCK = threading.Lock()
AUTH_FILE = os.path.expanduser('~/.xcore-store-editor/auth.json')
REMOTE = {'host': None}
FAILS = {'all': [], 'by': {}}
FAIL_WINDOW, FAIL_ONE, FAIL_ALL = 15 * 60, 10, 40


def _hash(password, salt):
    return hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 240_000).hex()


def set_password():
    ''
    import getpass
    user = input('user name: ').strip()
    pw = getpass.getpass('password (12 characters or more): ')
    if len(user) < 1 or len(pw) < 12:
        print('store_editor: a user name, and a password of 12 characters or more')
        return 2
    if getpass.getpass('again: ') != pw:
        print('store_editor: the two passwords differ')
        return 2
    salt = secrets.token_bytes(16)
    os.makedirs(os.path.dirname(AUTH_FILE), exist_ok=True)
    with open(AUTH_FILE, 'w') as f:
        json.dump({'user': user, 'salt': salt.hex(), 'hash': _hash(pw, salt)}, f)
    os.chmod(AUTH_FILE, 0o600)
    print(f'kept in {AUTH_FILE} (the password itself is not stored)')
    return 0


def _auth():
    try:
        with open(AUTH_FILE) as f:
            a = json.load(f)
        return a if a.get('user') and a.get('hash') and a.get('salt') else None
    except (OSError, ValueError):
        return None


def _locked(addr):
    now = time.time()
    FAILS['all'] = [t for t in FAILS['all'] if now - t < FAIL_WINDOW]
    mine = FAILS['by'][addr] = [t for t in FAILS['by'].get(addr, []) if now - t < FAIL_WINDOW]
    return len(mine) >= FAIL_ONE or len(FAILS['all']) >= FAIL_ALL


def _check(header, addr):
    ''
    a = _auth()
    if not a or not header or not header.startswith('Basic '):
        return False
    try:
        user, _, pw = base64.b64decode(header[6:]).decode('utf-8').partition(':')
    except (ValueError, UnicodeDecodeError):
        user, pw = '', ''
    ok = hmac.compare_digest(user, a['user']) & hmac.compare_digest(_hash(pw, bytes.fromhex(a['salt'])), a['hash'])
    if not ok:
        now = time.time()
        FAILS['all'].append(now)
        FAILS['by'].setdefault(addr, []).append(now)
    return ok

GROUP_LINES = {
    '50 States': "Every state, by the sight it's known for.",
    'Clean': 'Quiet looks that leave your icons as they are.',
    'Ink & print': 'Drawn by hand, pulled from a press.',
    'Mood': 'Colour for a season or a feeling.',
    'Material': 'Clay and paper you could touch.',
    'Retro': 'Screens from another decade.',
    'Nature': 'Sky, sea and trees.',
    'Sports': 'Game day on your home screen.',
    'Illustrated': 'Painted skies and inked worlds.',
}


class Problem(Exception):
    ''


_lang = threading.local()
LANGS = ('en', 'zh', 'de')


def tr(zh, en, de=None):
    lang = getattr(_lang, 'code', 'en')
    return zh if lang == 'zh' else de if lang == 'de' and de is not None else en


def joined(items):
    return tr('、', ', ', ", ").join(items)


def path_of(name):
    return os.path.join(build_store.SRC, f'{name}.json')


def read_config():
    return {name: build_store.read_json(path_of(name)) for name in READ}


def built():
    ''
    p = os.path.join(build_store.DIST, 'catalog.json')
    if not os.path.isfile(p):
        raise Problem(tr('上传目录还没构建：先运行 python3 tools/xcore_store/build_store.py --dist-only',
                         'The upload folder is not built yet: run python3 tools/xcore_store/build_store.py --dist-only', "Der Upload-Ordner ist noch nicht gebaut: python3 tools/xcore_store/build_store.py --dist-only ausführen"))
    return json.load(open(p))


def assemble(config):
    ''
    src = build_store.strip_doc(build_store.read_json(os.path.join(build_store.SRC, 'catalog.src.json')))
    known = {t['id']: t for t in built()['themes']}
    themes = []
    for e in src['themes']:
        out = {k: v for k, v in e.items() if k not in ('pack', 'previews', 'appkitPreviews')}
        b = known.get(e['id'], {})
        for k in ('look', 'pack'):
            if b.get(k):
                out[k] = b[k]
        out['previews'] = b.get('previews', [])
        # The AppKit line's own pictures; the XCore app ignores this field.
        if b.get('appkitPreviews'):
            out['appkitPreviews'] = b['appkitPreviews']
        themes.append(out)
    said = io.StringIO()
    try:
        with contextlib.redirect_stdout(said):
            themes, rules = build_store.arrange({'themes': themes}, *(build_store.strip_doc(config[n]) for n in ('pricing', 'ranking', 'promo')))
            build_store.add_search(themes, rules)
    except build_store.Stop as e:
        raise Problem(str(e))
    catalog = {k: v for k, v in src.items() if k != 'themes'}
    catalog.update(rules)
    catalog['themes'] = themes
    return catalog, [l.strip(' ()') for l in said.getvalue().splitlines() if l.strip()]


def unbuilt():
    ''
    src = build_store.read_json(os.path.join(build_store.SRC, 'catalog.src.json'))
    known = {t['id'] for t in built()['themes'] if t.get('pack')}
    return [e['id'] for e in src['themes'] if e.get('pack') and e['id'] not in known]


def card(t, now, catalog_entry):
    return {
        'id': t.id, 'title': t.title, 'group': t.group, 'price': t.price, 'badge': t.badge_at(now),
        'moving': t.moving, 'new': t.is_new(now), 'inSeason': t.in_season(now), 'state': t.state,
        'holiday': t.holiday is not None, 'picture': t.previews[0] if t.previews else None,
        'added': catalog_entry.get('added'), 'tagline': catalog_entry.get('tagline', ''),
    }


def preview(body):
    ''
    config = read_config()
    for n in READ:
        if isinstance(body.get(n), dict):
            config[n] = body[n]
    catalog_json, said = assemble(config)
    cat = shelf.Catalog(catalog_json)
    try:
        day = datetime.date.fromisoformat(body.get('day') or '')
    except ValueError:
        day = datetime.date.today()
    now = shelf.noon(day)
    home = shelf.Home(body.get('state') or None, body.get('near') or [])
    front = cat.front(now, home, body.get('on') or None)
    entries = {t['id']: t for t in catalog_json['themes']}
    on_shelf = cat.shelf(now, home)
    cards = {t.id: card(t, now, entries[t.id]) for t in cat.themes}
    for i, t in enumerate(on_shelf):
        cards[t.id]['shelf'] = i
    return {
        'day': day.isoformat(),
        'window': [t.id for t in front['window']],
        'picks': [t.id for t in front['picks']],
        'live': [t.id for t in front['live']],
        'rows': [{'group': g, 'line': GROUP_LINES.get(g), 'items': [t.id for t in row], 'folded': g in front['folded'],
                  'lead': front['folded'][g].id if front['folded'].get(g) is not None else None} for g, row in front['rows']],
        'tabs': shelf.tabs(front),
        'spotlight': dict(zip(('theme', 'title', 'text'), cat.spotlight_at(now, home))) if cat.spotlight_at(now, home) else None,
        'tab': {name: [t.id for t in shelf.tab(front, name)] for name in shelf.tabs(front) + list(front['folded']) if name != shelf.ALL},
        'cards': cards,
        'groupsSeen': list(dict.fromkeys(t.group for t in cat.themes)),
        'bundle': catalog_json.get('bundle'),
        'billing': catalog_json.get('billing', False),
        'warnings': warnings(config, cat, catalog_json, now, front) + said,
        'unbuilt': unbuilt(),
    }


def warnings(config, cat, catalog_json, now, front):
    ''
    out = []
    r = build_store.strip_doc(config['ranking'])
    p = build_store.strip_doc(config['promo'])
    byid = {t.id: t for t in cat.themes}
    picks, live, hero = r.get('picks', []), r.get('live', []), p.get('hero', [])
    for name, lst in (('Our picks', picks), ('Live wallpapers', live), (tr('橱窗', 'the window', "der Auslage"), hero)):
        twice = joined(sorted({byid[i].title for i in lst if lst.count(i) > 1 and i in byid}))
        if twice:
            out.append(tr(f'{name} 里 {twice} 出现了两次（手机上只显示一次）', f'{twice} is in {name} twice (the phone shows it once)', f'{twice} steht zweimal in {name} (das Handy zeigt es nur einmal)'))
    free = joined(byid[i].title for i in picks if i in byid and not byid[i].paid)
    if free:
        out.append(tr(f'Our picks 里 {free} 是免费的：推荐位一般放收费的', f'{free} in Our picks is free: picks are usually paid themes', f'{free} in Our picks ist kostenlos: Picks sind normalerweise kostenpflichtige Themes'))
    n = len(set(picks))
    if picks and n < 4:
        out.append(tr(f'Our picks 只有 {n} 个：这一行会很空', f'Our picks has only {n}: the row will look empty', f'Our picks hat nur {n}: Die Reihe wirkt leer'))
    if n > 12:
        out.append(tr(f'Our picks 有 {n} 个：太多就不算推荐了（建议 6–10 个）', f'Our picks has {n}: too many to be picks (6–10 is a good number)', f'Our picks hat {n}: zu viele für eine Auswahl (6–10 sind eine gute Anzahl)'))
    gone = joined(dict.fromkeys(byid[i].title for i in picks + live + hero if i in byid and not byid[i].on(now)))
    if gone:
        out.append(tr(f'{gone} 在这一天不在架上（from / until），手机上不会出现', f'{gone}: not on the shelf that day (from / until), so the phone does not show it', f'{gone}: an diesem Tag nicht im Angebot (from / until), daher zeigt das Handy es nicht'))
    off = joined(byid[i].title for i in picks if i in byid and byid[i].holiday is not None and not byid[i].in_season(now))
    if off:
        out.append(tr(f'Our picks 里的节日主题 {off} 在这一天不在季节里', f'The holiday theme(s) {off} in Our picks are out of season that day', f'Feiertags-Themes in Our picks, die an diesem Tag außerhalb der Saison sind: {off}'))
    top_picks = [t.id for t in front['picks'][:4]]
    top_live = [t.id for t in front['live'][:4]]
    both = [byid[i].title for i in top_picks if i in top_live]
    if len(both) >= 2:
        out.append(tr(f'{joined(both)} 在 Our picks 和 Live 行都排前 4：同一屏会看到两次', f'{joined(both)} are in the first 4 of both Our picks and Live: seen twice on one screen', f'{joined(both)} stehen unter den ersten 4 von Our picks und von Live: zweimal auf einem Bildschirm zu sehen'))
    free_hero = joined(byid[i].title for i in hero if i in byid and not byid[i].paid)
    if free_hero:
        out.append(tr(f'橱窗里手放的 {free_hero} 是免费的（可以；自动规则只放收费的）', f'{free_hero}, placed in the window by hand, is free (allowed; the rules place paid themes only)', f'{free_hero}, von Hand in die Auslage gestellt, ist kostenlos (erlaubt; die Regeln stellen nur kostenpflichtige Themes hinein)'))
    return out


def save(body):
    ''
    config = read_config()
    for n in EDITED:
        if not isinstance(body.get(n), dict):
            raise Problem(tr(f'{n}.json：内容不对', f'{n}.json: not what was expected', f'{n}.json: nicht wie erwartet'))
        config[n] = body[n]
    assemble(config)
    changed = []
    with LOCK:
        for n in EDITED:
            text = json.dumps(config[n], indent=2, ensure_ascii=False) + '\n'
            with open(path_of(n), encoding='utf-8') as f:
                old = f.read()
            if text != old:
                tmp = path_of(n) + '.tmp'
                with open(tmp, 'w', encoding='utf-8') as f:
                    f.write(text)
                os.replace(tmp, path_of(n))
                changed.append(f'xcore/store-src/{n}.json')
    return {'saved': changed}



def where(target):
    ''
    try:
        conf = json.load(open(publish_store.CONFIG))
    except (OSError, ValueError):
        conf = {}
    w = (conf.get(target) or '').strip()
    if w:
        return w, False
    return os.path.join(LOCAL_CDN, target), True


def live_catalog(target):
    w, _ = where(target)
    data = publish_store.Target(w).read('catalog.json')
    return json.loads(data) if data else None


def rows_of(catalog):
    out = {}
    for t in catalog.get('themes', []):
        out.setdefault(t.get('group', ''), []).append(t['id'])
    return out


def list_change(name, old, new, titles):
    ''
    t = lambda i: titles.get(i, i)
    lines = []
    for i in new:
        if i not in old:
            lines.append({'kind': 'add', 'text': tr(f'{t(i)} 加到第 {new.index(i) + 1} 位', f'{t(i)} added at #{new.index(i) + 1}', f'{t(i)} an Position {new.index(i) + 1} hinzugefügt')})
    for i in old:
        if i not in new:
            lines.append({'kind': 'remove', 'text': tr(f'{t(i)} 移出（原第 {old.index(i) + 1} 位）', f'{t(i)} removed (was #{old.index(i) + 1})', f'{t(i)} entfernt (war an Position {old.index(i) + 1})')})
    kept_old = [i for i in old if i in new]
    kept_new = [i for i in new if i in old]
    if kept_old != kept_new:
        moved = [i for i in kept_new if kept_new.index(i) != kept_old.index(i)]
        places = joined(tr(f'{t(i)} 第 {old.index(i) + 1} → {new.index(i) + 1}', f'{t(i)} #{old.index(i) + 1} → #{new.index(i) + 1}', f'{t(i)} Position {old.index(i) + 1} → {new.index(i) + 1}') for i in moved[:6])
        lines.append({'kind': 'move', 'text': tr('顺序变了：', 'Order changed: ', "Reihenfolge geändert: ") + places + (' …' if len(moved) > 6 else '')})
    return [{'area': name, **l} for l in lines]


def diff(body):
    ''
    target = body.get('target')
    if target not in ('staging', 'prod'):
        raise Problem(tr('target：staging 或 prod', 'target: staging or prod', "Ziel: staging oder prod"))
    new, _ = assemble(read_config())
    old = live_catalog(target)
    w, local = where(target)
    head = {'target': target, 'where': w if not local else f'~/xcore-store-cdn/{target}' + tr('（本地 CDN）', ' (the local CDN)', " (das lokale CDN)"), 'revision': old.get('revision') if old else None}
    if not old:
        return {**head, 'first': True, 'changes': [], 'selling': [], 'same': False}
    titles = {t['id']: t['title'] for t in new['themes']}
    titles.update({t['id']: t['title'] for t in old['themes'] if t['id'] not in titles})
    changes = []
    for key, name in (('picks', 'Our picks'), ('live', 'Live wallpapers'), ('hero', tr('橱窗（手放）', 'Window (by hand)', "Auslage (von Hand)")), ('groups', tr('分类行的顺序', 'Order of rows', "Reihenfolge der Reihen")),
                      ('folded', tr('收起成入口卡的分类', 'Groups folded into one card', "Zu einer Karte zusammengefasste Gruppen"))):
        changes += list_change(name, old.get(key, []), new.get(key, []), titles if key not in ('groups', 'folded') else {})
    old_rows, new_rows = rows_of(old), rows_of(new)
    for g in new_rows:
        changes += list_change(tr(f'{g} 行', f'{g} row', f'Reihe {g}'), old_rows.get(g, []), new_rows[g], titles)
    rules, badges = tr('自动规则', 'Automatic rules', "Automatische Regeln"), tr('角标', 'Badges', "Badges")
    if old.get('auto') != new.get('auto'):
        names = {'holidayInSeason': tr('当季节日排前', 'Holiday in season first', "Feiertag in der Saison zuerst"), 'userState': tr('用户的州排前', "User's state first", "Bundesstaat des Nutzers zuerst"), 'freeFirst': tr('免费的排前', 'Free first', "Kostenlose zuerst")}
        for k, v in (new.get('auto') or {}).items():
            if (old.get('auto') or {}).get(k, True) != v:
                changes.append({'area': rules, 'kind': 'move', 'text': tr(f'{names.get(k, k)}：{"开" if v else "关"}', f'{names.get(k, k)}: {"on" if v else "off"}', f'{names.get(k, k)}: {"ein" if v else "aus"}')})
    if (old.get('newDays'), old.get('newSince')) != (new.get('newDays'), new.get('newSince')):
        days, since = new.get('newDays'), new.get('newSince')
        changes.append({'area': badges, 'kind': 'move', 'text': tr(f'New 角标：上架后 {days} 天，{since or "不限"} 之后上架的',
                                                                     f'New: {days} days after a theme is added, for themes added after {since or "any day"}', f'New: {days} Tage nach dem Hinzufügen, für Themes ab {since or "jedem Datum"}')})
    badges_old = {t['id']: t.get('badge') for t in old['themes'] if t.get('badge')}
    badges_new = {t['id']: t.get('badge') for t in new['themes'] if t.get('badge')}
    for i in sorted(set(badges_old) | set(badges_new)):
        if badges_old.get(i) != badges_new.get(i):
            a, b = badges_old.get(i), badges_new.get(i)
            changes.append({'area': badges, 'kind': 'move', 'text': tr(f'{titles.get(i, i)}：{a or "无"} → {b or "无"}', f'{titles.get(i, i)}: {a or "none"} → {b or "none"}', f'{titles.get(i, i)}: {a or "keines"} → {b or "keines"}')})
    selling = publish_store.sells_differently(old, new)
    same = {k: v for k, v in old.items() if k != 'revision'} == {k: v for k, v in new.items() if k != 'revision'}
    return {**head, 'first': False, 'changes': changes, 'selling': [s.strip() for s in selling], 'same': same,
            'next': next_revision(old, new)}


def next_revision(old, new):
    ''
    dist = built()
    rev = dist.get('revision', 0)
    if {k: v for k, v in dist.items() if k != 'revision'} != {k: v for k, v in new.items() if k != 'revision'}:
        rev += 1
    same = {k: v for k, v in old.items() if k != 'revision'} == {k: v for k, v in new.items() if k != 'revision'}
    return max(rev, (old.get('revision') or 0) + (0 if same else 1))


def publish(body):
    ''
    target = body.get('target')
    if target not in ('staging', 'prod'):
        raise Problem(tr('target：staging 或 prod', 'target: staging or prod', "Ziel: staging oder prod"))
    d = diff({'target': target})
    if target == 'prod' and d['selling'] and body.get('confirm') != 'publish':
        raise Problem(tr('这次发布会改价格：要输入 publish 确认', 'This changes prices: type publish to confirm', "Das ändert Preise: zum Bestätigen publish eingeben"))
    w, local = where(target)
    args = [sys.executable, os.path.join(HERE, 'publish_store.py'), target, '--yes']
    if local:
        os.makedirs(w, exist_ok=True)
        args += ['--to', w]
    with LOCK:
        r = subprocess.run(args, capture_output=True, text=True, timeout=600)
    log = (r.stdout + r.stderr).strip()
    if r.returncode != 0:
        raise Problem(tr('发布没成功：\n', 'Publishing failed:\n', "Veröffentlichen fehlgeschlagen:\n") + log[-1500:])
    after = live_catalog(target) or {}
    return {'ok': True, 'revision': after.get('revision'), 'log': log[-1500:]}


def history(body):
    ''
    target = body.get('target')
    w, local = where(target)
    if not local and not os.path.isdir(w):
        return {'target': target, 'local': False, 'revisions': [], 'note': tr('发布记录在服务器上：用 publish_store.py --rollback 回滚', 'The history is on the server: roll back with publish_store.py --rollback', "Der Verlauf liegt am Server: mit publish_store.py --rollback zurücksetzen")}
    folder = os.path.join(w, 'history')
    live = live_catalog(target) or {}
    out = []
    if os.path.isdir(folder):
        for n in os.listdir(folder):
            if n.startswith('catalog-') and n.endswith('.json'):
                try:
                    rev = int(n[len('catalog-'):-len('.json')])
                    c = json.load(open(os.path.join(folder, n)))
                except (ValueError, OSError):
                    continue
                titles = {t['id']: t['title'] for t in c.get('themes', [])}
                out.append({'revision': rev, 'time': datetime.datetime.fromtimestamp(os.path.getmtime(os.path.join(folder, n))).strftime('%m-%d %H:%M'),
                            'picks': [titles.get(i, i) for i in c.get('picks', [])][:8], 'live': rev == live.get('revision')})
    out.sort(key=lambda h: -h['revision'])
    return {'target': target, 'local': True, 'revisions': out[:30]}


def rollback(body):
    target, rev = body.get('target'), body.get('revision')
    if target not in ('staging', 'prod') or not isinstance(rev, int):
        raise Problem(tr('target：staging 或 prod；revision：版本号', 'target: staging or prod; revision: a number', "Ziel: staging oder prod; revision: eine Zahl"))
    w, local = where(target)
    args = [sys.executable, os.path.join(HERE, 'publish_store.py'), target, '--rollback', str(rev), '--yes']
    if local:
        args += ['--to', w]
    with LOCK:
        r = subprocess.run(args, capture_output=True, text=True, timeout=300)
    log = (r.stdout + r.stderr).strip()
    if r.returncode != 0:
        raise Problem(tr('回滚没成功：\n', 'Rolling back failed:\n', "Zurücksetzen fehlgeschlagen:\n") + log[-1500:])
    return {'ok': True, 'revision': (live_catalog(target) or {}).get('revision'), 'log': log[-800:]}


def phone(_body):
    ''
    import local_cdn
    pid, serving = local_cdn.running()
    tpid, turl = local_cdn.tunnel_running()
    asks = None
    try:
        asks = local_cdn.adb('shell', 'settings', 'get', 'global', 'xcore_store_url') or None
        if asks == 'null':
            asks = None
    except BaseException:
        asks = False
    return {'serving': serving if pid else None, 'tunnel': turl if tpid else None, 'phoneAsks': asks}


def state(_body):
    config = read_config()
    targets = {}
    for t in ('staging', 'prod'):
        c = live_catalog(t)
        w, local = where(t)
        targets[t] = {'revision': c.get('revision') if c else None, 'local': local, 'where': w if not local else f'~/xcore-store-cdn/{t}'}
    return {'config': config, 'targets': targets, 'today': datetime.date.today().isoformat()}


def search(body):
    ''
    import search_rules
    catalog, _ = assemble(read_config())
    q = str(body.get('q', ''))[:80]
    cat = shelf.Catalog(catalog)
    order = [t.id for t in cat.shelf(shelf.noon(datetime.date.today()))]
    ids = search_rules.find(catalog, q, order) if q.strip() else []
    by = {t['id']: t for t in catalog['themes']}
    words = catalog['search']['words']
    idx = search_rules.index(catalog['search'])
    meant = []
    for t in search_rules.tokens(q):
        keys = sorted(set().union(*[idx.get(v, set()) for v in search_rules.variants(t)]))
        meant.append({'word': t, 'keywords': [{'key': k, 'label': words[k]['label']} for k in keys]})
    return {'q': q, 'meant': meant, 'suggest': [{'key': k, 'label': words[k]['label']} for k in catalog['search']['suggest']],
            'found': [{'id': i, 'title': by[i]['title'], 'group': by[i].get('group', ''), 'tags': by[i].get('tags', [])} for i in ids],
            'keywords': len(words)}


CALLS = {'state': state, 'preview': preview, 'save': save, 'diff': diff, 'publish': publish, 'history': history, 'rollback': rollback, 'phone': phone, 'search': search}


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = 'store-editor'

    def _local(self):
        return self.headers.get('Host') in (f'127.0.0.1:{PORT}', f'localhost:{PORT}')

    def _remote(self):
        return REMOTE['host'] is not None and self.headers.get('Host') == REMOTE['host']

    def _host_ok(self):
        return self._local() or self._remote()

    def _allowed(self):
        ''
        if self._local():
            return True
        if not self._remote():
            self._send(403, {'error': 'host'})
            return False
        addr = self.headers.get('CF-Connecting-IP') or self.client_address[0]
        if _locked(addr):
            self._send(429, {'error': 'too many wrong passwords: try again in 15 minutes'})
            return False
        if _check(self.headers.get('Authorization'), addr):
            return True
        data = b'user name and password, please'
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="xcore store editor", charset="UTF-8"')
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)
        return False

    def _send(self, code, body, kind='application/json; charset=utf-8', cache='no-store'):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self._allowed():
            return
        p = self.path.split('?')[0]
        if p in ('/', '/index.html'):
            page = open(os.path.join(PAGE_DIR, 'index.html'), encoding='utf-8').read().replace('{{TOKEN}}', TOKEN)
            return self._send(200, page.encode('utf-8'), 'text/html; charset=utf-8')
        if p in ('/editor.js', '/editor.css'):
            kind = 'text/javascript; charset=utf-8' if p.endswith('.js') else 'text/css; charset=utf-8'
            return self._send(200, open(os.path.join(PAGE_DIR, p[1:]), 'rb').read(), kind)
        if p.startswith('/previews/'):
            name = p[len('/previews/'):]
            if not shelf.safe_path(name) or '/' in name:
                return self._send(404, {'error': 'no'})
            f = os.path.join(build_store.DIST, 'previews', name)
            if not os.path.isfile(f):
                return self._send(404, {'error': 'no'})
            return self._send(200, open(f, 'rb').read(), 'image/webp', 'public, max-age=31536000, immutable')
        return self._send(404, {'error': 'no'})

    def do_POST(self):
        if not self._allowed():
            return
        if self.headers.get('X-Editor-Token') != TOKEN:
            return self._send(403, {'error': '这个页面已过期：刷新一下 · This page is out of date: reload it'})
        origin = self.headers.get('Origin')
        allowed = [f'http://127.0.0.1:{PORT}', f'http://localhost:{PORT}'] + ([f'https://{REMOTE["host"]}'] if REMOTE['host'] else [])
        if origin and origin not in allowed:
            return self._send(403, {'error': 'origin'})
        name = self.path.strip('/').removeprefix('api/')
        call = CALLS.get(name)
        if call is None:
            return self._send(404, {'error': 'no such call'})
        n = int(self.headers.get('Content-Length') or 0)
        if n > MAX_BODY:
            return self._send(413, {'error': 'too big'})
        try:
            body = json.loads(self.rfile.read(n) or b'{}')
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self._send(400, {'error': 'not JSON'})
        _lang.code = body.get('lang') if body.get('lang') in LANGS else 'en'
        try:
            return self._send(200, call(body))
        except Problem as e:
            return self._send(422, {'error': str(e)})
        except Exception as e:
            return self._send(500, {'error': f'{type(e).__name__}: {e}'})

    def log_message(self, fmt, *args):
        if args and str(args[1])[:1] in '45':
            sys.stderr.write(f'{self.command} {self.path} {args[1]}\n')


def open_tunnel():
    ''
    import re
    import shutil
    exe = shutil.which('cloudflared') or '/opt/homebrew/bin/cloudflared'
    if not os.path.isfile(exe):
        raise SystemExit('store_editor: cloudflared is not installed (brew install cloudflared)')
    log = os.path.join(os.path.dirname(AUTH_FILE), 'tunnel.log')
    open(log, 'w').close()
    p = subprocess.Popen([exe, 'tunnel', '--no-autoupdate', '--url', f'http://127.0.0.1:{PORT}'], stdout=subprocess.DEVNULL,
                         stderr=open(log, 'a'), start_new_session=True)
    for _ in range(60):
        time.sleep(0.5)
        m = re.search(r'https://([a-z0-9-]+\.trycloudflare\.com)', open(log).read())
        if m:
            return m.group(1), p
    p.terminate()
    raise SystemExit(f'store_editor: the tunnel gave no address (see {log})')


def main():
    if '--password' in sys.argv:
        return set_password()
    tunnel = None
    if '--remote' in sys.argv and not _auth():
        print('store_editor: set a user name and password first: python3 tools/xcore_store/store_editor.py --password')
        return 2
    r = subprocess.run([sys.executable, os.path.join(HERE, 'build_store.py'), '--dist-only'], capture_output=True, text=True)
    if r.returncode != 0:
        print((r.stdout + r.stderr).strip())
        return 2
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    except OSError:
        print(f'store_editor: port {PORT} is taken — is the editor running already? http://127.0.0.1:{PORT}/')
        return 2
    url = f'http://127.0.0.1:{PORT}/'
    if '--remote' in sys.argv:
        host, tunnel = open_tunnel()
        REMOTE['host'] = host
        print(f'store editor: {url} on this Mac, and https://{host}/ from anywhere (user name and password; Ctrl-C to stop both)')
        print('  the address changes every start; the Mac must stay awake and online while it is shown')
    else:
        print(f'store editor: {url}  (this Mac only; Ctrl-C to stop)')
    if '--no-open' not in sys.argv:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    import signal
    def _stop(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, _stop)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if tunnel:
            tunnel.terminate()
    return 0


if __name__ == '__main__':
    sys.exit(main())
