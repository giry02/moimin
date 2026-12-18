"""Check a native APK and its account settings without installing it."""
import argparse
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit
import zipfile

variants = {
    'default': ('kr.moimin.android.nativeapp', 11, '1.1.10'),
    'local-qa': ('kr.moimin.android.localqa', 11, '1.1.10'),
    'local-account': ('kr.moimin.android.localaccount', 11, '1.1.10'),
    'account': ('kr.moimin.android.account', 11, '1.1.10'),
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('apk', type=Path, nargs='?', default=Path(__file__).parent / 'build' / '스팟인모임-네이티브-1.1.10.apk')
parser.add_argument('--variant', choices=variants, default='default')
parser.add_argument('--aapt2', type=Path, help='also check the Android manifest using build-tools/aapt2')
args = parser.parse_args()
loopback = args.variant in ('local-qa', 'local-account')
account_only = args.variant in ('account', 'local-account')

with zipfile.ZipFile(args.apk) as package:
    names = package.namelist()
    assert not [name for name in names if name.lower().endswith(('.js', '.mjs', '.wasm', '.html', '.css'))]
    assert 'assets/review.json' not in names
    assert ('res/xml/loopback.xml' in names) == loopback
    settings = json.loads(package.read('assets/public-config.json'))
    assert set(settings).issubset({'apiOrigin', 'accountOnly'} if account_only else {'apiOrigin'})
    if account_only:
        assert settings.get('accountOnly') is True
        seed = json.loads(package.read('assets/seed.json'))
        assert seed['viewerId'] == 'guest'
        for field in ('groups', 'activities', 'members', 'messages', 'posts', 'notices', 'media'):
            assert seed[field] == []
        assert seed['places']
    origin = settings.get('apiOrigin', '')
    if loopback:
        assert re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', origin)
        assert 1 <= urlsplit(origin).port <= 65535
    elif origin or account_only:
        assert re.fullmatch(r'https://[^/?#@\\\s]+', origin)
        host = urlsplit(origin).hostname
        assert host and not re.search(r'(?:^|\.)supabase\.(?:co|in)\.?$', host, re.IGNORECASE)
    dex = package.read('classes.dex')
    assert b'Landroid/webkit/' not in dex and b'WebView' not in dex
    for klass in ('NativeAccount', 'SharedRooms', 'NativeSettlement', 'NativeRouteMap'):
        assert ('Lkr/moimin/android/' + klass + ';').encode('ascii') in dex
    for name in names:
        if name.endswith(('.json', '.dex', '.xml')):
            data = package.read(name).lower()
            for token in (b'.supabase.co', b'.supabase.in', b'vite_supabase', b'secret_key', b'"password":', b'"passwordhash":'):
                assert token not in data, (name, token)

if args.aapt2:
    def dump(*options):
        return subprocess.check_output([str(args.aapt2), 'dump', *options, str(args.apk)]).decode('utf-8')

    package_name, version_code, version_name = variants[args.variant]
    badging = dump('badging')
    assert f"package: name='{package_name}' versionCode='{version_code}' versionName='{version_name}'" in badging
    assert "targetSdkVersion:'36'" in badging
    assert 'application-debuggable' not in badging
    manifest = dump('xmltree', '--file', 'AndroidManifest.xml')
    if loopback:
        assert 'android:networkSecurityConfig' in manifest
        network_policy = dump('xmltree', '--file', 'res/xml/loopback.xml')
        assert network_policy.count('E: domain (line=') == 1
        assert '127.0.0.1' in network_policy
        assert re.search(r'cleartextTrafficPermitted[^\n]*=false', network_policy)
        assert re.search(r'cleartextTrafficPermitted[^\n]*=true', network_policy)
        assert re.search(r'includeSubdomains[^\n]*=false', network_policy)
    else:
        assert 'android:networkSecurityConfig' not in manifest
        assert re.search(r'android:usesCleartextTraffic[^\n]*=false', manifest)

print(f'PASS {args.variant} native code, account, routes and configuration')
