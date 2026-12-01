# Bug 盘点（审计基线 `ff99497`；26 条已全部修复，见下方修复记录）

三路审计（画布数据层 / Agent 层 / UI 交互层）+ 真机复现。
「验证」一栏：**实测** = 我在浏览器里复现过；**代码** = 读代码路径确定；**疑** = 机制成立但没复现。

---

> **修复记录（2026-12-01）**：下面 26 条已全部修复。`4675a81` 修严重 1–5；`0803bf5` 修中等 6–18 的大部分；随后又把 `AbortSignal` 一路传进向量检索（`4675a81` 之后的一笔），点「停止」能真的掐断当前这一批。每条都有对应的单元测试，`npm run verify` 1738 → 1786 用例全绿。


## 严重
（会丢数据 / 坏会话 / 安全）

### 1. 删掉「不是当前打开」的项目，自动保存永久停摆
- `src/ui/App.tsx:997-1007`（配合 `:714-724` 的 effect，deps 是 `[store, backend, currentProjectId]`）
- 触发：项目面板里删一个非当前项目。
- 原因：这条分支 `autosaveRef.current = null` 之后直接 `return`，而 `currentProjectId` 没变 → effect 不重跑 → 再也不订阅。此后所有编辑只在内存里，列表照常更新（元素数是另一条 effect 写的），静默丢。
- 验证：代码。

### 2. 真实模型下「停止 / 步数到顶 / 审批被新消息作废」都会留下没配对的 tool_calls，之后每次请求 400
- `src/agent/session.ts:242`、`:272`、`:396-400`、`:467`；`src/agent/runtime/openai.ts:297-346`（`toOpenAIMessages` 不做配对修复）
- 触发：模型一次返回 ≥2 个工具调用，执行到一半点停止 / 撞上步数上限 / 审批卡挂起时直接发新消息。
- 原因：带 `tool_calls` 的 assistant 消息先入 `messages`，tool 结果后补；上面三条路径在补之前就 `return`/`break`。下一轮发给网关 → 400（`MODEL_ERROR`，不可恢复），而 `messages` 没有删除接口，会话永久坏掉。
- 验证：代码；`session.test.ts` 里那两条测试正好把这个坏状态断言成预期（mock runtime 不走 `toOpenAIMessages`，所以测不出来）。

### 3. 缩放会把自动长高的文本框越撑越高，而且进撤销栈
- `src/ui/CanvasView.tsx:332-361`：`range.getBoundingClientRect().height` 量的是**屏幕像素**（含 `.cv-world` 的 `scale(zoom)`），却直接当成世界坐标写进 `height`；`setViewport` 会改 `doc` → 这个 effect 每次缩放都重跑。
- 触发：画布上有默认「自动长高」的文本元素时，往大里缩放（滚轮/加号）。
- 实测：新建文本 44px → 缩到 195% 后存成 47px；demo 的标题 `40px` → 缩到 800% 后存成 `260px`（= 32.5 × 8），刷新也回不去（只长不缩）。每涨一次还写一条 `system` patch 进日志与撤销栈。
- 验证：实测。

### 4. 跨机器协作：patch 编号和元素 id 都是各机从 1 数，互相丢/覆盖
- `src/canvas/http-sync.ts:52-53`、`:80-83`（用 patch.id 做 `seen`）；`src/canvas/store.ts:229-236`（`s-1`/`n-1` 每个实例都从 1 起）
- 触发：`?room=x` 两台机器各画几笔。
- 后果：对方编号相同的 patch 被当成「已处理」直接跳过且 `since` 已推进（不会重来）；元素撞 id 时 update 按 `updatedAt` 覆盖你的、add 抛 `DUPLICATE_ID` 让整条 patch 报废。
- 验证：代码（双机未实测）。

### 5. 导出 SVG 不转义 style 值：导入的 JSON 能注入 `<script>`
- `src/canvas/export.ts:38-40`（`fill="${fill}" …` 直接拼）；`escapeXml` 只用在文本节点（`:111`）；`src/canvas/persistence.ts:120-124` 不校验 style 值。
- 触发：导入 `style.fill = '/><script>alert(1)</script><rect x="'` 的画布 JSON，再导出 SVG 并打开。
- 验证：代码（审计脚本已跑出注入串）。

---

## 中等（功能坏但不丢数据 / 有绕法）

| # | 结论 | 位置 | 触发 | 验证 |
|---|---|---|---|---|
| 6 | 中文输入法选词按回车，把半句话直接发给 Agent | `src/ui/ChatPanel.tsx:838`（全仓无 `isComposing`） | 拼音打字按回车选词 | 代码 |
| 7 | 右键按下元素即进入拖动，手抖 1px 就把元素挪进撤销栈 | `src/ui/CanvasView.tsx:473-477`（只挡中键） | 右键开菜单时轻微移动 | 实测（右拖 45px 元素平移 40px，撤销栈 +1） |
| 8 | 重做复用同一个 patch id → 不广播、日志出现重复 id | `src/canvas/store.ts:816-826`；`src/canvas/sync.ts:102-110` | A 改一笔→撤销→重做，B 端不动 | 代码 |
| 9 | 一键整理：层距写死 92px、簇高度少算一层，相连便签重叠 | `src/canvas/tidy.ts:292`、`:498-500` | 两个便签连线后点「一键整理」 | 实测（脚本：重叠 28px，跨簇重合 24px） |
| 10 | 非选择模式下双击元素也能进文字编辑，随后画布全部点不动 | `src/ui/CanvasView.tsx:1237-1240`（另两处都有 `mode !== 'select'` 守卫） | 「矩形」模式下双击已有元素 | 代码 |
| 11 | 选区残留已不存在的 id 时，Delete/删除按钮整批失败 | `src/canvas/store.ts:688-692`；`src/ui/App.tsx:625-630` | 全选→撤销；或导入 JSON 换掉内容；或协作时对方删了选中项 | 实测（抛 `ELEMENT_NOT_FOUND`） |
| 12 | 导出与屏幕不一致：连线丢样式/起点箭头、自由端点连线整条消失、便签永远黄底 | `src/canvas/export.ts:186-213`、`:41-43` | 改连线颜色粗细、双向箭头、便签换底色后导出 | 代码 |
| 13 | 审批卡残留 + `pump` 无重入：点旧卡的「批准」会把 `busy` 提前复位 | `src/ui/ChatPanel.tsx:326-328`、`:374-376` | 审批挂起→发新消息→点旧卡批准 | 疑 |
| 14 | 中继重启/房间被清后 seq 归零，客户端 `since` 只增不减 → 之后收不到 | `server/sync.mjs:42-50`、`:175-183`；`src/canvas/http-sync.ts:81` | 重启 `npm run sync` 后继续画 | 代码 |
| 15 | 改大小拖到一半按 Delete，松手抛未捕获异常 | `src/ui/CanvasView.tsx:807`、`:841`（resize 分支缺「元素还在吗」守卫） | 拖着手柄去按 Delete | 疑 |
| 16 | 正在编辑的元素被外部删掉后 `editing` 永不清理，画布交互卡死 | `src/ui/CanvasView.tsx:1270-1273`（唯一清理点） | 两个标签页：A 编辑、B 删除 | 疑 |
| 17 | 「停止」不能中止进行中的向量检索（每批 30s 串行） | `src/agent/tools/search-elements.ts:117`；`.../embeddings.ts:42` | 配了向量模型，检索时点停止 | 疑 |
| 18 | 双击项目名想改名，会先把项目切过去 | `src/ui/ProjectPanel.tsx:102-106`（click 先于 dblclick） | 双击非当前项目名 | 代码 |

---

## 轻微

19. 步数上限 off-by-one（`Math.max(1, …)` 把「还剩 0 步」报成 1 步）+ 收尾说明既不进 messages 也被 UI 丢弃 — `src/agent/session.ts:305`、`:218-227`、`src/ui/ChatPanel.tsx:322`
20. 审批挂起时发新消息，旧 `ExecutionRecord` 永远 `running` — `src/agent/session.ts:209-212`、`:467`
21. 包含关系取「文档顺序第一个包含者」而非最小容器；`boundsContains` 非严格 → 完全重合时互为父子并误报「链路成环」 — `src/agent/context/builder.ts:336-345`、`src/types/canvas.ts:310-315`
22. 缩放手柄不判按键：中键/右键按在手柄上会变成改大小（中键平移失效） — `src/ui/CanvasView.tsx:690-702`
23. `pickJsonFile` 不处理「取消」：DOM 节点泄漏、promise 永不 settle — `src/ui/file-ops.ts:77-105`
24. 项目改名不改 `doc.title`，导出文件名仍是旧名 — `src/ui/App.tsx:977-981`
25. 中继房间只在 `/health` 分支清理；快照 `JSON.parse` 无 try；刷新前不 flush — `server/sync.mjs:52`、`:124`、`src/ui/App.tsx:817`
26. Esc 语义相反：便签编辑里是「提交退出」，连线标签里是「放弃」 — `src/ui/CanvasView.tsx:1275-1281` vs `:1338-1341`

---

## 审计认为没问题的部分（摘）

`parseDoc` 的字段/版本/重复 id 校验、`saveDoc` 写前自校验、`projects.ts` 的 key 与迁移、`snap.ts`、`resize.ts`、`conflict.ts`（除撞 id）、`room-snapshot.ts` 的 `adoptSnapshot` 短路与 publisher 防抖、`store` 的 undo/invertPatch/replaceDoc 语义、`deleteElements` 的连线级联、`builder.ts` 五档裁剪、`retriever/embeddings` 的排序与失败回退、`surface/*` 的校验上限、SSE 分片与工具参数累加、App 的快捷键守卫与右键菜单定位。

---

## 已知限制（修复后仍然存在）

- **#6 只验了语义**：`isSubmitEnter` 有单测（`src/ui/enter-key.ts`），但「输入法真的这么派
  事件」只能在真机上由人确认 —— Chrome / macOS / 微软拼音各有各的派法。
- **#26 Esc 的行为改了**：两个编辑器现在都是「放弃」。如果你更习惯「Esc = 提交退出」，
  这属于产品口味，不是 bug，改回去只需要动两处 keydown。

---

## 回归测试对照（每条 bug 落在哪个文件的哪个用例上）

| # | 测试文件 | 用例要点 |
|---|---|---|
| 1 | `src/ui/doc-autosave.test.ts` | 换项目只换 key、删非当前项目后仍继续落盘 |
| 2 | `src/agent/runtime/openai.test.ts` | 缺回执的 tool_call 补 ABORTED 并按 order 重排 |
| 3 | `src/canvas/text-fit.test.ts` | 屏幕高度除回 zoom 才是世界高度 |
| 4 | `src/canvas/store.test.ts` | 两个 store 的首个元素 id 不同 |
| 5 / 12 | `src/canvas/export.test.ts` | 属性转义、连线样式、自由端点、便签颜色 |
| 6 | `src/ui/enter-key.test.ts` | `isComposing` / `keyCode 229` 时不算提交 |
| 7 | `src/ui/interaction.test.ts` | 右键、中键都不算拖动 |
| 8 | `src/canvas/store.test.ts` | 重做产生的 patch id 与原来不同，且进日志 |
| 9 | `src/canvas/tidy.test.ts` | 高的元素不会让下一层压上来 |
| 10 | `src/ui/interaction.test.ts` | 只有 select 模式双击进编辑 |
| 11 | `src/canvas/delete-selected.test.ts` | 选区混着死 id 也删得掉活的 |
| 13 | `src/ui/element-presence.test.ts` + `src/ui/interaction.test.ts` | 忙时不接第二次响应 |
| 14 | `src/canvas/http-sync.test.ts` | seq 归零后从头拉，消息不丢 |
| 15 / 16 | `src/ui/element-presence.test.ts` | `targetGone` 判断是否要收手 |
| 17 | `src/agent/context/embeddings.test.ts` + `hybrid-retriever.test.ts` | 中止后不再发下一批、不退回关键词 |
| 18 | `src/ui/deferred-select.test.ts` | 双击取消攒着的单击、卸载不再触发 |
| 19 | `src/agent/session.test.ts` | 上限 2 时只调两次模型 |
| 20 | `src/agent/session.test.ts` | 被顶掉的那一轮记录标成 aborted 且有结束时间 |
| 21 | `src/agent/context/builder.test.ts` | 嵌套时挂到最小的容器；一样大不互为父子 |
| 22 | `src/ui/interaction.test.ts` | 改大小只认左键 |
| 23 | `src/ui/file-ops.test.ts` | 对话框取消也 resolve(null) 并摘掉节点 |
| 24 | `src/canvas/store.test.ts` | `setDocTitle` 落盘、去空格、不进撤销栈 |
| 25 | `src/canvas/snapshot-parse.test.ts` | 坏 JSON / 非对象快照返回 null |
| 26 | —— | 只能真机验（Esc 复原文本），已实测 |
