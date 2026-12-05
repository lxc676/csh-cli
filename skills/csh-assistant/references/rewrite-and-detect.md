# 降AI / 降重 / 查AI 速查手册

## 1. 支持的检测与改写平台（`--platform`）

可传英文 Key 或中文别名（CLI 会自动规范化）：

| Key | 名称 | 支持英文 (`--lang en`) |
| :--- | :--- | :---: |
| `cnki` | 知网 | 是 |
| `cqvip` | 维普 | 是 |
| `wanfang` | 万方 | 否 |
| `paperyy` | PaperYY | 否 |
| `paperpass` | PaperPass | 否 |
| `turnitin` | Turnitin | 是 |
| `zerogpt` | ZeroGPT | 是 |
| `zhuque` | 朱雀 | 否 |
| `gezida` | 格子达 | 否 |
| `bigan` | 笔杆网 | 否 |
| `daya` | 大雅 | 否 |
| `huachen` | 华宸 | 否 |
| `paperred` | Paperred | 否 |
| `generic` | 通用 | 是 |

## 2. 改写模式与强度

- `--type`：
  - `aigc`：仅降AI（降低 AIGC 特征率）
  - `dedup`：仅降重（降低查重重复率）
  - `both`：降AI + 降重双降
- `--strength`：
  - `default`：默认/轻量
  - `standard`：标准（推荐默认）
  - `professional`：专业/深度
- 支持的文件格式：`.docx`、`.txt`（旧版 `.doc` 需先另存为 `.docx`）。
- 文本查AI 上限为 **2000 字**；更长文本请直接走文档查AI（`csh detect file`）。

## 3. 完整命令速查

```bash
# 查看余额与额度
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

# 断点恢复与历史下载（切勿重复扣费）
csh rewrite request <requestId> --json
csh rewrite file-request <requestId> --json
csh rewrite job-status --status-url "/api/rewrite/jobs/xxx?accessToken=yyy" --json
csh rewrite history --type file --page 1 --page-size 10 --json
csh rewrite download --record-id 456 --out ./paper_done.docx --json
```
