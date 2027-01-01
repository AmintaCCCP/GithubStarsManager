# GitHub Stars Vectorize Worker

极简 Cloudflare Worker，作为 Cloudflare Vectorize 的代理。前端负责 Embedding 生成，Worker 只负责向量的存/查/删。

> **环境要求**：运行交互式部署向导或本地 Wrangler 脚本需要 **Node.js 26 LTS（`>=26 <27`）**。

## 🌟 方式一：一键交互式部署向导（强烈推荐）

无需繁琐敲击多条命令，也**无需打开 Cloudflare 网页后台**！交互式 TUI 会自动引导输入所有参数，并有详尽说明：

- **项目根目录**: 运行 `npm run deploy:vector`
- **当前 cloudflare-worker 目录**:
  - **macOS / Linux**: 运行 `./deploy.sh` 或 `node deploy.mjs`
  - **Windows**: 双击 `deploy.bat`，或在 PowerShell 中运行 `.\deploy.ps1`
  - **NPM 脚本**: 运行 `npm run deploy:interactive` 或 `npm run deploy:vector`

### 一键部署向导亮点：

1. **中英双语交互式 TUI 引导**：支持中英双语自动识别与切换，提供全流程可视化步骤与帮助卡片，详细说明每个参数（模型维度、AUTH_TOKEN、索引配置等）的用途与获取方式。
2. **无需打开 Cloudflare**：全流程基于 Wrangler CLI 自动完成索引探测、安全密钥注入与 Worker 部署。
3. **数据安全无虞**：**严格保留现有向量索引与历史数据**，不会升级或重置现有索引版本，无需重新索引。
4. **本地参数记忆**：参数自动安全保存在本地（`.deploy-config.json`），后续代码更新只需选择“快速重新部署”，一键完成更新，无需重复输入。
5. **部署即验**：部署完成后自动发起连通性测试，并打印清晰的结果卡片，直接复制 URL 和 Token 即可使用。

### 命令行参数（`deploy.mjs`）

| 参数            | 说明                                                            |
| --------------- | --------------------------------------------------------------- |
| `--lang=zh\|en` | 指定向导界面语言（中文 `zh` 或英文 `en`）                       |
| `--quick`       | 若已有本地配置（`.deploy-config.json`），直接执行非交互快速部署 |
| `--status`      | 仅测试现有配置的 Worker 连通性                                  |
| `--help`        | 显示帮助信息并退出                                              |

---

## 方式二：手动分步部署（开发者备用）

### 1. 前置条件

- **Node.js 26 LTS**（`>=26 <27`）
- [Cloudflare 账号](https://dash.cloudflare.com/)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/) (`npm install -g wrangler`)
- 已登录 Wrangler (`wrangler login`)

### 2. 创建 Vectorize 索引

索引维度必须与你选择的 Embedding 模型一致：

```bash
# OpenAI text-embedding-3-small (1536维)
npx wrangler vectorize create github-stars --dimensions=1536 --metric=cosine

# Ollama nomic-embed-text (768维)
npx wrangler vectorize create github-stars --dimensions=768 --metric=cosine

# Cohere embed-multilingual-v3.0 (1024维)
npx wrangler vectorize create github-stars --dimensions=1024 --metric=cosine

# Gemini text-embedding-004 (768维)
npx wrangler vectorize create github-stars --dimensions=768 --metric=cosine

# 硅基流动 BAAI/bge-large-zh-v1.5 (1024维)
npx wrangler vectorize create github-stars --dimensions=1024 --metric=cosine
```

### 3. 安装依赖

```bash
npm install
```

### 4. 设置认证令牌

```bash
wrangler secret put AUTH_TOKEN
# 输入一个安全的随机字符串，例如：openssl rand -hex 32
```

### 5. 部署

```bash
npm run deploy
```

部署成功后，Wrangler 会输出 Worker 的 URL，格式类似：

```text
https://github-stars-vectorize.<your-subdomain>.workers.dev
```

### 6. 在 App 中配置

在 GitHub Stars Manager 的 **设置 → 常用设置 → AI 与搜索 → 向量搜索** 中：

- **Worker 地址**: 填入上一步的 URL
- **认证 Token**: 填入你设置的 AUTH_TOKEN 值

### 7. 测试连接

在设置页点击 **测试 Worker 连接**，看到 "连接成功" 即可。

---

## 更新部署（代码变更后）

当你更新了 Worker 代码（例如从 GitHub 拉取了新版本），需要重新部署：

```bash
cd cloudflare-worker

# 如果依赖有变更（package.json 更新了）
npm install

# 重新部署
npm run deploy
```

> **注意**：更新部署**不需要**重新创建 Vectorize 索引，已有向量数据不受影响。

---

## 更换 Embedding 模型

> ⚠️ **更换模型后必须重建索引！** 不同模型生成的向量维度不同，混用会导致查询失败。

步骤：

1. 在 App 设置中更换 Embedding 模型
2. 如果新模型的维度与旧模型不同，需要**删除旧索引并创建新索引**：
   ```bash
   # 删除旧索引
   npx wrangler vectorize delete github-stars

   # 创建新索引（维度与新模型一致）
   npx wrangler vectorize create github-stars --dimensions=1024 --metric=cosine
   ```
3. 在 App 中点击 **重建向量索引**

---

## 文件说明

| 文件              | 说明                                                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`    | Worker 主源码（TypeScript，CLI 部署入口，推荐使用）                                                                                                                               |
| `src/metadata.ts` | 向量元数据安全压缩模块（写入 `/upsert` 前将单条向量元数据压缩至 ≤ 9500 字节，避免触发 Vectorize 10 KiB 限制）                                                                     |
| `deploy.mjs`      | 一键交互式部署向导主脚本（零依赖 Node.js TUI，支持中英双语及 `--lang` / `--quick` / `--status` / `--help` 参数）                                                                  |
| `deploy.sh`       | macOS / Linux 一键部署启动脚本（调用 `deploy.mjs`）                                                                                                                               |
| `deploy.bat`      | Windows CMD 一键部署启动脚本（调用 `deploy.mjs`）                                                                                                                                 |
| `deploy.ps1`      | Windows PowerShell 一键部署启动脚本（调用 `deploy.mjs`）                                                                                                                          |
| `worker.js`       | 历史手动粘贴备用文件（纯 JS），**已落后于 `src/index.ts`**（缺少元数据安全压缩、默认阈值仍为 `0.3` 且缺少 `topK` 下界与非有限值防御性校验），建议优先通过 CLI 部署 `src/index.ts` |
| `wrangler.toml`   | Wrangler 部署配置                                                                                                                                                                 |
| `package.json`    | 依赖声明与部署脚本                                                                                                                                                                |

## API 接口

| 方法 | 路径          | 说明与运行约束                                                                                                                                              |
| ---- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST | `/upsert`     | 批量写入向量；写入前自动执行元数据安全压缩（单条元数据裁剪至 ≤ 9500 字节，留足余量避免超过 Vectorize 10 KiB 上限）                                          |
| POST | `/query`      | 向量相似度查询；默认 `topK=20`、`threshold=0.35`；受 Vectorize V2 `returnMetadata: 'all'` 限制，`topK` 会自动裁剪至 `[1, 50]`（非有限数值回退为 `20`）      |
| POST | `/delete`     | 删除指定向量（按 `ids` 数组批量删除）                                                                                                                       |
| POST | `/cleanup`    | 清理不在 `keepIds` 列表中的向量；通过零向量采样最多迭代 10 轮、每轮最多处理 100 条（单次调用最多处理 1000 个向量）                                          |
| POST | `/get-by-ids` | 按 `ids` 数组批量查询已存在向量的 ID 与元数据（单次最多 200 个 ID，内部按 20 条分批调用 `VECTORIZE.getByIds`，不返回 `values`），用于本地增量状态恢复与对账 |
| GET  | `/status`     | 获取索引状态（返回 `vectorCount` 与 `dimensions`）                                                                                                          |

所有请求需要携带严格区分大小写的 `Authorization: Bearer <AUTH_TOKEN>` 请求头（不接受小写 `bearer ` 或多余空白）；`src/index.ts` 会先对令牌与已配置的 `AUTH_TOKEN` 分别计算 SHA-256 摘要，再通过 `crypto.subtle.timingSafeEqual` 执行常量时间比对，防止时序侧信道泄露。

## 本地开发

```bash
npm run dev
```

## 常见 Embedding 模型维度参考

| 模型                            | 维度     | 多语言 | 价格    |
| ------------------------------- | -------- | ------ | ------- |
| OpenAI text-embedding-3-small   | **1536** | ✅     | $0.02/M |
| OpenAI text-embedding-3-large   | **3072** | ✅     | $0.13/M |
| Gemini text-embedding-004       | **768**  | ✅     | 免费    |
| Cohere embed-multilingual-v3.0  | **1024** | ✅     | $0.1/M  |
| Ollama nomic-embed-text         | **768**  | ✅     | 免费    |
| Ollama bge-m3                   | **1024** | ✅     | 免费    |
| 硅基流动 BAAI/bge-large-zh-v1.5 | **1024** | ✅     | ¥0.5/M  |
