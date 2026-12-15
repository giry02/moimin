// Reuse the published release, including lazy chunks, without changing customer UI or auth configuration.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'vite';
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fileURLToPath(new URL('./build/', import.meta.url));
const dest = path.join(dir, 'web');
const base = 'https://giry02.github.io/moimin/';
const dist = path.join(dir, 'local');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const assets = new Map();
async function download(name) {
  const url = new URL(name,base);
  if (!url.href.startsWith(base)) throw new Error('Unexpected release path');
  for(let n=0;n<3;n++) {
    try {
      const resp=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
      if (!resp.ok || (name && resp.headers.get('content-type')?.startsWith('text/html'))) throw new Error(name + ' HTTP ' + resp.status);
      return Buffer.from(await resp.arrayBuffer());
    } catch(e){ if(n===2)throw e; await new Promise(r=>setTimeout(r,900)); }
  }
}
const html = await download('');
if (!html.toString().includes('src="/moimin/assets/index-'))throw new Error('Unexpected Pages document');
if(!process.argv.includes('--reuse-local')){
  process.env.SPOTLOG_GROUP_BASE='/moimin/';
  process.env.VITE_ACCOUNT_REVIEW_MODE='1';
  process.env.VITE_BROWSER_SEMANTIC_SEARCH='1';
  await build({configFile:path.join(root,'web/vite.groups.config.ts'),logLevel:'error',build:{outDir:dist,emptyOutDir:true}});
}
await fs.mkdir(dir,{recursive:true});
await fs.rm(dest,{recursive:true,force:true});
async function add(name,content){
  if(!/^[A-Za-z0-9_.\/-]+$/.test(name)||name.includes('..')||name.startsWith('/'))throw Error('Bad asset name');
  await fs.mkdir(path.dirname(path.join(dest,name)),{recursive:true});
  await fs.writeFile(path.join(dest,name),content);assets.set(name,digest(content));
}
function refs(data){
  return [...new Set(Array.from(data.toString().matchAll(/["'\x60(](?:(?:\/moimin\/)?assets\/|\.\/)([a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}\.(?:m?js|css|safetensors|json|wasm|woff2?|jpg|jpeg|png|webp|svg))(?=["'\x60)])/g),m=>'assets/'+m[1]))];
}
await add('index.html',html);
const queue = new Set(refs(html));
async function acquire(name){
  let content;
  if(!/\.(m?js|css)$/.test(name)) {
    try{content=await fs.readFile(path.join(dist,name));}catch{}
  }
  content ??= await download(name);
  await add(name,content);
  if(/\.(m?js|css)$/.test(name)) for(const ref of refs(content)) if(!assets.has(ref)) queue.add(ref);
}
while(queue.size){
  const chunk=[...queue].slice(0,6);
  chunk.forEach(p=>queue.delete(p));
  await Promise.all(chunk.filter(p=>!assets.has(p)).map(acquire));
}
for(const name of await fs.readdir(dist,{recursive:true})){
  const n=name.replaceAll('\\','/');
  if (/^(media\/groups\/.*\.jpg|receipt-ocr-v7\/.*\.(?:gz|js|txt)|assets\/.*\.(?:webp|jpg|png|json|safetensors))$/.test(n) && !assets.has(n)) await add(n,await fs.readFile(path.join(dist,n)));
}
await add('group-notifications-sw.js',await download('group-notifications-sw.js'));
for(const name of ['LICENSE.txt','NOTICE.md'])await add('model-license/'+name,await fs.readFile(path.join(root,'assets/semantic-search',name)));
const files=[...assets.keys()];
for(const prefix of ['index-','TogetherApp-','KakaoDirectionsMap-','browserSemanticModel-','PlaceAssistantSheet-','CustomerSettlement-']) {
  if(!files.some(n=>n.startsWith('assets/'+prefix)&&n.endsWith('.js')))throw Error('Missing '+prefix);
}
if (!html.equals(await download('')))throw Error('Deployment changed during build');
await fs.writeFile(path.join(dir,'release.json'),JSON.stringify({base,files:Object.fromEntries([...assets.entries()].sort())},null,2));
console.log('Verified Pages entry',refs(html)[0],files.length,'packaged assets;',files.filter(n=>n.endsWith('.js')).length,'scripts;',files.filter(n=>n.endsWith('.css')).length,'stylesheets.');
