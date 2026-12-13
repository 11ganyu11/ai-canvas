# 契约文档 · v1（冻结）

> 这份文档和 `src/types/canvas.ts`、`src/agent/protocol.ts` 一起构成三条并行线的唯一约定。
> **改任何一个字段，都要同步改这三个地方 + 群里说一句。**

---

## 1. 依赖方向

```
protocol.ts  ──>  canvas.ts  ──>  (无)
```

- `canvas.ts` 不许 import `protocol.ts`，不许 import React / fetch / store 实现。
- 谁都不许 import 别人未导出的内部文件。
- 三条线的代码只能通过这两个文件定义的接口互相看见。

---

## 2. 语义约定（这是防翻车的核心）

> ①～⑤ 是 v1 冻结时就有的。**⑥～⑨ 是 v1.1 增补**（同一天补的）——
> 每一条都是「不写下来，三个人一定会做出三个版本」的那种坑。
> 变更记录见文末 §8。

### ① 坐标：`x / y` 是包围盒左上角，世界坐标

```
screen = (world − viewport.xy) * viewport.zoom
```

- 存进 doc 的永远是**世界坐标**，屏幕换算只发生在渲染层。
- 旋转元素绕**中心**，`rotation` 单位是度，顺时针。
- 连线没有 `x/y/width/height` —— 几何由 `from` / `to` 两个端点决定。
  需要它的位置时调 `getElementBounds(connector, lookup)`，**不要自己算**。

> **翻车场景**：`arrange_elements` 按中心点算，渲染层按左上角画 → 全部偏移半个宽高。

### ② ID：只有 CanvasStore 能生成最终 ID

- 工具不生成 ID。批量创建时用批内临时引用：

```jsonc
// create_elements 的入参
[
  { "ref": "n1", "type": "shape", "shape": "rect", "text": "开始", "x": 100, "y": 100, "width": 160, "height": 60 },
  { "ref": "n2", "type": "shape", "shape": "rect", "text": "结束", "x": 100, "y": 300, "width": 160, "height": 60 },
  { "type": "connector", "from": { "ref": "n1" }, "to": { "ref": "n2" }, "routing": "orthogonal" }
]
```

- `ref` 只在**同一批**内有效。跨批引用必须用真实 `id`。
- store 解析 `ref` 失败 → 抛 `UNRESOLVED_REF`，整批回滚，不留半成品。

> **翻车场景**：工具自己 `crypto.randomUUID()`，和 store 生成的 ID 冲突 → 元素重复。

### ③ 校验：两层都要有，谁都不许假设对方拦住了

| 层 | 负责什么 | 例子 |
|---|---|---|
| **工具层**（B） | 业务校验 | 文本非空、数量 ≤ 50、坐标在 ±100000 内 |
| **Store 层**（A） | 结构校验 | ID 不重复、ref 能解析、type 合法、数值是有限数 |

- 工具层失败 → 返回 `{ ok: false, error }`，错误信息**回给模型**让它自己改。
- Store 层失败 → 抛 `CanvasStoreError`，工具层必须 catch 并转成失败的 `ToolResult`。
- **任何异常都不许冒泡到界面。**

### ④ 状态：只有 store 能改状态

```
工具.execute()  ──调用──>  store.createElements()  ──返回──>  CanvasPatch
```

- 工具**不许**直接改 doc、不许改元素对象、不许维护自己的撤销栈。
- 撤销栈、操作日志、`patch.source` 由 store 统一负责。
- 工具拿到 patch 后原样放进 `ToolResult.patch` 返回，不做二次加工。

> **翻车场景**：A 的 store 和 B 的工具各维护一套历史 → 撤销只能撤用户操作，撤不掉 Agent 的。

### ⑤ 时序：一切改动都是 patch，并发以 store 调用顺序为准

- 所有写方法返回 `CanvasPatch`，里面是**可逆的**原子操作。
- `add` / `remove` 都带完整元素快照，`update` 存改前改后整元素 → 撤销 = 倒序取反，不需要额外信息。
- 界面渲染的是 patch，不是「重新读一遍全量」。
- Agent 改到一半用户拖了元素：不锁，后写的赢，两条 patch 都进日志。

---

### ⑥ 布局算法住在契约层，store 只负责编排（v1.1）

大模型算不准绝对像素坐标 —— 这是 tldraw / excalidraw-agent 共同踩过的坑。
所以 `CreateElementSpec` 支持**相对定位**：

```jsonc
{ "ref": "n2", "type": "shape", "text": "记住我", "relativeTo": { "ref": "n1" }, "direction": "below" }
```

- 给了 `relativeTo` 就**以它为准，同一条 spec 里的 `x` / `y` 被忽略**。
  不要让「两个都给了」变成一个要靠猜的歧义。
- `direction`：`below`（默认）/ `above` / `right` / `left` / `inside`。
  `below`/`above` **水平居中**对齐锚点，`right`/`left` **垂直居中** —— 上下排的节点按左边缘对齐会显得歪。
- `gap` 省略时用 `DEFAULT_RELATIVE_GAP = 40`；`inside` 忽略 gap。
- 坐标由 `resolveRelativePosition(anchorBounds, size, direction, gap)` 这个**纯函数**算，
  它在 `canvas.ts` 里，和 `endpointPoint` 同构。
- **store 不持有布局规则**：它只负责「把 `relativeTo` 解析成锚点 bounds，然后调那个纯函数」。
  这样布局算法可单测（输入 bounds 断言坐标），store 也不会越来越胖。

> **翻车场景**：B 在 `arrange_elements` 里自己实现一套「放下方」，A 在 store 里实现另一套 →
> 同一句指令在两条路径上落点不一样。

**顺带冻结的判定**：`boundsIntersect(a, b)` 是**闭区间** —— 边正好相切算相交。
理由是它必须和 `boundsDistance()` 对齐（相切返回 0），否则「查视口内的元素」和「算间距」
会在边界上给出矛盾答案。`queryElements({ within })` 和 P1「发现重叠元素」都只认这一个函数。

### ⑦ 写方法分三类，`applyPatch` 不记日志（v1.1）

原契约写「所有写方法都必须返回 `CanvasPatch` 并记进撤销栈」，但 `applyPatch` 返回 `void` —— **自相矛盾**。冻结成：

| 类别 | 方法 | 返回 patch？ | 进撤销栈 / 日志？ |
|---|---|---|---|
| **元素写** | `createElements` / `updateElements` / `deleteElements` | ✅ | ✅ |
| **底层原语** | `applyPatch` | ❌ | ❌ |
| **UI 状态与环境** | `setSelection` / `setViewport`(新) / `setActor`(新) | ❌ | ❌ |

- `undo()` 内部就是 `applyPatch(invertPatch(最后一条))`。
  **它要是也记日志，undo 会把自己推回撤销栈 → 无限循环。**
- 用户按 `Cmd+Z` 时，预期只有画布**内容**回到过去，不该把选中态和视口一起倒回去。
- `setViewport` 是**原契约漏掉的**：`doc.viewport` 有字段却没有任何方法能写它，
  而视口属于 doc、要持久化 —— A 第一天做平移画布就会撞上这个洞。

### ⑧ 尺寸默认值冻结，文本高度不由 store 算（v1.1）

```ts
ELEMENT_SIZE_DEFAULTS = { text: 320×40, shape: 160×60, note: 200×120, connector: 0×0 }
```

- 模型经常只说「加一个开始节点」而不给 `width` / `height`。不冻结的话，
  A 的 store 和 B 的工具会各给一套默认值 → 同一张画布上出现两种尺寸的同类元素。
- **`text` 的 height 不是 store 算的。** 真实高度要靠字体度量（DOM / Canvas `measureText`），
  而 store 是纯数据层，不该为了量文字去依赖 jsdom。约定：
  1. 创建时调用方给 height，省略用 `ELEMENT_SIZE_DEFAULTS.text`；
  2. 渲染层测出真实高度后，通过 `updateElements()` 回写 ——
     所以「文字换行把框撑高」也是一次**可撤销**的 patch。
- `z` 省略时 store 取「当前最大 z + 1」。**不要拿数组下标当 z** ——
  fixture 里的 z 是 `0,1,2,10,11,12,20`，留间隔就是为了删元素时别的元素层级不跟着变。

### ⑨ `CYCLE_DETECTED` 到底禁的是什么（v1.1）

**禁止：连线的端点指向另一条连线。**

因为连线的几何是**派生的** —— `endpointPoint()` 需要一个有真实 `x/y` 的目标。
指向连线会让它走到 `if (!target || isConnector(target)) return { x: 0, y: 0 }`，
也就是**静默产出 (0,0) 的错误几何**：线飞到左上角，而且不报任何错。与其渲染出鬼影，不如写入前拒掉。

⚠️ **别误报：元素级的环是合法的。** `A→B→A`、`A→B→C→A` 都是正常画法 ——
流程图的重试回边、状态机的循环就该这样画。`CYCLE_DETECTED` **只管「端点是不是连线」**。

---

## 3. 三条线的边界

| | A · 画布工程 | B · Agent 工程 | C · 产品与安全 |
|---|---|---|---|
| **能写** | `src/canvas/**` | `src/agent/runtime/**`<br>`src/agent/tools/**`<br>`src/agent/context/**` | `src/ui/**`<br>`docs/**` |
| **只能读** | `protocol.ts` | `canvas.ts`（类型） | 两个契约文件 |
| **不许碰** | Agent 内部实现 | store 内部实现 | Runtime / store 内部 |
| **实现** | `CanvasStoreApi` | `AgentRuntime`<br>`ToolRegistry`<br>`ContextBuilder` | 消费 `AgentEvent` + `CanvasPatch` |

**C 的界面只认两个东西：`AgentEvent` 流 和 `CanvasPatch`。** 不认识 OpenAI，也不认识 Zustand。

---

## 4. 集成节奏

| 时间 | 做什么 |
|---|---|
| **第 1 周周五** | **端到端跑通**：点「让 Agent 加个矩形」→ Mock 返回 tool call → 画布真的多一个矩形 |
| 每 2 天 | 推一次 main。谁弄坏谁当场修，不许留过夜 |
| 每周五 | 按验收标准走一遍：创建 → 提问 → 改画布 → 撤销 |
| 第 3 周起 | Mock 换真实模型。链路已通，只换适配器，不重构 |

> 这个项目最常见的死法是「三个人各写各的，第三周硬拼」。
> 上面这张表就是防它的。

---

## 5. 共享测试数据

| 文件 | 用途 |
|---|---|
| `fixtures/sample-canvas.json` | 7 个元素的样例画布（3 图形 + 2 连线 + 1 标题 + 1 便签） |
| `fixtures/expected-digests.json` | 上面那份画布的派生事实：bounds、degree、孤立元素、并集范围 |

**三个人对着同一份数据调试。** 第二周之前，所有语义分歧都会在这里暴露。

`expected-digests.json` 里还有 7 条建议测试用例，直接抄进你们各自的测试文件。

---

## 6. 已冻结 / 待定

**已冻结（v1）**
- 元素类型：`text` / `shape` / `note` / `connector`
- 坐标语义、ID 生成权、校验分层、状态归属、patch 可逆性
- 工具协议形状（`ToolDefinition` / `ToolCall` / `ToolResult` / `ToolError`）
- 事件流形状（`AgentEvent`）

**已冻结（v1.1 · 2026-11-15 增补）**
- `CreateElementSpec.relativeTo` / `direction` / `gap` + `resolveRelativePosition()`
- `boundsIntersect()`（闭区间语义）
- `ELEMENT_SIZE_DEFAULTS`
- `CanvasStoreApi.setViewport()` / `setActor()` / `getActor()`
- `CanvasPatch.actor?`
- `CanvasStoreErrorCode`（独立导出）+ `CYCLE_DETECTED` 的精确定义
- 写方法三类划分（元素写 / `applyPatch` 原语 / UI 状态）

**待定（v2 再讨论，先按现在写）**
- `image` 元素类型 —— 接口已留好，加一个成员即可，但需要先定资源存储方案
- 多人协作（P1）—— `meta.createdBy` / `patch.actor` 已经预留，缺的是后端
- 语义检索 —— `ElementRetriever` 接口已留，P0 先用 `keyword`

---

## 7. 给三个人的第一件事

| | 任务 | 验证方式 |
|---|---|---|
| **A** | 实现 `CanvasStoreApi`（先内存版，不接 IndexedDB） | 跑通 `expected-digests.json` 里的撤销测试 | ✅ **已完成**（`src/canvas/store.ts` + 84 个测试） |
| **B** | 实现 `ToolRegistry` + `MockRuntime` + 第一个工具 `create_elements` | Mock 返回 tool call → patch 真的改了 store | ✅ **已完成**（含 `ContextBuilder` 与 `AgentSession`，见 §8 v1.3） |
| **C** | 用 `sample-canvas.json` 静态渲染出元素列表和对话面板（不接逻辑） | 页面能看到 7 个元素的名称和类型 |

**三个人的验收点都在 `fixtures/expected-digests.json` 里有对应用例。** 这就是「共享 ground truth」的意思。

---

## 8. 变更记录

> 规则：接口文件改一行就要在群里说一句，并且在这里留一条。
> 格式：`日期 · 改了什么 · 为什么 · 影响谁`。

### v1.1 · 2026-11-15

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 1 | `CreateElementSpec` 加 `relativeTo` / `direction` / `gap`；新增 `RelativeDirection` / `DEFAULT_RELATIVE_GAP` / `resolveRelativePosition()` | 模型算不准绝对坐标，要能说「放在 s2 下方」 | **B**：`arrange_elements` 和 `create_elements` 多一条相对定位路径 |
| 2 | 新增 `boundsIntersect()` | 重叠判定原来没有，A 的视口查询和 P1 的重复内容检测都会各写一版 | **A**：`queryElements({ within })` 用它；**B**：P1 检测也用 |
| 3 | `CanvasStoreApi` 加 `setViewport()` / `setActor()` / `getActor()` | 原契约漏了写 `doc.viewport` 的方法，A 第一天就会撞上 | **A**：要实现；**C**：平移画布后调它持久化 |
| 4 | `CanvasPatch` 加 `actor?: ActorId` | P1「区分用户与 Agent」要的是「哪个用户」，`source` 只有三档太粗 | **A**：写 patch 时顺手填；**C**：日志面板按它分组 |
| 5 | 写方法拆成三类，明确 **`applyPatch` 不记日志** | 原注释说「所有写方法都返回 patch 并记日志」，但 `applyPatch` 返回 void —— 自相矛盾。而且它若记日志，`undo()` 会无限循环 | **A**：实现时严格照此；**B**：工具只用三个元素写方法 |
| 6 | 新增 `ELEMENT_SIZE_DEFAULTS` | store 和工具各给一套默认尺寸 → 同类元素两种大小 | **A** + **B** 都读它，不许自己定 |
| 7 | 修正 `TextElement.height` 注释 | 原文写「store 可自动撑高」是错的，会诱导 A 在 store 里做 DOM 文本测量 | **A**：store **不**量文字；**C**：渲染层测完回写 |
| 8 | 抽出 `CanvasStoreErrorCode`，逐码注释，明确 `CYCLE_DETECTED` = 端点指向连线 | `endpointPoint()` 遇到连线目标会**静默返回 (0,0)**，画出飞到左上角的鬼影线 | **A**：写入前拒绝；**B**：catch 后转成给模型的纠正建议 |
| 9 | 冻结 `z` 分配策略（省略 = 最大 z + 1） | 有人会拿数组下标当 z，删元素时层级全乱 | **A** + **B** |

**已补测试**：`src/types/canvas.geometry.test.ts`（18 个）。
覆盖五个方向 + 显式/零 gap + `inside` 忽略 gap + 纯函数性质（不改参数、结果与锚点不相交）+ `boundsIntersect` 的相切/包含/分离/对称。

**当前测试与检查状态**：`npx vitest run` → **37 passed**（契约 19 + 几何 18）；`npx tsc --noEmit` → **exit 0**。

### v1.2 · 2026-11-15

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 10 | 新增 `npm run verify` = `typecheck && test` | **教训**：`vitest` 用 esbuild 只剥类型、不做类型检查 —— 83 个测试全绿的同时 `tsc` 报了 **41 个类型错误**。两个都必须跑 | **全员**：PR 前跑 `npm run verify`，别只跑 `npm test` |
| 11 | `store.ts` 里 `isPlainObject` 不再当类型谓词用，新增 `assertPlainObject()` | 它的签名是 `v is Record<string, unknown>`，会把 `EndpointSpec` / `ElementQuery` 收窄成 `T & Record<string, unknown>`；于是 `'x' in spec` 的收窄退化成 `Record<'y', unknown>` 的交叉，属性推断全糊 —— 6 个类型错误由此而来。另外 `if ('x' in s \|\| 'y' in s)` 这种写法同样会糊，只能查一个字段 | **A** + **B**：写校验代码时注意 |

**新增实现**：`src/canvas/store.ts` —— `createCanvasStore(options?)`，内存版，未接 IndexedDB。含 CRUD、选中态、视口、actor、撤销栈、操作日志、`queryElements`、`applyPatch`。
**新增测试 84 个**（`src/canvas/store.test.ts`）：createElements（含 relativeTo 一批）/ updateElements / deleteElements（含级联删连线）/ undo / applyPatch / queryElements（对着共享 fixture）/ 选中态·视口·actor / 读接口与不可变约定。

**当前测试与检查状态**：`npm run verify` → **121 passed**（契约 19 + 几何 18 + store 84）；`tsc` **exit 0**。

**这一轮抓到的三个真 bug**（都是变异测试和类型检查抓的，不是看代码看出来的）：

1. **`boundsIntersect` 的相切测试是半个假的。** 它内部四个比较各管一个方向，原测试只覆盖了「b 在右下」，所以把 ①`a.x <= b.x + b.width` 和 ③`a.y <= b.y + b.height` 改成开区间（`<`）测试照样全绿 —— 左上相切会静默判成不相交。已补四个方向 + 两个对角相切，重跑变异测试 4/4 全抓住。
2. **83 个测试全绿掩盖了 41 个类型错误**（见第 10 条）。
3. **`isPlainObject` 类型谓词的连带伤害**（见第 11 条）。

> 结论：**"测试全绿"不等于"代码是对的"。** 变异测试（故意改坏实现看测试抓不抓）和 `tsc` 是两把独立的尺子，都要用。

### v1.3 · 2026-11-15 · 端到端第一根线打通

**目标**：点一下 → Mock 返回 tool call → 画布真的变。现在已经能跑。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 12 | `ToolErrorCode` 补 `'UNRESOLVED_REF'` 和 `'CYCLE_DETECTED'`；新增 `TOOL_ERROR_CODES` 常量与 `isToolErrorCode()`；`failFromError` 不再盲 cast | store 的 5 个错误码原来只有 3 个能对上工具协议，另外 2 个会被压成 `INTERNAL` —— 模型收到「内部错误」就完全不知道该改什么。**盲 cast 更糟**：任何带 `code` 字段的异常都能冒充合法错误码一路传到模型面前 | **A** + **B**：catch 后交给 `failFromError` 就能保留原始码 |
| 13 | 新增 `ValidationIssue { path, message, code? }`，`ValidationResult` 的失败分支改用它 | 原来错误项只有 `path` / `message`，于是 `EMPTY_TEXT` / `OUT_OF_BOUNDS` / `LIMIT_EXCEEDED` 这三个业务码**永远产不出来，是死码** —— 界面只能看到笼统的「参数不合法」 | **B**：写工具的 `validate` 时带上 `code`；**C**：按 code 分色提示 |
| 14 | 新增 `src/agent/session.ts`（`createAgentSession`），`protocol.ts` **未改** | **契约缺口**：`AgentRunInput` 里既没有 store 也没有 registry，但 `AgentEvent` 里既有 `tool_call` 又有 `tool_result` —— 「谁来执行工具」原来谁都不负责。session 持有 registry + store + builder，把工具结果塞回 `messages` 再进 `runtime.run()`，对上 `maxToolSteps` | **C**：界面只跟 session 打交道，不用自己串 runtime 和 registry |

**新增实现**（全部有测试）：
- `src/agent/tools/registry.ts` —— `createToolRegistry()`。注册期挡掉空 name / 空 description / 非 object schema；重名抛错；`toModelSpec()` 只吐 name/description/parameters。
- `src/agent/tools/create-elements.ts` —— 第一个工具。整批创建是**一次 patch**，所以 `requiresConfirmation: false`（一键就能整批撤销；每建一个弹窗会毁掉「一句话生成流程图」的体验）。破坏性的 `delete_elements` 才必须确认。
- `src/agent/context/builder.ts` —— `createContextBuilder()`。五档裁剪 `selected → connected → viewport → keyword → rest`；**只有 selected 档无视预算**（用户选中的东西必须在上下文里）；`textDigest` 只概括真正注入的元素（被裁的内容不许从摘要漏出去）。
- `src/agent/runtime/mock.ts` —— `createMockRuntime()`。三条规则（流程图 / 记便签 / 讲画布），`plan` 只在 `plan_then_execute` 模式发。
- `src/agent/session.ts` —— 端到端循环。**审批是真的停下来**：`send()` 发完 `done(awaiting_approval)` 就结束，`resolveApproval()` 才开下一段，界面不用握着一个跨分钟挂起的 async iterator。工具失败/Agent 崩溃都只记进历史，画布不受影响。

**当前测试与检查状态**：`npm run verify` → **297 passed / 8 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / store 84 / registry 32 / builder 42 / create-elements 45 / mock 26 / session 31。

**这一轮抓到的两个真 bug**（都不是读代码读出来的）：

1. **store 的错误信息在跟模型「鸡同鸭讲」。** 模型发的是 `ref: 'c0'`，store 报的是解析后的真实 id `c-1`，模型接不上话、无法自我纠正。已改成 `${ref}（本批新建，真实 id ${id}）`。
   > 对应 Anthropic 那条建议：**返回语义，别返回 arbitrary ID。**
2. **两处中止检查，其中一处在真实场景下是唯一防线。** 12 个变异跑第一遍只抓住 10 个，漏的两个都和「用户按停止」有关。查下去发现：`drive()` 做剩余调用的循环里有中止检查（`session.ts:314`），把 `invokeCall()` 开头那行挡住了 —— 但**「审批恢复」那条路径没有自己的检查**，全靠 `invokeCall` 兜。也就是说：用户等审批时按了停止，之后批准按钮的回调晚了一帧到达，破坏性工具**本来会执行**。
   > 已补 3 个测试：Runtime 不听话地继续推事件时 session 自己停止消费 / 一轮里第一个工具执行期间按停止则后面那个不许跑 / 审批挂起期间按停止则事后批准也不执行。重跑 **12/12 全抓住**。

**教训（第三条了）**：变异测试「没抓住」有两种可能 —— 测试太弱，**或者那个检查本来就是死代码**。要查清楚是哪一种再动手：这一轮的第 2 条属于「检查不是死的，只是被另一条路径挡住了，而那条路径没测」。

### v1.4 · 2026-11-15 · 五个工具补齐

课程要求「≥3 个工具」，我们现在有 5 个。全部走同一套协议（`validate` → `execute` → `ToolResult`），全部注册在**一个装配点**上。

| 工具 | 干什么 | risk | 二次确认 | 为什么这么定 |
|---|---|---|---|---|
| `create_elements` | 建元素（含连线），支持 `relativeTo` 相对摆放和 `ref` 批内互指 | medium | ❌ | 整批是**一次 patch**，一键就能整批撤销。每建一个弹窗会毁掉「一句话生成流程图」的体验 |
| `update_elements` | 改属性 | medium | ❌ | update 的 patch 存 before/after 全量快照，撤销是**精确还原**，不需要拦 |
| `connect_elements` | 把**已有**元素连起来 | low | ❌ | 只加连线，不删东西 |
| `arrange_elements` | 整理布局（row / column / grid） | low | ❌ | 只改坐标，不删不建 |
| `delete_elements` | 删元素（连带删挂在上面的连线） | **high** | ✅ | **东西从画布上消失的惊吓是撤不回来的** —— 它不能靠一键撤销兜底 |

**装配点**：`src/agent/tools/index.ts` 的 `ALL_TOOLS` / `TOOL_NAMES` / `createDefaultToolRegistry()`。
`createToolRegistry()` 本身**不硬编码任何工具**（新增工具不该去改 registry），所以「我们到底有哪些工具」这件事需要一个明确的家 —— 就是这里。app 只 import 它，测试只 import 它，文档里说的「5 个工具」也是它。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 15 | `JsonSchemaProperty` 新增可选字段 `additionalProperties?: boolean` | `update_elements` 的 `patch` **天生是开放对象**（合法字段随元素类型变化），schema 里列不全。声明成封闭会让严格的客户端拒掉模型完全正确的输出。 | **B**：写开放对象的 schema 时用它；**A**：不用管 |

**这一批工具的设计要点**（都是为了让模型少犯错）：

- **`connect_elements` 存在的唯一理由**：接住「把连线连到另一条连线上」。这个错在数据层是**静默的** —— `endpointPoint()` 碰到连线目标返回 `(0,0)`，画布左上角冒出一条飞到角落的鬼影线，没有任何报错。工具层必须提前拒掉，并说清「连线只能连到形状、便签或文本上」。
- **`update_elements` 主要在翻译模型的常见笔误**：把 `color` 写在 patch 顶层 → 回「你大概想写：`style: { color: "#1f2937" }`」；给连线改 `text` → 回「连线上想显示文字请用 `label`」。**报错要写「怎么改」，不是写「不允许」。**
- **认识不了的字段一律报错，绝不静默忽略** —— 静默忽略等于骗模型说「改成功了」。
- **`arrange_elements` 不产生空改动**：只对真的动了坐标的元素发 `update`。否则撤销栈会塞满假记录，「移动了 N 个」这句话也会变成假话。
- **`arrange_elements` 的「阅读顺序」**：y 差在 24px 内算同一行，行内按 x 排。两个并排的框 y 差 3px 很常见，那种情况下用户的心里顺序是「从左到右」，不是「上面那个先」。
- **`LIMIT_EXCEEDED` 一律在逐条校验之前返回** —— 否则 51 条会被「第 3 条 id 不存在」抢先报出来，模型改不到点子上。

**当前测试与检查状态**：`npm run verify` → **465 passed / 13 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / store 84 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 31。

**变异测试：14/14 全抓住。** 覆盖：delete 不查存在性 / 不算级联 / source 写死 agent；update 静默忽略未知字段 / 不查重复；connect 不拦连线连连线 / 不拦自环 / 不查重复 / anchor 丢掉；arrange 把连线当几何元素 / 发空改动 / 阅读顺序退化成 y-then-x / grid 行列尺寸当成 0 / 忽略 origin。

> 这一轮有 3 个变异第一遍报「没抓住」，查下去发现是**脚本的查找字符串写错了**，变异根本没应用上。
> 和 v1.3 那次一样：**「没抓住」先别改测试，先确认变异真的生效了。**

### v1.5 · 2026-11-15 · 渲染层落地（React + 真实可交互画布）

浏览器打开 `http://localhost:5173/` 就能用了。渲染层不碰数据层和 Agent 层，只消费 `CanvasStoreApi` + `AgentEvent`。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 16 | `CanvasStoreApi` 新增 `subscribe(listener) => () => void` 和 `getSnapshot(): CanvasSnapshot` | React 要用 `useSyncExternalStore` 订阅 store。**`getSelection()` 每次返回新数组**，直接当 `getSnapshot` 会无限重渲染白屏 | **A**：实现已完成；**B**：不需要；**C**：用 `src/ui/useCanvasState.ts` |
| 17 | 新增 `export interface CanvasSnapshot { readonly doc; readonly selection; readonly actor }` | 快照要**缓存**，状态没变时必须返回同一引用 | 同上 |

`subscribe` 的三条语义（`src/canvas/store.ts` 的 `refresh()`）：
1. **同步通知，且在状态已经改完之后** —— 监听器里读到的必须已经是新值。
2. **读方法一律不通知** —— 否则监听器里读一次状态就再触发一次，直接死循环。
3. **某个监听器抛错只吞掉**，不影响写操作本身，也不影响别的监听器。状态早就改完了，通知只是善后；UI 的一个 bug 不该把 Agent 的写入（连同它的撤销记录）一起带走。

**渲染层新增的文件**（都在 `src/canvas/` 和 `src/ui/`）：

| 文件 | 干什么 |
|---|---|
| `src/canvas/viewport.ts` | 世界坐标 ↔ 屏幕坐标。**唯一**允许做这个换算的地方 |
| `src/canvas/connector-path.ts` | 连线的 SVG `d` 属性（straight / orthogonal / curve） |
| `src/ui/useCanvasState.ts` | `useSyncExternalStore` 包装 |
| `src/ui/CanvasView.tsx` | 画布：平移 / 缩放 / 选中 / 拖拽 / 双击改字 |
| `src/ui/ChatPanel.tsx` | 对话 + 工具卡片 + 审批卡片 + 操作日志 |
| `src/ui/App.tsx` | 布局 + 工具栏 |

**视口语义（新冻结）**：`screenX = (worldX - viewport.x) * zoom`。`viewport.x/y` 是**画布视口左上角对应的世界坐标**，`zoom` 是「一个世界单位画多少像素」。`MIN_ZOOM = 0.1`、`MAX_ZOOM = 8`。

**渲染层的三个坑**（都踩过，都写进测试或注释了）：

- **`getSnapshot` 的引用稳定性是硬要求**。每次现造一个对象 → `useSyncExternalStore` 认为状态一直在变 → 无限重渲染白屏。store 里缓存快照就是为了这个。
- **滚轮缩放必须用原生 `addEventListener('wheel', …, { passive: false })`**。React 的 `onWheel` 是被动的，`preventDefault()` 不生效 —— 表现是「一边缩放一边页面还在滚」。
- **拖动期间绝不能写 store**。每一像素写一次会把撤销栈灌满「移动了 1 像素」，用户按一次撤销只退回一格就再也退不回去了。正确做法：拖动时只改本地 state，**松手才落一次 `updateElements`** —— 一次拖动 = 一条撤销记录。一格没动就不产生 patch。

另外两条：**新建元素落在视口正中间**（`screenToWorld(容器中心)` 再减半宽高），省得用户建完满画布找；**双击编辑时空文本不提交**（和工具层校验一致，否则用户能把元素擦成看不见的幽灵）。

**已验证的端到端交互**（浏览器实测，不是单测）：
- 点「便签」→ 画布 7 → 8 个元素，操作日志出现「用户 创建 1 个元素：1 个便签」。
- 对话输入「画一个登录流程图」→ Agent 回两段文字 + 工具卡片「成功 / 创建元素 / 已创建 5 个元素 / 新增 5（Agent）」→ 画布 8 → 13，多出 3 个形状 + 2 条连线，日志出现「Agent 创建 5 个元素：3 个图形、2 个连线」。
- 点一次「撤销」→ **13 → 8**。这正是 P0 要求的「可撤销最近一次 Agent 改写」，一次点击把 Agent 整批 5 个元素一起退回。

**当前测试与检查状态**：`npm run verify` → **517 passed / 15 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / **viewport 24** / **connector-path 15** / store 97 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 31。

**变异测试：订阅 10/10、连线 path 8/8，全抓住。**
- 订阅：refresh 不重建快照 / getSnapshot 每次现造对象 / setDoc 不通知 / setSelection 不通知 / setActor 不通知 / 监听器抛错往上抛 / 退订变成清空全部 / 读操作也通知 / 先通知再改 doc / subscribe 返回空退订函数。
- 连线 path：不做四舍五入 / 两端对齐仍画三段 / 拐弯方向判反 / 拐点用 y1 而不是中点 / 水平拐点用 x1 / 曲线控制点推 10% / 两个控制点交换 / 默认路由改成 orthogonal。

**环境坑**：`vite@8` 与 `vitest@2.1.9` 的 peer（`vite@^5`）冲突，必须装 `vite@^5.4` + `@vitejs/plugin-react@^4`。
**Vite 绑的是 IPv6 `::1`** —— 判断 dev server 活没活要用 `http://localhost:5173/`，用 `127.0.0.1` 会 connection refused（`curl` exit 7）。

### v1.6 · 2026-11-15 · 排版修正（文字和线段不再打架）

用户反馈「排版不美观，注意有没有串在一起的文字和线段」，实机截图逐个查出来的两个**真缺陷**：

| # | 缺陷 | 根因 | 修法 |
|---|---|---|---|
| 18 | **菱形完全没有框** —— `凭证有效？` 在白画布上只剩一行字 | `.cv-diamond-fill` 用 CSS `clip-path: polygon(50% 0,100% 50%,50% 100%,0 50%)` 在白底 div 上裁菱形。**`clip-path` 会把 `border` 一起裁掉** —— 160×80 的菱形四角被切后，2px 的边框只在四条边的中点残留几个像素，等于没有框 | 改成 SVG `<polygon points="50,1 99,50 50,99 1,50">` + `vectorEffect="non-scaling-stroke"`。CSS 里保留 `.cv-diamond` 而不是 `.cv-diamond-fill` |
| 19 | **连线标签压在线上**，而且竖线的标签会躺倒 | 标签用 `<textPath href="#rail">` 排在线上 —— 文字会**沿线的方向旋转**，线又正好从字中间穿过去 | 新增 `connectorLabelPoint(from, to, offset = 12)`（在契约层 `src/canvas/connector-path.ts`，和 `connectorPath` 同构的纯函数）：取两点中点**朝线的侧方推出去** offset，竖线往右、横线往上。标签改成普通 `<text>`；再加 `.cv-connector-label { paint-order: stroke; stroke: #fff; stroke-width: 4px }` —— **白色描边垫在字底下，线从字后面过也被「挖空」** |

**顺带**：箭头 `<marker>` 加 `markerUnits="userSpaceOnUse"`（原来按 `strokeWidth` 缩放，线一粗箭头就跟着变大）；对话面板的三个示例提示从「一段话用 `/` 分隔」改成**各自一个可点的 chip**（320px 宽的侧栏里原来会断在词中间，「记得改密 / 码」）。

**为什么 `connectorLabelPoint` 放契约层不放 React 组件里**：它是纯几何，输入两个点输出一个点，能脱离浏览器测（7 个用例）。和 `connectorPath`、`endpointPoint` 一样的道理 —— 渲染组件只负责把算好的数画出来。

**改完的实测数字**（`dsh_browser_execute` 量的，不是目测）：菱形 polygon 存在、`getBoundingClientRect` 157×78、`stroke: rgb(148,163,184) / 2px`；连线标签 `是` 的盒子 `x=205..219`，竖线在 `x=200`（线宽 2 → 199..201），**净空 4px，不重叠**；标签纵向落在线的中点。

**当前测试与检查状态**：`npm run verify` → **524 passed / 15 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / viewport 24 / **connector-path 22** / store 97 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 31。

**这一节的教训（值得写进项目说明的「经验」章节）**：**「看起来不对」也要当成 bug 查，而且要用数字确认**。我第一版是照着「能跑就行」写的 —— 单测全绿（包括断言 `connectorPath` 返回值的那 15 个），但菱形在真实浏览器里就是不可见的，因为 `clip-path` 裁边框这件事**单测测不到**。反过来，修完之后也不能只凭「截图里看着好了点」就说好了：把 `getBoundingClientRect()` 和 path 端点都量出来，4px 的净空是算出来的，不是看出来的。

---

### v1.7 · 2026-11-15 · 接入真实大模型（腾讯云 TokenHub）

#### 新增文件

| 文件 | 职责 |
| --- | --- |
| `src/agent/runtime/openai.ts` | 第二个 Runtime：OpenAI 兼容的 `chat/completions`（SSE 流式 + tool calling）。**`AgentSession` 一行没改** |
| `src/agent/runtime/openai.test.ts` | 67 个用例（6 组 + 元素清单一组），全部用假的 `fetchImpl` |
| `src/ui/model-config.ts` | 模型配置的读写：localStorage 持久化、垃圾数据归一化、按配置造 Runtime |
| `src/ui/ModelSettings.tsx` | 折叠式设置面板（Mock / 真实模型、模型名、API Key、Base URL） |
| `src/ui/rich-text.ts` | 气泡里的行内标记解析（`**粗体**` / `` `代码` ``） |

#### 第 20–22 条改动

| # | 改了什么 | 为什么 | 谁要动 |
| --- | --- | --- | --- |
| 20 | `src/agent/session.ts` 的 `case 'tool_call'` 用**注册表**里的中文 `title` 覆盖 `ev.view.title` | Runtime 手里没有工具注册表，只能拿工具名占位（`create_elements`）。中文短名（「创建元素」）是注册表的知识。**这正是「工具展示不硬编码在对话组件」的兑现**：Runtime 不认识工具，session 认识 | **B**：新增工具时不用管，注册进 registry 自动生效 |
| 21 | `src/ui/rich-text.ts` 新增 `parseInline(text): InlineSpan[]` | 模型很爱写 `**重点**`，气泡按纯文本渲染，用户看到一串星号。**提示词里也加了「不要写 Markdown」，但不能指望模型每次都听** —— 认出来才是稳的 | **C**：气泡渲染走 `parseInline` |
| 22 | `vite.config.ts` 加 `/llm` 代理（`server.proxy` + `preview.proxy`） | **网关对浏览器是 CORS 封锁的**（`POST 0 fetch`）。走 dev proxy 后客户端请求相对路径 `/llm/chat/completions`，key 放在 `Authorization` 头里由代理转发 —— **key 全程不进文件** | 所有人：clone 下来不用配代理也能跑（默认 Mock） |

#### 三个必须记住的坑

**坑 1：`.env` 写不进去（安全策略），所以 key 存 localStorage。**
写 `.env` 会返回 `BLOCKED by CC Safety Net / Rule: secret.basename.env`，**不能重试、不能换工具绕过**。改成做「模型设置面板」把 key 存在浏览器 localStorage —— **对交付物反而更好**：仓库里没有密钥、评分的人可以填自己的 key，而且直接满足课题 ⭐️2「支持切换模型供应商」。

**坑 2（真 bug）：StrictMode 会让 `useState` 的初始化函数跑两遍。**
第一版把 `runtimeRef.current = runtime` 写在 `useState` 的初始化函数里。StrictMode 跑两次，React 只留下其中一次的 session —— `runtimeRef` 最后指向了**没被采用的那个 runtime**。现象很迷惑：界面显示「模型：deepseek-v4-flash」，但回答还是 Mock 的固定剧本。
改法：`const runtimeRef = useRef(null); if (runtimeRef.current === null) { runtimeRef.current = createSwitchableRuntime(...); }` —— **ref 在两次渲染之间是同一个对象，守卫保证只造一次**。

**坑 3（真 bug，也是最有价值的一条）：提示词里从头到尾没有出现过任何元素 id。**
第一次接真模型，它想用 `relativeTo` 把新节点放在已有节点下面，于是**猜**了一个 id「title」，整批创建失败（`relativeTo 引用了本批不存在的 ref「title」`）。
**根因不是模型笨**：`buildSystemPrompt` 只写了计数、`textDigest`、选中 id，而 `CanvasContext` 里的 `selected.elements` / `nearby.items[].element` / `tree.roots` 全都是**带 id 的 `ElementDigest`**，一个都没用上。**模型看不见的东西，它就只能编。**
修法：新增 `digestBody()` + `renderElementList()`，在提示词里插一节「## 画布上的元素」：

```
## 画布上的元素
引用已有元素时，用下面方括号里的 id（`[s1]` 就是 s1）。**不要自己编 id 或者名字** —— 编出来的找不到，那一次工具调用会整个失败。
- [t1] 文本 「用户登录流程」 位置 80,40 尺寸 320×40
- [s1] 形状 矩形 「开始」 位置 120,140 尺寸 160×60 连着 1 条线
  - [s2] 形状 菱形 「凭证有效？」 位置 120,260 尺寸 160×80 连着 2 条线
    - [s3] 形状 矩形 「进入首页」 位置 120,400 尺寸 160×60 连着 1 条线
- [n1] 便签 「连续失败 3 次锁定账号 15 分钟」 位置 400,260 尺寸 200×120
```

树用缩进表达层级（根 0 空格、儿子 2 空格、孙子 4 空格），再补 `nearby` / `selected` 里没出现过的，**同一个元素只列一次**；连线不写 bounding box（位置由两端算出来）；`hasCycle` 时说明「有的连线绕成了环」。

**修完的实测（在浏览器里抓的真实请求体）**：模型发出
`{"elements":[{"type":"note","text":"记得改密码","relativeTo":{"id":"s3"},"direction":"below","gap":40,"width":200}]}` → 便签落在 `100,500`；
`{"relativeTo":{"id":"s1"},"direction":"right","gap":40}` → 新形状落在 `320,140`（= 120 + 160 + 40，**精确**）。
修之前同一条指令是失败的。

#### 这一节的教训

**「模型做错了」先别怪模型 —— 先看它拿到了什么信息。** 三次 tool call 失败，第一次看到错误信息的第一反应是「模型不认识 id」。查下去才发现：我们有一份完整的、带 id 的元素清单躺在 `CanvasContext` 里，但**一个字都没写进提示词**。同时也要承认另一半：错误消息驱动的自我纠正**确实生效了**（模型第二次自己改对了）—— 所以「错误信息要写清楚怎么改」这条也验证过了。两件事都要做：**给它看得见的信息，也给它改得动的错误**。

**当前测试与检查状态**：`npm run verify` → **621 passed / 18 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / viewport 24 / connector-path 22 / store 97 / **openai 67** / **rich-text 11** / model-config 19 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 31。
变异测试：元素清单 **9/9**（第一遍 8/9，漏的那条是「树和 nearby 的同一元素要去重」真没测到，补了一个用例后 9/9）；`parseInline` **5/5**。

### v1.8 · 2026-11-16 · 体检修掉的两个 P0 安全缺口

起因是一句「检查一下现在的版本有没有问题」。构建、控制台、网络、`git status` 全部干净，**跑真模型也成功** —— 问题出在「跑通了」和「按设计跑」之间的缝里。两个都是**测试全绿、功能代码全在、产品里却拿不到**的类型。

| # | 缺陷 | 根因 | 修法 |
|---|---|---|---|
| 20 | **高风险操作的二次确认，产品里永远看不到** | `needsApproval()`（`src/agent/session.ts:130`）第一行是 `if (s.mode !== 'plan_then_execute') return false;`，而 `src/ui/ChatPanel.tsx` 把 `mode` **硬编码成 `'auto_with_rollback'`**，界面上没有任何入口能切过去。审批卡片、批准/拒绝、`resolveApproval` 全都有测试、都能跑 —— 只是永远走不到 | `AgentSession` 加**运行时**可切的 `getMode()` / `setMode(mode)`（`session.ts:60-72`、`:462-467`）；`let mode` 替掉 `const mode`。新增 `src/ui/execution-mode.ts`（`EXECUTION_MODE_KEY` / `DEFAULT_EXECUTION_MODE` / `normalizeExecutionMode` / `describeExecutionMode` / `loadExecutionMode` / `saveExecutionMode`）与 `ChatPanel` 里的「自动执行 / 先确认」开关 |
| 21 | **点一次撤销，操作日志说「还没有改动」** | `history` **同时**当撤销栈和操作日志用，界面读的就是 `getHistory()`。`undo()` 里 `history.pop()` 一下，那条记录就从界面上蒸发 —— 而 `undo()` 自己那次回放又刻意不记日志。用户动了两次手（删 + 撤销），日志说无事发生 | `store.ts` 把两者**拆成两个数组**：`history`（撤销栈，`pop` 就没了）和 `log`（履历，append-only）。`undo()` 走 `appendLog(inverse)`，被撤销的那条仍然留着。新增 `CanvasStoreApi.getLog()`；`DEFAULT_MAX_LOG = 200`（比撤销栈长 —— 它是给人和 Agent 看的履历）；`ChatPanel` 改读 `getLog()` |

**两条设计约束（都写进了注释和测试）**：

1. **`setMode` 下一轮生效，正在跑的这一轮不受影响。** `mode` 只在 `session.ts:409` 建 `RunState` 时被读一次，`needsApproval` 读的是 `s.mode`。如果改成读闭包里的实时变量，用户在模型思考时点了开关，就会「看着屏幕上的『先确认』，东西已经被删了」—— 一轮跑到一半改规则，会让「已经点了发送的那一次」行为前后不一致。
2. **`normalizeExecutionMode` 对不认识的值必须回落默认。** 漏过去的话 `needsApproval` 拿它跟 `'plan_then_execute'` 比会得 false，结果是**悄悄变成自动执行** —— 用户以为自己开着审批。

**为什么执行方式不塞进 `ModelConfig`**：`ModelConfig` 是「用哪个模型」，执行方式是「Agent 能不能直接改我的画布」，风险等级不一样。混在一起的话，用户换模型时顺手把审批关掉是看不出差别的。

**验证（全在浏览器里点出来的，不是看代码推的）**：

| 步骤 | 结果 |
|---|---|
| 默认状态 | 「自动执行」`aria-pressed=true`，提示「自动执行（随时可撤销）」 |
| 点「先确认」 | 按钮切换，`localStorage['ai-canvas.mode.v1'] = 'plan_then_execute'`，提示变成「先确认（改画布前停下来问你）」 |
| 说「把 n1 那个便签删掉」 | 弹出确认卡片：「需要你确认：删除元素 / 影响 1 个元素 / 风险等级 high」，**元素数不变（n1 还在）**，`done: awaiting_approval` |
| 点「拒绝」 | 画布**一个元素没动**，工具卡片显示失败，模型自己说「还留在画布上，要是还想删跟我说一声」 |
| 再说一次 → 点「批准」 | n1 真的被删，卡片消失，日志记「删除 1（Agent）」 |
| 切回「自动执行」再删标题 | **没有卡片**，直接删掉 `t1`，几何元素 4 → 3 |

**测试**：`session.test.ts` 新增 `describe('执行方式可以运行时切换')` 6 个（默认值 / 建会话传入能读回 / 切到先确认会停下来 / 切回来又直接跑 / 切换不丢会话历史 / **一轮跑到一半切开关不影响这一轮**）；`store.test.ts` 新增 `describe('操作日志（append-only，撤销也留痕）')` 10 个；`execution-mode.test.ts` 12 个（含「别人往这个 key 里写了垃圾」和「存储读/写抛异常不炸」）。**变异测试 `session.ts` 的开关 4/4 全抓住**：`getMode` 永远返回默认 / `setMode` 什么也不做 / 建会话传入的 mode 被忽略 / `needsApproval` 读实时 `mode` 而不是本轮快照。

**当前测试与检查状态**：`npm run verify` → **649 passed / 19 个文件**；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / viewport 24 / connector-path 22 / **store 107** / openai 67 / rich-text 11 / model-config 19 / **execution-mode 12** / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / **session 37**。

**这一节的教训**：**「有测试」和「用户碰得到」是两件事。** 审批流有 7 个测试全绿，产品里却一次都不会触发 —— 因为它挂在一个界面上切不过去的开关后面。以后每加一条「安全相关」的路径，除了单测，还要在界面上真的点一遍；点击这一步没有替代品。

### v1.9 · 2026-11-16 · 完整交互回归（两处排版缺陷）

一句「多测试一下」换来一轮把**每个交互都在浏览器里点一遍**的回归。全程用真模型（`deepseek-v4-flash`），不是 Mock 剧本。通过的部分：干净加载 7 个元素、工具栏建元素、撤销 ×5、点选、拖拽（世界坐标位移 `(+200,+72)` 与拖拽**精确一致**，连线自动重路由，日志只多 1 条）、双击改字（提交后日志多 1 条）、缩放（`+` ×2 → 156%，点百分比回 100%）、`arrange_elements`（**首次在界面里实测**：对齐到 `x=120`、间距精确 40）、选中后提问（模型正确锁定 `n1`）、`connect_elements`（**首次在界面里实测**）。控制台 0 条、网络全部成功。

修掉的两处：

| # | 缺陷 | 根因 | 修法 |
|---|---|---|---|
| 22 | **连点工具栏按钮，新元素精确重叠** | `App.tsx` 的 `addElement` 一律用视口正中当落点。连点三次矩形/椭圆/菱形 → 三个元素**同一个坐标**，用户只看得见最上面那个，会以为按钮坏了 | 新增纯函数 `src/canvas/placement.ts` 的 `findFreeSpot(size, center, elements, step = 28, tries = 40)`：从中心开始，被占就让开一步再试。`PLACEMENT_STEP = 28`、`PLACEMENT_TRIES = 40`，到顶也返回一个位置，绝不返回 `undefined` |
| 23 | **直角折线的标签压在中段那条线上** | `connectorLabelPoint(from, to, offset)` 只看得见两个端点，不知道线实际怎么走。`orthogonal` 且两端不对齐时，路径的中段是一条横穿 `midY` 的**横线**（或竖穿 `midX` 的竖线），而标签恰好被推到「两点中点的侧方」—— 正好落在它身上 | 签名加第四个参数：`connectorLabelPoint(from, to, offset = 12, routing = 'straight')`。`orthogonal` 且未对齐时让开**中段**：竖向为主 → `{x: midX, y: midY - offset}`（落到中段横线上方）；横向为主 → `{x: midX + offset, y: midY}`。已对齐或 `straight`/`curve` 沿用老规则。`CanvasView.tsx` 把 `connector.routing` 传进去 |

**为什么 `findFreeSpot` 放在契约层而不是 `App.tsx` 里**：它和 `endpointPoint` / `connectorPath` / `connectorLabelPoint` 一样是**纯几何函数** —— 给它数字、返回数字，不碰 store、不碰 DOM。放在 `src/canvas/` 里就能直接写测试断言坐标，而不是装个 React 环境去「点点看元素有没有叠在一起」。组件里只留一行 `findFreeSpot(box, center, doc.elements)`。

**为什么标签要按 routing 分叉，而不是统一往外推得更远**：推得更远只能治标 —— 线是拐的，标签离「两点中点」越远，越容易撞上另一段。得让标签知道**中段在哪**。这也是 `connectorPath` 和 `connectorLabelPoint` 必须住在同一个文件里的原因：它们共享同一套「这条线长什么样」的知识，分开放就会各写一版、慢慢对不上。

**实测数字（`getBBox` 量的，不是目测）**：真模型建的 `t1 → s3` 直角折线，path 是 `M 240 60 L 240 245 L 200 245 L 200 430`，标签「结束」落在 `(220, 233)`。中段横线在 `y = 245`（线宽 2 → `244..246`），标签盒子底边 `239.2` → **净空 4.8px，不重叠**。改动前这个标签在 `(272, 235)`，正好压在那条横线上。另外四条新形状落在 `(499,382) (583,466) (667,550) (751,634)`，**两两不相交**（用 `boundsIntersect` 逐个验的）。

**测试**：`src/canvas/placement.test.ts` 新增 11 个（空画布用中心 / 被占就让开 / 让开后不相交 / 连着两个占位继续让 / 连点 4 次两两不相交 / **连线不占位** / **文本也占位** / 让到头也给一个位置 / 返回整数像素 / 不改传入数组）；`connector-path.test.ts` 的 `describe('connectorLabelPoint')` 从 7 个加到 12 个（新增 orthogonal 竖着拐 / 横着拐 / 已对齐走直连规则 / `curve` 走直连规则 / 不传 routing 等于 straight）。`connector-path.test.ts` 15 → 27。
**变异测试（9 个，临时脚本已删）→ 9/9 全抓住**：永远用中心(6 failed) / 只往右挪不斜着挪(4) / 坐标不取整(1) / 文本不算占位(1) / 少让一步(1) / 相交判定写反(10) / 标签忽略 routing(2) / orthogonal 偏移方向搞反(2) / 已对齐也走拐弯分支(1)。

**这一轮踩到的两个「假警报」，都写下来免得下次再踩**：
1. **`lineFor` 之类的测试辅助会命中提示词里的说明句。** 断言「元素行里出现了 `[s1]`」时，提示词开头那句「用下面方括号里的 id（`[s1]` 就是 s1）」先被命中了 —— 测试红了，实现其实是对的。涉及提示词/文档这类**既有正文又有举例**的字符串，辅助函数必须先把范围收窄（这里收窄成 `/^\s*- \[/` 开头的清单行）。
2. **手动 `dispatchEvent(new FocusEvent('blur', { bubbles: false }))` 触发不了 React 的 `onBlur`。** React 17+ 监听的是**冒泡的 `focusout`**。用非冒泡的 `blur` 去测「改完字点别处提交」，会得到「没提交」的假警报。要在浏览器里验这类交互，就用 `dsh_browser_click` 真点一下别处。

**变异测试的第三次教训**：这一轮第一遍有个变异报「没抓住」，查下去是**我写的变异本身就是空操作** —— 把 `if (!isGeometric(el)) continue;` 改成 `if (el.type === 'connector') continue;`，两者对连线和非连线元素的行为完全一样，代码根本没变。教训和 v1.3/v1.4 是同一条，这次记牢：**「没抓住」先证明变异真的改变了行为，再动测试。**

**当前测试与检查状态**：`npm run verify` → **665 passed / 20 个文件**；`npm run build` 通过；`tsc` **exit 0**。
分布：几何 18 / 契约 19 / viewport 24 / **connector-path 27** / **placement 11** / store 107 / openai 67 / rich-text 11 / model-config 19 / execution-mode 12 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 37。





### v2.0 · 2026-11-16 · 持久化（IndexedDB）

P0 里唯一完全没做的一条：「持久化刷新可恢复」。做完之后刷新页面不再回到示例画布。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 20 | 新增 `src/canvas/persistence.ts`（`DocBackend` 抽象 + IndexedDB 实现 + 内存实现） | 直接用 `indexedDB` 的话，**测试里没有它** —— 要么整块逻辑测不到，要么写一堆 `if (typeof indexedDB === 'undefined')` 分支 | **A**：归属不变；**C**：`main.tsx` 装配 |
| 21 | `parseDoc()` 是**严格**的：除了 `viewport`，任何字段不认识、缺、类型不对，整份丢掉 | 上次迭代把 `schemaVersion` 升到 2 之后，旧数据读出来会是**半个画布** —— 那比白屏更难查。宁可明确地退回示例 | **A**：加字段要同步改它；**B**：工具**不**能依赖「存进去什么就读出什么」 |
| 22 | `viewport` 坏了**不丢整份**，补 `{x:0,y:0,zoom:1}` 继续用 | 视口是「看的姿势」不是内容。为了姿势丢掉用户画的东西，代价完全不对称 | **A** |
| 23 | `saveDoc()` **不抛异常**，且**校验不过就不写** | 调用方是自动保存，抛出去只会变成没人接的 unhandled rejection；写坏的进去 = 下次启动白屏 | **A**：任何存储写入都照这个形状 |
| 24 | `attachAutosave()` 是**防抖**不是节流，且 **stop 时补一次** | 拖一次元素会触发几十次 `updateElements`；节流会写出几十条中间状态。而 `clearTimeout` 直接返回会让最后一次白改 | **A** |
| 25 | 自动保存**只认 `doc` 的引用变化** | 选中态、视口、操作者都会触发 subscribe，但它们不改内容；照单全收会每点一下元素就写一次盘 | **A** |

**装配决定**：`main.tsx` 改成 `bootstrap()`，**先 `await loadDoc()` 再挂载**。
不在 `App` 里读的原因：store 是在 `useState` 的惰性初始化里建的、只建一次。等异步结果回来再改 store 的 `doc`，等于让每个组件都面对「doc 可能随时被换掉」。在挂载前 await 一次，store 从出生起就是对的。

**两个实现细节（都会真的出 bug）**
1. `createIndexedDbBackend` **要等 `tx.oncomplete`，不能等 `request.onsuccess`** —— 后者只说明请求被受理，这时用户关标签页，数据可能还没落盘。
2. **打不开的 promise 不能一直缓存**。隐私模式下第一次 `open` 会失败；如果失败结果被永久缓存，用户退出隐私模式后也再也存不上了。所以 `void promise.catch(() => { opening = null; })`。

**变异测试 15/15**（`.tmp-mutation-persist.mjs`，跑完已删）。第一遍 11/15，四个漏掉的里**三个是真测试缺口**：
- 「不校验元素类型」漏掉 —— 用例只给了 `{id:'a', type:'sticker'}`，**因为缺 `z` 被别的检查先判死**，测试是「碰巧通过」。改成给一个除了 `type` 之外全合法的元素才真的测到。
- 「`parseDoc` 直接返回入参」漏掉 —— 变异改的是**连线分支**的 `return clone(raw)`，而测试文档里只有形状，那条分支根本没走到。补了「连线也是副本（它走的是另一条分支，别只测形状）」。
- 「`saveDoc` 写没校验过的原对象」漏掉 —— 没有任何测试拿**坏文档**调 `saveDoc`。
- 第四个是**我的变异写错了**：把 `setTimeout(flush, delay)` 的 delay 改成 0，在 fake timers 下同样是空操作。

**浏览器实测（`http://localhost:5173/`）**

| 步骤 | 结果 |
|---|---|
| 首次加载 | 徽标「示例画布」，7 个元素（没有存过 → 退回 fixture） |
| 点两次工具栏 | 9 个元素；新元素落在 `419,392` 和 `555,438`（不重叠） |
| 等 300ms | 徽标变「已保存到本地」 |
| **刷新页面** | **徽标变「本地已恢复」，仍是 9 个元素**，位置一模一样 |
| 点「重置画布」 | 确认后清空本地保存并重载 → 回到 7 个示例元素，徽标「示例画布」 |
| `dsh_browser_console` | 0 条 |

**测试分布（701）**：几何 18 / 契约 19 / viewport 24 / connector-path 27 / placement 11 / store 107 / **persistence 36** / openai 67 / rich-text 11 / model-config 19 / execution-mode 12 / registry 32 / tools-index 15 / create-elements 45 / update-elements 43 / delete-elements 28 / connect-elements 35 / arrange-elements 47 / builder 42 / mock 26 / session 37。

### v2.1 · 2026-11-16 · 元素检索（⭐️2 关键词检索）

到这一版之前，`ElementRetriever` 这个接口在 `protocol.ts` 里躺了三天，零实现；
`ContextBuilder` 的关键词桶用的是**整串子串匹配**。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 26 | 新增 `src/agent/context/retriever.ts`：`queryTerms()` / `scoreElement()` / `createKeywordRetriever()` | 整串子串匹配下，用户说「把开始那个框删掉」时**一个元素都匹配不上** —— 整句话不是任何元素的子串。裁剪一紧，模型就看不到用户正在说的那个元素 | **B**：关键词桶改用它 |
| 27 | 中文按**二元组**切，英文按空白标点切 | 没有词典就永远不会「切错词」；「进入首页」能切出「首页」，长句能切出「开始」 | **B** |
| 28 | 打分：文字命中 3 / id 命中 2 / 类型名命中 1，全部词命中再 +2 | 类型名进检索意味着问「便签」能找到便签（它的文字里一个「便签」都没有）。全命中加分让「问矩形先给矩形」，而不是某段提到「形状」的文字 | **B** |
| 29 | 同分按 id 排序 | 不定序的结果会让「同样的提问每次给模型的东西不一样」，缓存全失效，出了问题也没法复现 | **B** |
| 30 | `ContextBuilder` 的关键词桶改成按相关度排序（`keywordRanking()`） | 原来这个桶的顺序是 z 顺序 —— 裁剪一紧，先被塞进去的是「z 最小的」而不是「最相关的」 | **B** |
| 31 | 新增工具 `search_elements`（第 6 个，只读） | 接口实现完却没人能调，等于没做。画布大了之后「把整张画布列一遍」既费 token 又淹掉重点 —— 给模型 search，而不是 list | **B**：`ALL_TOOLS` 多一个；**C**：界面不用改，工具卡片自动显示 |

**`search_elements` 的三条设计约束**
1. **`patch` 恒为 `null`**，`risk: 'low'`、`requiresConfirmation: false`。只看不写的工具弹二次确认，只会训练用户闭眼点「同意」。
2. **找不到不是错误**。返回 `success` + 空列表 +「画布上没有和「X」相关的元素」。报错会让模型以为是自己调用错了，然后反复重试同一个查不到的词。
3. **检索器是注入的**（`createSearchElementsTool(retriever)`）。默认关键词；换成语义检索时工具本身一行都不用改 —— 这正是 `ElementRetriever` 这个接口存在的意义。

**测试**：`retriever.test.ts` 34 个、`search-elements.test.ts` 26 个、`builder.test.ts` 加 2 个（44）。全量 **737 passed / 22 files**，`tsc` exit 0。
**变异测试 14/14**（`.tmp-mutation-retriever.mjs`，跑完已删）：中文不切词 / 单字不成词 / 不转小写 / 不去重 / 标点当分隔符 / id 不参与 / 类型名不参与 / 连线读错字段 / 无全命中加分 / 形状不带种类 / limit 失效 / limit 不钳制 / 同分不兜底 / 完全不排序。

**三条这一轮踩到的坑**
1. **变异「没抓住」的第三种可能：变异本身是空操作。** 删掉 `if (score === 0) return 0;` 这条 —— score 为 0 时 `matched` 必然是 0，而 `terms.length` 已保证 > 0，所以照样返回 0。**不是测试弱，是这一刀没改变行为。**
2. **测试「碰巧通过」。** 我最初写的负数 limit 用例只命中 1 个元素 —— 而 `slice(0, -3)` 对长度 1 的数组恰好也返回空数组，所以在「没做非负钳制」的实现上照样通过。换成 3 个命中才真的测到。
3. **用 Python 改这个仓库的文件会把 LF 变成 CRLF**（Windows 下 `io.open(..., 'w')` 默认做换行翻译）。第一次跑变异脚本时 8 条报「找不到了变异目标」，全是这个原因。改这个仓库的文本文件一律用 `newline=''`，或者干脆用 edit 工具。

### v2.2 · 2026-11-16 · 主动体检画布（P1 ⭐️4）

课题原话：「主动发现孤立节点、重复内容、层级混乱并建议」。

| # | 改动 | 为什么 | 影响谁 |
|---|---|---|---|
| 32 | 新增 `src/agent/analysis.ts`：`analyzeCanvas(elements)` / `renderReport(report)` | 全是**纯函数**：输入一组元素，输出一组结论。没有 store、没有 DOM、没有 LLM —— 每条判断都能用「输入 JSON → 断言 JSON」测 | **B** |
| 33 | 四类结论：`isolated` 孤立节点 / `duplicate` 重复内容 / `overlap` 重叠遮挡 / `nearly_aligned` 差一点点对齐 | 「层级混乱」落成了可判定的两条：压在一起（overlap）和本该对齐却差几个像素（nearly_aligned）。后者才是「看着别扭但说不出哪不对」的真凶 | **B** |
| 34 | 新增 `Finding { kind, severity, elementIds, title, detail, suggestion }`，severity 只有 `warn` / `info` | `warn` = 基本可以确定画错了；`info` = 提一句，可能是有意为之。分两档是为了让模型知道哪些可以直接建议改、哪些要先问一句 | **B / C**：界面可以按 severity 上色 |
| 35 | `CanvasContext` 新增**可选**字段 `analysis?: AnalysisReport` | 模型不用先调一次工具就知道画布有什么毛病 —— 这才是「主动」。可选是为了手工拼的测试上下文不炸 | **B**：`ContextBuilder` 负责填；**C**：不用管 |
| 36 | `ContextBuilder.build()` 每次都现算一份，覆盖**整张画布**（不受 `budget` 裁剪影响） | 裁剪只影响「列给模型看哪些元素」，体检看的是全貌。两者混在一起会得出「画布只有 5 个元素」这种错结论 | **B** |
| 37 | 新增工具 `review_canvas`（第 7 个，只读，**无必填参数**） | 提示词里只放最值得先看的 3 条；想看全部、或者用户明确点名「只看重复的」，模型自己调它 | **B**：`ALL_TOOLS` 多一个；**C**：不用改 |
| 38 | `buildSystemPrompt()` 新增「## 画布上可以提的地方」一节，最多 3 条，且明说「用户没问的时候最多提一句」 | 不写这句，模型每一轮都会把体检结论复述一遍，变成唠叨。**有结论才出现这一节** —— 干净画布不该被硬塞一段「你很干净」的废话 | **B** |

**`analysis.ts` 的判定口径（都写成了有名字的常量，不是散落的魔法数字）**
- `ALIGN_TOLERANCE = 8`：差 8px 以内才算「本该对齐却没对齐」；超过就是明显不同的两列。
- `OVERLAP_RATIO = 0.3`：交集占「较小的那个元素」的比例。边挨着边（交集为 0）不算。
- `MAX_FINDINGS_PER_KIND = 3`：同一类最多 3 条。体检报告是给人和模型看的，刷屏等于没说。
- 六条参考线：左边缘 / 水平中心 / 右边缘 / 上边缘 / 垂直中心 / 下边缘。同一组元素只报一条 —— 左/中心/右会同时命中，报三条等于刷屏。
- **标题文本不算孤立**：`t1` 这种标题 0 度是正常的，说了只会变噪音。孤立的图形和孤立的便签也分开说，因为前者的建议是「接上去」、后者是「你要是故意的就忽略」。

**`review_canvas` 和 `search_elements` 一样是只读的**：`patch` 恒为 `null`、`risk: 'low'`、`requiresConfirmation: false`，调用前后画布和操作日志一个字节都不能变（有测试钉着）。
唯一多出来的一条约束：**不认识的 `kinds` 是错误，不是忽略**。静默忽略会让模型以为「画布没问题」，而真相只是它把筛选条件写错了。

**测试**：新增 `analysis.test.ts` 35 个、`review-canvas.test.ts` 25 个；`builder.test.ts` +4（48）、`openai.test.ts` +7（74）、`index.test.ts` 改为「两个只读工具」。

**两条这一轮踩到的坑**
1. **测试期望写错了两次，都是「我以为夹具是干净的」。** `fixtures/sample-canvas.json` 里的 `n1`（便签）确实一条线都没连 —— 体检把它点出来是**对的**，是我的用例先入为主写了 `findings).toEqual([])`。夹具不干净不是 bug，是它本来就在演示「一张随手画的图」。
2. **`validate()` 的返回类型不是 `ToolResult`。** `protocol.ts` 里有两套：`ValidationResult<A> = {ok:true,value} | {ok:false,errors}` 给 `validate()`，`ok()` / `fail()` 是 `ToolResult` 的构造函数。第一版把两者混用，`v.errors` 拿到 `undefined`，报错信息还是「Cannot read properties of undefined」这种看不出所以然的。

### v2.3 · 2026-11-16 · 界面重做（C 的线）

只动了样式，没动任何数据结构和协议 —— 但记一笔，因为有两个新文件。

| # | 改动 | 说明 |
|---|---|---|
| 39 | 新增 `src/ui/icons.tsx` | 工具栏和发送按钮的线性图标。`currentColor` + 14px，hover/disabled 不用各写一套。**没有引入任何图标库** —— 八个图标手写 SVG 比拉一个依赖划算 |
| 40 | `src/ui/styles.css` 整份重写（770 行） | 设计令牌集中到 `:root`：表面三档、描边两档、文字三档、强调色、状态四色、圆角四档、投影三层。改主题只改这一段 |
| 41 | 输入框改成「发消息卡片」 | `.chat-input` 从「一个 textarea + 一个右下角按钮」变成一张圆角卡片，聚焦时整卡高亮。按钮不再自己占一行挂在最右边 |

**结论：样式改动不影响 `npm run verify`（837 全绿）和 `npm run build`。**
界面的东西没有组件测试，靠浏览器实测 —— 这条是这次唯一没被测试覆盖的部分，记在这里免得下次以为「测试全绿就万事大吉」。

**配色为什么改**：原来整体偏灰偏淡（背景 `#f6f7f9`、次要文字 `#94a3b8`、描边 `#e2e5ea`），
在 1080p 屏幕上看着「没渲染完」。现在背景 `#e8ecf4`、次要文字 `#6b7a91`、描边 `#c9d3e2`，
投影分三层（`--shadow-sm/md/lg`）而不是一层重阴影 —— 单层重阴影会让所有面板看着像浮在纸上。

### v2.4 · 2026-11-16 · 第八个工具 summarize_history（P1 ⭐️4 的底座）

新增 `src/agent/history.ts`（纯函数）+ `src/agent/tools/summarize-history.ts`。

**分工**：工具把事实摆整齐，**模型负责写成给人看的散文**。
让工具自己吐一段润色好的汇报是错的 —— 模型的文风受提示词控制，
工具的文案只会在每次提问里重复一遍，还改不动。

**`history.ts` 全是纯函数**（输入 `CanvasPatch[]`，输出 `HistoryReport`）：

| 导出 | 说明 |
| --- | --- |
| `DEFAULT_HISTORY_LIMIT = 30` | 默认列多少条。再多只是浪费 token |
| `MAX_HISTORY_LIMIT = 200` | 上限。日志本身最多 200 条，要更多也没得给 |
| `summarizeHistory(patches, limit)` | 取最近 N 条 + 统计 |
| `renderHistory(report)` | 压成一段纯文本 |

**统计覆盖整份日志，`entries` 才是被 limit 切过的那一段** ——
和 `review_canvas` 同一个原则。给模型看「最近 5 条」时它同时要知道「一共 200 条」，
否则会说「这张画布一共就改了 5 次」。

**三条细节**：
1. `CanvasPatch.actor` 是**可选**字段，早期写入的 patch 可能没有 →
   退回按 `source` 说（`用户 / Agent / 系统`），总比在汇报里印一个 `undefined` 强。
2. 时间戳坏了只丢时刻，不丢整条记录（`clock` 是空串）。
3. `limit` 传 0 或负数按 1 算 —— 返回空手会让人以为「画布没改过」。

**第八个工具**（`summarize_history`，`risk: 'low'`，无必填参数，`patch` 恒 `null`）：

> 读操作日志，拿到「谁在什么时候改了什么」。用户说「总结一下」「刚才都改了什么」
> 「写个汇报」的时候用它。

`index.test.ts` 相应放宽：只读工具从两个变三个；`argless` 集合加上它；
描述检查里对它的「元素」要求豁免（它讲的是「改动历史」，硬塞「元素」反而写不自然）。

**踩坑（第二次踩同一个）**：`validate()` 返回的是 `ValidationResult`（`{ok:true,value}` /
`{ok:false,errors}`），**不是** `ok()/fail()` 造出来的 `ToolResult`。v2.2 记过一次，
这次又写错了 —— 因为 `ok` / `fail` 这两个名字太像会返回校验结果。
**记法：`ok` / `fail` 只出现在 `execute()` 里。**

另外两个类型事实：`ToolDefinition.validate(args, ctx)` 是**两个参数**（测试里也得传 ctx）；
`ElementMeta` 的 `createdAt` / `updatedAt` 是必填。


### v2.5 —— 操作日志跟着画布一起存

浏览器实测发现：`summarize_history` 刷新之后什么都总结不出来 —— 操作日志只在内存里。

| # | 改动 | 为什么 |
| --- | --- | --- |
| 42 | `src/canvas/persistence.ts` 新增 `CANVAS_LOG_KEY = 'log:current'` | 日志和文档是两个 key：文档是「现在长什么样」，日志是「怎么变成这样的」 |
| 43 | 新增 `parseLog` / `saveLog` / `loadLog` | 和 `parseDoc` **失败策略相反**：文档坏一条整份作废（宁可回退示例也不能画半张），日志**坏一条只丢那一条**（履历不该整段消失） |
| 44 | `clearDoc` 把日志一起清掉 | 「重置画布」之后还留着上次的履历，下次总结会讲一个不存在的画布 |
| 45 | `attachAutosave` 顺带落盘日志 | 日志只比**最后一条的 id**，不比长度 —— 日志有上限，写满之后长度就定住了 |
| 46 | `CanvasStoreOptions.log` 新增 | 恢复出来的日志**只进日志、不进撤销栈**：上次那笔早就撤不回去了，塞进撤销栈会让第一次点撤销撤掉一个用户不记得的操作 |
| 47 | `AppProps.initialLog` + `main.tsx` 读日志 | 装配层改动 |

**一个必须记住的坑：日志要在「落盘时」比对，不能在「收到通知时」比对。**
store 的写入顺序是 `setDoc`（顺带通知）→ `record(patch)` → `appendLog(patch)`。
所以在订阅回调里读 `getLog()` 拿到的是**上一拍**的日志 —— 按那个判断「日志变了吗」会得到「没变」，结果画布存了、履历一条都没存。
改成在 `flush()` 里比对就对了。

**另一个教训（这一轮踩得最疼的）：变异脚本结尾不要写 `git checkout -- <file>`。**
我为了「跑完恢复原样」在脚本末尾加了一句 `git checkout -- src/canvas/persistence.ts src/canvas/store.ts`，
它把**还没提交的实现改动一起还原掉了**（脚本内部逐条用内存里的原文恢复是够的）。
写完实现先 commit，或者让脚本只用内存里的原文恢复，永远不要在这时候碰 git。

测试：`persistence.test.ts` 36 → 54；全量 **896 passed / 27 files**，`tsc` exit 0。
变异 7/7 全抓住（坏条目整份作废 / parsePatch 不复制 / 不校验 ops / clearDoc 不清日志 /
自动保存不管日志 / store 忽略 options.log / 恢复的日志进了撤销栈）。

### v2.6 —— 步数上限（2026-11-16）

| # | 改动 | 位置 | 为什么 |
| --- | --- | --- | --- |
| 48 | `DEFAULT_MAX_TOOL_STEPS` 8 → **30** | `src/agent/session.ts:20` | 8 步是按「一次调用只建一个元素」估的，但模型会批量建，一张 12 个节点的流程图只用 4 步；8 步的真实后果是**复杂的图还没画完就被截断** |
| 49 | 导出 `MIN_TOOL_STEPS = 1`、`MAX_TOOL_STEPS = 200`、`clampToolSteps()` | `src/agent/session.ts` | 上限来自用户输入（也可以是存储里被人改坏的值），夹紧放在 store 之外、会话之内 |
| 50 | `AgentSession` 加 `getMaxToolSteps()` / `setMaxToolSteps()` | `src/agent/session.ts` | 和 `setMode` 同一套路：**运行时可切、下一轮生效**（`maxToolSteps` 只在建 `RunState` 时读一次） |
| 51 | `finish()` 在 `max_steps` 时**先 `yield` 一条 `message` 再 `yield` `done`** | `src/agent/session.ts` | `done` 会把界面的流关掉，那句解释必须排在它前面。`max_steps` 的 `done` 语义没变，测试仍断言 `{type:'done',reason:'max_steps'}` |
| 52 | `buildSystemPrompt(context, stepsLeft?)` 新增「步数快用完」一节 | `src/agent/runtime/openai.ts` | `session` 早就把剩余额度传给了 runtime（`maxToolSteps`），runtime 一直没用 —— 模型不知道自己要撞墙，就会一直开新头 |
| 53 | `src/ui/step-limit.ts` 新建 | 新文件 | 「单轮上限」也是要记住的设置，和模型配置、执行方式一样 |

**两条语义决定**

1. **`normalizeStepLimit` 把 `0` 和负数当「没写」而不是「夹到 1」。** 存储里出现 `0` 不是用户想要 1 步，是数据被改坏了；夹到 1 会让 Agent 一步都不跑就停，用户只会以为它坏了。`setMaxToolSteps()` 走的是另一条路（夹到 [1,200]），因为那是程序调用、语义明确。
2. **「步数上限」和「执行方式」在界面上分成两行。** 它们调的东西不一样：执行方式调的是**权限**（Agent 能不能不问就改画布），步数上限调的是**成本**（一轮愿意让它跑多久）。用户想「更小心」点前者，想「一次做完」调后者。

**一个由日志持久化暴露出来的真 bug（已修）**

浏览器实测 `summarize_history` 时控制台刷出 `Encountered two children with the same key, patch-1`。
根因：操作日志面板用 `patch.id` 当 React key，而 `patchSeq` 每次建 store 都从 0 开始 —— **日志现在会从 IndexedDB 恢复**，刷新之后新写的 `patch-1` 和恢复回来的 `patch-1` 撞名。
修法：`let patchSeq = Math.max(0, ...log.map(seqOfPatchId).filter(Number.isFinite));`（`seqOfPatchId` 用 `/^patch-(\d+)$/u` 取号，人手改过的 id 跳过）。
RED 证据：先加两条测试，得到 `expected 'patch-1' to be 'patch-8'` 和 `expected 'patch-1' to be 'patch-13'`。
**教训：把一个计数器的产物持久化下去，计数器本身就必须跟着恢复 —— 否则「恢复」会制造出重复。** 元素 id 没这个问题，因为 `nextId()` 本来就查 `index.has(id)`。

**测试**：`session.test.ts` 37 → 44（新增 `describe('步数上限')` 7 个 + 模块级辅助 `collectAssistantText`）；`openai.test.ts` 74 → 78；`store.test.ts` 107 → 109；新建 `src/ui/step-limit.test.ts` 8 个。全量 **917 passed / 28 files**，`tsc` exit 0，`npm run build` 通过。
**浏览器实测**：把「单轮上限」调到 10 → `localStorage['ai-canvas.steps.v1'] = '10'`；让它画一张 12 个节点的注册流程图（含 3 个判断节点的失败分支），**4 次工具调用就画完了，没有撞上限**；再让它画三张独立流程图（下单支付 / 退款 / 发货，共 55 个图形元素），**也没有撞上限**。

### v2.7 —— 工具模式：可以选择鼠标在画布上干什么（2026-11-16）

用户的原话是「鼠标不止能调节大小，应该修改成可以选择的方式」—— 在此之前画布只有**一种**鼠标行为：左键点元素 = 选中并拖动，点空白 = 平移。想放新元素只能点工具栏，而它替你决定落在哪（视口正中）。

| # | 改动 | 位置 | 为什么 |
| --- | --- | --- | --- |
| 54 | `src/ui/tool-mode.ts` 新建 | 新文件 | 「选择 / 平移 / 放文本 / 放便签 / 放矩形 / 放椭圆 / 放菱形」七种模式，外加 `TOOL_SHORTCUTS`（v / h / t / n / r / o / d） |
| 55 | `CanvasView` 加 `mode` / `onPlaced` / `onQuickAdd` 三个 props | `src/ui/CanvasView.tsx` | 视图只负责「现在是哪个模式、我点在哪」，**落在哪、放什么东西由 `specAt()` 算** |
| 56 | `beginDrag` 开头 `if (mode !== 'select') return;` | `src/ui/CanvasView.tsx` | 手里拿着「矩形」时在元素上按下再拖，用户想挪的是画布不是元素 |
| 57 | `beginPan` 开头加放置分支 | `src/ui/CanvasView.tsx` | 放置模式点一下就落一个元素，然后**自动切回选择**（放完接着放第二个是少数情况，一直挂在放置模式更容易误触） |
| 58 | `#8` 工具栏拆成 `鼠标模式` + `新建元素` 两组 | `src/ui/App.tsx` | 两组语义不同：一组决定**这一下点击是什么意思**，一组决定**要造什么**。混在一起用户看不出「当前手里是什么」 |
| 59 | 工具栏下面加一条 `.tool-hint` | `src/ui/App.tsx` / `styles.css` | 模式是隐式状态，光靠图标高亮不够；一句话说清「现在拖动会发生什么」 |

**四条语义决定**

1. **`tool-mode.ts` 放在 `src/ui/` 不放 `src/canvas/`。** 这是「界面怎么操作」，不是「画布是什么」—— `CanvasDoc` 里没有任何字段跟它有关，持久化的也是 UI 偏好（`ai-canvas.tool.v1`）不是文档内容。
2. **落点是元素中心，不是左上角。** 用户心里的「放这里」指的是他指着的那一点。`specAt(mode, at)` 收到世界坐标后减去半个 `ELEMENT_SIZE_DEFAULTS`，再 `Math.round`。
3. **`normalizeToolMode` 不认识的一律回落 `select`，`modeForShortcut` 不认识的键返回 `null`。** 两者相反是有意的：存储里的脏值不该让整个画布打不开；而多按一个键就跳回选择，会把正在放形状的人弹出去。
4. **平移模式不清空选中，选择模式点空白才清空。** 挪一下视角看看别处，回来还想接着改刚才选的东西。

**两个容易写错的点**

- **输入框里必须放过快捷键。** `keydown` 监听要判 `target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName)` 再 return —— 否则在便签里打一个 `v`，正在编辑的文字就被拽走了。
- **双击放便签的位置仍然要过一遍 `findFreeSpot`。** 双击的地方可能正好压着别的元素，直接落上去会把它盖住，用户只会觉得「双击没反应」。这也是 `findFreeSpot` 现在唯一的调用点。

**测试**：新建 `src/ui/tool-mode.test.ts` 22 个（RED 确认 `Failed to load url ./tool-mode`）。全量 **939 passed / 29 files**，`tsc` exit 0。
**浏览器实测（量的，不是目测）**

| 测的东西 | 结果 |
| --- | --- |
| 初始状态 | 两个 `.tool-set` = `鼠标模式(选择*, 平移)` + `新建元素(文本, 便签, 矩形, 椭圆, 菱形)`；hint = `拖动可以移动元素，空白处拖动平移画布` |
| 点「平移」 | `is-mode-pan`；viewport 和 `.cv-el` 的 cursor 都是 `grab`；`localStorage = 'pan'` |
| **元素上拖动（平移模式）** | `.cv-world` `translate(0,0)` → `translate(160px, 80px)`（与拖拽位移 +160/+80 **精确一致**）；元素世界坐标仍是 `(80,40)`；`is-selected` = 0 |
| **元素上拖动（选择模式）** | 元素 `(80,40)` → `(130,70)`（+50/+30 精确一致）；`.cv-world` 不动；`is-selected` = 1；日志 `用户 更新 1 个元素：1 个文本` |
| 放置模式 | 点「矩形」→ `is-mode-rect` / cursor `crosshair` / hint `在画布上点一下放置矩形 · Esc 取消`；在 client `(900,500)` 点一下 → 元素 55 → 56，新元素 `x:610px; y:234px; 160×60`，而该点世界坐标 `(690,264)` 减去半个宽高正好 `(610,234)`；**模式自动切回 `select`** |
| 快捷键 | `h` → `pan`；`Escape` → `select` |

**一个量坐标时踩的坑**：`.cv-world` 的 transform 作用在 `.cv-viewport` **内部**，而 `.cv-viewport` 的 top 是 126px（header + toolbar + tool-hint）。把世界坐标当 client 坐标直接算会**每次都点到空白处**，看起来像「选择模式坏了」。要用 `getBoundingClientRect()` 量。

### v2.8 —— 连线工具（2026-11-16）

工具栏「鼠标模式」里加了第三个：**连线**（`C`）。用户的原话是「画布还不完善……可以选择不同的鼠标操作方式」，截图里那排图标还差一个斜箭头。

| # | 改动 | 位置 | 为什么 |
| --- | --- | --- | --- |
| 60 | `ToolMode` 加 `'connect'`（快捷键 `c`） | `src/ui/tool-mode.ts` | 它和 `select` / `pan` 一类：**点元素**而不是**放东西**，所以排在平移后面、放置五个前面 |
| 61 | 新增纯函数 `connectIntent(pending, clicked)` | `src/ui/tool-mode.ts` | 连线的输入是两个元素，鼠标一次只能点一个，所以必然是两拍。把「这一下是选起点 / 连起来 / 取消」抽出来，组件里只剩「交给 store」 |
| 62 | `describeToolMode(mode, pending?)` 多一个参数 | `src/ui/tool-mode.ts` | 连线要分两步说：没有起点时说怎么起头，有了起点时说「再点一个」。一句话覆盖两种状态，用户到第二步就不知道该干嘛了 |
| 63 | 新增 `edgeAnchors(from, to)` | `src/canvas/connector-path.ts` | **这条是这一轮真正的 bug**，见下 |
| 64 | `CanvasView` 加 `onConnectPick` / `connectFrom` / `onConnectCancel` | `src/ui/CanvasView.tsx` | 视图只回答「点了谁」和「起点高亮哪一个」，判断在 App |

**这条是这一轮真正的 bug：不写 `anchor` 的连线是从盒子中心连到盒子中心。**

第一版把 `from: { id }` / `to: { id }` 直接交给 store，画出来的 path 是 `M 200 170 L 200 430` —— 而「开始」的盒子是 `y 140..200`、「进入首页」是 `y 400..460`。也就是说线有 30px 埋在第一个框里、30px 扎进第二个框里，中间还从「凭证有效？」那张图上穿过去（`y 260..340`）。因为 `.cv-connectors` 这个 `<svg>` 是 `.cv-world` 的第一个子节点，元素都画在它上面，所以看起来是「线从框底下钻出来又钻回去」。

根因在契约层：`endpointPoint()` 对 `anchor: 'auto'`（以及不写 anchor）返回 `{ x: x + width / 2, y: y + height / 2 }` —— **盒子正中心**。夹具里那两条连线没这个问题，因为它们显式写了 `anchor: 'bottom'` / `'top'`。

修法是加一个纯函数 `edgeAnchors(from, to): { from: AnchorSide; to: AnchorSide }`：主方向（`|dy| >= |dx|` 算竖向）决定用上下还是左右，相等时按竖向（**只是为了让同样的输入永远给同样的答案**，不是因为它更对）。**永远不返回 `auto`** —— 有一条测试专门遍历 25 种相对位置来钉这一点。

修完实测：同样的两下点击，path 从 `M 200 170 L 200 430` 变成 `M 200 200 L 200 400`，正好是两条边的中点。便签连菱形那条走横向：`M 400 320 L 280 300`（便签左边中点 → 菱形右边中点）。

**两条交互决定**

1. **点起点自己 = 取消，不是连一条自己到自己。** 用户在第二拍又点了同一个元素，意思是「我改主意了」。
2. **Esc 一下先放掉起点，再一下才退出连线模式。** 一次性把整个模式退掉会让用户以为 Esc 把连线功能关了；而且选了一半发现点错了，只想重选起点。

**浏览器实测（量的）**：点「连线」→ `is-mode-connect`，元素上 `cursor: pointer`、空白处 `default`，提示「先点一个元素作为起点，再点另一个连起来 · Esc 取消」；点「开始」→ 它拿到 `.is-connect-source`（蓝色虚线外框），提示变成「再点另一个元素就连起来了 · Esc 取消」，连线数不变、`is-selected` 为 0（连线模式不选中东西）；点「进入首页」→ 连线 2 → 3，日志 `用户 创建 1 个元素：1 个连线`，**模式自动切回选择**。`Esc` 试过：第一下起点没了、模式还在，第二下才回选择。

**测试**：`tool-mode.test.ts` 22 → 32；`connector-path.test.ts` 27 → 35（新增 `describe('edgeAnchors · 连线该从哪条边出去')` 8 个）。全量 **957 passed / 29 files**，`tsc` exit 0。

---

### v2.9 — 框选、改大小、文字自适应、更多形状（用户要求）

| # | 改动 | 落在哪 | 为什么 |
| --- | --- | --- | --- |
| 65 | 新增 `src/canvas/marquee.ts`：`normalizeRect` / `elementsInRect` | 画布 | 框选是**画布**的语义（「这个矩形里有哪些元素」），不是界面的语义 |
| 66 | 新增 `src/canvas/resize.ts`：`resizeBounds(start, handle, dx, dy, options)` | 画布 | 同上 —— 输入一个盒子输出一个盒子，纯函数，不碰 DOM |
| 67 | 新增 `src/canvas/text-fit.ts`：`fitTextBox(box, contentHeight, maxHeight?)` | 画布 | 决定「框要长多高」是规则，量出「字有多高」才是 DOM 的事 |
| 68 | `TextElement` 加可选 `autoSize?: boolean`，`ElementPatch` 同步 | `src/types/canvas.ts` | 见下「两种活法」 |
| 69 | 新增 `SHAPE_KINDS` / `ShapeKind` 单一事实来源 | `src/types/canvas.ts` | 见下 |
| 70 | `ContextBuilder` 加 `setCanvasSize(size)`，`CanvasContext` 加 `visibleBounds?` | `src/agent/protocol.ts` | 见下「模型不知道屏幕多大」 |

**框选：碰到就选，不是全包住才选。** 用户拖一个框的意思是「我要这一片」，不是「我要完全落在这个框里的」。只包含元素一角也算选中，这是所有画布工具的一致行为。

**零面积的框什么都不选。** 那是「点了一下空白想取消选中」的底座。弄错的话随手一点就选中整张画布 —— 而且用户不会觉得是自己点错了，只会觉得这个软件疯了。

**孤儿连线不能靠坐标判断。** 连线两端元素被删掉后 `endpointPoint` 会退回 `(0, 0)`，包围盒塌成原点上的零面积盒子。但 `(0, 0)` 是合法坐标 —— 在原点附近框选时，一条真在那儿的连线和一个塌掉的孤儿长得一模一样。只能问「两端还在不在」（`isConnector` + 端点 lookup 缺失）。

**改大小：对面的那条边/那个角不动，宽高最小 20px。** 宽高一旦变成 0 或负数，元素就再也点不到、也拖不回来，用户只能靠撤销救 —— 这是那种「一次误操作毁掉整个下午」的 bug，所以最小值是硬顶回去的，不是 clamp 提示。

**控制点只在恰好选中一个几何元素时出现。** 多选时改大小要先回答「以谁为基准缩放」，那是另一件事；连线不出现控制点，因为它的位置由两端算出来，给了也拖不动。

**两种活法：框跟着字走，还是字跟着框走。** `autoSize` 省略 = 开（框跟字走，这是新用户的预期：打了一段话不该被裁掉）。**用控制点手动改过一次大小就变成 `false`** —— 用户亲手定了尺寸之后，就不该因为改了一个字被自动改回去。所以 `CanvasView` 在 resize 提交时给文本元素带上 `autoSize: false`。

**`fitTextBox` 只长不缩。** 文字变短时把框收回去看着聪明，实际很烦：用户在框里留了白、或者在别处改了一个字，整个盒子就跳一下。

**⚠️ 量文字高度不能用 `scrollHeight`。** 容器是 `overflow: visible` 的定高盒子，Chrome 在这种情况下报的 `scrollHeight` 明显偏小 —— 实测 61 个字真实要 **57px**，它说 **45px**，结果是框长了一点但还在溢出（比完全不长更糟：用户以为修好了）。正确做法是用 `Range`：

```ts
const range = document.createRange();
range.selectNodeContents(node);
const style = getComputedStyle(node);
const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
const contentHeight = Math.max(Math.ceil(range.getBoundingClientRect().height + padding), node.scrollHeight);
```

`Range` 量的是**真实排版出来的行盒外接矩形**，和容器高矮无关。

**`SHAPE_KINDS` 是单一事实来源。** 加形状之前，`'rect' | 'ellipse' | 'diamond'` 这个联合在五个文件里各写了一遍（契约、持久化校验、store 校验、两个工具的校验）。加一种形状要记得改五处，漏一处就是「界面上画得出来，但 Agent 建不了」——而且报错是 `VALIDATION_FAILED`，看起来像模型的问题。现在改成 `SHAPE_KINDS` 一处定义、五处引用。`tool-mode.ts` 的 `ToolMode` 也直接从它派生（`'select'|'pan'|'connect'|'text'|'note'|ShapeKind`），所以「加一个形状」= 改一行数组 + 加一个图标。

**⚠️ 模型不知道屏幕多大，会把元素放到屏幕外面。** 第一次让真模型「在画布右边加一个圆柱」，它放在 `x = 1020` —— 而可视区只有 1026 宽，元素右边缘 1180 全在侧栏底下，**用户点了发送什么都看不见**。

根因不在模型：`buildSystemPrompt` 里从头到尾没出现过「屏幕多大」。构建器里那个 `DEFAULT_CANVAS_SIZE = { width: 1280, height: 800 }` 是写死的近似，而且只有 `viewport` 那一档裁剪用得上；模型只能按「现有内容最右侧再加一点」猜。

修法是三处加法：`ContextBuilder.setCanvasSize(size)`（`ChatPanel` 用 `ResizeObserver` 量到的真实尺寸喂进去）、`CanvasContext.visibleBounds`（**和 `summary.viewport` 不是一回事** —— viewport 只说相机在哪、缩放多少，不说屏幕多宽）、提示词里加一行「用户现在看到的范围：x …~…，y …~…（新元素尽量放在这块里面，放外面用户看不见。）」。

`setCanvasSize` 要守住 `Number.isFinite` 且 `> 0`：窗口最小化时 `clientWidth` 是 0，那不该把可见区域缩成一条线。

修完实测：同一句话，新元素落在 `(420, 549)` / `(420, 639)` / `(420, 729)`，全在可视区内。

**工具栏放不下时的处理。** 工具从 5 个涨到 12 个之后，「重置画布」被挤到第二行单独一行。三处调整：`.toolbar` 加 `flex-wrap: wrap`（**窄窗口换行总比被裁掉好**）、`.tool-set` 加 `flex: none`（整组一起换行，不压扁内部按钮）、`.tool-set button` 的 padding 从 `5px 12px` 收到 `5px 9px`。另外把**「重置画布」搬到了标题栏** —— 它是文档级操作、和「画什么」无关，而且原来贴着「删除选中」，容易点错。搬完工具栏回到单行 52px。

**测试**：新建 `marquee.test.ts` 16 个、`resize.test.ts` 20 个、`text-fit.test.ts` 8 个；`tool-mode.test.ts` 22 → 32；`connector-path.test.ts` 27 → 35；`builder.test.ts` 44 → 48；`update-elements.test.ts` 里拿 `'triangle'` 当非法形状的那条改成 `'star'`。全量 **1005 passed / 32 files**，`tsc` exit 0，`npm run build` 通过。

**「重置画布」不用 `window.confirm` 了。** 原生弹窗会把整个标签页卡住 —— 弹窗没被点掉之前页面完全不响应任何事件（自动化点它会直接超时，实测过两次）。改成自己画的两拍确认：第一下变成红色的「确定重置？」，3 秒没人理就自己收回去，第二下才真的清空。好处不只是好看：**一次不可撤销的操作，问一句的成本是两次点击，而卡住整个页面不是**。

---

## §8 v2.10 · 操作日志分组折叠 / 气泡问号 / 设置合并（第 71–76 条）

用户提的三件事：**日志要能展开看详细**（连续同类合并）、**对话里加个问号解释一下**、**执行方式和单轮上限并进模型设置**。

### 第 71 条 · `CanvasPatch.toolName?: string` —— 让「用了什么功能」刷新之后还认得出来

日志里「这条是哪个工具干的」，本来靠 `patch.toolCallId` 去会话的工具卡片里查。**但对话不持久化** —— 刷新之后所有历史条目都丢了工具名，同一份日志里有些有标签有些没有，看着就是坏的。

修法零工具层改动：`session.ts` 里已经有一处替工具补 `toolCallId` 的地方（工具自己填不了，`ToolContext` 里没这个字段），在那里顺手加一行

```ts
result.patch.toolName = registry.get(call.name)?.title ?? call.name;
```

`persistence.ts` 的 `parsePatch` 是整体 clone 过去的，新字段自动跟着存。UI 读的时候先信 `patch.toolName`，老数据没有才回退到本次会话的 `toolTitles` 表。

**实测证据**：`window.location.reload()` 之后 `bubbles: 0`（对话是内存的，正常），但 `.log-tool` 标签仍然是「创建元素」。

### 第 72 条 · 日志分组是纯函数，和界面无关

`src/ui/log-groups.ts` 只做一件事：把 `CanvasPatch[]` 折成 `LogGroup[]`。**只合并连着的同类 `source`** —— 中间夹一条别的就断开；`system`（撤销）单独成组，不并进相邻的 Agent 组。分组的 `id` 用第一条的 patch.id（React key 要稳定）。函数**不改传入数组**（测试专门断言 `JSON.stringify` 不变）。

`describeGroupBody(group)` 返回的文案**不含来源** —— 左边已经有个小标，重复写会变成「Agent Agent · 2 次改动」，看着像渲染坏了。

`detailOf(patch)` 把 add / remove / update 三种 op 的 id 分别列出来，同类超过 6 个写「等 N 个」。没有 op 时 `detail` 是空串，而不是「0 个」——「0 个」看起来像出了错。

### 第 73 条 · 气泡的 `?` 按「第几轮」配对，不靠相邻关系猜

`Block` 的每个变体都带 `turn: number`。一轮里可能有好几段文字和好几个工具卡片，中间还可能插错误提示或审批卡片，**靠相邻关系推断「这几条是同一轮的」不可靠**。

`turnRef.current += 1` 用 **ref 不用 state**：事件回调里要读到「刚加过 1」的值，而 state 在同一批事件里还是旧的。

`explainFor(turn)` 收集这一轮的所有工具调用，再用 `toolCallId` **精确配对**出这一轮造成的 patch，算出影响的元素数。文案里那句「Agent 只能通过上面这些工具改画布，每个工具都会返回一条可撤销的改动记录」是有用的 —— 它把「它凭什么能改我的画布」这个问题当场回答了。

### 第 74 条 · 设置合并：安全的开关要一直看得见

「执行方式」和「单轮上限」搬进 `ModelSettings` 之后，**收起那一行仍然把当前值写出来**（`自动执行 · 10 步`）。收起来不等于藏起来 ——「现在是自动执行还是先确认」是安全相关的，用户得随时能瞥见。

这两个控件**即时生效**，不进 `draft`、不走「保存」：它们不需要重建会话（`setMode` / `setMaxToolSteps` 都是运行时可切的），走保存反而让人觉得「没保存就不算数」。

用 `30 步` 而不是「最多 30 步」：360px 的侧栏里多两个字就会被截成「最多 10…」。

### 第 75 条 · 嵌套 li 的样式要显式覆盖

`.log-list li { display: flex; align-items: baseline }` 是给「一行一条」写的。分组之后外层 `<li>` 里装的是「表头 + 明细」两坨，不覆盖就会并排挤在一起，明细里每条也会被拉成一行横排（第一版截图就是歪歪扭扭的多列）。

加两条覆盖：`.log-list > .log-group { display: block; align-items: stretch; gap: 0 }` 和 `.log-entries > li { display: block; padding: 0; border: none; border-radius: 0; background: transparent }`。

**教训：给一个已经存在的列表加一层 wrapper 时，先去读那个列表的 `li` 规则** —— `flex` 会沿着 DOM 树往下传，而它本来只打算管一层。

### 第 76 条 · ⚠️ `flex: 1` 是 `flex: 1 1 0%`，侧栏内容一多就会把聊天记录压成 0 高

`.chat` 原来是 `flex: 1`。侧栏里内容一多（把日志展开），剩余空间变成负数，它就按「基准 0」被压到 0 高 —— **消息还在 DOM 里，`bubbles: 2`，但一条也看不见**。实测 `.chat-log` 的 `clientHeight: 0`，`scrollHeight: 727`。

改成 `.chat { flex: 1 1 auto; min-height: 260px }` + `.chat-log { flex: 1 1 auto; min-height: 120px; max-height: 40vh }`：可以让位给下面的日志，但有下限；聊天记录自己有滚动条，不会把整个侧栏撑成一根长条。

**教训：写 `flex: 1` 之前先问「这个容器的高度是确定的吗，里面的内容会不会超过它」。** 会的话，`min-height` 不是可选项。

### 测试与验证

新增 `src/ui/log-groups.test.ts` 20 个；`session.test.ts` 加 1 条（patch 带工具名）。全量 **1026 passed / 33 files**，`tsc` exit 0。

浏览器实测（真模型）：

| 看什么 | 结果 |
| --- | --- |
| 设置条（收起） | `模型：deepseek-v4-flash  自动执行 · 10 步  设置` |
| 对话栏里还有没有 exec-bar | `.chat > .exec-bar` 数量 **0** |
| 展开设置 | 模型 / API Key / Base URL / 执行方式 / 单轮上限 |
| 一轮之后的问号 | 每个 agent 气泡一个（2 个） |
| 展开问号 | `模型 deepseek-v4-flash`、`执行方式 自动执行（随时可撤销）`、`工具调用 1 次`、`画布改动 没有改动画布` + 工具列表 |
| 日志组表头 | `▾ Agent 4 次改动 · 12:20` |
| 展开日志组 | `修改元素 / 更新 1 个元素：1 个图形 / 更新 s-1 / 12:20` |
| **刷新之后** | 对话清空（内存），但日志从 IndexedDB 恢复，`.log-tool` 仍是「创建元素」 |

---

## §8 v2.11 · 「谁改了什么」：署名

体检时发现一件更根本的事：**画布上原本没有「谁」**。

`patch.actor` 一直是写死的 `'user:local'`（store 那一个值），界面上只按 `patch.source` 标「用户 / Agent」。所以「Agent 观察多人变化并解释谁改了什么」（P1 ⭐️3）根本无从谈起 —— 不是模型不肯说，是数据里就没有这个东西。

### 改动

| # | 改动 | 为什么 |
| --- | --- | --- |
| 77 | 新增 `src/ui/identity.ts`：署名存取 + `normalizeActorName` / `actorIdFor` / `nameFromActor` | 标题栏一个按钮就能改名，存在 localStorage |
| 78 | `CanvasPatch.actor` 改成**跟着 `source` 走**（`actorFor()`） | 见下 |
| 79 | `src/types/canvas.ts` 新增 `actorDisplayName(actor)` | 契约层，因为 `agent/history.ts` 和 `ui/log-groups.ts` 都要用同一套规则 |
| 80 | `AgentRunInput.actor?: ActorId` + 提示词里告诉模型「正在和你说话的人叫「张三」」 | 多人协同时不带这个，模型只能说「有人改了画布」 |
| 81 | `invertPatch()` 补上 `actor: 'system'` | 撤销是系统干的，不是「刚才那个人又改了一次」；带上之后日志里才分得开，否则「Agent 改的」和「你按了撤销」会并成一段 |
| 82 | `groupLog()` 的合并条件加上 `actor` 相等 | 两个人在同一个 source 下交替改，并成一组的话表头只能写「用户 · 6 次改动」—— 而这六次是两个人干的，展开也看不出来 |

### 那条真 bug：Agent 的活签了人的名

**这是这一轮最有价值的发现，而且是浏览器实测逼出来的。**

界面日志里出现了一段 `▸ 张三 2 次改动 · 12:37`，展开是「删除元素 删除 2 个元素 t-1、n-2」「连接元素 创建 2 个连线 c-5、c-6」—— **这些是 Agent 干的，却签着人的名字。**

根因在 `src/canvas/store.ts` 的 `makePatch`：

```ts
// 改之前
return { id: `patch-${patchSeq}`, ops, source, actor, toolCallId, summary, createdAt: now() };
```

`actor` 直接取 store 那一个值（`options.actor ?? 'user:local'`），和 `source` 完全无关。这个 bug **在引入署名之前就存在** —— 只是那时候所有人都叫 `user:local`，Agent 的改动和人的改动混在一起，看不出来。**给每个人起名字，把原有的混淆暴露了。**

修法：

```ts
/**
 * 署名跟着 `source` 走，不是「画布的主人是谁」。
 *
 * `source` 早就把「谁干的」分开了（用户 / Agent / 系统），但 `actor` 一直直接取
 * store 那一个 —— 于是 Agent 改的每一条都签着正在看画布的那个人的名字，
 * 「哪几条是 Agent 干的」在界面上永远看不出来。
 */
function actorFor(source: PatchSource): ActorId {
  if (source === 'agent') return AGENT_ACTOR;
  if (source === 'system') return 'system';
  return actor;
}
```

**教训：一个字段同时承担两件事的时候，第二件事没做对是看不出来的。** `actor` 名义上是「谁改的」，实际上一直是「store 的持有人是谁」。只有当你开始**使用**第一个语义，才会发现它从来没实现过。

### 两个越小越容易写错的点

**一、`user:local` 不是「一个叫 local 的人」。** 它是 v1 的默认署名。`actorDisplayName` 里专门有一条：

```ts
// `user:local` 是 v1 的默认署名，它不是一个「叫 local 的人」——
// 印成「local 3 次」会让人以为画布上还有第三个人在改。
if (actor === 'user:local') return '用户';
```

**二、控制字符换成空格，不要删掉。** `normalizeActorName('张\u0000三')` 期望是 `'张 三'` 不是 `'张三'` —— 直接删会让「张\n三」和「张三」看起来是同一个人。**改的是测试不是实现。**

### 测试与验证

新增 `src/ui/identity.test.ts` 17 个、`log-groups` +9、`history` +4、`canvas.contract` +5、`store` +4。全量 **1066 passed / 34 files**，`tsc` exit 0。

浏览器实测：

| 看什么 | 结果 |
| --- | --- |
| 加载时的署名按钮 | `你是谁：我` |
| 改名前建的便签 | 日志组表头 `▸ 我 1 次改动 · 12:34` |
| 升级前的老记录 | `▾ 用户 4 次改动 · 12:20`（`user:local` → 「用户」，兼容分支也验到了） |
| 改名成「张三」后建的便签 | `▾ 张三 1 次改动 · 12:36` |
| Agent 只要是真的改了画布 | `▾ Agent 1 次改动 · 12:38` —— **独立成组，不再混进人名下** |

> ⚠️ **合成事件改不动这个名字。** `dsh_browser_execute` 里 `new KeyboardEvent('keydown', {key:'Enter'})` + `input.blur()` 之后输入框还挂着、`localStorage` 还是 `null`。改成真事件路径（点 → 输入 → `Enter`）立刻就对了。**React 的受控输入 + 键盘提交这套，合成事件不可靠。**

---

### v2.12 · 右键菜单

| # | 改动 | 文件 |
| --- | --- | --- |
| 83 | 新增 `src/ui/context-menu.ts`：`selectionAfterContextMenu` / `clampMenuPosition` / `buildMenu` | 纯函数，新文件 |
| 84 | 新增 `src/canvas/element-ops.ts`：`duplicateSpecs` / `reorderZ` / `zSpecs` | 纯函数，新文件 |
| 85 | `CreateElementSpec` 新增 `autoSize?: boolean` | `src/types/canvas.ts` |
| 86 | `CanvasViewProps` 新增 `onContextElement` / `onContextBlank` / `editTarget` / `onEditStarted` | `src/ui/CanvasView.tsx` |

**四条语义决定**

1. **右键的选中规矩分三种，不是一种。** 点在**没选中**的元素上 → 只选它；点在**已选中**的元素上 → 整批留着；点在**空白处** → 保持不动。第一种最重要：如果这里也「保持不动」，用户右键一个没选中的元素再点「删除」，删掉的是上一次选中的那批 —— 菜单里最危险的一种错。第二种是「选了五个想一起删」的常见动作，把整批打散成单个反而更难用。

2. **菜单项的顺序固定，变灰的项也留着，并且下面直接写为什么点不了。** 菜单项跟着状态跳来跳去比灰着难用得多：用户第二次右键闭眼点「删除」的位置，跳走的可能是「撤销」。同理，`hint` 只在变灰时出现 —— 能用的时候不需要解释。

3. **`duplicateSpecs` 的产物里没有 id，也没有 ref。** 元素 id 只有 store 能生成（冻结约定第 2 条）；自己编一个 `copy-1`，第二次复制就撞车。连线复制时端点照旧指着原来那两个元素 —— 复制一条线得到的是「同样两个节点之间的另一条线」，不是一条指向空气的线。

4. **`reorderZ` 只返回真的变了的那些。** 点了菜单但顺序没变就返回 `[]`，调用方据此不写 patch。每点一次写一条空记录的话，撤销栈很快被灌满，用户点五次撤销都退不回真正想退的那一步。

**两条必须记住的实现细节**

- **`event.preventDefault()` 不能省。** 不拦住浏览器自己的菜单，用户看到的是「复制图片地址」而不是「删除」。三处都挂了 `onContextMenu`（容器 / 元素 / 连线的 `.cv-connector-hit`），元素和连线两处还要 `stopPropagation()`，否则会冒到容器上按「空白处」处理。
- **菜单尺寸是「先估后量」，不能只估。** 第一版按「每行 38px」估高度，实测带着提示行的菜单会到 335px（大于估的 320px），贴着下边缘时**露出画布 43px**。成因是提示文字在 208px 里折成两行。修法：估的尺寸先摆上去，再用 `useLayoutEffect` 量真实 `offsetHeight` 重新夹一次 —— 用 layout effect 而不是 effect，因为它在浏览器绘制前跑，看不到菜单先跳一下再回位。

**浏览器实测**

| 测的东西 | 结果 |
| --- | --- |
| 元素上右键 | 菜单出现，8 项：编辑文字 / 从这里连线 / 复制一份 / 移到最上层 / 移到最下层 / 删除 / 全选 / 撤销 |
| 右键空白处 | 菜单出现，前 6 项变灰并带提示，`全选` / `撤销` 可用 |
| 右键已选中的（3 个选中） | 选中仍是 3 |
| 右键没选中的 | 选中变成 1（就是它） |
| 复制一份 | 元素 9 → 10，选中落到新元素上，菜单关闭 |
| 移到最上层 | `n-2` 的 z 从 31 → **33**（当时最大是 32），**操作日志只多 1 条** |
| 移到最下层 | z 从 33 → **-1**（当时最小是 0），**只多 1 条** |
| 删除 | 元素 10 → 9，被删的真的没了，**只多 1 条** |
| 全选 | 选中 9 个图形 + 5 条连线 = 14 |
| 撤销 | 元素 9 → 10，日志出现 `系统 1 次改动` |
| 右下角右键（带 4 行提示） | 菜单高 335px，`overflowBottom -1` / `overflowRight 0` —— **完全在画布内** |
| `Esc` / 点别处 / 滚轮 | 三种都能把菜单收掉，且 `Esc` 不会顺带把工具模式切回选择 |

> ⚠️ **测右键要用 `document.elementFromPoint(cx, cy)` 找真正的目标。** 我第一版往「元素节点」上派发 `contextmenu`，但目标元素被另一个 z 更高的元素盖住，事件落到了别人身上，得到「移到最上层没反应」的假警报 —— 实际上那次选中了 14 个元素，`reorderZ` 正确地返回了空（全都已经在最上层了）。

---

### v2.13 · 模型设置改成浮层

**问题**：点「设置」展开那个表单是文档流里的一块，一展开就把对话往下顶 546px，侧栏整体变成可滚动的，浏览器为了让第一个输入框滚进视野，还会把上面那行「模型：… 收起」顶掉半个 —— 看上去就是「展开位置不对」。而且在小窗口里表单比可用高度还高，「保存」被顶到滚动区外面，改完 key 找不到保存。

**改法**（两处，都是纯表现层）：

1. `.model-form` 从流内布局改成 `position: fixed` 的浮层：`z-index: 60`、`box-shadow: var(--shadow-lg)`、`overflow-y: auto`。`top` 不用 CSS 猜，`ModelSettings.tsx` 里 `expand()` 读 `.model-bar` 的 `getBoundingClientRect().bottom + 6` 写进内联样式 —— 侧栏一滚动，CSS 自己算的位置就对不上了。`maxHeight` 同样是内联算的：`calc(100vh - top - 16px)`。
2. `.model-actions`（保存 / 取消）加 `position: sticky; bottom: -12px` + 两侧负 margin 抵掉浮层 padding，钉在浮层底部。

**实测**：展开后 `layoutPushed: false`（侧栏 `scrollHeight` 不变，对话高度不变）；表单 `top 261` / 设置按钮 `bottom 255`，间距 6px；`formH 497`、`maxHeight 505`、`scrollHeight 517` —— 只差 21px，最后那个下拉框完整可见，保存按钮 `718..748` 在浮层内。

### v2.14 · 多标签页实时同步（P1 ⭐️3）

**84. `CanvasStoreApi.onPatch(listener)`，不要用 `subscribe` 去凑。**

store 原来的通知时序是：`setDoc`（内部 `refresh()`，同步通知 `subscribe`）→ `record(patch)` → `appendLog(patch)`。也就是说 **`subscribe` 的回调里读 `getLog()` 拿到的是上一拍**。同步层要拿「刚刚落地的那一笔」去广播，在 `subscribe` 里扫日志会漏掉每一笔。

这个坑在 v2.5（操作日志落盘）已经踩过一次，当时是靠「在 `flush` 里比对」绕过去的。这次直接从契约上避开：给 store 加一个 `onPatch(listener: (patch) => void)`，`appendLog` 里分发。**凡是需要「知道刚才发生了哪一笔」的地方一律用它，不要再读日志猜。**

**85. `applyRemotePatch(patch)` 进日志、不进撤销栈。**

远端的改动是画布上真实发生过的事，日志里不写就成了「画布莫名其妙自己变了」；但本机按一次撤销，**不该把别人刚画的东西撤掉**。实测：收到远端的改动后，那个窗口的撤销按钮保持 `disabled`。

实现上和 `applyPatch` 只差 `appendLog` + 不 `record`。结构冲突（对方删了本机还没有的元素等）在同步层 try/catch 掉，坏一笔好过整块画布白屏。

**86. `appendLog` 必须推进 patch 序号。**

远端发来的 patch 也叫 `patch-7`。本机计数器还停在 0 的话，本机下一笔也生成 `patch-7`，对方 `seen` 里已经有这个 id → 当成自己的回声丢掉，**那一笔改动就此消失**。

这和 v2.6 那个 bug（「日志会恢复，但 `patchSeq` 不恢复，刷新后新 patch 和恢复回来的撞名」）是同一类错误：**一个计数器的产物只要会从外面进来（持久化恢复 / 网络同步），计数器就必须跟着它推进**。现在推进点放在 `appendLog` 一处，两条入口都覆盖。

**87. 署名按标签页独立（`sessionStorage` 优先，`localStorage` 兜底）。**

`BroadcastChannel` 只在同一个浏览器里广播，而同一个浏览器的标签页**共用 `localStorage`** —— 只存 `localStorage` 的话，两个窗口永远叫同一个名字，「两个人同时改」这件事在日志里看不出来。改成：每页自己有一份 `sessionStorage`，新窗口从 `localStorage` 继承上次的名字并**立刻认领到自己名下**（之后别的窗口改名不影响它）。

**88. 同步明确不做冲突合并。** 后到覆盖先到，和契约第 5 条「不锁，后写赢」一致。真做 CRDT 的自动合并反而会让「谁改了什么」说不清 —— 而后者才是这门课要的东西。

**89. 「看得见才敢用」的功能要给一个提示。** 多标签页同步不说一声没人会想到去开第二个窗口，所以标题栏加了 `实时同步` 小标（`title` 里写了怎么试）。

**这一轮的两条教训：**
- **一个字段同时承担两件事的时候，第二件事没做对是看不出来的**（v2.12 的 `actor`：名义上是「谁改的」，实际上一直是「store 的持有人是谁」—— 直到开始用它才暴露）。这次是「日志」：名义上是「改动记录」，实际上一直是「本机改动记录」，远端改动不进来也没人发现。
- **`.chat` 里 `overflow: visible` + 子元素有 `min-height` = 输入框被切在视口外**。浏览器实测量出 `.chat-input` 的 `bottom` 是 802、视口只有 774 —— 截图上看就是「发送按钮没了」。`.chat` 加 `overflow: hidden`、`.chat-log` 下限从 160 降到 80（它是唯一能主动让位的那块）之后，`composerClipped: false`、侧栏也不再溢出。

---

### v2.15（技能库：让画布 AI 做出来的东西好看一点）

**90. 规矩和做法是两种东西，不要混在一段提示词里。** 提示词讲规矩（只能用工具改画布、坐标不用你算、别写 Markdown），技能讲做法（流程图从上往下、判断节点两个出口、框里十来个字）。八份技能平铺进系统提示词会占一千多 token，而且模型只记得最后三条。拆成 `src/agent/skills.ts` 的 `SKILL_LIBRARY`，**每轮按用户说了什么挑一两份**。

**91. 带关键词的技能必须真的命中关键词才进来。** `scoreSkill` 里第一句：
```ts
if (keywords.length > 0 && keywordHits === 0) return 0;
```
没有这一条时，桌面上有两条连线（`has-connectors` 信号），用户说「你好」也会收到一整段「流程图怎么画」。**只有没有关键词的技能（`layout`）才靠状态信号进** —— 它讲的是排版基础，跟用户在问什么无关。

**92. 排序必须稳定。** 分数降序 → `priority` 降序 → 库内顺序。同一句话、同一张画布永远给同样两份 —— 不然「这一轮为什么进了这两份」没法复现，也没法写测试。

**93. 注入位置：规矩 → 做法 → 收尾。** `buildSystemPrompt` 里 `renderSkills` 排在「怎么做事」之后、「步数快用完」之前。渲染时带一句「照着做，做完不用汇报你用了哪一条」—— 不加这句，模型会在气泡里念技能名（它很爱汇报自己用了什么方法论）。

**94. 技能的正文里不许出现 Markdown。** 有测试钉着（正则查 `**` 和 `##`）。原因和 `renderReport` / `renderHistory` 一样：这段可能被原样显示给用户，而气泡是纯文本渲染的。

**95. 「画布上已经有别的图」是一个真实的坑。** 第一次实测，模型把新流程图建在示例画布右侧，「是」这个连线标签在整张画布上出现了 3 次，`review_canvas` 老老实实报了「3 处写着一样的内容」—— 报告是对的（同一张画布上确实重复），但模型差点为了消除提示去改标签。所以 `flowchart` 正文补了两条：**新图要隔开一块空白并加一行标题**；**「是/否」在不同图里重复是正常的，先看清是不是不同的图**。

**这一轮的一条教训：**
- **技能不是「更长的提示词」，是「按场景选取的提示词片段」。** 判断标准很简单：如果这段内容换个场景就变成噪音（流程图规范对着一张思维导图），它就该是技能，不该是提示词。

---

### v2.16（技能调优 + 镜头跟着 Agent 走）

**96. 技能里要写死预算口径，不要写「别太大」。** 「注意间距」这种话模型照做不了；写成「流程图每层占 130、拿『层数 × 130』跟可视高度比」它就能算。三份技能各补了一条：流程图估高度、思维导图估宽度（一级 170）、架构图估宽度（节点宽 + 40）。

**97. 技能管得住「怎么排」，管不住模型算错。** 所以还要有一层兜底：`App.tsx` 订阅 `store.onPatch`，来源是 `agent` 且新增元素跑到可视区外面时，`fitBounds`（`src/canvas/viewport.ts`）把视野推过去。**用户看不见的等于没做。**

**98. 自动 fit 只框「这次新增的元素」。** 第一版把「本来就看得见的内容」也并进来，实测：新图摆在原有内容下方 → 两块合一撑到 2000+ 像素高 → 镜头缩到 38%。什么都没丢，什么也看不清。只框新增的那块，画完正好占满视野。

**99. 自动 fit 的 `maxZoom` 给 1，只缩不放。** 内容比屏幕小时放大到 4 倍，用户刚看过的东西会突然变形。要放大是用户自己按 `+` 的事。

**100. 提示词里那行「用户现在看到的范围」以前没人看。** `context.visibleBounds` 早就接好了（`builder.ts:424` 填、`openai.ts:174` 读），但只写了「新元素尽量放在这块里面」。实测模型会为了「不跟旧内容挤在一起」一路往右排到屏幕外，所以补了后半句：**这块被占住时往下延伸，不要往右排出去；看不见的等于没做。**

**这一轮的两条教训：**
- **「让它自己算」和「替它兜底」要同时做。** 只写提示词，模型算错就白搭；只做兜底，模型永远排得很难看。技能负责好看，`fitBounds` 负责看得见。
- **兜底方案也会自己变成新问题。** 第一版 `fitBounds` 并进「看得见的内容」，成功消灭了「跑出屏幕」，顺手造出了「缩到 38%」。兜底的验收标准是「用户能读到」，不是「元素都在视口里」。

### v2.17（对齐吸附）

**101. 吸附是「预防」，`nearly_aligned` 只是「发现」。** 体检能告诉你「这三个框差 4 像素没对齐」，但用户要改还是得自己挪。`src/canvas/snap.ts` 的 `snapBounds` 把「差一点点」直接变成「对齐」。

**102. 参考线是六条：左、水平中心、右、上、垂直中心、下。** 移动元素自己这六条去比目标元素的六条，取**差值最小且不超过阈值**的那一个。多个候选同样近时先到的赢（目标按 z 序传进来）—— 顺序稳定意味着同一次拖动永远吸到同一根线，不会在两根线之间跳。

**103. 阈值是「屏幕像素」，要除以 zoom 才进世界坐标。** `SNAP_THRESHOLD = 6` 说的是手上的手感（差六个屏幕像素就吸），放大到 400% 时世界距离只有 1.5 —— 不除 zoom 的话放大之后吸附范围会大得离谱。调用点：`snapBounds(moving, targets, SNAP_THRESHOLD / viewport.zoom)`。

**104. 差值正好是 0 也要返回参考线，但偏移是 0。** 用户已经对齐了，别推他；但把线画出来能告诉他「这一段是对齐的」。

**105. 参考线画在屏幕坐标里，不画在世界层。** 和选框同一个理由：世界层会跟着缩放，1px 的线在 200% 下变成 2px，像根管子。

**106. 吸附只在拖动中生效，松手才落 patch。** 拖动期间写 store 会把撤销栈灌满 —— 这条和 resize 的预览、marquee 的选框是同一条纪律。

**这一轮的两条教训：**
- **手感参数要放在屏幕空间，别放在世界空间。** 阈值、线宽、选框边框，都是「手上多近算碰到」，缩放一次就全变了。凡是写成世界坐标常量的界面参数，等用户按 `+` 放大之后都会露馅。
- **一个 bash 调用里别同时放两个 heredoc**（`python - <<'PY'` 和 `cat >> … <<'EOF'`）：后一个会吞掉前一个的结束标记，报 `here-document delimited by end-of-file`，而且**前面已经执行的部分不会回滚**，看不出到底哪一半生效了。拆成两次调用。

### v2.18（执行轨迹 / 侧栏开合 / 文字样式）

**107. `ElementPatch.style` 是**整块替换**，不是逐字段合并。** 所以「先调大字号、再点加粗」会把字号抹回默认值 —— 这个 bug 当场就被浏览器实测抓到了（字号 20 变回 16、颜色变回黑）。`styleUpdates` 里必须先铺开元素原来的 `style` 再盖新值，并且有一条单测专门钉这件事。

**108. 侧栏收起用 CSS 藏，不用卸载。** 卸载 `<ChatPanel>` 会把聊天记录、会话对象、正在流式跑的 run 一起丢掉，再打开就是一张白纸。`.side-panel.is-hidden { display: none }` + 右下角浮一颗「对话」按钮。

**109. 过程卡和结果卡分开。** 轨迹卡一次只显示最近 4 步、每行截到 72 个字（`TRACE_TEXT_LIMIT`）—— 工具的结果消息可以很长（体检报告那种），一条就能占半屏，节奏全没了。想看全文去下面那张白卡。等确认的那一步状态是 `waiting`（黄点在闪），因为它**还没开始跑**，说「正在执行」是骗人。

**110. 字号上下限是硬的（10–72），坏值回落默认 16。** `clampFontSize` 把 NaN / Infinity 当成「没设过」而不是 0 —— 字号 0 等于字消失了，用户只会觉得「我的字没了」。

**这一轮的两条教训：**
- **同一个字段在不同层里可能是不同的合并语义。** 界面上改一处颜色、改一处字号，看起来是两次「局部修改」；底层若是整块替换，第二次就把第一次抹了。写「改一部分」的代码前，先确认底层是 merge 还是 replace。
- **过程要有过程的样子。** 工具卡片是结果（成没成、改了什么），用户还想知道此刻在干什么。用深色、等宽、单行、带圆点的列表表达「正在走」，比让白卡一张张长大清楚得多。

### v2.19（箭头：线到底有没有方向）

111. **`ConnectorElement` 的 `style.arrowStart` / `style.arrowEnd` 从 v1 就在，但渲染层一直写死 `markerEnd="url(#cv-arrow)"`** —— 也就是说每条线都有箭头，画布上根本没有「只是关联」这种表达。用户提出来之后才改。**契约里留了字段、渲染层没读，等于这个字段不存在。** 以后加字段时顺手 grep 一遍渲染层。

112. **箭头是三种模式，不是布尔。** `ArrowMode = 'end' | 'both' | 'none'`（`src/canvas/connector-arrow.ts`）。默认 `end` —— 少了箭头的流程图读不通，所以坏值也一律回落 `end` 而不是 `none`。`arrowStyleOf()` **两个字段都要写**：只写 `arrowEnd: false` 而从 `both` 切过来会把起点箭头留在原地。

113. **工具层收 `arrow`，落盘落成 style。** `connect_elements` 和 `create_elements` 的连线项都接受 `arrow?`。`create_elements` 在 `validate()` 里就地翻译成 `item.style` 并 `delete item.arrow` —— `CreateElementSpec` 只认 style，多一个 `arrow` 字段会被 store 静默忽略，而静默忽略比报错难查一百倍。

114. **技能与提示词都要说清「什么时候不要箭头」。** `flowchart` 写明「箭头必须留」；`mindmap` / `architecture` 写明 `arrow: 'none'`（中心到分支是「属于」，不是「流过去」）；系统提示词第 7 条把判断标准写成一句话。**模型不会自己去推这个语义 —— 不说它就全用默认值。**

115. **界面：只选中连线时不该出现字号和颜色。** 第一版把连线也塞进文字样式条，于是「字号 −/+、六个颜色、B」全都按下去没反应（`applyTextStyle` 的 `textTargets` 是空的）。第一版就是这样，截图里一眼看出不对。改成：`textTargets.length > 0` 才渲染那一组，连线的样式条只剩「连线 + 箭头按钮」。**能按但没反应，比不出现更糟** —— 用户会以为按钮坏了，不会想到「这个按钮本来就不是给我的」。

116. **新增的 18 个测试**：`connector-arrow.test.ts` 12（三种模式 round-trip、坏值回落、从 both 切 none 清起点箭头）+ `connect-elements.test.ts` 4（默认 / none / both / 非法值报错带三种模式解释）+ `create-elements.test.ts` 2（`arrow: 'none'` 翻译成 style / 非法值被拒）。

**两条教训**

- **契约里有的字段，渲染层不读就等于没有。** `arrowStart` / `arrowEnd` 在冻结契约里躺了很久，`CanvasDoc` 里一直可以存，但画出来永远是箭头 —— 直到有人问「为什么流程图和结构图长得一样」。加字段时要连着问一句「谁会读它」。
- **「点下去没反应」的控件比不存在的控件更伤信任。** 判据是：这个控件对当前选中的东西有没有意义？没有就别渲染，而不是渲染出来让它无事可做。

### v2.20（滚轮缩放：一格到底该走多远）

117. **一格 22% 太快，改成一格 8%。** 原来 `exp(-deltaY * 0.002)`，鼠标一格 `deltaY` 是 100，滚三下就从 100% 冲到 190% —— 想停在 110% 得靠运气。现在 `WHEEL_ZOOM_SPEED = 0.0008`（`src/canvas/viewport.ts` 的 `wheelZoomFactor()`），实测 82% → 一格 → 89% → 五格 → 122%，每格稳定 +8%，微调能停在想要的数上。

118. **捏合单独一档。** 触控板捏合带 `ctrlKey`，`deltaY` 只有 3 上下，用鼠标那档等于没反应。`PINCH_ZOOM_SPEED = 0.006`。

119. **单次 `deltaY` 有上限（`MAX_WHEEL_DELTA = 150`）。** 有的鼠标/驱动一格就送 300 甚至 500，不夹一下照样一次跳很远。夹的是**输入**不是结果 —— 结果再夹会把「滚得多就该走得多」的直觉也削掉。

120. **仍然用指数不用加法。** 缩放是乘法的量：50% → 100% 和 100% → 200% 在手感上都是「一倍」，加法做不到这点，加到 400% 时一格会变得微不足道。

121. **新加 6 个测试**（`src/canvas/viewport.test.ts`）：一格在 1.05–1.12 之间 / 来回滚一格乘积回到 1 / 十格不到 2.3 倍 / 捏合用 3 的 delta 也有可见变化但不到 5% / `deltaY` 500 与 150 等价且小于 1.2 倍 / `NaN` 和 0 返回 1。

> 教训：**手感的量级要靠「滚几次到目标」来定，不是靠感觉。** 判断标准写下来才有意义 ——这里是「十格之内能停在任意 10% 档上」，22% 一格做不到，8% 可以。

### v2.21（对话里只留有用的：过程自动收起）

122. **跑完的过程是背景信息，不该一直摊着。** 原来每轮工具调用都留一张黑底轨迹卡 + 一张张白工具卡，一上午的对话滚过去全是过程，真正要看的那段回答被顶到很远。现在：**跑的时候自动展开**（那会儿「它走到哪儿了」就是最重要的话），**跑完自动收成一行**「已完成 · N 步 · 改动 M 处 ›」，点开才是完整轨迹和工具卡。

123. **收起 ≠ 藏失败。** 那一行由纯函数 `summarizeRun()`（`src/ui/trace.ts`）算出来，`failed > 0` 时写「N 步失败」并把圆点变红；`running > 0` 时写「执行中 · 已走 N 步」，不假装已完成；只查没改时写「只查看了画布」而不是「0 处改动」。**判断标准：一行字里必须能看出「成没成」**。

124. **「0 处改动」是废话，「只查看了画布」是信息。** 同一个事实的两种写法，一个要读者自己换算，一个直接说明发生了什么。

125. **问号只在真有东西可解释时出现。** `explain-toggle` 原来每条回复都有，包括「你好」这种没调工具的 —— 点开是空盒子。现在按 `turn` 查这一轮有没有工具调用，没有就不渲染。**点开是空的按钮比没有按钮更伤信任**（同 v2.19 的教训）。

126. **示例句改成「说结果」而不是「说操作」。** 原来「画一个登录流程图」「把画布上的元素排整齐」，现在「画一张用户登录流程图，要有失败分支」「给「凭证有效？」补一条「否」到「锁定账号」」—— 一句话里带上约束和目标，模型一次就能做对，用户也就学会了该怎么说。

127. **新加 5 个测试**（`src/ui/trace.test.ts` 的 `summarizeRun`）：步数 + 改动数、只查看、执行中不假装完成、失败要说出来、0 步不写废话。

### v2.22（连线的第五种形状：圆角折线 elbow）

128. **`curve` 在一父多子时是难看的。** 贝塞尔的控制点沿主轴推出，父子间距一大，每条弧的起点都在父节点的同一个锚点上、末端却散开，视觉上就是「从中心甩出一把蜘蛛腿」；而且弧度各不相同，读不出「这些孩子是同一层的」。新增 `elbow`：先横出去一小段（`ELBOW_STUB = 28`）、再竖着走到孩子那一行、最后横着进孩子，两个转弯处切 `ELBOW_RADIUS = 10` 的圆角（尖角在 1.7px 细线上像毛刺）。

129. **几乎对齐时退化成直线。** `ELBOW_SAME_ROW = 8`：两个方向差得小于 8 就当对齐，直接 `M … L …` —— 平地上硬拐两个弯比直线更难看。

130. **一个枚举在五个地方各抄了一遍，加值必须全找出来 —— 索性合成一份。** 加 `elbow` 那次改了契约、持久化、三个工具的入参，漏了 `src/canvas/store.ts:71` 的 `KNOWN_ROUTING`，于是工具校验通过、调 store 时被拒，报错是 `未知 routing："elbow"` —— **指着入参，可入参没错**。现在统一为 `src/types/canvas.ts` 的 `CONNECTOR_ROUTINGS` + `type ConnectorRouting`，store / persistence / 三个工具全部引用它。教训：**同一个枚举出现第两次就该抽出来**，第二次之后每加一个值都是一次全员搜捕。

131. **回归测试钉的是「契约里列的每一种 store 都得认」**（`src/canvas/store.test.ts` 新增 2 条）：遍历 `CONNECTOR_ROUTINGS` 逐个建连线，再断言不认识的值照样被拒（放宽不等于不校验）。

132. **走线方式不该由用户去记。** `mindmap` 技能的正文从「用 curve」改成「用 elbow，别用 curve」并解释为什么；`architecture` 也补上 elbow。**技能负责「什么时候用哪种」，提示词不重复。**

133. **连线本身也调粗了一点**：`.cv-connector` 的 `stroke` `#9aa5b4 → #8b97a8`、`stroke-width` `1.6 → 1.7`。用户原话是「灰细曲线像蜘蛛腿」——一半是形状，一半是它太淡了。

### v2.23（分层结构 + 端点分散 + 文字撑框）

134. **思维导图必须隔一层。** 用户的原话是「分工下面应该连接成员，只用一条线，之后成员再分三条线连接 ABC」。也就是中心下面必须先有一层归类节点（「成员」「任务」），具体的人或条目不直接连中心 —— 否则所有人和所有事都挂在中心上，读起来是一把扇子而不是一棵树。这条写进 `mindmap` 技能正文（含一张用文字画的树），并明确「不要因为「成员」只有一个分组节点就把它省掉」。

135. **锚点只有四个中点 → 同一条边上的线会挤成一束。** 一个父节点连三个孩子、三个孩子都在正下方时，三条线全部从「下边中点」同一个点出发。新增 `src/canvas/anchor-spread.ts`：`spreadPoint()` 把落点沿边按序号分散（只占这条边的 `SPREAD_RATIO = 0.6`，贴到角上会和相邻边的线撞在一起），`assignEndpoints()` 按「元素 + 哪条边」分组、**组内按另一端坐标排序**（左边的孩子接左边的线，交叉会读错），只有一条线时就是中点（行为不变）。

136. **挨得太近时折线是噪音。** 父节点右边缘到孩子左边缘只有 20–30px 时，`elbow` 得在这么短的一段里拐两个 90 度弯，像被揉皱的线。现在 `|dx| < ELBOW_STUB * 2` 或 `|dy| < ELBOW_STUB * 2` 直接斜着连一条直线。

137. **文字装不下就把框撑开，只放大不缩小。** 模型和人都会写 `text: "收集数据"` 却给 70 宽的框，字溢出来或者被压成两行。新增 `src/canvas/text-metrics.ts`（`charWidth` / `wrapLines` / `fitBoxToText` / `widestLine`）：汉字按 1 个字号宽、西文按 0.55 估，`LINE_HEIGHT = 1.45`，撑高有 `MAX_AUTO_HEIGHT = 1200` 上限。**不能靠 DOM 量** —— 这发生在数据层（测试跑在 node），而且要在写进 doc 之前就知道尺寸，否则存下来的和图对不上。显式给的大框保持不动（那是排版意图）。

138. **校验要发生在撑开之前。** 第一版先 fit 再校验，于是 `width: 0` 被「撑到最小宽度」救活了，原本该报 `VALIDATION_FAILED` 的用例变成不抛 —— **宽高是 0 是入参错误，不是「字太多」**，这两种情况不能混成一条消息。

139. **新增 25 个测试**（`anchor-spread.test.ts` 10 + `text-metrics.test.ts` 13 + 两条 store 的端点回归）。

### v2.24（文字和框、线不许粘在一起）

140. **框内文字的内边距从 6/8 提到 10/12。** 原来「开始」「凭证有效？」这些字离边框只有 3–4px，看着像渲染坏了。改完之后同一批元素的最小间距从 4px 变成 10–23px（量的，`Range.getBoundingClientRect()` 对比元素外框）。

141. **纯文本元素（`type: 'text'`）要单独把内边距归零。** 它的外层 class 恰好是 `cv-el cv-el-text`（`cv-el` + `cv-el-${type}` 拼出来的），和内部那个装字的 span 同名，所以基础 `.cv-el` 的 padding 会套在「没有边框的一行字」上，把 40px 高的标题挤得只剩 3px 余量。写成 `.cv-el.cv-el-text { padding: 0 }` 才够精准。

142. **不要再给形状加第二套 padding 机制。** 三角形/菱形/六边形本来就有 `max-width`（+ 三角形原来的 `margin-top: 22%`）在收窄文字区，我又加了一套按形状的 `padding`，结果两套互相打架、而且没生效（计算出来仍是 0）。**删掉新的那套**；三角形真正的问题是 `margin-top: 22%` 按**宽度**算百分比（128px 宽的框 → 29.9px），小框里把字顶到贴底 —— 直接去掉，交给 flex 居中，间距从 4px 变 15px。

143. **改字号之后纯文本要跟着长高。** `applyTextStyle` 里对 `type === 'text'` 且 `autoSize !== false` 的目标用 `fitBoxToText` 重算高度 —— 否则 16px 调到 26px，字就撑破了它自己的选区。图形不改尺寸（那是排版意图）。

144. **验收用的三条浏览器测试方法（这次踩到的）**：
   - 点工具栏按钮之后**要等一拍再点画布**。`btn.click()` 之后立刻派发 `pointerdown`，React 还没把 `mode` 刷进去，这一次按下会被当成「选择模式拖框」，表现为「每隔一个新建就失败一次」——**不是产品 bug，是测试没等状态落地**。
   - 测连线要用 `path.getPointAtLength(len/2)` + `getScreenCTM()` 换到屏幕坐标，并且 **`dispatchEvent` 要发在 `document.elementFromPoint()` 取到的那个节点上**（发在容器上不会走到线自己的 handler）。
   - 箭头的三态要每次重新 `querySelector('.tsb-arrow')`，按完一次 DOM 就换了。

### v2.25（重做 + 键盘）

145. **只有撤销、没有重做，是「一条腿走路」。** 撤销也是手滑的重灾区：多撤一步就把刚做好的图退回原型，而原来没有任何办法回去。`store` 加了一个 `redoStack`：`undo()` 把弹出来的那一笔放进去，`redo()` 再把它推回 `history`。

146. **任何新改动都要清空重做栈。** 撤销之后又画了个新框，那条老路就走不回去了；留着只会让用户点「重做」时把三分钟前删掉的东西又贴回来。清空点放在 `record()` 里 —— 它正好是所有用户/Agent 写入的唯一入口。

147. **重做自己也是一次改动**：进撤销栈（不然重做之后撤销键没反应）、进日志（让「改了什么」对得上），但**不再产生重做项**，否则撤销/重做按两下就开始原地打转。测试专门钉了这条（`反复撤销重做不会原地打转`）。

148. **不要在 `undo()` 里补 `refresh()`。** 我第一版加了，结果既有的那条「undo 会通知 —— 撤销也要重画」测试从 1 次通知变成 2 次：`applyOps()` 内部已经会通知。**看起来多余的刷新，往往是真的多余。**

149. **`Delete` / `Backspace` / `Ctrl+A` 现在才接**，之前删东西必须去工具栏点按钮或者右键 —— 手离画布太远。键盘处理里加了一条硬规矩：**输入框里打字时（`isContentEditable` 或 INPUT/TEXTAREA/SELECT）一律不拦**，否则在便签里按 `Ctrl+Z` 撤的是整个画布。

150. 浏览器实测：放一个矩形（14 个元素）→ `Ctrl+Z` 13 → `Ctrl+Shift+Z` 14 → `Ctrl+A` 选中 14 个 → `Delete` 清空；删完「重做」按钮自动变灰（新的改动把重做栈清了）。

### v2.26（多选拖动、改大小吸附、导出导入）

151. **多选之后拖一个只动一个，是最反直觉的一种。** 选中六个唯一能做的事成了「批量删」，用户会以为多选是坏的。`DragState` 从「一个 id + 一个 origin」改成「一组 `{id,x,y,width,height}`」，松手时**整组共用同一个取整后的位移**一次 `updateElements` —— 各自取整会让它们之间的相对距离在拖完之后悄悄变一两个像素。

152. **吸附要对着整组的外框算。** 对着单个元素算的话，组里最靠边那个先吸上，剩下的继续跟手走，整个组被拉散。`unionOfDrag()` 就是干这个的。

153. **改大小时不能用 `snapBounds()`** —— 它只会整体平移，而拖右下角时左边和上边不该动。新写 `snapResize(box, handle, targets, threshold)`：按把手拆成「哪几条边在动」（`handle.includes('w')` / `'e'` / `'n'` / `'s'`），一条一条吸；比值 `box.width` 用 `delta` 反算，保证对边不动。

154. **按住 `Shift` 锁比例时不吸。** 比例一被吸动就不再是那个比例了 —— 用户按 Shift 的意思就是「别动我的比例」。

155. **导出分三种格式，各有各的用处**：SVG 是矢量的（放文档、PPT 不糊），PNG 用来发给别人看，JSON 是数据本身（换台机器导回去还是同一张图，这正是课程要求的「数据结构可序列化」）。渲染主逻辑在纯函数 `toSvg(doc)` 里，能单测；`ui/file-ops.ts` 只负责 Blob / `<a download>` / `Image` / `canvas` 这些 DOM 的事。

156. **导入做成一条可撤销的 patch**，而不是「换掉整个文档」：导错了按一次撤销就回去了，跟 Agent 的改动享同一套后悔机制。文件里的 id 和现在撞了就换一个（不然 store 判重复 ID 整批回滚）；空画布直接拒绝（导入会清空现在的东西，代价太大）。

157. **`wrapLines()` 只回答「占几行」**，导出要的是每一行的内容 —— 所以另写了 `layoutLines()`。两个都基于同一个 `charWidth()`，不会出现「算高度用一套、换行用另一套」。

158. ⚠️ **自动化浏览器里下载落不了盘**：`<a download>` 的 click 会执行、界面也提示「已导出」，但文件不进下载目录（无头/受控浏览器的下载被丢弃）。验证方式改成在页面里直接跑一遍「SVG → `Image` → `canvas` → `toBlob`」，量到 PNG 69 KB、SVG 600×500 才算过。

### v2.27（画布内搜索、语义检索、跨机器同步）

159. **检索打分只有一份实现。** 它原来长在 `agent/context/retriever.ts` 里，界面要用就得再抄一遍 —— 两个地方给同一个提问不同结果，用户会以为其中一个坏了。现在打分（切词、权重、类型名）搬到 `src/canvas/text-search.ts`，Agent 那边只负责把命中整理成给模型看的 `ElementDigest`。

160. **画布内搜索不只高亮。** 高亮了但那个元素在视野外，等于没搜 —— 回车要顺手把它选中并居中。`Esc` 清空、`Ctrl+F` 聚焦。

161. **语义检索分两层，能分开用。** ①同义词扩展（本地、零依赖、默认开）：用户说「删掉付款那个框」而画布上写的是「支付」，二元组一个都撞不上。②向量重排（注入 `EmbeddingProvider` 才启用）：覆盖「字面完全不像但意思近」。第二层**不注入就跳过，注入失败只退回第一层，永远不抛** —— 检索服务挂了不该让「查元素」跟着挂。

162. **向量相似度要有个地板（`SEMANTIC_MIN = 0.15`）。** 不定门槛的话，任何两段文字算出来的余弦都有一点点正数，结果「问什么都能查到整张画布」，和没做检索一样。

163. **跨机器同步用 HTTP 轮询，不用 WebSocket。** Node 自带 `http`，`node server/sync.mjs` 就能跑；几百毫秒延迟对「两个人一起画」无感，而 WS 要照顾帧协议或者多装一个依赖。中继**只转发不存储**、不做冲突合并（仍然沿用契约第 5 条：不锁、后写赢、两条都进日志）。

164. **默认不连服务器。** 只有地址栏带 `?room=xxx` 才启用 —— 别人打开这个页面不该悄悄往外发数据。

165. **回声过滤的两条老规矩原样适用**：`seen` 里先记 id 再 `applyRemotePatch`（apply 会同步触发 `onPatch`，反过来写会把自己的回声当成新改动再发一遍）；远端 patch 进日志、不进撤销栈（按撤销只撤自己做的事）。

166. ⚠️ **已知限制（诚实写出来）**：中继只转发**新的**改动，晚进来的人不会自动拿到之前的画布 —— 两边先从同一份 JSON 导入，再一起改，这样最稳。要做「一进来就对齐」得让中继存快照，那它就成数据库了，不在这次的范围里。

### v2.28（全量冒烟：五个真 bug）

用户要求「每个元素用一下、每个操作试一下」。九种元素、选择/框选/拖动/改大小/吸附、文字编辑与样式条、连线三态、右键八项、撤销重做、键盘、搜索、导出、刷新持久化、真模型对话、双标签页同步全过了一遍。**抓到五个真 bug，全部修掉：**

167. **拖动元素可能完全没反应。** `beginDrag` 里是裸的 `event.currentTarget.setPointerCapture(event.pointerId)`，而 `setPointerCapture` 在指针已经不活跃时会抛 `NotFoundError` —— 抛出去就把后面的 `setDrag(...)` 一起跳过了，症状是「按在元素上拖，画布一动不动」，控制台只有一句看不出所以然的 NotFoundError。改走文件里早就有的 `capture()`（内部 try/catch，捕获不上就退化成普通拖动）。**同一个文件里两种写法并存就是隐患：正确写法明明已经存在，新代码却抄了旧的那份。**

168. **手势会卡死。** 指针在画布外面松开时，画布上的 `onPointerUp` 收不到，`marquee` / `drag` / `resize` / `pan` 永远不清 —— 实测看到选框留在屏幕上、`.is-marquee` 类下不来。补一个 window 级的 `pointerup` / `pointercancel` 兜底：**只清状态、不提交改动**。为什么只清不提交：真正的 `onPointerUp` 也会收到同一次松手，两边都提交就会多出一条重复记录（窗口监听器的闭包里 `drag` 还是旧值）。漏掉那一次拖动就当没发生，比挂住强。

169. **`Ctrl+F` 根本没接。** 搜索框占位符里写着「（Ctrl+F）」，键盘处理里却没有 `f` 这个分支 —— 用户按下去没反应，会以为整套快捷键都坏了。补上；顺带把搜索框里的 `Esc` 从「只清空」改成「清空 + 还焦点」，否则清完再按 `r` 是往搜索框里打字。

170. **导入 JSON 不可撤销、也不进日志。** `importJson` 用的是底层原语 `applyPatch`，而契约（§2 第 2 条）写明它**不记日志、不进撤销栈** —— 于是界面上承诺的「不想要了就按撤销」是假话，按下去什么都不会发生，日志里也查不到这次导入。新增 `applyUserPatch`（`applyOps` + `record`：进撤销栈、进日志），导入改走它。**新增 9 条测试**：`src/ui/file-ops.test.ts`，覆盖正常导入、可撤销、id 冲突改名、坏 JSON / 不像画布 / 版本号不对 / 空画布四种拒绝且画布一字节不动、日志里有「导入」。这是全应用**唯一一处会一次性替换整张画布**的操作，之前零测试。

171. **撤销之后，两张 z 相同又重叠的卡片会悄悄换位置。** `byZ` 只比 `z`，同 z 的先后完全取决于数组顺序；而撤销的逆操作是按 op 顺序重新 `add`，顺序就变了 —— 用户看到的是「撤销了，画面却变了」。改成同 z 时按 `meta.createdAt`、再按 `id` 稳定排序。测试：`src/ui/file-ops.test.ts` 的「导入是一条可撤销的改动」。

172. **顺带确认没坏的**：九种元素（文本 320×44 / 便签 200×120 / 七个形状 160×60）、框选「碰到就选」、Shift 加选、拖动整组同步、八个控制点、吸附参考线（拖到 `aRight === bLeft` 时差 0 像素）、双击改字、样式条「字号 + 颜色 + 加粗」三条互不覆盖、连线两下点完默认带箭头、箭头三态 `end → both → none`、右键八项（含「复制一份」+24 偏移并选中新元素、「移到最下层」z 变 -1）、撤销/重做/`Ctrl+A`/`Delete`、搜索「矩形」2 个命中、导出 SVG 提示正确、刷新后「本地已恢复」、真模型 1 步只读任务（收起行「已完成 · 1 步 · 只查看了画布」、问号展开有工具明细）、双标签页实时同步。

173. **两次点击的按钮，位置不能在两次点击之间变。** 「重置画布」第一下文案变成「确定重置？」（还加了 `font-weight: 600`），按钮宽度从 82 变 94，中心点左移 —— 用固定的坐标点第二下就点空了，3 秒后它自己收回，用户以为自己点坏了。给 `min-width: 104px` 定住。**凡是「点两下」的交互，第二下必须落在同一个像素上。**

174. **中键拖动 = 平移画布，任何模式下都是。** 想挪一下视角不必先按 `H` 换工具、挪完再换回来 —— 那两下切换比平移本身还费事。实现要点三条：①中键分支必须排在 `beginPan` 的**所有模式分支之前**，否则「手里拿着矩形」时中键一按就掉出一个矩形；②`beginDrag` 里遇到中键要**直接 return 且不能 `stopPropagation`**，让事件冒到容器上交给 `beginPan`（在元素上中键按住也应该平移，而不是拖走那个元素）；③要拦掉中键的默认动作（Windows 的自动滚屏十字箭头、Linux 的中键粘贴），`pointerdown` 里 `preventDefault` 不一定够，**还要在 `mousedown` 和 `auxclick` 上各补一道**。状态初始化抽成共用的 `startPan()`，中键和平移工具不会再各写一份慢慢跑偏。

175. **导出可以只导选中的那几块。** 菜单顶上加一行范围胶囊「整张画布 / 选中 N 个」，**打开菜单时按「有没有选中」定默认值**（选了三块的人多半就是想导这三块），没有选中时那个胶囊是禁用的、点了也不切换。

176. **「导出选中」的三条规矩**（`pickExportElements()`，`src/canvas/export.ts`）：①只要选中的几何元素；②连线的**两端都在结果里才要** —— 只导出一个框不导出它和下一个框之间的线，读者接不上；③反过来，两端都在的连线**即使没被选中也带上**：用户选了两个框，要的是「这两个框以及它们之间的关系」。
177. **只选中连线、两端没选时不要它**：`endpointPoint()` 查不到端点会退回 `(0,0)`，导出来是一条塌在原点上的线 —— 比不导出更糟。
178. **导出是集合，不是队列**：先选 a 还是先选 c，结果一样（按 z 排），否则同一份选中导两次得到两个不同的文件，diff 全是噪音。
179. **导出的 JSON 标题带「（选中部分）」**：再导回来是一张新画布，不标出来，用户过两天看到两份同名文件分不清哪份是整张、哪份是片段。
180. **顺手修了一个老 bug**：导出菜单原来只有「再点一下按钮」能关 —— 点画布空白 / 滚轮 / Esc 都不关（这套关闭逻辑只接到了右键菜单上）。现在两边共用同一套习惯。
181. **新增 11 个测试**（`src/canvas/export.test.ts` 14 → 25）：选中两块的集合、连线自动带上、只选连线不导出、两端只选一端、z 顺序、选中顺序不影响、未知 id 忽略、空选中不退回整张、固定坐标点的连线、`subsetDoc` 的标题与 `schemaVersion`、导出 SVG 里不出现未选中元素的文字。

### v2.31 · 一人一行，把课题要求逐条对了一遍

182. **`set_plan` 工具（第 9 个）**：课题 P0 要求「展示执行历史（指令、**计划**、工具调用、结果）」。之前只有 Mock runtime 发 `plan` 事件，**真模型从不发** —— 正式验收路径上「计划」这一格是空的。为什么用工具而不是让模型随口说一句：散文版的「我打算这么做」界面没法稳定摘出来（流式吐字、Markdown 列表、加粗混着来，解析必然脆）；工具调用的参数是结构化的。`patch` 恒为 `null`、`risk: 'low'`、不需要审批。**没计划不是错误** —— 提示词写的是「三步以上才用」，一句话能做完的事不该被逼着先排计划。上限 8 步 / 每步 80 字：再长就不是计划，是任务清单。
183. **`plan` 事件的产生位置在 session，不在 UI**：`invokeCall` 里工具执行成功后，若是 `set_plan` 就额外 yield 一条 `{ type: 'plan', steps }`。这样「换供应商 / 换 Runtime / 换界面」都不用再写一遍解析；对话组件仍然只认事件、不认工具名。
184. **审批卡片多了「改一下」**：课题 P0 要求「支持拒绝 / **修改** / 追问」。协议里 `{ kind: 'modify', actionId, arguments }` 一直有、session 也一直支持，但界面上只有批准/拒绝 —— **能力在下面，入口在上面没有**。现在点「改一下」把参数拉成 JSON 编辑框，改完「按这个执行」，校验不过会当场说清哪里不对。
185. **改参数的解析失败不抛异常**：用户在改的东西是可恢复的，把 JSON 语法错误变成一条崩掉的异常只会让人以为整段对话废了。两种错分开说：语法错（少了引号、多了逗号）vs 形状错（得是对象，不能是数字/字符串/数组）。
186. **`analysis.ts` 补上第四类结论 `hierarchy`（层级混乱）**：课题 P1 ⭐️4 要求「主动发现孤立节点、重复内容、**层级混乱**并建议」，之前只有前三类。判据三条缺一不可：两端都连在元素上、整体走向是竖向（`|dy| > |dx|`，导图分支是横向长出去的，往上下都很正常）、箭头指向的元素**真在起点上面**（超过 24px 容差）。另外**只看带箭头的线**：`arrow: 'none'` 表达的是「只是关联」，本来就没有方向。好几条合并成一条结论，不刷屏。
187. **写测试的夹具自己也会撞 id**：给一条「两条朝上线合成一条结论」的用例时，我把形状和连线都叫了 `c2`，`byId` 映射里后写的覆盖前面的，于是只找到一条。**夹具里的 id 也是数据，重复了就是 bug —— 只不过它藏在测试里，失败时看着像实现的问题。**

## v2.31：把课题要求再读一遍，补三处真缺口

182. **「计划」原来只在 Mock 里出现过。** 课题 P0 要求执行历史里有「指令、**计划**、工具调用、结果」。`PlanStep`、`plan` 事件、对话里的 `.plan` 列表早就有了，但**只有 Mock runtime 会发 `plan`** —— 真模型从不发，正式验收那条路上这一格是空的。补法：新增第 9 个工具 `set_plan`（只读、`patch` 恒为 `null`、最多 8 步、每步 80 字），**由 `src/agent/session.ts` 在 `invokeCall` 里把工具结果翻译成 `plan` 事件**。翻译放在 session 这一层，对话组件就永远只认事件、不认工具名。
183. **「修改」原来能力在下面、入口在上面没有。** 协议里 `{ kind: 'modify', actionId, arguments }` 一直有，session 也一直支持，但审批卡片只有「批准 / 拒绝」。补法：第三个按钮「改一下」→ 把 `pending.call.arguments` 灌进一个 textarea（JSON）→「按这个执行」才 `respond({ kind: 'modify', ... })`。
184. **改的是 JSON 文本，所以提交时才解析。** 边打字边解析会把半句话判成错误，红字一直在跳。解析失败**不抛异常**（用户在改的东西是可恢复的）：给一句人话（「少了引号、多了一个逗号都会这样」），卡片不关，接着改。
185. **「层级混乱」是第五类体检结论**（课题 P1 ⭐️4 的三个例子之一，之前只有孤立 / 重复 / 重叠 / 差一点对齐）。判据三条缺一不可：两端都连在元素上、整体走向是竖向、箭头指向的元素真在起点上面（`UPWARD_TOLERANCE = 24` 以内算「齐平」不算朝上）。**只看带箭头的线** —— `arrow: 'none'` 表达「只是关联」，本来没有方向可言。多条合并成一条结论，不刷屏。
186. **为什么必须「竖向」这一条**：思维导图的分支是横向长出去的，往上下都正常；只看「箭头朝天」会把正常排版全报成问题。**一个检查的假阳性率高，用户就会关掉整个检查。**
187. **夹具里的 id 也是数据。** 写 `hierarchy` 的测试时我把一个形状和一条连线都叫 `'c2'`，`byId` 里后写的覆盖前面的，结果「只找到一条」。失败现场看着像实现有 bug，其实是夹具自己撞了 id。
188. **一条测试被新内容误伤，说明它的断言太宽泛。** `expect(prompt).not.toMatch(/步/)` 本意是「步数还多的时候不提步数」，新增「排计划」小节里有「三步以上」「分几步」就把它打红了。改成 `not.toMatch(/步数快用完/)` + `not.toMatch(/还剩 \d+ 步/)`，并加注释说明为什么不能用 `/步/`。
189. **浏览器端到端证据**（真模型 `deepseek-v4-flash`）：切「先确认」后发「画一张用户下单到发货的流程图」→ 模型真的调了 `set_plan`，界面出 4 条计划并逐条走完；发「把画布上所有元素都删掉」→ 审批卡片「需要你确认：删除元素 / 影响 12 个元素 / 批准·改一下·拒绝」；点「改一下」→ 出现 12 个 id 的 JSON；先填坏 JSON 得到错误提示且卡片不关；再改成 `{"ids": ["t1"]}` 按「按这个执行」→ 元素 19 → 18（**只删了 t1，不是 12 个**）。

## v2.32：让「好看」变成一下点得出来的东西

190. **`ElementStyle` 有一半字段从 v1 就没被渲染层读过。** `fill` / `stroke` / `strokeWidth` / `cornerRadius` / `opacity` / `strokeStyle` 全在契约里，`CanvasView.tsx` 一个都没用 —— 用户能存进去、看不见，等于不存在。这次补了两处：DOM 画的元素走内联 `background` / `border` / `borderRadius` / `opacity`，SVG 画的四种形状走 CSS 变量 `--el-fill` / `--el-stroke` / `--el-stroke-width`（`src/canvas/element-paint.ts` 一个函数同时挂两套，渲染层不用关心是哪种画法）。
191. **样式预设是「一组配合协调的值」，不是「换皮肤」。** 面板（淡蓝 + 16 圆角 + 浅描边）、卡片（白 + 细描边）、大标题（40px 加粗深蓝）、小标题、副标题、正文、粗箭头（3px 蓝）。预设只写自己关心的字段，套用时靠 `styleUpdates()` 合并 —— 否则套「大标题」会把用户刚设的底色抹掉（v2.18 记过同一个坑）。
192. **多选时列出的是交集**（`presetsForAll`）：只列**所有选中元素都支持**的预设。列出「只对其中两个生效」的按钮，点了之后另外三个不动，用户会以为坏了。
193. **纯文本没有填充和描边**，所以 `presetsFor('text')` 不包含面板和卡片；连线只有「粗箭头」一档。**列了但点不动，比不列更糟**（同 v2.19）。
194. **「透明」这一档要真的能清空底色。** 用 `'transparent'` 而不是 `undefined` —— `undefined` 在 patch 里表现为「这个字段没改」，用户点了「透明」画布却没反应。
195. **新增 20 个测试**（`src/canvas/style-presets.test.ts`）：预设 id 不重复 / 只写 `ElementStyle` 认识的字段 / 大标题 > 小标题 > 正文的字号层级 / 面板和卡片底色必须不同 / 单选和多选各自列出什么 / 线宽循环 1→2→3→1 / 没设过线宽按 1 算。

## v2.33：干完活给下一步

196. **一轮任务结束时最缺的是「接下来做什么」。** 用户看到一条结论加一堆改动，然后就静了 —— 想接着做，他得自己组织一句话（说什么、带不带约束、提不提元素名），这比看起来难。给 2～3 个**具体到能直接发出去**的建议，等于把「组织语言」这一步替掉。
197. **建议必须跟着这一轮实际发生了什么走**（`suggestFollowUps(facts)`，`src/ui/follow-ups.ts`）：刚画完图 → 补分支 / 排整齐 / 加大标题；体检报了问题 → 「按你刚才说的思路改到画布上」；**只查没改 → 给「按这个思路改」，不给「导出」**（它什么都没改，导出来还是原来那张）；一条连线都没有 → 提醒「还没连起来」。
198. **最多三条，顺序不是随机的**：最可能的下一步排第一。用户扫一眼点第一个就走 —— 所以第一条必须和「他刚才让我做的事」挨得最近。
199. **纯函数 + 稳定排序**：同样的情况永远给同样的建议。建议乱跳会让人以为画布又变了。
200. **建议挂在「这一轮最后一条回答」下面**，不是每条回答下面都来一排；**只在跑完之后给**（跑到一半给建议，点了会把新消息插进正在进行的对话里）。
201. **`sendText(raw)` 从 `send()` 里拆出来**：输入框那句走 `send()`，建议按钮走 `sendText(suggestion)`。否则建议要么得先塞进输入框再触发一次发送，要么就得复制一份发送逻辑。
202. **顺带修了一个一直存在的问题：对话区不自动滚到底。** 实测 `.chat-log` 的 `scrollTop` 停在 0、`scrollHeight 536 > clientHeight 305` —— 回答一长就停在顶部，新消息、执行轨迹、挂在回答下面的建议**全在视口外面**，看上去像「它没回我」。加了一个 effect（`[blocks, doneReason, busy, plan]`）滚到底；修完 `scrollTop 125.6`、三个建议都在可视区里。
203. **新增 16 个测试**（`src/ui/follow-ups.test.ts`）：最多三条 / 不返回空 / 画完图第一条是补分支 / 刚整理过第一条不是再整理 / 体检有问题第一条是「那你改」/ 没问题就不提合并 / 只查没改给「改」不给「导出」/ 没改过不提导出 / 没连线才提醒接线 / 不重复 / 同样的输入同样输出 / 每条都像能直接发出去的话（够长、不带问号、不带省略号）。

## 工具清单（和 `src/agent/tools/index.ts` 的 `ALL_TOOLS` 一一对应）

`set_plan` · `search_elements` · `review_canvas` · `summarize_history` ·
`create_elements` · `update_elements` · `connect_elements` · `arrange_elements` ·
**`tidy_canvas`** · `delete_elements`

`tidy_canvas` 是「重新摆一遍」：按关系分组（连在一起的 / 文字相近的 / 同类同形状的），
组内排成网格、组与组之间拉开 `TIDY_CLUSTER_GAP`。它**不增不删**，只挪位置，
返回的是一条可撤销的 patch —— 所以 `risk: low`、不需要二次确认。

### v2.34（一键整理：先分组，再摆位）

204. **整理不是「对齐」，是「重新摆一遍」。** `arrange_elements` 那套是在**原有位置**上修修补补 —— 一堆挤在左上、另一堆放得老远，再对齐也还是乱的。要真的「相同的信息放在一块，不同的分开放」，得先把**谁和谁是一伙的**算出来，再给每一伙分配位置。
205. **分组按优先级三条**（`src/canvas/tidy.ts` 的 `planTidy()`）：①**连在一起的算一伙** —— 线上连着就是同一件事，这条最硬，连线和类型/文字都无关；②没连线的，**文字相近算一伙**（中文二元组重合度 ≥ `SIMILAR_RATIO = 0.34`）；③还对不上的，**同类型同形状算一伙**（便签墙、形状墙）。
206. **「甲」「乙」这种一个字切不出二元组的标签不并组**（`isBlankText()` 按原文判空）—— 它们看着就是两个不同的东西；只有**真空白**的便签才归成一张便签墙。第一版拿「二元组集合为空」当判据，把「甲」和「乙」并成了一组，是我自己写测试时才发现的。
207. **格子要全局统一**：`stepX / stepY` 取整张画布**最宽最高**的元素再加间距，而不是每簇各算各的。各算各的话，簇和簇之间的列宽不一样，看着像两套排版硬拼在一起。
208. **组与组的空隙要比组内行距明显大一档**（`TIDY_CLUSTER_GAP = 96` vs `TIDY_GAP_Y = 32`）—— 「这是两回事」得用留白说出来，只差几个像素看不出来。
209. **各簇左边对齐**：`originX` 取所有元素的最小 x。一列一列看着才整齐，参差错落会被读成「又乱了」。
210. **组按最小 z 排序**：用户叠放的顺序多少有点含义，整理只该修位置，不该打乱层次。
211. **只返回真的需要动的**（和 `reorderZ` 同一条规矩）：每点一次写一批空记录会把撤销栈灌满，用户点五次撤销都退不回真正想退的那一步。也顺带保证了「已经整齐时按一下什么都不发生」。
212. **整件事算一条 patch**：`store.updateElements(moves, 'user')` 一次提交，按一次撤销全回去 —— **这种「大动干戈」的功能必须能一步反悔，否则用户不敢按。**
213. **同时给 Agent 一个 `tidy_canvas` 工具**（第 10 个工具）：UI 按钮和工具走同一个 `planTidy()`，两条路不会给出两种整理结果。它 `risk: low`、不需要二次确认 —— **不增不删、只挪位置、返回可撤销 patch**；`index.test.ts` 里「多出来的工具都是只读的」那条相应地改成「四个只读 + 一个只挪位置」，并且对无参工具的 schema 检查放宽成「没有必填 + 关掉多余字段」。
214. **新增 17 个 `tidy` 测试 + 8 个工具测试**：分组（连线/文字相近/完全不同的分开/便签和矩形不并/组按 z 排/连线不产生位移）、排版（不重叠/组间距/左对齐/整数/幂等/确定性/多元素成网格/标签文案）、空画布、撤销一步回原位。

### v2.35（房间快照：中继无状态，文档存 Redis）

215. **中继只转发，不存文档。** 这是刻意的取舍：中继要能随便重启、随便扩容、多开几台 —— 它手里只有「最近 500 条 patch」这种**可丢**的东西。文档本身存 `server/snapshot-store.mjs`（生产用 Redis，`REDIS_URL` 一配就切过去；没配就退内存兜底并**在启动日志里说出来**，否则演示时会遇到「为什么对面的图没出现」）。
216. **进房间先 `GET /rooms/:room/snapshot`，再接增量。** 顺序不能反：反过来做的话，晚进来的人会先看到一空屏，几百毫秒后几十条 patch 涌进来补历史 —— 而中继只留最近 500 条，更早的补不回来，最后看到的是一张**缺了前半段的图**。
217. **快照到手就整张换掉**（`adoptSnapshot()` → 先 remove 全部再 add 快照里的）。为什么不直接改 doc：日志面板、气泡问号、`summarize_history` 都靠 patch 说话，悄悄换掉等于「画布突然变了却查不到原因」。但它**不进撤销栈**（走 `applyRemotePatch`）—— 按一次撤销不该把别人房间里的图撤掉。
218. **和快照一模一样的当前画布不写空记录**（`sameElements()` 逐元素比 JSON）：否则每次进房间都在日志里刷一条「同步房间快照」。
219. **发布是防抖的**（`attachSnapshotPublisher`，默认 1200ms）：拖一次滑块产生十几条 patch，但快照只需要最后那一次。**防抖不是节流** —— 节流会把中间状态也写进 Redis，既浪费又让「最新」变模糊。
220. **上一把还没回来时标脏、回来再补一次**（`inflight` + `dirty`）：不然连续改动里最后那笔会被丢掉，房间里留下的是倒数第二张图。
221. **关页面时 `pagehide` 立刻 flush 一次**：最后几秒的改动不该只留在内存里。
222. **快照坏了 / 拿不到就当没有**：`fetchRoomSnapshot()` 在 204、解析失败时都返回 `null`，抛异常只由非 2xx 触发；调用方 catch 住照常画。**画布不该因为同步出问题就打不开。**
223. **Redis 客户端是手写的 RESP2，零依赖**：只用 `AUTH` / `GET` / `SET ... EX` 三个命令，所以按字节长度编码、按 `+ - : $ *` 五种前缀解码就够（`decodeReply()` 对半截数据返回 `need: true`，对不认识的类型直接报错 —— 静默跳过会让人以为命令成功了）。`server/snapshot-store.d.mts` 给测试提供类型。
224. **Redis 不可达时快照接口回 503，转发照常工作**：实测 `REDIS_URL=redis://127.0.0.1:6399`（没有 Redis）时 `GET /rooms/demo/snapshot` → `{"error":"快照存储不可用：connect ECONNREFUSED ..."}` 状态 503，而 `POST /rooms/demo` 仍然 `{"seq":1}` —— **中继的无状态性在这里被验证了一遍**。
225. **快照上限 4 MB、TTL 两小时**（`SNAPSHOT_TTL_SECONDS` 可改）：一张画布的 JSON 远到不了 4 MB，超了就是有人在塞别的东西；没人动的房间自己过期，不用人管。
226. **新增 31 个测试**：`src/canvas/room-snapshot.test.ts` 17 个（URL 拼接、204/坏数据/500、PUT 失败不抛、换快照进日志不进撤销栈、幂等不写空记录、防抖只发一次、close 后不发、flush）＋ `src/canvas/redis-store.test.ts` 14 个（RESP 编解码 7 个、内存兜底 2 个、对着一个**假 Redis**（`node:net` 起的最小服务端）跑 put/get/AUTH/中文内容 5 个）。

### v2.36（开头的「试试这几句」不能写死）

227. **写死的四句放三天就变成墙纸。** 用户读到第二遍就不再看了，还会以为产品只有这四件事能做。这几句的职责是「告诉新来的人这个画布能干什么」，所以要跟着**画布现在的样子**和**这次打开的种子**变。

228. **随机不能盖过「该说的」。** 第一版纯洗牌，桌上有两段重复内容、连刷四次都没提到「合并」—— 用户就永远不知道有这功能。改成两段式：`strong: true` 的那几条（真有重复 / 真有孤立 / 真有重叠 / 选中了两块以上 / 有历史）**优先占位、最多占一半**（`strongBudget = floor(count/2)`），剩下位置才随机填。**把「该说的」交给规则，把「多样的」交给随机。**

229. **不用 `Math.random()`，要种子。** 种子由调用方给（打开时间 / 「换一批」按钮的计数）：同一个种子给同一批建议 —— 可测、可复现，StrictMode 双渲染时也不会闪一下换一套。洗牌用 `mulberry32` + Fisher–Yates。

230. **同类最多两条。** 四条「画图」看着像清单不像建议。`limitPerCategory = ceil(count/3)`，4 条时每类最多 2；配额填不满才放宽一次（宁可同类多一条，也不要少于 4 条空气）。

231. **空画布只推「画点什么」。** 「整理一张白纸」「导出空画布」都是废话。

232. **导航按钮要 `flex: 0 0 auto; white-space: nowrap`。** 第一版「换一批」在 360px 侧栏里被挤成竖排的四行字，看着像界面坏了 —— 截图才看出来，DOM 里一切正常。

233. **新增 14 个测试**（`src/ui/suggestions.test.ts`）：同种子同结果、换种子会变、条数、不重复、同类不超两条、空画布不提整理/导出、有重复提合并、有孤立提接上、没历史不提历史、选中两块才提样式、没连线才提「还没连起来」、`factsFrom` 类型计数、建议池无占位符且不重复。

### v2.37（「试试这几句」交给 AI 现想）

234. **池子是有限的，看两次就露馅。** 本地 18 条候选，翻来覆去就那么几句，用户会把整块当装饰。能联网就让模型读一遍画布现写四句 —— 但它**只负责「好看的那一半」**，本地池子继续兜底。

235. **先上本地、AI 回来再替换。** 等两秒才出现建议，比立刻给一组略旧的建议糟得多。所以 `refreshSuggestions()` 是同步换本地 + 异步请求 AI，回来时比对 `AbortController` 的 signal：换过一批了就把结果丢掉。

236. **模型会自言自语，解析要当坏人。** 实测它有时回「检查每句长度：… = 15，OK。」。`parseSuggestions` 三条过滤：整段散文（单行且带句号或以「我觉得/你可以/建议」开头）整批丢；带冒号或等号的行丢（它在列要点/报字数）；含「检查/核对/长度/字数/OK」的行丢。**宁可退回本地，也不要让自检过程变成按钮。**

237. **JSON 和按行兜底两条路都走，取并集。** 只信 JSON 的话，一个括号写坏就白丢四句；只按行切又会被 `["a","b"` 这种截断漏出碎片。做法是：先 JSON 读，再「去掉方括号按行和 `","` 切」读，合并去重，每项削掉首尾的 `["'「』,`。

238. **只给一两句就补齐。** AI 的三句打头（它们是照着这张画布说的），空位用本地池子填满四条 —— 一排两条看着像没加载完。

239. **「换一批」要把上一次的句子发给模型。** 不然画布没变，它每次给的都是「连箭头 / 合并重复 / 导出」那三件事换三种说法。`facts.avoid` 里带上上一批，并明确写「这次别重复，换角度」。

240. **标签和按钮不能挤一行。** 第一版「试试这几句」和「换一批」同一行，窄侧栏里标签被压成两行、按钮被压成竖排四行字 —— DOM 完全正常，只有截图能看出来。现在标签单独一行（带来源小字「AI 现想的 / 按画布现况挑的」），「换一批」自己占一行、整行宽、虚线边框。

241. **新增 24 个测试**（`src/ui/ai-suggestions.test.ts`）：JSON/代码块/按行/削碎片/去重截断/太短太长、自检行过滤、整段散文拒绝、Mock 不发请求、没 key 不发请求、参数（非流式+高温+带 key）、401/网络错误/废话退回本地、只给两句时补齐。

### v2.38（两个人同时拖同一个框：元素级最后写入者胜）

242. **整条 patch 照收，就会被对方的旧位置拽回去。** 两个标签页/两台机器同时动，改动会来回覆盖：我拖到 A，收到你 800ms 前拖到 B 的那条，又跳回 B，再被我下一次拖动盖回来 —— 用户看到的是抖动。所以 `applyRemotePatch` 现在**逐个元素比时间**（`src/canvas/conflict.ts`）。

243. **时间戳读不出来要给负无穷，不能给 `NaN`。** `NaN` 参与任何比较都是 `false`，`if (remote > local)` 恒假、`if (remote < local)` 也恒假，元素会随分支写法随机保留。老数据没有 `meta.updatedAt` 时退到 `createdAt`，再读不出来就是 `Number.NEGATIVE_INFINITY` —— 意思是「最旧」，一律应用。

244. **三条边界都选「保留本地」，理由各不相同。** 远端 `update`/`remove` 而本地这一版更新 → 跳过（**刚拖完就被拽回去，比对方那次改动丢失更让人困惑**）；远端 `update` 而本地根本没有这个元素 → 跳过但**不报错**（报错会回滚整条 patch，连累同一批里别的元素的改动）；远端 `remove` 而本地没有 → 放行（删除幂等，跳过也行但没必要）。时间戳相等算远端赢：「最后到的算最后发生的」。

245. **`force` 只给房间快照用。** 进房间拿到的快照代表「房间现在的样子」，它比本机任何东西都权威，哪怕时间戳更旧也该盖掉本机 —— `adoptSnapshot` 传 `{ force: true }`。其余路径永远走逐元素比较。

246. **日志只记真正生效的 op。** `applyRemotePatch` 现在会重组一条 `{ ...patch, ops }` 再写日志：否则日志里会出现「更新了 3 个元素」而实际只动了 1 个，翻旧账时对不上。

247. **`tidy_canvas` 得在提示词里点名。** 工具挂在列表里不等于模型会想到它 —— 「太乱了」这种说法它更容易直接调 `arrange_elements`（在**原来就错的位置**上对齐，怎么对齐还是乱）。系统提示词第 8 条 + `tidy` 技能都写清分工：整体乱用 `tidy_canvas`，只有「差一点没对齐」「几处重叠」才用 `arrange_elements`。浏览器实测：清空后乱撒 5 个元素，说「画布太乱了，帮我理一下」→ 1 步、轨迹卡是 `[tidy_canvas]`、5 个元素被摆成网格。

248. **新增 17 个测试**：`src/canvas/conflict.test.ts` 14 个（时间戳读取 / 三条边界 / 平局 / `force` / 不改入参）+ `src/canvas/store.test.ts` 4 条集成（远端更旧不覆盖、更新覆盖、一条 patch 只丢冲突那条、`force` 能盖本机更新的版本）+ 提示词 2 条 + 技能 1 条。原 `sync.test.ts` 里「坏消息交给 onError」那条改成「引用不存在元素的改动安静丢掉，不报错也不污染日志」—— 静默跳过是现在的设计。

### v2.39（建议卡：别闪两次，也别切掉半句话）

249. **点「换一批」不能先换成本地再被 AI 顶掉。** 用户刚看完四句、正等着新的，先把本地池子塞进去等于闪两次：第一次旧内容没了，第二次又变成别的版本，中间根本看不清哪句是哪句。现在分两种模式：`initial`（首次进页面）才「先上本地、AI 回来替换」——空着等两秒比给一组略旧的建议糟；`manual`（点按钮）**原地等着**，按钮变「在想…」，AI 回来一次性替换。

250. **AI 没回来也必须有四句可点。** `manual` 模式下如果 AI 失败（401 / 网络 / 解析空），就用本地池子顶上，并把来源标签老实改成「按画布现况挑的」—— **换一批失败了，用户看到的是「换了一批、但这次不是 AI 想的」，不是一个空盒子**。实测有一次 4.4 秒的请求就是走这条路的。

251. **一句话被卡片边缘切掉，是布局不是文案。** `.suggest-label` 没占满整行，第一颗胶囊挤到标签右边，「用连线把五个形状按」后面就没了（既没有省略号也没有换行，看着像渲染坏了）。修法两条：`.suggest-label { flex: 0 0 100% }` 独占一行；`.suggest-chip { flex: 1 1 100%; max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: left }` 长句子自己换行。实测四颗胶囊宽度都是 300/325、`clipped` 全 false。

252. **种子要跟上一批一定不同。** 只 `+1` 时同一秒连点两次会拿到同一批；只按时间又可能相隔一秒撞上。`nextSuggestionSeed(previous, now) = (previous + 1 + floor(now/1000) % 97) % 1_000_000`，三条测试钉住：不同、同毫秒连点也不同、永远安全非负整数。

### v2.40（折线必须知道端点挂在哪条边）

253. **只给两个坐标点，折线只能猜方向。** `elbowPath` 原来用 `Math.abs(dx) >= Math.abs(dy)` 猜「横着为主还是竖着为主」。当横差和竖差差不多时它会猜错，然后**最后一段沿着目标框的边框往上爬** —— 看起来像连到了角上，还和边框重合。这不是样式问题，是**信息不够**：端点挂在框的哪条边上，`assignEndpoints` 明明知道，却没往下传。

254. **`connectorPath(from, to, routing, { fromSide, toSide })` 多了第四个可选参数。** 有两侧时走 `sidePath()`：两端都在左右边 → 横竖横；都在上下边 → 竖横竖；一横一竖 → 拐一次。没传两侧时行为**完全不变**（老调用点、老测试不受影响）。`orthogonal` 也接同一套（`rounded = false` 时输出尖角）。

255. **出方向由「起点所在边」决定，不是终点所在边。** 这是第二遍才改对的 —— 第一版混合分支写的是 `const sy = toSide === 'top' ? -1 : 1;`，于是 `fromSide: 'top'` 的线被算成「往下出」，条件不成立就退回横着走，第一段正好压在顶边框上。**用户放大截图才发现**（缩略图里那一小段看不出来）。判据：起点挂上边，就必须往上出；挂左边就必须往左出。

256. **混合分支里「出不去」要有兜底。** 起点挂右边、目标却在左边时，硬往右出会绕一大圈，所以退回 `pathV`（先竖着走）。**但兜底路径不带两侧信息**，仍可能贴边 —— 这是已知的退化，比绕大圈好。

257. **测试要钉住几何，不是钉住字符串。** 新增的两条把 `d` 拆成点序列，断言「第一段的 x 不变」（竖直出来）、「最后一段的 y 不变」（水平进去）。写成 `/L 640 510/` 那种匹配，路径一变就要改测试，而且改完看不出来有没有真的修好。

258. **本轮新增 8 条测试**（`elbow · 知道两端挂在哪条边` 4 条、`orthogonal · 也按边的法线进出` 2 条、`elbow · 出方向由起点那条边决定` 2 条），全量 **1526 passed / 59 files**。

### v2.41（标签要贴在线身上，不是两点之间）

259. **「两个端点中点往侧方推」只在两点之间真有线时成立。** 折线绕开的时候（或者把菱形拖成正方形、走线换了个方向），中点会落在**空地**上 —— 用户放大截图看到的就是一句「否」飘在画布中央，根本认不出它属于哪条线。这不是排版微调，是**归属信息丢了**。

260. **标签位置改成从 path 本身取**：`connectorLabelOnPath(d, offset)` 把 `d` 拆成折线（`Q`/`C` 采样成小段），沿弧长走一半，再沿该处的法线让开。法线沿用老规矩（横线推上方、竖线推右方），所以**直线、已对齐的折线算出来和原来一模一样** —— 只有「线不经过两点中间」这种情况变了，而那正是原来错的。

261. **路径解析要容错。** 只认我们自己生成的 `M/L/Q/C/H/V/Z`，遇到小写相对命令也处理一下；空路径返回 `null`，让调用方退回老算法，而不是算出 `NaN` 把标签扔到左上角。

262. **测试钉了两层**：①直线情形给出和老实现完全相同的坐标（150,88 / 212,230）—— 保证「正常情况不改」；②折线情形断言标签落在中段上、离线的距离正好等于 `offset`（825,522 / 12px）。

263. **浏览器里量的**：画完流程图后遍历每条 `.cv-connector`，用 `getPointAtLength` 密集采样求「标签到线的最短距离」，两条都是 **12.0px** —— 既不压线也不飘远。新增 6 条测试，全量 **1532 passed / 59 files**。

### v2.42（一键整理不是替你重画）

264. **第一版把「有连线的簇」排成三列网格，用户的原话是「按完一键整理就变成这样了」** —— 截图里线从一个框斜穿到另一行，图比整理前更乱。**网格不理解图的语义**：流程图是有方向的链，链上的节点被摊成三列，边自然就成了斜跨线。

265. **第二版按箭头方向分层（最长路径），也失败了**：模型画的图里有回边（「检查网络后重试 → 点击下载」），最长路径分层在环上会退化，整条链被拆开，顺序还反了 —— 实测整理后 `开始` 在上、`下载成功？` 被排到最下面。

266. **最终做法：有连线的簇排成一列，顺序照旧（按当前上下位置）。** 用户的图是他自己排出来的，**顺序本身就是信息**。整理该做的是「按你现在的顺序排整齐、别挤在一起」，不是替他重画。这次实测：整理后是一条干净的竖列，`开始 → 打开应用商店 → 点击下载 → 下载成功？ → 检查网络后重试 → 安装 App`。

267. **挪元素的同时必须重挑连线的边。** 元素从横排变成竖排之后，原来「从右边出、进左边」的锚点会让线绕一个大圈，**穿过中间那几个框**。`planTidy` 现在多返回 `anchors: TidyAnchor[]`（用 `edgeAnchors()` 按新位置重算 from/to 的锚点），和 `moves` **算同一条 patch** —— 分两条的话中间那一帧是「位置变了、线还指着旧边」，闪一下很难看。实测穿框的线从 **5 条降到 2 条**（剩下的是回边，它本来就得绕）。

268. **不会写空改动这条原则继续保留**：位置和边都没变就返回空计划，界面提示「已经很整齐了，没找到要挪的东西」。`planTidy` 的返回值变成 `{ moves, clusters, anchors }`，空画布那三条断言同步更新。

269. **新增 4 条测试**（同 x 竖列 / 顺序按上下不按箭头 / 宽度不同时中线对齐 / 便签墙仍走网格），全量 **1536 passed / 59 files**。

### v2.43（整理要顺着箭头，但回边不能参与分层）

270. **「全排成一列」是因为上一版干脆放弃了分层**（被回边搞坏之后退回「按当前顺序排一列」）。链本来就是一条竖列，问题出在**分叉**：三个并列的分支也被塞进同一列，线才乱。

271. **正确做法：先扔掉回边再分层。** 深度优先标出「指向还在栈上的节点」的边 → 这部分是回边（重试回路）；剩下的图是 DAG，按最长路径分层；**同层横向排开**。回边照样画，它本来就该绕着走。

272. **为什么之前「按方向分层」会翻车**：没剔除回边，最长路径在环上一路加下去，`layerOf` 被加到 `members.length` 附近，整条链的顺序被打乱。剔除回边之后，`a→b→c` 加 `c→a` 的图能稳定得到 `a<b<c`。

273. **测出来的三条硬要求**（都写成测试）：箭头方向决定上下（被指向的在下）；分叉的同一层 `y` 相同、`x` 不同；**有回边时主干顺序不许翻**。

274. **挪位置和重挑连线的边仍然算同一条 patch**（v2.42 那条继续有效）。现在 23 条 tidy 测试、全量 **1538 passed / 59 files**。

### v2.44（Sugiyama：分层 + 虚拟节点 + 重心法去交叉）

275. **只分层不够**：同层里谁左谁右没定，跨层的边就从左绕到右，交叉一堆。用户那张图里「线段全绞在一起」有一半是这个问题，另一半是长斜线（v2.43 已把走线改成 elbow）。

276. **做法**（`src/canvas/tidy.ts` 的 `layeredLayout`）：①深度优先标出回边，剩下的图是 DAG；②最长路径分层；③**跨多层的边拆成虚拟节点**串起来，这样它和普通边一样参与排序；④**重心法**：从上往下、再从下往上各扫 4 轮，每层按邻居平均位置排序 —— 父节点在左边的，孩子也尽量排左边；⑤落坐标时整层相对最宽那层居中。

277. **虚拟节点的作用**：一条 `a→c` 跨两层的边，中间那层没有它的位置，它就横穿过去；拆成虚拟节点之后它在中间层占一个（宽度 0 的）位置，排序时会把两边挤开。

278. **测试守住三件事**：跨两层的边不破坏主干顺序（`a<b<c`）；同层节点不重叠（间距 ≥ 150）；没连线的便签墙仍走网格。**删掉了一条「父子左右关系必须一致」的断言** —— 重心法换父节点顺序和换子节点顺序都能去交叉，那条断言把「父亲不许动」当成了约束，是错的。

279. 全量 **1540 passed / 59 files**，`tsc` 干净。

### v2.45（往回指的边绕整列外侧）

280. **分层解决了「谁在谁下面」，解决不了「回边走哪儿」。** 用户第二次截图：分层已经对（`报错提示` 和 `加载引导程序` 并排、`检查网络后重试` 和 `安装 App` 并排），但「重试」那条线仍然**横切过中间那一层** —— 因为它默认是「从源的下边出、从目标的上边进」，而目标在源**上面**，这条路必然穿过中间所有东西。

281. **改法：往回指的边两头都走左边。** 判据看**整理后的坐标**（`toBox.y + toBox.height <= fromBox.y`），命中就 `{ from: 'left', to: 'left' }` —— 线从源左边出去、沿整列外侧往上、再从目标左边进来，绕开所有框。向下的边照旧「下边出、上边进」，一点没动。

282. **为什么可以只看坐标、不用再算一次层级**：分层的结果就是 `y`，判据和层级是同一件事，用坐标少存一份状态，也不会出现「层级说有回边、坐标说没有」的分裂。

283. **测试守住两条**：回边两头都是 `left`；向下的主干仍是 `bottom`→`top`（**别把所有边都推到左边**，那会把整张图拧成一团）。顺手断言回边也被改成 `elbow`。全量 **1542 passed / 59 files**。

### v2.46（拖动整组时，连线要跟着走）

284. **元素是「渲染时加偏移」画的，连线不是。** 拖动过程中元素的坐标还没写进 store（松手才落一次 patch），渲染时用 `offset = drag` 把画面先挪过去；而**连线的端点是拿 store 里的坐标算的** —— 两边不同步，用户看到的就是「选中一堆拖走了，线还留在原地」，松手才「啪」地追上来。

285. **修法**：算 `d` 之前先判断这条线的两端元素在不在 `drag.group` 里，在就把 `{ dx + snapDx, dy + snapDy }` 加到那一端上。**只挪在线组里的那一端** —— 如果只选中了起点、目标还在原地，线要跟着起点走，而不是整条平移。

286. **为什么不能等松手再说**：拖拽的整个过程就是用户在「看效果」，线不跟手会让人以为多选拖动坏了（v2.26 那次多选拖动修的就是这个印象）。

### v2.47（标题跟图走；连线标签不许压在框上）

287. **大字号标题（`style.fontSize >= 22` 的文本）不再参与「按文字归并」**：它原来会被当成一张独立的便签墙，整理后孤零零摆到最下面（用户原话「标题和图标都分开了」）。现在单独挑出来，整理末尾**贴回最近的那张图上方**（`y = 图顶 - 标题高 - gapY`，左边缘对齐），并把它记进那张图的 `ids` 里，日志里也说得清「标题 + 6 个元素」。

288. **判据是字号而不是「像不像标题」**：模型画图给整张图起名字时习惯用 28–40 号字，正文和便签都是 13–16。**规则要能一句话说清，也要能被测试钉住。**

289. **连线标签先给 12px，被框挡住就依次试 20 / 28 / 36。** 线从框边出来时 12px 常常正好压在框里（用户原话「字体跟框粘在一起」）；沿着同一个法线往远处让，比换一边更稳定 —— 换边会让标签在两次渲染之间跳来跳去。

290. 新增 2 条测试（标题被摆到图上方并进同一组 / 小字号便签不算标题），全量 **1544 passed / 59 files**。

### v2.48（拖连线改走向：抓的不是线，是两端贴哪条边）

291. 用户原话：「增加一下线段的位置可以移动」。**连线没有自己的位置** —— 它的几何完全由两端的 anchor 决定（§2-①），所以「移动线段」只能是「改成从哪条边进出」。点住线身拖动，两端各重新选边，松手落一条 patch。

292. 选边判据必须是**射线求交**，不能按象限：100×60 的宽框里，鼠标在右上方 45° 时线应该从右边出去（横着能走 50、竖着只有 30），象限判断会给出「上」，拖完线是斜的。`sideToward(bounds, point)`：从盒子中心朝鼠标射一条线，先撞到哪条边就贴哪条边；落点正好在中心时返回 `null`，保留原来的边。

293. 拖动过程**不写 store**：`lineDrag` 只覆盖渲染用的锚点（`drawnConnectors` → 同一个 `assignEndpoints` / `connectorPath`），松手才 `updateElements` 一次 —— 和拖动、改大小同一条规矩：一次手势 = 一条撤销记录。**点一下不拖（< 4px）只选中**，不改锚点、也不进撤销栈。

294. 两端都写成**具体的边，不写 `'auto'`**：拖动是用户明确定边，写回 `auto` 下一帧又会按主轴猜一遍，手一松线就弹回原来的边，看起来像拖动没生效。想恢复自动就用「线段置中」（v2.45 的 `recenterAnchors`）。

295. 判据只有一份：`sideToward` 放在 `src/canvas/reroute.ts`，`tidy.ts` 的 `sideFacing` 改成复用同一个函数 —— 整理排出来的边和用户手拖出来的边不会各算一套。

296. 手感靠三件事说清：选择模式下线身是 `grab` 光标；拖动中整块画布 `is-lining`（`grabbing`）并且那条线提亮加粗（`.cv-connector.is-lining`）；底部提示句加「拖连线改走向」。不提示的话没人会发现这个手势 —— 线原来只会被「点中」，看着不像拖得动。

297. 新增 10 条测试（`src/canvas/reroute.test.ts`：正四向 / 宽框斜甩走右边 / 瘦高框斜甩走上边 / 点在框内 / 点在中心返回 null / 零尺寸框不算出 NaN / 两头同时改 / 一头退原边 / `facingOf`），全量 **1560 passed / 60 files**，`tsc` 干净。浏览器里实测：真拖一次 → 线从「下进上出」变成「右进右出」，按一次撤销完全复原，点一下不拖不产生记录。

### v2.49（语义检索真正接上：向量层从死代码变成开关）

298. **「留了接口」不等于「做了功能」。** `createHybridRetriever()` 从 v2.27 就在，`EmbeddingProvider` 接口也在，但装配处是 `createDefaultToolRegistry()`（不收参数）+ `createSearchElementsTool(retriever = createKeywordRetriever())` —— 向量那一路**没有任何调用点**，P1 表格里的「可注入向量重排」实际上是一句注释。判断「做没做」只看一件事：默认路径上有没有一个真实的实现被 new 出来。

299. **改法只动装配，不动检索算法。** `createDefaultToolRegistry({ retriever })` 在注册表里只把 `search_elements` 换掉（`tool.name === 'search_elements'`），其余九个工具原样 —— 检索器是这一个工具的事，不该顺手改别的。

300. **向量配置不进 `ModelConfig`。** 那份结构被 `model-config.test.ts` 的 `FIELDS` 断言钉死（`Object.keys(result).sort()`），加字段要连带改归一化、存储迁移、三处测试；向量是独立开关，单独存 `ai-canvas.embedding.v1`。**冻结结构不是不能改，是改动成本要单独立账** —— 顺手塞进去，下一次改模型配置的人就得替你收拾。

301. **失败要静默回退，但必须有一个地方能看见它回退了。** hybrid 层 `catch` 掉 embedder 的错、退回关键词（v2.27 定的：检索服务挂了不该让「查元素」跟着挂），代价是「配错了你永远不知道」。所以设置面板加「试一下」：直接打一次 `/embeddings`，成功显示 `连上了 · 1024 维`，失败显示原因。**静默降级必须配一个显式的自检按钮**，否则等于把 bug 藏起来。

302. **向量结果按 `index` 排序，并校验 index 连续。** 网关可能乱序返回、也可能少一条；错位不会报错，只会给出「看起来像、其实不对」的排序 —— 比直接失败难查十倍。

303. **缓存键只用文字（不含模型名），2000 条 LRU，批内先去重。** 同一批太大时新条目会把开头几条挤掉，用本次请求的局部 map 兜住返回值 —— 淘汰策略不该影响这一批的正确性。

304. **同一个网关能同时给 chat 和 embeddings 时，只需要一个 `/llm` 代理**：`LLM_PROXY_TARGET` + `LLM_PROXY_PREFIX=/compatible-mode/v1`，`/llm/chat/completions` 与 `/llm/embeddings` 都通。多开一个代理条目只会在部署时多一处要配。

305. **没有 key 时默认关闭，Mock 下永远走关键词**（`embeddingReady()` 里 `useMock` 直接判否）—— 本地剧本不该为一句「画个流程图」付 embedding 的钱。

306. 新增 22 条测试（`embeddings.test.ts` 11 条：请求体/头、分批、index 排序与连续性、抛错、空输入不请求、缓存命中不重复请求；`retrieval-config.test.ts` 11 条：默认值、归一化、`embeddingReady` 四种状态、`describeEmbedding` 四句话、`createRetrieverFor` 的 hybrid/回退、`probeEmbedding` 成功与失败）。全量 **1582 passed / 62 files**，`tsc` 干净。

307. **真机实测（这一条是本节存在的理由）**：阿里云 MaaS 网关，chat `deepseek-v4.1-flash`、embedding `qwen3.7-text-embedding-flash`（1024 维）共用一个 key。①设置里填 key、勾语义检索 → 「试一下」显示 `连上了 · 1024 维`；②「帮我画一个登录流程图」→ 元素 7 → 24，工具卡片「已完成 · 5 步 · 改动 19 处」，正文把主干与失败分支都讲对（首个响应约 75s，推理模型慢，不是卡死）；③刷新后 24 个元素与 8 段日志都在、撤销变灰（v2.48 的已知限制照旧）；④「把『反复输错被拦住』那个框的底色改成浅黄」→ 三次 `/llm/embeddings`、命中画布上写作「锁定账号 15 分钟」的框、只改 1 处，`#FEF9C3`。

### v2.50（体检结果直接挂到画布上，不等模型开口）

308. **纯函数吐出的是数据，界面要单独有一层「压成一句话」**（`src/ui/health-notice.ts`）。`analyzeCanvas()` 的报告是给模型看的（每条都带建议），直接摊到界面上就是刷屏；界面上只回答三件事：有没有事、先说哪条、点「看一下」要选谁。

309. **没有结论时返回 `null`，不要返回「一切正常」**。一条常住的横幅会被当成装饰，真出问题时反而没人看。

310. **`warn` 存在时只数 `warn`**：混着数会让「两个框叠住」和「有个便签没连线」听起来一样严重，用户就不再区分。两档配色也分开（`#f0c36a` 边框 vs 普通边框）。

311. **多条时第一句是「N 处待改 · 第一条标题」**，别再套一个冒号（`2 处：3 处写着一样的内容` 读起来像两个数打架）。单条时标题本身就是整句，不写「1 处」。

312. **指纹只看「哪类问题 + 牵涉谁」**（`kind:ids` 排序拼接），不看坐标和文字 —— 拖着框挪两像素不该让「先不管」失效。指纹存 `sessionStorage`（刷新还认、关掉重开重新提示），不落 localStorage：这不是配置，是这一会儿的耐心。

313. **「让它修」只填输入框，绝不自动发送**。自动发等于用户点一下就把改画布的权限交出去；这一步本来是给他改词的机会。同理「看一下」只改选中，不动数据 —— 提示条上不该有直接写 store 的按钮。

314. **写入类动作放 `App`，纯逻辑放 `health-notice.ts`**：压句、算指纹、去重截断都是纯函数（13 条测试），`sessionStorage` 读写带 try/catch 且可注入（node 里没有 `sessionStorage`，测试靠注入口走真路径）。

315. 新增 13 条测试，全量 **1595 passed / 63 files**，`tsc` 干净。真机（`deepseek-v4.1-flash` 画出来的 24 元素画布）上提示条自己弹出「2 处待改 · 3 处写着一样的内容：「是」」，点「看一下」选中 5 条连线（重复文本落在连线标签上）、点「让它修」把整句塞进输入框并聚焦、点「×」后刷新不再出现。

### v2.51（双浏览器实测：空房间连不上、快照发不出去）

316. **「房间为空」不是「连不上」**（`src/canvas/room-join.ts`）。快照接口对空房间返回 204，而 `fetchRoomSnapshot` 对 204 返回 `null` —— 旧的进房间逻辑把 `null` 当成失败直接 `return`，于是第一个进来的人既不接增量、也不挂快照发布器，房间里永远没有快照，第二个人进来还是空的（闭环死锁）。现在 `null` 只表示「没有旧图可接」，后续的增量和发布照样挂上。

317. **把「进房间」从 `App.tsx` 搬出来做成 `joinRoom()`**，接口是 `{ ready, joined, flush(), close() }`。理由是可测：这段逻辑的失败方式是「什么都没发生」（没有报错、没有请求），写在组件里只能靠开两个浏览器看，搬出来 7 条测试就能钉住（204 也 joined、空房间也会推快照、有快照先整张换上、别人的 patch 会进来、快照 500 也继续连、close 之后不再轮询、引导没走完就 close 时不 joined）。

318. **中继的 CORS 要放行 `PUT`**（`server/sync.mjs` 的 `access-control-allow-methods` 加 `PUT`）。漏了它，浏览器预检直接挡掉快照上传，而 `curl -X PUT` 不预检、返回 200 —— 用 curl 验「通了」会把人骗过去。凡是「curl 好好的、浏览器不行」，先看预检。

319. **别信「本机 curl 返回 200」**：这次两个 bug（空房间、PUT 预检）都是单进程测试看不见的。协同链路的最低验收是**两个客户端**：一个浏览器 + 一条 `curl POST /rooms/:room`，再加一次「清空 localStorage 再进房间」看快照有没有接上。

320. 新增 7 条测试，全量 **1602 passed / 64 files**，`tsc` 干净。实测：`?room=demo` 进房后 `GET ?since=0` 每 ~700ms 一次；`curl` 冒充第二个客户端推的「别的窗口画的框」立刻出现在页面上、也进了日志；本地拖动被中继记成 `patch-9 更新 1 个元素`；本地加一个矩形后 `GET /rooms/demo/snapshot` 从 204 变 200（26 个元素）；清空 localStorage 刷新 → 先恢复样例，再整张换成房间里的图，提示「进房间了：房间里已经有 26 个元素，先按这份接着画。」

### v2.52（箭头自己算三角形：尖端在框外、直线冲着框心）

321. **不要用 SVG `<marker>` 画箭头**。marker 自带一个视口，`orient="auto"` 把三角形绕 `refX/refY` 转过去之后，一半会落在视口外被裁掉 —— 真机截图里箭头就是「半个三角」。现在 `arrowHeadPath(d, at)` 从路径首/末段自己算三角形（`ARROW_LENGTH = 8`、`ARROW_HALF = 4`），画布和导出调同一个函数，两边不可能长得不一样。**单测和 curl 都看不出这种错，只有截图能。**

322. **箭头的尖端要让出边框**：`ARROW_GAP = 2`。贴边的箭头会被不透明的 DOM 框盖住半截，看起来像坏了；`arrowTip()` 沿出边法线朝外挪这 2px，折线最后一段本来就在法线上，所以只挪不平移线。

323. **直线要冲着框心去、在边框上截断**（`aimAtCenter(from, bounds, gap)`）：手动连的线 `routing` 默认 `'straight'`，以前是从边中点到边中点 —— 两个框一高一低时线会斜着扎进边框，箭头方向指的不是框，读起来像「连错地方」。现在沿「起点 → 框心」这条射线求交、退 `ARROW_GAP`，方向 = 射线方向 = 正对框心。折线不动（它最后一段本来垂直于边）。

324. **直线的箭头不要再沿法线挪一次**（`arrowStart/arrowEnd` 传 `false`）：`aimAtCenter` 已经把它退到框外了，再挪一次会多出 2px 的空档，箭头和线之间会断。

325. **求交只看「到中心的方向」，不看象限**：`tx = halfW / |ux|`、`ty = halfH / |uy|`，取小的那个。用象限判断（右上就取上边）在斜 45° 附近会选错边，交点跑到框外去。

326. **起点在中心 / 离得太近（`back >= length`）时返回 `null`**，让调用方退回原端点 —— 退化情况画一个反向的箭头比不画更糟。

327. 新增 10 条测试（`connector-path.test.ts` 6 条箭头让位 + 4 条 `aimAtCenter`：正对、斜射仍在射线上、`gap = 0` 正好落在边框、退化返回 `null`；`export.test.ts` 改断言：有三角形 `<path>`、不含 `marker-end`）。全量 **1612 passed / 64 files**，`tsc` 干净。真机实测：竖直线 `M 200 200 L 200 260` 的箭头是完整三角形、尖端在菱形顶点上方 2px；斜折线 `M 200 340 L 200 368 L 620 368 L 620 498` 箭头 `M 620 498 L 616 490 L 624 490 Z`；直线 `M 241.6 201.2 L 398.18 273.19`，验算该点在「起点 → 框心 (500,320)」的射线上，且 x = 398.18 正是左边外 2px。

---

## v2.53 · 多项目（左侧项目栏）

需求原话：「左侧可以放一个类似这样的，使得我可以新建项目来修改」。这一版把「一个浏览器一张画布」拆成「一本画布」，存储布局和切换顺序都跟着变。

328. **一张画布一套 key**：`doc:<项目 id>` + `log:<项目 id>`，清单在 `projects:index`。`doc:current` / `log:current` 是 v1 的老 key，**只读一次做迁移**，之后不再写 —— 两个 key 同时在写的话，多开一个窗口就会互相覆盖。

329. **切换项目之前必须先停自动保存**。自动保存的 flush 闭包拿着当时那个项目的 key；先换文档再停的话，300ms 后醒来的定时器会把新项目的图写进旧项目的 key，两张画布串成一张，界面上看不出来。`App` 用 `autosaveRef` 存 `stop()`，`switchProject/createProject/deleteProject` 第一件事就是调它并置空。

330. **`store.replaceDoc(doc, log)` 必须清空撤销栈**（`history` 与 `redoStack`），日志照传。跨项目撤销会撤掉另一张画布上的改动，而用户以为只是在当前这张上按了 Ctrl+Z。`replaceDoc` 本身**不产生 patch**，也不进主题日志。

331. **项目 id 用「时间 + 随机后缀」**（`p-<base36 时间>-<4 位随机>`），不用自增序号。删掉 2 号再新建又拿到 2 号的话，`doc:2` 里上一位用户的图会被「新项目」读出来。

332. **删的是当前项目时，先换到别的项目再删**：顺序反过来的话，下一次自动保存会把刚删的文档又写回 `doc:<id>`，用户看见「删了又活了一张」。删到一个不剩时自动开一张空画布（没有项目的界面是死路）。

333. **新建的空项目不给示例画布**。示例画布是「打开应用」的欢迎礼，不是「新建」的 —— 新建之后画布上冒出别人的流程图，比空白更让人困惑。

334. **缩略图现读现画，不进 meta**。`buildThumbnail(doc)` 是纯函数：算出 `viewBox` + 最多 60 个色块。往 meta 里存缩略图，存的是「上一次保存时的样子」，切个项目、拖两个框就过期，而用户会以为它坏了。

335. **`projects:index` 坏了只丢坏的那一条**（`parseProjects`：不是数组 → 当没有清单；单条缺 id/name → 丢；id 重复 → 留第一条；老数据没 `elementCount` → 当 0）。清单全坏时按「没有清单」处理，重新迁移老 key。

336. 新增 28 条测试（`projects.test.ts` 21：迁移、串写防护用的 key 选择、id 唯一性、清单容错、排序、当前项目存取、读写隔离；`thumbnail.test.ts` 7：空文档 null、色块位置、viewBox 留白、零尺寸、连线 path、60 个上限）。全量 **1640 passed / 66 files**，`tsc` 干净，`npm run build` 通过（449.98 kB JS / 39.18 kB CSS）。浏览器实测：老 `doc:current` 迁移成「用户登录流程」（7 元素）；新建 → 0 元素、列表 2 项；切回 7 元素、撤销变灰；刷新 → 当前项目与列表都在；改名「草稿」生效；删当前项目 → 自动打开另一个并提示「删掉了「未命名项目」，现在打开的是「用户登录流程」。」；IDB 里只剩 `doc:p-…`/`log:p-…`/`projects:index` 三个 key。

### v2.54 · 2026-11-28 · 进出边和箭头都按几何求

需求原话：「让箭头指向的方框在那一侧箭头就指向哪一侧，并且线段出去的地方也要跟着修改」。上一版箭头虽然是自己画的三角形了，但**边**还是按写死的 anchor 或主轴猜的，所以拖完框就全错。

337. **进出边默认按几何现算，写死的 anchor 不参与**。`assignEndpoints` 现在调 `resolvedSide()`：`sideToward(box, 对方盒心)` 先撞到哪条边就是哪条边，`auto` 与显式写的 `bottom`/`top` 一视同仁。原因见需求：AI 建流程图时写死 `bottom → top`，用户把方框拖到右边之后，线还从下边出、从上边进，于是从框背后绕出来、斜着扎进去 —— 写死的 anchor 在「用户可以随便挪框」的画布上等于埋雷。

338. **只有用户亲手拖过的线才认写死的 anchor**（`style.manualRoute === true`）。拖动连线是明确意图（「这条就要从下面走」），不能被几何判据在下一次重排时纠正回去；反过来说，没拖过的线也没有资格坚持自己的边。

339. **箭头按边的法线画（`arrowHeadAt`），不按路径最后一段的方向**。`sidePath()` 在「一横一竖」且方向不匹配时会退化成 `pathV`/`pathH`，那一段的法线可能是水平也可能是竖直，和真正的进出边无关；按末段方向画就会得到 45° 歪的三角。`arrowHeadPath`（按末段）只保留给直线用。

340. **导出和画布必须共用同一套**（`arrowHeadAt` + `aimAtCenter`）。两套各写一遍，屏幕上对了、导出的 SVG 里还是歪的 —— 这已经被 `export.test.ts` 抓住过一次。

341. **拖动预览里要把 `manualRoute` 先摆上**。`drawnConnectors` 覆盖 anchor 时如果不同时标 `manualRoute`，拖到一半的预览会被几何判据纠正回去，松手前后的形状对不上，用户会以为拖失败了。

342. **直线不走 `arrowHeadAt`，仍用 `aimAtCenter` 冲框心**：直线的「边」是射线与边框的交点，本来就在射线上且垂直不了，硬按法线画会斜。

343. 新增 7 条测试（`anchor-spread.test.ts` 3：锚点让位给几何、`manualRoute` 例外、把目标框拖到右边两头都换边；`connector-path.test.ts` 5：四个方向的箭头三角形、`auto` 返回 null、`gap: 0`）。全量 **1647 passed / 66 files**，`tsc` 干净，`npm run build` 通过（450.56 kB JS / 39.18 kB CSS）。

344. 真机记录（5178）：初始竖线 `M 200 200 L 200 258` + 箭头 `M 200 258 L 204 250 L 196 250 Z`（尖在框外 2px、朝下）；把「凭证有效？」拖到右边，两条线转成 `M 280 170 L 308 170 L 308 292 L 490 292`（箭头朝右进左边框）与 `M 492 308 L 464 308 L 464 430 L 282 430`（箭头朝左进右边框）；斜着拖到 (700,520) 时两条都垂直入框；重置后用 Mock 重新生成流程图，箭头全部朝下、标签「是」在右侧。

### v2.55 · 2026-11-28 · 箭头和线必须长在同一帧的几何上

需求原话：「拖动的时候箭头还是会有原来的问题」。上一版箭头方向对了，但**位置**还是取 store 里的端点 —— 拖动中的框是「渲染时加偏移」画的，线也跟着偏移了，箭头没跟，于是箭头停在原地、和线分家。

345. **箭头挂在「这一帧画出来的那个端点」上**（`toLifted` / `fromLifted`），不用 `ends.get(id).end`。后者是 store 的坐标，拖动中比前者少一个位移。判断标准和线一样：用户看到的是这一帧，不是下一次保存。

346. **挂哪条边要按拖动后的盒子算**。`lookupForRender` 在拖动时给的还是 store 里的旧盒子（位置靠渲染时补），拿它选边 = 拖到一半还按老位置选，松手才换边 —— 现象是「停下之后线突然转向」。所以拖动中另用 `lookupSides`（`drag.group` 里的起点 + 当前位移）喂 `assignEndpoints`，端点位置和边一起从新盒子上算。

347. **换了边的端点要按新盒子重算，不能用「老端点 + 位移」**。老端点在旧边中点上，平移过去仍然贴着旧边 —— 盒子从下方挪到右边时，端点会留在「上边」、离真正的左边几十像素。

348. **固定坐标端点（`kind:'point'`）也得跟着走**。它没有「元素挪了多少」这个数，只能反过来问：这个点原来是不是贴着某个被拖的框的某条边。是，就说明它语义上属于那个框 —— 拖动时跟着走，**松手时改写成 `{kind:'element'}`**（不改写，松手那一刻数据里还是老坐标，线会跳回原地，比不跟更让人懵）。判据在 `src/canvas/attach.ts`：距离 ≤ `ATTACH_TOLERANCE = 10`，且必须落在那条边的跨度之内（角落外的点对两条边一样近，随便挑一条会挑错）。

349. 新增 10 条测试（`attach.test.ts`：四条边的判定、容差、延长线不算、零尺寸不 NaN、`pointOnEdge` 夹取、拖动/缩放跟随、不属于自己的点不动）。全量 **1657 passed / 66 files**，`tsc` 干净。

350. 真机记录（5178，合成 pointer 事件逐帧读 DOM）：拖动「凭证有效？」+250/+40 的过程中，路径已经是 `M 200 200 L 200 382 L 660 382`、箭头 `M 660 382 L 652 378 L 652 386 Z`（尖端在左边框外 2px、朝左），松手后路径与箭头**逐字一致**（改动前松手会从「进上边」跳成「进左边」）。

---

## v2.56（351–359）受控卡片：模型能画 UI，但只能从白名单里画

需求原话：「这是一个创建ui的协议……你先看看有什么是我们可以参考的来优化我们当前的内容」，看完 A2UI 之后定下三件事：受控卡片、按钮回传、计划卡打勾。

351. **模型不生成 HTML / JSX，只发一张「组件清单」**。`render_surface` 的入参是 `{ surface: { title?, root, components[] } }`，`component` 只能是 `card / row / column / text / button / chip / divider / kv / element-ref` 九个之一（`src/agent/surface/catalog.ts` 的 `SURFACE_KINDS`）。前端只按白名单画 —— 未知组件降级成一行文字，不报错也不执行任何东西。让模型自由写 HTML 等于把注入面开到最大，而且样式一定和现有界面不搭。

352. **校验不过就把错误原文回给模型，让它重写**。`parseSurface` 一次最多报 6 条（`MAX_ISSUES`），每条带 `path`（`components[3].children[0]`）和一句人话。这就是 A2UI 的 prompt-generate-validate 循环：模型第一遍写错是常态，重要的是它看得到错在哪、下一轮能改对。校验在工具的 `validate` 里跑一次、`execute` 里再跑一次 —— 后者是给「别的代码直接调 execute」准备的安全带，不是重复劳动。

353. **孤儿组件必须报错，不能默默不画**。组件表是扁平的邻接表，引用写错一个 id 的后果是「那个块消失了」—— 界面上看不出任何异常，用户只会觉得「它漏了一块」。同理，`root` 不存在、容器缺 `children`、非容器带了 `children`，都要报。

354. **按钮的动作不经过模型**。`action` 只有两种：`ask`（把 `text` 填进输入框并发送，等于替用户敲了一句话）和 `canvas`（本地直接执行，目前 `undo` / `select`）。本地执行的意义是「点一下就把活干了」：撤销、选中几个元素这种事，走模型一轮要几秒钟、还要花 token，而且模型可能理解偏。`canvas` 动作只碰 store 上的撤销和选中 —— 不新建、不删除，所以不需要二次确认。

355. **工具的 `data` 包一层 `{ surface }`，对话层要拆包再校验**。真机上这里踩过：`pump` 把 `event.result.data` 整个喂给 `parseSurface`，而它是 `{ surface: {…} }`，校验看到 `components` 不是数组 → 整张卡被丢掉，界面上只剩一句「画了一张卡片…」。所以是 `(data as {surface?: unknown})?.surface ?? data`，两种形状都认。**工具的返回值和它要展示的东西不一定同构**，中间这层得显式写出来。

356. **计划卡用同一套 surface，不另写一套 UI**。`planSurface(steps)` 每步一行：`·` 待办 / `▸` 正在做 / `✓` 完成（绿）/ `—` 跳过 / `✕` 失败（橙）。以前计划是 `<ol className="plan">` 硬编码的列表，现在换成组件树 —— 换布局不用动对话组件，而且和卡片共用样式。

357. **`render_surface` 的描述里必须写「不会改动画布上的元素」**。它和 `search_elements` / `review_canvas` 一样是只读工具，模型要能一眼看出「画卡」和「改画布」是两回事。这条不是文案偏好：`src/agent/tools/index.test.ts` 会断言每个工具的描述里出现「元素」，写漏了测试直接红。

358. 新增 25 条测试：`validate.test.ts` 12 条（合法卡、按钮/引用/kv、超限、重复 id、未知组件、幽灵引用、孤儿、嵌套太深、root 缺失、text 空/超长、button 无 action、action 非法、错误最多 6 条）、`plan-surface.test.ts` 4 条、`render-surface.test.ts` 5 条（含「绕过 validate 也挡得住」）、`surface-action.test.ts` 4 条。全量 **1683 passed / 71 files**，`tsc` 干净。

359. 真机记录（5179，Mock）：发「画布体检一下，给我一张卡片」→ 一张卡出现，三行结论 + 三个按钮；点「选中这几处」→ 画布选中 1 个元素、聊天里多一行「选中了 1 个元素。」；点「撤销一步」→「没有可撤销的了。」（当时确实没有）；点「让它一起改掉」→ 用户消息「按刚才这几条把画布修一下…」被发出去，等于替用户敲了一句。切到「先确认」再画流程图，计划卡每步出现 `✓`。

---

## v2.57（360–362）拐角朝哪边弯，看的是「往终点去的方向」

需求原话：「还是有问题，在指向上方的时候线段会乱」。截图里那条线从菱形左边出去、往左上、进上面框的**下边**，拐角处多出一个朝下的小钩子。

360. **圆角的弯曲方向由终点决定，不是由「那条边朝外是哪边」决定**。`sidePath` 原先用 `toSide === 'top' ? -1 : 1` 定弧的方向 —— 那是边的外法线。往**下边**进是从下往上走，法线却朝下，于是圆角先朝下扎 `ELBOW_RADIUS` 再折回来，屏幕上就是一个钩子。现在两处都改成 `y2 >= y1 ? 1 : -1` / `x2 >= x1 ? 1 : -1`。凡是「从下方进入下边」「从右边进入右边」这种走行方向与法线相反的组合，以前都会画错。

361. **圆角半径还要被两段可用长度夹住**：`r = Math.min(ELBOW_RADIUS, |dx|, |dy|)`，`r < 1` 就退化成尖角。只按常量走，两条边挨得近时圆弧会拱出去，也是一个「乱」。

362. 新增 4 条测试（`connector-path.test.ts` 的「一横一竖的拐角要朝着终点弯」）：往上进下边 `M 310 310 L 228 310 Q 218 310 218 300 L 218 205`、往左进右边、往下进上边的正常情形不变、边挨得近时半径收缩。全量 **1687 passed / 71 files**。

---

## v2.58（363–368）锚点落在形状上，不是落在外框上

需求原话：「还是有问题，箭头还是出去了」。截图里箭头尖端悬在一个椭圆下沿以外几十像素的空白处 —— 贴着包围盒的下边，而椭圆的下沿在那条线往上几十像素。

363. **锚点必须落在**真实轮廓**上**。`spreadPoint(bounds, side, index, count)` 只会算包围盒：上边的中点、上边偏左 30%。这对矩形成立，对椭圆、菱形、三角形就不成立 —— 包围盒上边偏左的那个点在形状外面，线走到那儿，箭头自然悬空。新增 `src/canvas/outline.ts`：`projectOntoOutline(bounds, element, point)` 从盒心朝那个点打一条射线，求它和真实轮廓的交点（椭圆 `t = 1/√((dx/a)²+(dy/b)²)`、菱形 `t = 1/(|dx|/a+|dy|/b)`、三角形/六边形走多边形求交）。`assignEndpoints` 里每个落点都过一遍。

364. **矩形不用这个函数**：`outlineKindOf` 对 rect / roundrect / cylinder 返回 `'box'`，投影是恒等 —— 圆角那几像素的误差看不出来，为它引入分段是对计算量的浪费。别为了「统一」把矩形也塞进多边形求交里。

365. **直线连线的落点也要跟着改**。折线的端点在 `assignEndpoints` 里已经收回轮廓了，直线走的是另一条路（`aimAtCenter`，按包围盒求交）—— 直线还是会在椭圆外面停住。新增 `aimAtOutline(from, element, gap)`：先 `aimAtCenter(from, bounds, 0)` 拿包围盒交点，再用 `projectOntoOutline` 收回轮廓，最后沿「盒心 → 轮廓点」的方向往外让 `ARROW_GAP`。画布和导出都换成它。

366. **多边形求交用参数式，不用「逐条边试试看」**。射线 `λ·u` 与边 `P1 + s·E` 联立，Cramer 直接解出 `λ` 与 `s`，`s ∈ [0,1]` 才算命中，取最小的正 `λ`。写成对每条边求交点再判「点在不在这条边上」，浮点误差会让射线正好穿过顶点时一条边都不算命中。

367. **退化输入原样返回，不抛**：点恰好在盒心（`t` 非有限）、零尺寸盒子、点在轮廓内部（`t >= 1`）都返回原坐标。调用方（`assignEndpoints`）不能因为一个退化元素整张画布画不出来。

368. 新增 13 条测试（`outline.test.ts` 9 条 + `aimAtOutline` 4 条）：矩形恒等、椭圆上边偏左收到轮廓上并满足椭圆方程、正上方不动、菱形收到 `|dx|/a+|dy|/b = 1` 上、菱形四个顶点不动、三角形斜边、零尺寸、内部点、`assignEndpoints` 集成（两条线落点都在椭圆上且互不重叠）、正对左顶点停在 2px 外、斜看落在轮廓上而不是包围盒角上、矩形只让空隙、起点在盒心返回 null。全量 **1700 passed / 72 files**。

真机记录（5181）：放一个椭圆和两个矩形，用「连线」连过去 —— 改动前箭头尖端悬在椭圆上沿外约 8px 的空白处，改动后尖端正落在椭圆轮廓上；菱形进线上的箭头同样贴在斜边上。

## v2.59（369–372 条）· 2026-11-28

369. **末段必须朝目标框的那一侧**：`pathH` / `pathV` 里「另一个方向差得比 8px 还少」时不画「先走到头、再横挪几像素进框」的三段线 —— 末段就成了横的，而箭头按边法线画（朝下），屏幕上看起来箭头贴在框上、线从旁边蹭过去。改成直接连一条几乎垂直（或水平）的线：斜度不到一度，肉眼看不出来，末段和箭头方向一致。用户报的「箭头出了去」有一半是它。

370. **端点分散是末段跑偏的来源**：同一条边挂多条线时 `spreadPoint` 会把末点沿边推开 3~5px，这正好落进上面那个 8px 的缝里。所以 369 不是边角情况，是流程图里最常见的形态（两条线进同一个框的同一条边）。

371. **同一点出现两次也要消掉**：`M 200 200 L 200 258 L 200 258` 这种重复点是同一个分支的产物，改成直线后自然消失。渲染上没有差别，但导出成 SVG 之后别的渲染器会画出个毛刺。

372. 测试：把「最后一段沿着边的法线」那条改成断言两点一线 `M 200 100 L 200 198`，另加「只差几个像素时直接斜过去」`M 200 100 L 205 198` 一条。全量 **1701 passed / 72 files**。真机记录（5182，Mock 流程图 5 条线）：每条线的末段方向与箭头方向全部一致（`mismatch: []`），路径从 `M 200 200 L 200 258 L 200 258` 变成 `M 200 200 L 200 258`。

## v2.60（373–376 条）· 2026-12-01

373. **默认形状就是最省事的那个**：连线默认直线。不要把「模型写了一个参数」当成用户的意图 —— 它写 `routing: 'orthogonal'` 只是照着技能文档抄的，屏幕上多一个折角是用户没要的。

374. **参数字段保留、语义作废**：`connect_elements` 仍然接受 `routing`（旧调用、旧测试、别的模型的肌肉记忆都还在写），但执行时一律落 `straight`。删字段会让旧 prompt 直接报错，那比忽略它更伤。

375. **老数据也在加载时改直**（同日追加）：既然画布已经没有折线入口，留着老值只会让「AI 画的线」和「手动画的线」长得不一样 —— 而这正是用户报的问题。`normalizeDoc` 里把 `routing !== 'straight'` 的连线统一改成 `straight`，只动 `routing`、不动几何（端点本来就在边上，变直不会把线穿回框里）。导入、同步、老项目打开都走同一条路。

376. **文案三处要一起改**：技能提示（`skills.ts`）、工具 description、Mock 样例。任何一处还写着「流程图用直角折线」，模型就会照着画 —— 参数被忽略后它还会困惑「为什么画出来是直的」。本轮同步改了 flowchart / mindmap / org / er 四份技能里提到折线的句子。测试：`connect-elements.test.ts` 的「带上 label 和 routing」改成断言 `routing === 'straight'`。全量 **1786 passed / 80 files**。

377. **AI 建的线和手动画的线必须是同一份数据**：`connect_elements` 不再写 `routing`（留给 store 默认）、默认箭头（`end`）也不写 `style`，端点的 `anchor` 不再由创建方猜（App 手动连也不写 `anchor` 了）—— 进出边是渲染时按几何现算的。回归测试 `connect-elements.test.ts` 里有一条「AI 连的线和手动画的线，存下来的形状一模一样」：两边去掉 id 之后 deep-equal。

378. **同一个东西有两种样子，用户就会问「为什么不一样」**：这条不只是审美。用户看不到 `routing`，只看到「AI 画的拐弯、我画的直」—— 数据形状的分叉最终都会变成界面上的不一致。要么两边都写，要么两边都不写。

379. 测试：`store.test.ts` 新增「orthogonal / elbow / curve 打开就变 straight」与「已经是直线的一个字段都不动」；`connect-elements.test.ts` 新增形状对齐用例。

380. **「这一帧的盒子」只有一个来源**：`lookupForRender(id)` 在拖动中返回 `drag.group` 的起点加位移、在改大小时返回 `resize.box`，其余时候返回 store 里的元素。端点位置、进出边、直线求交（`aimAtOutline`）全都从它拿坐标 —— 只要有一处还读 store 里的旧盒子，就会得到「拖动中按旧位置画、松手按新位置画」的两套几何，用户看到的是线在拖动时离开框、一松手又弹回去。

381. **拖动中的两套坐标是同一个 bug 的两个出口**：先修了「端点跟着预览盒子走」（v2.55），又漏了「求交还读 store」；症状从「线不跟手」变成「线跟手但和框脱开」。凡是新加一处读元素坐标的地方，都问一遍：拖动/改大小时它该读哪一份？

## v2.61（382–386 条）· 2026-12-13

382. **体检只报「图形」孤立**：便签是贴在旁边的说明、标题是标签，0 度对它们都正常。之前按「图形 + 便签」两组报，一张带便签的图一打开就挂一条「1 个便签没有连任何线」——用户第一眼看到的是提示条，不是自己画的图。`stats.isolatedCount` 跟着只算 `shape`，结论和数字不能各说各话。测试：`analysis.test.ts` 两条、`review-canvas.test.ts` 两条、`builder.test.ts` 两条都改成了新契约。

383. **连线标签不是「内容」**：分支词（「是」「否」「失败」）在同一张图里天然重复，而且重复是对的。把它们算进 `findDuplicates` 会让每条带两个「是」的流程图都报 warn（实测用户第一张图就被报了）。过滤规则：`el.type === 'connector'` 直接跳过。

384. **提示不能占文档流**：体检条先是从绝对定位改成文档流（为了不遮挡），结果它一出现 `.cv-viewport` 就从 525px 变 589px —— 正在画的图整体跳 64px。正确做法是「绝对定位 + 右上角 + max-width」：不占位、不跳动，遮挡面积也小（实测 338px 宽，右上角一条）。规则：任何挂在画布上方的提示，都不许改变画布的高度。

385. **窄屏要有断点**：全仓库一条 `@media` 都没有时，1024px 画布只剩 456px、720px 只剩 152px（侧栏固定 360px）。三档：≤1180 侧栏 360→320、项目栏 208→184；≤980 侧栏改 `position:absolute` 抽屉（画布拿回整宽，720px 时 552px）且**默认收起**（窄屏上它盖住画布，开着等于看不见画布）；≤760 字号收紧、提示只留一行。

386. **控件只在有用的对象上出现**：连线选中时渲染 6 个文字颜色和 `B`，点了因为 `applyTextStyle` 只对连线放行 `fontSize` 而毫无反应 —— 这比不显示更坏（用户以为坏了）。颜色/加粗收进 `textTargets.length > 0`；连线只留字号与箭头。同时 `.tsb-label` 补 `white-space: nowrap`（窄侧栏里「文字」被压成两行，实测 13px 宽）。

387. 测试与真机：全量 **1801 passed / 82 files**，`tsc` 干净，`npm run build` 通过。CDP 实测 1440 工具栏 47px 一行、1422 也 47px（改前 85px）；1024 画布 520px、720 画布 552px；体检条插入前后 `.cv-viewport` 高度都是 736px。

## v2.62（388–389 条）· 2026-12-13

388. **画布元素不能盖住悬浮 UI**：`.cv-viewport` 建独立层叠上下文（`isolation: isolate; z-index: 0`），元素的 `el.z`（0–几百）只在这个上下文里比较；悬浮 UI（体检条 `.cv-health`）用 `z-index: 20`，配 `#fff` 不透明底色。理由：`el.z` 是用户可填的任意值，之前能填到 9999 把体检条压住（评审实测：便签把体检条整个盖住，点击被便签吃掉）。改后 `elementFromPoint` 在条中心返回条本身（`tmp/zfix2.png`）。

389. **e2e 脚本不写死个人路径**：playwright 按 `PLAYWRIGHT_PATH` → `require('playwright')` → 从脚本上级目录 / `cwd` / `NODE_PATH` 用 `require.resolve(pkg, { paths })` 找；`make-video` 的 ffmpeg 按 `FFMPEG` → `where ffmpeg` → 常见安装位置找，片尾用例数从 `docs/PROJECT.md` 正则读。理由：作业要能被别人 clone 后跑通，`D:/Users/36362/...` 只在这台机器有效；片尾写死的「1716」也会和真实用例数脱节（现在读出来是 1801）。

## v2.63（390–392 条）· 2026-12-13


390. **长等待要有读数**：真实模型首响 40–80 秒，界面停在「运行中 · thinking」时，用户分不清是在想还是卡死。状态栏加「已等待 12s」：`src/ui/wait-timer.ts` 只做格式化（`0s` / `59s` / `1m 05s`，负数按 0，防时钟回拨显示负数），`WaitTimer` 每秒刷新一次并在卸载时清 interval。实测用慢速网关（3 秒首增量）跑一轮：`已等待 1s → 2s → 3s → 完成`。读数不写进 `aria-live`（每秒念一遍会把读屏器卡死）。

391. 端到端脚本里「体检卡片有内容」的断言原来只认 `没查|没有连|问题|干净` 四个词；体检改成受控卡片后文案是「画布体检 / 2 处写着一样的内容」，断言跟着放宽到「画布体检|处」。断言是脚本对交付物的假设，交付物变了解释方式就得跟着变，否则工具会一直报假红。

392. **验收截图要等浮层动画结束**：体检条有 160ms 淡入（`cv-health-in` `opacity: 0 → 1`），截图落在动画中途时半透明的条会透出底下的便签，看图的人会以为是层叠 bug（评审就报了这一次）。`e2e/demo.mjs` 的 `shot()` 统一先 `settleOverlays()`：等 `.cv-health` 的 `computed opacity === '1'` 再截，超时 3s 兜底。同理，以后加任何入场动画的浮层都要进这个等待。
