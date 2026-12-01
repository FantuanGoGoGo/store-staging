''
import json
import os
import re
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
RULES = os.path.join(ROOT, 'xcore', 'store-src', 'search.json')
CASES = os.path.join(ROOT, 'xcore', 'src', 'test', 'resources', 'store', 'search-cases.json')
KEY = re.compile(r'[a-z][a-z0-9]{1,23}')
STOP = {'the', 'a', 'an', 'and', 'of', 'theme', 'themes', 'wallpaper', 'wallpapers', 'style', 'styles', 'for', 'with', 'in', 'my'}
MAX_TOKENS = 6
TAG, TITLE, STATE, TAG_PREFIX, TITLE_PREFIX, GROUP, TAGLINE = 12, 10, 10, 8, 7, 5, 3


class Problem(Exception):
    pass



def norm(s):
    ''
    s = unicodedata.normalize('NFD', str(s).lower())
    s = ''.join(c for c in s if not unicodedata.combining(c))
    s = s.replace('&', ' and ').replace("'", '').replace('’', '')
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def tokens(query):
    return [t for t in norm(query).split() if t not in STOP][:MAX_TOKENS]


def variants(t):
    ''
    out = [t]
    if len(t) > 4 and t.endswith('ies'):
        out.append(t[:-3] + 'y')
    if len(t) > 4 and t.endswith('es'):
        out.append(t[:-2])
    if len(t) > 3 and t.endswith('s') and not t.endswith('ss'):
        out.append(t[:-1])
    return list(dict.fromkeys(out))



def load(path=RULES):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def check(rules, theme_ids=None, groups=None):
    ''
    words = rules.get('words')
    if not isinstance(words, dict) or not words:
        raise Problem('search.json: no "words"')
    seen_words = {}
    for k, v in words.items():
        if not KEY.fullmatch(k):
            raise Problem(f'search.json words: "{k}" — a keyword is lower-case letters and digits, 2-24')
        if not isinstance(v, dict) or not isinstance(v.get('label'), str) or not 0 < len(v['label']) <= 24:
            raise Problem(f'search.json words["{k}"]: a "label" of 24 characters at most')
        for a in v.get('also', []):
            n = norm(a)
            if not n or ' ' in n or len(n) > 24:
                raise Problem(f'search.json words["{k}"].also: "{a}" — one word each, 24 characters at most')
            seen_words.setdefault(n, set()).add(k)
        for p in v.get('in', []):
            if p not in words:
                raise Problem(f'search.json words["{k}"].in: no keyword "{p}"')
    for k in words:
        path, todo = set(), [k]
        while todo:
            x = todo.pop()
            for p in words[x].get('in', []):
                if p == k:
                    raise Problem(f'search.json words["{k}"]: it is inside itself (through "in")')
                if p not in path:
                    path.add(p)
                    todo.append(p)
    for g, ks in rules.get('groups', {}).items():
        for t in ks:
            if t not in words:
                raise Problem(f'search.json groups["{g}"]: no keyword "{t}"')
        if groups is not None and g not in groups:
            raise Problem(f'search.json groups: no group "{g}" in the catalogue')
    for flag, t in rules.get('auto', {}).items():
        if flag not in ('dark', 'moving', 'free'):
            raise Problem(f'search.json auto: "{flag}" — dark, moving or free')
        if t not in words:
            raise Problem(f'search.json auto["{flag}"]: no keyword "{t}"')
    for t in rules.get('suggest', []):
        if t not in words:
            raise Problem(f'search.json suggest: no keyword "{t}"')
    if not 0 < len(rules.get('suggest', [])) <= 20:
        raise Problem('search.json suggest: 1-20 keywords')
    themes = rules.get('themes', {})
    for tid, ks in themes.items():
        bad = [t for t in ks if t not in words]
        if bad:
            raise Problem(f'search.json themes["{tid}"]: no keyword {", ".join(bad)} (add it to "words" first)')
        if len(ks) != len(set(ks)):
            raise Problem(f'search.json themes["{tid}"]: a keyword twice')
    if theme_ids is not None:
        missing = [t for t in theme_ids if not themes.get(t)]
        if missing:
            raise Problem(f'search.json themes: give {", ".join(missing)} keywords (docs/xcore/theme-search.md)')
        stale = [t for t in themes if t not in set(theme_ids)]
        if stale:
            raise Problem(f'search.json themes: {", ".join(stale)} is not in the catalogue')


def ancestors(rules, key):
    out, todo = [], [key]
    while todo:
        for p in rules['words'][todo.pop()].get('in', []):
            if p not in out:
                out.append(p)
                todo.append(p)
    return out


def expand(rules, theme):
    ''
    own = list(rules.get('themes', {}).get(theme['id'], []))
    own += rules.get('groups', {}).get(theme.get('group', ''), [])
    auto = rules.get('auto', {})
    if theme.get('dark') and 'dark' in auto:
        own.append(auto['dark'])
    if theme.get('moving') and 'moving' in auto:
        own.append(auto['moving'])
    if theme.get('price') is None and 'free' in auto:
        own.append(auto['free'])
    out = list(dict.fromkeys(own))
    for k in list(out):
        for p in ancestors(rules, k):
            if p not in out:
                out.append(p)
    return out


def catalogue_block(rules):
    ''
    return {'words': {k: {'label': v['label'], **({'also': v['also']} if v.get('also') else {})} for k, v in rules['words'].items()},
            'suggest': list(rules['suggest'])}



def index(block):
    ''
    idx = {}
    for k, v in block['words'].items():
        for w in [k] + list(v.get('also', [])):
            idx.setdefault(norm(w), set()).add(k)
    return idx


def find(catalog, query, order=None):
    ''
    toks = tokens(query)
    if not toks:
        return []
    idx = index(catalog.get('search', {'words': {}}))
    themes = catalog['themes'] if order is None else [t for i in order for t in catalog['themes'] if t['id'] == i]
    plan = []
    for t in toks:
        vs = variants(t)
        exact = set().union(*[idx.get(v, set()) for v in vs])
        prefix = set().union(*[ks for w, ks in idx.items() if w.startswith(t) and w != t]) if len(t) >= 3 and not exact else set()
        plan.append((t, vs, exact, prefix))
    scored = []
    for pos, th in enumerate(themes):
        tags = set(th.get('tags', []))
        title = norm(th.get('title', '')).split()
        group = norm(th.get('group', '')).split()
        tagline = {w for w in norm(th.get('tagline', '')).split() if len(w) >= 3}
        state = (th.get('state') or '').lower()
        each = []
        for t, vs, exact, prefix in plan:
            s = 0
            if tags & exact:
                s = TAG
            elif tags & prefix:
                s = TAG_PREFIX
            if any(v in title for v in vs):
                s = max(s, TITLE)
            elif len(t) >= 2 and any(w.startswith(t) for w in title):
                s = max(s, TITLE_PREFIX)
            if len(t) == 2 and t == state:
                s = max(s, STATE)
            if any(v in group for v in vs):
                s = max(s, GROUP)
            if len(t) >= 3 and any(v in tagline for v in vs):
                s = max(s, TAGLINE)
            each.append(s)
        scored.append((th, each, pos))
    folded = set(catalog.get('folded', []))
    hits = [(sum(e), pos, th) for th, e, pos in scored if all(s > 0 for s in e)]
    if not hits and len(toks) > 1:
        hits = [(sum(e), pos, th) for th, e, pos in scored if any(s > 0 for s in e)]
    return [th['id'] for _, _, th in sorted(hits, key=lambda h: (-h[0], 1 if h[2].get('group') in folded else 0, h[1]))]



QUERIES = ['cute', 'animals', 'cat', 'kitty', 'dogs', 'city', 'architecture', 'nature', 'space', 'dark', 'night', 'cozy', 'funny', 'retro', 'vintage',
           'minimal', 'colorful', 'holiday', 'xmas', 'spooky', 'sports', 'hoops', 'art', 'beach', 'ocean', 'desert', 'mountains', 'flowers', 'winter',
           'coffee', 'books', 'music', 'cars', 'travel', 'blue', 'pink', 'texas', 'tx', 'new york', 'cute cat', 'dark city', 'anim', 'citi', 'cities',
           'valentine\'s', 'dia de los muertos', 'free', 'live', 'handmade', 'zzz', 'cute zzz', 'the', 'lighthouse', 'western', 'scifi', 'games']


def built():
    ''
    path = os.path.join(ROOT, 'xcore', 'build', 'store-dist', 'catalog.json')
    if not os.path.isfile(path):
        raise SystemExit('search_rules: no built catalogue yet: run python3 tools/xcore_store/build_store.py --dist-only')
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def main():
    args = sys.argv[1:]
    if '--check' in args:
        rules = load()
        src = json.load(open(os.path.join(ROOT, 'xcore', 'store-src', 'catalog.src.json'), encoding='utf-8'))
        check(rules, [t['id'] for t in src['themes']], {t['group'] for t in src['themes']})
        few = [(t['id'], len(rules['themes'][t['id']])) for t in src['themes'] if len(rules['themes'][t['id']]) < 2]
        print(f'search.json: {len(rules["words"])} keywords, {len(rules["themes"])} themes' + (f'; one keyword only: {", ".join(i for i, _ in few)}' if few else ''))
        return 0
    if '--theme' in args:
        c = built()
        tid = args[args.index('--theme') + 1]
        t = next((t for t in c['themes'] if t['id'] == tid), None)
        if t is None:
            raise SystemExit(f'search_rules: no theme "{tid}"')
        print(f'{tid} ({t["title"]}): {", ".join(t.get("tags", []))}')
        return 0
    if '--fixtures' in args:
        c = built()
        keep = ('id', 'title', 'tagline', 'group', 'state', 'tags')
        cat = {'format': 1, 'revision': 1, 'folded': c.get('folded', []), 'search': c['search'], 'themes': [{k: t[k] for k in keep if k in t} for t in c['themes']]}
        cases = [{'q': q, 'ids': find(c, q)} for q in QUERIES]
        os.makedirs(os.path.dirname(CASES), exist_ok=True)
        with open(CASES, 'w', encoding='utf-8') as f:
            json.dump({'_doc': 'Written by tools/xcore_store/search_rules.py --fixtures: what the rules find; StoreSearchTest holds the phone to it.',
                       'catalog': cat, 'cases': cases}, f, ensure_ascii=False, indent=1)
            f.write('\n')
        print(f'search: {len(cases)} cases -> {os.path.relpath(CASES, ROOT)}')
        return 0
    if not args:
        print(__doc__)
        return 0
    c = built()
    q = ' '.join(args)
    ids = find(c, q)
    titles = {t['id']: t['title'] for t in c['themes']}
    print(f'"{q}": {len(ids)} theme(s)')
    for i in ids:
        print(f'  {titles[i]} ({i})')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Problem as e:
        print(e)
        sys.exit(1)
