# 进阶工作流指南：关系图谱、本地自动规则、本地工作区与效率工具

本文档面向重度整理上千个 GitHub 星标的桌面端与工作台进阶用户，系统介绍 **仓库关系图谱**、**零成本本地自动规则引擎**、**桌面端内置本地工作区**，以及 **AI 批量审核持久化恢复与命令面板快捷动作** 的完整用法与内部约束。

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
- **工作区与图谱直达命令**：内置切换仓库关系图谱、**配置本地工作区**、增量索引向量、刷新 Release 等系统级快捷命令。
