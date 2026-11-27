"""Fetch small, pinned upstream metadata fixtures; never fetch game binaries.

Run manually to refresh. Tests use the committed snapshots without a network.
"""
import concurrent.futures, hashlib, json, pathlib, re, subprocess, urllib.request, urllib.parse, sys

ROOT = pathlib.Path(__file__).resolve().parents[1] / 'src/main/fixtures/adoption-upstream'
PROJECTS = [
    ('fabric-current', 'FabricMC/fabric-example-mod', 'HEAD'),
    ('fabric-120', 'FabricMC/fabric-example-mod', 'refs/heads/1.20'),
    ('quilt', 'QuiltMC/quilt-template-mod', 'HEAD'),
    ('neoforge-1211', 'NeoForgeMDKs/MDK-1.21.1-ModDevGradle', 'HEAD'),
    ('neoforge-1204', 'NeoForgeMDKs/MDK-1.20.4-NeoGradle', 'HEAD'),
    ('forge-1710', 'GTNewHorizons/ExampleMod1.7.10', 'HEAD'),
    ('forge-112', 'mezz/JustEnoughItems', 'refs/heads/1.12'),
    ('forge-116', 'VazkiiMods/Botania', 'refs/heads/1.16.x-forge'),
    ('architectury', 'architectury/architectury-api', 'refs/heads/1.20'),
    ('stonecutter-blueprint', 'zannagh/mc-blueprint', 'HEAD'),
    ('enigmatica6', 'EnigmaticaModpacks/Enigmatica6', 'HEAD'),
    ('enigmatica2', 'EnigmaticaModpacks/Enigmatica2', 'HEAD'),
    ('additive', 'skywardmc/additive', 'HEAD'),
    ('fabulously-optimized', 'Fabulously-Optimized/fabulously-optimized', 'HEAD'),
    ('tfcvoltworks', 'DonFlymoor/TFCVoltworks', 'HEAD'),
]

def fetch(url):
    req = urllib.request.Request(urllib.parse.quote(url, safe=':/?=&'), headers={'User-Agent': 'ModMind-adoption-fixtures', 'Accept': 'application/vnd.github+json'})
    with urllib.request.urlopen(req, timeout=40) as response:
        return response.read(32 * 1024 * 1024)

def project(spec):
    ident, repo, ref = spec
    try:
        previous = next((item for item in CACHED if item['id'] == ident and item['repository'] == repo and item.get('ref') == ref), None)
        if '--refresh' not in sys.argv and previous and previous.get('files') and all((ROOT / ident / f['path']).is_file() and hashlib.sha256((ROOT / ident / f['path']).read_bytes()).hexdigest() == f['sha256'] for f in previous['files']):
            return previous
        commit = subprocess.check_output(['git', 'ls-remote', 'https://github.com/' + repo + '.git', ref], timeout=50, text=True).split()[0]
        tree = json.loads(fetch(f'https://api.github.com/repos/{repo}/git/trees/{commit}?recursive=1'))
        if tree.get('truncated'): raise ValueError('truncated upstream tree')
        selected = []
        for item in tree['tree']:
            p = item['path']
            if item['type'] != 'blob' or item.get('size', 0) > 300_000: continue
            if re.search(r'(^|/)(gradle\.properties|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|libs\.versions\.toml|stonecutter\.gradle(\.kts)?|stonecutter\.properties\.toml|fabric\.mod\.json|quilt\.mod\.json|(neoforge\.)?mods\.toml|mcmod\.info|pack\.toml|manifest(-base)?\.json|modrinth\.index\.json|mmc-pack\.json|instance\.cfg|minecraftinstance\.json|LICENSE[^/]*|COPYING[^/]*)$', p, re.I):
                selected.append(p)
        source = next((i['path'] for i in tree['tree'] if i['type'] == 'blob' and i.get('size', 0) < 50_000 and re.search(r'(^|/)src/main/(java|kotlin)/.*\.(java|kt)$', i['path'])), None)
        if source: selected.append(source)
        if ident == 'additive':
            selected += ['versions/fabric/1.20.1/' + name for name in ['index.toml', 'mods/adaptive-tooltips.pw.toml', 'mods/animatica.pw.toml']]
        if ident.startswith('enigmatica'):
            selected += [i['path'] for i in tree['tree'] if i['type'] == 'blob' and 0 < i.get('size', 0) < 4000 and re.search(r'^(config|kubejs|scripts)/.*\.(json|toml|js|zs)$', i['path'])][:3]
        if len(selected) > 65: raise ValueError(f'too many metadata files: {len(selected)}')
        files = []
        directory = ROOT / ident
        for p in selected:
            data = fetch(f'https://raw.githubusercontent.com/{repo}/{commit}/{p}')
            target = directory / p
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            files.append({'path': p, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)})
        result = {'id': ident, 'repository': repo, 'ref': ref, 'commit': commit, 'url': f'https://github.com/{repo}/tree/{commit}', 'files': files}
        print(ident, commit[:12], len(files), flush=True)
        return result
    except Exception as error:
        print(ident, 'FAILED', str(error), flush=True)
        return {'id': ident, 'repository': repo, 'error': str(error)}

if __name__ == '__main__':
    ROOT.mkdir(parents=True, exist_ok=True)
    CACHED = json.loads((ROOT / 'provenance.json').read_text(encoding='utf-8')) if (ROOT / 'provenance.json').exists() else []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(project, PROJECTS))
    (ROOT / 'provenance.json').write_text(json.dumps(results, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
