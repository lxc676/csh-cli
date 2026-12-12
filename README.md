# 创三好 CLI (`csh`) & AI Agent Skill

[![npm version](https://img.shields.io/npm/v/chuangsanhao-cli?color=007AFF&label=npm)](https://www.npmjs.com/package/chuangsanhao-cli)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Official Site](https://img.shields.io/badge/官网-c.cpaper.top-007AFF)](https://c.cpaper.top)

**面向学术写作与实证研究场景的官方命令行工具与 AI Agent 技能套件。**

将 [创三好（c.cpaper.top）](https://c.cpaper.top) 的 **多平台分算法降AI / 降重**、**AIGC 风险检测** 与 **科研问卷解析/生成/实证数据工作流** 封装为统一 CLI（`csh`）与内置 Agent Skill（`csh-assistant`）。安装一次，即可在 **Claude Code、Cursor、Codex、Antigravity** 等主流 AI Agent 中直接通过自然语言编排执行，彻底告别网页端反复上传、等待、下载的割裂体验。

---

## 为什么不直接让通用大模型改论文？

2025–2026 年，国内外主流学术检测系统已全面从早期的词频统计升级为 **深度学习风格识别 + 多维特征交叉验证**。直接把论文丢给通用大模型（ChatGPT / Claude / DeepSeek 等）让其“帮我降AI”或“换种说法”，往往会陷入以下困境：

| 维度 | 直接用通用大模型自行改写 | AI Agent + `csh` 专业学术引擎 |
| :--- | :--- | :--- |
| **风格指纹** | 模型生成的“改写文本”仍带有强烈的 AI 风格向量，容易被 BERT/Transformer 检测器识别为“AI 润色/二次生成” | **分平台专属策略**：按目标检测系统的最新算法特点打破 AI 风格向量、句长均匀性与模板化逻辑链 |
| **平台差异** | 一套提示词硬套所有平台，忽视知网、维普、Turnitin、ZeroGPT 等截然不同的判定维度 | **14 大主流中英文平台独立路由**，按学校/期刊指定系统精准匹配 |
| **长文档与格式** | 上下文截断、手动复制粘贴易丢公式/图表结构、需要人工分段拼接 | 原生支持 `.docx` / `.txt` 整篇文档（最高 30MB）异步处理、自动轮询与结果直落本地 |
| **检测与闭环** | 无法获知真实 AIGC 风险占比，只能盲改 | 支持「**先查AI定位风险 → 分平台靶向降AI/降重 → 下载官方检测报告与改写成品**」全自动闭环 |

> **最佳实践分工**：让本地 AI Agent 负责管理你的本地论文文件、拆解任务与对比修订；把最核心的 **分平台 AIGC 检测、学术级降AI/降重与科研问卷数据工程** 交给 `csh` 执行。

---

## 2025–2026 主流检测平台算法演进与适配矩阵

各主流检测平台在 2025–2026 年经历了多轮底层算法迭代。`csh` 持续同步各平台最新判定特征，调用时通过 `--platform <key>`（支持英文 Key 或中文名称）指定目标平台即可自动匹配对应优化策略：

| 平台 (`--platform`) | 支持语言 | 公开算法演进与重要更新节点 | 核心检测机制与关注重点 |
| :--- | :---: | :--- | :--- |
| **知网** (`cnki`) | 中 / 英 | **2025-12-28** 底层大模型句式识别大升级；<br>**2026-10-24** 个人/高校 AIGC 算法重大迭代 | 基于深度语义编码与写作风格向量，已将**表格内容、图注说明、模板化总-分-总结构、高频过渡连接词**纳入细粒度多维交叉验证，区分纯 AI 生成与混合润色。 |
| **维普** (`cqvip`) | 中 / 英 | **2025-02-26** 正式上线英文 AIGC 检测并升级多模型识别；<br>**2026-05** 毕业季多维特征校验收紧 | BERT 语义 + 统计学混合判别架构，对简单同义词替换、语序微调及跨语种回译“洗稿”识别敏感度极高。 |
| **Turnitin** (`turnitin`) | 英 / 中 | **2025-08-27** 正式上线 **AI Bypasser / Humanizer** 改写痕迹识别；<br>**2026 年中** 统一 AI 报告视图并扩展多语种模型 | 专有 Transformer 学术检测模型，重点捕捉英文学术句法过渡与常规改写工具残留指纹；改写需侧重深度语义与句法重构。 |
| **万方** (`wanfang`) | 中 | **2025** 全面上线 AIGC 文本识别系统；<br>**2026** 神经网络模型持续迭代 | 神经网络深度学习模型，强化对**中英文混合文本、专业术语嵌套语境**下隐性生成痕迹与词汇多样性的捕捉。 |
| **格子达** (`gezida`) | 中 | **2026** 完成重大版本升级 | 深度适配国内外主流大模型特征，优化跨语种文献识别路径，并增强“文本 + 图表”多维识别能力。 |
| **ZeroGPT** (`zerogpt`) | 英 / 中 | **2025–2026** 转向块级（~300 词窗口）评分与更严苛阈值 | 困惑度（Perplexity）与句长突发性（Burstiness）块级联合评估，单一均质段落即可显著拉高整篇风险分值。 |
| **朱雀** (`zhuque`) | 中 | **2025–2026** 持续扩展多模型（含 DeepSeek / GPT / Claude 等）样本库 | 面向通用与学术初筛场景的多模型语义特征判别。 |
| **PaperPass** (`paperpass`) | 中 | **2025–2026** 全面升级“查重 + AIGC 检测”双轨架构 | 兼顾传统文献比对与句式均匀性、词汇重复特征分析。 |
| **PaperYY** (`paperyy`) | 中 | **2025–2026** 同步双轨检测与快速初筛模型 | 覆盖初稿阶段的快速重复率与 AIGC 风险定位。 |
| **大雅** (`daya`) | 中 | **2025–2026** 文献比对与 AIGC 特征联合更新 | 高校常用检测体系，兼顾段落逻辑一致性与文献重合度。 |
| **笔杆网 / 华宸 / Paperred / 通用** | 中（`generic` 支持中/英） | 持续随主流大模型特征同步迭代 | 对应 `bigan`、`huachen`、`paperred`、`generic`，满足细分高校与综合场景需求。 |

> 运行 `csh rewrite platforms` 可随时查看当前 CLI 支持的全部平台 Key 与双语支持列表。

---

## 核心能力全景

### 1. 降AI / 降重 / 双降 (`csh rewrite`)
- **三种模式**：`aigc`（专项降AI）、`dedup`（专项降重）、`both`（降AI + 降重双降）。
- **三档改写强度**：`default`（轻度润色）、`standard`（标准推荐，兼顾通过率与学术原貌）、`professional`（深度专业重构，适合高风险段落与严苛平台）。
- **双输入形态**：
  - **文本流式改写（20–2000 字）**：SSE 实时流式返回，支持 `--text`、`--file` 与管道 `--stdin`。
  - **全文文档改写（`.docx` / `.txt`，最高 30MB）**：自动上传、队列等待、进度轮询并在完成后直接下载到本地指定路径。
- **幂等与断点恢复**：每次提交自动生成唯一 `requestId`；遇到网络波动或超时可通过 `csh rewrite request <id>` / `csh rewrite file-request <id>` 直接取回原结果，绝不重复提交。

### 2. 查AI / AIGC 风险检测 (`csh detect`)
- **文本快速检测（≤ 2000 字）**：即时返回 AI 特征占比、疑似 AI 占比、人工占比与风险等级。
- **全文文档检测（`.docx` / `.txt`，最高 30MB）**：异步提交、自动轮询进度，完成后直接下载检测报告压缩包到本地，并返回在线报告工作区 ID。

### 3. 科研问卷与实证数据工程 (`csh survey`)
- **多源导入与结构解析**：支持主流问卷平台链接（`import-url`）、本地 HTML（`import-html`）与 JSON（`import-json`）导入解析，自动识别题型、量表维度与跳题逻辑。
- **统计分析能力预诊断（`inspect-url`）**：根据问卷结构与目标样本量，自动评估可开展的统计分析方法——包括描述统计、信度检验（Cronbach's α）、效度分析（KMO / Bartlett / EFA）、相关性、回归、中介与调节效应等。
- **AI 问卷生成与指标定制**：支持按研究主题、目标受众、量表点数（3/5/7 点）、反向题与分析方法生成规范问卷；支持多轮 AI 定制对话（指定统计指标目标与样本量）。
- **交付跟踪与答卷导出**：随时查询任务交付进度，一键导出真实答卷为标准 UTF-8 **CSV** 或 **JSON** 文件，直接无缝衔接 SPSS / R / Python 数据分析脚本。

---

## 工作原理与隐私安全

```text
  ┌───────────────────────────┐
  │  你的本地 AI Agent / 终端  │  (Claude Code / Cursor / Codex / Antigravity)
  └─────────────┬─────────────┘
                │  自动匹配内置 SKILL.md，调用 csh 命令（--json）
                ▼
  ┌───────────────────────────┐
  │     csh CLI (纯客户端)     │  • 零外部运行时依赖（Node 20+ 原生 fetch）
  │  ~/.csh/config.json (0600)│  • 微信扫码登录 / 账号登录
  └─────────────┬─────────────┘  • 跨源下载 302 自动剥离 Cookie 与 Bearer Token
                │  HTTPS (同源公开接口)
                ▼
  ┌───────────────────────────┐
  │  创三好服务 (c.cpaper.top) │  分平台算法引擎 · 私有文件归属校验 · 问卷工程
  └───────────────────────────┘
```

- **100% 纯前端接口客户端**：本仓库全部源码公开可审计，调用的均为官网面向登录用户的同源公开 HTTPS 接口，不含任何服务端逻辑、数据库或上游凭据。
- **跨源下载凭据隔离**：私有文件下载如遇对象存储/CDN 重定向，CLI 自动在跨源跳转前剥离 `Authorization` 与 `Cookie` 请求头。
- **本地安全存储与原子写入**：登录会话令牌以 `0600` 权限通过临时文件原子写入 `~/.csh/config.json`，并发调用不损坏配置。

---

## 快速开始（2 步即用）

> 环境要求：**Node.js >= 20.0.0**。默认连接官方站点 `https://c.cpaper.top`（可通过 `--base-url` 或环境变量 `CSH_BASE_URL` 切换至任意分站或自定义地址）。

### 第 1 步：安装 CLI（自动完成 Skill 注册）

```bash
# 方式 A：通过 npm 全局安装（国内推荐使用 npmmirror 镜像）
npm i -g chuangsanhao-cli --registry=https://registry.npmmirror.com

# 方式 B：通过官方 npm 源安装
npm i -g chuangsanhao-cli

# 方式 C：直接从 GitHub 仓库安装
npm i -g github:lxc676/csh-cli

# 方式 D：免全局安装直接运行
npx -y chuangsanhao-cli --help
```

> 安装完成后同时注册 `csh`（简写）与 `chuangsanhao-cli`（全称）两个等价命令，并自动将内置 Skill（`csh-assistant`）注册到本机已检测到的 AI Agent 技能目录（`~/.agents/skills` 以及已安装的 `~/.claude/skills`、`~/.cursor/skills`、`~/.codex/skills`），**无需单独下载第二个包**。若你后续新安装了其他 Agent 或使用 `npx` 免安装模式，可随时运行 `csh skill init --target all` 手动补同步。

### 第 2 步：微信扫码登录

```bash
# 推荐：自动打开浏览器展示微信登录二维码，扫码即完成登录
csh auth qr-login --open

# 备选：账号密码登录
csh auth login --account your@email.com

# 可选：一键自检版本、官网连通性、登录态与 Skill 注册状态
csh doctor
```

---

## 在 AI Agent 中的使用示例

完成 `csh skill init` 并刷新你的 AI Agent 后，无需记忆任何命令，直接用自然语言对话即可：

> **示例 1：查AI + 降AI 端到端闭环**
> 「先用知网算法检测一下 `./thesis_ch3.docx` 的 AIGC 率，把结果告诉我；如果超过 15%，再按知网标准强度做一次降AI，输出到 `./thesis_ch3_revised.docx`。」

> **示例 2：英文论文针对 Turnitin 深度重构**
> 「把 `./abstract_en.txt` 按 Turnitin 英文专业强度做一次降AI和降重双降，保留里面的专业术语，结果写到 `./abstract_en_v2.txt`。」

> **示例 3：科研问卷结构诊断与答卷导出**
> 「解析这个问卷星链接 `https://www.wjx.cn/vm/xxxx.aspx`，按 250 份样本诊断一下是否满足信度、EFA 和回归分析要求；顺便把我最近一笔已完成问卷订单的答卷导出成 `./survey_data.csv`。」

---

## 常用命令速查

所有命令均支持 `--json`（纯 JSON 输出到 `stdout`，进度日志输出到 `stderr`），方便 Agent 或 CI/脚本集成。

```bash
# 1. 认证、会员、钱包与自检
csh auth qr-login --open                   # 微信扫码登录
csh auth qr-create --json                  # 仅获取二维码链接与 loginToken（供 Agent 展示）
csh auth qr-wait --token <loginToken>      # 等待扫码确认
csh auth status --json                     # 查看当前登录态
csh account membership --json              # 查看会员时长有效期与免费权益（别名: account sub）
csh account wallet --json                  # 一次查看钱包可用余额、冻结金额与会员状态
csh doctor --json                          # 一键诊断环境、连通性、会员、余额与 Skill 状态
csh upgrade --check --json                 # 检查是否有新版本 CLI 与 Skill
csh upgrade                                # 一键升级 CLI 到最新版并同步 Skill

# 2. 查AI（AIGC 检测）
csh detect text --platform cnki --lang zh --text "待检测学术段落..." --json
csh detect file --file ./paper.docx --platform cnki --lang zh --wait --out ./aigc_report.zip --json
csh detect history --mode file --limit 10 --json

# 3. 降AI / 降重 / 双降 / 增加重复率
csh rewrite platforms                      # 查看全部 14 个支持平台
csh rewrite text --type aigc --platform cnki --lang zh --strength standard --file ./part.txt --out ./part_new.txt
csh rewrite text --type both --platform turnitin --lang en --strength professional --file ./en.txt --out ./en_new.txt
csh rewrite file --file ./paper.docx --type aigc --platform cnki --strength standard --wait --out ./paper_done.docx
csh rewrite boost-quote --file ./paper.docx --json
csh rewrite boost --file ./paper.docx --target 8 --mode blend --out ./paper_boost.docx --json
csh rewrite history --type file --page 1 --page-size 10 --json

# 4. 问卷工具
csh survey import-url --url "https://www.wjx.cn/vm/xxxx.aspx" --json
csh survey inspect-url --url "https://www.wjx.cn/vm/xxxx.aspx" --sample-size 200 --json
csh survey models --json
csh survey capabilities --json
csh survey delivery-list --limit 20 --json
csh survey export --order-id <orderId> --format csv --out ./answers.csv
```

---

## 结构化输出与退出码规范（面向自动化集成）

当传入 `--json` 时，所有命令统一返回标准 JSON 信封：

```json
// 成功
{ "ok": true, "data": { "...": "..." } }

// 失败
{ "ok": false, "error": { "code": "ERROR_CODE", "message": "可读中文说明", "details": {} } }
```

| 退出码 | 语义 | 推荐自动化处理 |
| :---: | :--- | :--- |
| `0` | 执行成功 | 解析 `data` 继续下一步 |
| `1` | 通用运行时错误 | 记录错误原因并人工检查 |
| `2` | 参数或本地文件校验失败 | 检查参数格式、文件扩展名（`.docx`/`.txt`）或体积上限（30MB） |
| `3` | 未登录或会话已过期 | 触发 `csh auth qr-login` / `qr-create` 重新认证 |
| `4` | 账户可用额度不足或受限 | 暂停提交并按返回指引处理 |
| `5` | 任务冲突或原请求正在处理 | 使用原 `requestId` 查询恢复，切勿重复发起 |
| `6` | 网络异常或轮询超时 | 使用原 `requestId` / `taskId` / `statusUrl` 继续查询状态 |

---

## 环境变量

| 变量名 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `CSH_BASE_URL` | 覆盖服务端点地址（支持官网、分站或本地环境） | `https://c.cpaper.top` |
| `CSH_TOKEN` | 直接注入会话令牌（CI / 无状态容器场景） | 读取 `~/.csh/config.json` |
| `CSH_CONFIG_PATH` | 自定义配置文件保存路径 | `~/.csh/config.json` |
| `CSH_NO_UPDATE_NOTIFIER` | 设为 `1` 可关闭每 12 小时一次的自动版本更新提醒 | 未设置（开启） |

---

## 本地开发与源码验证

```bash
git clone https://github.com/lxc676/csh-cli.git
cd csh-cli
npm install
npm run check   # TypeScript 严格类型检查
npm run build   # 构建单文件产物 dist/cli.mjs
npm test        # 运行端到端单元测试
```

## License

[MIT](./LICENSE) © 创三好 ([c.cpaper.top](https://c.cpaper.top))
