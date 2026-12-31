# 进阶工作流指南：关系图谱、本地自动规则、本地工作区、离线片段与效率工具

本文档面向重度整理上千个 GitHub 星标的桌面端与工作台进阶用户，系统介绍 **仓库关系图谱**、**零成本本地自动规则引擎**、**桌面端内置本地工作区**、**AI 批量审核与命令面板**、**桌面端深链与书签捕获**、**Release 风险监控与定时摘要**、**本地离线代码片段与嵌套文件夹**，以及 **大规模工作流容错护栏** 的完整用法与内部约束。

- 相关文档：[系统总览架构](./architecture.md) · [WebDAV v2.0 原子备份与第三方无损迁移指南](./migration-and-backup.md) · [Electron 桌面端架构](./desktop-architecture.md) · [插件 v1 开发指南](./plugins/v1-development.md)

---

## 1. 仓库关系图谱视图（Graph View）

在仓库主工作台工具栏的视图切换控件中，除列表与网格外新增第 3 种 **`Graph`（关系图谱）视图**（`src/features/repositories/components/RepositoryGraphView.tsx` 与 `src/features/repositories/application/starGraph.ts`），基于高性能 **2D Canvas 力导向布局**直观呈现星标库知识网络。

### 核心能力与性能阈值

- **四维连边控制**：可按需开启或关闭 **分类（`category`）**、**标签（`tag`）**、**GitHub 主题（`topic`）** 与 **编程语言（`language`）** 四种维度的连边，快速发现跨分类的技术关联。
- **大规模星标自动折叠**：当当前星标总数超过 **`1,500` 个（`DEFAULT_AUTO_FOLD_THRESHOLD`）** 时，图谱自动折叠展示 Star 数排名前 **`600` 个（`DEFAULT_FOLDED_REPO_CAP`）** 的高星仓库以保持流畅帧率，顶部横幅提供**一键展开全部**按钮。
- **分类聚类胶囊与孤立节点筛选**：顶部聚类胶囊按分类汇总节点数，点击即可聚焦单一聚类；开启**仅看孤立节点**可快速找出尚未归类且缺少共享标签/主题的“孤岛”仓库。
- **图内搜索高亮与节点详情抽屉**：在图内搜索框输入关键词即时高亮匹配节点及其邻接边；点击任意仓库节点打开右侧详情抽屉，查看摘要、标签、连边邻居以及**相似仓库推荐**，支持平移、缩放与一键适应画布；当目标仓库因超过折叠阈值未展示时，图谱跳转会自动展开画布以确保节点可见（PR #950）。

### 1.1 关系图谱全键盘导航与无障碍操作（PR #957）

画布元素支持聚焦后全键盘操作，并通过 `aria-live` 实时播报缩放比例、聚焦节点与选中状态：

| 快捷键                 | 行为说明                                     |
| ---------------------- | -------------------------------------------- |
| `↑` / `↓` / `←` / `→`  | 按固定步长平移画布视口                       |
| `+` / `=` 与 `-` / `_` | 放大 / 缩小画布并播报当前缩放百分比          |
| `0`                    | 一键适应画布（Fit to Canvas）                |
| `]` / `PageDown`       | 顺序切换聚焦下一个仓库节点                   |
| `[` / `PageUp`         | 逆序切换聚焦上一个仓库节点                   |
| `Home` / `End`         | 跳转聚焦首个 / 最后一个仓库节点              |
| `Enter` / `Space`      | 选中当前聚焦节点、居中定位并打开右侧详情抽屉 |
| `Esc`                  | 依次关闭悬停提示卡片或当前节点详情抽屉       |

### 1.2 无障碍双栏分割拖拽与工作台体验增强（PR #950、PR #957）

- **通用无障碍分割条（`src/components/ui/SplitPaneResizer.tsx`）**：满足 WCAG 2.2（`SC 2.5.7` / `SC 2.1.1` / `SC 4.1.2`），提供 `role="separator"` 与实时 `aria-valuenow/min/max`，支持指针拖拽 + `rAF` 节流、双击重置、全键盘调节（`←`/`→`、`Shift+←`/`→`、`Home`/`End`、`Enter`/`0`），以及无需拖拽的单点「收窄 / 加宽 / 重置」伴生按钮组。
- **规则与本地工作区交互增强（PR #950）**：本地规则编辑器支持更丰富的条件即时校验与预览；本地工作区扫描预览引入竞态丢弃保护（过期预览结果不会覆盖新配置）；全局命令面板与智能视图查询链路进一步提速。

---

## 2. 零成本本地自动规则引擎

入口位置：**设置 → 常用设置 → 工作区 → 分类管理**（`LocalRulesSection`），由纯前端确定性规则引擎（`src/features/repositories/application/localRuleEngine.ts`）驱动，**完全不消耗 AI Token**，适合离线秒级整理明确可判定的仓库。

### 2.1 条件字段（9 个）

| 字段键名           | 含义                                                                       | 适用数据类型 |
| ------------------ | -------------------------------------------------------------------------- | ------------ |
| `language`         | 主要编程语言                                                               | 文本         |
| `topics`           | GitHub Topics                                                              | 字符串数组   |
| `name`             | 仓库短名                                                                   | 文本         |
| `full_name`        | `owner/repo`                                                               | 文本         |
| `description`      | 仓库简介                                                                   | 文本         |
| `license`          | 开源许可证 SPDX                                                            | 文本         |
| `stargazers_count` | Star 数量                                                                  | 数值         |
| `archived`         | 是否已归档                                                                 | 布尔值       |
| `adoption_status`  | 采用状态（`inbox` / `evaluating` / `in_use` / `reference` / `deprecated`） | 枚举文本     |

### 2.2 运算符（13 种）与 ReDoS 安全正则约束

| 类别 | 运算符键名                                                                                            | 说明                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 文本 | `equals`、`not_equals`、`in_list`、`contains`、`not_contains`、`contains_any`、`starts_with`、`regex` | 不区分大小写；`in_list` / `contains_any` 支持逗号、分号或换行分隔多值。 |
| 数值 | `gte`、`lte`、`between`                                                                               | `between` 使用主值与 `secondaryValue` 作为闭区间上下界。                |
| 布尔 | `is_true`、`is_false`                                                                                 | 用于判断 `archived` 等布尔属性。                                        |

> [!NOTE]
> **ReDoS 安全正则校验（`validateSafeLocalRuleRegex`）**：`regex` 运算符默认以忽略大小写（`i`）编译，正则长度上限 **`200` 字符（`MAX_LOCAL_RULE_REGEX_LENGTH`）**，并自动拒绝反向引用（`\1`–`\9`）、嵌套量词（如 `(a+)+`、`([a-z]+)+`）、相邻重复量词、连续 `.*` / `.+` 以及带量词的分支交替（如 `(a|aa)+`），防止恶意或误写正则阻塞主线程。

### 2.3 组合逻辑、5 种动作与双引擎协同

- **条件组合与短路**：每条规则支持 **`ALL`（全部满足）** 或 **`ANY`（任一满足）** 组合器，默认开启 `stopOnMatch`（命中后停止评估更低优先级规则），可自由调整规则顺序与启停状态。
- **5 种规则动作（`LocalRuleActionSet`）**：
  1. `assignCategory`：分配目标分类（自动尊重已锁定分类，不会覆盖锁定项）。
  2. `addTags`：增量追加一个或多个自定义标签。
  3. `lockCategory`：锁定该仓库分类，防止后续 AI 批量分析覆盖。
  4. `subscribeRelease`：自动加入 Release 订阅列表。
  5. `setAdoptionStatus`：自动设置仓库采用状态（`inbox` / `evaluating` / `in_use` / `reference` / `deprecated`），并同步更新 `adoption_updated_at`（支持通过 `LocalRuleUndoSnapshot` 完整回滚）。
- **演练预览（Dry-Run）与一键撤销**：执行前可运行演练预览查看命中数、分类变更、锁定跳过数、采用状态变更与新增标签明细；应用后生成 `LocalRuleUndoSnapshot` 快照，支持一键撤销该次批量变更。
- **同步后与 AI 分析前置双引擎协同（`LocalRuleSettings`）**：
  - **同步后自动执行（`autoRunAfterSync`）**：每次拉取 GitHub 星标完成后自动运行已启用规则，新收藏项目秒级归类。
  - **AI 分析前置过滤（`runBeforeAiAnalysis`）**：发起批量 AI 分类前先运行本地规则，已命中并锁定分类的仓库自动跳过 AI 调用，大幅节省 Token 与等待时间。

```mermaid
flowchart LR
  Trigger["触发入口<br/>手动运行 / 同步后自动执行 / AI 分析前置"] --> Eval["本地规则引擎<br/>9 字段（含 adoption_status）· 13 运算符"]
  Eval --> Match{"命中规则？"}
  Match -- "否" --> Next["继续下条规则 / 进入 AI 分析"]
  Match -- "是" --> Actions["执行 5 种动作<br/>assignCategory · addTags · lockCategory<br/>subscribeRelease · setAdoptionStatus"]
  Actions --> Adoption["采用状态流转<br/>inbox → evaluating → in_use<br/>→ reference / deprecated"]
  Actions --> Undo["记录 LocalRuleUndoSnapshot<br/>支持一键完整回滚"]
  Actions --> Stop{"stopOnMatch?"}
  Stop -- "是" --> Done["结束该仓库规则评估"]
  Stop -- "否" --> Next
```

---

## 3. 桌面端内置本地工作区（`builtin.local-workspace`）

仅在 **Electron 桌面客户端** 可用（无需手动安装第三方插件）。入口位于仓库页工具栏的**本地工作区计数入口**或全局命令面板中的**配置本地工作区**命令（`LocalWorkspaceConfigModal`）。

### 3.1 扫描规则与限制

- **扫描根目录**：最多配置 **20** 个本机代码根目录（如 `~/Projects`、`~/Workspace`）。
- **深度与数量上限**：默认递归扫描深度 **3**（上限 **6**），最多索引 **1,000** 个本地 Git 仓库；识别到 `.git` 目录或 worktree 指针文件后即读取 `origin` 远程 URL 与 `HEAD` 分支并停止向下递归。
- **自动忽略目录**：跳过所有以 `.` 开头的隐藏目录及 `node_modules`、`.git`、`.cache`、`.Trash`、`.venv`、`venv`、`dist`、`build`、`target`、`__pycache__`、`.next`、`.nuxt`、`.idea`、`.vscode`。

### 3.2 支持的编辑器与终端自动探测

`electron/plugins/localWorkspacePlugin.js` 启动时自动探测本机可用开发工具：

- **6 款主流编辑器**：**VS Code**（`code`）、**Cursor**（`cursor`）、**Windsurf**（`windsurf`）、**Zed**（`zed`）、**WebStorm**（`webstorm`）、**IntelliJ IDEA**（`idea`）（macOS 同时检查 `/Applications/*.app`）。
- **跨平台系统终端**：
  - macOS：`Terminal.app`、`iTerm2`、`Warp`
  - Windows：`Windows Terminal / PowerShell`（自动探测 `wt`）
  - Linux：`System Terminal`、`GNOME Terminal`、`Konsole`、`Alacritty`、`Kitty`
- **卡片与快捷操作**：匹配到本地已克隆仓库后，仓库卡片自动展示**已克隆分支徽章**（超长分支名自动截断防止布局溢出，悬停提示完整分支名与本地路径），并可在卡片溢出菜单或命令面板底栏一键**在编辑器中打开**、**在终端中打开**、**在文件管理器中定位**，对尚未克隆的仓库支持直接调用本机 `git clone` 克隆至默认目录。

---

## 4. AI 批量审核持久化恢复与命令面板增强

### 4.1 AI 批量审核草稿持久化与失败重试

- **按账号持久化最多 500 条草稿**：批量 AI 分类产生的审核草稿（`AiBatchReviewSheet`）自动按当前账号隔离持久化保存（最多保留 **500** 条），刷新页面或重启应用后不会丢失未审核进度，并在抽屉顶部展示本地草稿持久化提示横幅。
- **新建批次覆盖提醒**：若当前已有未应用的草稿，再次启动新批次 AI 分析前会先弹出提醒，避免误覆盖未审核结果。
- **独立失败项筛选与单条/批量重试**：审核抽屉新增 **`failed`（失败项）** 筛选标签，支持查看每条失败原因、一键**单条重试**或**批量重试全部失败项**，重试完成后直接更新草稿状态，无需重跑整个队列。

### 4.2 全局命令面板（`Ctrl/Cmd+K` / `CommandOrControl+Shift+K`）

- **状态徽章直览**：仓库搜索结果直接展示桌面端**本地已克隆分支徽章**（悬停显示完整路径）与**失联/归档状态徽章**。
- **底栏快捷动作**：选中任意仓库结果时，命令面板底部操作栏直接提供**在编辑器中打开**、**在终端中打开**、**复制仓库链接**等高频快捷按钮（同时保留全键盘快捷键导航）。
- **离线代码片段与嵌套文件夹检索**：支持直接按嵌套文件夹路径（如 `Shell/Docker`）或关键词 **`local` / `offline` / `本地` / `离线`** 过滤并定位本地离线代码片段，一键复制正文或直达编辑。
- **工作区与图谱直达命令**：内置切换仓库关系图谱、**配置本地工作区**、增量索引向量、刷新 Release 等系统级快捷命令。

---

## 5. 桌面端深链协议、浏览器书签向导与快速捕获

仅在 **Electron 桌面客户端** 提供完整原生集成，让你在浏览器阅读技术文章或浏览 GitHub 时零切换完成收藏、订阅与片段剪藏：

### 5.1 5 项 `github-stars-manager://` URL Scheme 动作

| 规范动作            | 允许别名                                                      | 典型用途与窗口行为                                                                          |
| ------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **`add-repo`**      | `add`、`add-repository`、`repo`、`star`                       | 添加或直接 Star 仓库（`star=true` 静默后台执行；`star=false` 唤醒窗口预览确认）             |
| **`batch-star`**    | `import-text`、`import-article`、`article`、`batch`、`import` | 提取文章/Markdown/文本中的 GitHub 链接并唤醒批量预览弹窗（正文上限 `10 MiB`）               |
| **`save-snippet`**  | `snippet`、`gist`、`save-gist`                                | 唤醒 `QuickSnippetSaveDialog` 保存本地离线代码片段或导入 GitHub Gist URL（正文上限 `1 MB`） |
| **`watch-release`** | `release`、`subscribe-release`                                | 静默订阅并追踪目标 GitHub 仓库的 Release 更新（不抢占前台焦点）                             |
| **`open-repo`**     | `open`、`view-repo`                                           | 唤醒主窗口并直接定位打开指定仓库详情                                                        |

### 5.2 4 按钮浏览器书签向导（`BookmarkletWizardCard`）

入口位置：**设置 → 常用设置 → 通用 → 桌面选项**。界面提供 **4 个预置浏览器书签脚本（Bookmarklet）**，可直接拖拽至浏览器书签栏或一键复制代码：

1. **一键速捕到 Stars Manager（`auto`）**：按当前页面类型智能自动分发——`gist.github.com` 路由至 `save-snippet`、GitHub `/releases` 页面路由至 `watch-release`、GitHub 仓库页路由至 `add-repo&star=true`、其他页面或选中文本路由至 `batch-star`。
2. **订阅 Release（`watch-release`）**：将当前页面 URL 发送至 `watch-release`，静默加入 Release 监控追踪列表。
3. **保存代码片段（`save-snippet`）**：在 `gist.github.com` 直接导入当前 Gist URL，在其他网页将选中文本（未选中时使用当前页面 URL）与页面标题发送至桌面端 `QuickSnippetSaveDialog`。
4. **定位仓库（`open-repo`）**：将当前 GitHub 仓库 URL 发送至 `open-repo`，唤醒主窗口并直接定位打开对应仓库详情。

### 5.3 窗口聚焦剪贴板检测与多显示器窗口记忆

- **剪贴板链接检测横幅（默认关闭）**：在「桌面选项」开启后，每次切换回应用主窗口时仅在窗口聚焦瞬间检查剪贴板，识别显式 GitHub 仓库 / Release 或 `gist.github.com` 链接（自动忽略裸 `owner/repo` 文本防止误触发），通过顶部 **`ClipboardLinkBanner`** 提供一键收藏、订阅 Release 或唤起 **`QuickSnippetSaveDialog`** 保存为本地片段。
- **多显示器窗口几何记忆（`window-state.json`）**：窗口位置、尺寸与最大化状态以 **`300 ms`** 防抖自动持久化；拔插外接显示器导致坐标越界时自动按多显示器可见工作区钳制或回退至主屏居中，避免窗口“飞出屏幕”。

---

## 6. Release 风险监控、AI 定时摘要与 Fork 分支管理

### 6.1 CVE / GHSA 安全信号与破坏性变更过滤

- Release 时间线与单仓库发布抽屉自动扫描发版日志，识别 **`CVE-*` / `GHSA-*`** 安全通告与 **`BREAKING CHANGE`** 破坏性变更信号，在卡片头部展示高亮风险徽章。
- 时间线过滤栏支持一键仅看含安全公告或破坏性变更的 Release，帮助你在升级依赖前快速锁定高风险版本。

### 6.2 Release 定时摘要（`ReleasePeriodicDigestDrawer`）

- 入口位于 Release 时间线顶部工具栏的 **「定时摘要」** 按钮：支持按 **每日（Daily）** 或 **每周（Weekly）** 周期汇总近期 Release 变更（含安全与破坏性变更重点提取）。
- 抽屉内支持点击条目**快捷跳转至对应 Release**、一键**重新生成摘要**、直接**推送至已配置的 Webhook 通道**、配置定时调度计划；未配置 AI 模型时自动降级为**本地规则回退摘要**，保证离线可用。

### 6.3 本地优先 Webhook 校验、诊断与一键重发

- **本地优先定位（无 SSRF 限制）**：Webhook 推送遵循纯本地/自托管优先设计，**原生支持 `localhost`、`127.0.0.1`、内网/局域网地址与纯 HTTP 端点**，仅校验 URL 格式与必填凭据（如 Telegram 渠道同步校验 `Chat ID`），不做外网白名单或 SSRF 拦截。
- **分类错误诊断与一键重发**：单次投递内置 **`15s` 超时控制**，投递历史按错误类别（网络不可达、超时、HTTP 状态码、鉴权失败等）展示可读诊断，并提供失败记录**一键重发**按钮（桌面端经主进程 `releaseMonitor:resendWebhook` 直发）。

### 6.4 Fork 卡片独立分支管理与取消置顶

- 在 Fork 管理视图中，每张 Fork 卡片直接提供独立的 **「管理分支」** 与 **「取消置顶」** 操作按钮，无需层层展开菜单即可快速增删置顶监控分支（单仓库最多追踪 5 个非默认分支）或取消对非默认分支的置顶追踪。

---

## 7. 本地离线代码片段库与 6 级嵌套文件夹

入口位于 **Gist / 代码片段** 视图，让你在无网络或无需上传至 GitHub 的场景下同样拥有完整的代码片段管理体验：

- **独立离线持久化与一键发布**：离线代码片段与嵌套文件夹树分别存储于独立的 IndexedDB（`github-stars-local-snippets` 与 `github-stars-gist-folders`），支持完全离线新建、编辑、搜索与复制；随时可在片段卡片或详情页点击**一键发布为 GitHub Gist**（可选 Secret 或 Public）。
- **最多 6 级嵌套文件夹树与安全删除重挂**：侧边栏支持创建最多 **6 级深度**的嵌套文件夹；删除非空文件夹时不会删除内部片段或子目录，而是将其安全重挂至上级文件夹（根目录则回退至未归类）。
- **单条与批量移动**：支持在卡片菜单单独移动文件夹，或在勾选多条片段后通过底部批量工具栏一键批量归入目标文件夹。

---

## 8. 大规模工作流容错与防误操作护栏

针对上千星标与高频 GitHub API 调用场景，工作台在多处关键路径内置容错与防误操作保护：

- **活跃 Fork 探索（>50 Fork 智能采样与限流恢复）**：当目标仓库的 Fork 总数超过 **`50`** 时，探索弹窗自动提供 **「按最高星标（Top Stars）」** 或 **「按最新更新（Newest）」** 采样模式控制 API 配额消耗；若途中触发 GitHub 速率限制支持断点恢复与**单条失败重试**，点击取消扫描时会保留已发现结果并给出本次批处理汇总。
- **智能视图已删除分类回退横幅**：若某个已保存智能视图引用的自定义分类后续被删除，切换至该视图时顶部会展示明确的回退提示横幅，并提供**一键更新视图**按钮移除失效引用。
- **仓库健康度面板缓存快照重试条**：当实时拉取提交活跃度或安全公告遇到网络波动时，面板保留上次成功拉取的本地缓存快照并在顶部展示重试条，支持一键重拉而不清空已有展示。
- **批量取消星标不可逆警告与归档跳过计数**：在星标治理向导执行批量取消星标前明确提示该操作在 GitHub 端不可逆，并在批量执行结束后清晰汇报成功数、失败数以及自动跳过的已归档/不可达仓库数量。
