---
name: csh-assistant
description: >
  创三好（CSH）CLI 业务助手，通过 `csh` 命令调用降AI（降AIGC率）、降重（降重复率）、双降、
  查AI（AIGC 文本与 .docx/.txt 文档检测及报告下载）以及问卷工具（链接/HTML/JSON 导入解析、
  统计分析诊断、AI 问卷生成与定制对话、投放报价、订单支付查询与答卷 CSV/JSON 导出）。
  当用户要求降AI、降重、去AI味、查AI率、AIGC检测、检测论文AI占比、做问卷/解析问卷链接/
  问卷投放/导出问卷答卷，或提到 `csh` 命令时激活。
  不用于纯通用编程、日常问答、无检测/降重需求的普通写作，也不处理论文全文生成与写作工作台模块。
---

# 创三好（`csh`）AI Agent 执行规范

本 Skill 通过 `csh` CLI 调用创三好后端服务。**所有命令默认加 `--json`**，以便获得稳定的结构化返回（进度日志输出到 `stderr`，JSON 结果输出到 `stdout`）。

> 本版本仅覆盖：**降AI / 降重（`rewrite`）**、**查AI / AIGC 检测（`detect`）**、**问卷工具（`survey`）** 与 **账号余额/额度（`auth` / `account`）**；不包含论文全文生成与其他论文工具。

---

## 一、前置预检与微信扫码登录（每次执行业务前必做）

1. **检查 CLI 是否可用**：
   - 优先执行 `csh --version`；若本机未全局安装，可改用 `npx -y chuangsanhao-cli --version`（或在项目仓库内使用 `pnpm cli`）。
2. **检查登录状态**：
   ```bash
   csh auth status --json
   ```
   - 默认连接官方服务 `https://c.cpaper.top`（无需向用户询问网址；仅当用户指定私有/测试地址时才加 `--base-url`）。
   - 若返回 `authenticated: false` 或退出码 `3`，**优先直接发起微信扫码登录**：
     1. 直接运行生成微信登录二维码：
        ```bash
        csh auth qr-create --json
        ```
     2. 把返回的 `qrCodeUrl` 同时以 **Markdown 图片 + 可点击链接** 展示给用户（二维码有效期 10 分钟）：
        `![微信扫码登录](<qrCodeUrl>)`
        请用户打开微信扫码确认登录，并停下来等待用户回复确认。
     3. 用户扫码确认后，执行：
        ```bash
        csh auth qr-wait --token <loginToken> --json
        ```
        成功后登录态自动保存到 `~/.csh/config.json`，随后继续原有业务。
   - 若服务端未开启微信扫码登录或用户偏好账号密码登录，可引导用户在终端自行运行 `csh auth login --account 你的账号`（**严禁在聊天中索要或打印用户明文密码**）。
   - 遇到环境异常或排查问题时，可执行 `csh doctor --json` 一次性查看版本、官网连通性、登录态、钱包余额与 Skill 状态。

---

## 二、铁律：计费、余额不足充值引导与幂等恢复

涉及真金白银和账号额度，必须严格遵守以下 5 条规则：

1. **付费/扣额度前必须先询价并获用户确认**
   - **文档降AI / 降重**：提交前必须先执行 `csh rewrite file-quote --file <路径> --json`，向用户明确汇报提取字数、计费方式、预估费用及余额是否充足，经用户确认后再执行 `csh rewrite file`。
   - **查AI（AIGC 检测）**：提交前必须先执行 `csh detect text-quote` 或 `csh detect file-quote`，告知预估费用/额度并获确认后再提交检测。
   - **问卷生成 / AI 定制 / 投放**：先询价或创建待支付订单，向用户清晰展示价格；**严禁未经用户明确确认调用 `csh survey pay`**。调 `pay` 后把支付链接/二维码信息交给用户扫码，再轮询 `csh survey pay-status`。
2. **余额不足 / 额度用尽时必须提示前往官网充值并立即停止**
   - 当询价返回 `sufficient: false`（或 `walletSufficient: false`），或者任何接口返回退出码 `4`（余额不足 / 额度超限）时：
     - **严禁重复尝试提交任务**；
     - 向用户清楚说明当前余额/额度不足的原因，并直接给出返回结果里的官网链接：
       - 钱包充值页：`rechargeUrl`（`<baseUrl>/payment/wallet`）
       - 会员/套餐购买页：`packagesUrl`（`<baseUrl>/payment/packages`）
     - 提醒用户在官网完成充值后回复「已充值」，再继续刚才的任务。
3. **严禁重复提交已发出但中断的任务**
   - `rewrite` 与 `detect` 均使用 `requestId` 做服务端幂等。
   - 遇到超时（退出码 `6`）或任务冲突（退出码 `5` / `REQUEST_IN_PROGRESS` / `ORIGINAL_REQUEST_UNKNOWN`），**禁止换新 `requestId` 重试**，必须用原 `requestId` 查询恢复：
     - 文本改写：`csh rewrite request <requestId> --json`
     - 文档改写：`csh rewrite file-request <requestId> --json`
     - 文本查AI：`csh detect request <requestId> --json`
   - 问卷 AI 对话 `csh survey ai-session-message` 超时后，**严禁自动重复 POST**，必须先运行 `csh survey ai-session-get --session-id <id> --json` 检查最新会话状态。
4. **文件任务互斥检查**
   - 文档改写执行期间，账号会锁定其他文本/文件任务；发起新任务前可用 `csh rewrite active --json` 检查是否存在未完成任务。
5. **不要暴露内部凭据**
   - 严禁读取或打印 `~/.csh/config.json` 中的 `token` 明文。

---

## 三、核心场景标准工作流

### 场景 1：文本 / 文档 查AI（AIGC 检测）
- **字数与格式路由**：文本查AI 上限 **2000 字**；文档模式支持 `.docx` 和 `.txt`（≤ 30MB）。**如果用户给的长文超过 2000 字，自动保存为临时 `.txt` 文件走文档模式（`detect file`）**，不要硬塞文本接口。
- **文本查AI（≤ 2000 字）**：
  1. 询价：`csh detect text-quote --text "..." --json`（或 `--file ./draft.txt`）
  2. 经用户确认后检测：`csh detect text --platform cnki --lang zh --text "..." --json`
- **文档查AI（`.docx` / `.txt`）**：
  1. 询价：`csh detect file-quote --file ./paper.docx --json`
  2. 经用户确认后提交并等待下载报告：
     ```bash
     csh detect file --file ./paper.docx --platform cnki --lang zh --wait --out ./report.zip --json
     ```
- 详细参数与平台对照表见 [references/rewrite-and-detect.md](references/rewrite-and-detect.md)。

### 场景 2：降AI / 降重 / 双降
- **字数与格式路由**：文本改写限制 **20–2000 字**；文档模式支持 `.docx` 和 `.txt`（≤ 30MB，旧版 `.doc` 提示先另存为 `.docx`）。**超过 2000 字的长文请保存为 `.txt` 或直接对 `.docx` 走文档模式（`rewrite file`）**。
- **先确认三要素**（用户未说明时简短询问或展示默认选项）：
  - `--type`：`aigc`（降AI）、`dedup`（降重）、`both`（双降）
  - `--platform`：如 `cnki`（知网）、`cqvip`（维普）、`wanfang`（万方）、`turnitin`、`zerogpt` 等（运行 `csh rewrite platforms` 查看全部）
  - `--strength`：`default` / `standard`（默认） / `professional`
- **文本改写**：
  ```bash
  csh rewrite text --type aigc --platform cnki --lang zh --strength standard --file ./part.txt --out ./part_out.txt --json
  ```
- **文档改写（`.docx` / `.txt`）**：
  1. 检查活跃任务锁：`csh rewrite active --json`
  2. 询价并向用户确认：`csh rewrite file-quote --file ./paper.docx --json`
  3. 确认后提交、轮询并下载：
     ```bash
     csh rewrite file --file ./paper.docx --type aigc --platform cnki --lang zh --strength standard --wait --out ./paper_rewritten.docx --json
     ```
- **组合建议**：若用户说“帮我看看 AI 率高不高，高的话帮我降一下”，先走 **场景 1 查AI** → 汇报 AI 占比 → 询问用户目标平台与强度并经确认后再走 **场景 2 降AI**。

### 场景 3：问卷工具（导入解析、诊断、生成、AI 定制、投放与导出）
- **解析与诊断已有问卷**：
  ```bash
  csh survey import-url --url "https://www.wjx.cn/vm/xxxx.aspx" --json
  csh survey inspect-url --url "https://www.wjx.cn/vm/xxxx.aspx" --sample-size 200 --json
  ```
- **AI 生成问卷**：先 `csh survey models --json` 选模型 → `csh survey generate ... --json` 创建待支付订单 → 汇报金额经用户确认后走 `csh survey pay` 扫码付款。
- **普通投放询价与答卷导出**：
  - 询价：`csh survey quote --survey-id <id> --version 1 --count 200 --json`
  - 查进度：`csh survey delivery-get --order-id <orderId> --json`
  - 导出答卷：`csh survey export --order-id <orderId> --format csv --out ./answers.csv --json`
- 完整命令与 JSON 字段模板见 [references/survey.md](references/survey.md)。

---

## 四、常见退出码速查

| 退出码 | 含义 | 处理动作 |
| :---: | :--- | :--- |
| `0` | 成功 | 读取 `data` 字段继续下一步 |
| `2` | 参数或输入格式错误 | 修正参数后重试（未扣费） |
| `3` | 未登录或会话失效 | 优先发起微信扫码登录（`csh auth qr-create` → 展示二维码 → `csh auth qr-wait`） |
| `4` | 余额不足或额度超限 | 立即停止扣费任务，展示 `rechargeUrl`（官网充值页）与 `packagesUrl`（套餐页），请用户充值后再继续 |
| `5` | 任务冲突或原请求处理中 | **切勿重复提交**，查询活跃任务或用原 `requestId` 恢复 |
| `6` | 网络异常或轮询超时 | 用原 `requestId` / `statusUrl` / `taskId` / `sessionId` 查询，不重发写请求 |
