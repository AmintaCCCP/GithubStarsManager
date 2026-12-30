# WebDAV v2.0 原子备份与第三方无损迁移指南

本文档面向使用 **GitHub Stars Manager**（PC 桌面端与自托管 Web 端）管理大量星标数据的用户，系统说明 **WebDAV v2.0 统一备份与双栏快照恢复**、**6 种第三方星标无损迁移导入与批次撤销**，以及 **CSV / Markdown 快捷导出** 的完整机制与操作路径。

- 相关文档：[系统总览架构](./architecture.md) · [进阶工作流指南](./power-user-workflows.md) · [插件 v1 开发指南](./plugins/v1-development.md)

---

## 1. WebDAV v2.0 统一备份与原子恢复

入口位置：**设置 → 高级设置 → WebDAV 与后端 → WebDAV**（配置连接）与 **设置 → 常用设置 → 同步与备份 → 备份与导出**（手动备份与快照恢复）。

### 1.1 v2.0 备份结构与字段范围

`src/features/settings/application/workspaceBackup.ts` 将工作台完整状态序列化为统一 `version: "2.0"` JSON 快照（同时保持顶层字段向后兼容旧版 `v1.x` 备份读取），覆盖以下 4 大类数据：

| 类别                   | 包含字段                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **核心星标与分类数据** | `repositories`、`releases`、`customCategories`、`hiddenDefaultCategoryIds`、`defaultCategoryOverrides`、`categoryOrder`、`assetFilters`                                                                                         |
| **订阅与筛选状态**     | `releaseSubscriptions`、`releaseSourceSettings`、`readReleases`、`subscriptionChannels`、`searchFilters`                                                                                                                        |
| **服务与网络配置**     | `aiConfigs`、`activeAIConfig`、`aiCacheSettings`、`webdavConfigs`、`activeWebDAVConfig`、`proxyConfig`、`rpcDownloadConfig`、`routeMode`、`backendApiSecret`                                                                    |
| **界面与工作台偏好**   | `themeMode`、`themePresetLight`、`themePresetDark`、`language`、`headerMenuConfig`、`pluginCustomIcons`、`isSidebarCollapsed`、`releaseViewMode`、`releaseSelectedFilters`、`releaseSearchQuery`、`releaseExpandedRepositories` |

### 1.2 密钥脱敏与旧版快照兼容

- **默认脱敏保护（`includeKeysInBackup`）**：当「备份中包含密钥」处于关闭状态时，备份会自动将 `aiConfigs[*].apiKey`、`webdavConfigs[*].password`、`proxyConfig.password`、`rpcDownloadConfig.secret` 以及 `backendApiSecret` 替换为占位符 `***`（`MASKED_SECRET`），避免敏感凭据明文存入远端 WebDAV 网盘。
- **无损密钥保留**：恢复脱敏快照时，若快照中对应密钥为 `***` 或空值，原子恢复逻辑会保留当前本地已配置的真实密钥，不会用占位符覆盖有效凭据。
- **v1.x 兼容解析**：快照预览与恢复引擎可自动识别旧版 `v1.x` 快照并在右侧预览面板标注版本信息与实体统计。

### 1.3 双栏快照预览、单事务原子恢复与 `keepCurrentWebDAV`

打开 **恢复备份快照**（`BackupSnapshotPickerModal`）后，界面采用**双栏布局**：

1. **左栏（历史快照列表）**：列出 WebDAV 目录中按 **UTC ISO 格式**（`github-stars-backup-YYYY-MM-DDTHH-mm-ssZ.json`）命名的全部历史快照及其时间戳与体积。
2. **右栏（选中快照实时预览与校验缓存提示）**：选中任意快照后按需拉取并缓存摘要（`WorkspaceBackupSummary`），展示快照版本（`v2.0` / `v1.x`）、导出时间、仓库数、Release 数、自定义分类数、AI 配置数、WebDAV 配置数、资产过滤规则数、订阅频道数、是否包含 UI 偏好以及**是否已脱敏**状态徽章；同时通过受控快照校验缓存避免重复下载解析同一快照，并在预览区显式提示当前缓存校验状态（含切换快照时的竞态丢弃保护，PR #949）。
3. **保留当前 WebDAV 配置开关（`keepCurrentWebDAV`）**：默认**开启**。开启后，恢复历史快照时不会用快照内的旧 WebDAV 地址/账号覆盖你当前正在使用的 WebDAV 服务器连接，防止跨服务器恢复后失联。
4. **单事务原子恢复与后端保存去重**：点击确认恢复后，所有目标状态在单次原子提交中完成切换，避免中途失败导致半残状态；若同时接入多账号 Profile，仍受跨账号冲突保护约束。在后端同步与设置保存路径（`useBackendSettingsActions.ts`）中内置重复保存去重保护，避免连续触发相同配置写入（PR #949）。

---

## 2. 6 种第三方星标无损迁移向导

入口位置：**设置 → 常用设置 → 同步与备份 → 备份与导出 → 第三方迁移导入**（`MigrationImportWizardModal`）。

### 2.1 支持格式与字段映射表

内置迁移引擎基于 `MigrationProviderRegistry`（`src/plugins/migrationProviders.ts`）与 `src/features/migration/builtinImporters.ts`，上传文件或粘贴文本后自动运行 **0–100 置信度评分（`detect`）** 识别来源格式，也支持手动切换解析器：

| 来源格式                          | 扩展名              | 典型特征 / 识别依据                                         | 映射字段                                                                                                          |
| --------------------------------- | ------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **浏览器书签 HTML**               | `.html` / `.htm`    | Netscape Bookmark (`<DL><DT><H3>` / `<A HREF=...>`)         | GitHub 仓库链接 → `fullName`；书签文件夹层级 → `category` / `tags`；标题/备注 → `note`                            |
| **Astral JSON**                   | `.json`             | Astral 导出结构（含 `tags` 数组与仓库列表映射）             | 仓库名 → `fullName`；Astral 标签 → `tags`；笔记 → `note`；星标时间 → `starredAt`                                  |
| **OhMyStar / Starcat JSON**       | `.json`             | OhMyStar / Starcat 分类与标签 JSON 导出结构                 | 仓库标识 → `fullName`；分组/分类 → `category`；标签 → `tags`；备注 → `note`                                       |
| **Starfolio / GitHub Stars JSON** | `.json`             | Starfolio 或标准 GitHub REST API Stars 数组 JSON            | `full_name` / `html_url`、`description`、`language`、`stargazers_count`、`topics`、`starred_at`、自定义分类与笔记 |
| **Awesome Markdown**              | `.md` / `.markdown` | Markdown 标题分组（`## Category`）与 `- [name](url) - desc` | 标题分组 → `category`；链接 → `fullName`；行内描述 → `description` / `note`；反引号标签 → `tags`                  |
| **CSV**                           | `.csv`              | 含 `full_name` / `url` / `repo` 等常见表头的 RFC 4180 CSV   | `full_name`、`description`、`language`、`stargazers_count`、`custom_category`、`tags`、`note`、`starred_at`       |

### 2.2 仅增量无损合并规则（Add-Only）

`src/features/migration/migrationDiffEngine.ts` 的差异规划器（`buildMigrationDiffPlan`）在应用导入前会先展示变更预览（新增仓库、有更新的已存在仓库、无变化仓库、待新建分类），并严格遵循**仅增量无损原则**：

- **永不删除已有标签**：仅将导入项中的新标签合并追加到仓库现有标签集合。
- **永不覆盖已锁定或已有分类**：仅对未分类仓库写入导入分类；已存在分类或已锁定的分类保持不变。
- **个人备注采用追加模式**：已有备注不会被覆盖，导入备注以追加方式合并。
- **可选粒度控制与实时生效预览（PR #949）**：在向导确认步骤可按需勾选「添加新仓库」「合并标签」「合并分类」「合并备注」四项开关；切换任一开关或解析器时，`MigrationImportWizardModal` 会即时重算并刷新**实时生效差异预览**（实际将新增的仓库数、受更新仓库数、将新建的分类与跳过项），并具备输入切换竞态保护，确保展示结果与最终写入完全一致。

### 2.3 最近 20 个导入批次与一键撤销

每次成功应用迁移都会记录完整的变更快照（新增仓库 ID 列表、修改前仓库快照 `updatedRepoSnapshots`、新建分类 ID 列表），按账号持久化保存**最近 20 个导入批次**。在 **备份与导出** 面板的「最近导入批次」列表中，可对任意历史批次点击**一键撤销**，精准还原该批次新增的仓库、新建的分类以及被修改仓库的标签/分类/备注字段，不影响其他批次或手动编辑的数据。

---

## 3. CSV 与 Markdown 快捷导出

入口位置：**设置 → 常用设置 → 同步与备份 → 备份与导出**（由 `src/features/migration/builtinExporters.ts` 提供）：

| 导出格式                 | 输出文件名示例                       | 特性与安全细节                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CSV（RFC 4180）**      | `github-stars-YYYY-MM-DD.csv`        | 附带 **UTF-8 BOM** 确保 Excel 打开中文不乱码；导出 `full_name`、`html_url`、`description`、`language`、`stargazers_count`、`custom_category`、`ai_tags`、`custom_description`、`ai_summary`、`starred_at`、`pushed_at`；对以 `=`、`+`、`-`、`@`、`\t`、`\r` 开头的字符串单元格自动加前导 `'` **防止电子表格公式注入**。 |
| **Markdown（分组清单）** | `github-stars-grouped-YYYY-MM-DD.md` | 按 `custom_category` 排序分组的 Awesome 风格清单（`## Category (N)`），每条包含仓库链接、简介、个人备注与反引号标签。                                                                                                                                                                                                   |
| **Markdown（GFM 表格）** | `github-stars-table-YYYY-MM-DD.md`   | 标准 GitHub Flavored Markdown 表格（Repository / Category / Language / Stars / Tags / Description），自动转义 `\|` 与反斜杠，方便直接粘贴到文档或 Wiki。                                                                                                                                                                |

> [!TIP]
> 如需将每个仓库拆分为独立的 YAML Frontmatter 笔记文件并直接写入 Obsidian Vault 目录（保留 `<!-- GSM:AUTO-END -->` 后的手写内容），请使用桌面端 **Obsidian Exporter** 插件或在 **备份与导出** 中选择 Obsidian 多文件导出。
