''
import datetime
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
CASES = os.path.join(ROOT, 'xcore', 'src', 'test', 'resources', 'store', 'front-cases.json')

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_store import ENGINE
FORMAT = 1
MAX_THEMES = 200
BUILT_IN = ('glass', 'oneui', 'pixel', 'sketch', 'brutal', 'eink', 'inkwash', 'clay', 'papercut', 'neon', 'terminal', 'porch', 'davinci')
THEME_ID = re.compile(r'[a-z][a-z0-9_]{1,31}')
BIG = sys.maxsize


def safe_path(path):
    ''
    return (isinstance(path, str) and 0 < len(path) <= 160 and not path.startswith('/') and '..' not in path and '\\' not in path
            and '//' not in path and all(c.isalnum() or c in '._-/' for c in path))


def _text(o, key, most):
    ''
    v = o.get(key)
    if v is None:
        return None
    v = str(v).strip()[:most]
    return v or None


def _strings(o, key, most, length):
    ''
    a = o.get(key)
    if not isinstance(a, list):
        return []
    out = []
    for s in a[:most]:
        s = str(s).strip() if s is not None else ''
        if s and len(s) <= length:
            out.append(s)
    return out


def _date(s):
    try:
        return datetime.date.fromisoformat(s) if isinstance(s, str) else None
    except ValueError:
        return None


def _instant(o, key):
    s = o.get(key)
    if not s:
        return None
    return int(datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp() * 1000)


def today_of(now):
    ''
    return datetime.datetime.fromtimestamp(now / 1000, datetime.timezone.utc).date()


def noon(day):
    ''
    return int(datetime.datetime(day.year, day.month, day.day, 12, tzinfo=datetime.timezone.utc).timestamp() * 1000)


class Holiday:
    ''

    def __init__(self, month_day, dates, lead, tail):
        self.month_day, self.dates, self.lead, self.tail = month_day, dates, lead, tail

    def _at_year(self, year):
        m, d = self.month_day
        try:
            return datetime.date(year, m, d)
        except ValueError:
            return datetime.date(year, m, 28)

    def next(self, today):
        days = [self._at_year(today.year + k) for k in (-1, 0, 1)] if self.month_day else self.dates
        for day in sorted(days):
            if not today > day + datetime.timedelta(days=self.tail):
                return day
        return None

    def in_season(self, today):
        n = self.next(today)
        return n is not None and not today < n - datetime.timedelta(days=self.lead)

    def days_to(self, today):
        n = self.next(today)
        return None if n is None else max(0, (n - today).days)

    @staticmethod
    def parse(o):
        if not isinstance(o, dict):
            return None
        try:
            day = o.get('day') or None
            md = None
            if day:
                m = re.fullmatch(r'(\d\d)-(\d\d)', day)
                if not m:
                    return None
                md = (int(m.group(1)), int(m.group(2)))
                datetime.date(2000, *md)
            days = [datetime.date.fromisoformat(x) for x in (o.get('days') or [])[:40]]
            if md is None and not days:
                return None
            return Holiday(md, days, min(max(int(o.get('lead', 21)), 0), 60), min(max(int(o.get('tail', 0)), 0), 60))
        except (ValueError, TypeError):
            return None


class Entry:
    ''

    def __init__(self, o, new_days, new_since):
        self.id = o['id']
        if not (isinstance(self.id, str) and THEME_ID.fullmatch(self.id)):
            raise ValueError('id')
        pack = o.get('pack')
        if pack is not None:
            if not safe_path(pack['path']):
                raise ValueError('pack.path')
            sha = str(pack['sha256']).lower()
            if not (len(sha) == 64 and all(c in '0123456789abcdef' for c in sha)):
                raise ValueError('pack.sha256')
            if self.id in BUILT_IN:
                raise ValueError('pack for a built-in id')
            self.min_engine = int(pack.get('minEngine', 1))
        self.has_pack = pack is not None
        self.title = _text(o, 'title', 24)
        if self.title is None:
            raise ValueError('title')
        self.tagline = _text(o, 'tagline', 120) or ''
        self.group = _text(o, 'group', 24) or ''
        self.price = _text(o, 'price', 16)
        self.pinned = bool(o.get('pinned', False))
        self.hot = bool(o.get('hot', False))
        self.badge = _text(o, 'badge', 12)
        self.start = _instant(o, 'from')
        self.until = _instant(o, 'until')
        self.holiday = Holiday.parse(o.get('holiday'))
        st = str(o.get('state') or '').strip().upper()
        self.state = st if len(st) == 2 and st.isalpha() and st.isascii() else None
        self.moving = _text(o, 'moving', 60)
        self.previews = [p for p in (o.get('previews') or [])[:6] if isinstance(p, str) and safe_path(p)]
        self.added = _date(o.get('added'))
        self.new_until = self.added + datetime.timedelta(days=new_days) if self.added and new_days > 0 and (new_since is None or self.added > new_since) else None

    @property
    def paid(self):
        return self.price is not None

    @property
    def drawable(self):
        return self.min_engine <= ENGINE if self.has_pack else self.id in BUILT_IN

    def on(self, now):
        return (self.start is None or now >= self.start) and (self.until is None or now < self.until)

    def in_season(self, now):
        return self.holiday is not None and self.holiday.in_season(today_of(now))

    def is_new(self, now):
        return self.new_until is not None and not today_of(now) > self.new_until

    def badge_at(self, now):
        today = today_of(now)
        own = self.badge or ('New' if self.new_until is not None and not today > self.new_until else None)
        h = self.holiday
        if h is None or not h.in_season(today):
            return own
        n = h.days_to(today)
        if n is None:
            return own
        return 'Now' if n == 0 else 'Tomorrow' if n == 1 else f'In {n} days'


class Home:
    ''

    def __init__(self, state=None, near=()):
        self.state, self.near = state, set(near)


class Catalog:
    ''

    def __init__(self, o):
        if int(o.get('format', 1)) > FORMAT:
            raise ValueError('a newer format')
        new_days = min(max(int(o.get('newDays', 0)), 0), 90)
        new_since = _date(o.get('newSince'))
        seen, themes = set(), []
        for t in (o.get('themes') or [])[:MAX_THEMES]:
            try:
                e = Entry(t, new_days, new_since)
            except (KeyError, ValueError, TypeError):
                continue
            if e.id not in seen:
                seen.add(e.id)
                themes.append(e)
        if not themes:
            raise ValueError('no themes')
        self.themes = themes
        self.groups = _strings(o, 'groups', 40, 24)
        self.picks = _strings(o, 'picks', 60, 32)
        self.live = _strings(o, 'live', 60, 32)
        self.hero = _strings(o, 'hero', 12, 32)
        self.folded = set(_strings(o, 'folded', 10, 24))
        sp = o.get('spotlight')
        self.spotlight = None
        if isinstance(sp, dict) and _text(sp, 'theme', 32):
            self.spotlight = {'theme': _text(sp, 'theme', 32), 'title': _text(sp, 'title', 40) or '', 'text': _text(sp, 'text', 80) or '',
                              'from': _instant(sp, 'from'), 'until': _instant(sp, 'until')}
        a = o.get('auto') or {}
        self.holiday_in_season = a.get('holidayInSeason', True) is not False
        self.user_state = a.get('userState', True) is not False
        self.free_first = a.get('freeFirst', True) is not False

    def entry(self, theme_id):
        return next((t for t in self.themes if t.id == theme_id), None)

    def shelf(self, now, home=None):
        ''
        home = home or Home()
        on = [t for t in self.themes if t.drawable and t.on(now)]
        today = today_of(now)
        mine = [t for t in on if not t.pinned and t.state is not None and t.state == home.state] if self.user_state else []
        mine_ids = {t.id for t in mine}
        season = [t for t in on if not t.pinned and t.id not in mine_ids and t.holiday is not None and t.holiday.in_season(today)] if self.holiday_in_season else []
        season = sorted(season, key=lambda t: _or_big(t.holiday.days_to(today)))
        front = [t for t in on if t.pinned] + mine + season
        front_ids = {t.id for t in front}
        rest = [t for t in on if t.id not in front_ids and not t.hot]
        coming = [t for t in rest if t.holiday is not None]
        if self.holiday_in_season:
            coming = sorted(coming, key=lambda t: _or_big(t.holiday.days_to(today)))
        states = [t for t in rest if t.holiday is None and t.state is not None]
        if self.user_state:
            states = sorted(states, key=lambda t: 0 if t.state in home.near else 1)
        hot = sorted([t for t in on if t.hot and t.id not in front_ids], key=lambda t: self.picks.index(t.id) if t.id in self.picks else BIG)
        coming, states = iter(coming), iter(states)
        out = front + hot
        for t in rest:
            out.append(next(coming) if t.holiday is not None else next(states) if t.state is not None else t)
        return out

    def spotlight_at(self, now, home=None):
        ''
        home = home or Home()
        sp = self.spotlight
        if sp and (sp['from'] is None or now >= sp['from']) and (sp['until'] is None or now < sp['until']):
            e = self.entry(sp['theme'])
            if e is not None and e.drawable and e.on(now):
                return (sp['theme'], sp['title'], sp['text'])
        e = next((t for t in self.shelf(now) if t.in_season(now)), None)
        if e is not None:
            here = e.holiday is not None and e.holiday.days_to(today_of(now)) == 0
            return (e.id, f'{e.title} is here' if here else f'{e.title} is coming', e.tagline)
        if home.state is not None:
            e = next((t for t in self.shelf(now) if t.state == home.state), None)
            if e is not None:
                return (e.id, f'A theme for {e.title}', e.tagline)
        return None

    def front(self, now, home=None, on=None, pictured=lambda t: bool(t.previews)):
        ''
        home = home or Home()
        shelf = self.shelf(now, home)
        present = {t.group for t in shelf if t.group}
        groups_seen = []
        for t in self.themes:
            if t.group in present and t.group not in groups_seen:
                groups_seen.append(t.group)
        selling = [g for g in groups_seen if any(t.group == g and t.paid for t in shelf)]
        free = [g for g in groups_seen if g not in selling]
        if not self.groups:
            order = selling + free
        else:
            order = [g for g in self.groups if g in present] + [g for g in selling + free if g not in self.groups]
        moving = [t for t in shelf if t.moving is not None]
        if not self.live:
            live = sorted(moving, key=lambda t: 0 if not t.paid else 1)
        else:
            live = sorted(moving, key=lambda t: self.live.index(t.id) if t.id in self.live else BIG)
        mine = home.state

        def rank(t):
            if self.user_state and mine is not None and t.state == mine:
                return 0
            if self.holiday_in_season and t.in_season(now):
                return 1
            if self.free_first and not t.paid:
                return 2
            return 3
        by_group = {}
        for t in shelf:
            by_group.setdefault(t.group, []).append(t)
        by_group = {g: sorted(row, key=rank) for g, row in by_group.items()}
        ruled, ruled_ids = [], set()

        def add(pred):
            for t in shelf:
                if t.id not in ruled_ids and pred(t):
                    ruled_ids.add(t.id)
                    ruled.append(t)
        add(lambda t: t.pinned)
        if mine is not None:
            add(lambda t: t.state == mine)
        add(lambda t: t.in_season(now))
        add(lambda t: t.hot)
        add(lambda t: t.badge_at(now) is not None)
        by_id = {t.id: t for t in shelf}
        hand = [by_id[i] for i in self.hero if i in by_id]
        hand = [t for t in hand if pictured(t) and t.id != on]
        window, seen = [], set()
        for t in hand + [t for t in ruled if t.paid and pictured(t) and t.id != on]:
            if t.id not in seen:
                seen.add(t.id)
                window.append(t)
        folded = {g: next((t for t in by_group.get(g, []) if self.user_state and mine is not None and t.state == mine), None) for g in order if g in self.folded}
        return {'window': window[:5], 'picks': [t for t in shelf if t.hot], 'live': live, 'rows': [(g, by_group.get(g, [])) for g in order], 'folded': folded,
                'shelf': shelf}


ALL, HOT, LIVE, FREE = 'All', 'Hot', 'Live', 'Free'


def tabs(front, open_=None):
    ''
    folded = front['folded']
    return ([ALL] + ([open_] if open_ is not None and open_ in folded else []) + ([HOT] if front['picks'] else [])
            + ([LIVE] if front['live'] else []) + [g for g, _ in front['rows'] if g not in folded] + [FREE])


def tab(front, name):
    ''
    if name == ALL:
        return []
    if name == HOT:
        return front['picks']
    if name == LIVE:
        return front['live']
    if name == FREE:
        return [t for t in front['shelf'] if not t.paid and t.group not in front['folded']]
    return next((row for g, row in front['rows'] if g == name), [])


def _or_big(n):
    return BIG if n is None else n


def answer(catalog, now, home, on):
    ''
    f = catalog.front(now, home, on)
    shelf = catalog.shelf(now, home)
    return {
        'shelf': [t.id for t in shelf],
        'window': [t.id for t in f['window']],
        'picks': [t.id for t in f['picks']],
        'live': [t.id for t in f['live']],
        'rows': [[g, [t.id for t in row]] for g, row in f['rows']],
        'folded': {g: (t.id if t is not None else None) for g, t in f['folded'].items()},
        'badges': {t.id: t.badge_at(now) for t in shelf if t.badge_at(now) is not None},
        'tabs': tabs(f),
        'opened': {g: tabs(f, g) for g in f['folded']},
        'tab': {name: [t.id for t in tab(f, name)] for name in tabs(f) + list(f['folded']) if name != ALL},
        'spotlight': list(catalog.spotlight_at(now, home)) if catalog.spotlight_at(now, home) else None,
    }



def _slim(catalog):
    ''
    keep = ('id', 'title', 'tagline', 'group', 'price', 'pinned', 'hot', 'badge', 'from', 'until', 'holiday', 'state', 'moving', 'added', 'previews')
    out = {k: v for k, v in catalog.items() if k in ('format', 'revision', 'groups', 'picks', 'live', 'hero', 'auto', 'newDays', 'newSince', 'folded', 'spotlight')}
    themes = []
    for t in catalog['themes']:
        o = {k: t[k] for k in keep if k in t}
        if o.get('previews'):
            o['previews'] = o['previews'][:1]
        if t.get('pack'):
            o['pack'] = {k: t['pack'][k] for k in ('path', 'sha256', 'version', 'minEngine')}
        themes.append(o)
    out['themes'] = themes
    return out


def _cases(base):
    ''
    ids = [t['id'] for t in base['themes']]
    states = [t for t in base['themes'] if t.get('state')]
    tx = next((t['state'] for t in states if t['state'] == 'TX'), states[0]['state'] if states else None)
    picks = list(base.get('picks', []))
    days = ['2026-01-02', '2026-02-10', '2026-03-14', '2026-04-01', '2026-05-04', '2026-07-01', '2026-10-20', '2026-10-31',
            '2026-11-27', '2026-12-20', '2026-12-25', '2026-12-31']
    homes = [{}, {'state': tx}, {'near': ['CA', 'OR', 'WA', 'NV']}, {'state': 'AZ', 'near': ['AZ', 'UT', 'NM']}]
    patches = [
        {},
        {'auto': {'holidayInSeason': False, 'userState': True, 'freeFirst': True}},
        {'auto': {'holidayInSeason': True, 'userState': False, 'freeFirst': True}},
        {'auto': {'holidayInSeason': True, 'userState': True, 'freeFirst': False}},
        {'auto': {'holidayInSeason': False, 'userState': False, 'freeFirst': False}},
        {'picks': list(reversed(picks))},
        {'picks': picks[:3] + ['nonesuch']},
        {'live': []},
        {'groups': []},
        {'groups': list(reversed(base.get('groups', [])))},
        {'hero': ['christmas', 'glass', 'nonesuch'] if 'christmas' in ids else ['glass']},
        {'newDays': 0},
        {'folded': []},
        {'folded': ['50 States', 'Holidays', 'nonesuch']},
        {'spotlight': {'theme': 'christmas' if 'christmas' in ids else ids[0], 'title': 'Snow is on its way', 'text': 'A month of it, from the first.',
                       'from': '2026-12-01T00:00:00Z', 'until': '2026-12-26T00:00:00Z'}},
        {'spotlight': {'theme': 'nonesuch', 'title': 'Nothing', 'text': ''}},
    ]
    out = []
    n = 0
    for i, day in enumerate(days):
        for j, home in enumerate(homes):
            patch = patches[(i * len(homes) + j) % len(patches)]
            on = [None, 'starry', 'glass', 'darkdeco'][(i + j) % 4]
            out.append({'name': f'case {n}', 'now': noon(datetime.date.fromisoformat(day)), 'day': day, 'home': home, 'on': on, 'patch': patch})
            n += 1
    for patch in patches:
        out.append({'name': f'case {n}', 'now': noon(datetime.date(2026, 11, 27)), 'day': '2026-11-27', 'home': {}, 'on': None, 'patch': patch})
        n += 1
    for day in ('2026-12-20', '2026-12-31'):
        out.append({'name': f'case {n}', 'now': noon(datetime.date.fromisoformat(day)), 'day': day, 'home': {'state': tx} if tx else {}, 'on': None,
                    'patch': next(p for p in patches if p.get('spotlight', {}).get('from'))})
        n += 1
    return out


def _run(base, case):
    o = dict(base)
    o.update(case['patch'])
    home = Home(case['home'].get('state'), case['home'].get('near', []))
    return answer(Catalog(o), case['now'], home, case['on'])


def built_catalog():
    path = os.path.join(ROOT, 'xcore', 'build', 'store-dist', 'catalog.json')
    if not os.path.isfile(path):
        raise SystemExit('shelf: no xcore/build/store-dist/catalog.json yet (run tools/xcore_store/build_store.py --dist-only)')
    return json.load(open(path))


def write_fixtures(again=False):
    base = json.load(open(CASES))['catalog'] if again else _slim(built_catalog())
    cases = _cases(base)
    for c in cases:
        c['expect'] = _run(base, c)
    os.makedirs(os.path.dirname(CASES), exist_ok=True)
    with open(CASES, 'w') as f:
        json.dump({'_doc': 'Written by tools/xcore_store/shelf.py --fixtures; read by CatalogFrontTest. Do not edit by hand.',
                   'catalog': base, 'cases': cases}, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print(f'shelf: {len(cases)} cases -> {os.path.relpath(CASES, ROOT)}')


def check_fixtures():
    data = json.load(open(CASES))
    bad = 0
    for c in data['cases']:
        got = _run(data['catalog'], c)
        if got != c['expect']:
            bad += 1
            for k in c['expect']:
                if got.get(k) != c['expect'][k]:
                    print(f'{c["name"]} ({c["day"]}, home {c["home"]}, patch {list(c["patch"])}): {k} differs\n  want {c["expect"][k]}\n  got  {got.get(k)}')
    print(f'shelf: {len(data["cases"]) - bad} of {len(data["cases"])} cases agree')
    return 1 if bad else 0


if __name__ == '__main__':
    if '--fixtures' in sys.argv:
        write_fixtures(again='--again' in sys.argv)
    elif '--check' in sys.argv:
        sys.exit(check_fixtures())
    else:
        print(__doc__)
