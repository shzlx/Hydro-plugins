# Hydro AI 错题分析插件

为 Hydro 在线评测系统接入大模型能力，支持对学生未通过的提交进行结构化错题分析。插件包名：`@hydrooj/ai-assistant`。

## 功能特性

- **管理端自定义配置**：接口地址、模型名称、API 密钥、提示词模板、采样温度等均通过 Hydro 系统设置管理。
- **多种发起方式**
  - 选择本人最近的未通过提交记录。
  - 手动填写题目描述、代码、语言与评测结果。
  - **作业/比赛自动分析**：从作业或比赛查看未通过提交详情时，自动识别来源作业/比赛与当前题目，并立即展示分析结果，无需再次选择或手动触发。
- **比赛时间限制**：比赛记录只有在比赛结束后才允许分析；进行中的比赛不发起模型请求，服务端接口同样拦截。
- **使用次数与硬币商城联动**：需先通过 `@shzlx/shop` 购买使用次数；未购买或次数不足禁止分析；仅分析成功并生成结果后扣减 1 次，失败、超时或异常不扣次数。
- **结构化输出**：错误原因、知识点定位、解题思路、改进建议、易错点提示，统一返回并渲染。
- **异常处理与权限控制**：区分功能未启用、配置缺失、超时、上游错误、非法响应、比赛未结束、无权限等场景。

## 目录结构

```text
plugins/ai-assistant/
├── index.ts                  # 插件入口：i18n、设置注册、路由注册
├── config.ts                 # 配置 Schema、默认值、读取与钳制
├── handlers.ts               # 页面与 API 处理器、权限和来源识别
├── llm.ts                    # 提示词渲染、OpenAI 兼容接口调用、JSON 解析与归一化
├── errors.ts                 # 自定义错误类型与状态码
├── quota.ts                  # 用户使用次数存取、原子扣减与日志
├── shop-integration.ts       # @shzlx/shop runtime bridge 接入与商品同步
├── templates/
│   └── ai_assistant.html     # 错题分析页面（含表单回退渲染）
├── frontend/
│   └── ai_assistant.page.ts  # 页面交互、自动分析与结果渲染
├── test/
│   └── mock-llm.js           # 本地验证用 OpenAI 兼容 mock 服务
├── README.md
└── CHANGELOG.md
```

## 安装与加载

本插件位于主仓库 `plugins/` 子模块的 `ai-assistant/` 目录中。主仓库首次克隆后初始化并更新子模块：

```sh
git submodule update --init --recursive
# 需要拉取插件仓库最新提交时
git submodule update --remote plugins
```

若当前为已初始化的 `plugins` 子模块，插件源码已位于 `plugins/ai-assistant`；如需拉取插件仓库更新可执行 `git -C plugins pull --ff-only`。

1. 插件依赖 `@shzlx/shop`，其源码已放置于 `plugins/shop`。在 `~/.hydro/addon.json`（或对应 profile 的 `addon.json`）中加入两个插件绝对路径，并将 `shop` 放在 `ai-assistant` 之前：

   ```json
   [
     "@hydrooj/ui-default",
     "/path/to/Hydro/plugins/shop",
     "/path/to/Hydro/plugins/ai-assistant"
   ]
   ```

2. 重启 Hydro 开发实例。
3. 管理员登录 → **系统设置 → AI 错题分析**，填写配置、设置每次购买所需积分并勾选“启用 AI 错题分析”，保存。
4. 启动后会自动在硬币商城创建/同步「AI 错题分析使用次数（1 次）」商品（无限库存，购买处理器 `ai_assistant_quota`），用户可在 `/ai-assistant` 页面点击购买链接进入商城兑换。

> 当前运行中的 Hydro 实例修改插件代码后需要重启才会加载新代码。
>
> 如插件参数（如温度的小数输入）或折叠提交表单样式更新未生效，同样需要重启实例并刷新页面。

## 配置项

配置通过 `ctx.setting.SystemSetting` 注册，在系统设置页面显示，保存时依赖 Hydro 的 `PRIV_EDIT_SYSTEM` 权限与 sudo 验证。

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `aiAssistant.enabled` | `false` | 总开关；关闭时分析接口返回 403 |
| `aiAssistant.endpoint` | OpenAI Chat Completions 地址 | OpenAI 兼容的完整接口地址，仅允许 `http`/`https` |
| `aiAssistant.apiKey` | 空 | API 密钥；secret 字段，保存后不回显；留空时不发送 `Authorization` 请求头（适配免鉴权本地模型） |
| `aiAssistant.model` | `gpt-4o-mini` | 模型名称 |
| `aiAssistant.promptTemplate` | 内置中文错题分析模板 | 支持占位符 `{{title}}`、`{{problem}}`、`{{language}}`、`{{verdict}}`、`{{judgeDetail}}`、`{{code}}` |
| `aiAssistant.purchaseCost` | `10` | 每次购买 1 次 AI 分析使用次数所需积分（Hydro 硬币），范围 1~1000000；保存后自动同步商城商品价格 |
| `aiAssistant.temperature` | `0.2` | 采样温度，范围 0~2，可填小数；使用 `float` 类型注册以兼容 Hydro 设置保存流程 |
| `aiAssistant.maxTokens` | `2048` | 最大输出 token，范围 64~8192 |
| `aiAssistant.timeoutMs` | `60000` | 请求超时（毫秒），范围 1000~300000 |
| `aiAssistant.maxCodeLength` | `12000` | 送入模型的代码最大字符数，超出会截断 |

## 接口说明

| 路由 | 方法 | 说明 |
|---|---|---|
| `/ai-assistant` | GET | 用户页面：展示最近未通过提交、手动提交表单和当前模型状态 |
| `/ai-assistant/records` | GET | 返回当前用户最近的未通过提交列表（JSON） |
| `/ai-assistant/context?rid=<rid>` | GET | 识别指定提交的来源：作业/比赛、来源标题、当前题目、是否错题、比赛是否结束及是否可分析（JSON） |
| `/ai-assistant/analyze` | POST | 发起分析；支持 JSON 请求与普通 HTML 表单回退 |

### `/ai-assistant/context` 响应示例

```json
{
  "ok": true,
  "rid": "6b26729ac63140dfa1583951",
  "isWrong": true,
  "sourceType": "homework",
  "sourceTitle": "周末作业一",
  "tid": "6b26729ac63140dfa158394b",
  "contestEnded": false,
  "enabled": true,
  "configured": true,
  "canAnalyze": true,
  "blockedReason": "",
  "quota": 2,
  "hasQuota": true,
  "purchaseCost": 15,
  "shopAvailable": true,
  "quotaGoodsId": 1,
  "problemTitle": "A+B 错题",
  "pid": "P1000"
}
```

`blockedReason` 可能值：`contest_not_ended`、`disabled`、`not_configured`、`no_quota`、`shop_unavailable`、`not_wrong`、`not_assignment`。

### `/ai-assistant/analyze` 请求与响应

JSON 请求示例：

```json
{
  "source": "record",
  "rid": "6b26729ac63140dfa1583951"
}
```

手动提交使用 `"source": "manual"`，并可传 `title`、`statement`、`code`、`lang`、`verdict`、`judgeDetail`。

成功响应示例：

```json
{
  "ok": true,
  "analysis": {
    "summary": "一句话概括主要问题",
    "errorReasons": [{ "type": "边界条件遗漏", "reason": "详细错误原因" }],
    "knowledgePoints": [{ "name": "循环与边界处理", "category": "基础语法", "description": "知识点说明" }],
    "solutionApproach": [{ "step": 1, "content": "解题步骤" }],
    "improvementSuggestions": ["改进建议"],
    "pitfallTips": ["易错点提示"]
  },
  "meta": {
    "model": "mock-model",
    "elapsedMs": 104,
    "source": "record",
    "sourceType": "homework",
    "sourceTitle": "周末作业一",
    "tid": "6b26729ac63140dfa158394b",
    "remainingQuota": 1
  }
}
```

## 使用次数与商店购买

- 使用次数按用户保存于 MongoDB `ai_assistant_quota` 集合，购买与扣减记录写入 `ai_assistant_quota_log`。
- 插件通过 `@shzlx/shop` 提供的 runtime `shopBridge` 注册购买处理器 `ai_assistant_quota`，并自动维护商品（`goodsType: 'item'`、`num: -1`、`redirectUrl: '/ai-assistant'`）。
- 用户在商城兑换该商品时，Shop 扣除对应硬币并调用购买处理器；处理器按购买数量原子增加使用次数。
- 发起分析前校验使用次数，次数为 0 时返回 403 `AiInsufficientQuotaError`，前端不发起模型请求。
- 仅当模型返回有效结构化结果后原子扣除 1 次；分析失败、超时、上游异常、合法 JSON 校验失败等均不扣次数。
- 管理员在系统设置修改 `aiAssistant.purchaseCost` 后，插件会监听 `system/setting` 并同步商城商品价格。

## 自动识别作业/比赛错题

用户打开提交详情页 `/record/<rid>` 时，前端执行以下流程：

1. 请求 `GET /ai-assistant/context?rid=<rid>`。
2. 服务端根据记录关联的 `contest` 字段查询赛事文档：
   - `tdoc.rule === 'homework'` → 来源类型为 `homework`；
   - 其他规则 → 来源类型为 `contest`。
3. 若记录为作业/比赛且状态为未通过：
   - 在页面主栏顶部插入“AI 错题分析”区块，显示来源作业/比赛标题和当前题目；
   - 作业直接自动调用 `POST /ai-assistant/analyze` 并展示结果；
   - 比赛需满足 `ContestModel.isDone(tdoc)`：已结束则自动分析，未结束则展示“比赛尚未结束，比赛结束后才能使用 AI 错题分析。”且不发起模型请求。
4. 服务端在 `/ai-assistant/analyze` 中再次校验比赛是否结束，防止绕过前端直接请求。
5. 普通提交或已通过提交不触发自动分析，保留侧栏“分析这次提交”入口。

## 权限控制

- 管理端配置需要管理员权限：`PRIV_EDIT_SYSTEM` + sudo 验证；密钥不回显、留空不覆盖。
- 页面与全部 API 需要登录：`PRIV_USER_PROFILE`。
- 记录列表只查询当前用户在当前域的未通过提交。
- 分析他人的提交需同时具备 `PERM_VIEW_RECORD`、代码查看权限（`PRIV_READ_RECORD_CODE` 或 `PERM_READ_RECORD_CODE`）及比赛记录所需的 `PERM_EDIT_CONTEST`。
- 隐藏题目通过 `ProblemModel.canViewBy` 校验。
- 手动提交内容仅用于本次分析，不落库；代码、题面和评测详情均限制长度并截断。

## 错误处理

| 场景 | 错误类型 | HTTP 状态码 |
|---|---|---|
| 功能未启用 | `AiDisabledError` | 403 |
| 比赛尚未结束（分析比赛记录） | `AiContestNotEndedError` | 403 |
| 使用次数不足 | `AiInsufficientQuotaError` | 403 |
| 未配置接口地址或模型、协议非法 | `AiNotConfiguredError` | 400 |
| 请求超时 | `AiTimeoutError` | 504 |
| 网络失败 | `AiNetworkError` | 502 |
| 上游返回非 2xx | `AiUpstreamError` | 502 |
| 模型返回非 JSON / 缺少有效分析字段 | `AiInvalidResponseError` | 502 |
| 入参非法 | `ValidationError` | 400 |
| 记录不存在 | `RecordNotFoundError` | 404 |
| 无权限访问 | `PermissionError` | 403 |

错误响应结构为 `{ "error": { "message", "params", "name", "code" } }`，前端会将 `{0}` 等占位符替换为实际参数。

## 本地开发与验证

类型检查：

```bash
npx tsc -p plugins/tsconfig.json --noEmit --incremental false --composite false
```

启动 mock LLM：

```bash
node plugins/ai-assistant/test/mock-llm.js 18999
```

系统设置中将接口地址配置为 `http://127.0.0.1:18999/v1/chat/completions`，模型名可填写 `mock-model`。可在独立 profile 与独立数据库中进行验证，避免影响现有 Hydro 数据。

## 版本更新

详见 [CHANGELOG.md](./CHANGELOG.md)。

## 注意事项

- 模型接口要求兼容 OpenAI Chat Completions（`POST /chat/completions`）。
- 分析结果由大模型生成，仅供参考。
- 插件只修改自身目录文件；系统设置中的浮点温度依赖 `SettingModel.Setting(..., 'float', ...)` 注册，不使用 `Schema.number()`，否则 Hydro 旧设置保存流程会按整数校验而失败。
