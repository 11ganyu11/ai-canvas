# 智能画布（Smart Canvas）

支持 AI Agent 协作的画布产品 —— 人能画，Agent 能读懂、能改、能跟你聊。

> **当前状态：契约已冻结，实现未开始。**
> 三个人现在可以并行开工了，先读 [`docs/CONTRACT.md`](docs/CONTRACT.md)。

---

## 先读什么

| 顺序 | 文件 | 为什么 |
|---|---|---|
| 1 | [`docs/CONTRACT.md`](docs/CONTRACT.md) | 五条语义约定 + 三条线的边界 + 集成节奏 |
| 2 | [`src/types/canvas.ts`](src/types/canvas.ts) | 画布数据契约：元素、Doc、Patch、Store 接口 |
| 3 | [`src/agent/protocol.ts`](src/agent/protocol.ts) | 工具协议、Agent Runtime、上下文类型、事件流 |
| 4 | [`fixtures/expected-digests.json`](fixtures/expected-digests.json) | 共享 ground truth + 7 条建议测试用例 |

---

## 目录

```
src/
  types/canvas.ts              画布数据契约（冻结）
  types/canvas.contract.test.ts 契约测试，19 个用例
  agent/protocol.ts            Agent 协议（冻结）
fixtures/
  sample-canvas.json           7 个元素的样例画布
  expected-digests.json        样例画布的派生事实
docs/
  CONTRACT.md                  团队必读
```

---

## 跑起来

```bash
npm install
npm run typecheck   # tsc --noEmit
npm test            # vitest run
```

---

## 三条并行线

| | 负责 | 目录 |
|---|---|---|
| **A** | 画布数据 + 渲染 + 交互 + 持久化 | `src/canvas/**` |
| **B** | Agent Runtime + 工具 + 上下文注入 | `src/agent/runtime/**`、`src/agent/tools/**`、`src/agent/context/**` |
| **C** | 对话面板 + 安全机制 UI + 文档视频 | `src/ui/**`、`docs/**` |

依赖方向单向：`protocol.ts → canvas.ts →（无）`。反向 import 一律 code review 打回。

---

## 已冻结的 5 条语义约定（摘要）

1. **坐标** `x/y` = 包围盒左上角，世界坐标。连线没有 `x/y`，几何由端点派生。
2. **ID** 只有 store 生成。批内用 `{ ref: "n1" }` 临时引用，store 解析。
3. **校验** 工具层做业务校验，store 做结构校验，两层都要有。
4. **状态** 只有 store 能改状态；撤销栈和操作日志也归 store。
5. **时序** 一切改动返回可逆的 `CanvasPatch`。

完整说明和翻车场景见 [`docs/CONTRACT.md`](docs/CONTRACT.md)。
