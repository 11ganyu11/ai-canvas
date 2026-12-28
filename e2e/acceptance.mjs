import { chromium, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const shots = resolve(root, process.env.E2E_SHOTS ?? 'docs/验收截图');
const videoDir = resolve(root, process.env.E2E_VIDEO_DIR ?? 'docs/演示视频');

export function button(scope, name) {
  return scope.getByRole('button', { name, exact: true });
}

// 主画布、审批预览、图表主题预览都渲染 CanvasView，计数必须限定在主画布。
export async function checkCanvas(page, nodes, lines) {
  const canvas = page.locator('.canvas-shell');
  await expect(page.locator('.header-stat')).toHaveText(new RegExp('^' + (nodes + lines) + ' 元素 · 选 [0-9]+$'));
  await expect(canvas.locator('[data-element-id]')).toHaveCount(nodes);
  await expect(canvas.locator('path.cv-connector')).toHaveCount(lines);
}

export async function newProject(page) {
  await button(page, '新建画布').click();
  await checkCanvas(page, 0, 0);
  await expect(page.locator('.chat-log .bubble, .chat-log .tool-group')).toHaveCount(0);
}

export async function send(page, text) {
  const turns = page.locator('.chat-log .bubble.is-user');
  const before = await turns.count();
  const input = page.getByLabel('对 Agent 说', { exact: true });
  await input.fill(text);
  await input.press('Enter');
  // 防止读到上一轮的「完成」。
  await expect(turns).toHaveCount(before + 1);
  await expect(turns.last()).toHaveText(text);
}

export async function completed(page) {
  await expect(page.locator('.chat-status')).toHaveText('完成', { timeout: 15000 });
  await expect(page.locator('.chat-log .bubble.is-error, .run-toggle.is-failed')).toHaveCount(0);
}

export async function runAcceptance(name, run, { localGateway = false, videoName = name } = {}) {
  const temp = await mkdtemp(resolve(tmpdir(), 'modian-e2e-'));
  const record = process.env.E2E_VIDEO === '1';
  let server, browser, context, page, video;
  const errors = [];
  let succeeded = false;
  let current = '启动';
  let passed = 0;
  try {
    await mkdir(shots, { recursive: true });
    let url = process.env.APP_URL;
    if (!url) {
      // 预览使用独立构建、随机端口。仅模型测试进程允许本机假网关。
      if (localGateway) process.env.LLM_PROXY_ALLOWED_HOSTS = '127.0.0.1';
      const config = { root, logLevel: 'error', build: { outDir: resolve(temp, 'dist') } };
      console.log('正在构建验收版本…');
      await build(config);
      server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, cors: false } });
      url = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
    }
    console.log('被测地址', url, '\n截图目录', shots);
    const launcher = process.env.PLAYWRIGHT_PATH
      ? createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH).chromium
      : chromium;
    const channel = process.env.PW_CHANNEL ?? 'chrome';
    browser = await launcher.launch({
      channel: channel === 'chromium' ? undefined : channel,
      headless: process.env.E2E_HEADED !== '1',
    });
    const viewport = { width: 1440, height: 900 };
    context = await browser.newContext({
      viewport,
      ...(record ? { recordVideo: { dir: temp, size: viewport } } : {}),
    });
    page = await context.newPage();
    video = page.video();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.header-stat')).toContainText('元素', { timeout: 15000 });

    async function shot(file) {
      // 左栏索引延迟写入。等计数一致、临时通知消失后再截，避免成片里还显示「画布是空的」。
      await expect(page.locator('.canvas-toast')).toBeHidden();
      const total = await page.locator('.canvas-shell [data-element-id], .canvas-shell path.cv-connector').count();
      await expect(page.locator('[aria-current="true"] .proj-meta')).toHaveText(total + ' 个元素');
      await page.screenshot({ path: resolve(shots, file + '.png'), animations: 'disabled' });
    }
    // 各镜头共用同一份画布。前置步骤失败时立即保留现场，避免后续连锁误报。
    async function step(title, action) {
      current = title;
      await action();
      if (errors.length) throw new Error([...new Set(errors)].join('\n'));
      passed++;
      console.log('✓', title);
    }
    await run({ page, step, shot });
    succeeded = true;
  } catch (error) {
    console.error('✗ ' + name + '验收失败于「' + current + '」，此前通过 ' + passed + ' 步');
    if (page) {
      await page.screenshot({ path: resolve(shots, 'FAILED-' + name + '.png') }).catch(() => {});
      console.error(await page.locator('.chat-status, .bubble.is-error').allTextContents().catch(() => []));
    }
    throw error;
  } finally {
    try {
      await context?.close();
      if (video) {
        await mkdir(videoDir, { recursive: true });
        await video.saveAs(resolve(videoDir, (succeeded ? '' : 'FAILED-') + videoName + '.webm'));
      }
    } finally {
      await Promise.all([browser?.close(), server?.close()]);
      await rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  console.log(name + '验收通过，共 ' + passed + ' 步');
}
