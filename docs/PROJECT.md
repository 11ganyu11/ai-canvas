# 智能画布 · 支持 AI Agent 协作

一个画布产品：你说话，Agent 动手改画布；它改了什么你看得见，改错了你按一下撤销。

**技术栈**：TypeScript + React 19 + Vite 5 + Fabric-free 的纯 DOM/SVG 渲染层。
**Agent**：自建 `AgentRuntime` 抽象，可插拔真实大模型（OpenAI 兼容协议）与本地 Mock。
**测试**：1282 个用例 / 44 个文件，全绿。
**仓库**：<https://github.com/11ganyu11/ai-canvas>

---

## 目录

1. [快速开始](#1-快速开始)
2. [系统架构](#2-系统架构)
3. [Agent 架构](#3-agent-架构)
4. [工具协议](#4-工具协议)
5. [上下文策略](#5-上下文策略)
6. [安全边界](#6-安全边界)
7. [画布数据模型](#7-画布数据模型)
8. [工程质量](#8-工程质量)
9. [已知限制](#9-已知限制)

---

## 1. 快速开始

```bash
git clone https://github.com/11ganyu11/ai-canvas.git
cd ai-canvas
npm install
npm run verify     # 应该看到 Tests 1282 passed (42)
npm run dev        # 打开 http://localhost:5173/
```

**不配任何东西就能跑** —— 默认走本地 Mock Agent，它是写死的剧本，不联网、不需要 key。
想接真实大模型：界面上点「模型：本地 Mock → 设置」，选「真实模型」，填 API Key 和模型名。

### 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 起开发服务器（5173） |
| `npm run verify` | `tsc --noEmit` + 全部测试，**推代码前必跑** |
| `npm run typecheck` | 只做类型检查 |
| `npm test` | 只跑测试 |
| `npm run build` | 生产构建 |

### 怎么用

- **画布**：工具栏左边是**鼠标模式**（选择 / 平移 / 连线，快捷键 `V` / `H` / `C`），右边是**新建元素**（文本 / 便签 / 圆角矩形 / 矩形 / 椭圆 / 菱形 / 三角形 / 六边形 / 圆柱，`T` / `N` / `U` / `R` / `O` / `D` / `Y` / `X` / `I`）。选一个放置模式，在画布上点一下就把元素放在**你指的那一点**，放完自动切回选择；**连线是两拍**：点起点、再点终点，两端各自从朝着对方那条边出去；`Esc` 随时取消。
- **选择与编辑**：点元素选中；**拖空白处是框选**（碰到就选，Shift 是加选），点一下空白则是取消选中；想平移画布请切到「平移」模式（`H`）——**选择模式下拖空白不会挪动画布**。选中一个元素时四角四边会出现**八个控制点**，拖动改大小（`Shift` 锁比例，最小 20px）；**文本框里的字多了会自己长高**，用控制点手动改过一次之后就交给你了。
- **画布操作**：拖动移动、滚轮缩放、双击元素改字、双击空白处就地放一张便签、Shift 点击多选。
- **右键菜单**：元素上右键出菜单 —— 编辑文字 / 从这里连线 / 复制一份 / 移到最上层 / 移到最下层 / 删除 / 全选 / 撤销。**点在没选中的元素上是「只选它」**（不然接下来点删除删掉的是别的东西），**点在已选中的元素上则保留整批**（选了五个就是想把五个一起删）。画布空白处右键同样有菜单，只是和元素相关的那几项是灰的。变灰的项不藏起来，下面直接写着为什么点不了。右键菜单贴着画布边缘会自己往回收，不会露到画布外面。`Esc`、点别处、滚轮缩放都会把它收掉。
- **对齐吸附**：拖元素时，只要离别的元素的边或中线不到 6 个屏幕像素，就自动吸过去，并画出一条浅蓝参考线告诉你「和谁对齐了」。吸附只在拖动过程中生效，松手落一次 patch —— 拖动期间不写 store，撤销栈不会被灌满。
- **撤销和重做**：工具栏左边一对按钮，`Ctrl+Z` 撤销、`Ctrl+Shift+Z`（或 `Ctrl+Y`）重做。任何新改动都会清空重做栈 —— 撤销之后又画了个新框，那条老路就走不回去了。
- **键盘**：`Delete` / `Backspace` 删掉选中的东西，`Ctrl+A` 全选，`V/H/C/T/N/R/O/D` 切工具，`Esc` 关菜单 / 放掉连线起点 / 回到选择。输入框里打字时这些都不拦。
- **连线的方向**：- **连线的方向**：选中一条线，画布左下角出来一个「→ 单箭头 / ↔ 双箭头 / — 无箭头」的按钮，点一下换一种。流程图、数据流这种有先后的必须有箭头；组织结构图、分类归属、思维导图分支就用无箭头 —— 只表示「有关系」，不表示「流向」。Agent 画图时也按这个分：`connect_elements` 和 `create_elements` 都接受 `arrow` 参数（省略 = 单箭头）。
- **连线的形状**：选中连线时，样式条上除了方向还能看到走线方式 —— 流程图用直角折线（`orthogonal`）、思维导图和组织结构图用**圆角折线**（`elbow`，先横出去、再竖着走到孩子那行、最后横着进孩子）、纯关系用直线。曲线（`curve`）留给需要「柔和一点」的少数场合：一父多子时它会从父节点甩出一把细长弧线，远看像蜘蛛腿。
- **思维导图的分层**：中心下面必须先有一层归类节点（「成员」「任务」这类词），具体的人或条目不直接连中心 —— 中心到「成员」一条线，「成员」到三个人三条线，每个成员到自己那三件事又是三条线。这条写进了 `mindmap` 技能，模型会照着搭；同一条边上的多条连线会自动沿边分散，不会从同一个点挤成一束出去。
- **执行过程自动收起**：一轮 Agent 干活时，过程卡先摊开给你看它走到哪一步（跑着的亮蓝、成了的绿、等你确认的黄在闪）；**跑完自动收成一行**「已完成 · 2 步 · 改动 16 处 ›」，点开才是完整轨迹 + 每张工具卡，再点收起。有步失败时那一行会变红并写出「1 步失败」—— 收起来不等于把失败藏掉。没调工具的回复不会出现问号（没什么可解释的）。
- **收起对话栏**：对话标题右边有个 `×`，收起之后画布占满窗口，右下角留一颗「对话」按钮随时叫回来。收起只是藏起来，聊天记录和正在跑的流都不会丢。
- **文字样式**：选中文本 / 便签 / 图形之后，画布左下角出现一条样式条 —— 字号加减（10–72，每档 2）、六种颜色、加粗。选中几个就一起改，撤销时也是一步退回去。
- **对话**：右下角输入框说人话。「画一张用户登录流程图，要有失败分支」「把画布上的元素排整齐」「把标题和进入首页连起来」「这张画布有什么问题」。
- **安全**：「设置」里可切「自动执行 / 先确认」——选「先确认」后，删除这类高风险操作会先弹卡片让你批准或拒绝；工具栏「撤销」回到上一步。
- **看懂 Agent 干了什么**：每条回复右下角有个 **?**，展开能看到这一轮用了哪个模型、什么执行方式、调了几次工具、改了几条记录、影响了几个元素。Agent 气泡里的 `**粗体**` 和 `` `代码` `` 会正常渲染，不是一串星号。
- **操作日志**：连着同一个来源的改动会合成一段，点一下展开才看每条明细（用了哪个工具、改了什么、几点改的）。中间插了别人的操作就自动断开成两段。
- **持久化**：改动 300ms 后自动存到 IndexedDB，**画布和操作日志都会存**，刷新页面还在（日志里的工具名也在，不会变成无主记录）。标题栏「重置画布」清掉本地存档——它是两拍确认，第一下变红问一次。
- **署名**：标题栏左上角写着「你是谁：我」，点一下能改名（最多 12 个字，存在本地）。多人轮流用同一台机器、或者只是想分清「哪些是我改的」，改个名就够了 —— **日志表头和「总结历史」都按署名分组**，Agent 的改动永远标 `Agent`、撤销标 `系统`。改名只影响之后写的记录，已经写下的署名不动。

---

## 2. 系统架构

### 2.1 分层

```
┌─────────────────────────────────────────────────────────────┐
│  渲染层  src/ui/                                             │
│  React 组件 · 世界坐标 → 屏幕坐标 · 事件处理 · 对话面板         │
└───────────────┬─────────────────────────┬───────────────────┘
                │ 读快照 / 调命令           │ 消费 AgentEvent
┌───────────────▼───────────────┐ ┌───────▼───────────────────┐
│  画布状态  src/canvas/         │ │  Agent 会话 src/agent/     │
│  CanvasStore · 撤销栈 · 日志   │ │  session.ts 状态机         │
│  视口 · 放置 · 连线路径        │ │  runtime/ 模型适配器        │
│  持久化 IndexedDB             │ │  tools/ 工具注册表          │
└───────────────┬───────────────┘ │  context/ 上下文构建        │
                │                 │  analysis.ts 体检           │
                │                 └───────┬───────────────────┘
                │  接口（只读 + 命令）      │
┌───────────────▼─────────────────────────▼───────────────────┐
│  契约层  src/types/canvas.ts · src/agent/protocol.ts          │
│  纯类型 + 纯函数，没有任何状态、没有 DOM、没有网络              │
└──────────────────────────────────────────────────────────────┘
```

### 2.2 依赖方向（严格单向）

```
ui  ──→  canvas ──┐
 │                ├──→  types/canvas.ts
 └──→  agent  ────┘
        │
        └──→  agent/protocol.ts  ──→  types/canvas.ts
                │
                └──→  agent/analysis.ts  ──→  types/canvas.ts
```

**契约层不认识上面任何一层。** 它只导出类型和纯函数，所以能在 Node 里被直接测试 —— 这就是为什么 `src/types/canvas.contract.test.ts` 能拿一份 JSON 夹具当输入、断言输出 JSON。

反向依赖一处都没有，靠 `verbatimModuleSyntax` + 单向 import 纪律保证。**谁打破它，谁就要在 Review 里解释。**

### 2.3 各层职责

| 层 | 文件 | 职责 | 不负责 |
| --- | --- | --- | --- |
| 契约 | `src/types/canvas.ts` | 元素结构、几何工具、Patch、Store 接口 | 任何状态 |
| 契约 | `src/agent/protocol.ts` | 工具定义、事件、消息、上下文结构 | 任何 IO |
| 画布 | `src/canvas/store.ts` | 唯一能改画布的地方；撤销栈 + 操作日志 | 渲染 |
| 画布 | `src/canvas/persistence.ts` | IndexedDB 读写、校验、自动保存 | 业务判断 |
| 画布 | `src/canvas/viewport.ts` | 世界 ↔ 屏幕坐标换算 | 状态 |
| 画布 | `src/canvas/connector-path.ts` | 连线的 SVG path 与标签位置 | 状态 |
| 画布 | `src/canvas/placement.ts` | 新元素放哪（不和已有的重叠） | 状态 |
| 画布 | `src/canvas/marquee.ts` | 框选：哪个矩形套住了哪些元素 | 状态 |
| 画布 | `src/canvas/resize.ts` | 拖控制点之后的新包围盒 | 状态 |
| 画布 | `src/canvas/text-fit.ts` | 文本框该长多高才装得下字 | 状态 |
| 画布 | `src/canvas/element-ops.ts` | 复制一份的入参、上移/下移的 z 值 | 状态 |
| UI | `src/ui/context-menu.ts` | 右键菜单有哪些项、点了之后选中怎么变 | 状态 |
| Agent | `src/agent/session.ts` | 一轮对话的状态机、审批门、事件流 | 网络、工具实现 |
| Agent | `src/agent/runtime/*.ts` | 模型适配器（`AgentRuntime`） | 工具、画布 |
| Agent | `src/agent/tools/*.ts` | 8 个工具，各自校验 + 执行 | 状态（调 store） |
| Agent | `src/agent/context/builder.ts` | 把画布压成模型看得懂的上下文 | 调模型 |
| Agent | `src/agent/context/retriever.ts` | 关键词检索 | 状态 |
| Agent | `src/agent/analysis.ts` | 纯函数体检（孤立/重复/重叠/对齐） | 状态 |
| Agent | `src/agent/skills.ts` | 8 份「做法」，按用户说了什么挑一两份进提示词 | 状态 |
| UI | `src/ui/*.tsx` | 渲染与交互 | 业务规则 |

**一条硬规矩：UI 组件里没有任何业务规则。** 校验在工具层和 store 层，坐标换算在 `viewport.ts`，连线怎么走在 `connector-path.ts`。组件只负责「把状态画出来」和「把用户动作翻译成 store 调用」。

---

## 3. Agent 架构

### 3.1 Runtime 抽象 —— 换模型不改业务代码

```ts
interface AgentRuntime {
  readonly id: string;
  readonly kind: 'real' | 'mock';
  readonly displayName: string;
  readonly capabilities: { streaming: boolean; toolCalling: boolean };
  run(input: AgentRunInput): AsyncIterable<AgentEvent>;
}
```

**一个 `AsyncIterable<AgentEvent>`，就是全部约定。** 会话层不认识 HTTP、SSE、tool_calls 字段，它只认事件。

现在有两个实现：

| 实现 | 文件 | 用途 |
| --- | --- | --- |
| `createMockRuntime()` | `src/agent/runtime/mock.ts` | 本地开发、测试、无网兜底。按规则匹配剧本，**不是**假接口。 |
| `createOpenAIRuntime(config)` | `src/agent/runtime/openai.ts` | 真模型。OpenAI 兼容协议，SSE 流式，工具调用分片累加。 |

加上 `createSwitchableRuntime(getConfig)` 这层转发，界面上的「本地 Mock / 真实模型」开关切的是它，**不重建会话**（重建会丢对话历史）。

真实模型的完整链路：

```
用户说话
  → AgentSession 组装 AgentRunInput（消息历史 + CanvasContext + 工具清单）
  → runtime.run() 发起 POST /llm/chat/completions（Vite 代理转发，见 §6.5）
  → SSE 流：text_delta 逐块吐字，tool_calls 按 index 分片累加
  → 事件流回到 session
  → session 依次 invokeCall() 执行工具
  → 工具结果回灌进消息历史
  → 下一轮请求……直到模型不再调工具，或到步数上限（默认 12）
```

### 3.2 事件流

```ts
type AgentEvent =
  | { type: 'status'; status: 'thinking' | 'calling' | 'writing' }
  | { type: 'text_delta'; text: string }
  | { type: 'plan'; steps: PlanStep[] }
  | { type: 'tool_call'; call: ToolCall; view: ToolCallView }
  | { type: 'pending_approval'; action: PendingAction }
  | { type: 'approval_resolved'; decision: ApprovalDecision }
  | { type: 'tool_result'; callId: string; result: ToolResult<unknown> }
  | { type: 'message'; message: AgentMessage }
  | { type: 'error'; error: AgentError }
  | { type: 'done'; reason: 'complete' | 'aborted' | 'max_steps' | 'awaiting_approval' };
```

**`done` 的 reason 里没有 `error`** —— 出错是 `error` 事件 + `done: 'aborted'`。这条约束有实际后果：真实 Runtime **不能靠抛异常报错**，因为 session 的兜底 catch 会把任何抛出压成 `TOOL_ERROR`，401（没配 key）和 429（限流）就会被糊成同一个错误。所以 `openai.ts` 里所有失败路径都是 `yield {type:'error'}` 再 `yield {type:'done', reason:'aborted'}`。

### 3.3 一轮对话的状态机

```
用户消息
   │
   ▼
┌──────────────────┐
│ 组装上下文         │  ContextBuilder.build()
│  + 工具清单        │  registry.toModelSpec()
└────────┬─────────┘
         ▼
┌──────────────────┐
│ runtime.run()    │◀──────────────┐
│ 消费事件流         │               │
└────────┬─────────┘               │
         │ tool_call                 │
         ▼                          │
   needsApproval()?                  │
    │           │                    │
   是           否                    │
    │           │                    │
    ▼           │                    │
┌─────────┐     │                    │
│ 挂起     │     │                    │
│ 等用户   │     │                    │
└────┬────┘     │                    │
  批准 │         │                    │
     ▼          ▼                    │
   ┌──────────────────┐              │
   │ 执行工具 → patch   │              │
   └────────┬─────────┘              │
            │                        │
            ▼                        │
    结果回灌消息历史 ─────────────────┘
            │
      模型不再调工具
            ▼
        done: complete
```

**「下一轮生效」**：`mode` 只在建 `RunState` 时读一次。用户在一轮跑到一半时切「先确认」，**这一轮不受影响** —— 否则「已经点了发送的那一次」行为会前后不一致。

### 3.4 系统提示词的结构

`buildSystemPrompt(context)` 拼出五段：

1. **你是谁** —— 角色，以及「只能用工具改画布，不要描述你想怎么改」。
2. **现在这张画布** —— 标题、元素数、按类型计数、内容边界、选中数量。
3. **画布上的元素** —— 带方括号的 id 清单（见 §5.3）。
4. **画布上可以提的地方** —— 体检结论，最多 3 条（见 §3.5）。
5. **怎么做事** —— 六条行为约束，包括「坐标不用你算，用 relativeTo」「工具报错照 message 改」「用纯文本说话，不要写 Markdown」。

第 3 段是**必须**的：没有 id 清单时，真模型会自己编一个 id 出来（实测编过 `title`），工具报 `UNRESOLVED_REF`，模型才靠错误消息自我纠正。把 id 给它，第一次就对了。

第 5 条「不要写 Markdown」配了 `src/ui/rich-text.ts` 兜底 —— 气泡会把 `**粗体**` 和 `` `代码` `` 渲染出来。**两件事都做，因为不能指望模型每次都听。**

### 3.5 主动发现问题

`src/agent/analysis.ts` 是**纯函数**：输入一组元素，输出一组结论。没有 store、没有 DOM、没有 LLM。

四类判定：

| 类型 | 口径 | 严重度 |
| --- | --- | --- |
| `isolated` | 图形/便签度数为 0。**标题文本不算** —— 0 度是正常的，说了只变噪音 | warn（图形）/ info（便签） |
| `duplicate` | 归一化文本相同。**空串不算** —— 「都是空的」不是重复内容 | warn |
| `overlap` | 交集占较小那个的面积 > 0.3。便签压在图形上多半是有意批注 | warn / info |
| `nearly_aligned` | 六条参考线上差点对齐（≤ 8px）。**完全对齐不算问题** | info |

结论固定顺序、每类最多 3 条 —— 同一张画布每次给的东西一样，才好对比、好写测试。

它同时喂两个地方：
- **提示词**（最多 3 条）→ 模型**不用先调工具**就知道画布有什么毛病。这才是「主动」。
- **`review_canvas` 工具** → 用户问「有什么问题」时模型调它拿完整报告。

体检用 `doc.elements` **全量**算，不受上下文预算裁剪影响 —— 裁剪只决定「列哪些元素给模型看」，体检看全貌。

---

### 3.5b 技能库 —— 让画出来的东西好看一点

系统提示词讲的是**规矩**：只能通过工具改画布、坐标不用你算、别写 Markdown。它解决不了「画得好不好看」—— 而「流程图该从上往下、判断节点只有两个出口、框里最多十来个字」是**做法**。

`src/agent/skills.ts` 把做法拆成 8 份技能，**按这次要做什么挑一两份注入**，而不是把十条规范平铺在提示词里（那样既占一千多 token，模型也只记得最后三条）。

| 技能 | 什么时候进来 | 里面讲什么 |
| --- | --- | --- |
| `flowchart` 流程图 | 说到「流程 / 审批 / 下单 / 支付 / 判断 / 分支」等，或画布上已经有连线 | 主干一条竖线、菱形只有两个出口标「是/否」、失败分支往右下、框里十来个字、层距统一 60–90、连线用 orthogonal |
| `mindmap` 思维导图 | 说到「思维导图 / 脑图 / 大纲 / 拆解」 | 中心在左、一级横向展开、最多三层、连线用 curve |
| `architecture` 架构图 | 说到「架构 / 模块 / 目录 / 分层 / 站点」 | 分层、同层顶边对齐等距、层间距大于同层水平间距 |
| `layout` 排版基础 | **只看状态**：空画布或元素超过 25 个 | 不重叠、间距取一个数一直用、同类对齐同一条边、四周留白 |
| `tidy` 整理旧画布 | 说到「整理 / 排齐 / 乱 / 重叠」，或体检有结论 | 先 `review_canvas` 再 `arrange_elements` 一次做完；孤立节点不要擅自删 |
| `revise` 改已有元素 | 说到「改一下 / 改成 / 删掉 / 重命名 / 这个 / 那个」，或有选中 | 先定位 id；说「这个」却没有选中信息时先问一句；只改要求的那一处 |
| `wording` 框里的字怎么写 | 说到「文案 / 命名 / 标题 / 写点什么」 | 动宾短语、判断节点写问题、不加句号、连线标签两字以内 |
| `bigtask` 大任务怎么分步 | 说到「完整 / 一整套 / 全部 / 详细」 | 先定骨架、分批十来个元素、每批建完看一眼 |

**最关键的一条判定规则：带关键词的技能必须真的命中关键词才进来。** 否则桌面上有两条连线，用户说一句「你好」，也会收到一整段「流程图怎么画」。只有没有关键词的技能（`layout`）才靠状态信号进。

排序是**稳定的**：分数 → `priority` → 库内顺序。同样的输入永远给同样的结果，这一轮看不出为什么进了这两份，下次还能复现。

注入位置在「怎么做事」之后、「步数快用完」之前 —— 规矩在前，做法其次，收尾最后。渲染时会写一句「照着做，做完不用汇报你用了哪一条」，防模型开始念技能名。

**摆不下的问题：技能里写死了预算口径。** 三份跟版式有关的技能都加了一条「摆之前先算一下」：流程图按「层数 × 130」估高度，思维导图按「中心点 x + 级数 × 170」估宽度，架构图按「节点数 × (节点宽 + 40)」估宽度；超过提示词里那行「用户现在看到的范围」就换排法（折成第二列、拆成两行），别硬排到底。加上这些数字之后，同一句「画一个电商网站的信息架构图」从「一列七层、底部伸出屏幕」变成「两列蛇形、全部落在可视区里」。

**镜头跟着 Agent 走（`fitBounds`）。** 技能能管住「怎么排」，管不住模型算错数。所以 `src/ui/App.tsx` 订阅 `store.onPatch`：来源是 `agent` 而且新增元素落在可视区外面时，用 `fitBounds`（`src/canvas/viewport.ts`）把视野拉过去。

两个取舍都是实测撞出来的：
- **只框「这次新增的元素」，不把原有内容并进来。** 第一版并进来，结果新图摆在原有内容下方，两块一合撑到两千多像素高，镜头一路缩到 **38%** —— 什么都没丢，但什么也看不清。
- **`maxZoom` 给 1，只缩不放。** 内容比屏幕小的时候放大到 4 倍，用户刚看过的东西会突然变形。

实测：同一句提示词，改前 7 个元素落在屏幕外（`outside: 7`），改后 `outside: 0` 且缩放停在 100%。

**实测（真模型 `deepseek-v4-flash`）**：在一张已有「用户登录流程」的画布上发「画一个用户下单到发货的完整流程图，要有判断分支」，40 秒 3 次工具调用画出 8 个图形 + 7 条连线的竖直主干，两个菱形的「否」分支都往右伸出去、标签写「是 / 否」、连线全是直角折线，并且**自动另起一块区域加了一行标题**「用户下单 → 订单完成」。没有技能时它给的是横向排布、连线从框中心出发的一团。

---

### 3.6 一轮能跑多久：步数上限

`s.steps` 数的是**这一轮执行过的工具调用次数**，每次发消息都重开一轮，所以步数每轮重置。
默认 **30 步**，可调范围 [1, 200]，界面「单轮上限」里给的是 10 / 30 / 60 / 120 四档，
存在 `localStorage['ai-canvas.steps.v1']`，改了就 `session.setMaxToolSteps(n)`（不重建会话，对话记录不丢）。

**为什么不是「思考时间」。** 模型一次 `create_elements` 就能建十几个元素，真实的步数消耗远小于元素数 ——
实测一张 12 个节点的注册流程图（含三个判断节点的失败分支）只用了 **4 步**；又让它一次画三张独立流程图
（下单支付 / 退款 / 发货，共 55 个图形元素），也没撞到 10 步的上限。这个闸门拦的是
「模型陷在循环里反复调工具」，不是「图太复杂」。

**撞到上限时会发生三件事，缺一个体验就坏掉：**

1. `finish()` **先发一句话再 `done`**（`done` 会把界面的流关掉，那句必须排在它前面）：
   「这一轮的工具调用到了步数上限（N 步），我先停一下。已经做完的都在画布上了。还有没做完的，你说一声「继续」我就接着做……」
2. 系统提示词在**只剩 3 步**时多出一节「步数快用完」，让模型先把手上的事做完、别再开新头
   （`LOW_STEP_WARNING = 3`）。`session` 早就把剩余额度传给了 runtime，是 runtime 一直没用 ——
   模型不知道自己要撞墙，就会一直开新头。
3. 「已经做好的都留在画布上」—— 截断不等于回滚，这是刻意的。

「单轮上限」和「执行方式」在界面上分成两行：前者调的是**成本**（一轮愿意让它跑多久），
后者调的是**权限**（Agent 能不能不问就改画布）。


## 4. 工具协议

### 4.1 定义一个工具

```ts
interface ToolDefinition<A, R> {
  name: string;                    // 模型看到的名字
  title: string;                   // 界面上显示的中文短名
  description: string;             // 写给模型看的说明书
  parameters: JsonSchema;          // 入参 schema，直接转成 OpenAI 的 tool 定义
  risk: 'low' | 'medium' | 'high';
  requiresConfirmation: boolean;
  validate(args: unknown): ValidationResult<A>;
  execute(args: A, ctx: ToolContext): Promise<ToolResult<R>>;
}
```

**协议统一在三个地方**：工具名、入参 schema、执行结果。加工具**不需要改对话组件** —— 组件遍历 `registry.list()` 渲染，`registry.toModelSpec()` 生成模型看到的定义。这是「不硬编码在对话组件里」的兑现方式。

### 4.2 八个工具

| 工具 | 干什么 | risk | 二次确认 |
| --- | --- | --- | --- |
| `search_elements` | 按关键词/语义找元素 | low | 否 |
| `review_canvas` | 体检：孤立、重复、重叠、差一点对齐 | low | 否 |
| `summarize_history` | 读操作日志，拿到「谁什么时候改了什么」 | low | 否 |
| `create_elements` | 批量新建（可带 `relativeTo` 相对摆放） | medium | 否 |
| `update_elements` | 改位置/尺寸/文字/样式 | medium | 否 |
| `connect_elements` | 把**已有**元素连起来 | low | 否 |
| `arrange_elements` | 对齐 / 分布 / 网格排列 | low | 否 |
| `delete_elements` | 删除（会级联删掉挂在它上面的连线） | **high** | **是** |

排序即使用顺序：先看、再建、再改、后连、再整、最后删。

**三个只读工具故意不参与撤销栈** —— 它们返回的 `patch` 恒为 `null`。给只看不写的东西弹确认框，只会训练用户闭眼点同意。

### 4.3 校验分两层，两层都要有

| 层 | 谁做 | 查什么 | 举例 |
| --- | --- | --- | --- |
| **业务校验** | 工具层的 `validate()` | 模型容易搞错的事 | 文本非空、数量 ≤ 50、坐标在 ±100000 内、颜色写在 `style` 里而不是顶层 |
| **结构校验** | `CanvasStore` | 数据自身的一致性 | id 不重复、`ref` 能解析、类型合法、数值有限 |

**两层都要，因为它们的失效方式不同。** 只有业务校验：模型发一个重复 id 就把 store 搞出两个同 id 元素。只有结构校验：模型给一个空字符串文本，store 不觉得有问题，画布上就多一个看不见的元素。

异常**不许冒泡到界面**：`execute()` 里的任何抛出都被 `failFromError()` 翻成 `ToolResult` 的错误分支。

### 4.4 错误码

```ts
type ToolErrorCode =
  | 'VALIDATION_FAILED' | 'ELEMENT_NOT_FOUND' | 'DUPLICATE_ID'
  | 'UNRESOLVED_REF'  | 'CYCLE_DETECTED'   | 'OUT_OF_BOUNDS'
  | 'EMPTY_TEXT'      | 'LIMIT_EXCEEDED'   | 'TOOL_NOT_FOUND'
  | 'ABORTED'         | 'INTERNAL';
```

**错误信息不是错误码，是给模型的修正指令。** 这是工具层花最多力气的地方：

| 模型发来的 | 工具回的 |
| --- | --- |
| patch 顶层写了 `color` | `patch 里没有「color」这个字段 —— 样式要写在 style 里。你大概想写：style: { color: "#1f2937" }。` |
| 给连线改 `text` | `c1 是连线，连线没有 text。连线上想显示文字请用 label。` |
| 给形状改 `label` | `s1 是形状，形状没有 label。形状上的文字请用 text。` |
| 同一个元素在一批里出现两次 | `updates[1].id：s1 在这一批里出现了两次。把两处改动合并进同一个 patch，否则后一次会盖掉前一次。` |
| 把连线连到另一条连线上 | `c1 是连线。连线不能连到连线上 —— 只能连到形状、便签或文本。` |
| 不认识的 kind | `kinds[0]：「乱七八糟」不是能识别的类别。可用的是 isolated、duplicate、overlap、nearly_aligned。**不认识的类别不会被忽略** —— 忽略了你会以为画布没问题，其实只是筛错了。` |

**`connect_elements` 存在的唯一理由**就是接住「连线连到连线上」这个错：数据层对它是**完全静默**的（`endpointPoint()` 碰到连线目标返回 `(0,0)`，画布左上角冒出一条鬼影线，不报任何错）。

**不认识的字段一律报错，绝不静默忽略。** 静默忽略等于骗模型说改成功了 —— 它会以为改好了，然后向你汇报一个不存在的结果。

### 4.5 工具结果里有什么

```ts
type ToolResult<R> =
  | { ok: true;  data: R; patch: CanvasPatch;  message: string; durationMs?: number }
  | { ok: false; error: ToolError; patch: null; message: string; durationMs?: number };
```

- `data` —— 结构化结果，给模型进一步推理用。
- `patch` —— 这次改动的**可逆记录**。只读工具是 `null`。
- `message` —— 一句人话，同时给界面和模型。**级联删除必须在这里说出来**：`删掉了 1 个元素：s2「凭证有效？」；连带删掉了 2 条挂在它们上面的连线：c1「」、c2「是」。` —— 用户不知道这件事。

---

## 5. 上下文策略

### 5.1 模型看什么：`CanvasContext`

```ts
interface CanvasContext {
  summary: CanvasSummary;        // 概览：计数、边界、文本摘要、是否截断
  selected: SelectedElements;    // 选中的元素 + 它们之间的连线
  nearby: NearbyElements;        // 附近的元素 + 距离 + 关系
  tree: ElementTree;             // 连线构成的层级树
  budget: ContextBudget;         // 这一轮怎么裁的、裁掉了多少
  analysis?: AnalysisReport;     // 体检结论（§3.5）
}
```

每一个都是**结构化的、可测的**。`ContextBuilder` 只依赖 `CanvasStoreApi` 接口，不依赖具体实现 —— 所以它可以在测试里跑一个内存 store。

### 5.2 五档裁剪

画布可能有几千个元素，模型一次看不了那么多。按优先级装桶，装到预算为止：

```
selected → connected → viewport → keyword → rest
（选中）  （相连）    （视口内） （关键词命中）（其余）
```

`ContextBudget` 记录这一轮的实际决策：

```ts
interface ContextBudget {
  maxElements: number; maxChars: number;
  usedElements: number; usedChars: number;
  droppedElements: number;
  strategy: Array<'selected' | 'connected' | 'viewport' | 'keyword' | 'rest'>;
}
```

**为什么把「怎么裁的」也回灌给模型**：截断是静默的灾难。模型看不见某个元素，就会得出「画布上只有 5 个元素」这种结论，然后跟你说「已经全部排好了」。所以截断时提示词里会写明：

> ⚠️ 内容不完整：这里只列了 N 个元素，还有 M 个没列出来。

### 5.3 关键词检索

`src/agent/context/retriever.ts`：**中文按二元组切**。

没有词典就永远不会「切错词」——「把开始那个框删掉」切出 `开始`、`那个`、`删掉`……能命中 `开始`。分词器要么得装词典、要么得跑模型，二元组不需要任何东西，而且对中文**恰好够用**。

打分：文字命中 +3（连线的「文字」是 `label` 不是 `text`）、id 命中 +2、类型名命中 +1；全部词都命中再加 2。**同分按 id 排序** —— 不定序会让「同样的提问每次给模型的东西不一样」，缓存全失效、问题没法复现。

`ElementRetriever` 是接口，`kind: 'keyword' | 'semantic' | 'hybrid'`。工具和上下文构建都只依赖接口，**将来换语义检索，调用方一行都不用改**。

### 5.4 元素清单

模型能引用元素的前提是它**知道 id**。提示词里的清单长这样：

```
## 画布上的元素
引用已有元素时，用下面方括号里的 id（[s1] 就是 s1）。不要自己编 id 或者名字 ——
编出来的找不到，那一次工具调用会整个失败。

- [t1] 文本「用户登录流程」位置 80,40 尺寸 320×40
- [s1] 形状 矩形「开始」位置 120,140 尺寸 160×60 连着 1 条线
  - [c1] 连线「是」
    - [s2] 形状 菱形「凭证有效？」位置 120,260 尺寸 160×80 连着 2 条线
      - [c2] 连线「」
        - [s3] 形状 矩形「进入首页」位置 120,400 尺寸 160×60 连着 1 条线
- [n1] 便签「连续失败 3 次锁定账号 15 分钟」位置 400,260 尺寸 200×120
```

**缩进表达层级**（连线树），连线不写 bounding box（它的位置由两端算出来，写出来只会让人困惑）。树里已列过的元素不会在「附近」里重复一遍。

---

## 6. 安全边界

### 6.1 一切改动都是可逆的 Patch

```ts
type PatchOp =
  | { kind: 'add';    element: CanvasElement }
  | { kind: 'remove'; element: CanvasElement }
  | { kind: 'update'; before: CanvasElement; after: CanvasElement };
```

**`update` 存的是 before/after 全量快照，不是 diff。** 撤销就是交换 before/after —— 这是数学上可证明的精确还原，不需要「反向计算」一个可能算错的 delta。代价是内存，但一张画布的元素撑死几 MB。

`invertPatch(patch)` 生成逆 patch。**撤销本身不进撤销栈**（不然撤销能被撤销，按两下原地打转），但**进操作日志**。

### 6.2 撤销栈和操作日志是两回事

```ts
getHistory(): CanvasPatch[]   // 撤销栈：undo 一 pop 就没了
getLog():     CanvasPatch[]   // 履历：append-only，撤销自己也写一条
```

**这两个分开是有代价换来的。** 原来它们共用 `history`，后果是：用户删了一个便签、又点了撤销，元素回来了，**但操作日志说「还没有改动」** —— 用户明明动了两次手。违反「每次改动留 diff 或操作日志」。

界面上的「操作日志」面板读 `getLog()`。因为它是 append-only 的，它同时支撑了三件事：**谁改了什么**（`patch.actor` + `patch.source` 标「Agent / 用户」）、**撤销留痕**、**基于历史做版本总结**。

**日志也落盘**（`log:current`，和文档是两个 key）。这一点是浏览器实测逼出来的：只存文档的话，刷新一次「总结改动历史」就什么都说不出来 —— 而那张画布明明是被一点点改出来的。
两个刻意的细节：①**坏条目只丢那一条**，不像文档那样整份作废（文档坏了要回退，履历坏了不该让整段历史凭空消失）；②日志在**落盘时**才比对有没有变，不在收到通知时比对 —— store 是先改文档、通知出去、再记日志，监听器里读到的日志比文档慢一拍。

### 6.3 高风险操作要二次确认

```
delete_elements: risk: 'high', requiresConfirmation: true
```

「东西从画布上消失的惊吓是撤不回来的。」（更新和创建不弹确认 —— 它们的 patch 存了全量快照，一键撤销是精确还原。）

执行方式可以运行时切换：

| 模式 | 行为 |
| --- | --- |
| `auto_with_rollback` | 直接执行，靠一键撤销兜底。**默认**，因为第一次点「画一个流程图」就该看到东西出现 |
| `plan_then_execute` | 高风险工具**停下来**，弹出确认卡片（工具名 / 影响元素数 / 风险等级），用户点「批准 / 拒绝」才继续 |

**这个开关的真实教训**：审批流的代码、测试、批准/拒绝按钮**全都写好了、测试全绿**，但它挂在 `mode === 'plan_then_execute'` 后面，而界面把 mode 硬编码成 `auto_with_rollback` —— 产品里**一次都不会触发**。

> **「有测试」和「用户碰得到」是两件事。**
>
> 发现方式是在浏览器里真跑一遍：让 Agent 删一个便签，它**直接删了**，没有确认卡片。

### 6.4 Agent 失败不能砸掉画布

| 失败 | 表现 |
| --- | --- |
| 没配 API Key | 对话里出现「模型没配」的错误气泡，画布一切正常 |
| 网关 401 / 429 / 500 | 分别翻成 `NO_API_KEY` / `RATE_LIMITED` / `MODEL_ERROR`，带可读说明 |
| 网络断了 | `MODEL_ERROR`，可重试 |
| 模型返回垃圾 | `BAD_OUTPUT`，不崩 |
| 流卡住 | 用户按停止 → `done: aborted`，读循环的 `if (aborted())` 在 `await reader.read()` **之前** |
| 工具抛异常 | 被 `failFromError()` 兜住，翻成错误结果回灌给模型 |
| 存下来的数据坏了 | `parseDoc` 判不过 → 退回示例画布 + 说明原因，**绝不白屏** |

**一条硬规矩：Runtime 抛异常会被 session 压成 `TOOL_ERROR`。** 所以真实 Runtime 的所有失败路径都是发事件，不是 `throw`。

### 6.5 API Key 不进仓库

- Key 存在浏览器 `localStorage`（`ai-canvas.model.v1`），**不在任何文件里**。
- `.gitignore` 里有 `.env` / `.env.local`。
- 请求走 **Vite 代理**：客户端打相对路径 `/llm/chat/completions`，`vite.config.ts` 把 `/llm` 转发到网关，**Key 由客户端放在 `Authorization` 头里由代理原样转发**。
- 为什么必须走代理：**网关对浏览器是 CORS 封锁的**（实测 `TypeError: Failed to fetch`）。
- 为什么不做后端：这是纯前端课程作业，代理的目标地址和前缀都可以用环境变量改（`LLM_PROXY_TARGET` / `LLM_PROXY_PREFIX`）。

---

## 7. 画布数据模型

### 7.1 四种元素

```ts
type CanvasElement = TextElement | ShapeElement | NoteElement | ConnectorElement;
```

前三种有几何（`x, y, width, height, rotation`），**连线没有** —— 它的位置由两端算出来：

```ts
interface ConnectorElement {
  type: 'connector';
  from: ConnectorEndpoint;   // { kind:'element', elementId, anchor } | { kind:'point', x, y }
  to: ConnectorEndpoint;
  routing: 'straight' | 'orthogonal' | 'curve';
  label: string;
}
```

### 7.2 五条冻结语义约定

这五条是团队的「宪法」，写死在 `src/types/canvas.ts` 的注释里：

1. **`x/y` 是包围盒左上角，世界坐标。** 屏幕换算**只发生在渲染层**。旋转绕中心。连线没有 `x/y`，用 `getElementBounds(connector, lookup)` 取 —— **`lookup` 不能漏传**，漏了连线端点会塌缩到 `(0,0)`。这个坑真的踩过：画布内容边界从 520×420 被算成 600×460。现在有一条回归测试专门断言「漏传 `lookup` 会算错」。

2. **只有 `CanvasStore` 生成最终 `ElementId`。** 批量创建时用 `{ ref: "n1" }` 做批内临时引用，由 store 解析。解析失败 `UNRESOLVED_REF`，**整批回滚**。

3. **校验分两层，两层都要有**（见 §4.3）。

4. **只有 store 能改状态。** 工具调 store 的写方法拿 patch。撤销栈、操作日志、`patch.source` 全归 store。

5. **一切改动返回可逆 `CanvasPatch`。** 并发以 store 调用顺序为准，不锁，后写赢，两条 patch 都进日志。

### 7.3 素材与 ground truth

`fixtures/sample-canvas.json` 是一张 7 元素的样例画布（用户登录流程），`fixtures/expected-digests.json` 是它的**标准答案**：每个元素的 bounds、度数、孤立元素、按类型计数、内容边界、连通性。

契约测试拿这两个文件当输入和期望。**它的价值不是「有个样例数据」，是「三个人对同一份数据得到同一个答案」** —— 那个 `unionBounds` 漏传 `lookup` 的 bug，就是它抓到的。

---

## 8. 工程质量

### 8.1 测试

**1282 个用例 / 44 个文件**，`npm run verify` 一把跑完（类型检查 + 测试）。

| 目录 | 文件数 | 用例 |
| --- | --- | --- |
| `src/canvas`（store / 持久化 / 视口 / 连线路径 / 放置 / 框选 / 改大小 / 文字自适应 / 元素操作 / 吸附 / 箭头 / 同步） | 13 | 372 |
| `src/agent`（会话 / 两个 Runtime / 工具 / 注册表 / 上下文 / 检索器 / 体检 / 历史 / 技能） | 18 | 650 |
| `src/types`（契约与几何） | 2 | 43 |
| `src/ui`（配置 / 富文本 / 执行方式 / 步数上限 / 工具模式 / 日志分组 / 署名 / 右键菜单 / 轨迹） | 9 | 174 |
| **合计** | **42** | **1282** |

**关键链路都有测试**：真实 Runtime 用注入的假 `fetch` 测（70+ 用例覆盖 SSE 分片、工具调用累加、401/429/500、中止、非流式兜底）；持久化用 `fake-indexeddb` 测真 IDB 路径（事务生命周期、`onupgradeneeded`）。

### 8.2 契约测试 + 变异测试

**契约测试**拿共享夹具当 ground truth，锁住「三个人对同一份数据的理解一致」。

**变异测试**是每一轮实现之后的标准动作：写脚本故意改坏实现（14–22 个变异），跑测试，看抓住了几个。

| 轮次 | 变异数 | 第一遍抓住 | 最终 |
| --- | --- | --- | --- |
| store 订阅 | 10 | 10 | 10/10 |
| Mock Runtime | 12 | 10 | 12/12 |
| session / 工具（4 轮） | 14 | 11 | 14/14 |
| 界面与新元素放置 | 9 | 9 | 9/9 |
| 持久化 | 15 | 11 | 15/15 |
| 检索 | 14 | 14 | 14/14 |
| 体检 | 22 | 17 | 22/22 |

**「变异没抓住」的四种成因**，都在 `docs/CONTRACT.md` 里记着：

1. **测试太弱** → 补测试。
2. **那本来就是死代码** → 删掉。（孤立元素判定里 `el.type !== 'text'` 是死代码，后面的分组已经排除了 text。）
3. **变异本身是空操作** → 换一刀。三次踩到：`y → y - 999`（整体平移不改变成组关系）、`delay → 0`（fake timers 下同样不触发）、`!isGeometric(el)` → `el.type !== 'connector'`（行为完全一样）。
4. **变异脚本的 find 字符串写错了，根本没应用上** → 先确认变异真的生效，再动测试。

### 8.3 契约文档

`docs/CONTRACT.md` 是团队必读，808 行：依赖方向、五条语义约定（含翻车场景）、三条线的边界表、集成节奏、共享测试数据、**每一次接口改动都有一节**（v1.0 → v2.3，41 条）。

**接口文件改一行，先在群里说，改完记进这一节，`npm run verify` 全绿才 push。**

### 8.4 开发纪律

- **TDD**：先写测试、先看它失败、再写实现。RED 必须亲眼看到它为**正确的原因**失败（不是 `Failed to load url` 之外的语法错）。
- **YAGNI**：不写没人用的抽象。
- **每个模块文件头写明「为什么这么设计」**，不只是「它是什么」。
- **合并前跑 `npm run verify`**，绿了才 push。

---

## 9. 已知限制

诚实列出来，因为「知道哪里没做好」比「假装都做好了」有用。

| 限制 | 说明 |
| --- | --- |
| **界面没有组件测试** | React 组件靠浏览器实测（已跑完整回归：工具栏、拖拽、缩放、双击改字、审批、撤销、持久化）。这是唯一没被自动化测试覆盖的部分。 |
| **同步只在一个浏览器里** | 实时同步走 `BroadcastChannel`，只在**同一个浏览器、同一个 origin** 的标签页之间通。换一台机器就断了 —— 那需要后端（WebSocket / CRDT），课程范围之外。演示时开两个窗口就够，但别指望拿手机扫码能连上。 |
| **检索只有关键词** | 二元组切词 + 加权打分。`ElementRetriever` 接口支持 `semantic` / `hybrid`，但没实现向量检索。 |
| **渲染层是 DOM + SVG** | 几百个元素没问题，几千个会掉帧。没有做虚拟化。 |
| **步数上限是「工具调用次数」，不是「思考时长」** | 一次 `create_elements` 能建十几个元素，所以 30 步足够画很长的流程图；但它拦不住「模型一句话说十分钟」。想让它跑更久，在「单轮上限」里调到 60 或 120。 |
| **单张画布** | 没有多画布 / 多层 / 分组。 |
| **撤销栈有上限** | 默认 100 条（操作日志 200 条）。超出丢最老的。 |
| **操作日志只有本机、只有一份** | 它和画布一起存在 IndexedDB 里，刷新之后还在（`log:current`）。但它没有云端备份，换台电脑打开就只剩画布、没有履历了。 |

### 没做的 P1（按性价比排队）

| 项 | 现状 |
| --- | --- |
| ⭐️3 多人协同 | **已做**：多标签页实时同步（`BroadcastChannel`）+ 按人署名 + 按人分组日志；不做 CRDT 合并 |
| ⭐️4 版本总结 / 汇报文案 | ✅ 已做 —— `summarize_history` 工具 + `history.ts` 纯函数。工具摆事实，模型写散文。 |
| ⭐️2 一键生成信息架构 | 流程图和思维导图靠提示词 + `relativeTo` 已经能做（真模型实测通过），信息架构没专门测过 |

---

## 附：文件地图

```
src/
  types/canvas.ts          FROZEN CONTRACT v1 —— 元素、几何、Patch、Store 接口（721 行）
  types/canvas.contract.test.ts   契约测试，拿 fixtures 当 ground truth
  canvas/
    store.ts               唯一能改画布的地方：CRUD、撤销栈、操作日志、订阅（839 行）
    persistence.ts         IndexedDB、严格校验、防抖自动保存（347 行）
    viewport.ts            世界 ↔ 屏幕换算、缩放，光标下的点不动（99 行）
    connector-path.ts      连线 SVG path + 标签位置，避开中段（89 行）
    placement.ts           新元素放哪，不和已有重叠（56 行）
    marquee.ts             框选命中、矩形归一化（62 行）
    resize.ts              拖控制点之后的新包围盒（98 行）
    text-fit.ts            文本框该长多高才装得下字（38 行）
    element-ops.ts         复制一份 / 改层级（104 行）
  agent/
    protocol.ts            FROZEN CONTRACT v1 —— 工具、事件、消息、上下文（517 行）
    session.ts             一轮对话的状态机、审批门、事件流（469 行）
    analysis.ts            纯函数体检：孤立/重复/重叠/对齐（341 行）
    history.ts             纯函数汇总操作日志，给模型写汇报用（150 行）
    skills.ts              8 份技能：按场景挑的做法（288 行）
    runtime/mock.ts        本地剧本 Runtime（336 行）
    runtime/openai.ts      真模型：SSE、工具调用分片、错误映射（796 行）
    context/builder.ts     五档裁剪的上下文构建（412 行）
    context/retriever.ts   关键词检索，中文二元组切词（167 行）
    tools/*.ts             8 个工具 + 注册表 + 装配（2320 行）
  ui/
    App.tsx                外壳、工具栏、快捷键、选中面板、署名、右键菜单、自动保存（560 行）
    CanvasView.tsx         画布渲染、工具模式、拖拽/框选/改大小/文字编辑（664 行）
    ChatPanel.tsx          对话、工具卡片、审批、气泡问号、操作日志（540 行）
    ModelSettings.tsx      模型设置 + 执行方式 + 单轮上限（186 行）
    tool-mode.ts           十二种鼠标模式、快捷键、落点计算（194 行）
    icons.tsx              14px 线性图标（176 行）
    model-config.ts        模型配置的存取与 Runtime 装配（158 行）
    log-groups.ts          日志分组折叠，纯函数（155 行）
    context-menu.ts        右键菜单的项、可用性、位置夹取（164 行）
    identity.ts            署名（你是谁）的存取与规范化（78 行）
    step-limit.ts          单轮步数上限的存取（59 行）
    execution-mode.ts      自动执行 / 先确认的存取（51 行）
    rich-text.ts           气泡里的 **粗体** 和 `代码`（47 行）
    styles.css             设计令牌 + 全部样式（1584 行）
docs/
  CONTRACT.md              团队契约与每一次接口改动（1037 行）
  PROJECT.md               本文档
fixtures/
  sample-canvas.json       7 元素样例画布
  expected-digests.json    它的标准答案
```
