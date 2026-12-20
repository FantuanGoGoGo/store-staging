''
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_store

CONFIG = os.path.join(build_store.SRC, 'publish.json')
LOG = os.path.join(build_store.SRC, 'publish.log')
CATALOG_CACHE = 'public, max-age=300'
FILE_CACHE = 'public, max-age=31536000, immutable'


class Target:
    ''

    def __init__(self, where):
        self.where = where.rstrip('/')
        self.kind = 's3' if where.startswith('s3://') else 'gs' if where.startswith('gs://') else 'dir'

    def read(self, path):
        if self.kind == 'dir':
            p = os.path.join(self.where, path)
            return open(p, 'rb').read() if os.path.isfile(p) else None
        cmd = ['aws', 's3', 'cp', f'{self.where}/{path}', '-'] if self.kind == 's3' else ['gcloud', 'storage', 'cat', f'{self.where}/{path}']
        r = subprocess.run(cmd, capture_output=True)
        return r.stdout if r.returncode == 0 else None

    def has(self, path):
        if self.kind == 'dir':
            return os.path.isfile(os.path.join(self.where, path))
        cmd = ['aws', 's3', 'ls', f'{self.where}/{path}'] if self.kind == 's3' else ['gcloud', 'storage', 'ls', f'{self.where}/{path}']
        return subprocess.run(cmd, capture_output=True).returncode == 0

    def write(self, path, data, cache):
        if self.kind == 'dir':
            p = os.path.join(self.where, path)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            tmp = p + '.tmp'
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, p)
            return
        with tempfile.NamedTemporaryFile(delete=False) as f:
            f.write(data)
            local = f.name
        try:
            kind = 'application/json' if path.endswith('.json') else 'application/zip' if path.endswith('.zip') else 'image/webp'
            if self.kind == 's3':
                cmd = ['aws', 's3', 'cp', local, f'{self.where}/{path}', '--cache-control', cache, '--content-type', kind]
            else:
                cmd = ['gcloud', 'storage', 'cp', local, f'{self.where}/{path}', f'--cache-control={cache}', f'--content-type={kind}']
            r = subprocess.run(cmd, capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f'publish: could not upload {path}: {r.stderr.strip()}')
        finally:
            os.remove(local)


def target(name):
    try:
        conf = json.load(open(CONFIG))
    except (OSError, ValueError):
        conf = {}
    where = (conf.get(name) or '').strip()
    if not where:
        raise SystemExit(f'publish: no "{name}" in {os.path.relpath(CONFIG, build_store.ROOT)} yet — where the store goes is still to be chosen')
    return Target(where)


def log(line, where=LOG):
    who = subprocess.run(['git', 'config', 'user.name'], capture_output=True, text=True).stdout.strip() or '?'
    import datetime
    with open(where, 'a') as f:
        f.write(f'{datetime.datetime.now().isoformat(timespec="seconds")}  {who}  {line}\n')


def sells_differently(before, after):
    ''
    old = {t['id']: t for t in before.get('themes', [])}
    lines = []
    for t in after['themes']:
        o = old.get(t['id'])
        if o is not None and o.get('price') != t.get('price'):
            lines.append(f'  {t["id"]}: {o.get("price") or "free"} -> {t.get("price") or "free"}')
    if before.get('billing') != after.get('billing') and before:
        lines.append(f'  selling: {before.get("billing")} -> {after.get("billing")}')
    if (before.get('bundle') or {}).get('price') != (after.get('bundle') or {}).get('price') and before:
        lines.append(f'  everything pack: {(before.get("bundle") or {}).get("price")} -> {(after.get("bundle") or {}).get("price")}')
    return lines


def main():
    args = sys.argv[1:]
    if not args or args[0] not in ('staging', 'prod'):
        print(__doc__)
        return 2
    name = args[0]
    dry = '--dry-run' in args
    yes = '--yes' in args
    to = args[args.index('--to') + 1] if '--to' in args else None
    place = Target(os.path.abspath(os.path.expanduser(to))) if to else target(name)
    live_bytes = place.read('catalog.json')
    live = json.loads(live_bytes) if live_bytes else {}

    if '--rollback' in args:
        rev = args[args.index('--rollback') + 1]
        old = place.read(f'history/catalog-{rev}.json')
        if old is None:
            raise SystemExit(f'publish: {name} has no history/catalog-{rev}.json')
        catalog = json.loads(old)
        missing = [p for t in catalog['themes'] for p in [t[key]['path'] for key in ('pack', 'artworkPack') if t.get(key)] + t.get('previews', []) + t.get('appkitPreviews', []) if not place.has(p)]
        if missing:
            raise SystemExit(f'publish: revision {rev} names files {name} no longer has: {", ".join(missing[:5])}')
        catalog['revision'] = max(catalog['revision'], live.get('revision', 0)) + 1
        files = {}
        print(f'rollback: revision {rev} published again as {catalog["revision"]}')
    else:
        if subprocess.run([sys.executable, os.path.join(HERE, 'build_store.py'), '--dist-only']).returncode != 0:
            return 2
        files = {}
        for base, _, names in os.walk(build_store.DIST):
            for n in names:
                p = os.path.relpath(os.path.join(base, n), build_store.DIST).replace(os.sep, '/')
                files[p] = open(os.path.join(base, n), 'rb').read()
        catalog = json.loads(files.pop('catalog.json'))
        same = {k: v for k, v in live.items() if k != 'revision'} == {k: v for k, v in catalog.items() if k != 'revision'}
        catalog['revision'] = max(catalog['revision'], live.get('revision', 0) + (0 if same else 1))

    selling = sells_differently(live, catalog)
    if selling:
        print(f'this changes what is sold on {name}:')
        print('\n'.join(selling))
        if name == 'prod' and not yes and not dry:
            if input('type "publish" to go on: ').strip() != 'publish':
                print('nothing published')
                return 1

    new = [p for p in sorted(files) if not place.has(p)]
    print(f'{name}: {len(new)} new file(s) of {len(files)}; catalogue revision {live.get("revision", "-")} -> {catalog["revision"]}')
    if dry:
        return 0
    for p in new:
        place.write(p, files[p], FILE_CACHE)
    data = (json.dumps(catalog, indent=2, ensure_ascii=False) + '\n').encode('utf-8')
    place.write(f'history/catalog-{catalog["revision"]}.json', data, CATALOG_CACHE)
    place.write('catalog.json', data, CATALOG_CACHE)
    log(f'{name} revision {catalog["revision"]}' + (f' (rollback of {args[args.index("--rollback") + 1]})' if '--rollback' in args else '') + (f'; {len(selling)} sale change(s)' if selling else ''),
        os.path.join(os.path.dirname(place.where), 'publish.log') if to else LOG)
    print(f'published: {name} revision {catalog["revision"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
