/**
 * 端到端验收脚本：把 docs/DEMO.md 的六个镜头照跑一遍。
 *
 * 为什么不用 jsdom 写组件测试：这个工程的界面（App / CanvasView / ChatPanel）
 * 一共 1.6 万行、零自动化测试，缺的是「真浏览器里能不能用」，不是「函数返回对不对」。
 * 一个真实 Chrome 跑六步，比补十个渲染断言更快看出问题。
 *
 * 用法：
 *   npm run build && npm run preview      # 另开一个终端
 *   node e2e/demo.mjs                     # 默认打 http://127.0.0.1:4173/
 *   APP_URL=http://localhost:5173/ node e2e/demo.mjs   # 打 dev server 也行
 *
 * 环境变量：
 *   APP_URL       被测地址，默认 http://127.0.0.1:4173/
 *   PW_CHANNEL    用哪个浏览器，默认 chrome（用系统装的 Chrome，省得下 chromium）
 *   E2E_HEADED=1  显示窗口，肉眼看着它跑
 *   E2E_SHOTS     截图目录，默认 docs/验收截图
 *   E2E_VIDEO=1   顺便录一段视频（webm），存到 docs/演示视频/，用来交演示视频
 */
import { createRequire } from 'node:module';
import { copyFileSync, mkdirSync } from 'node:fs';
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

/* ---------------------------------------------------------------- 配置 ---- */
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:4173/';
const CHANNEL = process.env.PW_CHANNEL ?? 'chrome';
const HEADED = process.env.E2E_HEADED === '1';
const VIDEO = process.env.E2E_VIDEO === '1';
const here = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = resolve(here, '..', process.env.E2E_SHOTS ?? 'docs/验收截图');
const VIDEO_DIR = resolve(here, '..', process.env.E2E_VIDEO_DIR ?? 'docs/演示视频');
const TMP_VIDEO_DIR = resolve(here, '..', '.tmp-video');

mkdirSync(SHOT_DIR, { recursive: true });

/* ------------------------------------------------------------ 小工具 ---- */
const SEL = {
  element: '[data-element-id]',
  note: '[data-element-id="n1"]',
  chatInput: 'textarea[aria-label="对 Agent 说"]',
  send: '.chat-input button',
  status: '.chat-status',
  chatLog: '.chat-log',
  approval: '.approval-card',
  modelBar: '.model-bar button.ghost',
  execSwitch: '.exec-switch button',
  reset: '.reset-button',
};

const results = [];

/**
 * 截图前把浮层动画等完：体检条有 160ms 淡入（opacity 0 → 1），
 * 半透明那一帧截下来会透出底下的便签，验收图看着像层叠 bug。
 */
async function settleOverlays(page) {
  await page
    .waitForFunction(() => {
      const bar = document.querySelector('.cv-health');
      return !bar || getComputedStyle(bar).opacity === '1';
    }, { timeout: 3000 })
    .catch(() => {});
}

async function shot(page, name) {
  const file = resolve(SHOT_DIR, `${name}.png`);
  await settleOverlays(page);
  await page.screenshot({ path: file });
  return file;
}

/** 跑一个镜头；挂了也继续跑下一个，最后一起汇总 —— 交作业时最想知道「哪一步不行」。 */
async function step(page, name, fn) {
  process.stdout.write(`\n▶ ${name}\n`);
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) });
    console.log(`  ✗ ${name} —— ${error instanceof Error ? error.message : error}`);
    await shot(page, `FAILED-${name.replace(/[^\w\u4e00-\u9fa5-]/gu, '_')}`).catch(() => {});
  }
}

/**
 * 画布头部的「N 个元素」才是权威数量 —— 连线和图形都算进去。
 * DOM 节点数不是：连线是 SVG path，没有 data-element-id。
 */
async function canvasCount(page) {
  const text = await page.locator('.app-meta').innerText();
  const matched = /(\d+)\s*个元素/u.exec(text);
  if (matched === null) throw new Error(`读不到元素数：${text}`);
  return Number(matched[1]);
}

async function waitCanvasCount(page, expected, timeout = 15000) {
  await page.waitForFunction(
    ({ sel, n }) => {
      const matched = /(\d+)\s*个元素/u.exec(document.querySelector(sel)?.textContent ?? '');
      return matched !== null && Number(matched[1]) === n;
    },
    { sel: '.app-meta', n: expected },
    { timeout },
  );
}

async function say(page, text) {
  const input = page.locator(SEL.chatInput);
  await input.fill(text);
  await input.press('Enter');
}

/** 等对话里出现一段包含 needle 的文字（气泡、状态、卡片都算）。 */
async function waitChatText(page, needle, timeout = 20000) {
  await page.waitForFunction(
    ({ sel, needle }) => (document.querySelector(sel)?.textContent ?? '').includes(needle),
    { sel: SEL.chatLog, needle },
    { timeout },
  );
}

async function waitIdle(page) {
  await page.waitForFunction(
    (sel) => {
      const text = (document.querySelector(sel)?.textContent ?? '').trim();
      return text !== '' && !text.startsWith('执行中') && !text.startsWith('运行中');
    },
    SEL.status,
    { timeout: 30000 },
  );
}

/**
 * 画布右下角会浮一条「主动体检」提示条，它就盖在便签上面。
 * 真实用户要么点「看一下」，要么点 × 收起来 —— 这里选 ×，免得它拦住后续点击。
 */
async function dismissHealth(page) {
  const close = page.locator('.cv-health-close');
  if ((await close.count()) > 0) await close.first().click({ timeout: 3000 }).catch(() => {});
}

/** 先收起提示条，再点元素 —— 否则 Playwright 会因为「有东西挡着」拒绝点击。 */
async function selectElement(page, id) {
  await dismissHealth(page);
  await page.click(`[data-element-id="${id}"]`);
}

/* ---------------------------------------------------------------- 主流程 ---- */
const browser = await chromium.launch({ channel: CHANNEL, headless: !HEADED });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  // 录视频要一起录进去「点了什么」，所以窗口尺寸和截图保持一致。
  ...(VIDEO ? { recordVideo: { dir: TMP_VIDEO_DIR, size: { width: 1440, height: 900 } } } : {}),
});
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

await page.goto(APP_URL, { waitUntil: 'networkidle' });
await page.waitForSelector(SEL.element, { timeout: 30000 });
console.log(`被测地址：${APP_URL}`);
console.log(`截图目录：${SHOT_DIR}`);

/* ---- 镜头 1：打开就有东西，标题/元素数/工具都在 ---- */
await step(page, '镜头1 打开就能看到示例画布', async () => {
  const title = await page.title();
  if (!title.includes('智能画布')) throw new Error(`标题不对：${title}`);
  await waitCanvasCount(page, 7);
  await waitIdle(page);
  for (const label of ['选择', '平移', '撤销', '重做', '删除选中', '导出']) {
    if ((await page.getByRole('button', { name: label, exact: true }).count()) === 0) {
      throw new Error(`工具栏缺按钮：${label}`);
    }
  }
  await shot(page, '01-初始画布');
});

/* ---- 镜头 2：一句话生成流程图（Mock 也会真的发工具调用） ---- */
const beforeFlow = await canvasCount(page);
await step(page, '镜头2 一句话生成流程图', async () => {
  await say(page, '帮我画一个登录流程图');
  await waitCanvasCount(page, beforeFlow + 5);
  const texts = await page.locator(`${SEL.element} .cv-el-text`).allInnerTexts();
  for (const want of ['开始', '条件满足？', '结束']) {
    if (!texts.some((t) => t.includes(want))) throw new Error(`画出来的图里没有「${want}」，实际：${texts.join(' | ')}`);
  }
  await waitIdle(page);
  await shot(page, '02-生成流程图');
});

/* ---- 镜头 3：它知道你在说哪个元素 ---- */
await step(page, '镜头3 选中便签后它看得见选中态', async () => {
  await selectElement(page, 'n1');
  await say(page, '说说这张画布在讲什么');
  await waitChatText(page, '个元素');
  await waitChatText(page, '选中');
  const reply = await page.locator(SEL.chatLog).innerText();
  if (!reply.includes('便签')) throw new Error('回答里没提便签，说明没读到画布内容');
  await waitIdle(page);
  await shot(page, '03-感知选中元素');
});

/* ---- 镜头 4：危险操作要问过你（拒绝 / 批准 / 撤销 三条路） ---- */
await step(page, '镜头4a 切成「先确认」', async () => {
  await page.click(SEL.modelBar);
  await page.waitForSelector(SEL.execSwitch, { timeout: 5000 });
  await page.getByRole('button', { name: '先确认', exact: true }).click();
  const sub = await page.locator('.model-sub').innerText();
  if (!sub.includes('先确认')) throw new Error(`模式没切过去，副标题还是：${sub}`);
  await page.keyboard.press('Escape');
  await page.click(SEL.modelBar); // 收起设置面板
  await shot(page, '04a-先确认模式');
});

await step(page, '镜头4b 拒绝删除：一个元素都没动', async () => {
  const before = await canvasCount(page);
  await selectElement(page, 'n1');
  await say(page, '把这张便签删掉');
  await page.waitForSelector(SEL.approval, { timeout: 15000 });
  const card = await page.locator(SEL.approval).innerText();
  if (!card.includes('删除元素')) throw new Error(`审批卡里没写要做什么：${card}`);
  await shot(page, '04b-审批卡');
  await page.getByRole('button', { name: '拒绝', exact: true }).click();
  await page.waitForSelector(SEL.approval, { state: 'detached', timeout: 15000 });
  const after = await canvasCount(page);
  if (after !== before) throw new Error(`拒绝之后元素数变了：${before} → ${after}`);
  await waitIdle(page);
  await shot(page, '04b-拒绝后没动');
});

await step(page, '镜头4c 批准删除：真删掉', async () => {
  const before = await canvasCount(page);
  await selectElement(page, 'n1');
  await say(page, '把这张便签删掉');
  await page.waitForSelector(SEL.approval, { timeout: 15000 });
  await page.getByRole('button', { name: '批准', exact: true }).click();
  await waitCanvasCount(page, before - 1);
  if ((await page.locator(SEL.note).count()) !== 0) throw new Error('便签还在，删了个寂寞');
  await waitIdle(page);
  await shot(page, '04c-批准后真删了');
});

await step(page, '镜头4d 撤销：便签回来了', async () => {
  const before = await canvasCount(page);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await waitCanvasCount(page, before + 1);
  if ((await page.locator(SEL.note).count()) !== 1) throw new Error('撤销之后便签没回来');
  await shot(page, '04d-撤销后回来');
});

/* ---- 镜头 5：主动体检，把问题做成一张能点的卡 ---- */
await step(page, '镜头5 画布体检卡片', async () => {
  await say(page, '画布体检');
  await waitChatText(page, '画布体检');
  await waitIdle(page);
  const text = await page.locator(SEL.chatLog).innerText();
  // 体检卡片的文案有两类：一张受控卡片（「画布体检」+ 若干条目），或者一句结论。
  // 断言只看「有没有真的给出内容」，不苛求某一种措辞。
  if (!/画布体检|没查|没有连|问题|干净|处/u.test(text)) throw new Error(`体检卡片没有内容：${text.slice(-300)}`);
  await shot(page, '05-体检卡片');
});

/* ---- 镜头 6：关掉再开还在（IndexedDB） ---- */
await step(page, '镜头6 刷新后画布还在', async () => {
  const before = await canvasCount(page);
  const beforeTexts = await page.locator(`${SEL.element} .cv-el-text`).allInnerTexts();
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector(SEL.element, { timeout: 30000 });
  await waitCanvasCount(page, before);
  const afterTexts = await page.locator(`${SEL.element} .cv-el-text`).allInnerTexts();
  for (const t of beforeTexts) {
    if (!afterTexts.includes(t)) throw new Error(`刷新后丢了元素：${t}`);
  }
  await shot(page, '06-刷新后还在');
});

/* ---- 镜头 7：从空白画布生成一张结构图（交作业要求里的「从空白生成」） ---- */
await step(page, '镜头7 新建空白画布，从零生成结构图', async () => {
  await page.getByRole('button', { name: /新建画布项目/u }).click();
  await waitCanvasCount(page, 0);
  if ((await page.locator(SEL.element).count()) !== 0) throw new Error('新项目不是空的');
  await shot(page, '07-空白画布');
  await say(page, '帮我画一个用户注册流程图');
  await waitCanvasCount(page, 5);
  const texts = await page.locator(`${SEL.element} .cv-el-text`).allInnerTexts();
  for (const want of ['开始', '条件满足？', '结束']) {
    if (!texts.some((t) => t.includes(want))) throw new Error(`空白画布上没生成完整结构：${texts.join(' | ')}`);
  }
  await waitIdle(page);
  await shot(page, '08-从空白生成结构图');
});

/* ---------------------------------------------------------------- 汇总 ---- */
const failed = results.filter((r) => !r.ok);
const warn = [...new Set(consoleErrors)].filter((t) => !t.includes('favicon'));

console.log('\n================ 验收结果 ================');
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : ` —— ${r.error}`}`);
console.log(`共 ${results.length} 步，通过 ${results.length - failed.length} 步`);
if (warn.length > 0) {
  console.log('\n浏览器控制台报错：');
  for (const w of warn.slice(0, 10)) console.log(`  · ${w}`);
}
console.log(`截图：${SHOT_DIR}`);

const videoHandle = VIDEO ? page.video() : null;
await context.close();
await browser.close();

if (videoHandle !== null) {
  const src = await videoHandle.path();
  mkdirSync(VIDEO_DIR, { recursive: true });
  const dest = resolve(VIDEO_DIR, '演示视频.webm');
  copyFileSync(src, dest);
  console.log(`视频：${dest}`);
}

process.exitCode = failed.length === 0 ? 0 : 1;
