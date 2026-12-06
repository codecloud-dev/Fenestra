// Servo 引擎插件：真实体积与兼容缺口测量。
//
// 运行：node scripts/measure-servo.mjs [--out report.json]
//   SERVO_BIN=/path/to/servo 可指定待测二进制。
//
// 原则：只报告实测结果。没有 Servo 二进制、或 CLI 不支持所需开关时，
// 对应字段一律写「未核验」，不填占位数字、不推测兼容性。
import { createServer } from 'node:http';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SERVO_BIN || path.join(ROOT, 'tools', 'servo');
const TIMEOUT_MS = 30000;

// 每个用例在页面里执行一次特性探测，把 PASS / FAIL 写进 DOM。
const CASES = [
  {
    name: 'css-grid',
    probe: `const e=document.createElement('div');e.style.display='grid';document.body.dataset.result=getComputedStyle(e).display==='grid'?'PASS':'FAIL';`,
  },
  {
    name: 'backdrop-filter',
    probe: `document.body.dataset.result=CSS.supports('backdrop-filter','blur(2px)')?'PASS':'FAIL';`,
  },
  {
    name: 'webgl2',
    probe: `const c=document.createElement('canvas');document.body.dataset.result=c.getContext('webgl2')?'PASS':'FAIL';`,
  },
  {
    name: 'webgpu',
    probe: `document.body.dataset.result=('gpu' in navigator)?'PASS':'FAIL';`,
  },
  {
    name: 'service-worker',
    probe: `document.body.dataset.result=('serviceWorker' in navigator)?'PASS':'FAIL';`,
  },
  {
    name: 'custom-elements',
    probe: `try{customElements.define('x-probe',class extends HTMLElement{});document.body.dataset.result='PASS'}catch{document.body.dataset.result='FAIL'}`,
  },
  {
    name: 'webassembly',
    probe: `WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])).then(()=>document.body.dataset.result='PASS').catch(()=>document.body.dataset.result='FAIL');`,
  },
];

function unverified(reason) {
  return {
    status: '未核验',
    reason,
    method:
      'SERVO_BIN 指向真实 Servo 二进制后，用 stat 测体积、--version 取版本、' +
      '--headless --dump-dom 逐项跑本地特性探测页；任一环节不可用即标未核验。',
    cases: CASES.map((c) => ({ name: c.name, result: '未核验' })),
    gaps: [],
  };
}

function locate() {
  if (existsSync(BIN)) return BIN;
  const found = spawnSync('which', ['servo'], { encoding: 'utf8' });
  const p = found.status === 0 ? found.stdout.trim().split('\n')[0] : '';
  return p && existsSync(p) ? p : null;
}

function serve(cases) {
  const html = new Map();
  for (const c of cases) {
    html.set(
      `/${c.name}.html`,
      `<!doctype html><html><body><script>${c.probe}<\/script></body></html>`,
    );
  }
  const server = createServer((req, res) => {
    const body = html.get(req.url);
    if (body === undefined) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const bin = locate();
  if (!bin) {
    return unverified(`未检测到 Servo 二进制（查找路径 ${BIN} 与 PATH）`);
  }

  const size = statSync(bin).size;
  const versionRun = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: TIMEOUT_MS });
  const version =
    versionRun.status === 0 ? versionRun.stdout.trim() : '未核验（--version 未成功）';
  const helpRun = spawnSync(bin, ['--help'], { encoding: 'utf8', timeout: TIMEOUT_MS });
  const supportsDumpDom = /--dump-dom/.test(helpRun.stdout || '');

  const server = await serve(CASES);
  const port = server.address().port;
  const cases = [];
  try {
    for (const c of CASES) {
      if (!supportsDumpDom) {
        cases.push({ name: c.name, result: '未核验', detail: 'CLI 不支持 --dump-dom' });
        continue;
      }
      const url = `http://127.0.0.1:${port}/${c.name}.html`;
      const run = spawnSync(
        bin,
        ['--headless', '--dump-dom', url],
        { encoding: 'utf8', timeout: TIMEOUT_MS },
      );
      if (run.status !== 0) {
        cases.push({
          name: c.name,
          result: '未核验',
          detail: `退出码 ${run.status}：${(run.stderr || '').trim().slice(0, 160)}`,
        });
        continue;
      }
      const match = (run.stdout || '').match(/data-result="(PASS|FAIL)"/);
      cases.push({
        name: c.name,
        result: match ? match[1] : '未核验',
        detail: match ? undefined : 'DOM 中未发现探测结果',
      });
    }
  } finally {
    await new Promise((r) => server.close(r));
  }

  const report = {
    status: '已核验',
    binary: {
      path: bin,
      bytes: size,
      mib: Number((size / 1024 / 1024).toFixed(2)),
    },
    version,
    method:
      'stat 实测二进制体积；--version 取版本；本地 HTTP 服务逐项提供特性探测页，' +
      'Servo --headless --dump-dom 执行后读取 data-result。',
    cases,
    gaps: cases.filter((c) => c.result !== 'PASS').map((c) => c.name),
  };
  return report;
}

const outIndex = process.argv.indexOf('--out');
main()
  .then((report) => {
    const text = JSON.stringify(report, null, 2);
    console.log(text);
    if (outIndex >= 0 && process.argv[outIndex + 1]) {
      writeFileSync(process.argv[outIndex + 1], text + '\n');
    }
  })
  .catch((e) => {
    console.error('测量异常：' + (e?.stack || e));
    process.exitCode = 2;
  });
