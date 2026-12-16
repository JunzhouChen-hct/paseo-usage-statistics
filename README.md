# Paseo 用量统计（Usage Statistics）

Paseo 插件，运行时 ID 为 `codex-subscription`（与目录名 `paseo-usage-statistics` 不同）。它在本机读取 Codex 订阅额度与重置卡，并统计已启用 provider 的 Token 用量与预估费用。

## 功能特性

- **Codex 订阅额度**：显示剩余百分比、重置倒计时、匀速进度标记与“消耗偏快/偏慢”判断，以及按当前剩余额度预计到重置时可恢复的比例。
- **额度周期**：支持 5 小时、每周、月度窗口；月度窗口默认隐藏，可在设置中打开。
- **重置卡**：显示可用张数与最早到期时间；确认后调用 Codex 兑换 1 张，使用幂等键识别已完成的兑换，避免重复消耗。
- **侧边栏入口**：侧边栏底部显示 Codex 周额度进度条与匀速标记（账号未返回周额度时只显示图标）；命令中心也可打开“用量统计”。
- **Token / 费用统计**：两种视图，支持 1 / 7 / 30 / 90 天区间、按 provider 筛选、按模型或按时间明细、按 provider 分色的趋势图。
- **费用估算**：自动同步 Agent Speed 的公开模型价格表，处理适用的加速模式、长上下文和分时费率；同步失败时使用本地缓存或内置 OpenAI、Anthropic 费率。优先使用自定义费率，其次使用会话记录自带费用，再使用自动费率。
- **模型计价**：自动费率先匹配响应模型，再匹配 Paseo 模型显示名；名称对应多个模型或未找到费率时显示原因，可手动设置费率。
- **币种**：费用可按 USD 或 CNY 显示，汇率可配置；自定义费率可单独选择币种并随汇率换算。
- **隐私**：主机名和账号邮箱默认打码，点击工具栏的眼睛图标才读取完整邮箱。
- **自动刷新**：额度与用量每 5 分钟刷新一次，额度倒计时每 15 秒更新。
- **价格表同步**：启动后按上次同步时间检查，超过 24 小时自动同步；失败后每小时重试。仅下载公共价格表，不上传本地模型和用量；费用页可手动同步。

## 安装

要求 Paseo **>= 0.17.0**（见 `paseo-plugin.json`）。安装前先在 Paseo 设置中开启插件功能。

本地目录安装：

```bash
paseo plugin add /path/to/paseo-usage-statistics
```

Git 源安装：

```bash
paseo plugin add git:JunzhouChen-hct/paseo-usage-statistics
```

首次安装会提示插件代码在无沙箱环境中运行、需要信任，确认后才会启用。

## 配置与数据来源

### 订阅与重置卡

查询订阅额度、查看邮箱和兑换重置卡时，插件从 Paseo 主机读取当前 Codex Provider 的启动配置，按需启动独立的短时 app-server。默认运行 `codex app-server`。如果设置了 `agents.providers.codex.command`，插件在该命令及其参数后追加 `app-server`，并应用主机和 Provider 的环境变量。无需另配插件。请确保该入口已登录 ChatGPT 账号。

Codex 已禁用、配置读取失败或指定入口启动失败时，插件会报错，不会改用其他入口或连接本地常驻 daemon。插件不经过 Agent 启动钩子，需要隔离时请将受管入口设为 Codex Provider 的启动命令。

### Token 用量

只统计在 Paseo 中启用、且有可用数据来源的 provider：

| provider | 读取位置 |
| --- | --- |
| `codex` | `$CODEX_HOME`（默认 `~/.codex`）下的 `sessions/`、`archived_sessions/` 中的 `rollout-*.jsonl` |
| `claude` | `$CLAUDE_CONFIG_DIR`（默认 `~/.claude`）下 `projects/` 中的 `*.jsonl` |
| `pi` | `$PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`）下 `sessions/`，可用 `PI_CODING_AGENT_SESSION_DIR` 单独覆盖 |
| `opencode` | `$XDG_DATA_HOME`（默认 `~/.local/share`）下 `opencode/` 的消息 JSON 与 `opencode*.db`（通过 Node 内置 `node:sqlite` 只读访问） |

上述环境变量也可通过 Paseo 的 provider 环境变量覆盖配置。其他已启用但没有日志解析器的 provider，会订阅 Paseo 的 `turn_completed` 事件，把用量写入 `$PASEO_HOME/plugin-data/codex-subscription/turn-usage/`（默认 `~/.paseo`），保留 90 天。数据源无需用户额外配置。

### 可配置项（按主机保存）

- 费用显示币种（USD / CNY，默认 USD）和人民币汇率（默认 6.8）。
- 自定义模型费率：按 provider + 模型覆盖未缓存输入、输出、缓存读取、缓存写入四类价格。
- 设置 > 额度显示：是否展示月度额度窗口（默认关闭）。

## 使用

1. 点击侧边栏底部的“用量统计”，或在命令中心搜索“用量统计”打开页面。
2. 顶部切换“额度 / 费用 / Token”；右上角眼睛图标切换主机名与邮箱的显示，刷新按钮立即重新读取。
3. 额度页展示各额度窗口的剩余百分比、重置倒计时、匀速标记和预计恢复比例；点击卡片查看详情，重置卡也在详情中查看和使用。
4. 费用与 Token 页可选择区间、筛选供应商、切换明细分组；费用页还可切换显示币种、编辑模型费率。
5. 费用为“API 等价费用”，按本地会话记录和公开/自定义费率估算，不代表订阅或网关的实际账单；读取失败的文件或无法核对的记录会在页面底部提示，统计可能不完整。

## 开发

```bash
cd /path/to/paseo-usage-statistics
npm install        # 安装开发依赖
npm run typecheck  # tsc --noEmit
```

源码分为 `index.client.tsx`、`index.server.ts` 与 `client/`、`server/`、`shared/`；没有测试或打包脚本，生产依赖由插件清单的 `build` 步骤安装。
