<div align="center">

<img src="assets/readme/brand/logo.png" alt="GithubStarsManager Logo" width="72" />

# GithubStarsManager

**把上千个 GitHub 星标，变成真正搜得到、用得上的本地开源知识库。**

AI 自动摘要与分类 · 向量语义搜索 · 锚定提交的仓库问答 · 智能 Release 追踪 · MCP Agent 接入 · 桌面端插件生态

<p>
  <a href="README.md">English</a> &nbsp;|&nbsp; <b>简体中文</b>
</p>

<img src="assets/readme/hero.svg" alt="GithubStarsManager — 把上千个 GitHub 星标变成 AI 整理、可语义检索的本地开源知识库" width="100%" />

<p>
  <a href="https://github.com/AmintaCCCP/GithubStarsManager/releases"><b>⬇️ 下载桌面端</b></a>
  &nbsp;·&nbsp;
  <a href="#docker-自托管部署"><b>🐳 Docker 部署</b></a>
  &nbsp;·&nbsp;
  <a href="#快速开始与部署"><b>⚡ 快速开始</b></a>
  &nbsp;·&nbsp;
  <a href="#进阶集成与配置"><b>🧠 向量搜索与 MCP</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Usage"><b>🔌 插件文档</b></a>
</p>

<p>
  <img src="https://img.shields.io/badge/数据存储-100%25%20本地优先-success?style=flat&logo=database&logoColor=white" alt="100% 本地优先" />
  <img src="https://img.shields.io/badge/AI-支持多模型-blue?style=flat&logo=openai&logoColor=white" alt="AI 多模型支持" />
  <img src="https://img.shields.io/badge/平台-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Docker-purple?style=flat&logo=electron&logoColor=white" alt="全平台支持" />
  <img src="https://img.shields.io/badge/界面语言-11%20种语言-008080?style=flat" alt="11 种界面语言" />
  <a href="https://zread.ai/AmintaCCCP/GithubStarsManager"><img src="https://img.shields.io/badge/Ask_Zread-_.svg?style=flat&color=00b0aa&labelColor=000000&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB3aWR0aD0iMTYiIGhlaWdodD0iMTYiIHZpZXdCb3g9IjAgMCAxNiAxNiIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTQuOTYxNTYgMS42MDAxSDIuMjQxNTZDMS44ODgxIDEuNjAwMSAxLjYwMTU2IDEuODg2NjQgMS42MDE1NiAyLjI0MDFWNC45NjAxQzEuNjAxNTYgNS4zMTM1NiAxLjg4ODEgNS42MDAxIDIuMjQxNTYgNS42MDAxSDQuOTYxNTZDNS4zMTUwMiA1LjYwMDEgNS42MDE1NiA1LjMxMzU2IDUuNjAxNTYgNC45NjAxVjIuMjQwMUM1LjYwMTU2IDEuODg2NjQgNS4zMTUwMiAxLjYwMDEgNC45NjE1NiAxLjYwMDFaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik00Ljk2MTU2IDEwLjM5OTlIMi4yNDE1NkMxLjg4ODEgMTAuMzk5OSAxLjYwMTU2IDEwLjY4NjQgMS42MDE1NiAxMS4wMzk5VjEzLjc1OTlDMS42MDE1NiAxNC4xMTM0IDEuODg4MSAxNC4zOTk5IDIuMjQxNTYgMTQuMzk5OUg0Ljk2MTU2QzUuMzE1MDIgMTQuMzk5OSA1LjYwMTU2IDE0LjExMzQgNS42MDE1NiAxMy43NTk5VjExLjAzOTlDNS42MDE1NiAxMC42ODY0IDUuMzE1MDIgMTAuMzk5OSA0Ljk2MTU2IDEwLjM5OTlaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik0xMy43NTg0IDEuNjAwMUgxMS4wMzg0QzEwLjY4NSAxLjYwMDEgMTAuMzk4NCAxLjg4NjY0IDEwLjM5ODQgMi4yNDAxVjQuOTYwMUMxMC4zOTg0IDUuMzEzNTYgMTAuNjg1IDUuNjAwMSAxMS4wMzg0IDUuNjAwMUgxMy43NTg0QzE0LjExMTkgNS42MDAxIDE0LjM5ODQgNS4zMTM1NiAxNC4zOTg0IDQuOTYwMVYyLjI0MDFDMTQuMzk4NCAxLjg4NjY0IDE0LjExMTkgMS42MDAxIDEzLjc1ODQgMS42MDAxWiIgZmlsbD0iI2ZmZiIvPgo8cGF0aCBkPSJNNCAxMkwxMiA0TDQgMTJaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik00IDEyTDEyIDQiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgo8L3N2Zz4K&logoColor=ffffff" alt="Ask Zread" /></a>
  <a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRoLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" alt="LINUX DO" /></a>
</p>

<p>
  <a href="https://www.producthunt.com/products/githubstarsmanager?embed=true&utm_source=badge-featured&utm_medium=badge&utm_source=badge-githubstarsmanager" target="_blank"><img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1001489&theme=light&t=1754373322417" alt="GithubStarsManager - Product Hunt" width="220" height="48" /></a>
  &nbsp;
  <a href="https://trendshift.io/repositories/28489?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-28489" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/28489/daily?language=TypeScript" alt="GithubStarsManager - Trendshift" width="220" height="48" /></a>
</p>

</div>

---

## 演示视频

https://github.com/user-attachments/assets/ad3493a0-948a-4de5-8de1-4e9afc46ec4d

---

## 产品界面一览

星标越攒越多，真正需要时却记不起仓库名；订阅了上百个项目，每次发版都要在几十个安装包里手动翻找。GithubStarsManager 把**整理、检索、阅读、追踪、发现与扩展**收进一个清爽的本地工作台。

<div align="center">
  <img src="assets/readme/screenshots/repo.png" alt="GithubStarsManager 主界面：同步与 AI 分析双主按钮、Watch 收件箱入口、本地工作区已匹配计数与已克隆分支徽章、5 态采用状态徽章、版本演进徽章、卡片/列表/关系图谱三视图切换、星标总览与治理入口、问答历史与顶栏 Ctrl/Cmd+K 命令面板入口、侧边栏智能视图实时计数、自定义别名、卡片笔记徽章与 10 项可拖拽快捷操作栏" width="100%" />
  <br />
  <sub><em>桌面工作台主界面：工具栏提供「同步」与「AI分析」双主按钮、Watch 收件箱入口、本地工作区已匹配计数、卡片/列表/关系图谱三视图切换、「星标总览与治理」入口、「问答历史」与 <code>Ctrl/Cmd+K</code> 全局命令面板入口，侧边栏展示智能视图与实时计数，卡片呈现中文摘要、5 态采用状态徽章、版本演进徽章、已克隆分支徽章、自定义别名、笔记徽章与 10 项可拖拽快捷操作栏（含复制链接、查找相似仓库与探索活跃 Fork）。</em></sub>
</div>

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/search.png" alt="AI 语义搜索：展示 AI 搜索模式徽章、确定性搜索概览横幅、可开关命中理由以及逐卡匹配原因标签" width="100%" /><br />
      <b>按意图语义搜索，命中理由透明可查</b><br />
      <sub>自然语言检索自动展示 AI 搜索模式徽章、确定性概览横幅与可开关的逐卡命中理由，仓库名不含字面关键词也能精准召回。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/filter.png" alt="多维过滤器：按 5 态采用状态、仓库健康度事实、AI 分析状态、编程语言、支持平台、开源许可、标签、Star 区间与近 12 个月活跃度组合筛选" width="100%" /><br />
      <b>多维组合筛选，秒级切分上千星标</b><br />
      <sub>按 5 态采用状态（待评估 / 试用中 / 生产在用 / 仅参考 / 已弃用）、仓库健康度事实、支持平台、开源许可、Star 区间、近 12 个月活跃度、订阅状态与分类锁定自由组合过滤，并可一键存为可复用的智能视图。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/copilot.png" alt="仓库问答助手：支持单仓与全库问答范围切换、个人备注不外发隐私开关、锚定提交 @f5ab379 与行级可点击引用来源" width="100%" /><br />
      <b>全库 RAG 与锚定提交的仓库问答</b><br />
      <sub>支持单仓锚定提交问答与全库 RAG 问答一键切换，顶栏内置「个人备注不外发」隐私开关，透明展示检索轨迹与行级来源引用（悬停预览、点击跳 GitHub）。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/readme.png" alt="内置 README 阅读器：左侧自动目录、顶部多语言 README 文件切换与段落级原文/译文/双语对照阅读" width="100%" /><br />
      <b>内置双语 README 阅读器</b><br />
      <sub>自动生成目录、识别仓库自带的多语言 README，支持原文 / 译文 / 段落双语对照阅读，无需离开应用。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release.png" alt="Release 时间线：CVE/GHSA 安全通告与破坏性变更风险徽章、定时摘要抽屉入口、桌面端内置流式下载与 SHA-256 校验控件、内置「当前系统」资产过滤器、定时监控与推送入口、单仓库规则按钮与持久化 AI 总结控制" width="100%" /><br />
      <b>Release 追踪、风险信号、定时摘要与内置下载器</b><br />
      <sub>自动识别本机 OS 与芯片架构高亮推荐安装包，自动标记 <code>CVE</code>/<code>GHSA</code> 安全公告与 <code>BREAKING CHANGE</code> 破坏性变更并支持一键过滤，提供每日/每周 <b>Release 定时摘要</b>（离线自动降级本地规则摘要），支持整行点击调用桌面端内置流式下载器执行 4 态端到端 SHA-256 校验（<code>Verified</code> / <code>Unverified</code> / <code>Mismatch</code> / <code>Fetch Failed</code>）与 50 条持久化历史，或推送 aria2 RPC、跨版本对比、单仓库规则与后台 ETag 监控。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/discovery.png" alt="发现中心：默认开启趋势、热门发布、主题探索、仓库搜索与关注雷达（支持 30/60/90 天时间窗与共鸣/最新排序）共 5 个频道，桌面端显式平台下拉过滤、统一管理来源与顶部固定本地过滤栏" width="100%" /><br />
      <b>发现中心与精选技术雷达</b><br />
      <sub>内置 10 个发现频道（默认开启趋势、热门发布、主题探索、仓库搜索与关注雷达 5 个，其余 5 个可在「管理来源」按需开启）、桌面端显式平台筛选与自定义 RSS/Atom/JSON 订阅源，支持统一停止刷新与顶部固定过滤栏。</sub>
    </td>
  </tr>
</table>

<details>
<summary>🖼️ 更多界面 — Watch 收件箱、仓库健康面板、活跃 Fork 探索、关系图谱、本地工作区、自动规则、迁移导入、全库问答、星标总览、命令面板、多仓对比、AI 批量审阅、Release 监控、Fork、Gist 与设置（点击展开）</summary>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/watch-inbox.png" alt="Watch 收件箱抽屉：展示未读 GitHub 通知线程、通知原因徽章、仅看未读筛选、一键已读与直达原线程入口" width="100%" /><br />
      <b>Watch 收件箱（GitHub 通知聚合）</b><br />
      <sub>在工作台内集中处理未读 GitHub 通知，支持通知原因徽章、仅看未读筛选、一键标记已读、直达原线程与桌面后台通知提醒。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-health-sheet.png" alt="仓库发布与健康抽屉：展示 52 周提交活跃折线图、安全公告 CVE 告警、宽松协议 MIT 徽章、收藏版本至最新版本的演进标签与发版日志" width="100%" /><br />
      <b>仓库健康度面板与 52 周提交折线图</b><br />
      <sub>在发布抽屉中直观查看 52 周提交活跃走势、安全公告（CVE 告警）、协议分类徽章（宽松/传染性）与自收藏以来的版本演进。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-graph.png" alt="2D Canvas 星标关系图谱：按分类、标签、主题与编程语言连线聚类，支持键盘平移缩放与节点切换、仅看孤立节点筛选及可拖拽分栏详情" width="100%" /><br />
      <b>2D Canvas 星标关系图谱（键盘导航与可调分栏）</b><br />
      <sub>在仓库页切换至「关系图谱」视图，按分类 / 标签 / 主题 / 编程语言探索聚类，支持键盘平移/缩放/切换节点（<code>↑↓←→</code>/<code>WASD</code>/<code>+-</code>/<code>Tab</code>）、筛选孤立节点及拖拽调整详情分栏宽度。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/local-workspace.png" alt="本地工作区与 IDE 直达配置弹窗：展示本地扫描根目录、VS Code 与 iTerm2 启动器以及已匹配的 5 个本地 Git 仓库" width="100%" /><br />
      <b>本地工作区与 IDE / 终端直达（桌面端）</b><br />
      <sub>扫描本地 Git 根目录并自动匹配星标仓库，在卡片与命令面板显示 <code>已克隆 · 分支</code> 徽章，一键在 VS Code、Cursor、JetBrains 或终端中打开。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/local-rules.png" alt="分类管理中的本地自动规则面板：展示 4 条确定性规则、预演执行按钮、新建规则入口与同步/AI 后自动运行开关" width="100%" /><br />
      <b>本地确定性自动分类规则</b><br />
      <sub>零 AI 成本按语言、主题、名称/描述正则或协议自动归类，支持「预演执行」预览命中结果、同步或 AI 分析后自动触发，并支持一键撤销。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/migration-import.png" alt="第三方星标迁移导入向导第 2 步差异预览：识别 Awesome Markdown 列表并展示匹配更新、新增仓库、新建分类与无损合并选项" width="100%" /><br />
      <b>第三方星标迁移导入向导（6 种格式）</b><br />
      <sub>支持从浏览器书签 HTML、Astral、OhMyStar/Starcat、Starfolio/GitHub Stars JSON、Awesome Markdown 与 CSV 无损迁入，内置差异预览与 20 批撤销。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/global-chat.png" alt="全库 RAG 问答界面：跨星标库自然语言检索问答、顶部范围切换器、个人备注不外发隐私开关与会话历史侧栏" width="100%" /><br />
      <b>全库 RAG 问答（跨星标库检索对话）</b><br />
      <sub>在全库范围内用自然语言提问并召回相关星标仓库，支持多仓引用、顶部「个人备注不外发」隐私开关及会话历史侧栏管理。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/star-analytics.png" alt="星标总览与治理双标签抽屉：展示 5 态采用状态分布、近 12 个月趋势、语言/分类/许可证分布图表与「失联与治理」清理标签页" width="100%" /><br />
      <b>星标总览与治理双标签抽屉</b><br />
      <sub>「星标画像」直观呈现 5 态采用状态分布、12 个月星标趋势与语言/分类/许可证分布；「失联与治理」支持导出失联或归档仓库 Markdown 清单、一键唤起「活跃 Fork 探索」及可中止分批安全取消星标向导。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/command-palette.png" alt="Raycast 风格全局命令面板：通过 Ctrl/Cmd+K 或桌面端 CommandOrControl+Shift+K 唤起，展示已克隆分支徽章与底部 IDE 打开、终端打开和复制链接快捷动作栏" width="100%" /><br />
      <b>Raycast 风格全局命令面板（<code>Ctrl/Cmd+K</code> / <code>CommandOrControl+Shift+K</code>）</b><br />
      <sub>随时随地按键唤起，5 组模糊与子序列检索直达星标仓库、Gist、智能视图与常用动作，支持已克隆分支徽章、一键 IDE/终端打开与复制链接/代码。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-compare.png" alt="多仓库并排对比面板：对比 3 个星标仓库的健康度指标矩阵、流式 AI 选型结论与 Markdown 报告导出" width="100%" /><br />
      <b>2–5 个仓库并排对比与 AI 选型结论</b><br />
      <sub>批量勾选 2–5 个仓库横向对比活跃度、协议、平台与社区健康指标，流式生成 AI 选型结论并支持多轮追问与一键复制 Markdown 报告。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/ai-batch-review.png" alt="AI 批量分类草稿审阅面板：展示本地草稿持久化横幅、分析失败计数、逐项重试按钮、手动覆盖分类下拉与底部重试失败项操作" width="100%" /><br />
      <b>AI 批量分类持久化审阅与失败项重试</b><br />
      <sub>草稿跨刷新/重启自动持久化保留；支持按分类变更 / 低置信度 / 已锁定 / 分析失败筛选，逐项或一键重试失败仓库，手动微调后应用并支持一键撤销。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release-monitor.png" alt="Release 监控抽屉：配置 30 分钟后台 ETag 轮询、定时摘要计划、免打扰时段、原生桌面通知与支持本地/局域网 HTTP、Telegram Chat ID 校验、分类错误诊断及一键重发的本地优先 Webhook 通道" width="100%" /><br />
      <b>Release 定时监控、本地优先 Webhook 与一键重发</b><br />
      <sub>开启后台 ETag 条件轮询、定时摘要计划、免打扰时段（跳过或结束后汇总）、桌面通知及 6 种本地优先 Webhook 模板（原生支持 <code>localhost</code>、局域网与纯 HTTP 端点，无 SSRF 限制），配备分类错误诊断与失败记录一键重发。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release-periodic-digest.png" alt="Release 定时摘要抽屉：展示按日/按周汇总的 Release 变更、CVE/GHSA 安全与破坏性变更重点、快捷跳转对应 Release、一键重新生成、推送 Webhook 与定时调度设置" width="100%" /><br />
      <b>Release 定时摘要（日/周报 AI 与本地规则回退）</b><br />
      <sub>按每日或每周周期自动汇总近期发版变更并突出安全与破坏性更新，支持快捷跳转对应 Release、重新生成、推送至 Webhook，未配置 AI 时自动回退本地规则摘要。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/bookmarklet-wizard.png" alt="通用设置中的桌面选项卡片：提供 4 按钮浏览器书签向导（一键速捕到 Stars Manager、订阅 Release、保存代码片段、定位仓库）、默认关闭的剪贴板链接检测开关与全局快捷搜索热键" width="100%" /><br />
      <b>4 按钮浏览器书签向导与剪贴板检测（桌面端）</b><br />
      <sub>将 4 个预置书签脚本（一键速捕 <code>auto</code>、订阅 Release <code>watch-release</code>、保存代码片段 <code>save-snippet</code>、定位仓库 <code>open-repo</code>）直接拖拽至浏览器书签栏（<code>auto</code> 按页面类型自动分发至 <code>add-repo</code> / <code>watch-release</code> / <code>save-snippet</code> / <code>batch-star</code>），并可按需开启窗口聚焦剪贴板链接检测。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/fork.png" alt="Fork 管理：卡片独立「管理分支」与「取消置顶」按钮、多分支置顶监控、内联上游 PR 追踪、只读定时巡检状态与设置入口、卡片内联差异预览、工作流变更徽章、分级错误提示、创建同步 PR 与卫生清理入口" width="100%" /><br />
      <b>Fork 独立分支管理、内联 PR 追踪与同步 PR</b><br />
      <sub>按 8 种同步状态（含上游缺失 <code>upstream_missing</code>）精准分类，卡片内置独立「管理分支」与「取消置顶」按钮，支持单仓库多分支置顶监控、内联上游 PR 追踪与差异预览、<code>30m</code>/<code>1h</code>/<code>3h</code>/<code>6h</code> 只读定时巡检与静默时段、防重创建同步 PR 及卫生清理向导。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/fork-hygiene-cleanup.png" alt="Fork 卫生清理向导：列出上游已归档与长期未修改候选仓库，提供推荐归档与受保护永久删除选项" width="100%" /><br />
      <b>Fork 卫生清理向导</b><br />
      <sub>自动筛选上游已归档或长期未修改的陈旧 Fork，一键批量安全归档，或经多重确认保护执行永久删除。</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="assets/readme/screenshots/ahead-fork-explorer.png" alt="活跃 Fork 探索弹窗：展示超过 50 个 Fork 时的按最高星标/最新更新采样控制、限流恢复、单条重试、领先上游的社区活跃 Fork 列表、共同祖先日期与提交哈希及领先/落后提交数" width="100%" /><br />
      <b>活跃 Fork 探索（&gt;50 Fork 智能采样与限流恢复）</b><br />
      <sub>为已归档或停更仓库发现社区活跃 Fork，支持超过 50 个 Fork 时按 <b>最高星标 / 最新更新</b>采样、限流恢复、单条失败重试与取消扫描批处理汇总，清晰展示共同祖先日期/提交哈希与领先/落后提交数。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist.png" alt="Gist 与本地离线片段库：展示本地离线代码片段与一键发布至 GitHub Gist、侧栏 6 级嵌套文件夹树、卡片一键复制正文按钮、侧栏置顶本地标签与底部浮动批量操作工具栏" width="100%" /><br />
      <b>Gist 与本地离线片段库（6 级嵌套文件夹）</b><br />
      <sub>在同步个人与星标 Gist 的同时支持独立本地离线片段（可一键发布为 GitHub Gist）、最多 6 级嵌套文件夹树（删除安全重挂与单条/批量移动）、卡片一键复制正文、<code>{{var}}</code>/<code>{{var:default}}</code> 模板填充与 Markdown/Mermaid/沙箱 SVG 预览。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist-revision-diff.png" alt="Gist 详情弹窗中的版本历史与双栏/单栏统一 Diff 对比视图" width="100%" /><br />
      <b>Gist 修订历史与分栏 / 统一 Diff</b><br />
      <sub>在详情弹窗直接回看每次提交的修订历史，并随时切换双栏对比或单栏统一 Diff 视图。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/settings.png" alt="设置中心与外观设置：2 大分组（常用设置与默认展开的高级设置）、9 分区侧边栏、实时搜索框、16 套内置主题（浅/深色独立配色）与卡片显示字段开关" width="100%" /><br />
      <b>2 级分组设置中心、16 套主题与卡片定制</b><br />
      <sub>常用设置与默认展开的高级设置 2 大分组、9 分区侧边栏内置实时搜索框，支持跟随系统浅/深色并独立记忆主题预设，自由开关卡片字段与 10 项可拖拽快捷操作按钮。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/ai.png" alt="AI 与搜索设置：AI配置子标签页支持多服务商切换、重构后的仓库问答数值草稿态预算控件与表单校验反馈及 README 翻译引擎" width="100%" /><br />
      <b>灵活的多模型 AI 与草稿态校验问答预算</b><br />
      <sub>接入主流或本地模型，精细调节并发数（1–10）、推理强度、工具调用、带草稿态校验反馈的仓库问答数值预算与 README 翻译引擎。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/onboarding.png" alt="首次使用渐进式单画布引导：选择同步范围（仅星标仓库或含 GitHub Lists）并一键开始同步或批量导入" width="100%" /><br />
      <b>首次使用渐进式单画布引导</b><br />
      <sub>零星标首屏统一在单画布内选择同步范围（仅星标 / 含 GitHub Lists），一键开始同步或从链接批量导入。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/deeplink-batch-preview.png" alt="桌面端 URL Scheme 批量预览弹窗：通过 github-stars-manager:// 协议自动提取文章中的 GitHub 仓库并预览" width="100%" /><br />
      <b>桌面端 URL Scheme 批量预览入库</b><br />
      <sub>从浏览器书签、Raycast 或脚本唤起 <code>github-stars-manager://batch-star</code>，自动提取正文中的 GitHub 链接并弹窗预览收藏。</sub>
    </td>
  </tr>
</table>

</details>

---

## 核心能力

<table>
  <tr>
    <td width="50%" valign="top">

**🤖 AI 整理、个人笔记、多仓对比与双语阅读**

- **星标同步与持久化 AI 批量分类复核**：全量同步星标支持**中途取消与实时进度反馈**；批量 AI 自动生成摘要、标签、支持平台与分类，支持 1–10 并发、**工具栏行内批处理进度与停止控制**、随时暂停/继续、锁定分类永不被 AI 覆盖，并提供**本地持久化审阅工作流**（草稿跨刷新/重启保留，按全部 / 分类变更 / 低置信度 / 已锁定 / 分析失败筛选、手动覆盖分类、**逐项或一键重试失败项**，并支持**一键撤销**上次批量应用）。
- **本地确定性自动规则与 2D 星标关系图谱**：零 AI 成本配置**本地自动分类规则**，支持 **9 种匹配字段**（含采用状态 `adoption_status`、语言、主题、名称/描述正则、许可证与 Star 数）与 **5 种动作**（含 `setAdoptionStatus`），内置**预演执行**、同步/AI 后自动运行与**一键撤销**；在仓库页切换至 **2D Canvas 星标关系图谱**（`卡片 / 列表 / 图谱`），支持完整**键盘导航**（`↑↓←→`/`WASD` 平移、`+/-` 缩放、`0` 复位、`Tab` 切换节点、`Enter` 聚焦、`Esc` 取消）与可拖拽详情分栏（`SplitPaneResizer`），按分类、标签、主题或语言探索聚类并筛选孤立节点。
- **采用生命周期、仓库健康面板、个人笔记、星标治理与活跃 Fork 探索**：为任意星标标记 **5 态采用状态**（待评估 / 试用中 / 生产在用 / 仅参考 / 已弃用），展示**版本演进徽章**（`starred_version` → 最新版）并在发布抽屉内嵌**仓库健康度面板**（52 周提交活跃折线图、CVE 安全公告、`classifyLicense` 协议分类徽章及网络异常时的**缓存快照重试条**）；支持**分栏实时预览 Markdown 笔记**与**自定义别名**（跨同步与后端 SQLite 持久化保留、纳入本地与 AI 检索、卡片展示笔记徽章），并通过桌面端可键盘搜索的 **CategoryCombobox** 快速归类；打开双标签 **星标总览与治理** 抽屉查看画像与采用状态分布图表（下钻筛选自动重置并附撤销提示）、导出失联/归档仓库 Markdown 清单、一键唤起 **活跃 Fork 探索**（超过 50 个 Fork 支持 **最高星标 / 最新更新采样**、限流恢复、单条重试与取消扫描批处理汇总，展示共同祖先日期/SHA 与领先/落后提交数）并运行可中止分批安全取消星标向导（附**不可逆警告与归档跳过计数**）；批量勾选 **2–5 个仓库**并排对比健康度事实，流式生成 **AI 选型结论与多轮追问**（系统提示词随界面语言原生输出中/英文、已有追问时重新生成先弹确认条、失败回合支持重试与输入恢复，并可一键复制 Markdown 报告）。
- **双语 README 与描述翻译**：内置近全屏 GitHub 风格 Markdown 阅读器（支持 GFM Alerts、KaTeX 公式、Mermaid 图表、自动目录与多语言 README 切换），提供原文 / 译文 / 双语对照及描述自动翻译。
- **从链接批量 Star、5 动作桌面 URL Scheme、书签向导与双语 Wiki**：粘贴文章、Markdown、URL 列表或 JSON，自动提取仓库、预览 README 并一次批量收藏最多 50 个项目（保留最近 10 条账号级历史）；Electron 桌面端支持 **5 项 `github-stars-manager://` 动作**（`add-repo`、`batch-star`、`save-snippet`、`watch-release`、`open-repo`）、通用设置内置 **4 按钮浏览器书签向导**与可选**窗口聚焦剪贴板链接检测**；按仓库语言一键直达 **Deepwiki（EN）** 或 **Zread（ZH）**。

</td>
    <td width="50%" valign="top">

**🧠 向量语义搜索、5 级名称优先与相似仓库**

- **Cloudflare Vectorize 语义检索**：将仓库描述或完整 README 嵌入为向量，支持**一键交互式部署向导**（`npm run deploy:vector`）、**增量索引**、**应用级单例后台向量索引进度指示器**与**向量维度自动检测**。
- **免重建索引重排序**：支持硅基流动 `BAAI/bge-reranker-v2-m3` 与 LLM 二次重排，切换策略无需重建向量库。
- **透明 AI 搜索与 5 级名称优先本地检索**：AI 搜索展示**模式徽章、确定性搜索概览横幅与可开关的卡片级命中原因**，无向量时自动回退「查询扩展 + 本地词法召回 + LLM 精选」三阶段检索（附未配置引导）；非 AI 关键词搜索采用 **5 级名称优先排序**，精准/前缀命中的仓库名与别名始终置顶。
- **查找相似仓库**：在任意卡片一键展开语义邻域（自动排除自身），支持**即时骨架加载、中途取消与失败重试**。

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

**💬 全库 RAG 与锚定提交的仓库问答助手**

- **双范围问答工作流**：支持跨整个星标库的 **全库 RAG 问答**（结合语义/词法检索输出多仓推荐与引用）以及单仓库**锚定提交问答**（README/文档快速路径、意图自动改写、显式证据校验与 **50 MB 本地快照缓存**），均支持实时流式输出与多深度控制（默认 / 快速 / 深度 / 不限）。
- **隐私开关三向同步、草稿态预算与全局问答历史**：「**不将个人备注发送至远程 AI 服务**」隐私开关在 **AI配置**、**向量搜索**（附已有向量需重建提示）与 **问答顶栏徽章** 之间三向实时同步；AI 问答数值预算支持草稿态编辑、表单校验与提交反馈，全库问答同步适配摘要来源；回答附带可点击的 `file:line` 行级引用并可检索 Release 与 Issues，在**全局问答历史抽屉**中可一键发起全库问答或跨仓库搜索、切换与清空历史会话。

> **能力边界说明**：全库 RAG 问答基于本地已同步的星标元数据与向量索引进行跨仓检索；单仓库问答则仍保持锚定提交的轻量级只读模式，不会索引整个仓库的全部代码，可能出现检索不完整或无法回答的情况。如需深度全仓代码分析、多文件推理、调试或改代码，请克隆到本地使用成熟的 Coding Agent。

</td>
    <td width="50%" valign="top">

**📡 智能 Release 追踪、定时监控与本地优先 Webhook**

- **内置「当前系统」过滤、跨版本对比与单仓库规则**：自动识别当前设备的操作系统与 CPU 架构（如 `macOS · Apple Silicon`）高亮推荐安装包；支持自定义关键词规则与黑名单、按规则指定必含/必排仓库、**单仓库预发布与正则过滤规则**、「仅显示最新版本」模式，以及仓库发布抽屉中的**版本列表与跨版本对比模式**（自动提取 Breaking Changes 并生成 AI 升级简报）。
- **多来源订阅、4 态 SHA-256 校验与统一刷新横条**：支持星标、Watch（附 Watch API 权限范围说明）与**多行批量导入自定义源**；刷新过程展示**统一可取消三阶段进度横条**（`preflight` → `hydrating` → `finalizing`），并在 `Ctrl/Cmd+K` 命令面板内置带运行中徽章的**刷新 Release** 快捷命令；支持**按当前筛选条件批量标记已读并一键撤销**；仓库页提供「已订阅 Release」三来源统一筛选；发布页 AI 总结支持**持久化缓存、清理策略与一键重新总结**；桌面端点击任意资产整行即可调用**内置流式下载器**（`.part` 原子重命名、右上角下载队列浮层、**50 条持久化下载历史**及重启中断任务 `DOWNLOAD_INTERRUPTED` 恢复、自定义下载目录，并自动解析 `SHA256SUMS` 清单与 Release Notes 行内哈希执行 **4 态端到端 SHA-256 校验**，展示 `Verified` / `Unverified` / `Mismatch` / `Fetch Failed` 状态与一键复制哈希），亦可推送至 **aria2 RPC**。
- **风险信号识别、AI 定时摘要、后台监控与本地优先 Webhook**：自动识别发版日志中的 **`CVE-*` / `GHSA-*` 安全公告**与 **`BREAKING CHANGE` 破坏性变更**徽章并支持一键过滤；内置 **Release 定时摘要**抽屉（支持每日/每周汇总、快捷跳转、重新生成、Webhook 推送与离线本地规则回退）；支持基于 `If-None-Match` 的后台条件轮询、**原生桌面通知**、内置 **Watch 收件箱**抽屉、**免打扰时段**（跳过或结束后汇总），以及**企业微信、钉钉、Telegram（含 Chat ID 校验）、ntfy、Bark、通用 JSON** 共 6 种本地优先 Webhook 模板（原生支持 `localhost`、局域网与纯 HTTP 端点，无 SSRF 限制），内置 `15s` 超时、**分类错误诊断**与失败记录**一键重发**。

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

**🧭 10 频道发现中心与全局代码搜索**

- **10 个内置发现频道（默认开启 5 个）**：默认启用**趋势**（含每日榜单历史、连榜天数与 Star 增量）、**热门发布**、**主题探索**、支持 **AI 语义模式**的**仓库搜索**，以及新增的**关注雷达（Following Radar）**（聚合你关注的开发者近期星标，支持 **30/60/90 天时间窗**与**共鸣/最新排序**）；其余 5 个频道（**最受欢迎**、**X 推文**、**Telegram 频道**、**阮一峰周刊**、以及支持**持久化分面与零结果恢复**的**代码搜索**）可通过统一「**管理来源**」弹窗按需开启。
- **外部订阅源与顺滑收藏体验**：支持在「管理来源」中接入最多 10 个外部 RSS / Atom / JSON 订阅源（支持 **Auto-detect** 自动识别格式），提供**统一停止刷新**控制；内置**顶部固定本地过滤栏**、**隐藏已收藏宽限期**与**收藏后整理浮层**，收藏后可立即归类打标。

</td>
    <td width="50%" valign="top">

**🎨 命令面板、智能视图、16 套主题与多账号**

- **全局命令面板、本地工作区与已保存智能视图**：通过顶栏入口、`Ctrl/Cmd+K` 或桌面端默认 **`CommandOrControl+Shift+K`** 系统级全局快捷搜索热键（通用设置支持录制、冲突自动回滚与托盘唤起）唤起 Raycast 风格**全局命令面板**（5 组模糊与子序列检索、支持按**片段文件夹路径**及 `local`/`offline`/`本地`/`离线` 检索离线片段、全键盘导航），支持仓库与 Gist 结果**行内一键复制链接/代码**以及已克隆仓库**一键 IDE / 终端直达**，内置带运行中徽章的「**增量索引仓库向量**」与「**刷新 Release**」命令以及 **30 秒 TTL 账号隔离的跨视图待执行命令队列**；桌面端内置**本地工作区**（`builtin.local-workspace`）扫描本地 Git 目录，在卡片与命令面板展示 `已克隆 · 分支` 徽章并直达 VS Code、Cursor、JetBrains 或终端；将搜索词、分类、多维过滤与排序组合保存为**智能视图**（10 种图标、侧边栏实时计数、脏状态更新与另存为、**已删除分类回退横幅与一键更新**、命令面板直达）。
- **全局快捷键、知识库直写导出与键盘无障碍**：`/` 非输入态快速聚焦当前视图本地搜索框，`Ctrl/Cmd+Shift+F` 切换过滤器，`Esc` 清除/失焦；统一工作台集成渐进式首屏引导、已访问视图保活、16 套主题（三态切换与浅/深色独立自定义主题色覆盖）、桌面端键盘可搜索 **CategoryCombobox**、**10 项可拖拽卡片快捷操作**（含「复制链接」、「查找相似仓库」与「探索活跃 Fork」）、**Obsidian 多文件目录直写**（保留 `<!-- GSM:AUTO-END -->` 之后的手写内容并阻止覆盖非托管文件）与 ZIP 导出、**CSV / Markdown 快捷导出**、**视图边界批量选择自动清理**、两级撤销 Toast、未保存离开保护，以及**键盘无障碍增强**（跳转链接、地标导航、图片灯箱键盘操作与 ARIA 语义）。详见 [高阶工作流指南](docs/power-user-workflows.md)。
- **多账号无缝切换**：通过存储边界隔离切换多个 GitHub 账号——独立 IndexedDB、认证镜像、按 Profile 隔离的后端 SQLite 与 MCP 端点、后端保存前原子校验 `API_SECRET`，以及跨账号 WebDAV / Vectorize 冲突保护。
- **Fork 独立分支管理、本地离线片段库与 Gist 片段库**：Fork 管理支持 **8 种同步状态分类**（含上游缺失 `upstream_missing`）、卡片独立 **「管理分支」与「取消置顶」** 按钮、**单仓库多分支置顶监控**、**内联上游 PR 追踪**、**卡片内联差异预览**与工作流变更徽章、支持 `30m`/`1h`/`3h`/`6h` 轮询间隔与静默时段的**只读定时巡检**（仅检查不写远端分支并带限流保护）、**按工作流隔离的独立运行锁与分级错误诊断**、**基于 PR 的 Fork 同步**（避免重复创建开放 PR 并支持自定义标题/正文）、**Fork 卫生清理向导**（筛选上游已归档与长期未修改仓库，支持批量归档与多重保护永久删除）、同步状态持久化、非默认分支提示与可选低风险安全批量同步；**Gist 与离线片段库**提供独立持久化的**本地离线代码片段**（支持**一键发布为 GitHub Gist**）、**最多 6 级嵌套文件夹树**（删除非空目录安全重挂，支持单条与批量移动）、**`{{var}}` / `{{var:default}}` 模板变量提取与实时填充**、**Markdown / Mermaid / 严格 CSP 沙箱 SVG 源码与预览切换**、**卡片一键复制正文**、**修订历史分栏/统一 Diff 查看器**、**本地标签与侧栏置顶筛选**以及**批量操作工具栏**（批量打标、批量移动文件夹、支持缺失正文按需补拉及导出进度/取消的 Markdown/JSON 导出、取消星标与删除）；同步提供 **GitHub Secret Gist 零服务端云同步**、开机自启、11 语言托盘与自动脱敏诊断日志。

</td>
  </tr>
</table>

<details>
<summary>✨ 近期工作台新能力速览（点击展开）</summary>

| 能力                                        | 入口位置                                        | 核心亮点                                                                                                                                                                                                            |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub Secret Gist 零服务端云同步**       | 同步与备份 → 备份与导出                         | 1+3 多模块同步（`00-Manifest` + 设置/标注/AI 分析）、>64 KB 自动 gzip、>700 KB 自动分片、可选内存口令 PBKDF2（210k）AES-GCM 加密、`requiresInitialPull` 保护锁与 `keepWebdavConfig`                                 |
| **本地离线代码片段与 6 级嵌套文件夹**       | Gist / 片段库 · `Ctrl/Cmd+K`                    | 独立 IndexedDB 离线片段（`github-stars-local-snippets`）支持一键发布为 GitHub Gist、6 级嵌套文件夹（`github-stars-gist-folders`）删除安全重挂与单条/批量移动、命令面板按路径及 `local`/`离线` 直达                  |
| **Release 风险信号、定时摘要与一键重发**    | Release 时间线 · 定时摘要 · Release 监控        | `CVE-*`/`GHSA-*` 与 `BREAKING CHANGE` 徽章及筛选、日/周定时摘要抽屉（含本地规则回退与 Webhook 推送）、本地优先 Webhook 校验（支持 localhost/局域网/HTTP）、Telegram Chat ID、15s 超时、分类错误诊断与一键重发       |
| **5 动作深链、书签向导与窗口几何记忆**      | 通用 → 桌面选项 · `github-stars-manager://`     | 5 项 URL Scheme 动作（`add-repo`/`batch-star`/`save-snippet`/`watch-release`/`open-repo`）、4 按钮浏览器书签向导、默认关闭的窗口聚焦剪贴板检测与多显示器 `window-state.json` 持久化                                 |
| **Watch 收件箱与关注雷达**                  | 顶栏 Watch 收件箱 · 发现中心 → 关注雷达         | 聚合 GitHub 通知（未读筛选、原因徽章、一键已读、跳原线程）以及第 5 个默认发现频道**关注雷达**（30/60/90 天时间窗 + 共鸣/最新排序）                                                                                  |
| **采用生命周期与仓库健康面板**              | 仓库卡片 · 过滤栏 · 发布与健康抽屉              | 5 态采用状态（待评估/试用中/生产在用/仅参考/已弃用）、版本演进徽章（`starred_version` → 最新版）、52 周提交活跃折线图、CVE 安全公告与 `classifyLicense` 协议分类徽章                                                |
| **活跃 Fork 探索与星标治理联动**            | 卡片快捷操作（`exploreForks`）· 失联与治理      | 为已归档或停更上游发现社区活跃 Fork，展示共同祖先日期/SHA 与领先/落后提交数，支持卡片或治理弹窗一键直达                                                                                                             |
| **Fork 多分支监控与内联 PR 追踪**           | Fork 时间线 · 定时巡检设置弹窗                  | 单仓库多分支置顶监控、新增 `upstream_missing`（8 种同步状态）、内联上游 PR 追踪与差异预览、`30m`/`1h`/`3h`/`6h` 只读定时巡检（Electron / 后端 / 浏览器三模调度）与静默时段                                          |
| **2D 关系图谱键盘导航与 9 字段/5 动作规则** | 仓库视图切换 · 分类管理 · 本地工作区            | 2D Canvas 星标图谱键盘平移/缩放/切换节点与可调分栏（`SplitPaneResizer`）、零 AI 本地自动规则（**9 字段**含 `adoption_status`、**5 动作**含 `setAdoptionStatus`，预演 + 撤销）及桌面端 Git 扫描直达                  |
| **全库 RAG 问答**                           | 问答顶栏范围切换 / 全局历史抽屉                 | 与单仓锚定提交问答并列，支持跨星标库检索对话与多仓引用                                                                                                                                                              |
| **个人备注隐私开关**                        | AI配置 · 向量搜索 · 问答顶栏徽章                | 「不将个人备注发送至远程 AI 服务」三向实时同步，向量页附重建提示                                                                                                                                                    |
| **星标总览与治理**                          | 仓库页工具栏「星标总览与治理」                  | 双标签抽屉：5 态采用状态分布与 12 个月趋势画像 + 失联/归档 Markdown 导出、活跃 Fork 探索直达与可中止分批安全取消星标向导                                                                                            |
| **多仓对比体验增强**                        | 批量勾选 2–5 仓库 → 对比                        | 已有追问重新生成确认条、失败回合重试与输入恢复、随界面语言原生输出中/英文提示词                                                                                                                                     |
| **命令面板与分类组合框**                    | `Ctrl/Cmd+K` · 分类选择框                       | 「增量索引仓库向量」命令与运行中徽章、30 秒 TTL 账号隔离跨视图命令队列、桌面端键盘可搜索 `CategoryCombobox`                                                                                                         |
| **桌面端 Release 流式下载与 SHA-256**       | Release 时间线 · 发布抽屉 · 网络设置            | 4 态 SHA-256 校验（`Verified`/`Unverified`/`Mismatch`/`Fetch Failed`）、50 条持久化下载历史（重启中断恢复 `DOWNLOAD_INTERRUPTED`）、跨版本对比与 AI 升级简报、统一刷新进度横条与 `Ctrl/Cmd+K` 刷新命令              |
| **Gist 模板变量、沙箱预览与批量导出**       | Gist 卡片 · 详情弹窗 · 批量工具栏               | `{{var}}` / `{{var:default}}` 实时填充、Markdown/Mermaid/严格 CSP 沙箱 SVG 预览、卡片一键复制正文、批量导出缺失正文按需补拉及进度/取消控制                                                                          |
| **全局快捷搜索、Obsidian 直写与后端校验**   | `CommandOrControl+Shift+K` · 通用 · 备份 · 后端 | 桌面全局热键录制与冲突自动回滚、托盘唤起、命令面板行内复制链接/代码与 IDE/终端直达；Obsidian 目录直写（保留 `<!-- GSM:AUTO-END -->` 后手写内容）与 ZIP；后端保存前原子校验 `API_SECRET`                             |
| **WebDAV v2.0 原子恢复与 6 格式迁移导入**   | 同步与备份 → 备份与导出                         | 双栏 v2.0 快照预览（实体计数、凭证脱敏提示与「保留当前 WebDAV 连接」）；6 格式无损迁移向导（浏览器书签 HTML、Astral、OhMyStar/Starcat、Starfolio/GitHub Stars JSON、Awesome Markdown、CSV）与 CSV/Markdown 快捷导出 |

</details>

<details>
<summary>⚙️ 设置中心一览 — 2 大分组、9 个分区、11 个子标签 + 实时搜索（点击展开）</summary>

设置中心侧边栏顶部内置**实时搜索框**，将全部配置清晰组织为 **2 大分组（「常用设置」与默认展开的「高级设置」）、9 个一级分区、11 个子标签**：

| 分组                     | 一级分区          | 子标签                                      | 核心能力                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ----------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **常用设置**             | **通用**          | —                                           | 11 种界面语言（含阿拉伯语 RTL）、更换 GitHub Token、桌面端全局快捷搜索热键（默认 `CommandOrControl+Shift+K`，支持录制与冲突自动回滚）、**4 按钮浏览器书签向导**、**默认关闭的窗口聚焦剪贴板链接检测**、开机自启/托盘与自动检查更新策略                                                                                                                                                                                                                                                                                                    |
| **常用设置**             | **外观设置**      | —                                           | 浅色/深色/跟随系统三态模式、16 套主题（浅/深色独立配色与独立自定义主题色覆盖）、卡片字段开关与 10 项快捷操作栏拖拽排序（含复制链接、查找相似仓库与探索活跃 Fork）                                                                                                                                                                                                                                                                                                                                                                         |
| **常用设置**             | **同步与备份**    | `GitHub 同步` · `备份与导出` · `存储与清理` | GitHub Lists 双向与选择性推送同步范围；**GitHub Secret Gist 零服务端 1+3 多模块云同步**（gzip/分片、可选 PBKDF2 AES-GCM 加密、`requiresInitialPull` 锁与 `keepWebdavConfig`）；WebDAV **v2.0** 原子备份快照（双栏选择器、实体计数、凭证脱敏提示与「保留当前 WebDAV 连接」）；**6 格式第三方星标迁移向导**（差异预览与 20 批撤销）；**CSV / Markdown 快捷导出**、Obsidian 多文件目录直写（保留 `<!-- GSM:AUTO-END -->` 后手写内容）与 ZIP 导出；全量 JSON 导入导出（含 `localSnippets`、`gistFolders`、`snippetFolderMap`）与存储清理/重置 |
| **常用设置**             | **AI 与搜索**     | `AI配置` · `向量搜索`                       | 多模型并发/推理强度/工具调用/草稿态校验问答预算/README 翻译引擎、三向同步个人备注隐私开关（附向量重建提示）；Cloudflare Vectorize 置顶索引管理、实时维度探测、前置检查清单、统一保存栏与二次重排                                                                                                                                                                                                                                                                                                                                          |
| **常用设置**             | **工作区**        | `分类管理` · `菜单管理`                     | 自定义分类、颜色、AI 锁定规则与**本地确定性自动分类规则**（9 字段含 `adoption_status`、5 动作含 `setAdoptionStatus`、预演执行、同步/AI 后自动运行、一键撤销）；顶部导航栏显隐与顺序定制                                                                                                                                                                                                                                                                                                                                                   |
| **高级设置**（默认展开） | **WebDAV 与后端** | `WebDAV` · `后端同步`                       | WebDAV 配置（含自定义 `User-Agent`）；自建后端连接、保存前原子校验 `API_SECRET` 与按设备请求路由（`auto`/`backend`/`browser`）                                                                                                                                                                                                                                                                                                                                                                                                            |
| **高级设置**（默认展开） | **网络设置**      | —                                           | HTTP/SOCKS5 代理（真实协议握手测试）、aria2 JSON-RPC 远程下载（含结构化错误诊断）、桌面端自定义 Release 下载目录与 50 条持久化下载历史                                                                                                                                                                                                                                                                                                                                                                                                    |
| **高级设置**（默认展开） | **诊断**          | —                                           | 前后端统一诊断日志查看、结构化 JSON 标签页、Debug 捕获、按范围清理、敏感信息自动脱敏与诊断包导出                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **高级设置**（默认展开） | **扩展**          | `MCP服务` · `插件管理`                      | 本地/远程 MCP 服务与持久化 `gsm_mcp_...` Token；桌面端插件市场、SearXNG 网页搜索、**三级风险权限色标**与可折叠技术错误诊断                                                                                                                                                                                                                                                                                                                                                                                                                |

</details>

---

## 桌面端插件生态

Electron 桌面客户端支持从**社区插件注册表**、自定义外部 GitHub 仓库或本地目录安装插件，为星标库扩展更深度的工作流。

- **插件市场与自定义注册表**：按来源浏览与搜索插件，支持一键安装、更新、卸载，可添加外部 GitHub 注册表，并明确标注权限变更、已吊销或已拦截状态。
- **内置精选官方插件**（位于 [`examples/plugins/`](https://github.com/AmintaCCCP/GithubStarsManager/tree/main/examples/plugins)）：
  - **Repo Insights（仓库洞察）**：实时查看仓库健康度评分、52 周提交活跃度、代码变更、贡献者与巴士系数、发布频率、安全公告与六维健康雷达。
  - **Repo Info Card（仓库信息卡）**：AI 一键生成 3 种视觉风格（TE 纸面 / 暗色仪器 / 极简黑白）、多种画幅与 10 种语言的杂志感仓库卡片，支持代码预览与 `@2x` 高清 PNG 导出。
  - **Repo Custom Fields（仓库自定义字段）**：在任意仓库卡片上挂载本地单行文本、安装命令/Markdown 笔记与可点击链接，随查随复制。
  - **Obsidian Exporter（Obsidian 导出器）**：演示 `repositories:personal-read` 个人元数据按需授权、单卡与批量复制 Action，以及单文件汇总或按分类多文件 Obsidian Markdown 包导出。
  - 同时附带 **Markdown Exporter** 与 **Smart Release Recommender** 等实用示例。
- **网页搜索增强**：可在插件设置中配置 SearXNG 实例，供页面插件执行联网检索。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/plugins.png" alt="桌面端插件管理：展示按高/中/低三级风险着色排序的权限徽章、可折叠技术错误详情诊断、无效插件区域与社区插件注册表" width="100%" /><br />
      <b>插件管理、三级风险权限与错误诊断</b><br />
      <sub>集中管理本地与社区插件，权限按高/中/低三级风险着色排序并在启用确认弹窗中分组提示；插件异常时支持一键展开「查看技术详情」排查错误码。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repoInsights.png" alt="Repo Insights 仓库洞察插件：展示健康评分 89/B、关键指标、52 周提交活跃度柱状图与六维健康雷达" width="100%" /><br />
      <b>Repo Insights 仓库洞察</b><br />
      <sub>无需离开应用即可完成项目选型体检：健康评分、提交趋势、发布节奏与社区安全一目了然。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/infocard.png" alt="Repo Info Card 仓库信息卡插件：3 种设计风格、多画幅比例、实时预览与 @2x 高清截图导出" width="100%" /><br />
      <b>Repo Info Card 仓库信息卡</b><br />
      <sub>把任意星标项目变成适合分享的编辑级信息卡片，支持切换风格、画幅与 10 种卡片语言。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/customFields.png" alt="Repo Custom Fields 仓库自定义字段插件：在卡片弹出面板中保存官网链接与一键复制的安装命令" width="100%" /><br />
      <b>Repo Custom Fields 自定义字段</b><br />
      <sub>给常用仓库挂上官网、安装命令或踩坑笔记，打开卡片即可一键复制，把星标变成私人工具手册。</sub>
    </td>
  </tr>
</table>

> [!IMPORTANT]
> **插件信任模型与运行环境**：仅 Electron 桌面端提供插件宿主，浏览器和 Docker 前端不包含该功能。插件安装后默认禁用，启用前必须由用户显式确认 Manifest 中声明的权限。Worker 插件运行在隔离的 Node.js 进程中（**并非安全沙箱**，请仅安装受信任的插件）；页面插件运行在受限 iframe 中。

- 📖 [插件使用指南（Wiki）](https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Usage) — 安装、启用、权限说明与入口位置（在桌面端前往 **设置 → 高级设置 → 扩展 → 插件管理**）
- 🛠️ [插件开发文档（Wiki）](https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Development) · [仓库内开发规范（V1）](docs/plugins/v1-development.md) — Manifest 规范、Worker API、页面 Bridge 与限额
- 📦 示例源码：[`examples/plugins/`](https://github.com/AmintaCCCP/GithubStarsManager/tree/main/examples/plugins)

---

## 快速开始与部署

### 桌面客户端

推荐大多数用户直接下载桌面安装包，开箱即用，天然无浏览器 CORS 限制，并完整包含本地插件、原生 MCP 回环服务与系统托盘能力：

👉 **[前往 GitHub Releases 下载最新版本（macOS / Windows 原生 `x64` & `arm64` NSIS 安装包 / Linux）](https://github.com/AmintaCCCP/GithubStarsManager/releases)**

- **macOS 提示「已损坏」？** DMG 安装包内置了 **Fix Damaged App** 工具，双击即可自动解除 Gatekeeper 隔离属性。
- **日常常驻与可靠性体验**：支持开机自启、最小化到 **11 语言**系统托盘（含快捷搜索入口与右键重启应用）、**多显示器窗口几何与最大化状态持久化**（`window-state.json`，300 ms 防抖与工作区钳制）、默认 **`CommandOrControl+Shift+K`** 全局快捷搜索热键（通用设置支持录制与冲突自动回滚）、**4 按钮浏览器书签向导**、**默认关闭的窗口聚焦剪贴板链接检测**、内置**本地工作区**（`builtin.local-workspace` 本地 Git 扫描与 IDE/终端直达）、**渲染进程崩溃恢复页**（重载、无插件安全模式启动与导出诊断日志）、**存在活跃下载时的退出二次确认**、**主题感知窗口背景色**，以及按版本忽略更新提示。
- **自定义 URL Scheme（`github-stars-manager://` — 5 项动作）**：支持从浏览器书签脚本、Raycast 或脚本直接唤起桌面客户端：
  - 添加单仓库（`add-repo`，别名 `add` / `add-repository` / `repo` / `star`）：`github-stars-manager://add-repo?repo=owner/repo&star=true`（支持 `repo` / `url` / `repository`；`star=true` 静默收藏，`star=false` 唤醒预览弹窗）。
  - 文章正文批量预览（`batch-star`，别名 `import-text` / `import-article` / `article` / `batch` / `import`）：`github-stars-manager://batch-star?content=<正文>&encoding=plain|base64|base64url`（支持 `content` / `text` / `body` / `markdown` / `article`，自动唤醒批量提取与预览弹窗）。
  - 保存代码片段 / 导入 Gist（`save-snippet`，别名 `snippet` / `gist` / `save-gist`）：`github-stars-manager://save-snippet?content=<代码>&title=<标题>&filename=<文件名>` 或 `?url=https://gist.github.com/...`（唤醒快速保存弹窗，正文上限 `1 MiB`）。
  - 订阅 Release（`watch-release`，别名 `release` / `subscribe-release`）：`github-stars-manager://watch-release?repo=owner/repo`（静默加入 Release 监控追踪，不抢占前台焦点）。
  - 打开仓库详情（`open-repo`，别名 `open` / `view-repo`）：`github-stars-manager://open-repo?repo=owner/repo`（唤醒窗口并定位打开目标仓库）。

---

### Docker 自托管部署

GHCR 上提供预构建镜像，无需本地构建：现有 Docker 用户可继续使用完全不变的**前后端分离 Compose 部署**，也可按需选用**全栈单镜像**部署。

#### 方式 A：前后端分离部署（默认方式，适合独立升级与运维）

前端监听 `8080` 端口、后端监听 `3000` 端口，数据持久化在 Docker 卷中。该方式不会因新增全栈镜像而改变；需要独立升级、运维或扩缩容前后端时，推荐继续使用：

```bash
docker pull ghcr.io/amintacccp/github-stars-manager-server:latest
docker pull ghcr.io/amintacccp/github-stars-manager-frontend:latest
docker compose up -d
```

如需自定义密钥或固定镜像版本，在 `.env` 中配置：

```bash
API_SECRET=your-secret
ENCRYPTION_KEY=your-key
BACKEND_IMAGE_TAG=0.9.7   # 固定后端版本（默认：latest）
FRONTEND_IMAGE_TAG=0.9.7  # 固定前端版本（默认：latest）
```

#### 方式 B：可选全栈单镜像（单容器同源）

如果希望只运行一个容器、一个镜像标签和一个数据卷，可使用可选的全栈单镜像 `ghcr.io/amintacccp/github-stars-manager-fullstack`，在同一来源下提供网页、`/api` 与 MCP 端点。请先在仓库根目录 `.env` 中设置足够长的 `API_SECRET`（全栈 Compose 会拒绝在无认证配置下启动）：

```bash
# 在项目根目录的 .env 中设置：
API_SECRET=替换为足够长的随机密钥

docker compose -f docker-compose.fullstack.yml up -d
```

> [!NOTE]
>
> - 镜像规范名称以角色结尾：`-frontend`、`-backend` 与 `-fullstack`；既有用户使用的 `-server` 后端镜像继续作为兼容别名发布。正式 `vX.Y.Z` 标签与根目录 `package.json` 版本一致，`latest` 与 `sha-*` 用于开发与提交追溯。
> - 如镜像为私有，请先执行 `docker login ghcr.io`（使用带 `read:packages` 权限的 [PAT](https://github.com/settings/tokens)）。
> - 完整的部署细节、数据备份、从分离部署迁移到全栈及回滚指南，请参阅 **[DOCKER_zh.md](DOCKER_zh.md)**（英文版：[DOCKER.md](DOCKER.md)）。
> - **Web / Docker 轻量 Hash URL 路由**：支持直接书签或分享 `#/repos`、`#/gists`、`#/releases`、`#/forks`、`#/discovery` 与 `#/settings` 视图路径，并支持 `category` 与 `tab` 查询参数（如 `#/repos?category=ai-ml`、`#/settings?tab=vectorSearch`）以及浏览器前进/后退历史。

---

### 可选后端服务与安全加固

应用纯前端也可完整运行（数据存于浏览器 `localStorage` / IndexedDB）。接入可选的 Express + SQLite 后端可额外获得：

- **跨设备同步**：在多台设备与浏览器间共享星标、分类、问答历史与配置；新设备登录页可直接选择「已有后端数据」一键恢复。
- **服务端无 CORS 代理**：AI、WebDAV、网络代理与 aria2 RPC 请求经后端转发，避免浏览器跨域限制，支持按设备选择请求路由模式（`auto` / `backend` / `browser`）。
- **加密密钥存储**：GitHub Token、AI Key、WebDAV 与代理密码使用 AES-256-GCM 加密存放于服务端，不暴露在浏览器网络请求中。
- **后台 Release 定时监控、定时摘要与本地优先 Webhook**：服务端脱离浏览器持续执行 Release ETag 轮询、按日/按周定时摘要（自动提取 CVE/GHSA 与破坏性变更）与 Webhook 推送，提供 `/api/release-monitor/*` 接口（配置读写、状态查询、手动触发与 Webhook 测试）。
- **后台 Fork 只读定时巡检**：服务端脱离浏览器定时对比 Fork 上游差异（仅检查不写远端分支），提供 `/api/fork-monitor/*` 接口（配置读写、状态查询与手动触发）。

<details>
<summary>🐳 仅启动后端容器（docker run）或手动启动源码</summary>

**仅后端（`docker run`）：**

```bash
# 基础运行 — 首次启动自动生成 API Secret 并保存到 /app/data/.api-secret，监听 3000 端口
docker run -d --name github-stars-backend \
  -v github-stars-data:/app/data \
  -p 3000:3000 \
  ghcr.io/amintacccp/github-stars-manager-server:latest

# 显式指定密钥运行
docker run -d --name github-stars-backend \
  -v github-stars-data:/app/data \
  -p 3000:3000 \
  -e API_SECRET="your-secret" \
  -e ENCRYPTION_KEY="your-key" \
  ghcr.io/amintacccp/github-stars-manager-server:latest
```

**手动启动后端（需 Node.js 26 LTS，`>=26 <27`）：**

```bash
cd server
npm install
npm run dev
```

</details>

#### 安全加固与已有部署升级说明（`API_SECRET`）

> [!WARNING]
> 作为安全加固措施，后端在未设置 `API_SECRET` 时**不再以关闭认证的方式启动**。如果你正在升级一个此前未配置 `API_SECRET` 的旧部署，请按以下步骤获取密钥：

1. **读取自动生成的密钥**：首次启动时后端会生成安全随机密钥并保存到数据卷中的 `data/.api-secret`，**密钥值不会输出到容器日志**。通过以下命令读取：
   - Compose 部署：`docker compose exec backend cat /app/data/.api-secret`
   - 独立容器部署：`docker exec <后端容器> cat /app/data/.api-secret`
   - 也可直接查看宿主机挂载的数据卷文件；若该文件不可用，请在服务端显式配置 `API_SECRET` 环境变量。
2. **在前端完成配对**：在 Web UI（登录页或 **设置 → 高级设置 → WebDAV 与后端 → 后端同步**）将密钥填入「API Secret」输入框并测试连接，已有加密数据不受影响。
3. **固定密钥或本地开发**：可在 `.env` 中显式设置 `API_SECRET`（显式配置始终优先）。仅限本地零配置开发时可设置 `ALLOW_INSECURE_NO_AUTH=1`（`npm run dev` 已自动带上，切勿用于公网）。
4. **务必备份加密密钥**：若依赖自动生成的 `data/.encryption-key`，请妥善备份该文件——加密数据与密钥位于同一数据卷，一旦丢失，所有已存储的 GitHub Token、AI Key 与 WebDAV 密码将无法恢复。

#### 后端环境变量

| 变量                            | 必填 | 说明                                                                                                                                                                                                                 |
| ------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_SECRET`                    | 否   | API 认证令牌。未设置时首次启动自动生成随机密钥并写入 `data/.api-secret`，此后所有 `/api` 请求均需携带该 Bearer 令牌。                                                                                                |
| `ALLOW_INSECURE_NO_AUTH`        | 否   | 设为 `1` 或 `true` 可在 `API_SECRET` 未设置时恢复旧版免认证开发模式（服务端会输出醒目警告）。**切勿在公网可达的部署上开启。**                                                                                        |
| `ENCRYPTION_KEY`                | 否   | 用于加密存储敏感凭证的 AES-256 密钥。未设置时自动生成并保存到 `data/.encryption-key`。                                                                                                                               |
| `PORT`                          | 否   | 服务监听端口（默认：`3000`）。                                                                                                                                                                                       |
| `CSP_CONNECT_SRC`               | 否   | 追加到 `connect-src` CSP 指令的额外来源（逗号分隔），用于浏览器直连自定义 AI 服务商或向量搜索 Worker（如 `https://ai.example.com,https://worker.example.org`）。                                                     |
| `CSP_UPGRADE_INSECURE_REQUESTS` | 否   | 默认开启，会下发 `upgrade-insecure-requests`。当全栈镜像通过**纯 HTTP**（如 `http://<内网 IP>:3000`）访问时**必须设为 `false`**，否则浏览器会把页面资源改写为 `https://` 导致白屏。仅对不接入 TLS 的 HTTP 部署关闭。 |

#### 前端连接后端步骤

1. 打开应用 **设置 → 高级设置 → WebDAV 与后端 → 后端同步**（或首次登录时选择连接已有后端）。
2. 填入后端地址与 **API Secret**（`data/.api-secret` 中生成的密钥，或自定义的 `API_SECRET`）。
3. 点击 **测试连接**，指示灯变绿即表示就绪，随后可通过「同步到后端 / 从后端同步」完成数据互通。

---

### 源码运行与静态托管

> **环境要求**：**Node.js 26 LTS**（`>=26 <27`，已在 `package.json` 与 `server/package.json` 中声明）。

```bash
git clone https://github.com/AmintaCCCP/GithubStarsManager.git
cd GithubStarsManager
npm install
npm run dev
```

> [!TIP]
> 本地执行 `npm run dev` 时，纯前端直连 AI 服务或 WebDAV 可能受浏览器 CORS 限制。推荐使用预编译桌面客户端，或同时启动后端服务（`cd server && npm run dev`）代理请求。

执行 `npm run build` 生成的 `dist` 目录可直接托管到任意静态平台（Netlify、Vercel、GitHub Pages、Cloudflare Pages 或自建 Nginx）。

---

## 进阶集成与配置

### 🤖 多模型 AI 服务配置

支持 **OpenAI**、**Anthropic（Claude）**、**Ollama（本地部署）**、**DeepSeek / OpenRouter / Gemini** 及任何兼容 OpenAI 接口的私有端点。

在 **设置 → 常用设置 → AI 与搜索 → AI配置** 中添加服务商后，可独立配置 API 端点、模型、并发数（1–10）、推理强度、工具调用开关、自定义分析提示词以及 README 翻译引擎，并一键测试连通性。

---

### 🧠 向量语义搜索与查找相似仓库

基于 [Cloudflare Vectorize](https://developers.cloudflare.com/vectorize/) 实现自然语言意图检索与相似仓库发现。前端将仓库描述或完整 README 嵌入为向量，通过轻量 Cloudflare Worker 完成存取与查询，支持**增量索引**、**向量维度自动检测**与**免重建索引二次重排序**（硅基流动 `BAAI/bge-reranker-v2-m3` 或 LLM 重排）。

**🌟 一键交互式部署向导（强烈推荐，位于 [`cloudflare-worker/`](cloudflare-worker/README.md)）：**

```bash
# 方式 1：在项目根目录直接运行
npm run deploy:vector

# 方式 2：进入 cloudflare-worker 目录运行对应平台脚本
cd cloudflare-worker
./deploy.sh                  # macOS / Linux（或 node deploy.mjs）
.\deploy.ps1                 # Windows PowerShell（或直接双击 deploy.bat）
npm run deploy:interactive   # 任意平台通过 npm 启动
```

- **免打开 Cloudflare 网页后台**：交互式中文 TUI 逐步引导完成索引检测、密钥注入与 Worker 部署。
- **保留已有索引与数据**：严格复用现有 Vectorize 索引，不重置版本，更新代码**无需重新索引**。
- **本地记忆，一键复部署**：参数安全保存在 `.deploy-config.json`，后续更新直接选择快速重新部署。
- **部署即验**：完成后自动执行连通性检测，直接输出可复制到应用里的 Worker URL 与认证 Token。

完整脚本说明与手动 Wrangler 分步指南请参阅 **[cloudflare-worker/README.md](cloudflare-worker/README.md)**。部署完成后，在 **设置 → 常用设置 → AI 与搜索 → 向量搜索** 填入 Worker 地址与认证 Token、选择 Embedding 服务商（支持**实时维度探测**、**前置检查清单**与底部**统一保存栏**）并点击 **重建向量索引** 或 **增量索引**即可开启。

<details>
<summary>📊 支持的 Embedding 服务商与模型维度参考</summary>

| 服务商          | 推荐模型                                 | 维度              |
| --------------- | ---------------------------------------- | ----------------- |
| OpenAI          | `text-embedding-3-small` / `large`       | 1536 / 3072       |
| Gemini          | `text-embedding-004`                     | 768               |
| Cohere          | `embed-multilingual-v3.0`                | 1024              |
| Ollama（本地）  | `nomic-embed-text` / `bge-m3`            | 768 / 1024        |
| 硅基流动        | `BAAI/bge-m3` / `BAAI/bge-large-zh-v1.5` | 1024              |
| OpenAI 兼容端点 | 自定义                                   | 自动检测 / 自定义 |

</details>

> [!WARNING]
> 更换 Embedding 模型后必须执行 **重建索引**——不同模型生成的向量空间与维度互不兼容。

**查找相似仓库**：开启向量搜索后，在任意仓库卡片点击 **查找相似仓库**，应用会结合源仓库画像在向量库中检索最相近的星标（自动排除自身），并在顶部展示锚点横幅，点击重置或切换分类即可返回原视图。

<p align="center">
  <img src="assets/readme/screenshots/vectorize.png" alt="向量搜索设置：归属 AI 与搜索分区，索引管理置顶于启用向量搜索开关正下方，下方依次为 Embedding 模型配置与 Cloudflare Worker 配置" width="90%" />
</p>

---

### 🛰️ MCP 服务（供 AI Agent 检索你的星标）

让 Claude Code、Cursor 等支持 [Model Context Protocol](https://modelcontextprotocol.io/) 的 Coding Agent 直接检索你经 AI 整理好的星标知识库，无需额外安装插件或脚本。

- **Streamable HTTP（推荐）**：后端/Docker 同源 `POST /mcp`，或桌面端本地 `http://127.0.0.1:3927/mcp`。
- **旧版 SSE**：后端 `/mcp/sse` + `/mcp/sse/messages`，桌面端 `/sse` + `/messages`。
- **稳定 Bearer 鉴权**：开启时生成固定 Token（`gsm_mcp_...`，与后端 `API_SECRET` 相互独立），重启不变、仅重置时更换；多账号场景可通过 `X-GSM-Profile` 请求头或 `?profile=<id>` 指向指定账号。
- **一键复制配置**：在 **设置 → 高级设置 → 扩展 → MCP服务** 打开开关后，面板直接生成 Streamable HTTP 与 SSE 两套可复制 JSON 配置。

```mermaid
flowchart LR
  Agent["Coding Agent\n(Claude Code / Cursor)"]
  MCP["MCP 端点\nPOST /mcp · /mcp/sse · /sse\nBearer gsm_mcp_..."]
  LocalDB["本地快照（WeakMap 索引）/\nSQLite（json_each 下推 + 修订缓存）"]
  VecCheck{"已启用\n向量搜索?"}
  Worker["Cloudflare Vectorize\nWorker + Embedding\n（Gemini x-goog-api-key 请求头）"]
  HideVec["隐藏 gsm_vector_search 与\ngsm_find_similar_repos\n（客户端回退 gsm_search_repos 等）"]
  Result["排序仓库与\n确定性证据"]

  Agent --> MCP
  MCP --> LocalDB
  MCP --> VecCheck
  VecCheck -- "是" --> Worker --> Result
  VecCheck -- "否 / 离线" --> HideVec --> LocalDB
  LocalDB --> Result
```

> [!NOTE]
> 当向量搜索未配置或关闭时，后端与桌面端 MCP 服务仅隐藏条件工具 `gsm_find_similar_repos` 与 `gsm_vector_search`，由客户端回退使用 `gsm_search_repos`、`gsm_get_repo_evidence`、`gsm_stats` 等本地检索工具；**无向量三阶段 AI 检索回退仅存在于前端 UI 搜索栏**。此外，后端 MCP 将 `tags`/`platforms` 过滤下推至 SQLite `json_each` 并按 `sync_revisions` 在 `WeakMap` 中缓存 `getStats`，桌面端本地 MCP 使用 `WeakMap` 缓存快照索引，调用 Gemini Embedding 时改用 `x-goog-api-key` 请求头并对错误日志 URL 脱敏。

> [!TIP]
> 桌面端 MCP 默认仅绑定本机回环地址 `127.0.0.1`（端口 `3927`，可在设置中调整）。纯前端（无后端）模式不显示 MCP 设置页，需使用桌面客户端或连接自建后端。

<details>
<summary>🧰 全部 10 个只读 MCP 工具与检索边界说明（点击展开）</summary>

| 工具                         | 说明                                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `gsm_status`                 | 服务状态：仓库数、向量可用性、版本、`availableTools`（当前实际注册工具）与 `conditionalTools`（受向量开关控制的工具） |
| `gsm_search_repos`           | 关键词搜索星标，支持按语言 / 标签 / 平台 / 许可证 / 分类 / 星标数筛选与分页                                           |
| `gsm_get_repo`               | 按数字 ID 或 `owner/repo` 获取单个仓库完整信息（含 AI 加工字段）                                                      |
| `gsm_get_repos`              | 按输入顺序批量获取最多 50 个仓库，保留重复输入并明确报告部分 `not_found`                                              |
| `gsm_get_repo_evidence`      | 返回确定性的本地仓库与 Release 缓存证据及 `evidenceFreshness`；未保存字段保持为 `null`                                |
| `gsm_list_categories`        | 列出所有自定义分类                                                                                                    |
| `gsm_list_repos_by_category` | 分页列出指定分类下的仓库                                                                                              |
| `gsm_stats`                  | 聚合统计（编程语言分布、AI 分析进度、热门标签）                                                                       |
| `gsm_find_similar_repos`     | 基于向量索引查找相似星标（排除源仓库；仅在向量搜索可用时注册）                                                        |
| `gsm_vector_search`          | 自然语言语义检索（仅在配置并启用向量搜索时注册）                                                                      |

**语义与证据说明：**

- `gsm_vector_search` 支持可选的 `languages`、`tags`、`platforms`、`licenses`、`category`、`minStars`、`maxStars`、`isAnalyzed` 与 `isSubscribed` 筛选。传入筛选条件时，Worker 最多返回 50 个语义候选，由应用在本地确定性过滤后再截取 `topK`（并非覆盖全向量语料库的精确 filtered topK）；未传筛选时保持既有行为。
- `gsm_get_repo_evidence` 仅读取本地数据库与 Release 缓存，不发起无界 GitHub API 请求、不推测缺失字段、也不返回采纳结论；其 `evidenceFreshness` 基于已存仓库 `updated_at`、分析时间与缓存 Release `published_at`，本地未记录的同步时间字段固定返回 `null`。

</details>

<p align="center">
  <img src="assets/readme/screenshots/mcp.png" alt="MCP 服务设置：本地 127.0.0.1:3927 运行中状态、稳定 Bearer Token 管理以及 Streamable HTTP 与 SSE 一键复制 JSON 配置" width="90%" />
</p>

---

### 🌐 网络代理、远程下载（aria2）与诊断日志

在 **设置 → 高级设置 → 网络设置** 中（桌面端或连接后端时可用）可一站式配置出站代理与远程下载：

- **HTTP / SOCKS5 代理**：支持 HTTP CONNECT 隧道与完整 SOCKS5（含 RFC 1929 认证）；连接测试执行真实协议握手而非仅 TCP 探测；代理密码使用 AES-256-GCM 加密存储。
- **桌面端内置流式下载器与自定义下载目录**：在 Electron 桌面端点击任意 Release 资产整行即可直接流式下载至本地（`.part` 原子重命名），并在右上角下载浮层实时查看进度、取消、重试或在文件管理器中定位；可在 **设置 → 高级设置 → 网络设置** 中自定义或重置 Release 下载目录（目录不可写时自动回退系统默认目录）。
- **远程下载（aria2 RPC）**：启动 `aria2c --enable-rpc --rpc-listen-port=6800` 并在设置中填入主机、端口与可选密钥后，Release 资产按钮即可直接将下载任务推送至 aria2（同时支持后端转发与浏览器直连，并提供结构化 RPC 错误诊断提示）。注意：已保存的 aria2 RPC 密钥仅在目标主机和端口未变更时复用，更换主机或端口后必须重新填写 RPC Secret。
- **全链路诊断日志**：在 **设置 → 高级设置 → 诊断** 查看统一的前后端日志，支持**结构化 JSON 标签页**、Debug 捕获模式、**按范围清理**、敏感信息自动脱敏以及一键导出诊断包用于排查问题。

<p align="center">
  <img src="assets/readme/screenshots/network.png" alt="网络设置：HTTP/SOCKS5 代理配置与连接测试、aria2 JSON-RPC 远程下载配置以及桌面端 Release 下载目录设置" width="90%" />
</p>

---

### 🔄 GitHub Lists 双向同步、Secret Gist 云同步、第三方迁移与 WebDAV 备份

- **GitHub Lists 双向同步**：在 **设置 → 常用设置 → 同步与备份 → GitHub 同步** 中自由切换「仅星标仓库」与「星标仓库及 list」（持久化生效）。拉取时通过 GraphQL 导入原生 [GitHub Lists](https://github.com/features/lists) 为标签/分类并自动锁定；回写时支持**选择性推送指定分类**（内置 32 列表数量与 32 字符名称预校验），同名覆盖、不存在则私有新建，同时保留本地未管理的其他 list 成员关系。
- **GitHub Secret Gist 零服务端多模块云同步**（**设置 → 常用设置 → 同步与备份 → 备份与导出**）：无需自建后端即可通过本人名下私密 Gist 跨设备同步设置、订阅、仓库个人标注与 AI 分析成果。采用 **1+3 多模块架构**（`00-Manifest`、`01-Settings & Subscriptions`、`02-Repo Annotations`、`03-AI Analysis`），主动排除可重拉的大型缓存；单模块超 `64 KB` 自动 gzip、超 `700 KB` 自动分片；支持可选**仅驻留内存口令的 AES-GCM 端到端加密**（PBKDF2 210,000 次迭代）；严格拒绝公开或他人 Gist，新设备启用 **`requiresInitialPull` 保护锁**与冲突检测，并提供带 **`keepWebdavConfig`** 开关的原子恢复预览。
- **WebDAV v2.0 原子备份与双栏快照恢复**（**设置 → 高级设置 → WebDAV 与后端 → WebDAV** / **设置 → 常用设置 → 同步与备份 → 备份与导出**）：支持坚果云、Nextcloud、ownCloud 及任意标准 WebDAV 服务，支持自定义 `User-Agent`、**UTC ISO 格式备份文件命名**（`github-stars-backup-YYYY-MM-DDTHH-mm-ssZ.json`）、双栏**备份快照选择弹窗**（展示 `v2.0` 格式徽章、**仓库/Release/AI 配置/分类标签实体计数**、**凭证脱敏提示**与「**保留当前 WebDAV 连接**」开关，恢复旧快照不会冲掉当前连接配置），并内置多账号跨 Profile 冲突保护。
- **全量 JSON 备份（含离线片段）与 6 格式第三方星标迁移**：本地全量 JSON 导入导出完整保留 `localSnippets`、`gistFolders` 与 `snippetFolderMap`（支持替换 / 合并 / 重置）；支持从 **浏览器书签 HTML、Astral JSON、OhMyStar / Starcat JSON、Starfolio / GitHub Stars JSON、Awesome Markdown 与 CSV** 无损迁入，内置差异预览与 **20 批撤销**；同时支持一键导出 **CSV**、**Markdown** 或 **Obsidian** 知识库。详见 [云端同步、备份与迁移指南](docs/migration-and-backup.md)。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist-cloud-sync.png" alt="备份与导出中的 GitHub Secret Gist 零服务端多模块云同步卡片：展示 1+3 模块状态、可选口令加密与推送/拉取控制" width="100%" /><br />
      <b>GitHub Secret Gist 零服务端云同步</b><br />
      <sub>1+3 多模块自动 gzip/分片、可选内存口令 PBKDF2 AES-GCM 加密与 <code>requiresInitialPull</code> 防覆盖锁。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/backup-snapshot.png" alt="双栏 WebDAV v2.0 备份快照选择弹窗：列出 UTC ISO 历史备份快照，右侧展示 v2.0 格式徽章、实体数量统计、凭证脱敏提示与「保留当前 WebDAV 连接」开关" width="100%" /><br />
      <b>WebDAV v2.0 双栏快照选择与原子恢复</b><br />
      <sub>恢复前预览实体计数与脱敏状态，默认勾选「保留当前 WebDAV 连接」防止跨服失联。</sub>
    </td>
  </tr>
</table>

---

## 界面语言

应用原生支持 **11 种界面语言**（含阿拉伯语完整 **RTL 从右到左布局**支持）：`简体中文` · `English` · `日本語` · `Español` · `Português (Brasil)` · `Русский` · `繁體中文` · `Français` · `Deutsch` · `한국어` · `العربية`。

- 首次安装自动跟随系统/浏览器语言，也可在登录页右上角或 **设置 → 常用设置 → 通用** 随时切换（11 语言桌面托盘菜单同步跟随）。
- **AI 内容与内置分类同步本地化**：仓库摘要与标签、Gist 摘要、Release 更新日志总结及仓库问答回答默认使用当前界面语言输出（自定义提示词完全由用户掌控）；内置分类名称、标签匹配与 GitHub List 改名也会随语言切换自动迁移。
- 缺失词条自动回退英文；翻译持续校对中，欢迎向 [`src/locales`](src/locales) 提交改进 PR。

---

## 系统架构与技术栈

```mermaid
flowchart TB
  subgraph Clients["客户端"]
    Desktop["Electron 桌面端\n(托盘 · URL Scheme · 插件宿主)"]
    Web["Web SPA\n(React 19 · Zustand · IndexedDB)"]
  end

  subgraph OptionalServer["可选自托管服务"]
    Backend["Express 5 + SQLite 后端\n(/api · 代理 · 加密密钥)"]
    Worker["Cloudflare Vectorize Worker\n(云端语义索引)"]
  end

  subgraph External["外部集成"]
    GitHub["GitHub REST & GraphQL API"]
    AI["多模型 AI 服务商\n(OpenAI / Anthropic / Ollama)"]
    WebDAV["WebDAV 存储\n(UTC ISO 备份快照)"]
    MCPClient["MCP 客户端\n(Claude Code / Cursor)"]
  end

  Desktop --> GitHub
  Desktop --> AI
  Desktop --> WebDAV
  Desktop --> Worker
  Web --> GitHub
  Web --> Backend
  Backend --> GitHub
  Backend --> AI
  Backend --> WebDAV
  MCPClient --> Desktop
  MCPClient --> Backend
```

- **桌面端与前端**：Electron 45 · React 19 · TypeScript · Tailwind CSS 4 · Radix UI（shadcn/ui）· Zustand 5 · Lucide React · Vite 8
- **可选后端**：Express 5 · `better-sqlite3` 13 · SQLite
- **可选云端语义索引**：Cloudflare Workers + Cloudflare Vectorize

### 开发者文档索引

- [系统架构总览](docs/architecture.md) — 核心模块划分、运行边界、插件权限分级与主要数据流
- [后端 API 与同步协议](docs/backend-api-and-sync.md) — Express `/api` 接口、密钥加密、多账号 Profile 隔离、服务端定时摘要与同步机制
- [桌面端架构](docs/desktop-architecture.md) — Electron 主进程/预加载桥接、多显示器 `window-state.json`、5 动作 URL Scheme、剪贴板链接检测、4 态下载校验与历史持久化、崩溃恢复、Fork Monitor 三模调度、本地工作区与插件宿主
- [云端同步、备份与迁移指南](docs/migration-and-backup.md) — GitHub Secret Gist 零服务端多模块云同步、WebDAV v2.0 原子恢复、全量 JSON 备份（含离线片段）、6 格式第三方迁移向导、20 批撤销与 Obsidian/CSV/Markdown 导出
- [高阶工作流指南](docs/power-user-workflows.md) — 本地自动规则、2D 星标关系图谱、本地工作区 IDE/终端直达、5 动作深链与书签向导、Release 风险与定时摘要、离线片段与 6 级文件夹、命令面板及容错护栏
- [CI 与测试指南](docs/ci-and-testing.md) — 本地验证门禁、Vitest / Node 测试与发布规范
- [ADR 0001：前端分层规范](docs/adr/0001-frontend-layering.md) — 组件、Hook、Feature 与 Service 分层约束
- [发现中心订阅源格式](docs/discovery-feed-format.md) — 自定义 RSS / Atom / JSON 订阅源规范
- [插件 V1 开发规范](docs/plugins/v1-development.md) — V1.4–V1.6 Manifest 规范、三级权限风险模型、`MigrationProviderRegistry`、`builtin.local-workspace`、Worker API 与页面 Bridge

---

## 社区、说明与协议

### 适合谁用

- 收藏了数百甚至上千个仓库、总在「我记得 Star 过」里大海捞针的开发者
- 习惯系统追踪开源工具新版本、希望自动筛选本机安装包的效率用户
- 想让 Claude Code / Cursor 直接读懂自己星标库的 AI 工作流玩家

### 补充说明

1. 后端服务为可选项，但在网页端部署时推荐启用。纯前端模式下所有数据保存在本地浏览器存储中，请定期通过 WebDAV 或数据导出做好备份。
2. 作者不会写代码，这个应用完全由 AI 编写，初衷是满足个人需求。如果您有新功能建议或遇到 Bug，我会尽力借助 AI 尝试修复和实现，但无法百分百保证成功。😹

### 参与贡献

欢迎提交 Issue 和 Pull Request！提交前请先阅读 **[AGENTS.md](AGENTS.md)** 了解 Node.js 26 LTS 环境要求与本地 CI 质量门禁（仓库已配置 **Husky** 与 **`lint-staged`** 提交前钩子，在 `git commit` 时自动执行 Prettier 格式化与零警告 ESLint 预检）。

1. Fork 本仓库
2. 创建功能分支（`git checkout -b feature/AmazingFeature`）
3. 提交更改（`git commit -m 'Add some AmazingFeature'`）
4. 推送分支（`git push origin feature/AmazingFeature`）
5. 开启 Pull Request

### 开源协议与支持

本项目基于 **MIT 许可证** 开源，详见 [LICENSE](LICENSE)。如果 GithubStarsManager 帮您找回了尘封的宝藏仓库，欢迎点一颗 ⭐️ 支持，或在 [Issues](https://github.com/AmintaCCCP/GithubStarsManager/issues) 中反馈建议！

### 星标地图

<a href="https://starmapper.bruniaux.com/AmintaCCCP/GithubStarsManager?utm_source=map-embed&utm_medium=readme&utm_campaign=stargazer-map">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager?theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager?theme=light" />
    <img alt="StarMapper" src="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager" />
  </picture>
</a>

### 星标历史

<a href="https://github.com/AmintaCCCP/GithubStarsManager">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=dark"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=light"
    />
    <img
      alt="Star history chart"
      src="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=light"
    />
  </picture>
</a>
