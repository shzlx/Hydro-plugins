import { db, Logger } from 'hydrooj';

const logger = new Logger('ai-assistant/quota');
const quotaColl = db.collection<any>('ai_assistant_quota');
const logColl = db.collection<any>('ai_assistant_quota_log');

export interface QuotaConsumeResult {
    ok: boolean;
    remaining: number;
}

export async function getQuota(uid: number): Promise<number> {
    if (!uid) return 0;
    const doc = await quotaColl.findOne({ _id: uid as any });
    const remaining = Number(doc?.remaining ?? 0);
    return Number.isFinite(remaining) && remaining > 0 ? Math.floor(remaining) : 0;
}

export async function addQuota(uid: number, amount: number, meta: Record<string, any> = {}): Promise<number> {
    const delta = Math.floor(Number(amount));
    if (!(delta > 0)) throw new Error('Invalid quota amount');
    const now = new Date();
    await quotaColl.updateOne(
        { _id: uid as any },
        {
            $inc: { remaining: delta, purchased: delta },
            $set: { updatedAt: now },
            $setOnInsert: { createdAt: now, used: 0 },
        },
        { upsert: true },
    );
    const doc = await quotaColl.findOne({ _id: uid as any });
    const remaining = Math.max(0, Math.floor(Number(doc?.remaining ?? delta)));
    await logColl.insertOne({
        uid,
        type: 'purchase',
        delta,
        remaining,
        meta,
        createdAt: now,
    }).catch((e) => logger.error('Failed to write quota purchase log: %s', e?.message || e));
    return remaining;
}

export async function consumeQuota(uid: number, amount = 1): Promise<QuotaConsumeResult> {
    const delta = Math.max(1, Math.floor(Number(amount) || 1));
    const doc = await quotaColl.findOneAndUpdate(
        { _id: uid as any, remaining: { $gte: delta } },
        { $inc: { remaining: -delta, used: delta }, $set: { updatedAt: new Date() } },
        { returnDocument: 'after' },
    );
    if (!doc) {
        return { ok: false, remaining: await getQuota(uid) };
    }
    const remaining = Math.max(0, Math.floor(Number((doc as any).remaining ?? 0)));
    await logColl.insertOne({
        uid,
        type: 'consume',
        delta,
        remaining,
        createdAt: new Date(),
    }).catch((e) => logger.error('Failed to write quota consume log: %s', e?.message || e));
    return { ok: true, remaining };
}
