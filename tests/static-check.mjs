/**
 * tests/static-check.mjs — 零外链 / 零依赖 / 结构完整性 的静态检查（node 直接跑，不需要浏览器）。
 *
 *   node tests/static-check.mjs
 *
 * 检查项：
 *   1. 资源加载上下文里不得出现任何 http(s):// （src= href= url( import "…" fetch( …）
 *      —— 说明性文字（注释 / README / 控制台横幅 / bat 回显）允许出现，逐条列出待人工确认。
 *   2. 不允许 <link rel="stylesheet" href="http…">、<script src="http…">、@import url(http…)。
 *   3. 每个 js 模块的具名 import 都能在目标文件里找到对应 export。
 *   4. 关键文件齐全、QA 状态齐全、serve.py 端口 = 8188、start.bat 用绝对路径 Python。
 *   5. 每个渲染文件里 shadowBlur 的出现次数（粒子循环里禁止逐粒子 shadowBlur，只允许照片卡少量使用）。
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const fails = [];
const notes = [];
const fail = (m) => fails.push(m);

const TEXT_EXT = ['.html', '.css', '.js', '.mjs', '.json', '.py', '.bat', '.md', '.txt'];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (TEXT_EXT.includes(name.slice(name.lastIndexOf('.')))) out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const rel = (p) => relative(ROOT, p).split('\\').join('/');

/* ---------- 1. 资源上下文里的 http(s) ---------- */

const URL_RE = /https?:\/\/[^\s"'`)<>]+/g;
const RESOURCE_CTX = [
  [/\b(?:src|href)\s*=\s*["']?https?:\/\//i, 'HTML/CSS 属性指向远程资源'],
  [/url\(\s*["']?https?:\/\//i, 'CSS url() 指向远程资源'],
  [/\bimport\s+[^;]*?from\s*["']https?:\/\//i, 'ES module 远程 import'],
  [/\bimport\s*\(\s*["']https?:\/\//i, '动态 import 远程模块'],
  [/\bfetch\s*\(\s*["']https?:\/\//i, 'fetch 远程地址'],
  [/\bnew\s+(?:Image|Worker|WebSocket)\s*\(\s*["']https?:\/\//i, '远程 Image/Worker/WebSocket'],
  [/<script[^>]+https?:\/\//i, '<script> 指向远程脚本'],
  [/@import\s+(?:url\()?\s*["']?https?:\/\//i, '@import 远程样式'],
];

for (const f of files) {
  const name = rel(f);
  const text = readFileSync(f, 'utf8');
  for (const [re, why] of RESOURCE_CTX) {
    if (re.test(text)) fail(name + ': 资源上下文出现远程地址（' + why + '）');
  }
  const hits = text.match(URL_RE) || [];
  if (hits.length) {
    // 说明性文字：注释 / md / bat 回显 / python 横幅字符串
    const allowed = name.endsWith('.md') || name.endsWith('.bat') || name.endsWith('.py') || name.endsWith('.html');
    const lines = text.split(/\r?\n/);
    const found = [];
    lines.forEach((line, i) => {
      if (/https?:\/\//.test(line)) found.push((i + 1) + ': ' + line.trim().slice(0, 92));
    });
    const tag = allowed ? 'allowed(说明性)' : 'CHECK';
    notes.push('[' + tag + '] ' + name + '  ' + found.length + ' 处');
    for (const l of found) notes.push('        ' + l);
    if (!allowed) fail(name + ': 出现 http(s):// 且不在允许的说明性文件里');
  }
}

/* ---------- 3. 具名 import ↔ export ---------- */

const IMPORT_RE = /import\s+(?:([\w$]+)\s*,\s*)?(?:\*\s+as\s+[\w$]+\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /import\s+(?:([\w$]+)\s*,\s*)?\*\s+as\s+[\w$]+\s+from\s*['"]([^'"]+)['"]/g;
const DEFAULT_IMPORT_RE = /import\s+([\w$]+)\s+from\s*['"]([^'"]+)['"]/g;

function exportsOf(file) {
  const text = readFileSync(file, 'utf8');
  const names = new Set();
  let m;
  const decl = /\bexport\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g;
  while ((m = decl.exec(text))) names.add(m[1]);
  const list = /\bexport\s*\{([^}]*)\}/g;
  while ((m = list.exec(text))) {
    for (const part of m[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const as = /\bas\s+([A-Za-z_$][\w$]*)$/.exec(t);
      names.add(as ? as[1] : t);
    }
  }
  if (/\bexport\s+default\b/.test(text)) names.add('default');
  return names;
}

const jsFiles = files.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
const exportCache = new Map();
const exportsFor = (f) => {
  if (!exportCache.has(f)) exportCache.set(f, exportsOf(f));
  return exportCache.get(f);
};

for (const f of jsFiles) {
  const text = readFileSync(f, 'utf8');
  const name = rel(f);
  const check = (spec, names, line) => {
    if (/^node:/.test(spec)) {
      // 只允许测试脚本用 node 内置模块；应用代码必须自包含
      if (!/^tests\//.test(name)) fail(name + ': 应用代码里出现 node: 内置模块 import "' + spec + '"');
      return;
    }
    if (!/^\.{0,2}\//.test(spec)) {
      fail(name + ': 裸模块 import "' + spec + '"（不允许 npm / CDN 依赖）');
      return;
    }
    let target = resolve(dirname(f), spec);
    if (!existsSync(target) && existsSync(target + '.js')) target += '.js';
    if (!existsSync(target)) {
      fail(name + ': import 目标不存在 ' + spec);
      return;
    }
    const ex = exportsFor(target);
    for (const n of names) {
      if (!ex.has(n)) fail(name + ': 从 ' + spec + ' 导入的 ' + n + ' 没有被 export');
    }
  };
  let m;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(text))) {
    const names = m[2].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
    check(m[3], names);
  }
  BARE_IMPORT_RE.lastIndex = 0;
  while ((m = BARE_IMPORT_RE.exec(text))) {
    if (m[2]) check(m[2], []);
  }
  DEFAULT_IMPORT_RE.lastIndex = 0;
  while ((m = DEFAULT_IMPORT_RE.exec(text))) {
    check(m[2], ['default']);
  }
}

/* ---------- 4. 关键文件 / 常量 ---------- */

const REQUIRED = [
  'index.html',
  'serve.py',
  'start.bat',
  'README.md',
  'STATUS.md',
  'css/base.css',
  'css/ui.css',
  'js/app/main.js',
  'js/app/qa.js',
  'js/vision/hand.js',
  'js/vision/README.md',
  'js/vision/lab/selftest-node.mjs',
  'tests/test-core.mjs',
];
for (const r of REQUIRED) if (!existsSync(join(ROOT, r))) fail('缺少文件 ' + r);

const serve = readFileSync(join(ROOT, 'serve.py'), 'utf8');
if (!/DEFAULT_PORT\s*=\s*8188/.test(serve)) fail('serve.py: DEFAULT_PORT 不是 8188');
if (!/Cache-Control.*no-store/i.test(serve)) fail('serve.py: 缺少 Cache-Control no-store');

const bat = readFileSync(join(ROOT, 'start.bat'), 'utf8');
if (!/Python314[\\/]+python\.exe/i.test(bat)) fail('start.bat: 没有使用绝对路径 Python');
if (!/serve\.py/.test(bat)) fail('start.bat: 没有启动 serve.py');

const qa = readFileSync(join(ROOT, 'js/app/qa.js'), 'utf8');
for (const s of ['tree', 'ceremony', 'scatter', 'photos', 'tree-photos', 'hand']) {
  if (!new RegExp("'" + s + "'").test(qa)) fail('qa.js: 缺少状态 ' + s);
}
if (!/window\.__QA__/.test(readFileSync(join(ROOT, 'js/app/main.js'), 'utf8'))) {
  fail('main.js: 没有暴露 window.__QA__');
}
if (!/data-qa-errors/.test(readFileSync(join(ROOT, 'index.html'), 'utf8'))) {
  fail('index.html: 缺少 data-qa-errors 钩子');
}

/* ---------- 5. shadowBlur 用量 ---------- */

for (const f of jsFiles) {
  const text = readFileSync(f, 'utf8');
  const n = (text.match(/shadowBlur/g) || []).length;
  if (n > 0) notes.push('[shadowBlur] ' + rel(f) + '  ' + n + ' 处（粒子循环内禁止，照片卡允许）');
}

/* ---------- 输出 ---------- */

console.log('files checked: ' + files.length + '（js/mjs ' + jsFiles.length + '）');
if (notes.length) {
  console.log('\nnotes:');
  for (const n of notes) console.log('  ' + n);
}
if (fails.length) {
  console.log('\nFAILED ' + fails.length + ':');
  for (const f of fails) console.log('  ✗ ' + f);
  process.exit(1);
}
console.log('\nPASSED static-check');
