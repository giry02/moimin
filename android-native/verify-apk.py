"""Check a native APK and its account settings without installing it."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit
import zipfile

variants = {
    'default': ('kr.moimin.android.nativeapp', 38, '1.1.37'),
    'local-qa': ('kr.moimin.android.localqa', 38, '1.1.37'),
    'local-account': ('kr.moimin.android.localaccount', 38, '1.1.37'),
    'account': ('kr.moimin.android.account', 38, '1.1.37'),
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('apk', type=Path, nargs='?', default=Path(__file__).parent / 'build' / '스팟인모임-네이티브-1.1.37.apk')
parser.add_argument('--variant', choices=variants, default='default')
parser.add_argument('--aapt2', type=Path, help='also check the Android manifest using build-tools/aapt2')
parser.add_argument('--require-kakao', action='store_true', help='require the native Kakao SDK and registered client-key resource')
parser.add_argument('--require-fcm', action='store_true', help='require native Firebase Messaging SDK and application config')
parser.add_argument('--require-runtime-fcm', action='store_true', help='require Firebase SDK with authenticated runtime client configuration')
parser.add_argument('--require-ocr', action='store_true', help='require native offline Korean receipt recognition')
parser.add_argument('--api-origin', help='verify the precise deployed API origin embedded in the APK')
args = parser.parse_args()
loopback = args.variant in ('local-qa', 'local-account')
account_only = args.variant in ('account', 'local-account')
if (args.require_kakao or args.require_fcm or args.require_runtime_fcm) and not args.aapt2:
    parser.error('--require-kakao and --require-fcm need --aapt2')

def dump(*options):
    return subprocess.check_output([str(args.aapt2), 'dump', *options, str(args.apk)]).decode('utf-8')

def check_no_embedded_webview(dexes):
    # AndroidX FileProvider uses MIME type lookup. LinkifyCompat can call the
    # platform static address helper. Neither utility renders an embedded page.
    # Allow only these exact dependency calls and reject all other WebView use.
    allowed = {
        "Landroidx/core/content/FileProvider;": (
            "Landroid/webkit/MimeTypeMap;.getSingleton:",
            "Landroid/webkit/MimeTypeMap;.getMimeTypeFromExtension:",
        ),
        "Landroidx/documentfile/provider/RawDocumentFile;": (
            "Landroid/webkit/MimeTypeMap;.getSingleton:",
            "Landroid/webkit/MimeTypeMap;.getMimeTypeFromExtension:",
            "Landroid/webkit/MimeTypeMap;.getExtensionFromMimeType:",
        ),
        "Landroidx/core/text/util/LinkifyCompat;": ("Landroid/webkit/WebView;.findAddress:",),
    }
    suspicious = [dex for dex in dexes if b'Landroid/webkit/' in dex or b'WebView' in dex]
    if not suspicious:
        return
    assert args.aapt2, 'SDK tools are required to verify AndroidX platform references'
    dexdump = args.aapt2.with_name('dexdump.exe' if args.aapt2.suffix.lower() == '.exe' else 'dexdump')
    assert dexdump.is_file(), 'Android SDK dexdump is required to verify native code'
    with tempfile.TemporaryDirectory(prefix='verify-apk-', dir=args.apk.parent) as directory:
        for index, dex in enumerate(suspicious):
            path = Path(directory) / f'classes-{index}.dex'
            path.write_bytes(dex)
            klass = ''
            invalid = False
            with subprocess.Popen([str(dexdump), '-d', str(path)], stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, text=True, encoding='utf-8', errors='replace') as process:
                for line in process.stdout:
                    descriptor = re.search(r"Class descriptor\s*:\s*'([^']+)'", line)
                    if descriptor:
                        klass = descriptor.group(1)
                    if 'Landroid/webkit/' in line or 'WebView' in line:
                        if not any(call in line for call in allowed.get(klass, ())):
                            invalid = True
                assert process.wait() == 0, 'Could not verify platform dependency references'
            assert not invalid, 'APK contains unexpected WebView or WebKit code'

# Gradle's release resource optimizer can shorten the XML entry path. Resolve
# the compiled resource table and check the manifest references that resource.
resources = dump('resources') if args.aapt2 else ''
loopback_resource = re.search(r'^\s*resource (0x[0-9a-f]+) xml/loopback\s*\n\s*\(\) \(file\) (\S+) type=XML', resources, re.M)
loopback_path = loopback_resource.group(2) if loopback_resource else 'res/xml/loopback.xml'

with zipfile.ZipFile(args.apk) as package:
    names = package.namelist()
    assert not [name for name in names if name.lower().endswith(('.js', '.mjs', '.wasm', '.html', '.css'))]
    assert 'assets/review.json' not in names
    assert (loopback_path in names) == loopback
    if args.aapt2:
        assert bool(loopback_resource) == loopback
    sticker_catalog = json.loads(package.read('assets/stickers.json'))
    assert len(sticker_catalog['packs']) == 13 and len(sticker_catalog['stickers']) == 385
    for sticker in sticker_catalog['stickers']:
        assert 'assets/' + sticker['image'] in names, 'Missing native sticker art: ' + sticker['id']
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
    if args.api_origin:
        assert origin == args.api_origin.rstrip('/'), 'APK API origin differs from the deployment'
    if loopback:
        assert re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', origin)
        assert 1 <= urlsplit(origin).port <= 65535
    elif origin or account_only:
        assert re.fullmatch(r'https://[^/?#@\\\s]+', origin)
        host = urlsplit(origin).hostname
        assert host and not re.search(r'(?:^|\.)supabase\.(?:co|in)\.?$', host, re.IGNORECASE)
    dexes = [package.read(name) for name in names if re.fullmatch(r'classes(?:\d+)?\.dex', name)]
    assert dexes
    check_no_embedded_webview(dexes)
    for klass in ('NativeAccount', 'SharedRooms', 'NativeSettlement', 'NativeRouteMap'):
        assert any(('Lkr/moimin/android/' + klass + ';').encode('ascii') in dex for dex in dexes)
    if args.require_kakao:
        for klass in (b'Lkr/moimin/android/KakaoNativeMap;', b'Lcom/kakao/vectormap/MapView;'):
            assert any(klass in dex for dex in dexes)
        # Android chooses the process ABI from all bundled native libraries. An
        # x86 OCR/Firebase library used to select x86 even though Kakao is ARM-only.
        supported_abis = {'arm64-v8a', 'armeabi-v7a'}
        packaged_abis = {name.split('/')[1] for name in names if re.fullmatch(r'lib/[^/]+/[^/]+\.so', name)}
        assert packaged_abis == supported_abis, f'Kakao APK offers incompatible native ABIs: {sorted(packaged_abis)}'
        for abi in supported_abis:
            assert f'lib/{abi}/libK3fAndroid.so' in names, f'Missing Kakao library for {abi}'
    if args.require_fcm or args.require_runtime_fcm:
        for klass in (b'Lkr/moimin/android/FirebasePushProvider;', b'Lkr/moimin/android/MoiminFirebaseMessagingService;', b'Lcom/google/firebase/messaging/FirebaseMessaging;'):
            assert any(klass in dex for dex in dexes)
    if args.require_runtime_fcm:
        assert any(b'Lkr/moimin/android/MoiminFirebaseApplication;' in dex for dex in dexes)
    if args.require_ocr:
        for klass in (b'Lkr/moimin/android/KoreanReceiptTextRecognizer;', b'Lcom/google/mlkit/vision/text/korean/KoreanTextRecognizerOptions;'):
            assert any(klass in dex for dex in dexes)
        for model in ('conv_model.fb', 'lstm_model.fb'):
            assert any(name.startswith('assets/mlkit-google-ocr-models/') and
                       name.endswith('/Kore_ctc/optical/' + model) for name in names), 'Korean OCR model is not bundled'
    for name in names:
        if name.endswith(('.json', '.dex', '.xml')):
            data = package.read(name).lower()
            for token in (b'.supabase.co', b'.supabase.in', b'vite_supabase', b'secret_key', b'"password":', b'"passwordhash":'):
                assert token not in data, (name, token)

if args.aapt2:
    package_name, version_code, version_name = variants[args.variant]
    badging = dump('badging')
    assert f"package: name='{package_name}' versionCode='{version_code}' versionName='{version_name}'" in badging
    assert "targetSdkVersion:'36'" in badging
    assert 'application-debuggable' not in badging
    manifest = dump('xmltree', '--file', 'AndroidManifest.xml')
    if loopback:
        assert re.search(r'android:networkSecurityConfig\(0x[0-9a-f]+\)=@' + re.escape(loopback_resource.group(1)), manifest)
        network_policy = dump('xmltree', '--file', loopback_path)
        assert network_policy.count('E: domain (line=') == 1
        assert '127.0.0.1' in network_policy
        assert re.search(r'cleartextTrafficPermitted[^\n]*=false', network_policy)
        assert re.search(r'cleartextTrafficPermitted[^\n]*=true', network_policy)
        assert re.search(r'includeSubdomains[^\n]*=false', network_policy)
    else:
        assert 'android:networkSecurityConfig' not in manifest
        assert re.search(r'android:usesCleartextTraffic[^\n]*=false', manifest)
    if args.require_kakao:
        key_resource = re.search(r'^\s*resource (0x[0-9a-f]+) string/moimin_kakao_native_app_key\s*\n\s*\(\) "[0-9a-fA-F]{32}"', resources, re.M)
        assert key_resource, 'Kakao native client key resource missing'
        metadata = re.search(r'E: meta-data[^\n]*\n\s*A: [^\n]*kr\.moimin\.android\.KAKAO_NATIVE_APP_KEY[^\n]*\n\s*A: [^\n]*android:value[^\n]*=@' + re.escape(key_resource.group(1)), manifest)
        assert metadata, 'Kakao key metadata missing'
    if args.require_fcm or args.require_runtime_fcm:
        assert "uses-permission: name='android.permission.POST_NOTIFICATIONS'" in badging
        if args.require_fcm:
            for resource in ('google_app_id', 'google_api_key', 'project_id', 'gcm_defaultSenderId'):
                assert re.search(r'^\s*resource 0x[0-9a-f]+ string/' + re.escape(resource) + r'\s*$', resources, re.M), 'Firebase SDK configuration missing'
        if args.require_runtime_fcm:
            assert 'kr.moimin.android.MoiminFirebaseApplication' in manifest
        assert 'kr.moimin.android.MoiminFirebaseMessagingService' in manifest
        assert 'com.google.firebase.MESSAGING_EVENT' in manifest

print(f'PASS {args.variant} native code, account, routes and configuration' + (', Kakao SDK' if args.require_kakao else '') + (', Firebase Messaging SDK' if args.require_fcm or args.require_runtime_fcm else '') + (', offline Korean receipt OCR' if args.require_ocr else ''))
