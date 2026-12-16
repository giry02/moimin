import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const build=fileURLToPath(new URL('./build/',import.meta.url));
const dir=path.resolve(process.argv[2]);
const apk='스팟인모임-1.0.5.apk';
const rows=[['home','로그인 후 홈'],['guest','시작 화면'],['login','로그인'],['family','가족 약속'],['find','모임 찾기'],['mine','내 모임'],['inbox','대화함'],['profile','마이'],['trip','부산 가족여행'],['directions','길찾기']];
const folder=path.join(build,'compare');
const hash=a=>createHash('sha256').update(a).digest('hex');
const snapshots=[];
for(const [id,name] of rows){
 const frames=[];
 for(const kind of ['live','apk']){
    const bytes=await fs.readFile(path.join(folder,kind+'-'+id+'.png'));
    frames.push('data:image/png;base64,'+bytes.toString('base64'));
 }
 snapshots.push({name,frames});
}
const template=await fs.readFile(new URL('comparison.html',import.meta.url),'utf8');
const body=template.replace('/* verified captures */[]',JSON.stringify(snapshots));
await fs.mkdir(dir,{recursive:true});
const copy=await fs.readFile(path.join(build,apk));
const target=path.join(dir,apk);
await fs.writeFile(target,copy,{flag:'wx'});
await fs.writeFile(path.join(dir,'compare.html'),body,{flag:'wx'});
if(hash(await fs.readFile(target))!==hash(copy))throw new Error('Unexpected APK checksum');
console.log(hash(copy), target);
