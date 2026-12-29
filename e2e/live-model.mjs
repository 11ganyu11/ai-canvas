/** 使用真实推理服务验收两轮对话和审批。与固定回执的 test:model 完全分开。 */
import { expect } from '@playwright/test';
import { loadEnv } from 'vite';
import { button, checkCanvas, completed, newProject, runAcceptance, send } from './acceptance.mjs';

const { LLM_BASE_URL: base, LLM_API_KEY: key, LLM_MODEL: model } = loadEnv('test', process.cwd(), 'LLM_');
if (!base || !model || model === 'fake-openai-model') {
  throw new Error('请配置 LLM_BASE_URL 和 LLM_MODEL，使用支持工具调用的真实模型。');
}
const endpoint = new URL(base);
const local = endpoint.hostname === '127.0.0.1';
if (!local && (!key || endpoint.protocol !== 'https:')) throw new Error('远程模型需要 HTTPS 和 LLM_API_KEY。');
if (process.env.APP_URL) throw new Error('真实模型验收需使用独立构建，请先取消 APP_URL。');

await runAcceptance('真实模型多轮协作', async ({ page, step, shot }) => {
  const canvas = page.locator('.canvas-shell');
  const original = '桂花拿铁 30 杯';
  const changed = '桂花拿铁 40 杯';
  const control = '美式咖啡 20 杯';
  const note = canvas.locator('.cv-el-note').first();
  const other = canvas.locator('.cv-el-note').last();
  const approval = page.getByRole('region', { name: '等待确认' });
  const preview = page.getByRole('dialog', { name: '整轮方案预览' });
  const first = '只读取我选中的那张便签，原样回复它的完整文字，不要修改画布。';
  const turns = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname !== '/llm/chat/completions') return;
    const body = response.request().postDataJSON();
    if (body.stream === true) turns.push({ body, status: response.status() });
  });

  await step('准备独立测试数据并启用先确认模式', async () => {
    await newProject(page);
    // 通过单图导入建立两个固定样本，模型开始时对话为空。
    const elements = [original, control].map((text, i) => ({
      id: 'note-' + i, type: 'note', text, x: 70 + 245 * i, y: 140, width: 200, height: 115,
      rotation: 0, style: {}, z: i, meta: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
    }));
    await button(page, '导出').click();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, '导入 JSON…').click()]);
    await picker.setFiles({ name: 'sample.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ id: 'sample', title: '试营业', schemaVersion: 1, elements })) });
    await checkCanvas(page, 2, 0);
    await button(page, '打开设置').click();
    const settings = page.getByRole('dialog', { name: '应用设置' });
    await button(settings, '先确认').click();
    await button(settings, '真实模型（OpenAI 兼容）').click();
    const name = settings.getByLabel('模型名', { exact: true });
    await name.fill(model);
    await name.press('Tab');
    await settings.getByLabel('Base URL', { exact: true }).fill(base);
    await settings.getByLabel('API Key', { exact: true }).fill(key || 'local');
    await button(settings, '保存连接').click();
    await button(settings, '关闭设置').click();
    await expect(page.locator('.model-label strong')).toHaveText(model);
    await expect(page.locator('.model-sub')).toContainText('先确认');
  });
  await step('第一轮只读选中便签，另一张作为对照', async () => {
    await note.click();
    await expect(note).toHaveClass(/is-selected/);
    await send(page, first);
    await expect(page.locator('.chat-status')).toHaveText('完成', { timeout: 120000 });
    await completed(page);
    await expect(page.locator('.bubble.is-agent').last()).toContainText(original);
    await expect(approval).toHaveCount(0);
    await expect(note).toHaveText(original);
    await expect(other).toHaveText(control);
    expect(turns.length).toBeGreaterThan(0);
    await shot('live-01-读取选中便签');
  });
  await step('第二轮沿用上文，核对真实工具回执与预览，批准前原图不动', async () => {
    const start = turns.length;
    // 取消选择后再追问，确保上一轮对话确实能用于定位目标。
    await canvas.click({ position: { x: 80, y: 360 } });
    await expect(note).not.toHaveClass(/is-selected/);
    await send(page, '刚才那款饮品再加 10 杯。直接把上一轮读到的那张便签改成新的总杯数，保留原来的文字格式，其他内容不动。');
    await expect(approval.or(page.locator('.bubble.is-error')).or(page.locator('.chat-status').filter({ hasText: /^完成$/ })).first()).toBeVisible({ timeout: 120000 });
    await expect(approval).toBeVisible();
    expect(turns.every(t => t.status === 200 && t.body.model === model)).toBe(true);
    const history = turns[start].body.messages;
    expect(history.some(m => m.role === 'user' && m.content === first)).toBe(true);
    expect(history.some(m => m.role === 'assistant' && m.content?.includes(original))).toBe(true);
    const receipts = turns.at(-1).body.messages;
    const call = receipts.flatMap(m => m.tool_calls ?? []).find(c => c.function.name === 'update_elements');
    expect(call).toBeDefined();
    const receipt = receipts.find(m => m.role === 'tool' && m.tool_call_id === call.id);
    expect(JSON.parse(receipt.content).ok).toBe(true);
    await approval.getByRole('button', { name: /展开预览与明细/ }).click();
    await expect(preview.locator('.review-changes li')).toHaveCount(1);
    await expect(preview.locator('.review-changes del')).toHaveText(original);
    await expect(preview.locator('.review-changes span')).toHaveText(changed);
    await expect(note).toHaveText(original);
    await expect(other).toHaveText(control);
    await shot('live-02-整轮预览');
  });
  await step('批准修改后一次撤销，核对两张便签', async () => {
    await button(preview, '批准整轮方案').click();
    await completed(page);
    await expect(note).toHaveText(changed);
    await expect(other).toHaveText(control);
    await shot('live-03-批准后');
    await button(page, '撤销').click();
    await checkCanvas(page, 2, 0);
    await expect(note).toHaveText(original);
    await expect(other).toHaveText(control);
    await shot('live-04-撤销后');
    console.log('模型', model, '流式请求', turns.length, '次');
  });
}, { localGateway: local });
