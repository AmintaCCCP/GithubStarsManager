# CI/CD 工作流、质量门禁与测试矩阵

本文档梳理 `.github/workflows/` 下全部自动化工作流的触发与职责分工、`.github/workflows/ci.yml` 的作业编排、`scripts/ci-scope.cjs` 文档类 PR 识别机制、多 `tsconfig` 类型检查与测试套件，以及动态 macOS Runner 池选择与回退策略（PR #804、PR #805）。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[前端分层边界 ADR 0001](./adr/0001-frontend-layering.md) · [后端同步与迁移](./backend-api-and-sync.md) · [Electron 桌面端架构](./desktop-architecture.md)

---

## 1. GitHub Actions 工作流总览

仓库在 `.github/workflows/` 下共维护 9 条工作流，常规 Linux 作业统一固定 `ubuntu-24.04`（避免 `ubuntu-latest` 漂移引入 glibc 变更），并使用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1` 跳过非打包作业的 Electron 二进制下载：

| 工作流文件                     | 触发条件                                                                                    | 核心职责                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                       | `pull_request`、`push` (`main`)                                                             | 主持续集成流水线：变更范围判断、质量门禁、依赖审计、三分片前端测试 + Node 测试、前端构建、后端测试/构建、Worker 类型检查。                                |
| `build-desktop.yml`            | `push` (`main`/`master`/标签 `v*`)、`pull_request` (`main`/`master`)、`workflow_dispatch`   | 构建 Linux（`ubuntu-24.04`）、Windows（`windows-latest`）与动态池 macOS 桌面安装包；仅在 `v*` 标签且存在预创建的非空手写 Draft Release 时附加产物并发布。 |
| `codeql.yml`                   | `push` (`main`)、`pull_request`、每周一 `03:37 UTC`                                         | JavaScript/TypeScript CodeQL 静态安全分析。                                                                                                               |
| `gitleaks.yml`                 | `pull_request`、`push` (`main`)、每周一 `04:41 UTC`                                         | 基于 `.gitleaks.toml` 的密钥泄露扫描。                                                                                                                    |
| `docker-publish.yml`           | `push` (`main`/`v*`)、`pull_request`（限定 `server/**`）、`workflow_dispatch`               | 验证并发布后端镜像至 GHCR（`github-stars-manager-backend` 及兼容别名 `github-stars-manager-server`）。                                                    |
| `docker-publish-frontend.yml`  | `push` (`main`/`v*`)、`pull_request`（限定前端/Dockerfile/Nginx 路径）、`workflow_dispatch` | 验证并发布前端 Nginx 镜像至 GHCR（`github-stars-manager-frontend`）。                                                                                     |
| `docker-publish-fullstack.yml` | `push` (`main`/`v*`)、`pull_request`（限定全栈/前后端路径）、`workflow_dispatch`            | 验证并发布单容器全栈镜像至 GHCR（`github-stars-manager-fullstack`）。                                                                                     |
| `ui-preview-build.yml`         | `pull_request` (`opened`/`synchronize`/`reopened`/`labeled`)                                | 无特权阶段：检测 PR 是否修改 UI 代码，若命中则构建静态产物并上传供预览截图。                                                                              |
| `ui-preview.yml`               | `workflow_run`（`UI preview build` 完成）、`workflow_dispatch`                              | 特权阶段：校验元数据后使用 Playwright 生成 UI 预览截图并发布到 PR 评论。                                                                                  |

---

## 2. `ci.yml` 作业编排与文档类 PR 识别

### 2.1 `ci.yml` 作业依赖图

```text
                      ┌──► quality  (边界 / PR发布保护 / 插件注册表 / i18n / lint / typecheck / actionlint)
                      ├──► audit    (npm audit --audit-level=high || true，报告型基线)
changes (ci-scope) ───┼──► tests    (matrix shard 1/3, 2/3, 3/3；shard 1 附带 npm run test:node)
  run == 'true' ?     ├──► build    (npm run build：sync-version + vite build + check:bundle-size)
                      ├──► server   (server/ 下 tsc typecheck + vitest + tsc build)
                      └──► worker   (cloudflare-worker/ 下 npx tsc --noEmit)
```

- **并发策略**：`pull_request` 允许新提交取消旧运行（`cancel-in-progress: true`）；`main` 分支推送使用 `github.run_id` 独立分组，确保每次合并提交都完整跑完。
- **Node.js 版本**：CI 统一使用 Node `24`。

### 2.2 `scripts/ci-scope.cjs` 文档类 PR 跳过机制

在 `ci.yml` 的 `changes` 作业与 `build-desktop.yml` 的 `scope` 作业中，为避免纯文档 PR 消耗大量构建/打包配额，会先执行 `scripts/ci-scope.cjs`：

- **可信基线执行**：对于 `pull_request` 事件，工作流通过 `git cat-file blob "${PR_BASE_SHA}:scripts/ci-scope.cjs"` 从基线分支读取脚本执行，防止不可信 PR 篡改范围判断逻辑；若读取失败或缺少 `PR_BASE_SHA`，安全降级为 `run=true`（全量运行）。
- **非 PR 事件全量运行**：`push`（如 `main` 分支与版本标签）及手动触发永远输出 `run=true`。
- **判定规则**：使用 `git diff --no-renames --name-only -z <base>...<head>`（禁用重命名检测，防止把代码移入 `docs/` 被误判为纯文档）。仅当变更列表非空且**所有**路径满足 `isDocsPath`（`README.md`、`README_zh.md`、任意 `.md` 文件或 `docs/` 下文件）时，输出 `run=false`，跳过后续重型作业。

本地验证当前分支是否为 docs-only：

```bash
GITHUB_EVENT_NAME=pull_request PR_BASE_SHA=origin/main PR_HEAD_SHA=HEAD node scripts/ci-scope.cjs
# 仅含文档变更时输出: ci-scope: run=false
```

---

## 3. 质量门禁脚本与本地复现命令

`quality` 作业按快慢顺序依次执行以下门禁，贡献者在提交 PR 前可按相同顺序在本地复现：

| 门禁步骤                    | 脚本 / 工具                                         | 校验内容                                                                                                                                                                                                                                      | 本地复现命令                                                            |
| --------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **前端分层边界**            | `scripts/check-boundaries.cjs`                      | 校验 [ADR 0001](./adr/0001-frontend-layering.md) 五层依赖方向、禁止 View 导入业务服务、禁止 `application/` 依赖 React/DOM/Store/Service、禁止在 Feature 根目录直放 `use*.ts(x)`。                                                             | `npm run check:boundaries`                                              |
| **PR 发布文件保护**         | `scripts/check-pr-release-files.cjs`                | 仅 PR 运行：阻止普通贡献者修改根/服务端 `package.json` 或 lockfile 的 `version` 字段及 `versions/version-info.xml`（发布版本仅限维护者在 `main` 操作）。                                                                                      | `npm run check:pr-release-files -- --base origin/main --head HEAD`      |
| **社区插件注册表**          | `scripts/check-plugin-registry.cjs`                 | 校验 `registry/` 下社区插件注册表的 JSON Schema 与语义完整性。                                                                                                                                                                                | `npm run check:plugin-registry`                                         |
| **i18n 完整性与硬编码门禁** | `scripts/check-i18n.cjs`                            | 全量校验 `src/locales/` 下全部内置语言键一致性；传入 `--base`/`--head` 时额外启用 PR Diff 模式，拦截新增未国际化的中文/英文硬编码 UI 文案、缺失 `_one`/`_other` 复数键、未翻译照抄文案、直接导入 `date-fns/locale` 或裸 `.toLocaleString()`。 | `npm run check:i18n -- --base origin/main --head HEAD`                  |
| **ESLint**                  | `eslint.config.js`                                  | 代码规范检查，含针对分层边界的 `no-restricted-imports` 与 `no-restricted-syntax` 规则。                                                                                                                                                       | `npm run lint`                                                          |
| **TypeScript 类型检查**     | `tsc -b --noEmit`                                   | 检查根工程全部多 tsconfig 引用项目（见第 4 节）。                                                                                                                                                                                             | `npm run typecheck`                                                     |
| **工作流静态检查**          | `actionlint` (`1.7.12` SHA-256 校验) + `shellcheck` | 检查 `.github/workflows/*.yml` 语法、表达式与内联 Shell 脚本质量。                                                                                                                                                                            | `actionlint -ignore 'unexpected key "queue" for "concurrency" section'` |
| **打包体积门禁**            | `scripts/check-bundle-size.cjs`                     | 在 `npm run build` 末尾执行，校验生产构建产物（含 legacy 入口）未超体积预算（`<= 3000 KiB`）。                                                                                                                                                | `npm run build`                                                         |

---

## 4. 多 `tsconfig` 类型检查矩阵与测试套件

### 4.1 多 `tsconfig` 类型检查矩阵

项目按运行环境拆分为 5 个 TypeScript 配置目标，避免浏览器 DOM、Node 脚本、测试代码、后端服务与 Cloudflare Worker 类型定义相互污染：

| 配置文件                                           | 覆盖范围                                                                                 | 关键配置特性                                                                           | 检查命令                                                   |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `tsconfig.app.json`（由根 `tsconfig.json` 引用）   | `src/`                                                                                   | `target: ES2022`、`lib: [ES2022, DOM, DOM.Iterable]`、`jsx: react-jsx`、`strict: true` | `npm run typecheck`（`tsc -b --noEmit`）                   |
| `tsconfig.node.json`（由根 `tsconfig.json` 引用）  | `vite.config.ts`、`vitest.config.ts`、`vitest.eval.config.ts`                            | `target: ES2022`、`lib: [ES2023]`、`strict: true`                                      | `npm run typecheck`                                        |
| `tsconfig.tests.json`（由根 `tsconfig.json` 引用） | `tests/**/*`、`src/vite-env.d.ts`                                                        | 继承 `tsconfig.app.json`，`noEmit: true`                                               | `npm run typecheck`                                        |
| `server/tsconfig.typecheck.json`                   | `server/src/**/*`、`server/tests/**/*`、`server/scripts/**/*`、`server/vitest.config.ts` | 继承 `server/tsconfig.json`，`noEmit: true`、`rootDir: "."`                            | `cd server && npx tsc -p tsconfig.typecheck.json --noEmit` |
| `cloudflare-worker/tsconfig.json`                  | `cloudflare-worker/src/`                                                                 | 面向 `@cloudflare/workers-types`                                                       | `cd cloudflare-worker && npx tsc --noEmit`                 |

### 4.2 测试套件结构（`package.json` & `server/package.json`）

| 测试类别                    | 执行命令                                                        | 覆盖范围与说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **前端 Vitest 全量 / 分片** | `npx vitest run` / `npx vitest run --shard=1/3`（`2/3`、`3/3`） | 基于 `vitest.config.ts`（`jsdom` 环境 + `src/test/setup.ts`）运行前端组件、Hook、Store、Service 与契约测试。CI 中拆分为 3 个并行分片。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Node 原生测试总入口**     | `npm run test:node`                                             | CI 中随 Vitest `shard 1` 并行执行，串联以下 7 个子套件：<br>• `test:electron:mcp`：MCP 本地服务、仓库健康、桌面偏好、托盘 i18n、`xAuthStorage`、出站代理门禁、窗口生命周期、深链测试<br>• `test:electron:diagnostics`：`diagLogger`、`redact`、`netTap`、`systemInfo`<br>• `test:electron:plugins`：`electron/plugins/*.test.js`<br>• `test:update-version`：`scripts/update-version.test.cjs`<br>• `test:ci-gates`：`check-pr-release-files`、`check-i18n`、`check-plugin-registry`、`fullstack-compose-env`、`ci-scope`、`select-macos-runner`、`open-gatekeeper-friendly`<br>• `test:deploy-vector`：`scripts/deploy-vector.test.mjs`<br>• `test:ui-preview`：`.github/ui-preview` 单元测试 |
| **前端 + Node 组合**        | `npm run test:run`                                              | 顺序执行 `vitest run && npm run test:node`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **后端测试**                | `cd server && npm test`                                         | 基于 Vitest + `supertest` 运行后端路由、SQLite 迁移、多账号连接池、ETag 同步与 MCP 服务端测试。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **实时 AI 评估（手动）**    | `npm run eval:live`                                             | 显式注入 `REPO_CHAT_EVAL_LIVE=1` 运行 `vitest.eval.config.ts`，不纳入默认 CI。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

---

## 5. 动态 macOS Runner 池选择与回退（PR #804、PR #805）

GitHub 托管的单个 macOS Runner 池在高峰期容易出现长达 15–30 分钟的排队甚至被调度器取消。`.github/workflows/build-desktop.yml` 配合零依赖脚本 `scripts/select-macos-runner.cjs` 实现了基于近期遥测数据的动态选池与主备回退机制：

### 5.1 候选池优先级与别名映射

- **默认优先级（`DEFAULT_MACOS_POOLS`）**：`['macos-15', 'macos-15-intel', 'macos-26', 'macos-26-intel', 'xcode-27']`。前四项采用 arm64 与 x64 交替排列以提供跨架构冗余；专用镜像 `xcode-27` 平分时排在末尾，在常规池拥堵时自动晋升。
- **标签别名（`LABEL_ALIASES`）**：`macos-latest` 映射至 `macos-26`，使历史上运行在 `macos-latest` 的容量取消记录能立即计入 `macos-26` 的惩罚分。

### 5.2 遥测评分算法（`rankMacosPools`）

`scope` 作业（拥有 `actions: read` 权限，且在 PR 场景下同样通过 `git cat-file blob "${PR_BASE_SHA}:scripts/select-macos-runner.cjs"` 从基线分支读取执行）查询过去 **6 小时**（`DEFAULT_LOOKBACK_MS`）内最多 **8 次** `build-desktop.yml` 运行的作业记录（单次 API 请求超时 `5s`），按时间衰减权重（`[0.25, 1.0]`）计算每个池的综合得分：

`score = successBonus - queuedPenalty - capacityPenalty - latencyPenalty`

- **排队惩罚（`queuedPenalty`）**：仍在 `queued` 状态的作业施加 `40` 起步、每排队 2 分钟加 `10`、上限 `80` 的惩罚。
- **容量失败惩罚（`capacityPenalty`）**：未完成任何步骤即被 `cancelled` 或 `failure` 且等待 ≥3 分钟（或未启动）的作业视为容量取消，施加 `60 * weight` 惩罚（若该池此后已有更近期的健康成功构建，旧容量惩罚减半以便恢复回流）；已完成部分步骤后被取消的作业视为 PR 并发覆盖，不予惩罚。
- **高排队延迟惩罚（`latencyPenalty`）**：启动前排队 ≥180 秒的作业按超出时长扣分（上限 `35 * weight`）。
- **健康成功加分（`successBonus`）**：排队 <180 秒且 `success` 的作业加 `20 * weight`（上限 `30`）。

脚本最终输出得分最高且互不相同的 `primary` 与 `fallback` 两个池名；若 GitHub API 失败、限流或超时，安全降级为默认 `primary=macos-15`、`fallback=macos-15-intel` 并始终以退出码 `0` 结束。

### 5.3 主备执行与发布护栏

1. **主备串行回退（不并发竞速）**：
   - `build-macos` 运行在 `needs.scope.outputs.macos_primary`，配置 `continue-on-error: true`，成功时输出 `succeeded=true`。
   - `build-macos-fallback` 运行在 `needs.scope.outputs.macos_fallback`，配置 `continue-on-error: false`，仅在工作流未被取消且 `needs.build-macos.outputs.succeeded != 'true'` 时触发。正常情况下仅消耗一台 macOS Runner；若主池遇到容量故障则自动切换备池，而真实代码回归仍会在备池失败并阻断流水线。
2. **标签发布护栏（`release` 作业）**：
   - 仅在 `refs/tags/v*` 且 `scope`、`web` 作业（含 `scripts/check-release-version.cjs` 版本号一致性校验与相对资源路径断言）成功时运行。
   - 支持部分平台发布，但内置双重防呆：若未产出任何 `.exe`/`.msi`/`.dmg`/`.AppImage` 则拒绝发布；同时强制校验该 Tag 已预先手动创建了**带非空正文的手写 Draft Release**，上传安装包后将其转为正式发布且不覆盖手写 Release Notes。
