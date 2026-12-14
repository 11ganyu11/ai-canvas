/**
 * 真实模型链路的端到端验证。
 *
 * 它证明的不是「Mock 剧本能跑」，而是：
 *   设置面板切「真实模型」→ 打 /llm 代理 → 上游 OpenAI 兼容接口（SSE）
 *   → 增量正文 + tool_calls → 执行 create_elements → 画布上真多了一个元素
 * 这条链路上没有一行 Mock。
 *
 * 上游是 e2e/fake-llm.mjs（一个遵守 OpenAI 流式协议的本地假网关）——
 * 换成厂商的真 key 时，只需要把 Base URL / API Key 换成真的，代码一行不改。
 *
 * 用法：
 *   node e2e/fake-llm.mjs &                                         # 先起假网关（8788）
 *   LLM_PROXY_ALLOW_LOCAL=1 npm run build && LLM_PROXY_ALLOW_LOCAL=1 npm run preview &  # 允许代理访问本地假网关（4173）
 *   node e2e/real-model.mjs
 *
 * 环境变量：APP_URL（默认 http://127.0.0.1:4173/）、LLM_URL（默认 http://127.0.0.1:8788/v1）
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * 找 playwright：环境变量 > 工程依赖 > 当前目录/NODE_PATH 里的安装。
 * 不写死某个人的绝对路径 —— clone 下来换个机器也要能跑。
 */
const PLAYWRIGHT_PACKAGES = ['playwright', 'playwright-core'];

/** 从这些目录出发解析包名：脚本所在工程、工作目录、NODE_PATH。 */
function extraRoots() {
  return [
    resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    process.cwd(),
    ...(process.env.NODE_PATH ?? '').split(delimiter).filter((p) => p !== ''),
  ];
}

function loadPlaywright() {
  if (process.env.PLAYWRIGHT_PATH) {
    try {
      return require(process.env.PLAYWRIGHT_PATH);
    } catch {
      /* 继续找 */
    }
  }
  for (const id of PLAYWRIGHT_PACKAGES) {
    try {
      return require(id);
    } catch {
      /* 下一个 */
    }
  }
  for (const root of extraRoots()) {
    for (const pkg of PLAYWRIGHT_PACKAGES) {
      try {
        return require(require.resolve(pkg, { paths: [root] }));
      } catch {
        /* 下一个 */
      }
    }
  }
  throw new Error(
    '找不到 playwright。装一个就行：pnpm add -D playwright（Playwright 浏览器可用 PW_CHANNEL=chrome 复用系统 Chrome），' +
      '或者设 PLAYWRIGHT_PATH 指向它的安装目录。',
  );
}

const { chromium } = loadPlaywright();

const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:4173/';
const LLM_URL = process.env.LLM_URL ?? 'http://127.0.0.1:8788/v1';
const CHANNEL = process.env.PW_CHANNEL ?? 'chrome';
const HEADED = process.env.E2E_HEADED === '1';
const here = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = resolve(here, '..', process.env.E2E_SHOTS ?? 'docs/验收截图');
mkdirSync(SHOT_DIR, { recursive: true });

const stats = [];
function check(name, ok, detail = '') {
  stats.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail === '' ? '' : ` —— ${detail}`}`);
}

const browser = await chromium.launch({ channel: CHANNEL, headless: !HEADED });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

await page.goto(APP_URL, { waitUntil: 'networkidle' });
await page.waitForSelector('.app-meta', { timeout: 30000 });
console.log(`被测地址：${APP_URL}`);
console.log(`上游地址：${LLM_URL}`);

/* ---- 1. 在设置面板里切到真实模型，填 Base URL / Key / 模型名 ---- */
await page.click('.model-bar button.ghost');
await page.waitForSelector('.model-form', { timeout: 5000 });
await page.getByRole('radio', { name: '真实模型' }).check();
await page.locator('input[aria-label="模型名"]').fill('fake-openai-model');
await page.locator('input[aria-label="API Key"]').fill('sk-fake-for-test');
await page.locator('input[aria-label="Base URL"]').fill(LLM_URL);
await page.getByRole('button', { name: '保存', exact: true }).click();
await page.waitForSelector('.model-form', { state: 'detached', timeout: 5000 });
const label = await page.locator('.model-label').innerText();
check('设置面板已切到真实模型', !label.includes('本地 Mock'), label.replace(/\s+/gu, ' '));

/* ---- 2. 新建空白画布，确保这个元素只可能来自模型 ---- */
await page.getByRole('button', { name: /新建画布项目/u }).click();
await page.waitForFunction(
  () => /(\d+)\s*个元素/u.exec(document.querySelector('.app-meta')?.textContent ?? '')?.[1] === '0',
  undefined,
  { timeout: 15000 },
);
check('新建了空白画布', true, '0 个元素');

/* ---- 3. 说一句话：必须走 HTTP、SSE、tool_calls 才有元素 ---- */
const input = page.locator('textarea[aria-label="对 Agent 说"]');
await input.fill('随便建一个框');
await input.press('Enter');

try {
  await page.waitForFunction(
    () => (document.querySelector('.chat-log')?.textContent ?? '').includes('HTTP'),
    undefined,
    { timeout: 30000 },
  );
  const reply = await page.locator('.chat-log').innerText();
  check('模型回答来自真实 HTTP 接口（非 Mock 剧本）', reply.includes('不是本地 Mock 剧本'), reply.slice(-120).replace(/\s+/gu, ' '));
} catch {
  check('模型回答来自真实 HTTP 接口（非 Mock 剧本）', false, '30 秒内没等到回答');
}

const text = await page.locator('[data-element-id]').first().innerText().catch(() => '');
check('工具调用真的改了画布', text.includes('真实模型链路已通'), `画布上第一个元素：${text}`);

const close = page.locator('.cv-health-close');
if ((await close.count()) > 0) await close.first().click().catch(() => {});
await page.screenshot({ path: resolve(SHOT_DIR, '09-真实模型链路.png') });
console.log(`截图：${resolve(SHOT_DIR, '09-真实模型链路.png')}`);

if (consoleErrors.length > 0) {
  console.log('\n浏览器控制台报错：');
  for (const line of [...new Set(consoleErrors)].slice(0, 5)) console.log(`  · ${line}`);
}

await browser.close();
const failed = stats.filter((s) => !s.ok);
console.log(`\n共 ${stats.length} 项，通过 ${stats.length - failed.length} 项`);
process.exitCode = failed.length === 0 ? 0 : 1;
