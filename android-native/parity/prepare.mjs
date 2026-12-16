import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'vite';

// Optional legacy QA target. Only the current checkout supplies the bundled web files.
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fileURLToPath(new URL('./build/', import.meta.url));
const dest = path.join(dir, 'web');
process.env.SPOTLOG_GROUP_BASE = '/moimin/';
process.env.VITE_ACCOUNT_REVIEW_MODE = '1';
process.env.VITE_BROWSER_SEMANTIC_SEARCH = '1';
await build({ configFile:path.join(root,'web/vite.groups.config.ts'), envDir:false, logLevel:'error',
  build:{outDir:dest,emptyOutDir:true} });
await fs.mkdir(path.join(dest, 'model-license'), {recursive:true});
for (const name of ['LICENSE.txt','NOTICE.md']) {
  await fs.copyFile(path.join(root,'assets/semantic-search',name), path.join(dest,'model-license',name));
}
const files = {};
for (const entry of await fs.readdir(dest, {recursive:true,withFileTypes:true})) {
  if (!entry.isFile()) continue;
  const filename = path.join(entry.parentPath,entry.name);
  const name = path.relative(dest,filename).replaceAll('\\','/');
  files[name] = createHash('sha256').update(await fs.readFile(filename)).digest('hex');
}
if (!files['index.html'] || !files['group-notifications-sw.js'] ||
    !Object.keys(files).some(name => /^assets\/index-.+\.js$/.test(name))) {
  throw Error('Local web build did not produce all required entry files.');
}
await fs.writeFile(path.join(dir,'release.json'),JSON.stringify({source:'local-checkout',files},null,2));
console.log('Source build complete:',Object.keys(files).length,'files.');
