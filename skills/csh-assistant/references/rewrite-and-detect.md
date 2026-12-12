# 降AI / 降重 / 查AI 平台算法与命令速查手册

## 1. 支持的 14 大主流检测与改写平台（`--platform`）

可传英文 Key 或中文别名（CLI 自动规范化）。不同检测平台在 2025–2026 年经历了多轮底层算法迭代，**务必按学校/期刊最终送审的目标平台精准选择 `--platform`**，避免跨平台混用：

| Key | 平台名称 | 支持英文 (`--lang en`) | 近期算法演进与核心检测特征 | 推荐策略 |
| :--- | :--- | :---: | :--- | :--- |
| `cnki` | 知网（CNKI） | 是 | 2025-12-28 底层句式识别升级；2026-10-24 AIGC 算法大更新。BERT 风格向量 + 多维交叉验证，覆盖正文、表格与图注，对总分总模板和流畅过渡词极敏感 | 优先 `standard`，高风险段落再上 `professional` |
| `cqvip` | 维普（CQVIP） | 是 | 2025-02-26 上线英文 AIGC 检测；2026-05 多维校验收紧。BERT + 统计学混合，强打击简单同义词替换与回译 | 按需选 `aigc` 或 `both`，英文论文配合 `--lang en` |
| `turnitin` | Turnitin | 是 | 2025-08-27 上线 AI Bypasser/Humanizer 痕迹识别；2026 年中统一报告视图。专有 Transformer 学术检测模型 | 英文稿件使用 `--lang en`，优先 `standard` / `professional` |
| `wanfang` | 万方 | 否 | 2025 全面上线 AIGC 检测；2026 神经网络迭代，强化中英混排与专业术语嵌套语境识别 | `--platform wanfang --lang zh` |
| `gezida` | 格子达 | 否 | 2026 重大升级，高校毕设系统深度适配主流大模型特征与跨语种路径 | `--platform gezida --lang zh` |
| `zerogpt` | ZeroGPT | 是 | 2025–2026 转向块级（~300 词）联合评估，对段落句长均匀性极其敏感 | 英文稿件使用 `--lang en`，打破长短句均质化 |
| `zhuque` | 朱雀 | 否 | 2025–2026 持续扩充多模型（含 DeepSeek/GPT/Claude）样本特征库 | `--platform zhuque --lang zh` |
| `paperpass` | PaperPass | 否 | 2025–2026 查重 + AIGC 双轨升级，兼顾句式均匀性与文献重合度 | 双高时选 `--type both` |
| `paperyy` | PaperYY | 否 | 2025–2026 双轨快速初筛架构 | `--platform paperyy --lang zh` |
| `daya` | 大雅 | 否 | 2025–2026 文献比对与 AIGC 特征联合更新 | `--platform daya --lang zh` |
| `bigan` | 笔杆网 | 否 | 高校常用检测体系适配 | `--platform bigan --lang zh` |
| `huachen` | 华宸 | 否 | 细分高校检测体系适配 | `--platform huachen --lang zh` |
| `paperred` | Paperred | 否 | 综合查重与 AIGC 检测适配 | `--platform paperred --lang zh` |
| `generic` | 通用 | 是 | 跨平台通用学术风格重构与去 AI 特征优化 | 未确定学校指定平台时使用 |

## 2. 改写模式与强度说明

- `--type`：
  - `aigc`：专项降AI（打破 AI 写作风格向量、句长均匀性与高频 AI 词汇指纹）
  - `dedup`：专项降重（主动/被动视角转换、因果重构与精确学术词汇替换）
  - `both`：降AI + 降重双降（双层策略协同处理，适合重复率与 AI 率双高稿件）
- `--strength`：
  - `default`：轻度润色，最小化改动幅度
  - `standard`：标准模式（默认推荐，平衡降幅与学术原貌）
  - `professional`：加强专业版（深度语篇与句法重构，适合复检仍偏高的高风险段落）
- 文件与字数约束：
  - 文本降AI/降重：**20–2000 字**；文本查AI：**≤ 2000 字**。
  - 文档模式：仅支持 `.docx` 和 `.txt`，单文件上限 **30 MB**（旧版 `.doc` 或 `.pdf` 需先转换为 `.docx`）。
  - **超过 2000 字的长文请自动保存为 `.txt` 或直接对 `.docx` 走文档模式**。

## 3. 完整命令速查

```bash
# 查看账户状态与额度
csh account wallet --json
csh account quota --json

# 文本查AI（先询价再检测）
csh detect text-quote --text "论文段落..." --json
csh detect text --platform cnki --lang zh --text "论文段落..." --json

# 文档查AI（先询价再提交、轮询并下载报告压缩包）
csh detect file-quote --file ./paper.docx --json
csh detect file --file ./paper.docx --platform cnki --lang zh --wait --out ./aigc_report.zip --json
csh detect file-status --task-id 123 --json
csh detect history --mode file --limit 10 --json

# 文本降AI / 降重（支持 --text / --file / --stdin）
csh rewrite text --type aigc --platform cnki --lang zh --strength standard --file ./section.txt --out ./section_new.txt --json

# 文档降AI / 降重（先查锁、再询价、确认后提交并下载）
csh rewrite active --json
csh rewrite file-quote --file ./paper.docx --json
csh rewrite file --file ./paper.docx --type both --platform cnki --lang zh --strength standard --wait --out ./paper_done.docx --json

# 增加重复率（参考文献增重：先询价，确认后一键执行并直接输出最终文档/正文）
csh rewrite boost-quote --file ./paper.docx --json
csh rewrite boost --file ./paper.docx --target 8 --mode blend --platform cnki --lang zh --out ./paper_boost.docx --json
csh rewrite boost --file ./paper.txt --target 8 --json
csh rewrite boost-status --session-id <sessionId> --out ./paper_boost.docx --json

# 断点恢复与历史下载（切勿重复提交）
csh rewrite request <requestId> --json
csh rewrite file-request <requestId> --json
csh rewrite job-status --status-url "/api/rewrite/jobs/xxx?accessToken=yyy" --json
csh rewrite history --type file --page 1 --page-size 10 --json
csh rewrite download --record-id 456 --out ./paper_done.docx --json
```
