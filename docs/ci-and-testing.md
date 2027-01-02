# CI/CD 工作流、质量门禁与测试矩阵

本文档梳理 `.github/workflows/` 下全部自动化工作流的触发与职责分工、`.github/dependabot.yml` 错峰依赖更新策略、`.github/workflows/ci.yml` 的作业编排、`scripts/ci-scope.cjs` 文档类 PR 识别机制、多 `tsconfig` 类型检查与测试套件，以及分层动态 macOS Runner 选池与桌面发布门禁策略。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[贡献与代理预检指南](../AGENTS.md) · [前端分层边界 ADR 0001](./adr/0001-frontend-layering.md) · [后端同步与迁移](./backend-api-and-sync.md) · [Electron 桌面端架构](./desktop-architecture.md)

---

## 1. GitHub Actions 工作流总览

仓库在 `.github/workflows/` 下共维护 9 条工作流，常规 Linux 作业统一固定 `ubuntu-24.04`（避免 `ubuntu-latest` 漂移引入 glibc 变更），在非打包作业中使用 `ELECTRON_SKIP_BINARY_DOWNLOAD=1` 跳过 Electron 二进制下载，并在所有执行根依赖安装的 Linux 工作流、`.github/actions/build-desktop-app/action.yml` 与前端 Dockerfile 阶段统一设置 `ONNXRUNTIME_NODE_INSTALL=skip`（仅跳过 `onnxruntime-node` 在 Linux 上默认拉取的 ~245 MB CUDA NuGet 包，保留 npm 包内置的 CPU 推理库；本地 Linux 开发安装亦推荐执行 `ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund`）：

| 工作流文件                     | 触发条件                                                                                    | 核心职责                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`                       | `pull_request`、`push` (`main`)                                                             | 主持续集成流水线：五维变更范围判断（含纯文档 PR 轻量 `format:check` 模式）、格式化/静态/类型（启用 Prettier/ESLint/tsc 缓存）与 4 项阻断式依赖审计门禁、五分片前端测试 + 独立并行的 `Node tests` 作业、前端构建、条件触发的 `subprojects`（后端 + Worker）。                                                                                                               |
| `build-desktop.yml`            | `push` (`main`/`master`/标签 `v*`)、`pull_request` (`main`/`master`)、`workflow_dispatch`   | 构建 Linux（`ubuntu-24.04`）、Windows（`x64` 与 `arm64` 双原生 NSIS 安装包）与分层动态池单作业 macOS（`x64` 与 `arm64` 双架构 `.dmg`）桌面安装包，经 `desktop-status` 全平台汇总门禁；仅在 `v*` 标签且 `desktop-status` 全通过并存在预创建非空手写 Draft Release 时，校验五份架构安装包完整性与无空格安全文件名、生成并自检 `SHA256SUMS.txt`、签发构建来源证明并原子发布。 |
| `codeql.yml`                   | `push` (`main`)、`pull_request`、每周一 `03:37 UTC`                                         | JavaScript/TypeScript CodeQL 静态安全分析。                                                                                                                                                                                                                                                                                                                                |
| `gitleaks.yml`                 | `pull_request`、`push` (`main`)、每周一 `04:41 UTC`                                         | 基于 `.gitleaks.toml` 的密钥泄露扫描，固定 `GITLEAKS_VERSION` 并校验下载二进制的 `GITLEAKS_SHA256`。                                                                                                                                                                                                                                                                       |
| `docker-publish.yml`           | `push` (`main`/`v*`)、`pull_request`（限定 `server/**`）、`workflow_dispatch`               | 验证并发布后端镜像至 GHCR（`github-stars-manager-backend` 及兼容别名 `github-stars-manager-server`）；启用 BuildKit 缓存、基础镜像摘要钉住，并通过共享复合动作 `.github/actions/docker-attest-and-promote` 完成带重试的来源证明上传与路径感知 fail-closed `latest` 晋升。                                                                                                  |
| `docker-publish-frontend.yml`  | `push` (`main`/`v*`)、`pull_request`（限定前端/Dockerfile/Nginx 路径）、`workflow_dispatch` | 验证并发布前端 Nginx 镜像至 GHCR（`github-stars-manager-frontend`）；启用 BuildKit 缓存、基础镜像摘要钉住，并通过共享复合动作 `.github/actions/docker-attest-and-promote` 完成带重试的来源证明上传与路径感知 fail-closed `latest` 晋升。                                                                                                                                   |
| `docker-publish-fullstack.yml` | `push` (`main`/`v*`)、`pull_request`（限定全栈/前后端路径）、`workflow_dispatch`            | 验证并发布单容器全栈镜像至 GHCR（`github-stars-manager-fullstack`）；启用 BuildKit 缓存、基础镜像摘要钉住，并通过共享复合动作 `.github/actions/docker-attest-and-promote` 完成带重试的来源证明上传与路径感知 fail-closed `latest` 晋升。                                                                                                                                   |
| `ui-preview-build.yml`         | `pull_request` (`opened`/`synchronize`/`reopened`，配置 `paths-ignore` 过滤非 UI 路径)      | 无特权阶段：通过 `paths-ignore`（`.github/**`、`docs/**`、`**.md`、`server/**`、`cloudflare-worker/**`、`electron/**`、`LandingPage/**`、`package.json`、`package-lock.json`）前置过滤无关 PR，再检测是否修改 UI 代码，命中时使用 `npm ci --no-audit --no-fund` 安装依赖并构建静态产物上传供预览截图。                                                                     |
| `ui-preview.yml`               | `workflow_run`（`UI preview build` 完成）、`workflow_dispatch`                              | 特权阶段：校验元数据后使用 Playwright 生成 UI 预览截图并发布到 PR 评论。                                                                                                                                                                                                                                                                                                   |

### 1.1 Docker `latest` 路径感知 fail-closed 晋升校验（PR #952）

三条 Docker 发布工作流（`docker-publish.yml`、`docker-publish-frontend.yml`、`docker-publish-fullstack.yml`）在发布 `main` 分支的 `latest` 标签前，统一执行 `scripts/check-docker-latest-eligibility.cjs`，避免未通过目标工作流对应校验路径的提交被误推为 `latest`：

```mermaid
flowchart TD
  Push["push main / workflow_dispatch<br/>触发 Docker 发布工作流"] --> Check["scripts/check-docker-latest-eligibility.cjs<br/>查询对应提交的 CI Check Runs 与路径变更集"]
  Check --> QueryOK{"GitHub API 查询成功<br/>且变更范围可判定？"}
  QueryOK -- "否（网络/权限异常或未知状态）" --> FailClosed["fail-closed 阻断<br/>拒绝晋升 latest 标签"]
  QueryOK -- "是" --> PathMatch{"本镜像关心的路径<br/>存在实质变更？"}
  PathMatch -- "否（仅修改无关路径）" --> AllowTag["允许继续构建/晋升 latest"]
  PathMatch -- "是" --> RequiredPass{"对应必选 CI 作业<br/>（quality / tests / build / subprojects）全部成功？"}
  RequiredPass -- "否" --> FailClosed
  RequiredPass -- "是" --> AllowTag
```

- **路径感知与按需校验**：针对后端（`server/**`）、前端（前端与 Nginx 路径）与全栈三类镜像分别判定关联路径；纯无关改动不会误阻断，而涉及镜像运行时产物的改动必须等待对应 CI 作业全部绿灯。
- **fail-closed 兜底策略**：若 GitHub API 返回异常、检查项缺失或状态未完成，脚本一律按不满足条件处理并拒绝推送 `latest`，防止坏镜像覆盖线上默认标签。

### 1.2 Dependabot 错峰周调度与分组策略（`.github/dependabot.yml`）

为避免周一集中创建大量依赖更新 PR 触发并发 CI 队列拥堵，`.github/dependabot.yml` 对各生态与子目录采用**错峰周调度**与依赖分组：

| 生态 / 目录                     | 调度时间（UTC）  | 并发 PR 上限 | 分组与忽略策略                                                                                                                           |
| ------------------------------- | ---------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `npm`（根 `/`）                 | 每周二 `02:00`   | `5`          | `fontsource` 分组（`@fontsource/*`、`@fontsource-variable/*`，合并 `major`/`minor`/`patch`）与 `minor-and-patch` 分组（`minor`/`patch`） |
| `npm`（`/server`）              | 每周三 `02:00`   | `3`          | `minor-and-patch` 分组（`minor`/`patch`）                                                                                                |
| `npm`（`/cloudflare-worker`）   | 每周三 `08:00`   | `3`          | `minor-and-patch` 分组（`minor`/`patch`）                                                                                                |
| `npm`（`/scripts/ui-preview`）  | 每周四 `02:00`   | `3`          | `minor-and-patch` 分组（`minor`/`patch`）                                                                                                |
| `github-actions`（根 `/`）      | 每周四 `08:00`   | 默认         | `github-actions` 分组（`major`/`minor`/`patch`）                                                                                         |
| `docker`（根 `/` 与 `/server`） | 每周（默认调度） | 各 `3`       | `minor-and-patch` 分组（`minor`/`patch`），并忽略 `node` 的 `version-update:semver-major` 跨大版本升级                                   |

---

## 2. `ci.yml` 作业编排与文档类 PR 识别

### 2.1 `ci.yml` 作业依赖图

```mermaid
flowchart LR
  Changes["changes<br/>scripts/ci-scope.cjs<br/>输出 run · format · server · worker · desktop"]

  Quality["quality<br/>format:check (Prettier 缓存) · boundaries · pr-release-files<br/>plugin-registry · i18n · lint (ESLint 缓存 --max-warnings=0)<br/>typecheck 增量缓存 · actionlint · 4 项阻断式 npm audit<br/>(纯文档 PR: run == false &amp; format == true 仅跑 format:check)"]
  Tests["tests (matrix shard 1/5 .. 5/5)<br/>scripts/run-vitest-shard.cjs 加权均衡五分片前端测试"]
  NodeTests["node_tests (Node tests)<br/>独立并行执行 npm run test:node"]
  Build["build<br/>npm run build<br/>sync-version + vite build + check:bundle-size"]
  Subprojects["subprojects<br/>条件触发 server 校验/测试/构建<br/>条件触发 cloudflare-worker 类型检查"]

  Changes -->|"run == true 或 format == true"| Quality
  Changes -->|"run == true"| Tests
  Changes -->|"run == true"| NodeTests
  Changes -->|"run == true"| Build
  Changes -->|"server == true 或 worker == true"| Subprojects
```

- **并发策略**：`pull_request` 允许新提交取消旧运行（`cancel-in-progress: true`）；`main` 分支推送使用 `github.run_id` 独立分组，确保每次合并提交都完整跑完。
- **浅检出、无对象稀疏检出与缓存优化**：PR 事件下 `changes`（`CI scope`）作业使用 `filter: 'blob:none'` 与 `sparse-checkout: scripts/ci-scope.cjs`（`sparse-checkout-cone-mode: false`、`fetch-depth: 0`）仅拉取提交树元数据与范围脚本；`main` 分支 `push` 事件在 `quality` 作业使用浅检出（`fetch-depth: 1`）减少拉取耗时；`quality` 作业为 Prettier（`--cache`）与 ESLint（`--cache --cache-strategy content`）及 `tsc` 增量产物启用 Actions 缓存，加速重复运行。
- **Node.js 版本**：CI 与根/服务端 `package.json`（`engines.node`）统一要求 **Node 26 LTS（`>=26 <27`）**。

### 2.2 `scripts/ci-scope.cjs` 变更范围判定与文档类 PR 跳过机制

在 `ci.yml` 的 `changes` 作业与 `build-desktop.yml` 的 `scope` 作业中，为避免纯文档或无关子项目 PR 消耗大量构建与打包配额，会先执行 `scripts/ci-scope.cjs` 输出 **5 个布尔维度**（`run`、`format`、`server`、`worker`、`desktop`）：

| 输出维度  | 触发条件与路径分类                                                                                                                                                                                       | 消费工作流 / 作业                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `run`     | 存在任意非纯文档路径（非 `README*.md`、`*.md` 或 `docs/**`）时为 `true`；仅含文档变更时为 `false` 并跳过重型主 CI 作业（`tests`、`node_tests`、`build`）。                                               | `ci.yml`（完整 `quality`、`tests`、`node_tests`、`build`） |
| `format`  | `scripts/ci-scope.cjs` 对所有变更集（含纯文档 PR 与非 PR 事件）始终无条件输出 `true`（`ci.yml` 亦将空值兜底为 `'true'`），确保纯文档 PR（`run == false`）时 `quality` 仍以轻量 `format:check` 模式运行。 | `ci.yml`（`quality` 轻量 `format:check` 模式）             |
| `server`  | 命中 `server/**` 或 `.github/workflows/ci.yml` 等工作流配置时为 `true`。                                                                                                                                 | `ci.yml`（`subprojects` 后端门禁/测试/构建步骤）           |
| `worker`  | 命中 `cloudflare-worker/**` 或 `.github/workflows/ci.yml` 等工作流配置时为 `true`。                                                                                                                      | `ci.yml`（`subprojects` Worker 类型检查步骤）              |
| `desktop` | 命中前端、Electron、构建打包配置或桌面工作流相关路径时为 `true`；仅改文档或纯后端/Worker 时为 `false` 以跳过桌面打包矩阵。                                                                               | `build-desktop.yml`（`web`、`build`、`build-macos`）       |

- **可信基线执行**：对于 `pull_request` 事件，工作流通过 `git cat-file blob "${PR_BASE_SHA}:scripts/ci-scope.cjs"` 从基线分支读取脚本执行，防止不可信 PR 篡改范围判断逻辑；若读取失败或缺少 `PR_BASE_SHA`，安全降级为全部输出 `true`（全量运行）。
- **非 PR 事件全量运行**：`push`（如 `main` 分支与版本标签）及手动触发永远输出全部维度为 `true`。
- **判定规则**：使用 `git diff --no-renames --name-only -z <base>...<head>`（禁用重命名检测，防止把代码移入 `docs/` 被误判为纯文档）。仅当变更列表非空且**所有**路径满足 `isDocsPath`（`README.md`、`README_zh.md`、任意 `.md` 文件或 `docs/` 下文件）时，输出 `run=false`；无论变更路径如何（含纯文档 PR）始终输出 `format=true`，使纯文档 PR 跳过重型构建与测试但仍阻断格式错误。

本地验证当前分支的五维范围输出：

```bash
GITHUB_EVENT_NAME=pull_request PR_BASE_SHA=origin/main PR_HEAD_SHA=HEAD node scripts/ci-scope.cjs
# 仅含文档变更时输出: ci-scope: run=false format=true server=false worker=false desktop=false
```

---

## 3. 质量门禁脚本与本地复现命令

`quality` 作业按快慢顺序依次执行以下门禁，贡献者在提交 PR 前可按相同顺序在本地复现（另见 [AGENTS.md](../AGENTS.md)）。此外，仓库配置了 **Husky**（`.husky/pre-commit`）与 **`lint-staged`** 提交前钩子：执行 `git commit` 时自动对暂存的 `*.{ts,tsx,js,jsx,mjs,cjs}` 运行 `prettier --write` 与 `eslint --no-warn-ignored --max-warnings=0`，对 `*.{json,css,html,md,yml,yaml}` 运行 `prettier --write`，使本地提交前门禁与远程 CI 的 ESLint / Prettier 覆盖范围保持一致，提前拦截格式与规范错误。

| 门禁步骤                    | 脚本 / 工具                                         | 校验内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | 本地复现命令                                                            |
| --------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| **Prettier 格式化检查**     | `prettier --check .`                                | 校验全仓受支持文件的格式一致性；CI 中任何未格式化文件均会直接阻断（本地可用 `npm run format` 自动格式化）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `npm run format:check`                                                  |
| **前端分层边界**            | `scripts/check-boundaries.cjs`                      | 校验 [ADR 0001](./adr/0001-frontend-layering.md) 五层依赖方向、禁止 View 导入业务服务、禁止 `application/` 依赖 React/DOM/Store/Service、禁止在 Feature 根目录直放 `use*.ts(x)`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `npm run check:boundaries`                                              |
| **PR 发布文件保护**         | `scripts/check-pr-release-files.cjs`                | 仅 PR 运行：阻止普通贡献者修改根/服务端 `package.json` 或 lockfile 的 `version` 字段及 `versions/version-info.xml`（发布版本仅限维护者在 `main` 操作）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `npm run check:pr-release-files -- --base origin/main --head HEAD`      |
| **社区插件注册表**          | `scripts/check-plugin-registry.cjs`                 | 校验 `registry/` 下社区插件注册表的 JSON Schema 与语义完整性。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `npm run check:plugin-registry`                                         |
| **i18n 完整性与硬编码门禁** | `scripts/check-i18n.cjs`                            | 全量校验 `src/locales/` 下全部内置语言键一致性；传入 `--base`/`--head` 时额外启用 PR Diff 模式，拦截新增未国际化的中文/英文硬编码 UI 文案、ARIA 表达式属性（`aria-label`、`aria-description`、`title`、`closeLabel`）中的硬编码字面量、缺失 `_one`/`_other` 复数键、未翻译照抄文案、直接导入 `date-fns/locale` 或裸 `.toLocaleString()`。                                                                                                                                                                                                                                                                                                                                                              | `npm run check:i18n -- --base origin/main --head HEAD`                  |
| **ESLint（零警告）**        | `eslint . --max-warnings=0`（`eslint.config.js`）   | 严格零警告代码规范检查，含针对分层边界的 `no-restricted-imports` 与 `no-restricted-syntax` 规则、禁止 UI 文件使用 `/language$/i === 'zh'`（或 `!== 'zh'`）硬编码语言分支的规则，以及新增两类阻断式规则：<br>• **`BANNED_RAW_ERROR_EXPOSURE_SELECTORS`**（PR #948）：禁止向 `toast()` / `setError()` 直接传递原始 `error.message` 或 `String(error)`，强制改用 `userFacingError` 工具并将详情记录至诊断日志；<br>• **`BANNED_LOW_CONTRAST_TEXT_SELECTORS`**（PR #958）：禁止对可读语义文字色（`text-muted-foreground/*`、`text-tertiary/*`、`placeholder:text-tertiary/*` 或低于 80% 的 `text-overlay-foreground/*`）施加低透明度修饰符，保障 32 套主题调色板满足 WCAG 2.2 SC 1.4.3（>= 4.5:1）对比度。 | `npm run lint`                                                          |
| **TypeScript 增量类型检查** | `tsc -b --noEmit`                                   | 检查根工程全部多 tsconfig 引用项目（见第 4 节）；CI 缓存 `*.tsbuildinfo` 与 `node_modules/.tmp` 加速增量类型检查。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `npm run typecheck`                                                     |
| **工作流静态检查**          | `actionlint` (`1.7.12` SHA-256 校验) + `shellcheck` | 检查 `.github/workflows/*.yml` 语法、表达式与内联 Shell 脚本质量。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `actionlint -ignore 'unexpected key "queue" for "concurrency" section'` |
| **4 项阻断式依赖安全审计**  | `npm audit --audit-level=high`                      | 在 `quality` 作业内对 4 个包树执行全量阻断式高危漏洞审计：根项目（`npm run audit:deps`）、`server`、`cloudflare-worker`、`scripts/ui-preview`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `npm run audit:deps` 及各子目录 `npm audit --audit-level=high`          |
| **打包体积门禁**            | `scripts/check-bundle-size.cjs`                     | 在 `npm run build` 末尾执行，校验生产构建产物（含 legacy 入口）未超体积预算（`<= 3000 KiB`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `npm run build`                                                         |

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

| 测试类别                    | 执行命令                                                                     | 覆盖范围与说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **前端 Vitest 全量 / 分片** | `npx vitest run` / `node scripts/run-vitest-shard.cjs 1/5`（`2/5` 至 `5/5`） | 基于 `vitest.config.ts`（`jsdom` 环境 + `src/test/setup.ts`）运行前端组件、Hook、Store、Service 与契约测试。CI 中通过 `scripts/run-vitest-shard.cjs` 按路径权重（`src/components/` 高权重）与文件字节大小贪心均衡拆分为 5 个并行分片。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Node 原生测试总入口**     | `npm run test:node`                                                          | CI 中由独立的 `Node tests`（`node_tests`）作业与 Vitest 分片并行执行，串联以下 6 个子套件：<br>• `test:electron:unit`：自动发现 `electron/*.test.js`（含 `releaseDownloader.test.js` 及原 `test:electron:mcp`、`test:electron:diagnostics` 覆盖的全部顶层 Electron 测试；`test:electron:mcp` 与 `test:electron:diagnostics` 保留为本地定向调试命令）<br>• `test:electron:plugins`：`electron/plugins/*.test.js`<br>• `test:update-version`：`scripts/update-version.test.cjs`<br>• `test:ci-gates`（16 项）：`check-pr-release-files`、`check-release-version`、`check-i18n`、`check-plugin-registry`、`fullstack-compose-env`、`ci-scope`、`select-macos-runner`、`open-gatekeeper-friendly`、`check-docker-config`、`check-docker-latest-eligibility`、`check-onnx-ci-env`、`check-modern-polyfills`、`check-electron-tests-wired`、`check-lint-staged`、`check-eslint-coverage`、`run-vitest-shard`<br>• `test:deploy-vector`：`scripts/deploy-vector.test.mjs`<br>• `test:ui-preview`：`scripts/ui-preview` 单元测试 |
| **前端 + Node 组合**        | `npm run test:run`                                                           | 顺序执行 `vitest run && npm run test:node`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **后端测试**                | `cd server && npm test`                                                      | 基于 Vitest + `supertest` 运行后端路由、SQLite 迁移、多账号连接池、ETag 同步与 MCP 服务端测试。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **实时 AI 评估（手动）**    | `npm run eval:live`                                                          | 显式注入 `REPO_CHAT_EVAL_LIVE=1` 运行 `vitest.eval.config.ts`，不纳入默认 CI。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

---

## 5. 桌面构建发布流水线与分层动态 macOS Runner 选池

GitHub 托管的单个 macOS Runner 池在高峰期容易出现长达 15–30 分钟的排队甚至被调度器取消。`.github/workflows/build-desktop.yml` 配合零依赖脚本 `scripts/select-macos-runner.cjs` 与复合动作 `.github/actions/build-desktop-app/action.yml` 实现了全平台桌面打包、三层稳定性动态选池、单作业 macOS 构建、汇总门禁及来源证明发布链路：

```mermaid
flowchart LR
  Scope["scope<br/>ci-scope.cjs (desktop)<br/>select-macos-runner.cjs (三层分层选池 primary)"]
  Web["web<br/>构建 web-dist 并校验版本与相对路径"]
  BuildLW["build<br/>Linux (ubuntu-24.04 AppImage)<br/>Windows (x64 &amp; arm64 双原生 NSIS)"]
  MacOS["build-macos<br/>macos_primary · continue-on-error: false<br/>macOS (x64 &amp; arm64 双架构 DMG)"]
  Gate["desktop-status<br/>needs scope/web/build/build-macos<br/>要求 web / build / build-macos 全绿"]
  Release["release (仅 v* 标签)<br/>needs scope/web/build/build-macos/desktop-status<br/>严格复制产物 + 五份架构安装包完整性校验<br/>Draft Release 校验 + 无空格安全文件名门禁<br/>SHA256SUMS.txt + attest-build-provenance"]

  Scope -->|"desktop == true"| Web
  Scope -->|"desktop == true"| BuildLW
  Scope -->|"desktop == true"| MacOS
  Web -.->|"web-dist 产物轮询拉取"| BuildLW
  Web -.->|"web-dist 产物轮询拉取"| MacOS
  Web --> Gate
  BuildLW --> Gate
  MacOS --> Gate
  Gate -->|"refs/tags/v*"| Release
```

### 5.1 打包矩阵与 `build-desktop-app` 复合动作

- **无空格安装包命名（`electron-builder.yml`）**：保留 `productName: GitHub Stars Manager`、`nsis.shortcutName`、`dmg.title`、`afterPack` 与 `dmg.contents`（确保 `GitHub Stars Manager.app` 与 `scripts/mac/Fix Damaged App.command` 路径契约不变），同时在顶层配置 `artifactName: '${name}-${version}-${arch}.${ext}'`、在 `nsis` 段配置 `artifactName: '${name}-setup-${version}-${arch}.${ext}'`，使全部安装包在打包阶段直接产出无空格、含架构标识且与 GitHub Releases 资产名一致的文件名。
- **Windows 与 macOS 双架构安装包**：`electron-builder.yml` 为 Windows `nsis` 配置 `x64` 与 `arm64` 双原生架构独立安装包（`buildUniversalInstaller: false`），为 macOS `dmg` 配置 `x64` 与 `arm64` 双架构安装包。
- **复合动作加固（`.github/actions/build-desktop-app/action.yml`）**：
  - 按平台与架构分键缓存 Electron 与 `electron-builder` 依赖，避免跨架构缓存污染。
  - 在 `build` / `build-macos` 侧通过 `web-dist` 快速失败轮询等待前端产物就绪（若 `web` 作业已失败则立即中止等待）。
  - 在 `Verify packaged artifact` 步骤中对 Windows（`*.exe` 非 `*-arm64.exe` 与 `*-arm64.exe`）和 macOS（`*.dmg` 非 `*-arm64.dmg` 与 `*-arm64.dmg`）分别执行双架构存在性断言，保留 macOS DMG 挂载、`Fix Damaged App.command` 可执行检查、`.app` 存在性检查与 `codesign --verify --deep --strict` 校验，并新增 **GitHub 安全文件名门禁**（拦截 `release/` 下任何含空白字符或不符合 `^[A-Za-z0-9._-]+$` 的安装包文件名）。
  - 在 Linux 打包后通过 `xvfb-run` 执行 10 秒桌面端启动冒烟测试，提前拦截原生依赖或启动崩溃问题。

### 5.2 稳定性三层分层与别名映射

- **默认优先级（`DEFAULT_MACOS_POOLS`）与三层稳定性划分（`POOL_TIERS`）**：
  - **第一层（Intel GA 池，基线扣分 `0`）**：`macos-15-intel`、`macos-26-intel`。高可用默认首选（`electron-builder` 可在任意 macOS Runner 上交叉打包 `x64` 与 `arm64` 双架构 DMG）。
  - **第二层（arm64 GA 池，基线扣分 `20`）**：`macos-15`、`macos-26`。仅在全部 Intel GA 池发生容量故障或严重排队时自动降级启用。
  - **第三层（预览池，基线扣分 `40`）**：`xcode-27`。仅在全部 GA 池（Intel + arm64）均退化时才晋升为主池。
- **标签别名（`LABEL_ALIASES`）**：`macos-latest` 映射至 `macos-26`，使历史上运行在 `macos-latest` 的容量取消记录能立即计入 `macos-26` 的惩罚分。

### 5.3 遥测评分算法（`rankMacosPools`）

`scope` 作业（拥有 `actions: read` 权限，且在 PR 场景下同样通过 `git cat-file blob "${PR_BASE_SHA}:scripts/select-macos-runner.cjs"` 从基线分支读取执行）查询过去 **24 小时**（`DEFAULT_LOOKBACK_MS`）内最多 **20 次** `build-desktop.yml` 运行的作业记录（单次 API 请求超时 `5s`；作业明细请求按每批最多 5 个并发分批拉取），按时间衰减权重（`[0.25, 1.0]`）计算每个池的综合得分：

`score = successBonus - tierPenalty - queuedPenalty - capacityPenalty - latencyPenalty - archCongestionPenalty`

- **稳定性分层基线扣分（`tierPenalty`）**：第一层 `0`、第二层 `20`、第三层 `40`。与上限为 `15` 的 `successBonus` 配合，并按“健康池优先、健康池内层级优先、同层按综合分排序”的规则排序，确保低层池的成功加分或同架构拥堵软惩罚永远无法反超健康的高层池。
- **排队惩罚（`queuedPenalty`）**：仍在 `queued` 状态的作业施加 `40` 起步、每排队 2 分钟加 `10`、上限 `80` 的惩罚。
- **容量与断连失败惩罚（`capacityPenalty`）**：未完成任何步骤即被 `cancelled` 或 `failure` 且等待 ≥3 分钟（或未启动）的作业，以及因运行器通信中断/失联导致异常失败的作业，均视为运行器池基础设施故障并施加降权惩罚（`60 * weight`，若该池此后已有更近期的健康成功构建，旧惩罚减半以便恢复回流），促使后续构建优先避开故障池；已完成部分步骤后被取消的作业视为 PR 并发覆盖，不予惩罚。
- **高排队延迟惩罚（`latencyPenalty`）**：启动前排队阈值提升至 **≥360 秒（6 分钟）**，避免 3–5 分钟常规排队导致健康 Intel GA 池被降权；超过阈值后按分钟阶梯扣分且总上限为 `15`。
- **同架构拥堵惩罚（`archCongestionPenalty`）**：根据同一 CPU 架构（arm64 或 x64）下其他候选池的排队与容量惩罚按系数 `0.25` 传导扣分（上限 `25`），促使选池在同架构整体拥堵时同层分散；该软惩罚不会让低层池反超健康的高层池。
- **健康成功加分（`successBonus`）**：排队 <360 秒且 `success` 的作业加 `10 * weight`（上限 `15`），仅用于同层优选与故障恢复，无法跨层反超。

脚本保持零外部依赖与向后兼容输出（`primary`、`fallback`、`ranked`）；若 GitHub API 失败、限流或超时，脚本按默认池序安全降级（`primary=macos-15-intel`）并始终以退出码 `0` 结束，工作流脚本不可用或异常退出时由 `write_defaults` 兜底输出 `primary=macos-15-intel`。

### 5.4 单作业 macOS 构建、`desktop-status` 门禁与发布护栏

1. **单作业 macOS 构建（消除 `cancelled` 误报）**：
   - `build-macos` 运行在 `needs.scope.outputs.macos_primary`，配置 `continue-on-error: false` 与 60 分钟作业超时（Checkout 10 分钟 / Build 50 分钟）。移除此前无法屏蔽 `cancelled` 结论的 `continue-on-error: true` 与 `build-macos-fallback` 双作业结构，使 `Build Desktop App` 工作流结论与 `Desktop build gate` 100% 一致；若主池偶发容量取消，取消记录将立即进入遥测，点击重跑即可依据 `capacityPenalty` 自动切换至健康池。
2. **汇总门禁（`desktop-status` / `Desktop build gate`）**：
   - `needs` 包含 `scope`、`web`、`build` 与 `build-macos`：当 `desktop=false` 时直接放行跳过；当触发桌面构建时校验所有必选平台（Linux、Windows `x64`/`arm64` 与 macOS `x64`/`arm64`）均成功，其中 macOS 直接依据 `needs.build-macos.result == 'success'` 判定，为分支保护与下游 `release` 作业提供单一稳定的状态检查入口。
3. **标签原子发布护栏（`release` 作业）**：
   - `needs` 包含 `scope`、`web`、`build`、`build-macos` 与 `desktop-status`，仅在 `refs/tags/v*` 且 **`desktop-status` 全平台门禁通过**（同时 `scope` 与 `web` 的版本号一致性校验 `scripts/check-release-version.cjs` 及相对资源路径断言均成功）后才运行，杜绝任一平台构建失败时发布残缺版本。
   - `Prepare release files` 步骤启用 `set -euo pipefail` 并显式 `-path ./release-files -prune` 排除目标目录后复制产物，不再使用 `2>/dev/null || true` 掩盖复制异常。
   - 对汇总产物执行**五份架构安装包完整性校验**（必须齐备 Linux `.AppImage`、Windows `x64` NSIS、Windows `arm64` NSIS、macOS `x64` `.dmg`、macOS `arm64` `.dmg` 共五份架构安装包），缺失任一安装包均直接拒绝发布。
   - 通过 `gh api --paginate` 分页查询仓库 Release 列表，强制校验该 Tag 已预先手动创建了**带非空正文的手写 Draft Release**。
   - 在生成 `SHA256SUMS.txt` 前执行**无空格安全文件名校验**（所有待发布文件名禁止包含空白字符且必须严格匹配 `^[A-Za-z0-9._-]+$`，避免 GitHub Releases 自动将空格替换为点号导致 `sha256sum -c SHA256SUMS.txt` 失配），随后生成并自检 `SHA256SUMS.txt`、通过 `actions/attest-build-provenance` 生成构建来源证明，最后附加安装包与校验和并将 Draft Release 转为正式发布（不覆盖手写 Release Notes）。
   - **部分失败保护与恢复**：若任一平台打包失败或 `release` 校验/上传中途失败，Release 始终保持 **Draft** 状态不会对外暴露残缺资产；维护者可在修复瞬态故障后直接在 GitHub Actions 点击 **Re-run failed jobs** 恢复构建并重新完成原子发布。
