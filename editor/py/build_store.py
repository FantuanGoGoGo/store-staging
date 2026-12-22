''
import hashlib
import io
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, 'xcore', 'store-src')
OUT = os.path.join(ROOT, 'xcore', 'src', 'main', 'assets', 'xcore', 'store')

MAX_ZIP = 8 * 1024 * 1024
MAX_UNPACKED = 16 * 1024 * 1024
MAX_FILES = 16
MAX_GRAIN = 4

BUDGET_PACK = 320 * 1024
BUDGET_PREVIEW = 160 * 1024
BUDGET_A_THEME = 140 * 1024
FILE_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}')
THEME_ID = re.compile(r'[a-z][a-z0-9_]{1,31}')
ENGINE = 41
SERVER_ENGINE = 47
ARTWORK_MIN_ENGINE = 36
PREVIEW_KINDS = ('home', 'apps', 'settings')
ZIP_DATE = (2026, 1, 1, 0, 0, 0)


class Stop(Exception):
    pass



def _argb(s, where):
    m = re.fullmatch(r'#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})', s if isinstance(s, str) else '')
    if not m:
        raise Stop(f'{where}: "{s}" is not #RRGGBB or #AARRGGBB')
    h = m.group(1)
    if len(h) == 6:
        h = 'FF' + h
    return tuple(int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4, 6))


def _lum(rgb):
    def ch(c):
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2])


def contrast(fg, bg):
    ''
    al = fg[0]
    over = tuple(fg[i] * al + bg[i] * (1 - al) for i in (1, 2, 3))
    l1, l2 = _lum(over), _lum(bg[1:])
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)


def problems(theme, where):
    ''
    out = []
    soft = []
    for mode in ('light', 'dark'):
        look = theme.get(mode)
        if not isinstance(look, dict):
            raise Stop(f'{where}: no "{mode}" look')
        c = {k: _argb(look.get(k), f'{where} {mode}.{k}') for k in (
            'page', 'card', 'chrome', 'well', 'text', 'dim', 'accent', 'marker', 'onAccent', 'destructive', 'badge', 'lens', 'overlay', 'separator')}
        for k in ('page', 'card', 'chrome', 'well'):
            if c[k][0] < 1:
                out.append(f'{mode}.{k} is not opaque')
        for bg in ('page', 'card'):
            for k, need in (('text', 7), ('dim', 4.5), ('accent', 4.5), ('destructive', 4.5)):
                got = contrast(c[k], c[bg])
                if got < need:
                    (soft if k == 'accent' else out).append(f'{mode}.{k} on {bg}: {got:.2f} < {need}')
        ink = look.get('ink')
        if not isinstance(ink, dict):
            raise Stop(f'{where}: no {mode}.ink')
        clear = '#00000000'
        on_marker = _argb(ink.get('onMarker'), f'{where} {mode}.ink.onMarker')
        on_sticker = _argb(ink.get('onSticker'), f'{where} {mode}.ink.onSticker')
        _argb(ink.get('highlighter'), f'{where} {mode}.ink.highlighter')
        for k, need in (('well', 7), ('lens', 4.5)):
            got = contrast(c['text'], c[k])
            if got < need:
                out.append(f'{mode}.text on {k}: {got:.2f} < {need}')
        got = contrast(on_marker, c['marker'])
        if got < 4.5:
            soft.append(f'{mode}.ink.onMarker on marker: {got:.2f} < 4.5')
        for i, s in enumerate(ink.get('stickers', [])):
            got = contrast(on_sticker, _argb(s, f'{where} {mode}.ink.stickers[{i}]'))
            if got < 3:
                soft.append(f'{mode}.ink.onSticker on stickers[{i}]: {got:.2f} < 3')
        if ink.get('width', 1.6) > 0:
            got = contrast(_argb(ink.get('line', clear), f'{where} {mode}.ink.line'), c['card'])
            if got < 3:
                out.append(f'{mode}.ink.line on card: {got:.2f} < 3')
        got = contrast((1.0, 1.0, 1.0, 1.0), c['badge'])
        if got < 4.5:
            soft.append(f'{mode}.badge under white: {got:.2f} < 4.5')
    return out, soft



def read_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except ValueError as e:
        raise Stop(f'{os.path.relpath(path, ROOT)}: {e}')


_shrunk = None


def shrunk():
    ''
    global _shrunk
    if _shrunk is None:
        path = os.path.join(SRC, 'shrunk.json')
        _shrunk = read_json(path) if os.path.isfile(path) else {}
    return _shrunk


def pack_files(folder):
    ''
    names = sorted(n for n in os.listdir(folder) if not n.startswith('.'))
    where = os.path.relpath(folder, ROOT)
    for n in names:
        if not os.path.isfile(os.path.join(folder, n)):
            raise Stop(f'{where}/{n}: a pack holds flat files only')
        if not FILE_NAME.fullmatch(n):
            raise Stop(f'{where}/{n}: not a name the installer takes')
    if len(names) > MAX_FILES:
        raise Stop(f'{where}: more than {MAX_FILES} files')
    return names


def one_look(theme):
    ''
    out = json.loads(json.dumps(theme))
    out['light'] = json.loads(json.dumps(out['dark']))
    def walk(o):
        if isinstance(o, dict):
            if 'light' in o and 'dark' in o and o is not out:
                o['light'] = json.loads(json.dumps(o['dark']))
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for k, v in out.items():
        if k not in ('light', 'dark'):
            walk(v)
    return out


def build_pack(theme_id, dark_only=False):
    ''
    folder = os.path.join(SRC, 'themes', theme_id)
    where = f'themes/{theme_id}'
    if not os.path.isfile(os.path.join(folder, 'theme.json')):
        raise Stop(f'{where}: no theme.json')
    theme = read_json(os.path.join(folder, 'theme.json'))
    if theme.get('id') != theme_id:
        raise Stop(f'{where}: theme.json says id "{theme.get("id")}"')
    version, min_engine = theme.get('version', 1), theme.get('minEngine', 1)
    if not isinstance(version, int) or version < 1:
        raise Stop(f'{where}: version {version!r}')
    if not isinstance(min_engine, int) or min_engine > SERVER_ENGINE:
        raise Stop(f'{where}: minEngine {min_engine!r} is more than any build has ({SERVER_ENGINE})')
    names = pack_files(folder)
    wallpaper = theme.get('wallpaper')
    if wallpaper and wallpaper not in names:
        raise Stop(f'{where}: wallpaper "{wallpaper}" is not in the folder')
    bad, soft = problems(theme, where)
    if bad:
        raise Stop(f'{where} does not pass the contrast gate:\n  ' + '\n  '.join(bad))
    if soft:
        print(f'note: {where}: low contrast in its design colours (not a stop): ' + '; '.join(soft), file=sys.stderr)
    grain = theme.get('wallpaperGrain', 0)
    if isinstance(grain, bool) or not isinstance(grain, (int, float)) or not 0 <= grain <= MAX_GRAIN:
        raise Stop(f'{where}: wallpaperGrain {grain!r} (0 to {MAX_GRAIN})')
    told = None
    if dark_only:
        theme = one_look(theme)
        told = (json.dumps(theme, ensure_ascii=False, indent=1) + '\n').encode('utf-8')
    if wallpaper:
        with open(os.path.join(folder, wallpaper), 'rb') as f:
            sha = hashlib.sha256(f.read()).hexdigest()
        measured = shrunk().get(theme_id)
        if measured and measured.get('sha256') == sha and measured.get('grain', 0) != grain:
            theme = dict(theme)
            if measured.get('grain', 0) > 0:
                theme['wallpaperGrain'] = measured['grain']
            else:
                theme.pop('wallpaperGrain', None)
            told = (json.dumps(theme, ensure_ascii=False, indent=1) + '\n').encode('utf-8')
    buf = io.BytesIO()
    total = 0
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_STORED) as z:
        for n in names:
            with open(os.path.join(folder, n), 'rb') as f:
                data = f.read()
            if n == 'theme.json' and told is not None:
                data = told
            total += len(data)
            info = zipfile.ZipInfo(n, date_time=ZIP_DATE)
            info.compress_type = zipfile.ZIP_STORED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, data)
    data = buf.getvalue()
    if len(data) > MAX_ZIP or total > MAX_UNPACKED:
        raise Stop(f'{where}: {len(data)} bytes zipped, {total} unpacked — over the installer\'s limit')
    return data, version, min_engine



def strip_doc(o):
    return {k: v for k, v in o.items() if not k.startswith('_')}


PRICE = re.compile(r'\$\d{1,3}\.\d{2}')
DATE = re.compile(r'\d{4}-\d{2}-\d{2}')


def arrange(src, pricing, ranking, promo):
    ''
    themes = src['themes']
    ids = [t['id'] for t in themes]
    known = set(ids)
    by_id = {t['id']: t for t in themes}

    def must(names, where):
        bad = [n for n in names if n not in known]
        if bad:
            raise Stop(f'{where}: no such theme: {", ".join(bad)}')

    groups_seen = []
    for t in themes:
        if t.get('group', '') not in groups_seen:
            groups_seen.append(t.get('group', ''))
    groups = list(ranking.get('groups', []))
    bad = [g for g in groups if g not in groups_seen]
    if bad:
        raise Stop(f'ranking.json groups: no theme is in {", ".join(bad)}')
    missing = [g for g in groups_seen if g not in groups]
    if missing:
        print(f'  (ranking.json does not place the group(s) {", ".join(missing)}: they go last)')
        groups += missing
    order = ranking.get('order', {})
    for g, names in order.items():
        if g not in groups_seen:
            raise Stop(f'ranking.json order: no group "{g}"')
        must(names, f'ranking.json order["{g}"]')
        wrong = [n for n in names if by_id[n].get('group', '') != g]
        if wrong:
            raise Stop(f'ranking.json order["{g}"]: {", ".join(wrong)} belong(s) to another group')
        if len(set(names)) != len(names):
            raise Stop(f'ranking.json order["{g}"]: a theme twice')
    picks = list(ranking.get('picks', []))
    must(picks, 'ranking.json picks')
    live = list(ranking.get('live', []))
    must(live, 'ranking.json live')
    not_live = [n for n in live if not by_id[n].get('moving')]
    if not_live:
        raise Stop(f'ranking.json live: {", ".join(not_live)} has no moving wallpaper')
    folded = list(ranking.get('folded', []))
    bad = [g for g in folded if g not in groups_seen]
    if bad or len(set(folded)) != len(folded):
        raise Stop(f'ranking.json folded: {", ".join(bad) or "a group twice"} — groups the front page shows as one card')
    auto = ranking.get('auto', {})
    if any(k not in ('holidayInSeason', 'userState', 'freeFirst') or not isinstance(v, bool) for k, v in auto.items()):
        raise Stop(f'ranking.json auto {json.dumps(auto)}: holidayInSeason / userState / freeFirst, true or false')
    arranged = []
    for g in groups:
        listed = [by_id[n] for n in order.get(g, [])]
        rest = sorted((t for t in themes if t.get('group', '') == g and t['id'] not in order.get(g, [])), key=lambda t: t.get('added', ''), reverse=True)
        arranged += listed + rest

    tiers = pricing.get('tiers', {})
    if not tiers or any(not (isinstance(v, str) and PRICE.fullmatch(v)) for v in tiers.values()):
        raise Stop(f'pricing.json tiers {json.dumps(tiers)}: a name and a price like "$0.99" each')
    default = pricing.get('default')
    if default not in tiers:
        raise Stop(f'pricing.json default "{default}" is not one of the tiers')
    per_theme = pricing.get('themes', {})
    must(list(per_theme), 'pricing.json themes')
    bad = {k: v for k, v in per_theme.items() if v not in tiers}
    if bad:
        raise Stop(f'pricing.json themes {json.dumps(bad)}: not a tier')
    free = pricing.get('free', {})
    free_groups = set(free.get('groups', []))
    bad = [g for g in free_groups if g not in groups_seen]
    if bad:
        raise Stop(f'pricing.json free.groups: no group {", ".join(bad)}')
    free_themes = set(free.get('themes', []))
    must(sorted(free_themes), 'pricing.json free.themes')
    first = free.get('firstOfGroup', 0)
    if not (isinstance(first, int) and 0 <= first <= 10):
        raise Stop(f'pricing.json free.firstOfGroup {json.dumps(first)}: a number of themes, 0-10')
    bundle = pricing.get('bundle')
    if bundle is not None and not (isinstance(bundle.get('price'), str) and PRICE.fullmatch(bundle['price'])):
        raise Stop(f'pricing.json bundle {json.dumps(bundle)}: a price like "$9.99"')

    badges = promo.get('badges', {})
    new_days = badges.get('newDays', 0)
    if not (isinstance(new_days, int) and 0 <= new_days <= 90):
        raise Stop(f'promo.json badges.newDays {json.dumps(new_days)}: days, 0-90')
    since = badges.get('since')
    if since is not None and not (isinstance(since, str) and DATE.fullmatch(since)):
        raise Stop(f'promo.json badges.since {json.dumps(since)}: a date like "2026-11-21"')
    manual = badges.get('manual', {})
    must(list(manual), 'promo.json badges.manual')
    if any(not (isinstance(v, str) and 0 < len(v) <= 12) for v in manual.values()):
        raise Stop('promo.json badges.manual: a word of 12 characters at most for each')
    hero = list(promo.get('hero', []))
    must(hero, 'promo.json hero')
    spotlight = promo.get('spotlight')
    if spotlight:
        must([spotlight.get('theme')], 'promo.json spotlight')

    out_themes = []
    for t in arranged:
        o = dict(t)
        o['price'] = None if (t.get('group', '') in free_groups or t['id'] in free_themes) else tiers[per_theme.get(t['id'], default)]
        if t['id'] in picks:
            o['hot'] = True
        if t['id'] in manual:
            o['badge'] = manual[t['id']]
        out_themes.append(o)
    if first:
        selling = {t.get('group', '') for t in out_themes if t.get('price')}
        seen_in = {}
        for t in out_themes:
            g = t.get('group', '')
            if g not in selling:
                continue
            seen_in[g] = seen_in.get(g, 0) + 1
            if seen_in[g] <= first:
                if t.get('hot') or t.get('pinned'):
                    raise Stop(f'"{t["id"]}" is one of the first {first} of "{g}" (ranking.json), which are free (pricing.json): a pick is for sale')
                t['price'] = None
    rules = {
        'billing': bool(pricing.get('selling', False)),
        'groups': groups,
        'picks': picks,
        'live': live,
        'hero': hero,
        'auto': {k: auto.get(k, True) for k in ('holidayInSeason', 'userState', 'freeFirst')},
        'newDays': new_days,
    }
    if folded:
        rules['folded'] = folded
    if since:
        rules['newSince'] = since
    if bundle is not None:
        rules['bundle'] = bundle
    if spotlight:
        rules['spotlight'] = spotlight
    return out_themes, rules


def add_search(themes, rules):
    ''
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import search_rules
    search = search_rules.load()
    try:
        search_rules.check(search, [t['id'] for t in themes], {t.get('group', '') for t in themes})
    except search_rules.Problem as e:
        raise Stop(str(e))
    for t in themes:
        t['tags'] = search_rules.expand(search, t)
    rules['search'] = search_rules.catalogue_block(search)


def plan(dist_only=False):
    ''
    src = strip_doc(read_json(os.path.join(SRC, 'catalog.src.json')))
    pricing = strip_doc(read_json(os.path.join(SRC, 'pricing.json')))
    ranking = strip_doc(read_json(os.path.join(SRC, 'ranking.json')))
    promo = strip_doc(read_json(os.path.join(SRC, 'promo.json')))
    files = {}
    preview_dir = os.path.join(SRC, 'previews')
    named = {}
    previews = sorted(n for n in os.listdir(preview_dir) if n.endswith('.webp')) if os.path.isdir(preview_dir) else []
    for n in previews:
        if not FILE_NAME.fullmatch(n):
            raise Stop(f'previews/{n}: not a plain file name')
        with open(os.path.join(preview_dir, n), 'rb') as f:
            data = f.read()
        stem, ext = os.path.splitext(n)
        named[n] = f'previews/{stem}-{hashlib.sha256(data).hexdigest()[:8]}{ext}'
        files[named[n]] = data

    themes_dir = os.path.join(SRC, 'themes')
    folders = sorted(n for n in os.listdir(themes_dir) if os.path.isdir(os.path.join(themes_dir, n))) if os.path.isdir(themes_dir) else []
    seen = set()
    states = {}
    themes = []
    for entry in src.get('themes', []):
        theme_id = entry.get('id', '')
        if not THEME_ID.fullmatch(theme_id):
            raise Stop(f'catalog.src.json: id "{theme_id}"')
        if theme_id in seen:
            raise Stop(f'catalog.src.json: "{theme_id}" is there twice')
        seen.add(theme_id)
        if not entry.get('title'):
            raise Stop(f'catalog.src.json: "{theme_id}" has no title')
        holiday = entry.get('holiday')
        if holiday is not None:
            day, days = holiday.get('day'), holiday.get('days')
            ok = isinstance(holiday, dict) and (day is None) != (days is None)
            ok = ok and (day is None or re.fullmatch(r'(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])', day) is not None)
            ok = ok and (days is None or (isinstance(days, list) and days and all(isinstance(x, str) and re.fullmatch(r'\d{4}-\d\d-\d\d', x) for x in days)))
            ok = ok and all(isinstance(holiday.get(k, 0), int) and 0 <= holiday.get(k, 0) <= 60 for k in ('lead', 'tail'))
            if not ok:
                raise Stop(f'catalog.src.json: "{theme_id}" holiday {json.dumps(holiday)}: "day" as MM-DD or "days" as a list of YYYY-MM-DD, lead / tail 0-60')
            if entry.get('from') or entry.get('until'):
                raise Stop(f'catalog.src.json: "{theme_id}" is a holiday\'s theme: it is sold all year, no from / until')
        state = entry.get('state')
        if state is not None:
            if not (isinstance(state, str) and re.fullmatch(r'[A-Z]{2}', state)):
                raise Stop(f'catalog.src.json: "{theme_id}" state {json.dumps(state)}: two capital letters')
            if state in states:
                raise Stop(f'catalog.src.json: "{theme_id}" and "{states[state]}" are both the theme of {state}')
            states[state] = theme_id
        moving = entry.get('moving')
        has_scene = bool(entry.get('pack')) and os.path.isfile(os.path.join(themes_dir, theme_id, 'scene.json'))
        if moving is not None and not (isinstance(moving, str) and 0 < len(moving) <= 60):
            raise Stop(f'catalog.src.json: "{theme_id}" moving {json.dumps(moving)}: a short line, 60 characters at most')
        if has_scene != (moving is not None):
            raise Stop(f'catalog.src.json: "{theme_id}" ' + ('brings a scene (scene.json) but has no "moving" line' if has_scene else 'has a "moving" line but its pack brings no scene.json'))
        if not (isinstance(entry.get('added'), str) and DATE.fullmatch(entry['added'])):
            raise Stop(f'catalog.src.json: "{theme_id}" added {json.dumps(entry.get("added"))}: the day it came to the store, like "2026-11-26"')
        out = {k: val for k, val in entry.items() if k not in ('pack', 'previews')}
        if entry.get('pack'):
            t = read_json(os.path.join(themes_dir, theme_id, 'theme.json'))
            day = t['dark'] if entry.get('dark') is True else t['light']
            out['look'] = {k: v for k, v in (('accent', day.get('accent')), ('wall', day.get('wall')), ('wallDark', t['dark'].get('wall')),
                                             ('font', t.get('font')), ('titleFont', t.get('titleFont'))) if v}
            data, version, min_engine = build_pack(theme_id, dark_only=entry.get('dark') is True)
            path = f'packs/{theme_id}-{version}.zip'
            files[path] = data
            out['pack'] = {'path': path, 'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data), 'version': version, 'minEngine': min_engine}
        elif os.path.isfile(os.path.join(SRC, 'artwork', theme_id, 'wallpaper.webp')):
            version = 1
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, 'w') as archive:
                manifest = json.dumps({'renderer': theme_id, 'version': version}).encode()
                archive.writestr(zipfile.ZipInfo('theme.json', ZIP_DATE), manifest)
                with open(os.path.join(SRC, 'artwork', theme_id, 'wallpaper.webp'), 'rb') as picture:
                    archive.writestr(zipfile.ZipInfo('wallpaper.webp', ZIP_DATE), picture.read())
            data = buffer.getvalue()
            sha = hashlib.sha256(data).hexdigest()
            path = f'packs/{theme_id}-{sha[:12]}.zip'
            files[path] = data
            out['artworkPack'] = {'path': path, 'sha256': sha, 'size': len(data), 'version': version, 'minEngine': ARTWORK_MIN_ENGINE}
        elif theme_id in folders:
            raise Stop(f'catalog.src.json: "{theme_id}" has a folder in themes/ but does not say "pack": true')
        out['previews'] = [named[f'{theme_id}-{kind}.webp'] for kind in PREVIEW_KINDS if f'{theme_id}-{kind}.webp' in previews]
        themes.append(out)
    unlisted = [n for n in folders if n not in seen]
    if unlisted:
        raise Stop(f'themes/ holds packs the catalogue does not list: {", ".join(unlisted)}')
    themes, rules = arrange({'themes': themes}, pricing, ranking, promo)
    add_search(themes, rules)
    catalog = {k: val for k, val in src.items() if k != 'themes'}
    catalog.update(rules)
    catalog['themes'] = themes
    try:
        with open(os.path.join(DIST if dist_only else OUT, 'catalog.json'), 'rb') as f:
            before = json.loads(f.read())
    except (OSError, ValueError):
        before = {}
    last = before.get('revision', 0)
    same = {k: v for k, v in before.items() if k != 'revision'} == {k: v for k, v in catalog.items() if k != 'revision'}
    catalog['revision'] = max(src.get('revision', 1), last if same else last + 1)
    report(before, catalog)
    files['catalog.json'] = (json.dumps(catalog, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
    over = [f'{path} is {len(data) // 1024} KB (a pack may be {BUDGET_PACK // 1024})' for path, data in sorted(files.items()) if path.startswith('packs/') and len(data) > BUDGET_PACK]
    over += [f'{path} is {len(data) // 1024} KB (a picture may be {BUDGET_PREVIEW // 1024})' for path, data in sorted(files.items()) if path.startswith('previews/') and len(data) > BUDGET_PREVIEW]
    if over:
        raise Stop('heavier than the APK is given (run tools/xcore_store/shrink.py, or draw it lighter):\n  ' + '\n  '.join(over))
    return files


def report(before, after):
    ''
    if not before.get('themes'):
        return
    old = {t['id']: t for t in before['themes']}
    lines = []
    for t in after['themes']:
        o = old.get(t['id'])
        if o is None:
            lines.append(f'  new on the shelf: {t["id"]} ({t.get("price") or "free"})')
        elif (o.get('price') is None) != (t.get('price') is None):
            lines.append(f'  {t["id"]}: {"free" if o.get("price") is None else o["price"]} -> {"free" if t.get("price") is None else t["price"]}')
        elif o.get('price') != t.get('price'):
            lines.append(f'  {t["id"]}: {o.get("price")} -> {t.get("price")}')
    for i in old:
        if i not in {t['id'] for t in after['themes']}:
            lines.append(f'  off the shelf: {i}')
    if before.get('billing') != after.get('billing'):
        lines.append(f'  selling: {before.get("billing")} -> {after.get("billing")}')
    if [t['id'] for t in before['themes']] != [t['id'] for t in after['themes']]:
        lines.append('  the order changed')
    for key, name in (('groups', 'the rows'), ('picks', 'Our picks'), ('live', 'Live wallpapers'), ('hero', 'the window')):
        if before.get(key, []) != after.get(key, []):
            lines.append(f'  {name}: {", ".join(after.get(key, [])) or "(by the rules)"}')
    if lines:
        print('pricing / order since the last build:')
        for line in lines:
            print(line)


def existing():
    ''
    found = []
    for base, _, names in os.walk(OUT):
        for n in names:
            if not n.startswith('.'):
                found.append(os.path.relpath(os.path.join(base, n), OUT).replace(os.sep, '/'))
    return found


DIST = os.path.join(ROOT, 'xcore', 'build', 'store-dist')


def seed(files, per_group):
    ''
    catalog = json.loads(files['catalog.json'])
    first = list(catalog.get('picks', [])) + list(catalog.get('hero', []))
    seen = {}
    for t in catalog['themes']:
        g = t.get('group', '')
        seen[g] = seen.get(g, 0) + 1
        if seen[g] <= per_group:
            first.append(t['id'])
    keep = {'catalog.json'}
    for t in catalog['themes']:
        if t['id'] in first:
            if t.get('pack'):
                keep.add(t['pack']['path'])
            if t.get('previews'):
                keep.add(t['previews'][0])
    return {p: d for p, d in files.items() if p in keep}


def drawable(files):
    ''
    catalog = json.loads(files['catalog.json'])
    gone = set()
    for t in catalog['themes']:
        if t.get('pack') and t['pack'].get('minEngine', 1) > ENGINE:
            gone.add(t['pack']['path'])
            gone.update(t.get('previews', []))
    return {p: d for p, d in files.items() if p not in gone}


def keep(files, count):
    ''
    catalog = json.loads(files['catalog.json'])
    rows = {}
    for t in catalog['themes']:
        rows.setdefault(t.get('group', ''), []).append(t['id'])
    order = list(catalog.get('picks', [])) + list(catalog.get('hero', []))
    for i in range(max((len(r) for r in rows.values()), default=0)):
        order += [r[i] for r in rows.values() if i < len(r)]
    stored = {t['id']: t for t in catalog['themes'] if t.get('pack') and t['pack'].get('minEngine', 1) <= ENGINE}
    chosen = []
    for i in order:
        if i in stored and i not in chosen:
            chosen.append(i)
        if len(chosen) == count:
            break
    kept = {'catalog.json'}
    for i in chosen:
        kept.add(stored[i]['pack']['path'])
        kept.update(stored[i].get('previews', []))
    for t in catalog['themes']:
        if not t.get('pack'):
            kept.update(t.get('previews', []))
    print(f'keep: {", ".join(chosen)}')
    return {p: d for p, d in files.items() if p in kept}


def write_tree(root, files, check, sweep_all):
    ''
    changes = []
    for path, data in sorted(files.items()):
        target = os.path.join(root, path)
        if os.path.isfile(target):
            with open(target, 'rb') as f:
                if f.read() == data:
                    continue
        changes.append(f'write  {path} ({len(data)} bytes)')
        if not check:
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, 'wb') as f:
                f.write(data)
    if os.path.isdir(root):
        for base, _, names in os.walk(root):
            for n in names:
                path = os.path.relpath(os.path.join(base, n), root).replace(os.sep, '/')
                if path not in files and (sweep_all or path.startswith('packs/') or path.startswith('previews/')) and not n.startswith('.'):
                    changes.append(f'remove {path}')
                    if not check:
                        os.remove(os.path.join(root, path))
    return changes


def main():
    ''
    args = sys.argv[1:]
    check = '--check' in args
    dist_only = '--dist-only' in args
    per_group = None
    count = None
    if '--keep' in args:
        try:
            count = int(args[args.index('--keep') + 1])
        except (IndexError, ValueError):
            print('build_store: --keep takes a number of themes', file=sys.stderr)
            return 2
    if '--seed' in args:
        try:
            per_group = int(args[args.index('--seed') + 1])
        except (IndexError, ValueError):
            print('build_store: --seed takes a number of themes per row', file=sys.stderr)
            return 2
    try:
        everything = plan(dist_only)
    except Stop as e:
        print(f'build_store: {e}', file=sys.stderr)
        return 2
    dist_changes = write_tree(DIST, everything, check, sweep_all=True)
    if dist_only:
        print(f'upload folder {os.path.relpath(DIST, ROOT)}: {len(dist_changes)} change(s) (the APK\'s files left as they are)')
        return 1 if check and dist_changes else 0
    files = keep(everything, count) if count is not None else seed(everything, per_group) if per_group is not None else everything
    files = drawable(files)
    if per_group is not None or count is not None:
        print(f'seed: the APK carries {sum(1 for p in files if p.startswith("packs/"))} packs and {sum(1 for p in files if p.startswith("previews/"))} pictures, '
              f'{sum(len(d) for d in files.values()) // 1024} KB (the whole store is {sum(len(d) for d in everything.values()) // 1024} KB)')
    print(f'upload folder {os.path.relpath(DIST, ROOT)}: {len(dist_changes)} change(s)')
    listed = len(json.loads(files['catalog.json'])['themes'])
    each = sum(len(d) for d in files.values()) / max(1, listed)
    if each > BUDGET_A_THEME and '--no-budget' not in args:
        print(f'build_store: heavier than the APK is given: the APK is {each / 1024:.0f} KB a theme (it may be {BUDGET_A_THEME // 1024}); '
              f'keep fewer themes in it (--keep N) or draw them lighter', file=sys.stderr)
        return 2
    changes = write_tree(OUT, files, check, sweep_all=False)
    for line in changes:
        print(line)
    packs = sum(1 for p in files if p.startswith('packs/'))
    total = sum(len(d) for d in files.values())
    print(f'{"would change" if check and changes else "store"}: {packs} packs, {sum(1 for p in files if p.startswith("previews/"))} previews, '
          f'{total // 1024} KB; {len(changes)} change(s)')
    themes = len(json.loads(files['catalog.json'])['themes'])
    total = sum(len(d) for d in everything.values())
    print(f'  packs {sum(len(d) for p, d in files.items() if p.startswith("packs/")) // 1024} KB, pictures {sum(len(d) for p, d in files.items() if p.startswith("previews/")) // 1024} KB: '
          f'{total // 1024 // max(1, themes)} KB a theme over {themes} themes (the budget is {BUDGET_A_THEME // 1024})')
    return 1 if check and changes else 0


if __name__ == '__main__':
    sys.exit(main())
