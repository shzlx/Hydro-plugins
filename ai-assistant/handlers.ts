import { ObjectId } from 'mongodb';
import { streamToBuffer } from '@hydrooj/utils/lib/utils';
import {
    Handler, PERM, PRIV, ProblemModel, RecordModel, RecordNotFoundError, PermissionError,
    STATUS, STATUS_SHORT_TEXTS, STATUS_TEXTS, StorageModel, ValidationError,
} from 'hydrooj';
import { getAiConfig, isAiConfigured } from './config';
import { AiDisabledError, AiInsufficientQuotaError, AiNotConfiguredError } from './errors';
import { analyzeWrongQuestion, WrongQuestionInput } from './llm';
import { consumeQuota, getQuota } from './quota';
import { ensureQuotaGoods, getShopBridge } from './shop-integration';

const WRONG_RECORD_EXCLUDED_STATUSES = [
    STATUS.STATUS_WAITING,
    STATUS.STATUS_ACCEPTED,
    STATUS.STATUS_CANCELED,
    STATUS.STATUS_JUDGING,
    STATUS.STATUS_COMPILING,
    STATUS.STATUS_FETCHED,
    STATUS.STATUS_IGNORED,
];

const MAX_MANUAL_TITLE = 200;
const MAX_MANUAL_STATEMENT = 60000;
const MAX_MANUAL_CODE = 150000;
const MAX_MANUAL_VERDICT = 500;
const MAX_MANUAL_DETAIL = 12000;

function readField(args: Record<string, any>, key: string, maxLength: number, fieldName?: string): string {
    const raw = args?.[key];
    if (raw === undefined || raw === null) return '';
    if (typeof raw !== 'string') throw new ValidationError(fieldName || key);
    const value = raw.trim();
    if (value.length > maxLength) throw new ValidationError(fieldName || key);
    return value;
}

function statusText(status: number): string {
    const text = (STATUS_TEXTS as any)[status] || String(status);
    const short = (STATUS_SHORT_TEXTS as any)[status];
    return short ? `${text} (${short})` : text;
}

function judgeMessageText(value: any): string {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        let message = String(value.message || '');
        if (Array.isArray(value.params)) {
            value.params.forEach((param: any, index: number) => {
                message = message.replace(new RegExp(`\\{${index}\\}`, 'g'), String(param));
            });
        }
        return message;
    }
    return '';
}

async function getProblemStatementText(pdoc: any): Promise<string> {
    if (!pdoc) return '';
    try {
        const statements = await ProblemModel.getStatements(pdoc);
        const contents = statements
            .map((item: any) => (typeof item.content === 'string' ? item.content.trim() : ''))
            .filter(Boolean);
        if (contents.length) return contents.join('\n\n---\n\n');
    } catch (e) { /* fall back to legacy content below */ }
    return typeof pdoc.content === 'string' ? pdoc.content.trim() : '';
}

async function getRecordCode(rdoc: any): Promise<string> {
    if (typeof rdoc.code === 'string' && rdoc.code.trim()) return rdoc.code;
    const reference = rdoc.files?.code;
    if (typeof reference !== 'string' || !reference.includes('#')) return '';
    const [id] = reference.split('#');
    if (!id) return '';
    try {
        const stream = await StorageModel.get(`submission/${id}`);
        const buffer = await streamToBuffer(stream, 512 * 1024);
        return buffer.toString('utf8');
    } catch (e) {
        return '';
    }
}

function buildRecordVerdict(rdoc: any): { verdict: string; judgeDetail: string } {
    const lines = [
        `评测状态：${statusText(rdoc.status)}`,
        `得分：${rdoc.score ?? 0}`,
    ];
    if (typeof rdoc.time === 'number' && rdoc.time > 0) lines.push(`耗时：${rdoc.time} ms`);
    if (typeof rdoc.memory === 'number' && rdoc.memory > 0) lines.push(`内存：${rdoc.memory} KB`);

    const details: string[] = [];
    const compilerText = (rdoc.compilerTexts || []).map(judgeMessageText).filter(Boolean).join('\n').trim();
    if (compilerText) details.push(`编译输出：\n${compilerText}`);
    const judgeTexts = (rdoc.judgeTexts || []).map(judgeMessageText).filter(Boolean).join('\n').trim();
    if (judgeTexts) details.push(`评测信息：\n${judgeTexts}`);
    const failedCases = (rdoc.testCases || [])
        .filter((item: any) => item && item.status !== STATUS.STATUS_ACCEPTED)
        .slice(0, 5)
        .map((item: any) => {
            const message = judgeMessageText(item.message);
            return `测试点 #${item.id ?? '?'}：${statusText(item.status)}${typeof item.score === 'number' ? `，得分 ${item.score}` : ''}${message ? `，${message}` : ''}`;
        });
    if (failedCases.length) details.push(`未通过测试点：\n${failedCases.join('\n')}`);

    return {
        verdict: lines.join('\n'),
        judgeDetail: details.join('\n\n'),
    };
}

function assertRecordPermission(handler: Handler, rdoc: any) {
    if (rdoc.uid === handler.user._id) return;
    if (!handler.user.hasPerm(PERM.PERM_VIEW_RECORD)) {
        throw new PermissionError(PERM.PERM_VIEW_RECORD);
    }
    const canReadCode = handler.user.hasPriv(PRIV.PRIV_READ_RECORD_CODE)
        || handler.user.hasPerm(PERM.PERM_READ_RECORD_CODE);
    if (!canReadCode) throw new PermissionError(PERM.PERM_READ_RECORD_CODE);
    const contest = rdoc.contest ? rdoc.contest.toString() : '';
    const isNormalSubmission = !contest || contest.startsWith('0'.repeat(23));
    if (!isNormalSubmission && !handler.user.hasPerm(PERM.PERM_EDIT_CONTEST)) {
        throw new PermissionError(PERM.PERM_EDIT_CONTEST);
    }
}

async function listWrongRecords(handler: Handler, domainId: string) {
    const rows = await RecordModel.coll.find({
        domainId,
        uid: handler.user._id,
        status: { $nin: WRONG_RECORD_EXCLUDED_STATUSES },
    }, { projection: { _id: 1, pid: 1, status: 1, score: 1, lang: 1 } }).sort({ _id: -1 }).limit(30).toArray();

    const problemCache = new Map<number, { title: string, pid: any }>();
    const records: any[] = [];
    for (const row of rows) {
        let info = problemCache.get(row.pid);
        if (!info) {
            let title = `题目 #${row.pid}`;
            let pidDisplay: any = row.pid;
            try {
                const pdoc = await ProblemModel.get(domainId, row.pid);
                if (pdoc) {
                    pidDisplay = pdoc.pid || pdoc.docId;
                    if (ProblemModel.canViewBy(pdoc, handler.user)) title = pdoc.title || title;
                }
            } catch (e) { /* keep fallback title */ }
            info = { title, pid: pidDisplay };
            problemCache.set(row.pid, info);
        }
        let time = '';
        try {
            time = row._id.getTimestamp().toISOString().replace('T', ' ').slice(0, 16);
        } catch (e) { /* ignore */ }
        records.push({
            rid: row._id.toString(),
            pid: info.pid,
            title: info.title,
            status: row.status,
            statusText: statusText(row.status),
            score: row.score ?? 0,
            lang: row.lang || '',
            time,
        });
    }
    return records;
}

const analysisLocks = new Map<number, Promise<void>>();

async function withAnalysisLock<T>(uid: number, fn: () => Promise<T>): Promise<T> {
    const previous = analysisLocks.get(uid) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    analysisLocks.set(uid, tail);
    await previous.catch(() => {});
    try {
        return await fn();
    } finally {
        release();
        if (analysisLocks.get(uid) === tail) analysisLocks.delete(uid);
    }
}

export async function buildPageData(handler: any, domainId: string, extra: Record<string, any> = {}) {
    const cfg = getAiConfig();
    const records = await listWrongRecords(handler, domainId);
    const quota = await getQuota(handler.user._id);
    const shopAvailable = !!getShopBridge();
    const quotaGoodsId = shopAvailable ? await ensureQuotaGoods() : null;
    return {
        records,
        prefillRid: extra.prefillRid || '',
        enabled: cfg.enabled,
        configured: isAiConfigured(cfg),
        modelName: cfg.model,
        quota,
        purchaseCost: cfg.purchaseCost,
        shopAvailable,
        quotaGoodsId: quotaGoodsId || null,
        result: extra.result || null,
    };
}

export class AiAssistantHandler extends Handler {
    async get(args: Record<string, any>) {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const domainId = String(args.domainId || 'system');
        const prefillRid = typeof args.rid === 'string' && /^[0-9a-fA-F]{24}$/.test(args.rid) ? args.rid : '';
        this.response.template = 'ai_assistant.html';
        this.response.body = await buildPageData(this, domainId, { prefillRid });
    }
}

export class AiAssistantRecordsHandler extends Handler {
    async get(args: Record<string, any>) {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const domainId = String(args.domainId || 'system');
        this.response.body = {
            ok: true,
            records: await listWrongRecords(this, domainId),
        };
    }
}

export class AiAssistantAnalyzeHandler extends Handler {
    async post(args: Record<string, any>) {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        const domainId = String(args.domainId || 'system');
        const cfg = getAiConfig();
        if (!cfg.enabled) throw new AiDisabledError();
        if (!isAiConfigured(cfg)) throw new AiNotConfiguredError();
        await this.limitRate('ai_analyze', 60, 20, '{{user}}');

        const source = readField(args, 'source', 16) || (args.rid ? 'record' : 'manual');
        let input: WrongQuestionInput;
        let prefillRid = '';
        if (source === 'record') {
            const ridRaw = readField(args, 'rid', 64, 'rid');
            if (!/^[0-9a-fA-F]{24}$/.test(ridRaw)) throw new ValidationError('rid');
            const rid = new ObjectId(ridRaw);
            const rdoc = await RecordModel.get(domainId, rid);
            if (!rdoc) throw new RecordNotFoundError(ridRaw);
            assertRecordPermission(this, rdoc);

            const pdoc = await ProblemModel.get(domainId, rdoc.pid);
            if (pdoc && !ProblemModel.canViewBy(pdoc, this.user)) {
                throw new PermissionError(PERM.PERM_VIEW_PROBLEM_HIDDEN);
            }
            const statement = await getProblemStatementText(pdoc);
            const code = await getRecordCode(rdoc);
            const { verdict, judgeDetail } = buildRecordVerdict(rdoc);
            input = {
                title: pdoc?.title || `提交记录 ${ridRaw.slice(0, 8)}`,
                problem: statement || '（题目描述不可用）',
                language: rdoc.lang || '未指定',
                verdict,
                judgeDetail,
                code,
            };
            prefillRid = ridRaw;
        } else if (source === 'manual') {
            const title = readField(args, 'title', MAX_MANUAL_TITLE) || '手动提交的错题';
            const statement = readField(args, 'statement', MAX_MANUAL_STATEMENT, 'statement');
            const code = readField(args, 'code', MAX_MANUAL_CODE, 'code');
            const language = readField(args, 'lang', 80) || readField(args, 'language', 80) || '未指定';
            const verdict = readField(args, 'verdict', MAX_MANUAL_VERDICT) || '未提供评测结果';
            const judgeDetail = readField(args, 'judgeDetail', MAX_MANUAL_DETAIL);
            if (!statement && !code) throw new ValidationError('statement');
            input = {
                title,
                problem: statement || '（未提供题目描述）',
                language,
                verdict,
                judgeDetail,
                code,
            };
        } else {
            throw new ValidationError('source');
        }

        let result: any;
        let remainingQuota = 0;
        try {
            await withAnalysisLock(this.user._id, async () => {
                const available = await getQuota(this.user._id);
                if (available <= 0) throw new AiInsufficientQuotaError();
                result = await analyzeWrongQuestion(input, cfg);
                // Only deduct after the analysis has succeeded and produced a valid result.
                const consumed = await consumeQuota(this.user._id, 1);
                if (!consumed.ok) throw new AiInsufficientQuotaError();
                remainingQuota = consumed.remaining;
            });
        } catch (e) {
            this.ctx.logger.warn('AI analysis failed: %s', e?.message || e);
            throw e;
        }

        const payload = {
            ok: true,
            analysis: result.analysis,
            meta: {
                model: result.model,
                elapsedMs: result.elapsedMs,
                source,
                remainingQuota,
            },
        };
        if (this.request.json) {
            this.response.body = payload;
        } else {
            this.response.template = 'ai_assistant.html';
            this.response.body = await buildPageData(this, domainId, { prefillRid, result: payload });
        }
    }
}
