# 三人协作规范（远程 / 三台电脑）

> 仓库：https://github.com/11ganyu11/ai-canvas （Private）
> 主分支：`main` —— **任何时刻都必须能跑**（`npm run verify` 通过）

---

## 1. 另外两人第一次上手（各做一遍，约 20 分钟）

**不要让别人替你操作。** 自己敲完，卡住了把报错整段贴群里。

```powershell
# 1. 先确认环境（三人版本要一致，Node 推荐 22 LTS）
node -v
npm -v
git --version

# 2. 换到你自己的代码目录，克隆
cd D:\projects          # 路径随你，但不要放在有中文或空格的深层目录
git clone https://github.com/11ganyu11/ai-canvas.git
cd ai-canvas

# 3. 装依赖并验证
npm install
npm run verify
```

**应该看到**：`Tests 1700 passed (71 files)` 加上 `tsc` 无报错。

**把这三样发到群里**：
1. 你的 `node -v` 和 `npm -v`
2. `npm run verify` 最后三行输出
3. 一句「过了」或卡在哪一步

> 这一步的意义：**「能跑」必须是三个人各自验过的，不是驾驶员说的。**
> 后面任何一次联调出问题，第一句话都是「你 `npm install` 了吗、Node 版本多少」。

### 常见坑

| 现象 | 原因 / 处理 |
|---|---|
| `npm install` 卡住不动 | `npm config set registry https://registry.npmmirror.com` 后重试 |
| 克隆下来是空目录 | 你还没被加成 Collaborator，找驾驶员加 |
| `git clone` 要密码 | GitHub 现在要用 Personal Access Token 代替密码 |
| `node -v` 版本和别人不一样 | **现在就统一重装**，别拖到后面查 bug |
| push 时连不上 github.com | 你在国内直连不稳，见下面第 5 节 |

---

## 2. 文件归属（防冲突的根本）

**只要遵守这条，理论上不会产生任何合并冲突** —— 因为从来不在同一个文件上写字。

| 谁 | 独占文件 |
|---|---|
| **A（画布工程）** | `src/types/**`、`src/canvas/**`、`fixtures/**`、`tsconfig.json`、`package.json` |
| **B（Agent 工程）** | `src/agent/runtime/**`、`src/agent/tools/**`、`src/agent/context/**` |
| **C（产品与安全）** | `src/ui/**`、`docs/**`（`docs/CONTRACT.md` 除外）、`README.md` |
| **共同只读** | `docs/CONTRACT.md`、`src/agent/protocol.ts` |

### 接口文件改动规则（重要）

`src/types/canvas.ts` 和 `src/agent/protocol.ts` 是所有线的地基，**改一行就要**：

1. 先在群里说「我要改 X，原因是 Y，影响谁」
2. 改完在 `docs/CONTRACT.md` 的 **§8 变更记录**加一行（改动 / 为什么 / 影响谁）
3. 跑 `npm run verify`，全绿才能 push

理由：这两个文件里有一条语义约定写错，三个人会同时返工。

---

## 3. 提交纪律

```powershell
git pull                    # 每次开工第一件事
# ... 干活 ...
npm run verify              # 提交前必须过
git status                  # 看自己改了哪些文件
git add .
git commit -m "说明"        # 写人话：A: 加渲染层 / B: 修工具校验
git push                    # 每次收工最后一件事
```

**铁律**：

1. **每次开工先 `git pull`**，忘了就会在旧代码上白干一小时
2. **每次收工必须 push**，没 push 等于没干
3. **禁止 `git push --force`** —— 零基础最毁仓库的命令，碰一次可能丢掉别人一天的工作
4. **提交前确认 `git status` 里没有 `.env`**（有就说明 `.gitignore` 失效，停下来查）
5. **`main` 必须时刻可跑**。宁可少提交一次，也不要推一份红的上去

---

## 4. 冲突了怎么办（照做，别自己乱改）

1. **不要慌，不要删文件，不要 force push**
2. `git status` —— 看到 `both modified` 就是冲突文件
3. 把 `git status` 的完整输出 + 冲突文件内容**整段粘给 AI**，说「我拉代码时冲突了，帮我一步步解决」
4. 改完：`git add . && git commit -m "解决冲突" && git push`
5. 还搞不定 → **保留自己本地不动**，群里喊人

---

## 5. 国内连不上 github.com

本项目实测：直连 `github.com:443` 会超时（20 秒无响应），走本机代理 `127.0.0.1:7897` 后 0.5 秒返回 200。

**如果你也连不上**，给这个仓库单独配代理（只写进 `.git/config`，不会进代码库）：

```powershell
git config http.proxy http://127.0.0.1:7897
```

端口换成你自己代理的端口。要取消：`git config --unset http.proxy`。

排查顺序：先 `curl -I https://github.com` 看通不通 → 不通就是网络问题，不是 git 问题。

---

## 6. `.env` 的规矩（三台机器各管各的）

- `.env` 已被 `.gitignore` 忽略，**不会**通过 Git 同步 —— 这是对的，不是 bug
- **现在还用不到 `.env`**（Mock Agent 不需要密钥）
- 接真实模型时：**每个人自己在本地建 `.env`**，密钥不要发群里、不要写进文档、不要提交

---

## 7. 收工日志模板（写进群里就行）

```markdown
## 2026-11-15 20:00–22:00
- 谁在：
- 今天做完：
- 卡住 / 没做完：
- 明天第一件事：
- 需要谁配合：
```

> 远程团队的记忆靠文书，不靠脑子。答辩时这也是「协作过程」的证据。

---

## 8. 避坑八条

1. **开工先 `git pull`，收工先 `git push`**
2. **一次只让 AI 改一件事**，改完立刻验证（`npm run verify` 或刷新看效果）
3. **报错三件套**：完整报错 + 你刚做了什么 + 相关文件内容
4. **卡 30 分钟立刻喊人**，远程最怕闷头硬扛
5. **每做完一小块就提交一次**，改坏了能退回来
6. **接口文件（`canvas.ts` / `protocol.ts`）动之前先在群里说**
7. **不要 force push，不要删 `.git` 目录，不要 `git checkout .`**
8. **`node_modules` 永远不进 Git**；队友说「跑不起来」时先问 Node 版本
