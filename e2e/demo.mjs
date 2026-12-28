/** npm run test:e2e · 全新浏览器上下文，离线 Mock。运行选项见 README。 */
import { expect } from '@playwright/test';
import { button, checkCanvas, completed, newProject, runAcceptance, send } from './acceptance.mjs';

await runAcceptance('画布', async ({ page, step, shot }) => {
  const canvas = page.locator('.canvas-shell');
  const note = canvas.locator('[data-element-id="n1"]');
  const edited = '周五前完成流程图初稿';
  const progress = page.getByRole('region', { name: '指南进度' });
  const chat = page.locator('.chat-log');
  const reply = chat.locator('.bubble.is-agent').last();
  const approval = page.getByRole('region', { name: '等待确认' });
  const preview = page.getByRole('dialog', { name: '整轮方案预览' });
  const status = page.locator('.header-stat');
  const flowPrompt = '帮我画一个流程图';

  // 比对每个节点的身份、文字、位置和尺寸，以及每条连线路径，不依赖选择态或视口缩放。
  function snapshot() {
    return canvas.evaluate(root => ({
      nodes: [...root.querySelectorAll('[data-element-id]')].map(el => [
        el.dataset.elementId, el.querySelector('.cv-el-text').textContent,
        el.style.left, el.style.top, el.style.width, el.style.height,
      ]),
      paths: [...root.querySelectorAll('path.cv-connector')].map(el => el.getAttribute('d')),
    }));
  }

  async function checkFlow() {
    for (const text of ['开始', '条件满足？', '结束']) {
      await expect(canvas.getByText(text, { exact: true })).toBeVisible();
    }
    await expect(canvas.locator('.cv-connector-label')).toHaveText('是');
    await button(page, '全览').click();
  }

  async function openDeletion() {
    await note.click();
    await expect(note).toHaveClass(/is-selected/);
    await expect(status).toContainText('选 1');
    await send(page, '把这张便签删掉');
    await expect(approval).toContainText('本轮方案待确认');
    await approval.getByRole('button', { name: /展开预览与明细/ }).click();
    await expect(preview).toBeVisible();
    await expect(preview.locator('.review-changes li')).toHaveCount(1);
    await expect(preview.locator('.review-changes')).toContainText('删除便签');
    await expect(preview.locator('.review-changes')).toContainText(edited);
    await expect(preview.locator('[data-element-id="n1"]')).toHaveCount(0);
    await expect(note).toHaveText(edited);
  }

  await step('1 使用指南 · 双击改字、连线、填入并发送练习', async () => {
    await expect(page).toHaveTitle(/墨点/);
    await expect(page.locator('.model-label')).toContainText('本地 Mock');
    await expect(canvas.getByText('画布使用指南', { exact: true })).toBeVisible();
    await checkCanvas(page, 18, 2);
    for (const label of ['选择', '平移', '连线', '撤销', '重做', '导出', '图表主题']) {
      await expect(button(page, label)).toBeVisible();
    }
    await expect(progress).toContainText('0 / 3');
    await shot('01-初始画布');

    const original = await note.innerText();
    await note.dblclick();
    await expect(note.locator('[contenteditable="true"]')).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(original);
    await page.keyboard.insertText(edited);
    await page.keyboard.press('Enter');
    await expect(note).toHaveText(edited);
    await expect(progress).toContainText('1 / 3');
    await page.keyboard.press('c');
    await canvas.getByText('计划', { exact: true }).click();
    await canvas.getByText('执行', { exact: true }).click();
    await expect(progress).toContainText('2 / 3');
    await checkCanvas(page, 18, 3);

    await button(progress, '填入 AI 练习指令').click();
    const input = page.getByLabel('对 Agent 说');
    await expect(input).toHaveValue('加个便签：周五前和团队分享初稿');
    await expect(chat.locator('.bubble.is-user')).toHaveCount(0);
    await input.press('Enter');
    await expect(progress).toContainText('3 / 3');
    await completed(page);
    await checkCanvas(page, 19, 3);
    await expect(canvas.getByText('周五前和团队分享初稿', { exact: true })).toBeVisible();
  });

  await step('2 生成三个节点和两条连线', async () => {
    await send(page, flowPrompt);
    await completed(page);
    await checkCanvas(page, 22, 5);
    await checkFlow();
    await shot('02-生成流程图');
  });

  await step('3 助手感知选中的便签与当前元素总数', async () => {
    await note.click();
    await expect(note).toHaveClass(/is-selected/);
    await expect(status).toContainText('选 1');
    await send(page, '说说这张画布在讲什么');
    await completed(page);
    await expect(reply).toContainText('27 个元素');
    await expect(reply).toContainText('2 个便签');
    await expect(reply).toContainText('选中了 1 个');
    await shot('03-感知选中元素');
  });

  await step('4a 设置先确认', async () => {
    await button(page, '打开设置').click();
    const settings = page.getByRole('dialog', { name: '应用设置' });
    await button(settings, '先确认').click();
    await expect(page.locator('.model-sub')).toContainText('先确认');
    await shot('04a-先确认模式');
    await button(settings, '关闭设置').click();
  });

  const beforeDelete = await snapshot();
  await step('4b 展开整轮预览并拒绝，原图保持不变', async () => {
    await openDeletion();
    expect(await snapshot()).toEqual(beforeDelete);
    await shot('04b-审批卡');
    await button(preview, '返回对话').click();
    await button(approval, '拒绝').click();
    await expect(approval).toHaveCount(0);
    await completed(page);
    await expect(reply).toContainText('已拒绝本轮方案');
    expect(await snapshot()).toEqual(beforeDelete);
    await shot('04b-拒绝后没动');
  });

  await step('4c 批准整轮方案，只删除目标便签', async () => {
    await openDeletion();
    await button(preview, '批准整轮方案').click();
    await expect(approval).toHaveCount(0);
    await completed(page);
    await checkCanvas(page, 21, 5);
    await expect(note).toHaveCount(0);
    expect(await snapshot()).toEqual({
      ...beforeDelete, nodes: beforeDelete.nodes.filter(([id]) => id !== 'n1'),
    });
    await expect(reply).toContainText('已应用整轮方案');
    await shot('04c-批准后真删了');
  });

  await step('4d 一次撤销恢复原图', async () => {
    await button(page, '撤销').click();
    await expect(note).toHaveText(edited);
    await checkCanvas(page, 22, 5);
    expect(await snapshot()).toEqual(beforeDelete);
    await shot('04d-撤销后回来');
  });

  await step('5 体检返回交互卡片，无需审批且不改画布', async () => {
    await send(page, '画布体检');
    await completed(page);
    const card = chat.locator('.surface').filter({ hasText: '画布体检' });
    await expect(card.locator('.surface-title')).toHaveText('画布体检');
    await expect(button(card, '让它一起改掉')).toBeEnabled();
    await expect(approval).toHaveCount(0);
    expect(await snapshot()).toEqual(beforeDelete);
    await shot('05-体检卡片');
  });

  await step('6 刷新恢复画布、对话、工具执行记录及操作日志', async () => {
    await expect(page.locator('.save-badge')).toHaveAttribute('data-saved', 'true');
    const questions = await chat.locator('.bubble.is-user').allTextContents();
    const runs = await chat.locator('.run-text').allTextContents();
    expect(runs.length).toBeGreaterThan(0);
    const log = page.getByRole('button', { name: /操作日志/ });
    await log.click();
    const groups = page.locator('.log-group-head');
    await expect(page.locator('.log-group.is-agent').first()).toBeVisible();
    const entries = await groups.allTextContents();
    await page.reload();
    await checkCanvas(page, 22, 5);
    await expect.poll(snapshot).toEqual(beforeDelete);
    await expect(chat.locator('.bubble.is-user')).toHaveText(questions);
    await expect(chat.locator('.run-text')).toHaveText(runs);
    await expect(chat.locator('.bubble.is-agent').filter({ hasText: '已应用整轮方案' })).toBeVisible();
    await log.click();
    await expect(groups).toHaveText(entries);
    await button(page, '全览').click();
    await shot('06-刷新后还在');
  });

  await step('7 空白项目生成、整轮撤销重做、图表主题与夜间模式', async () => {
    await newProject(page);
    await expect(page.locator('.model-sub')).toContainText('先确认');
    await shot('07-空白画布');
    await send(page, '帮我画一个包含判断节点的流程图');
    await approval.getByRole('button', { name: /展开预览与明细/ }).click();
    await expect(preview.locator('.review-changes li')).toHaveCount(5);
    await checkCanvas(page, 0, 0);
    await button(preview, '批准整轮方案').click();
    await completed(page);
    await checkCanvas(page, 3, 2);
    await checkFlow();
    const generated = await snapshot();
    await button(page, '撤销').click();
    await checkCanvas(page, 0, 0);
    await button(page, '重做').click();
    await checkCanvas(page, 3, 2);
    expect(await snapshot()).toEqual(generated);

    const themes = page.getByRole('dialog', { name: '图表主题' });
    const start = scope => scope.locator('.cv-el-shape-ellipse');
    const color = scope => start(scope).evaluate(el => getComputedStyle(el).backgroundColor);
    const original = await color(canvas);
    await button(page, '图表主题').click();
    await button(themes, '松林').click();
    await expect.poll(() => color(themes)).not.toBe(original);
    const chosen = await color(themes);
    expect(await color(canvas)).toBe(original);
    await button(themes, '应用主题').click();
    await expect(start(canvas)).toHaveCSS('background-color', chosen);
    expect(await snapshot()).toEqual(generated);
    await shot('08-从空白生成结构图');
    await button(page, '撤销').click();
    await expect(start(canvas)).toHaveCSS('background-color', original);
    await expect(page.locator('.save-badge')).toHaveAttribute('data-saved', 'true');

    await button(page, '打开设置').click();
    await page.getByRole('tab', { name: '画布与通用' }).click();
    await button(page, '夜间').click();
    await button(page, '关闭设置').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // 无自定义填色的节点跟随界面主题。比较夜间模式刷新前后的实际颜色。
    const nightColor = await color(canvas);
    await page.reload();
    await checkCanvas(page, 3, 2);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(start(canvas)).toHaveCSS('background-color', nightColor);
  });
}, { videoName: '演示视频' });
