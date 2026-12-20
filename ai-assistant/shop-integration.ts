import { Logger } from 'hydrooj';
import { getAiConfig } from './config';
import { addQuota } from './quota';

const logger = new Logger('ai-assistant/shop');

export const AI_QUOTA_PURCHASE_MODEL = 'ai_assistant_quota';
export const AI_QUOTA_GOODS_OBJECT_ID = 'ai_assistant_quota';
const AI_QUOTA_GOODS_NAME = 'AI 错题分析使用次数（1 次）';
const AI_QUOTA_GOODS_DESCRIPTION = '每购买 1 件立即增加 **1 次** AI 错题分析使用次数，可调整数量批量购买。每次 AI 分析成功生成结果后扣除 1 次；分析失败、超时或异常不扣次数。';
const AI_QUOTA_GOODS_REDIRECT = '/ai-assistant';

export interface ShopBridgeLike {
    goodsModel: any;
    registerGoodsPurchaseModel: (modelId: string, model: any) => void;
    registerShopManageEntry?: (entry: { key: string; title: string; href: string }) => void;
}

export function getShopBridge(): ShopBridgeLike | null {
    const bridge = (global.Hydro as any)?.shopBridge;
    if (!bridge || typeof bridge.registerGoodsPurchaseModel !== 'function' || !bridge.goodsModel) return null;
    return bridge as ShopBridgeLike;
}

let registeredBridge: ShopBridgeLike | null = null;
let syncPromise: Promise<number | null> | null = null;
let cachedGoodsId: number | null = null;

export function registerAiQuotaPurchaseModel(): ShopBridgeLike | null {
    const bridge = getShopBridge();
    if (!bridge) return null;
    if (registeredBridge === bridge) return bridge;
    bridge.registerGoodsPurchaseModel(AI_QUOTA_PURCHASE_MODEL, {
        async purchase(uid: number, goods: any, amount: number) {
            const count = Math.max(1, Math.floor(Number(amount) || 1));
            const remaining = await addQuota(uid, count, {
                type: 'shop_purchase',
                goodsId: goods?._id ?? null,
                price: goods?.price ?? null,
                quantity: count,
            });
            return {
                success: true,
                message: `已增加 ${count} 次 AI 错题分析使用次数，当前剩余 ${remaining} 次。`,
            };
        },
    });
    registeredBridge = bridge;
    return bridge;
}

export function getQuotaGoodsId(): number | null {
    return cachedGoodsId;
}

export async function ensureQuotaGoods(): Promise<number | null> {
    if (!syncPromise) {
        syncPromise = doEnsureQuotaGoods()
            .catch((e) => {
                logger.error('Failed to sync AI quota goods: %s', e?.message || e);
                return cachedGoodsId;
            })
            .finally(() => {
                syncPromise = null;
            });
    }
    return syncPromise;
}

async function doEnsureQuotaGoods(): Promise<number | null> {
    const bridge = registerAiQuotaPurchaseModel();
    if (!bridge) return null;
    const goodsModel = bridge.goodsModel;
    const cfg = getAiConfig();
    const price = Math.min(1000000, Math.max(1, Math.round(cfg.purchaseCost)));
    let goods = await goodsModel.coll.findOne({ purchaseModelId: AI_QUOTA_PURCHASE_MODEL });
    if (!goods) {
        try {
            const created = await goodsModel.add(
                AI_QUOTA_GOODS_NAME,
                price,
                -1,
                AI_QUOTA_GOODS_OBJECT_ID,
                undefined,
                AI_QUOTA_PURCHASE_MODEL,
                { aiAssistant: true },
                AI_QUOTA_GOODS_DESCRIPTION,
                'markdown',
                AI_QUOTA_GOODS_REDIRECT,
                'item',
            );
            const goodsId = typeof created === 'object' && created ? created._id : Number(created);
            goods = await goodsModel.get(goodsId);
        } catch (e) {
            goods = await goodsModel.coll.findOne({ purchaseModelId: AI_QUOTA_PURCHASE_MODEL });
        }
    }
    if (!goods) return null;
    const needsUpdate = goods.name !== AI_QUOTA_GOODS_NAME
        || goods.price !== price
        || goods.num !== -1
        || goods.objectId !== AI_QUOTA_GOODS_OBJECT_ID
        || goods.purchaseModelId !== AI_QUOTA_PURCHASE_MODEL
        || goods.goodsType !== 'item'
        || goods.redirectUrl !== AI_QUOTA_GOODS_REDIRECT
        || goods.description !== AI_QUOTA_GOODS_DESCRIPTION
        || goods.descriptionFormat !== 'markdown';
    if (needsUpdate) {
        await goodsModel.edit(
            goods._id,
            AI_QUOTA_GOODS_NAME,
            price,
            -1,
            AI_QUOTA_GOODS_OBJECT_ID,
            AI_QUOTA_PURCHASE_MODEL,
            goods.data ?? { aiAssistant: true },
            AI_QUOTA_GOODS_DESCRIPTION,
            'markdown',
            AI_QUOTA_GOODS_REDIRECT,
            'item',
        );
    }
    cachedGoodsId = goods._id;
    return cachedGoodsId;
}
