import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { chatStickers } from '../web/src/together/chatExpressions.ts';

// Re-render the original user-owned SVG designs into transparent native bitmap assets.
// Install playwright separately and set MOIMIN_PLAYWRIGHT_MODULE/BROWSER_PATH as needed.
const { chromium } = await import(process.env.MOIMIN_PLAYWRIGHT_MODULE || 'playwright');
const destination = fileURLToPath(new URL('./sticker-art/vector/', import.meta.url));
await mkdir(destination, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.MOIMIN_BROWSER_PATH ? { executablePath: process.env.MOIMIN_BROWSER_PATH } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 240, height: 240 }, deviceScaleFactor: 1 });
  for (const sticker of chatStickers.filter(item => item.svg)) {
    await page.setContent(`<html lang="ko"><meta charset="utf-8"><style>body{margin:0}</style>${sticker.svg}</html>`);
    await page.evaluate(() => document.fonts.ready);
    await page.locator('svg').screenshot({ path: resolve(destination, `${sticker.id}.png`), omitBackground: true });
  }
} finally { await browser.close(); }
