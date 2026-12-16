"""Check a native production APK for unexpected web code, credentials and test transport."""
from pathlib import Path
import json
import re
import sys
import zipfile

apk = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / 'build' / '스팟인모임-네이티브-1.1.3.apk'
with zipfile.ZipFile(apk) as package:
    names = package.namelist()
    assert not [name for name in names if name.lower().endswith(('.js', '.mjs', '.wasm', '.html', '.css'))]
    assert 'assets/review.json' not in names
    assert 'res/xml/loopback.xml' not in names
    settings = json.loads(package.read('assets/public-config.json'))
    assert set(settings).issubset({'apiOrigin'})
    if settings:
        assert re.match('^https://[^/?#@]+$', settings['apiOrigin'])
    dex = package.read('classes.dex')
    assert b'Landroid/webkit/' not in dex and b'WebView' not in dex
    for klass in ('NativeAccount', 'SharedRooms', 'NativeSettlement', 'NativeRouteMap'):
        assert ('Lkr/moimin/android/' + klass + ';').encode('ascii') in dex
    for name in names:
        if name.endswith(('.json', '.dex', '.xml')):
            data = package.read(name).lower()
            for token in (b'.supabase.co', b'.supabase.in', b'vite_supabase', b'secret_key', b'"password":', b'"passwordHash":'.lower()):
                assert token not in data, (name,token)
print('PASS native code, account, routes and configuration')
