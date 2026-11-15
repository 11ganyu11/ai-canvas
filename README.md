# 智能画布（Smart Canvas）

支持 AI Agent 协作的画布产品 —— 人能画，Agent 能读懂、能改、能跟你聊。

> **当前状态：核心链路已跑通，渲染层未开始。**
> 465 个测试通过（13 个文件），`tsc --noEmit` 干净。
>
> ✅ 画布数据契约 · ✅ Canvas Store · ✅ 5 个工具 · ✅ 上下文构建 · ✅ Mock Runtime · ✅ Agent 会话
> ❌ 渲染层（画在屏幕上）· ❌ 拖拽 · ❌ 持久化 · ❌ 真实大模型

---

## 先读什么

| 顺序 | 文件 | 为什么 |
|---|---|---|
| 1 | [`docs/COLLAB.md`](docs/COLLAB.md) | **新人先读这个**：怎么上手、谁改哪些文件、提交纪律 |
| 2 | [`docs/CONTRACT.md`](docs/CONTRACT.md) | 九条语义约定 + 三条线的边界 + 变更记录（§8） |
| 3 | [`src/types/canvas.ts`](src/types/canvas.ts) | 画布数据契约：元素、Doc、Patch、Store 接口 |
| 4 | [`src/agent/protocol.ts`](src/agent/protocol.ts) | 工具协议、Agent Runtime、上下文类型、事件流 |
| 5 | [`fixtures/expected-digests.json`](fixtures/expected-digests.json) | 共享 ground truth + 7 条建议测试用例 |

---

## 跑起来

```bash
npm install
npm run verify      # typecheck + 全部测试，提交前必须过
```

单独跑：

```bash
npm run typecheck   # tsc --noEmit
npm test            # vitest run
```

**目前还没有 `npm run dev`** —— 渲染层（Vite + React）尚未搭建。

---

## 目录

```
src/
  types/
    canvas.ts                    画布数据契约（冻结 v1.1，616 行）
    canvas.contract.test.ts      契约测试，19 个用例
    canvas.geometry.test.ts      几何纯函数测试，18 个用例
  canvas/
    store.ts                     Canvas Store，唯一写入入口（735 行）
    store.test.ts                84 个用例
  agent/
    protocol.ts                  Agent 协议（冻结）
    session.ts                   runtime ↔ registry ↔ store 的循环，含审批门与中止
    session.test.ts              31 个用例
    context/
      builder.ts                 ContextBuilder，五档裁剪策略
      builder.test.ts            42 个用例
    runtime/
      mock.ts                    MockRuntime，本地开发与无网兜底
      mock.test.ts               26 个用例
    tools/
      registry.ts                工具注册表（不硬编码任何具体工具）
      create-elements.ts         create_elements    risk medium
      update-elements.ts         update_elements    risk medium
      delete-elements.ts         delete_elements    risk high  ← 需二次确认
      connect-elements.ts        connect_elements   risk low
      arrange-elements.ts        arrange_elements   risk low
      index.ts                   ALL_TOOLS / createDefaultToolRegistry()，装配点
fixtures/
  sample-canvas.json             7 个元素的样例画布「用户登录流程」
  expected-digests.json          样例画布的派生事实（ground truth）
docs/
  COLLAB.md                      三人协作规范
  CONTRACT.md                    团队必读：语义约定 + 变更记录
```

---

## 依赖方向（单向，反向 import 一律 code review 打回）

```
src/agent/protocol.ts  ──▶  src/types/canvas.ts  ──▶  （无依赖）
```

`canvas.ts` 是最纯的一层：没有 React、没有网络、没有浏览器 API，只有类型和纯函数，所以能写「输入 JSON、断言 JSON」的测试。

---

## 关键设计一句话版

| 机制 | 一句话 |
|---|---|
| **CanvasPatch** | 每次改动返回**可逆补丁**；`update` 存 before/after 全量快照，所以撤销 = 交换两者 |
| **两层校验** | 工具层管业务（文本非空、坐标范围），store 管结构（ID 不重复、ref 可解析）；异常不许冒泡到界面 |
| **批内引用** | 同批新建的元素用 `{ ref: "n1" }` 互相引用，只有 store 生成真实 ID |
| **相对定位** | 模型说「在它下面加一个」就发 `relativeTo`，**不要让模型算坐标** |
| **五档裁剪** | selected → connected → viewport → keyword → rest，预算内注入，超出部分计入 `droppedCount` |
| **审批门** | `plan_then_execute` 模式下高风险工具真的停下来等用户；`auto_with_rollback` 靠一键撤销兜底 |
| **失败隔离** | Agent 崩了只记 `record.status='failed'`，画布不受影响 |

完整说明和翻车场景见 [`docs/CONTRACT.md`](docs/CONTRACT.md)。

---

## 三条并行线

| | 负责 | 目录 |
|---|---|---|
| **A** | 画布数据 + 渲染 + 交互 + 持久化 | `src/types/**`、`src/canvas/**` |
| **B** | Agent Runtime + 工具 + 上下文注入 | `src/agent/runtime/**`、`src/agent/tools/**`、`src/agent/context/**` |
| **C** | 对话面板 + 安全机制 UI + 文档视频 | `src/ui/**`、`docs/**` |

文件归属和接口文件改动规则见 [`docs/COLLAB.md`](docs/COLLAB.md#2-文件归属防冲突的根本)。

---

## 剩下的活（按建议顺序）

1. ~~建 Git 仓库~~ ✅ 已完成
2. **渲染层** —— Vite + React + `CanvasView` + 拖拽 + 工具栏
   - 动工前给 store 加 `subscribe` + `useCanvasState()`（`useSyncExternalStore`）
   - 注意：`getSnapshot` 必须返回同一引用直到真变化，否则死循环白屏
3. **持久化** —— localStorage，键名带版本、防抖 300ms、**坏数据回退空画布不白屏**
4. **真实大模型 Runtime** —— `RuntimeConfig` 接口已备好，加一个 `src/agent/runtime/openai.ts` 之类的适配器即可，`AgentSession` 一行不用改
5. **ElementRetriever** —— ⭐️2 加分项，接口已定义（`protocol.ts`），零实现
6. **P1 主动分析器** —— ⭐️4 最高分项，`findIsolatedElements` / `computeDegrees` / `ElementTree` 积木全在
