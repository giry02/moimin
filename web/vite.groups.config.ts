import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, normalizePath, type Plugin } from 'vite';
import { receiptOcrAssetsPlugin } from './receiptOcrAssetsPlugin.ts';

const webRoot = fileURLToPath(new URL('./', import.meta.url));
const groupRoot = resolve(webRoot, 'group-site');
const groupMediaRoot = resolve(webRoot, 'public/media/groups');
const mainEntry = normalizePath(resolve(webRoot, 'src/group-site/main.tsx'));
const adminEntry = normalizePath(resolve(webRoot, 'src/group-site/admin-main.tsx'));
const notificationWorkerName = 'group-notifications-sw.js';

function groupNotificationWorkerPlugin(): Plugin {
  const workerFile = resolve(groupRoot, notificationWorkerName);
  return {
    name: 'spotlog-group-notification-worker',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split('?')[0] !== '/' + notificationWorkerName) return next();
        if (!['GET', 'HEAD'].includes(request.method ?? '')) { response.statusCode = 405; response.end(); return; }
        response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        response.setHeader('Cache-Control', 'no-cache');
        response.setHeader('Service-Worker-Allowed', '/');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.end(request.method === 'HEAD' ? undefined : readFileSync(workerFile));
      });
    },
    generateBundle() { this.emitFile({ type: 'asset', fileName: notificationWorkerName, source: readFileSync(workerFile) }); },
  };
}

/** Share only the existing group JPGs; never mount or copy the customer public directory. */
function groupMediaAssetsPlugin(): Plugin {
  const files = new Map(readdirSync(groupMediaRoot, { withFileTypes: true })
    .filter(file => file.isFile() && /^[a-z0-9-]+\.jpg$/.test(file.name))
    .map(file => [file.name, resolve(groupMediaRoot, file.name)]));
  return {
    name: 'spotlog-group-media-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? '';
        if (!path.startsWith('/media/groups/')) return next();
        const file = files.get(path.slice('/media/groups/'.length));
        if (!file || !['GET', 'HEAD'].includes(request.method ?? '')) {
          response.statusCode = 404; response.end(); return;
        }
        response.setHeader('Content-Type', 'image/jpeg');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Cache-Control', 'public, max-age=3600');
        response.end(request.method === 'HEAD' ? undefined : readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, file] of files) {
        this.emitFile({ type: 'asset', fileName: 'media/groups/' + name, source: readFileSync(file) });
      }
    },
  };
}

/** The TypeScript entries live outside this independent HTML root. */
function groupEntryPlugin(): Plugin {
  return {
    name: 'spotlog-group-entry',
    transformIndexHtml: {
      order: 'pre',
      handler(html, context) {
        return context.server ? html
          .replace('src="../src/group-site/main.tsx"', `src="/@fs/${mainEntry}"`)
          .replace('src="../src/group-site/admin-main.tsx"', `src="/@fs/${adminEntry}"`) : html;
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, webRoot, 'SPOTLOG_');
  const apiTarget = env.SPOTLOG_DEV_API_TARGET || 'http://127.0.0.1:8793';
  const planningTarget = env.SPOTLOG_PLANNING_AI_DEV_TARGET;
  const base = env.SPOTLOG_GROUP_BASE || '/';
  if (!/^\/(?:[a-zA-Z0-9_.-]+\/)*$/.test(base) || base.split('/').some(segment => segment === '.' || segment === '..')) {
    throw new Error('SPOTLOG_GROUP_BASE must be an absolute URL path ending with a slash.');
  }
  const proxy = {
    ...(planningTarget ? { '^/api/(planning-ai|chat-ai)$': { target: planningTarget, changeOrigin: true } } : {}),
    ...(apiTarget ? { '/api': { target: apiTarget, changeOrigin: false } } : {}),
  };
  return {
    root: groupRoot,
    envDir: webRoot,
    cacheDir: resolve(webRoot, 'node_modules/.vite-groups'),
    base,
    appType: 'mpa',
    publicDir: false,
    plugins: [react(), groupEntryPlugin(), groupMediaAssetsPlugin(), groupNotificationWorkerPlugin(), receiptOcrAssetsPlugin()],
    optimizeDeps: { include: ['tesseract.js'] },
    build: {
      outDir: resolve(groupRoot, 'dist'),
      emptyOutDir: true,
      rolldownOptions: { input: { main: resolve(groupRoot, 'index.html'), admin: resolve(groupRoot, 'admin.html') } },
    },
    preview: { host: '127.0.0.1', port: 5218, strictPort: true, proxy },
    server: {
      host: '127.0.0.1', port: 5217, strictPort: true,
      fs: {
        allow: [groupRoot, resolve(webRoot, 'src'), resolve(webRoot, '../shared'), resolve(webRoot, '../assets'), resolve(webRoot, '../node_modules'), resolve(webRoot, 'node_modules')],
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', normalizePath(resolve(webRoot, 'public/**'))],
      },
      proxy,
    },
  };
});
