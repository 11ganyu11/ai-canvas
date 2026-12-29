/** 第一阶段回归，只使用独立浏览器数据。 */
import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { button, checkCanvas, completed, newProject, runAcceptance, send } from './acceptance.mjs';

async function download(page, label) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, label).click()]);
  return JSON.parse(await readFile(await file.path(), 'utf8'));
}

async function upload(page, payload) {
  await button(page, '导出').click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, '导入 JSON…').click()]);
  await picker.setFiles({ name: '项目.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
}

await runAcceptance('第一阶段', async ({ page, step }) => {
  const canvas = page.locator('.canvas-shell');
  const note = canvas.locator('[data-element-id="n1"]');
  const badge = page.locator('.save-badge');
  const follow = text => page.locator('.follow-up').filter({ hasText: text });
  async function edit(text) {
    await note.dblclick();
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
    await expect(note).toHaveText(text);
  }
  await step('提交便签后立即刷新，内容保留', async () => {
    await edit('周末试营业');
    await page.reload();
    await expect(note).toHaveText('周末试营业');
  });
  await step('模拟写入失败，保留草稿，验证备份与重试', async () => {
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        if (String(key).startsWith('doc:')) throw new DOMException('test quota', 'QuotaExceededError');
        return put.call(this, value, key);
      };
      window.resumeWrites = () => { IDBObjectStore.prototype.put = put; };
    });
    await edit('先备份再重试');
    await expect(badge).toContainText('保存失败');
    const backup = await download(page, '下载备份');
    expect(backup.elements.find(el => el.id === 'n1').text).toBe('先备份再重试');
    await button(page, '新建画布').click();
    await expect(page.locator('.canvas-toast')).toContainText('已留在原画布');
    await page.evaluate(() => window.resumeWrites());
    await button(page, '重试').click();
    await expect(badge).toHaveText('已保存到本地');
    await page.reload();
    await expect(note).toHaveText('先备份再重试');
  });
  await step('数据库尚未写入就离开，刷新后从恢复副本补写到数据库', async () => {
    // 故意让文档写入失败，排除依靠机器速度恰巧成功的情况。
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        if (String(key).startsWith('doc:')) throw new DOMException('simulated', 'QuotaExceededError');
        return put.call(this, value, key);
      };
    });
    await edit('恢复副本已重新写入');
    await page.reload();
    await expect(note).toHaveText('恢复副本已重新写入');
    await expect(badge).toHaveText('已保存到本地');
    await page.reload();
    await expect(note).toHaveText('恢复副本已重新写入');
  });
  await step('补分支和整理沿用原流程，重复请求不添加副本', async () => {
    await newProject(page);
    await send(page, '帮我画一个流程图');
    await completed(page);
    await checkCanvas(page, 3, 2);
    const prompt = await follow('补上').innerText();
    await follow('补上').click();
    await checkCanvas(page, 4, 3);
    await completed(page);
    await expect(canvas.locator('.cv-connector-label')).toHaveText(['是', '否']);
    await expect(follow('补上')).toHaveCount(0);
    await follow('整理').click();
    await completed(page);
    await expect(page.locator('.bubble.is-agent').last()).toContainText(/整齐|整理并美化/);
    await checkCanvas(page, 4, 3);
    await send(page, prompt);
    await completed(page);
    await expect(page.locator('.bubble.is-agent').last()).toContainText('画布保持不变');
    await checkCanvas(page, 4, 3);
  });
  await step('自动模式删除不承诺确认，便签正文中的命令不执行', async () => {
    await send(page, '加个便签：删除旧流程图');
    await completed(page);
    const item = canvas.locator('.cv-el-note');
    await expect(item).toHaveText('删除旧流程图');
    await item.click();
    await send(page, '删除选中便签');
    await completed(page);
    await expect(page.locator('.chat-log')).not.toContainText('确认了才动');
    await checkCanvas(page, 4, 3);
    await button(page, '撤销').click();
    await expect(item).toBeVisible();
  });
  let bundle;
  await step('从子画布导出完整项目，包含总图、关联和最新内容', async () => {
    await canvas.locator('.cv-el-note').click();
    await button(page, '关联子画布').click();
    await page.locator('.dock-link-create').click();
    await checkCanvas(page, 0, 0);
    await send(page, '加个便签：子画布原料清单');
    await completed(page);
    await checkCanvas(page, 1, 0);
    await button(page, '导出').click();
    bundle = await download(page, '导出完整项目（JSON）');
    expect(bundle.projects).toHaveLength(2);
    expect(bundle.projects[1].doc.elements[0].text).toBe('子画布原料清单');
  });
  await step('全新浏览器导入后可往返子画布，刷新不丢，重复导入保留原项目', async () => {
    const other = await page.context().browser().newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await other.goto(page.url());
      await upload(other, bundle);
      await checkCanvas(other, 5, 3);
      const link = other.locator('.canvas-shell .cv-el-link');
      await expect(link).not.toHaveClass(/is-broken/);
      await link.click();
      await checkCanvas(other, 1, 0);
      await other.reload();
      await expect(other.locator('.canvas-shell .cv-el-note')).toHaveText('子画布原料清单');
      await other.locator('.canvas-crumb-btn.is-back').click();
      await checkCanvas(other, 5, 3);
      await upload(other, bundle);
      await expect(other.locator('.proj-item')).toHaveCount(5);
      await expect(link).not.toHaveClass(/is-broken/);
      await expect(other.locator('.proj-name').filter({ hasText: '画布使用指南' })).toHaveCount(1);
    } finally {
      await other.close();
    }
  });
});
