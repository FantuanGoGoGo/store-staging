''
import datetime
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_store
import store_editor
from store_editor import Problem, tr

SOURCES = ('build_store.py', 'publish_store.py', 'search_rules.py', 'shelf.py', 'store_editor.py', 'web_backend.py')
INPUTS = ('catalog.src', 'pricing', 'ranking', 'promo', 'search')
BUILT = 'built.json'
OWNED = store_editor.EDITED
SRC_DIR = 'editor/src'
CATALOG = 'catalog.json'

SITE = {'url': ''}
IN_BROWSER = sys.platform == 'emscripten'


def built_from(catalog):
    ''
    return {'themes': [{k: t[k] for k in ('id', 'pack', 'artworkPack', 'look', 'previews', 'appkitPreviews') if k in t} for t in catalog['themes']]}


def named(catalog):
    ''
    paths = set()
    for t in catalog.get('themes', []):
        for key in ('pack', 'artworkPack'):
            if t.get(key):
                paths.add(t[key]['path'])
        paths.update(t.get('previews', []))
        paths.update(t.get('appkitPreviews', []))
    return paths


def dumps(o):
    ''
    return json.dumps(o, indent=2, ensure_ascii=False) + '\n'


def _live_path():
    return os.path.join(store_editor.LOCAL_CDN, 'staging', CATALOG)


def _site_path(name):
    return f'{SRC_DIR}/{name}.json'


def _write(path, text):
    if not IN_BROWSER:
        raise RuntimeError('web_backend writes into a browser\'s memory only (on the Mac: store_editor.py)')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def _read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def mount(name, text):
    ''
    if name == CATALOG:
        path = _live_path()
    elif name == BUILT:
        path = os.path.join(build_store.DIST, CATALOG)
    elif name.endswith('.json') and name[:-len('.json')] in INPUTS:
        path = os.path.join(build_store.SRC, name)
    else:
        raise ValueError(f'not one of the site\'s files: {name}')
    _write(path, text)


def site(url):
    ''
    SITE['url'] = url


def _only_staging(body):
    if body.get('target') != 'staging':
        raise Problem(tr('网页版只有 Staging（这个网站）：Production 还没有设置',
                         'The web editor has staging only (this site): production is not set up',
                         'Der Web-Editor kennt nur Staging (diese Website): Production ist nicht eingerichtet'))


def _edited(body, required):
    ''
    config = store_editor.read_config()
    for n in OWNED:
        if isinstance(body.get(n), dict):
            config[n] = body[n]
        elif required or body.get(n) is not None:
            raise Problem(tr(f'{n}.json：内容不对', f'{n}.json: not what was expected', f'{n}.json: nicht wie erwartet'))
    return config


def _sources(config):
    return {_site_path(n): dumps(config[n]) for n in OWNED}


def _changed(files):
    ''
    out = []
    for path, text in files.items():
        now = _read(_live_path()) if path == CATALOG else _read(store_editor.path_of(os.path.basename(path)[:-len('.json')]))
        if text != now:
            out.append(path)
    return out


def _missing(catalog, paths):
    ''
    if not isinstance(paths, list):
        raise Problem(tr('没读到网站上有哪些文件：没法确认主题包和图片都在', 'The list of the site\'s files was not read: the packs and pictures cannot be checked',
                         'Die Dateiliste der Website wurde nicht gelesen: Pakete und Bilder können nicht geprüft werden'))
    there = set(paths)
    return sorted(p for p in named(catalog) if p not in there)


def state(_body):
    live = store_editor.live_catalog('staging')
    return {'config': store_editor.read_config(),
            'targets': {'staging': {'revision': live.get('revision') if live else None, 'local': False, 'where': SITE['url']},
                        'prod': {'revision': None, 'local': False, 'where': None, 'unset': True}},
            'today': datetime.date.today().isoformat()}


def diff(body):
    _only_staging(body)
    return {**store_editor.diff(body), 'where': SITE['url']}


def save(body):
    ''
    config = _edited(body, required=True)
    store_editor.assemble(config)
    files = _sources(config)
    changed = _changed(files)
    commit = {'message': 'Store order saved (web editor)', 'files': files} if changed else None
    return {'commit': commit, 'answer': {'saved': changed}}


def publish(body):
    ''
    _only_staging(body)
    config = _edited(body, required=False)
    unbuilt = store_editor.unbuilt()
    if unbuilt:
        names = store_editor.joined(unbuilt)
        raise Problem(tr(f'不能发布：网站上还没有 {names} 的主题包。网页版不构建主题包：先在 Mac 上构建、发布并导出（export_static.py --editor）',
                         f'Cannot publish: the site has no pack for {names}. The web editor builds no packs: build, publish and export from the Mac first (export_static.py --editor)',
                         f'Veröffentlichen nicht möglich: Die Website hat kein Paket für {names}. Der Web-Editor baut keine Pakete: zuerst am Mac bauen, veröffentlichen und exportieren (export_static.py --editor)'))
    new, _ = store_editor.assemble(config)
    gone = _missing(new, body.get('paths'))
    if gone:
        raise Problem(tr(f'不能发布：目录用到的文件网站上没有：{store_editor.joined(gone[:5])}。先在 Mac 上导出（export_static.py --editor）',
                         f'Cannot publish: the catalogue names files the site does not have: {store_editor.joined(gone[:5])}. Export from the Mac first (export_static.py --editor)',
                         f'Veröffentlichen nicht möglich: Der Katalog nennt Dateien, die die Website nicht hat: {store_editor.joined(gone[:5])}. Zuerst am Mac exportieren (export_static.py --editor)'))
    live = store_editor.live_catalog('staging') or {}
    new['revision'] = max(new.get('revision', 1), store_editor.next_revision(live, new))
    files = {CATALOG: _read(_live_path()) if new == live else dumps(new), **_sources(config)}
    changed = _changed(files)
    if not changed:
        return {'commit': None, 'answer': {'ok': True, 'revision': live.get('revision'), 'changed': [],
                                           'log': tr('网站上已经是这一版，没有要发布的', 'The site already has this version: nothing to publish', 'Die Website hat diese Version bereits: nichts zu veröffentlichen')}}
    return {'commit': {'message': f'Store order, revision {new["revision"]} (web editor)', 'files': files},
            'answer': {'ok': True, 'revision': new['revision'], 'changed': changed, 'log': f'staging: revision {live.get("revision", "-")} -> {new["revision"]}'}}


def glance(body):
    ''
    try:
        c = json.loads(body.get('catalog') or '')
        titles = {t['id']: t['title'] for t in c.get('themes', [])}
        return {'revision': c['revision'] if isinstance(c.get('revision'), int) else None, 'picks': [titles.get(i, i) for i in c.get('picks', [])][:8]}
    except (ValueError, KeyError, TypeError, AttributeError):
        return {'revision': None, 'picks': []}


def history(body):
    ''
    _only_staging(body)
    live = store_editor.live_catalog('staging') or {}
    out, seen = [], set()
    for c in body.get('commits') or []:
        rev = c.get('revision')
        if not isinstance(rev, int) or isinstance(rev, bool) or rev in seen:
            continue
        seen.add(rev)
        out.append({'revision': rev, 'time': str(c.get('time', '')), 'picks': [str(p) for p in c.get('picks', [])][:8], 'live': rev == live.get('revision')})
    out.sort(key=lambda h: -h['revision'])
    return {'target': 'staging', 'local': True, 'revisions': out[:30]}


def rollback(body):
    ''
    _only_staging(body)
    rev = body.get('revision')
    if not isinstance(rev, int) or isinstance(rev, bool):
        raise Problem(tr('revision：版本号', 'revision: a number', 'revision: eine Zahl'))
    try:
        old = json.loads(body.get('catalog') or '')
        if not (isinstance(old, dict) and isinstance(old.get('themes'), list) and old.get('revision') == rev):
            raise ValueError
    except ValueError:
        raise Problem(tr(f'仓库里读不到 rev {rev} 的目录', f'The repository gave no catalogue of revision {rev}', f'Das Repository lieferte keinen Katalog der Revision {rev}'))
    gone = _missing(old, body.get('paths'))
    if gone:
        raise Problem(tr(f'不能回到 rev {rev}：它用到的文件网站上已经没有了：{store_editor.joined(gone[:5])}',
                         f'Cannot go back to revision {rev}: it names files the site no longer has: {store_editor.joined(gone[:5])}',
                         f'Zurück zu Revision {rev} nicht möglich: Sie nennt Dateien, die die Website nicht mehr hat: {store_editor.joined(gone[:5])}'))
    live = store_editor.live_catalog('staging') or {}
    old['revision'] = max(rev, live.get('revision') or 0) + 1
    return {'commit': {'message': f'Store order, revision {old["revision"]} (rollback of {rev}, web editor)', 'files': {CATALOG: dumps(old)}},
            'answer': {'ok': True, 'revision': old['revision'], 'changed': [CATALOG], 'log': f'rollback: revision {rev} published again as {old["revision"]}'}}


def done(body):
    ''
    for path, text in (body.get('files') or {}).items():
        if path == CATALOG:
            mount(CATALOG, text)
        elif path.startswith(SRC_DIR + '/') and os.path.basename(path)[:-len('.json')] in OWNED:
            mount(os.path.basename(path), text)
        else:
            raise ValueError(f'not a file the web editor writes: {path}')
    return {}


def phone(_body):
    return {'site': SITE['url']}


CALLS = {'state': state, 'preview': store_editor.preview, 'save': save, 'diff': diff, 'publish': publish, 'history': history,
         'rollback': rollback, 'phone': phone, 'search': store_editor.search, 'glance': glance, 'done': done}
WRITES = (CATALOG,) + tuple(_site_path(n) for n in OWNED)


def call(name, body_json):
    ''
    try:
        body = json.loads(body_json or '{}')
        if not isinstance(body, dict):
            raise ValueError
    except ValueError:
        return json.dumps({'error': 'not JSON'})
    store_editor._lang.code = body.get('lang') if body.get('lang') in store_editor.LANGS else 'en'
    fn = CALLS.get(name)
    if fn is None:
        return json.dumps({'error': 'no such call'})
    try:
        return json.dumps({'data': fn(body)}, ensure_ascii=False)
    except Problem as e:
        return json.dumps({'error': str(e)}, ensure_ascii=False)
    except Exception as e:
        return json.dumps({'error': f'{type(e).__name__}: {e}'}, ensure_ascii=False)
