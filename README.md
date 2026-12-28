# 智能画布（Smart Canvas）

支持 AI Agent 协作的画布产品 —— 人能画，Agent 能读懂、能改、能跟你聊，改了什么你看得见，改错了按一下撤销。

> **墨点 · AI 协作画布**
> 浏览器验收包含 10 步画布操作和 4 步本地模型协议检查。真实厂商服务需要另行验证。仓库中的验收报告和演示视频记录的是早期版本。
>
> ✅ 4 种元素 + 拖拽缩放改字 · ✅ 11 个工具 · ✅ 真实大模型（可切换 Mock） · ✅ IndexedDB 持久化
> ✅ 多个项目（左侧项目栏，各自存画布和日志）
> ✅ 二次确认 + 一键撤销 + 操作日志 · ✅ 元素检索（可接向量模型） · ✅ 主动体检（画布顶部直接提示，不等模型） · ✅ 历史总结

> **交作业的三份东西**：代码在本仓库；说明文档见 [`docs/PROJECT.md`](docs/PROJECT.md) 与 [`docs/验收报告.md`](docs/验收报告.md)（含《要求对照表》）；演示视频见 [`docs/演示视频/演示视频.mp4`](docs/演示视频/演示视频.mp4)（48 秒，13 屏）。

---

## 跑起来

```bash
git clone https://github.com/11ganyu11/ai-canvas.git
cd ai-canvas
npm install
npm run verify      # 类型检查和单元测试
npm run dev         # 打开 http://localhost:5173/
```

**不配任何东西就能跑** —— 默认走本地 Mock Agent（写死的剧本，不联网、不需要 key）。
想接真实大模型：界面上点「模型：本地 Mock → 设置」→ 选「真实模型」→ 填 API Key 和模型名。
想开语义检索：同一面板勾「语义检索」、填向量模型名（OpenAI 兼容的 `/embeddings`），点「试一下」确认连上 —— 连不上会静默退回关键词，所以这个按钮别跳过。

> ⚠️ 开发服务器绑的是 **IPv6 `::1`**，健康检查请用 `http://localhost:5173/`，用 `127.0.0.1` 会连不上。

### 命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 起开发服务器（5173） |
| `npm run verify` | `tsc --noEmit` + 全部测试，**推代码前必跑** |
| `npm run typecheck` | 只做类型检查 |
| `npm test` | 只跑测试 |
| `npm run test:cov` | 跑测试 + 覆盖率（`@vitest/coverage-v8`） |
| `npm run test:e2e` | Chrome 画布验收，自动构建并预览 |
| `npm run fake-llm` | 单独启动本地模拟网关（8788），供手动调试 |
| `npm run test:model` | 自动构建、预览并启动本地模拟网关，验证 OpenAI 兼容协议 |
| `npm run video` | 把 `docs/验收截图/` 的截图合成带字幕的演示视频（需 ffmpeg） |
| `npm run build` / `npm run preview` | 生产构建 / 预览构建产物 |

### 端到端验收

使用 Node.js 22 和本机 Chrome。在项目根目录执行以下命令。若已安装最新依赖，可跳过第一行。

```bash
npm ci
npm run test:e2e
npm run test:model
```

每条命令独立运行，使用临时生产构建、随机本地端口和全新的浏览器会话。无需提前启动服务或提供密钥。失败时脚本打印出错步骤，页面可用时保存 `FAILED-*.png`，并以非零状态退出。

- **画布**依次检查指南三项练习、生成流程图、感知选中状态、设置先确认、预览并拒绝、批准、撤销、交互体检、刷新恢复和新建空白项目。最后一步还验证整轮撤销与重做、图表主题预览与应用、夜间模式刷新保持。
- **模型协议**使用本地模拟网关，检查连接测试、空白项目、两轮 SSE 请求和匹配的工具回执、矩形创建与撤销。截图 09 沿用原文件名以兼容视频脚本，仅证明本地协议链路。

默认会替换 `docs/验收截图/` 下的同名图片。想保留原图，可在 PowerShell 中先执行 `$env:E2E_SHOTS = '.tmp/验收截图'`。其他可选环境变量如下。

| 变量 | 用途 |
| --- | --- |
| `PW_CHANNEL` | 默认 `chrome`，可用 `msedge`。使用 `chromium` 前运行 `npx playwright install chromium` |
| `E2E_HEADED=1` | 显示浏览器窗口 |
| `E2E_VIDEO=1` | 录制 WebM，首次使用前运行 `npx playwright install ffmpeg`。可通过 `E2E_VIDEO_DIR` 更改默认的 `docs/演示视频/` |
| `APP_URL` | 指向已启动的应用，跳过自动构建与预览。模型测试需要该服务启动时设置 `LLM_PROXY_ALLOWED_HOSTS=127.0.0.1` 以访问本地测试网关 |
| `LLM_URL` | 复用单独启动的同版测试网关，例如 `http://127.0.0.1:8788/v1`。脚本依赖固定测试响应 |

---

## 先读什么

| 顺序 | 文件 | 为什么 |
| --- | --- | --- |
| 1 | [`docs/PROJECT.md`](docs/PROJECT.md) | **项目说明文档**：Agent 架构、工具协议、上下文策略、安全边界 |
| 2 | [`docs/DEMO.md`](docs/DEMO.md) | 演示视频分镜脚本（七镜：六镜主流程 + 从空白生成），以及每镜要证明什么 |
| 3 | [`docs/COLLAB.md`](docs/COLLAB.md) | 团队协作：谁改哪些文件、提交纪律、接口改动规则 |
| 4 | [`docs/CONTRACT.md`](docs/CONTRACT.md) | 五条冻结语义约定 + 三条线的边界 + 每一次接口改动（§8，350 条） |
| 5 | [`src/types/canvas.ts`](src/types/canvas.ts) · [`src/agent/protocol.ts`](src/agent/protocol.ts) | 两份冻结契约：元素 / Patch / Store 接口，工具 / 事件 / 上下文 |
| 6 | [`fixtures/expected-digests.json`](fixtures/expected-digests.json) | 共享 ground truth + 7 条建议测试用例 |

---

## 怎么用

- **画布**：工具栏放 文本 / 便签 / 矩形 / 椭圆 / 菱形 等 9 种图形；拖动元素移动；滚轮缩放；**选择模式下拖空白是框选**（要平移请切「平移」`H` 或按住中键）；双击元素改字；Shift 点击多选。
- **对话**：右下角说人话 —— 「画一个登录流程图」「把画布上的元素排整齐」「把标题和进入首页连起来」「这张画布有什么问题」。
- 在「设置 → AI 与模型 → 执行方式」选择「先确认」，助手先在副本完成整轮修改，预览后只需批准一次。查询直接执行，批准后可整轮撤销。
- 在「设置 → 画布与通用 → 界面主题」选择浅色、夜间或跟随系统。主题保存在本机，适用于所有项目。
- 顶栏「图表主题」可预览六套配色，支持应用到整张图或选中部分。主题不改变布局，应用后可以一步撤销。空画布可先选初始主题，示例图只用于预览。
- **持久化**：改动 300ms 后自动存到 IndexedDB，刷新页面还在；工具栏「重置画布」清掉本地存档。

---

## 架构一句话版

```
ui（React 渲染 + 交互）
 ├─→ canvas（CanvasStore：唯一能改画布的地方，带撤销栈和操作日志）
 └─→ agent（AgentSession 状态机 → AgentRuntime → 工具 → 调 store 写）
         依赖的只有两份契约：types/canvas.ts、agent/protocol.ts
```

| 关键设计 | 一句话 |
| --- | --- |
| **CanvasPatch** | 一切改动返回可逆 patch，`update` 存 before/after 全量快照 —— 撤销就是交换，数学上精确 |
| **两层校验** | 工具层做业务校验（文本非空、颜色写在 style 里），store 做结构校验（id 不重复、ref 可解析） |
| **批内引用** | 一条命令里新建的元素用 `{ ref: "n1" }` 互相引用，由 store 分配真实 id |
| **相对定位** | 模型只说「A 在 B 下面」，坐标由画布算 —— 不让模型做算术 |
| **五档裁剪** | selected → connected → viewport → keyword → rest，裁掉多少会明说 |
| **执行确认** | 开启「先确认」后，新增、修改、删除、连线、排列和整理均在执行前展示预览，可批准、修改参数或拒绝 |
| **失败隔离** | Runtime 发错误事件而不是抛异常；密钥只在 localStorage；存坏的数据退回示例画布 |

详见 [`docs/PROJECT.md`](docs/PROJECT.md)。

---

## 目录

```
src/
  types/          两份冻结契约：canvas.ts（画布）、agent/protocol.ts（Agent）
  canvas/         store / persistence / viewport / connector-path / placement
  agent/          session / analysis / history / runtime / tools / context
  ui/             App / CanvasView / ChatPanel / ModelSettings / icons / styles
docs/             PROJECT.md（说明文档）· DEMO.md（视频脚本）· CONTRACT.md · COLLAB.md
fixtures/         sample-canvas.json + expected-digests.json
```

---

## 三条并行线（团队分工）

| 人 | 负责 | 目录 |
| --- | --- | --- |
| **A** | 画布数据层 + 渲染层 | `src/types/**`、`src/canvas/**`、`fixtures/**` |
| **B** | Agent Runtime + 工具 + 上下文 | `src/agent/runtime/**`、`src/agent/tools/**`、`src/agent/context/**` |
| **C** | 产品与安全 UI + 文档视频 | `src/ui/**`、`docs/**` |

文件归属和接口文件改动规则见 [`docs/COLLAB.md`](docs/COLLAB.md)。

---

## 纪律

1. **改共享契约（`src/types/canvas.ts`、`src/agent/protocol.ts`）先在群里说**，改完记进 `docs/CONTRACT.md` §8，`npm run verify` 全绿才 push。
2. **TDD**：先写测试、先看它为正确的原因失败，再写实现。
3. **主分支永远可运行。** 合并前跑 `npm run verify`。
