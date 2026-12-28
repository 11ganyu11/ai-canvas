/** npm run test:model · 通过真实 HTTP 代理测试 OpenAI 兼容协议，默认自动启停本地模拟网关。 */
import { expect } from '@playwright/test';
import { button, checkCanvas, completed, newProject, runAcceptance, send } from './acceptance.mjs';
import { startFakeLlm } from './fake-llm.mjs';

const model = 'fake-openai-model';
const gateway = process.env.LLM_URL ? null : await startFakeLlm();
const baseUrl = process.env.LLM_URL ?? 'http://127.0.0.1:' + gateway.address().port + '/v1';

async function testProtocol({ page, step, shot }) {
  await step('1 在应用设置中检测并保存 OpenAI 兼容连接', async () => {
    await button(page, '打开设置').click();
    const settings = page.getByRole('dialog', { name: '应用设置' });
    await button(settings, '真实模型（OpenAI 兼容）').click();
    const name = settings.getByLabel('模型名', { exact: true });
    await name.fill(model);
    await name.press('Tab');
    await settings.getByLabel('API Key', { exact: true }).fill('sk-fake-for-test');
    await settings.getByLabel('Base URL', { exact: true }).fill(baseUrl);
    await button(settings, '测试连接').click();
    await expect(settings.locator('.settings-probe-msg')).toContainText('连上了');
    await button(settings, '保存连接').click();
    await expect(button(settings, '保存连接')).toBeDisabled();
    await button(settings, '关闭设置').click();
    await expect(page.locator('.model-label strong')).toHaveText(model);
  });

  await step('2 新建空白画布，确认模型设置生效', async () => {
    await newProject(page);
    await expect(page.locator('.model-label strong')).toHaveText(model);
  });

  await step('3 检查两轮 SSE、创建工具调用和对应的成功回执', async () => {
    const streams = [];
    // 排除「换一批建议」发起的非流式请求。
    page.on('response', response => {
      const req = response.request();
      if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/llm/chat/completions') return;
      const body = req.postDataJSON();
      if (body.stream === true) streams.push({ response, body });
    });
    await send(page, '随便建一个框');
    await completed(page);
    expect(streams).toHaveLength(2);
    for (const { response, body } of streams) {
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain('text/event-stream');
      expect(body.model).toBe(model);
      expect(await response.text()).toContain('data: [DONE]');
    }
    const [first, second] = streams;
    expect(first.body.tools.map(t => t.function.name)).toContain('create_elements');
    expect(await first.response.text()).toContain('tool_calls');
    const [assistant, receipt] = second.body.messages.slice(-2);
    expect(assistant.role).toBe('assistant');
    expect(assistant.tool_calls[0].function.name).toBe('create_elements');
    expect(receipt).toMatchObject({ role: 'tool', tool_call_id: assistant.tool_calls[0].id });
    expect(JSON.parse(receipt.content).ok).toBe(true);
    await expect(page.locator('.chat-log .bubble.is-agent').last()).toContainText('本地测试网关已收到工具回执');
  });

  await step('4 确认生成了一个矩形并可撤销', async () => {
    await checkCanvas(page, 1, 0);
    await expect(page.locator('.canvas-shell .cv-el-shape-rect')).toHaveText('工具调用成功');
    await button(page, '全览').click();
    await shot('09-真实模型链路');
    await button(page, '撤销').click();
    await checkCanvas(page, 0, 0);
  });
}

try {
  await runAcceptance('模型协议', testProtocol, { localGateway: true });
} finally {
  gateway?.close();
}
