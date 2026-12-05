// Fenestra 浏览器真机冒烟测试。
// 在真实 Chromium 里打开构建后的 UI，输入本地测试页地址，断言窗口内确实加载了网页内容。
// 不依赖网络、不依赖 Tauri 运行时；Tauri 内 <webview> 与预览 <iframe> 共用同一个 src 契约。
//
// 运行：node scripts/browser_smoke.mjs
// 前置：pnpm --filter @fenestra/ui build（本脚本会自行检查 dist 是否存在）
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'packages', 'ui', 'dist');
const MARK = 'FENESTRA_REAL_PAGE_LOADED';

let PASS = 0;
let FAIL = 0;
function ok(name, cond, detail) {
  if (cond) {
    PASS++;
    console.log('  ✓ ' + name);
  } else {
    FAIL++;
    console.log('  ✗ ' + name + (detail ? '  -> ' + detail : ''));
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function main() {
  try {
    await stat(path.join(DIST, 'index.html'));
  } catch {
    throw new Error('dist 不存在，请先运行 pnpm --filter @fenestra/ui build');
  }

  const pageHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>测试页</title></head>
<body><h1 id="marker">${MARK}</h1><p>这是 Fenestra 窗口内真实加载的网页。</p></body></html>`;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__load_test.html') {
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(pageHtml);
      return;
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '/index.html') rel = '/index.html';
    const file = path.join(DIST, rel);
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const buf = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_BIN || '/usr/bin/chromium',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page = await browser.newPage({ viewport: { width: 480, height: 900 } });
    const consoleErrors = [];
    page.on('pageerror', (e) => consoleErrors.push(String(e)));

    await page.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    ok('UI 壳正常启动', await page.locator('.window').count() === 1);

    // 地址栏输入本地测试页 → 提交 → 窗口内应真实加载
    await page.locator('.field__input').fill(`${base}/__load_test.html`);
    await page.locator('.addressbar').press('Enter');
    await page.locator('iframe.page-webview, webview.page-webview').first().waitFor({ timeout: 8000 });
    const frame = page.frameLocator('iframe.page-webview');
    const marker = await frame.locator('#marker').textContent({ timeout: 8000 });
    ok('窗口内加载了真实网页', marker?.includes(MARK), 'marker=' + marker);

    const urlAttr = await page.locator('iframe.page-webview').getAttribute('src');
    ok('iframe src 指向测试页', urlAttr === `${base}/__load_test.html`, 'src=' + urlAttr);

    // 后退应回到首页（新标签页），再前进回到网页
    await page.locator('.icon-btn[aria-label="后退"]').click();
    ok('后退回到新标签页', await page.locator('.home').count() === 1);
    await page.locator('.icon-btn[aria-label="前进"]').click();
    ok('前进回到网页', await page.locator('iframe.page-webview').count() === 1);

    // 多标签：新标签与旧标签互不干扰
    await page.locator('.tab__new').click();
    ok('新建标签页', await page.locator('.tab').count() === 2);
    ok('新标签为首页', await page.locator('.home').count() === 1);

    ok('无前端运行时异常', consoleErrors.length === 0, consoleErrors.join(' | '));

    const shotDir = process.env.FENESTRA_SHOT_DIR || path.join(process.env.TMPDIR || '/tmp', 'fenestra-smoke');
    const shot = process.env.FENESTRA_SHOT ? path.resolve(process.env.FENESTRA_SHOT) : path.join(shotDir, 'fenestra-browser-smoke.png');
    await import('node:fs/promises').then((m) => m.mkdir(path.dirname(shot), { recursive: true }));
    await page.screenshot({ path: shot, fullPage: false });
    console.log('  截图：' + shot);
  } finally {
    if (browser) await browser.close();
    await new Promise((r) => server.close(r));
  }

  console.log(`\n结果：${PASS} 通过 / ${FAIL} 失败`);
  if (FAIL) process.exit(1);
}

main().catch((e) => {
  console.error('测试异常：' + (e?.stack || e));
  process.exit(2);
});
