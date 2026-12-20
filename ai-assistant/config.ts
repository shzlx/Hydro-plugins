import { Schema, SettingModel, SystemModel } from 'hydrooj';

export const DEFAULT_PROMPT_TEMPLATE = `你是一位经验丰富的信息学竞赛（OI）教练。请分析下面这道错题，找出学生出错的原因，并给出针对性的指导。

题目名称：{{title}}
题目描述：
{{problem}}

编程语言：{{language}}
评测结果与错误信息：
{{verdict}}

评测详情：
{{judgeDetail}}

学生代码：
\`\`\`
{{code}}
\`\`\`

请只返回一个 JSON 对象，不要包含 Markdown 代码块、注释或任何额外解释。JSON 必须严格使用以下结构：
{
  "summary": "一句话概括主要问题",
  "errorReasons": [
    {"type": "错误类型，如：算法思路错误/边界条件遗漏/实现细节错误/时间超限/内存超限/读入输出错误/编译错误", "reason": "详细说明为什么出错，并结合代码或评测信息指出具体位置"}
  ],
  "knowledgePoints": [
    {"name": "知识点名称", "category": "所属知识板块", "description": "该知识点与本题的关系及掌握建议"}
  ],
  "solutionApproach": [
    {"step": 1, "content": "正确的解题步骤或思路要点"}
  ],
  "improvementSuggestions": [
    "具体可执行的改进建议"
  ],
  "pitfallTips": [
    "本题相关或同类题目的易错点提醒"
  ]
}

要求：
- 至少给出 1 条 errorReasons、1 个 knowledgePoints、1 条 solutionApproach、1 条 improvementSuggestions、1 条 pitfallTips。
- 所有字段值使用中文（代码、变量名等专有名词可保留原文）。
- 如果信息不足以确定具体错误，请基于评测结果和代码给出最可能的判断，不要编造不存在的测试数据。`;

export const AI_CONFIG_DEFAULTS = {
    enabled: false,
    endpoint: 'https://api.openai.com/v1/chat/completions',
    apiKey: '',
    model: 'gpt-4o-mini',
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    purchaseCost: 10,
    temperature: 0.2,
    maxTokens: 2048,
    timeoutMs: 60000,
    maxCodeLength: 12000,
};

export const AI_SETTINGS_SCHEMA = Schema.object({
    aiAssistant: Schema.object({
        enabled: Schema.boolean()
            .default(AI_CONFIG_DEFAULTS.enabled)
            .description('是否启用 AI 错题分析。关闭时所有用户端分析请求都会被拒绝。'),
        endpoint: Schema.string()
            .role('url')
            .default(AI_CONFIG_DEFAULTS.endpoint)
            .description('OpenAI 兼容的 Chat Completions 接口完整地址，例如 https://api.openai.com/v1/chat/completions 或 https://api.deepseek.com/chat/completions'),
        apiKey: Schema.string()
            .role('password')
            .extra('secret', true)
            .default(AI_CONFIG_DEFAULTS.apiKey)
            .description('大模型 API 密钥，保存后不会回显；留空表示不发送 Authorization 请求头（适用于本地免鉴权模型）。'),
        model: Schema.string()
            .default(AI_CONFIG_DEFAULTS.model)
            .description('模型名称，例如 gpt-4o-mini、deepseek-chat。'),
        promptTemplate: Schema.string()
            .role('textarea')
            .default(AI_CONFIG_DEFAULTS.promptTemplate)
            .description('提示词模板，支持占位符：{{title}} {{problem}} {{language}} {{verdict}} {{judgeDetail}} {{code}}'),
        purchaseCost: Schema.number()
            .min(1)
            .max(1000000)
            .step(1)
            .default(AI_CONFIG_DEFAULTS.purchaseCost)
            .description('在硬币商城购买 1 次 AI 错题分析使用次数所需积分（Hydro 硬币）。保存后会自动同步商城商品价格。'),
        maxTokens: Schema.number()
            .min(64)
            .max(8192)
            .step(1)
            .default(AI_CONFIG_DEFAULTS.maxTokens)
            .description('模型最大输出 token 数。'),
        timeoutMs: Schema.number()
            .min(1000)
            .max(300000)
            .step(1000)
            .default(AI_CONFIG_DEFAULTS.timeoutMs)
            .description('请求大模型的超时时间（毫秒）。'),
        maxCodeLength: Schema.number()
            .min(1000)
            .max(60000)
            .step(1000)
            .default(AI_CONFIG_DEFAULTS.maxCodeLength)
            .description('送入模型的代码最大字符数，超出部分会被截断。'),
    }).extra('family', 'setting_ai'),
});

// Hydro 的 number 型设置保存时强制校验为整数，浮点参数需用旧式 float 类型注册。
export const AI_TEMPERATURE_SETTING = SettingModel.Setting(
    'setting_ai',
    'aiAssistant.temperature',
    AI_CONFIG_DEFAULTS.temperature,
    'float',
    'aiAssistant.temperature',
    '采样温度，取值 0 ~ 2，可填小数（如 0.2、0.7），越小输出越稳定，建议 0 ~ 0.5。',
);

export interface AiAssistantConfig {
    enabled: boolean;
    endpoint: string;
    apiKey: string;
    model: string;
    promptTemplate: string;
    purchaseCost: number;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    maxCodeLength: number;
}

function readRaw(key: keyof typeof AI_CONFIG_DEFAULTS): any {
    const value = SystemModel.get(`aiAssistant.${key}` as any);
    return value === undefined || value === null ? undefined : value;
}

function readNumber(key: keyof typeof AI_CONFIG_DEFAULTS, fallback: number): number {
    const value = readRaw(key);
    if (value === undefined || value === '') return fallback;
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

export function getAiConfig(): AiAssistantConfig {
    const promptTemplate = readRaw('promptTemplate');
    const enabledRaw = readRaw('enabled');
    return {
        enabled: enabledRaw === true || enabledRaw === 'on' || enabledRaw === 'true' || enabledRaw === 1 || enabledRaw === '1',
        endpoint: String(readRaw('endpoint') ?? AI_CONFIG_DEFAULTS.endpoint).trim(),
        apiKey: String(readRaw('apiKey') ?? AI_CONFIG_DEFAULTS.apiKey),
        model: String(readRaw('model') ?? AI_CONFIG_DEFAULTS.model).trim(),
        promptTemplate: typeof promptTemplate === 'string' && promptTemplate.trim()
            ? promptTemplate
            : DEFAULT_PROMPT_TEMPLATE,
        purchaseCost: Math.min(1000000, Math.max(1, Math.round(readNumber('purchaseCost', AI_CONFIG_DEFAULTS.purchaseCost)))),
        temperature: Math.min(2, Math.max(0, readNumber('temperature', AI_CONFIG_DEFAULTS.temperature))),
        maxTokens: Math.min(8192, Math.max(64, Math.round(readNumber('maxTokens', AI_CONFIG_DEFAULTS.maxTokens)))),
        timeoutMs: Math.min(300000, Math.max(1000, Math.round(readNumber('timeoutMs', AI_CONFIG_DEFAULTS.timeoutMs)))),
        maxCodeLength: Math.min(60000, Math.max(1000, Math.round(readNumber('maxCodeLength', AI_CONFIG_DEFAULTS.maxCodeLength)))),
    };
}

export function isAiConfigured(cfg: AiAssistantConfig): boolean {
    return !!(cfg.endpoint && cfg.model);
}
