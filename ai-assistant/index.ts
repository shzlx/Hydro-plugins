import { Context } from 'hydrooj';
import { AI_SETTINGS_SCHEMA, AI_TEMPERATURE_SETTING } from './config';
import {
    AiAssistantAnalyzeHandler, AiAssistantContextHandler, AiAssistantHandler, AiAssistantRecordsHandler,
} from './handlers';
import { ensureQuotaGoods, registerAiQuotaPurchaseModel } from './shop-integration';

export const name = 'ai-assistant';

export function apply(ctx: Context) {
    ctx.inject(['i18n'], (c) => {
        c.i18n.load('zh', {
            setting_ai: 'AI 错题分析',
            'aiAssistant.enabled': '启用 AI 错题分析',
            'aiAssistant.endpoint': '模型接口地址',
            'aiAssistant.apiKey': '模型 API 密钥',
            'aiAssistant.model': '模型名称',
            'aiAssistant.promptTemplate': '提示词模板',
            'aiAssistant.purchaseCost': '每次购买所需积分',
            'aiAssistant.temperature': '采样温度',
            'aiAssistant.maxTokens': '最大输出 Token',
            'aiAssistant.timeoutMs': '请求超时（毫秒）',
            'aiAssistant.maxCodeLength': '代码最大截断长度',
        });
        c.i18n.load('en', {
            setting_ai: 'AI Wrong Problem Analysis',
            'aiAssistant.enabled': 'Enable AI wrong problem analysis',
            'aiAssistant.endpoint': 'Model API endpoint',
            'aiAssistant.apiKey': 'Model API key',
            'aiAssistant.model': 'Model name',
            'aiAssistant.promptTemplate': 'Prompt template',
            'aiAssistant.purchaseCost': 'Points per purchase',
            'aiAssistant.temperature': 'Temperature',
            'aiAssistant.maxTokens': 'Max output tokens',
            'aiAssistant.timeoutMs': 'Request timeout (ms)',
            'aiAssistant.maxCodeLength': 'Max code length',
        });
    });

    ctx.setting.SystemSetting(AI_SETTINGS_SCHEMA);
    ctx.setting.SystemSetting(AI_TEMPERATURE_SETTING);

    ctx.Route('ai_assistant', '/ai-assistant', AiAssistantHandler);
    ctx.Route('ai_assistant_context', '/ai-assistant/context', AiAssistantContextHandler);
    ctx.Route('ai_assistant_analyze', '/ai-assistant/analyze', AiAssistantAnalyzeHandler);
    ctx.Route('ai_assistant_records', '/ai-assistant/records', AiAssistantRecordsHandler);

    // 通过 runtime bridge 接入 @shzlx/shop：注册购买处理器并同步次数商品价格。
    ctx.inject(['Shop'], () => {
        registerAiQuotaPurchaseModel();
        ensureQuotaGoods().catch(() => { /* logged inside */ });
    });
    ctx.on('system/setting', () => {
        ensureQuotaGoods().catch(() => { /* logged inside */ });
    });
}
