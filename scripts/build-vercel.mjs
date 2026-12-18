import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const env={...process.env,SPOTLOG_GROUP_BASE:'/',VITE_MOIMIN_BACKEND:'local',VITE_ACCOUNT_REVIEW_MODE:'0'};
function run(...args) {
  const child=spawnSync(process.execPath,args,{cwd:root,env,stdio:'inherit'});
  if(child.status!==0) throw child.error || new Error('Build process failed: '+args[0]);
}
run('node_modules/typescript/bin/tsc','--noEmit','-p','web/tsconfig.json');
run('node_modules/vite/bin/vite.js','build','--config','web/vite.groups.config.ts');
const generated=await mkdtemp(join(tmpdir(),'moimin-vercel-catalog-'));
try {
  // Server-migrated catalog rows refer to these same public, licensed raster paths.
  // Never expose seed.json, DB files, review account config or embedded records to the web.
  run('android-native/export.mjs',generated,'local-account','8793');
  const output=resolve(root,'web/group-site/dist/media/catalog');
  await mkdir(output,{recursive:true});
  await cp(resolve(generated,'media/catalog'),output,{recursive:true});
} finally {
  await rm(generated,{recursive:true,force:true});
}