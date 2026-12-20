import {
    AiInvalidResponseError, AiNetworkError, AiNotConfiguredError, AiTimeoutError, AiUpstreamError,
} from './errors';
import { AiAssistantConfig, DEFAULT_PROMPT_TEMPLATE } from './config';

export interface WrongQuestionInput {
    title: string;
    problem: string;
    language: string;
    verdict: string;
    judgeDetail: string;
    code: string;
}

export interface ErrorReasonItem {
    type: string;
    reason: string;
}

export interface KnowledgePointItem {
    name: string;
    category: string;
    description: string;
}

export interface SolutionStepItem {
    step: number;
    content: string;
}

export interface WrongQuestionAnalysis {
    summary: string;
    errorReasons: ErrorReasonItem[];
    knowledgePoints: KnowledgePointItem[];
    solutionApproach: SolutionStepItem[];
    improvementSuggestions: string[];
    pitfallTips: string[];
}

export interface AnalyzeResult {
    analysis: WrongQuestionAnalysis;
    model: string;
    elapsedMs: number;
}

interface ChatMessage {
    role: 'system' | 'user';
    content: string;
}

const SYSTEM_PROMPT = '你是 Hydro 在线评测系统的 AI 错题分析助手。请始终使用中文，严格按用户要求的 JSON 结构输出，不要输出 JSON 以外的任何内容。';

const MAX_PROBLEM_LENGTH = 10000;
const MAX_VERDICT_LENGTH = 2500;

export function truncateText(text: string, max: number): string {
    const value = String(text || '');
    if (value.length <= max) return value;
    return `${value.slice(0, max)}\n...[内容过长已截断，原始长度 ${value.length} 字符]`;
}

export function renderPrompt(template: string, input: WrongQuestionInput, maxCodeLength: number): string {
    const vars: Record<string, string> = {
        title: truncateText(input.title || '未命名错题', 200),
        problem: truncateText(input.problem || '（未提供题目描述）', MAX_PROBLEM_LENGTH),
        language: truncateText(input.language || '未指定', 80),
        verdict: truncateText(input.verdict || '未提供评测结果', MAX_VERDICT_LENGTH),
        judgeDetail: truncateText(input.judgeDetail || '（无）', MAX_VERDICT_LENGTH),
        code: truncateText(input.code || '（未提供代码）', maxCodeLength),
    };
    const source = (template || '').trim() || DEFAULT_PROMPT_TEMPLATE;
    return source.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => (
        Object.hasOwn(vars, key) ? vars[key] : match
    ));
}

function sanitizeUpstreamText(text: string, apiKey: string): string {
    let result = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (apiKey) result = result.split(apiKey).join('***');
    return result;
}

function validateEndpoint(endpoint: string) {
    let url: URL;
    try {
        url = new URL(endpoint);
    } catch (e) {
        throw new AiNotConfiguredError();
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new AiNotConfiguredError();
    return url;
}

function extractMessageContent(data: any): string {
    const choice = data?.choices?.[0];
    let content = choice?.message?.content;
    if (Array.isArray(content)) {
        content = content.map((part: any) => {
            if (typeof part === 'string') return part;
            if (typeof part?.text === 'string') return part.text;
            return '';
        }).join('');
    }
    if (typeof content !== 'string') {
        if (typeof choice?.text === 'string') content = choice.text;
        else if (typeof data?.output_text === 'string') content = data.output_text;
    }
    return typeof content === 'string' ? content : '';
}

async function requestCompletion(cfg: AiAssistantConfig, messages: ChatMessage[]): Promise<string> {
    const url = validateEndpoint(cfg.endpoint);
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
    };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    const body = {
        model: cfg.model,
        messages,
        temperature: cfg.temperature,
        max_tokens: cfg.maxTokens,
        stream: false,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
        });
    } catch (e: any) {
        if (e?.name === 'AbortError' || controller.signal.aborted) {
            throw new AiTimeoutError(cfg.timeoutMs);
        }
        const reason = e?.cause?.code || e?.code || e?.message || 'network error';
        throw new AiNetworkError(sanitizeUpstreamText(String(reason), cfg.apiKey));
    } finally {
        clearTimeout(timer);
    }

    let rawText: string;
    try {
        rawText = await res.text();
    } catch (e: any) {
        if (e?.name === 'AbortError' || controller.signal.aborted) {
            throw new AiTimeoutError(cfg.timeoutMs);
        }
        throw new AiNetworkError(sanitizeUpstreamText(String(e?.message || 'failed to read response'), cfg.apiKey));
    }

    if (!res.ok) {
        let snippet = rawText;
        try {
            const parsed = JSON.parse(rawText);
            snippet = parsed?.error?.message || parsed?.message || rawText;
        } catch (e) { /* keep raw text */ }
        throw new AiUpstreamError(res.status, sanitizeUpstreamText(snippet, cfg.apiKey));
    }

    let data: any;
    try {
        data = JSON.parse(rawText);
    } catch (e) {
        throw new AiInvalidResponseError('response body is not JSON');
    }
    const content = extractMessageContent(data);
    if (!content.trim()) throw new AiInvalidResponseError('missing choices[0].message.content');
    return content;
}

export function extractJsonObject(text: string): any {
    let content = String(text || '').trim();
    // Strip BOM and markdown code fences if the model wrapped the JSON.
    content = content.replace(/^\uFEFF/, '').trim();
    const fence = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fence) content = fence[1].trim();

    const tryParse = (candidate: string) => {
        try {
            return JSON.parse(candidate);
        } catch (e) {
            return undefined;
        }
    };

    const direct = tryParse(content);
    if (direct && typeof direct === 'object') return direct;

    const start = content.indexOf('{');
    if (start < 0) return undefined;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < content.length; i++) {
        const ch = content[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) {
                const parsed = tryParse(content.slice(start, i + 1));
                if (parsed && typeof parsed === 'object') return parsed;
                break;
            }
        }
    }
    return undefined;
}

function asArray(value: any): any[] {
    if (Array.isArray(value)) return value;
    if (value === undefined || value === null || value === '') return [];
    return [value];
}

function pickString(...values: any[]): string {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    }
    return '';
}

function normalizeAnalysis(raw: any): WrongQuestionAnalysis {
    const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const errorReasons = asArray(data.errorReasons ?? data.error_reasons ?? data.errors).map((item) => {
        if (typeof item === 'string') return { type: '', reason: item.trim() };
        if (!item || typeof item !== 'object') return { type: '', reason: '' };
        return {
            type: pickString(item.type, item.category, item.name),
            reason: pickString(item.reason, item.detail, item.description, item.message, item.content),
        };
    }).filter((item) => item.type || item.reason);

    const knowledgePoints = asArray(data.knowledgePoints ?? data.knowledge_points ?? data.knowledge).map((item) => {
        if (typeof item === 'string') return { name: item.trim(), category: '', description: '' };
        if (!item || typeof item !== 'object') return { name: '', category: '', description: '' };
        return {
            name: pickString(item.name, item.point, item.knowledgePoint, item.title),
            category: pickString(item.category, item.module, item.topic),
            description: pickString(item.description, item.reason, item.detail, item.comment),
        };
    }).filter((item) => item.name || item.description);

    const solutionApproach = asArray(data.solutionApproach ?? data.solution_approach ?? data.solution ?? data.approach).map((item, index) => {
        if (typeof item === 'string') return { step: index + 1, content: item.trim() };
        if (!item || typeof item !== 'object') return { step: index + 1, content: '' };
        const stepNum = Number(item.step ?? item.index);
        return {
            step: Number.isFinite(stepNum) && stepNum > 0 ? Math.round(stepNum) : index + 1,
            content: pickString(item.content, item.detail, item.description, item.text, item.title),
        };
    }).filter((item) => item.content);

    const toTextList = (value: any): string[] => asArray(value).map((item) => {
        if (typeof item === 'string') return item.trim();
        if (!item || typeof item !== 'object') return '';
        return pickString(item.content, item.text, item.description, item.detail, item.tip, item.suggestion, item.title);
    }).filter(Boolean);

    const improvementSuggestions = toTextList(data.improvementSuggestions ?? data.improvement_suggestions ?? data.suggestions);
    const pitfallTips = toTextList(data.pitfallTips ?? data.pitfall_tips ?? data.tips ?? data.commonMistakes);

    const analysis: WrongQuestionAnalysis = {
        summary: pickString(data.summary, data.overview, data.conclusion),
        errorReasons,
        knowledgePoints,
        solutionApproach,
        improvementSuggestions,
        pitfallTips,
    };
    const hasContent = analysis.summary || analysis.errorReasons.length || analysis.knowledgePoints.length
        || analysis.solutionApproach.length || analysis.improvementSuggestions.length || analysis.pitfallTips.length;
    if (!hasContent) throw new AiInvalidResponseError('missing required analysis fields');
    return analysis;
}

export async function analyzeWrongQuestion(input: WrongQuestionInput, cfg: AiAssistantConfig): Promise<AnalyzeResult> {
    if (!cfg.endpoint || !cfg.model) throw new AiNotConfiguredError();
    const prompt = renderPrompt(cfg.promptTemplate, input, cfg.maxCodeLength);
    const messages: ChatMessage[] = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt },
    ];
    const started = Date.now();
    const content = await requestCompletion(cfg, messages);
    const parsed = extractJsonObject(content);
    if (!parsed) throw new AiInvalidResponseError('model output is not a valid JSON object');
    const analysis = normalizeAnalysis(parsed);
    return {
        analysis,
        model: cfg.model,
        elapsedMs: Date.now() - started,
    };
}
