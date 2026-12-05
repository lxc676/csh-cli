# 创三好问卷工具速查手册

## 1. 元数据与问卷导入解析

```bash
# 查询可用模型、平台能力、代理 IP、地区与统计分析能力
csh survey models --json
csh survey platforms --json
csh survey ip-options --json
csh survey regions --json
csh survey capabilities --json

# 导入已有问卷（链接 / HTML / JSON）
csh survey import-url --url "https://www.wjx.cn/vm/xxxx.aspx" --json
csh survey import-html --file ./survey.html --source-name "研究问卷" --json
csh survey import-json --file ./survey.json --json

# 诊断问卷题型与适合的统计分析（信度、效度、回归、中介等）
csh survey inspect-url --url "https://www.wjx.cn/vm/xxxx.aspx" --sample-size 200 --json

# 查看历史导入问卷与版本详情
csh survey list --limit 20 --json
csh survey version --survey-id <surveyId> --version 1 --json
```

## 2. AI 生成问卷（先建单查价，经用户确认再付款）

快捷参数模式：
```bash
csh survey generate \
  --model-id <modelId> \
  --topic "大学生AI写作工具使用意愿影响因素" \
  --goal "验证感知有用性与信任度对持续使用意愿的影响" \
  --audience "在校本科生与研究生" \
  --count 24 \
  --scale 5 \
  --question-types "single,scale" \
  --analysis-methods "descriptive,reliability,efa,regression" \
  --json
```

也可通过 `--file requirements.json` 传入完整的维度（`dimensions`）与必选题（`requiredQuestions`）配置。

## 3. AI 定制对话（带统计指标目标）

```bash
# 1) 创建会话
csh survey ai-session-create --survey-id <surveyId> --version 1 --model-id <modelId> --json

# 2) 发送定制需求（长超时 310s；若超时切勿重发，先执行 ai-session-get 恢复）
csh survey ai-session-message \
  --session-id <sessionId> \
  --revision 1 \
  --model-id <modelId> \
  --sample-size 200 \
  --metrics "cronbach_alpha,kmo,bartlett" \
  --content "希望整体信度大于0.85，自变量对因变量呈显著正向影响" \
  --json

# 3) 查询会话状态与最新方案
csh survey ai-session-get --session-id <sessionId> --json

# 4) 确认方案并创建待支付订单（payload 含 surveyId, surveyVersion, modelId, sampleSize, chatSessionId, chatRevision, confirmedProposalId, deliverySettings）
csh survey ai-confirm --file ./confirm_payload.json --json
```

## 4. 普通投放报价、支付与答卷导出

```bash
# 1) 询价
csh survey quote --survey-id <surveyId> --version 1 --count 200 --json

# 2) 查看订单列表 / 详情 / 取消
csh survey orders --json
csh survey order-get --order-id <orderId> --json
csh survey order-cancel --order-id <orderId> --json

# 3) 经用户确认价格后，生成微信/支付宝付款单（返回付款链接/二维码和 orderNo）
csh survey pay \
  --kind questionnaire \
  --title "AI问卷生成" \
  --provider wechat \
  --upstream-order-id <orderId> \
  --json

# 4) 轮询支付状态
csh survey pay-status --order-no <orderNo> --json

# 5) 查交付进度与导出答卷
csh survey delivery-list --limit 20 --json
csh survey delivery-get --order-id <orderId> --json
csh survey export --order-id <orderId> --format csv --out ./answers.csv --json
```
