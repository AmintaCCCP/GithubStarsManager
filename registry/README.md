# Community plugin registry

这个目录是社区插件的**静态注册表**：客户端只从 `community-plugins.json` 里记录的固定版本安装插件，并在解包前校验 `sha256`。没有服务端，也没有"跟随最新版"。

完整流程、审核清单与未决问题见 [`docs/proposals/community-plugin-registry.md`](../docs/proposals/community-plugin-registry.md)。

## 文件

| 文件                                   | 用途                                                                                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `community-plugins.json`               | 已被接受的插件版本。一个条目 = 一个插件的**一个**版本。                                                   |
| `removed-plugins.json`                 | 被撤销或拉黑的插件。`revoke` 停用匹配的已安装版本并阻止安装/更新/回滚，`block` 只阻止新的安装/更新/回滚。 |
| `schemas/community-plugin.schema.json` | `community-plugins.json` 的 JSON Schema。                                                                 |
| `schemas/removed-plugin.schema.json`   | `removed-plugins.json` 的 JSON Schema。                                                                   |

## 贡献流程

1. 插件作者把插件发到自己的 GitHub 仓库，并打 Release、附上 zip 资产。
2. 往本仓库提 PR，**只改 `community-plugins.json`**，新增一条指向该 Release 的固定 URL 与 `sha256`。
3. CI（`.github/workflows/ci.yml`）运行 `node scripts/check-plugin-registry.cjs`，当前自动执行 4 项静态 JSON 检查：
   - 使用 Ajv 校验 `community-plugins.json` 与 `removed-plugins.json` 是否符合对应的 JSON Schema；
   - 校验 `community-plugins.json` 中 `(id, version)` 组合唯一；
   - 校验每条记录的 `permissions` 中声明的 `network:*` 与 `networkTargets` 完全一致；
   - 校验 `removed-plugins.json` 中同一插件的版本覆盖范围互不重叠。
4. 维护者人工审核（以下安全与完整性核验当前不属于 CI 自动门禁，需由维护者人工执行或作为后续自动化目标）：拉取发布 zip 资产并复算 SHA-256、核对 Release tag 或构建证明与 `review.commit` 的绑定关系、排查 zip slip / symlink / `eval` / shell / 未声明网络 / 遥测 / 自更新 / 混淆 / 远程资源等安全风险，并确认描述与行为一致、权限必要、联网域名与数据用途写明且 License 合规。第一阶段社区注册表不接受含 `manifest.main` 的本机代码插件。
5. 合并后客户端才会看到它。

## 客户端约定

- 只安装注册表里写明的固定版本，校验 `sha256` 失败即丢弃。
- 有更高兼容版本时**提示**更新（含 changelog 与权限差异），由用户确认；第一阶段不做自动更新。
- 版本选择、安装、更新和回滚前均检查 `removed-plugins.json`；`revoke` 还会立即停用匹配的已安装版本，异常重叠时优先于 `block`。

本地运行 `npm run check:plugin-registry` 会同时执行 `community-plugins.json` / `removed-plugins.json` 的 Ajv JSON Schema 结构校验，以及跨条目的 `(id, version)` 唯一性、`network:*` 与 `networkTargets` 一致性和移除记录版本重叠检查。
