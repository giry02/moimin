"""Read or exercise the isolated local preview installed on an Android emulator.

Examples: python probe.py show
          python probe.py 'tap=이메일로 로그인' 'see=다가오는 약속'
Never taps another app. The only permitted system UI is a location permission dialog.
"""
import os, subprocess, sys, re, time, xml.etree.ElementTree as ET
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
adb=os.environ.get('ADB','D:/Moimin-Android-QA/sdk/platform-tools/adb.exe')
serial=os.environ.get('ANDROID_SERIAL','emulator-5566')
pkg=os.environ.get("MOIMIN_PACKAGE", "kr.moimin.android.nativeapp")
if not serial.startswith('emulator-'): raise RuntimeError('Emulator only')
def run(*args):
    return subprocess.check_output([adb,'-s',serial,*args]).decode('utf-8').strip()
def shell(*args):
    return run('shell',*args)
def ui():
    for i in range(3):
        try:
            shell('uiautomator','dump','/data/local/tmp/moimin-tree.xml')
            xml=ET.fromstring(shell('cat','/data/local/tmp/moimin-tree.xml'))
            nodes=[e.attrib for e in xml.iter('node')]
            if not any(n['package'] in (pkg,'com.google.android.permissioncontroller','com.android.permissioncontroller') for n in nodes):
                raise RuntimeError("Not in the preview: "+nodes[0]['package'])
            return nodes
        except (ET.ParseError,subprocess.CalledProcessError):
            time.sleep(.4)
    raise RuntimeError("No Android UI dump")
def label(n):
    return n.get('content-desc') or (n.get('text','') if n['password']!='true' else '')
def summary(ns):
    return [(label(n)[:36],n['bounds']) for n in ns if label(n)]
def press(x,y):
    shell('input','tap',str(x),str(y))
def do(cmd):
    name,_,arg=cmd.partition('=')
    if name=='start':return shell('am','start','-W','-n',pkg+'/kr.moimin.android.MainActivity')
    if name=='stop':return shell('am','force-stop',pkg)
    if name=='wait':time.sleep(float(arg));return
    if name=='shot':
        Path('build').mkdir(exist_ok=True)
        data=subprocess.check_output([adb,'-s',serial,'exec-out','screencap','-p'],stderr=subprocess.DEVNULL)
        Path('build',arg+'.png').write_bytes(data[data.index(b'\x89PNG'):])
        return
    if name=='back':return shell('input','keyevent','4')
    if name=='up':return shell('input','swipe','505','1650','505','730','340')
    if name=='type':
        if not re.fullmatch('[A-Za-z0-9]+',arg):raise ValueError('Alphanumeric synthetic test data only')
        return shell('input','text',arg)
    nodes=ui()
    if name=='show':print(summary(nodes));return
    options=[n for n in nodes if (arg in label(n) if name in ('contains','hit') else label(n)==arg)]
    if not options:raise RuntimeError(cmd+' not found. '+str(summary(nodes)))
    n=options[-1] if name=='last' else options[0]
    if name in ('tap','hit','last'):
        x1,y1,x2,y2=map(int,re.findall(r'\d+',n['bounds']))
        press((x1+x2)//2,(y1+y2)//2)
    elif name not in ('see','contains'):raise ValueError(name)
for action in sys.argv[1:]:
    do(action);print('PASS',action,flush=True)
    if action.split('=')[0] in ('start','tap','hit','last','up','back','stop'):time.sleep(.34)
