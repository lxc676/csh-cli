# 创三好官方 CLI 与 AI Agent Skill（`chuangsanhao-cli`）

将 [创三好官网（c.cpaper.top）](https://c.cpaper.top) 的 **降AI、降重、查AI（AIGC 检测）** 与 **问卷工具** 封装为统一命令行工具 `csh`，并内置 AI Agent Skill（`csh-assistant`）。

- **一个包，一次安装**：内置 CLI 可执行程序与 `SKILL.md`，安装一次即可在 Claude Code、Cursor、Codex、Antigravity 等各类 AI Agent 中直接使用。
- **零外部运行时依赖**：基于 Node.js 20+ 原生 `fetch` / `FormData` 构建。
- **安全透明**：纯公开接口客户端，不包含任何服务端逻辑或密钥；会话令牌以 `0600` 权限保存在本机 `~/.csh/config.json`，支持微信扫码登录，扣费前自动询价确认，余额不足自动引导官网充值。

---

## 一、安装

### 方式 1：npm 全局安装（推荐）

```bash
# 国内用户推荐使用阿里镜像秒装
npm i -g chuangsanhao-cli --registry=https://registry.npmmirror.com

# 或使用官方源
npm i -g chuangsanhao-cli
```

### 方式 2：免安装直接运行（`npx`）

```bash
npx -y chuangsanhao-cli --help
```

### 方式 3：直接从 GitHub 安装（或安装 Skill）

```bash
# 直接通过 GitHub 仓库安装 CLI
npm i -g github:lxc676/csh-cli

# 一键安装内置 AI Agent Skill（默认 ~/.agents/skills/csh-assistant）
csh skill init

# 或一键同步到常用所有 Agent 目录（agents / claude / cursor / codex）
csh skill init --target all
```

---

## 二、快速上手（默认直连 `https://c.cpaper.top`）

```bash
# 1. 微信扫码登录（加 --open 自动用浏览器打开二维码）
csh auth qr-login --open

# （备选：账号密码登录）
# csh auth login --account 你的账号

# 2. 一键检查连通性、登录态、钱包余额与 Skill 状态
csh doctor
```

装好 Skill 后，刷新或重启你的 AI Agent，直接用自然语言即可调用：

- 「帮我检测一下 `./paper.docx` 的知网 AIGC 率」
- 「把 `./paper.docx` 按知网标准强度降一下 AI 率，先算一下费用」
- 「解析这个问卷星链接，看看能做哪些统计分析」

---

## 三、核心命令一览

| 命令组 | 能力范围 | 常用示例 |
| :--- | :--- | :--- |
| `csh auth` | 微信扫码登录、账号密码登录、令牌与状态管理 | `csh auth qr-login --open` / `csh auth status` |
| `csh account` | 账号信息、钱包余额（含官网充值链接）、额度快照 | `csh account wallet --json` |
| `csh rewrite` | 文本与 `.docx`/`.txt` 文档降AI、降重、双降、询价、下载 | `csh rewrite file-quote --file ./a.docx` |
| `csh detect` | 文本与 `.docx`/`.txt` 文档查AI（AIGC 检测）、询价、报告下载 | `csh detect file --file ./a.docx --platform cnki --wait --out ./report.zip` |
| `csh survey` | 问卷导入/诊断、AI生成/定制、报价下单、答卷 CSV/JSON 导出 | `csh survey import-url --url ...` / `csh survey export ...` |
| `csh skill` | 一键安装、查看、卸载内置 Skill | `csh skill init --target all` |
| `csh doctor` | 一键诊断官网连通性、登录态、余额与 Skill 状态 | `csh doctor --json` |

---

## 四、常用环境变量与高级参数

- `--json`：输出稳定 JSON 到 `stdout`（进度日志输出到 `stderr`），供 AI Agent 或脚本解析。
- `--base-url <url>` / `CSH_BASE_URL`：覆盖默认官网地址（默认 `https://c.cpaper.top`，支持切换至分站 `https://xxx.cpaper.top` 或本地测试环境）。
- `--token <token>` / `CSH_TOKEN`：覆盖本地会话令牌。
- `CSH_CONFIG_PATH`：自定义配置文件路径（默认 `~/.csh/config.json`）。
- 钱包充值页：`https://c.cpaper.top/payment/wallet`；套餐购买页：`https://c.cpaper.top/payment/packages`。

---

## 五、从源码构建（开源贡献者）

```bash
npm install
npm run check
npm run build
npm test
```
