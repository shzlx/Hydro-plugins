import {
    Context, UserModel, DomainModel, SettingModel, RecordModel, TokenModel, SystemModel, Handler, UserNotFoundError, UserAlreadyExistError, NotFoundError, ValidationError, param, PRIV, PERM, Types, query, STATUS, Logger,
    Service,
    Schema,
    ContestModel,
} from 'hydrooj';
import { CoinModel, GoodsModel } from './model';
import type { Goods, GoodsPurchaseModel } from './model';

const logger = new Logger('score-reward');

export interface ShopManageEntry {
    key: string;
    title: string;
    href: string;
}

export interface ShopBridge {
    goodsModel: typeof GoodsModel;
    registerGoodsPurchaseModel: typeof registerGoodsPurchaseModel;
    registerShopManageEntry: typeof registerShopManageEntry;
    sanitizeHtml: (html: string) => string;
}

const shopManageEntries = new Map<string, ShopManageEntry>();

export function registerShopManageEntry(entry: ShopManageEntry) {
    if (!entry?.key || !entry?.title || !entry?.href) {
        throw new Error('Invalid shop manage entry');
    }
    shopManageEntries.set(entry.key, entry);
}

export function getShopManageEntries(): ShopManageEntry[] {
    return Array.from(shopManageEntries.values());
}

function getPurchaseModel(purchaseModelId?: string): GoodsPurchaseModel | null {
    if (!purchaseModelId) return null;
    const model = (global.Hydro as any)?.model?.[purchaseModelId] as GoodsPurchaseModel | undefined;
    if (!model || typeof model.purchase !== 'function') return null;
    return model;
}

function normalizeRedirectUrl(raw?: string): string | null {
    if (!raw) return null;
    const url = raw.trim();
    if (!url) return null;
    if (url.startsWith('/')) return url;
    if (/^https?:\/\//i.test(url)) return url;
    return null;
}

function normalizeDescriptionFormat(raw?: string): 'markdown' | 'html' {
    return raw === 'html' ? 'html' : 'markdown';
}

// 安全的 HTML 清理函数，移除危险的标签和属性
function sanitizeHtml(html: string): string {
    if (!html) return '';
    
    // 移除所有 script 标签及内容
    html = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
    // 移除所有 iframe 标签
    html = html.replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '');
    // 移除所有事件属性 (on* 属性)
    html = html.replace(/\s+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, '');
    // 移除 style 标签 (如果需要保留内联 style 属性，可以注释掉下一行)
    html = html.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');
    // 移除危险的 href 属性 (javascript: 协议)
    html = html.replace(/\bhref\s*=\s*["']?\s*javascript:/gi, 'href="javascript:void(0)"');
    // 移除危险的 src 属性 (javascript: 协议)
    html = html.replace(/\bsrc\s*=\s*["']?\s*javascript:/gi, 'src="javascript:void(0)"');
    // 移除危险的 data 属性 (data: 协议)
    html = html.replace(/\b(href|src)\s*=\s*["']?\s*data:/gi, '$1="javascript:void(0)"');
    
    return html;
}

async function invokePurchaseModel(uid: number, goods: Goods, num: number) {
    const model = getPurchaseModel(goods.purchaseModelId);
    if (!model) return;
    const result = await model.purchase(uid, goods, num);
    
    // Handle structured result { success: boolean; message?: string }
    if (typeof result === 'object' && result !== null) {
        if (!result.success) {
            const message = result.message || `商品 ${goods.name} 兑换失败`;
            throw new ValidationError('purchase', '', message);
        }
        return;
    }
    
    // Handle plain boolean
    if (!result) throw new ValidationError('purchase', '', `商品 ${goods.name} 兑换失败`);
}

export function registerGoodsPurchaseModel(modelId: string, model: GoodsPurchaseModel) {
    if (!modelId) throw new Error('modelId is required');
    if (!model || typeof model.purchase !== 'function') {
        throw new Error('Invalid purchase model, purchase() is required');
    }
    (global.Hydro as any).model[modelId] = model;
}

//展示所有
class CoinShowHandler extends Handler {
    @query('page', Types.PositiveInt, true)
    @query('groupName', Types.string, true)
    async get(domainId: string, page = 1, groupName?: string) {
        const filter = { coin_now: { $exists: true } };

        const groups = await UserModel.listGroup(domainId);
        if (groupName) {
            const groupInfo = groups.find((g) => g.name === groupName);
            if (groupInfo) {
                filter._id = { $in: groupInfo.uids };
            }
        }

        const [dudocs, upcount] = await this.paginate(
            UserModel.getMulti(filter).sort({ coin_now: -1 }),
            page,
            'ranking'
        );
        const udict = await UserModel.getList(domainId, dudocs.map((x) => x._id));
        const udocs = dudocs.map((x) => udict[x._id]);

        this.response.template = 'coin_show.html';
        this.response.body = { udocs, upcount, page, groupName, groups };
    }
}

// 发放硬币
class CoinIncHandler extends Handler {
    @query('uidOrName', Types.UidOrName, true)
    async get(domainId: string, uidOrName: string) {
        this.response.template = 'coin_inc.html';
        this.response.body = { uidOrName };
    }

    @param('uidOrName', Types.UidOrName)
    @param('amount', Types.Int)
    @param('text', Types.String)
    @param('asset', Types.Boolean)
    async post(domainId: string, uidOrName: string, amount: number, text: string, asset: boolean) {
        amount = parseInt(amount, 10);
        const udoc = await UserModel.getById(domainId, +uidOrName)
            || await UserModel.getByUname(domainId, uidOrName)
            || await UserModel.getByEmail(domainId, uidOrName);
        if (!udoc) {
            throw new UserNotFoundError(uidOrName);
        }
        if (udoc._id === 0) {
            throw new ValidationError(udoc.uname, '', '不能向 Guest 使用者发放硬币');
        }  
        await CoinModel.inc(udoc._id, this.user._id, amount, text, asset ? 1 : 0);
        this.response.redirect = this.url('coin_inc');
    }
}

//账单
class CoinBillHandler extends Handler {
    @query('uid', Types.Int, true)
    @query('page', Types.PositiveInt, true)
    async get(domainId: string, uid = this.user._id, page = 1) {
        const udoc = await UserModel.getById(domainId, uid);
        const [bills, upcount] = await this.paginate(
            await CoinModel.getUserBill(uid),
            page,
            'ranking'
        );

        const uids = new Set<number>([
            ...bills.map((x) => x.userId),
            ...bills.map((x) => x.rootId),
        ]);
        const udict = await UserModel.getList(domainId, Array.from(uids));

        this.response.template = 'coin_bill.html';
        this.response.body = { udoc, bills, upcount, page, udict };
    }
}

// 批量汇入硬币
class CoinImportHandler extends Handler {
    async get() {
        this.response.body.coins = [];
        this.response.template = 'coin_import.html';
    }

    @param('coins', Types.Content)
    @param('draft', Types.Boolean)
    async post(domainId: string, _coins: string, draft: boolean) {
        const coins = _coins.split('\n');
        const udocs: { username: string, amount: number, text: string }[] = [];
        const messages = [];

        for (const i in coins) {
            const u = coins[i];
            if (!u.trim()) continue;
            let [username, amount, text] = u.split('\t').map((t) => t.trim());
            if (username && !amount && !text) {
                const data = u.split(',').map((t) => t.trim());
                [username, amount, text] = data;
            }

            if (!username) continue;
            amount = parseInt(amount, 10);
            if (isNaN(amount)) {
                messages.push(`Line ${+i + 1}:  Invalid amount.`);
                continue;
            }

            const user = await UserModel.getByUname(domainId, username);
            if (!user) {
                messages.push(`Line ${+i + 1}: User ${username} not found.`);
                continue;
            }

            udocs.push({
                username, amount, text
            });
        }

        messages.push(`${udocs.length} coin records found.`);

        if (!draft) {
            for (const udoc of udocs) {
                try {
                    const user = await UserModel.getByUname(domainId, udoc.username);
                    if (!user || !udoc.amount || udoc.amount === 0) continue;  
                    await CoinModel.inc(user._id, this.user._id, udoc.amount, udoc.text, 1); // TODO: 区分要不要算入总发放
                } catch (e) {
                    messages.push(e.message);
                }
            }
        }
        this.response.body.coins = udocs;
        this.response.body.messages = messages;
    }
}

//增加商品
class GoodsAddHandler extends Handler {
    async get() {
        this.response.template = 'goods_add.html';
    }

    @param('name', Types.String)
    @param('description', Types.String, true)
    @param('price', Types.Int)
    @param('num', Types.Int)
    @param('objectId', Types.String, true)
    @param('descriptionFormat', Types.String, true)
    @param('redirectUrl', Types.String, true)
    @param('goodsType', Types.String, true)
    async post(domainId: string, name: string, description = '', price: number, num: number, objectId = '', descriptionFormat = 'markdown', redirectUrl = '', goodsType = 'item') {
        const normalizedFormat = normalizeDescriptionFormat(descriptionFormat);
        const sanitizedDescription = normalizedFormat === 'html' ? sanitizeHtml(description) : description;
        await GoodsModel.add(
            name,
            price,
            num,
            objectId.trim(),
            undefined,
            '',
            undefined,
            sanitizedDescription,
            normalizedFormat,
            redirectUrl.trim(),
            goodsType,
        );
        this.response.body = { success: true };
    }
}

//管理商品
class GoodsManageHandler extends Handler {
    @query('page', Types.PositiveInt, true)
    @query('keyword', Types.String, true)
    @query('stock', Types.String, true)
    async get(domainId: string, page = 1, keyword = '', stock = 'all') {
        const query: Record<string, unknown> = {};
        const kw = keyword.trim();
        if (kw) {
            const regex = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            query.$or = [
                { name: regex },
                { objectId: regex },
                { description: regex },
            ];
        }
        if (stock === 'in') query.num = { $gt: 0 };
        if (stock === 'out') query.num = 0;
        if (stock === 'infinite') query.num = { $lt: 0 };

        const [ddocs, dpcount] = await this.paginate(
            GoodsModel.coll.find(query).sort({ _id: -1 }),
            page,
            'ranking'
        );
        this.response.template = 'goods_manage.html';
        this.response.body = { ddocs, dpcount, page, keyword, stock };
    }
}

class ShopManageEntriesHandler extends Handler {
    async get() {
        this.response.template = 'shop_manage_entries.html';
        this.response.body = {
            page_name: 'shop_manage_entries',
            manageEntries: getShopManageEntries(),
        };
    }
}

class GoodsEditHandler extends Handler {
    @param('id', Types.PositiveInt)
    async get(domainId: string, id: number) {
        const goods = await GoodsModel.get(id);
        if (!goods) throw new NotFoundError(`商品 ${id} 不存在！`);
        this.response.template = 'goods_edit.html';
        this.response.body = { goods };
    }
  
    @param('id', Types.PositiveInt)
    @param('name', Types.String)
    @param('description', Types.String, true)
    @param('price', Types.Int)
    @param('num', Types.Int)
    @param('objectId', Types.String, true)
    @param('descriptionFormat', Types.String, true)
    @param('redirectUrl', Types.String, true)
    @param('goodsType', Types.String, true)
    async postUpdate(domainId: string, id: number, name: string, description = '', price: number, num: number, objectId = '', descriptionFormat = 'markdown', redirectUrl = '', goodsType = 'item') {
        const goods = await GoodsModel.get(id);
        if (!goods) throw new NotFoundError(`商品 ${id} 不存在！`);
        const normalizedFormat = normalizeDescriptionFormat(descriptionFormat);
        const sanitizedDescription = normalizedFormat === 'html' ? sanitizeHtml(description) : description;
        await GoodsModel.edit(
            id,
            name,
            price,
            num,
            objectId.trim(),
            undefined,
            undefined,
            sanitizedDescription,
            normalizedFormat,
            redirectUrl.trim(),
            goodsType,
        );
        this.response.redirect = this.url('goods_manage');
    }

    @param('id', Types.PositiveInt)
    async postDelete(domainId: string, id: number) {
        await GoodsModel.delete(id);
        this.response.redirect = this.url('goods_manage');
    }
}

// 兑换商城
class CoinMallHandler extends Handler {
    @query('page', Types.PositiveInt, true)
    @query('keyword', Types.String, true)
    @query('stock', Types.String, true)
    @query('purchasable', Types.String, true)
    async get(domainId: string, page = 1, keyword = '', stock = 'all', purchasable = '0', uid = this.user._id) {
        const udoc = await UserModel.getById(domainId, uid);
        if (purchasable === '1' && stock === 'out') stock = 'all';
        const query: Record<string, unknown> = {};
        const andConditions: Record<string, unknown>[] = [];
        const kw = keyword.trim();
        if (kw) {
            const regex = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            andConditions.push({
                $or: [
                { name: regex },
                { objectId: regex },
                { description: regex },
                ],
            });
        }
        if (stock === 'in') andConditions.push({ num: { $gt: 0 } });
        if (stock === 'out') andConditions.push({ num: 0 });
        if (stock === 'infinite') andConditions.push({ num: { $lt: 0 } });

        if (purchasable === '1') {
            const currentCoin = typeof udoc.coin_now === 'number' ? udoc.coin_now : 0;
            andConditions.push({ num: { $ne: 0 } });
            andConditions.push({ price: { $lte: currentCoin } });
        }

        if (andConditions.length) query.$and = andConditions;

        const [ddocs, dpcount] = await this.paginate(
            GoodsModel.coll.find(query).sort({ _id: -1 }),
            page,
            'ranking'
        );
        this.response.template = 'coin_mall.html';
        this.response.body = { udoc, ddocs, dpcount, page, keyword, stock, purchasable };
    }
}

// 兑换商品
class CoinExchangeHandler extends Handler {
    @param('id', Types.PositiveInt)
    async get(domainId: string, id: number, uid = this.user._id) {
        const goods = await GoodsModel.get(id);
        const udoc = await UserModel.getById(domainId, uid);
        if (!goods) throw new NotFoundError(`商品 ${id} 不存在！`);
        this.response.template = 'coin_exchange.html';
        this.response.body = { udoc, goods };
    }

    @param('id', Types.PositiveInt)
    @param('num', Types.Int)
    async post(domainId: string, id: number, num: number) {
        const goods = await GoodsModel.get(id);
        if (!goods) throw new NotFoundError(`商品 ${id} 不存在！`);
        const udoc = await UserModel.getById(domainId, this.user._id);
        if (num <= 0) {
            throw new ValidationError(num, '', '商品数量必须大于 0');  
        }  
        const isInfiniteStock = goods.num < 0;
        if (!isInfiniteStock && goods.num < num) {
            throw new ValidationError(num, '', `商品 ${goods.name} 数量不足`);
        }
        const currentCoin = typeof udoc.coin_now === 'number' ? udoc.coin_now : 0;
        if (currentCoin < goods.price * num) {
            throw new ValidationError(currentCoin, '', '你的硬币不足');
        }
        const amount = 0 - goods.price * num;
        const objectText = goods.objectId ? `（物件ID:${goods.objectId}）` : '';
        const text = `兑换：${goods.name}${objectText}×${num}`;
        if (!isInfiniteStock) {
            const updated = await GoodsModel.updateStock(id, -num);
            if (!updated) {
                throw new ValidationError(num, '', `商品 ${goods.name} 数量不足`);
            }
        }
        const isPhysical = goods.goodsType === 'physical';
        if (!isPhysical) {
            // 道具/徽章：直接调用购买处理器
            try {
                await invokePurchaseModel(this.user._id, goods, num);
            } catch (e) {
                if (!isInfiniteStock) await GoodsModel.updateStock(id, num);
                throw e;
            }
        }
        const auditStatus = isPhysical ? 'pending' : undefined;
        await CoinModel.inc(this.user._id, 1, amount, text, 0, id, auditStatus);
        const target = normalizeRedirectUrl(goods.redirectUrl) || this.url('coin_myrecord');
        this.response.redirect = target;
        this.response.body = {
            success: true,
            redirectUrl: target,
            ...(isPhysical && { message: '订单已提交，等待管理员审核' }),
        };
    }
}

// 我的兑换纪录
class CoinMyRecordHandler extends Handler {
    @query('page', Types.PositiveInt, true)
    @query('keyword', Types.String, true)
    @query('objectId', Types.String, true)
    async get(domainId: string, page = 1, keyword = '', objectId = '', uid = this.user._id) {
        const query: Record<string, unknown> = uid === 0
            ? { status: { $gte: 0 } }
            : { userId: uid, status: { $gte: 0 } };

        const kw = keyword.trim();
        if (kw) {
            query.text = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        }

        const oid = objectId.trim();
        if (oid) {
            const goodsCursor = await GoodsModel.getMultiByObjectId(oid);
            const goods = await goodsCursor.toArray();
            const goodsIds = goods.map((g: any) => g._id);
            if (!goodsIds.length) {
                this.response.template = 'coin_myrecord.html';
                this.response.body = { bills: [], upcount: 0, page, udict: {}, keyword, objectId };
                return;
            }
            query.status = { $in: goodsIds };
        }

        const [bills, upcount] = await this.paginate(
            CoinModel.coll.find(query).sort({ status: -1, _id: -1 }),
            page,
            'ranking'
        );

        const uids = new Set<number>([
            ...bills.map((x) => x.userId),
            ...bills.map((x) => x.rootId),
        ]);
        const udict = await UserModel.getList(domainId, Array.from(uids));

        this.response.template = 'coin_myrecord.html';
        this.response.body = { bills, upcount, page, udict, keyword, objectId };
    }

    @param('id', Types.ObjectId)
    async post(domainId: string, id: ObjectId) {
        throw new ValidationError('订单', '', '取消订单功能已停用');
    }
}

// 所有人的兑换纪录
class CoinRecordHandler extends Handler {
    @query('uid', Types.Int, true)
    @query('page', Types.PositiveInt, true)
    async get(domainId: string, uid = 0, page = 1) {
        const [bills, upcount] = await this.paginate(
            await CoinModel.getUserRecord(uid),
            page,
            'ranking'
        );

        const uids = new Set<number>([
            ...bills.map((x) => x.userId),
            ...bills.map((x) => x.rootId),
        ]);
        const udict = await UserModel.getList(domainId, Array.from(uids));

        this.response.template = 'coin_record.html';
        this.response.body = { uid, bills, upcount, page, udict };
    }

    @param('billId', Types.ObjectId)
    @param('action', Types.String)
    async post(domainId: string, billId: ObjectId, action: string) {
        if (action !== 'approve' && action !== 'reject') {
            throw new ValidationError('action', '', '无效的操作');
        }
        const bill = await CoinModel.coll.findOne({ _id: billId });
        if (!bill) throw new NotFoundError('订单不存在');
        if (bill.auditStatus !== 'pending') {
            throw new ValidationError('auditStatus', '', '该订单已处理');
        }
        if (action === 'approve') {
            await CoinModel.updateAuditStatus(billId, 'approved');
            // 若商品有购买处理器，在批准时调用
            if (bill.status && bill.status > 0) {
                const goods = await GoodsModel.get(bill.status);
                if (goods) {
                    try {
                        await invokePurchaseModel(bill.userId, goods, 1);
                    } catch (e) {
                        logger.error('审核批准后调用购买处理器失败:', e);
                    }
                }
            }
        } else {
            // 拒绝：退还硬币并回补库存
            await CoinModel.updateAuditStatus(billId, 'rejected');
            const refundAmount = Math.abs(bill.amount);
            await CoinModel.inc(bill.userId, this.user._id, refundAmount, `退款：管理员拒绝订单`, 0);
            if (bill.status && bill.status > 0) {
                const goods = await GoodsModel.get(bill.status);
                if (goods && goods.num >= 0) {
                    await GoodsModel.updateStock(bill.status, 1);
                }
            }
        }
        this.response.body = { success: true };
    }
}

// 赠送硬币
class CoinGiftHandler extends Handler {
    @query('uidOrName', Types.UidOrName, true)
    async get(domainId: string, uidOrName: string) {
        this.response.template = 'coin_gift.html';
        this.response.body = { uidOrName };
    }

    @param('password', Types.Password)
    @param('uidOrName', Types.UidOrName)
    @param('amount', Types.Int)
    async post(domainId: string, password: string, uidOrName: string, amount: number) {
        amount = parseInt(amount, 10);
        if (amount <= 0) {
            throw new ValidationError(amount, '', '赠送的硬币必须大于 0');
        }
        const currentCoin = typeof this.user.coin_now === 'number' ? this.user.coin_now : 0;
        if (amount > currentCoin) {
            throw new ValidationError(currentCoin, '', '你的硬币不足');  
        }
        const udoc = await UserModel.getById(domainId, +uidOrName)
            || await UserModel.getByUname(domainId, uidOrName)
            || await UserModel.getByEmail(domainId, uidOrName);
        if (!udoc) {
            throw new UserNotFoundError(uidOrName);
        }
        if (udoc._id === this.user._id) {
            throw new ValidationError(udoc.uname, '', '不能赠送硬币给自己');
        }
        if (udoc._id === 0) {
            throw new ValidationError(udoc.uname, '', '不能向 Guest 使用者赠送硬币');
        }
        await this.user.checkPassword(password);
        const text1 = `赠送：送给（${udoc.uname}）。`;
        const text2 = `赠送：来自（${this.user.uname}）。`;
        await CoinModel.inc(this.user._id, udoc._id, 0 - amount, text1, 0);
        await CoinModel.inc(udoc._id, this.user._id, amount, text2, 0);
        this.response.body = { success: true };
    }
}

// 使用者修改名称
class UnameChangeHandler extends Handler {
    async get({ domainId }) {
        const udoc = await UserModel.getById(domainId, this.user._id);
        const coinCost = SystemModel.get('coin.uname_change_cost') || 20;
        const uidOrName = udoc.uname;
        this.response.template = 'uname_change.html';
        this.response.body = { uidOrName, coinCost };
    }

    @param('password', Types.Password)
    @param('newUname', Types.Username)
    async postFree(domainId: string, password: string, newUname: string) {
        if (/^[+-]?\d+$/.test(newUname.trim())) {
            throw new ValidationError(newUname, '', '使用者名称不能为纯数字');
        }
        if (this.user.olduname) {
            throw new ValidationError('修改次数', '', '修改次数已达上限');
        }
        const udoc = await UserModel.getById(domainId, +newUname)
            || await UserModel.getByUname(domainId, newUname)
            || await UserModel.getByEmail(domainId, newUname);
        if (udoc) {
            throw new UserAlreadyExistError(newUname);
        }
        await this.user.checkPassword(password);
        await UserModel.setById(this.user._id, { olduname: this.user.uname });
        await UserModel.setUname(this.user._id, newUname);
        await TokenModel.delByUid(this.user._id);
        this.response.redirect = this.url('user_login');
    }
  
    @param('password', Types.Password)
    @param('newUname', Types.Username)
    async postBycoin(domainId: string, password: string, newUname: string) {
        if (/^[+-]?\d+$/.test(newUname.trim())) {
            throw new ValidationError(newUname, '', '使用者名称不能为纯数字');
        }
        const udoc = await UserModel.getById(domainId, +newUname)
            || await UserModel.getByUname(domainId, newUname)
            || await UserModel.getByEmail(domainId, newUname);
        if (udoc) {
            throw new UserAlreadyExistError(newUname);
        }
        await this.user.checkPassword(password);

        const coinCost = SystemModel.get('coin.uname_change_cost') || 20;
        const currentCoin = typeof this.user.coin_now === 'number' ? this.user.coin_now : 0;
        if (currentCoin < coinCost) {
            throw new ValidationError('currentCoin', '', '你的硬币不足');
        }

        await CoinModel.inc(this.user._id, 1, 0 - coinCost, '修改使用者名称', 0);
        await UserModel.setUname(this.user._id, newUname);
        await TokenModel.delByUid(this.user._id);
        this.response.redirect = this.url('user_login');
    }
}

class ContestCoinDistributeHandler extends Handler {
    @param('tid', Types.ObjectId)
    async get(domainId: string, tid: ObjectId) {
        const tdoc = await ContestModel.get(domainId, tid);
        if (!tdoc) throw new NotFoundError(tid);
        if (!this.user.own(tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);

        const ddoc = await DomainModel.get(domainId);
        const coinAmount = +(ddoc?.coin_amount || 2);

        const [, tsdocs] = await ContestModel.getAndListStatus(domainId, tid);

        const distributions: { uid: number; acCount: number; coins: number }[] = [];
        for (const tsdoc of tsdocs) {
            let acCount = 0;
            for (const pid of tdoc.pids) {
                if (tsdoc.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED) {
                    acCount++;
                }
            }
            if (acCount > 0) {
                distributions.push({
                    uid: tsdoc.uid,
                    acCount,
                    coins: acCount * coinAmount,
                });
            }
        }

        const uids = distributions.map((d) => d.uid);
        const udict = await UserModel.getList(domainId, uids);
        const isHomework = tdoc.rule === 'homework';

        this.response.template = 'coin_contest_distribute.html';
        this.response.body = {
            tdoc,
            distributions,
            udict,
            coinAmount,
            isHomework,
            isDistributed: !!tdoc.coin_distributed,
            totalCoins: distributions.reduce((sum, d) => sum + d.coins, 0),
        };
    }

    @param('tid', Types.ObjectId)
    @param('uids', Types.NumericArray, true)
    async post(domainId: string, tid: ObjectId, uids?: number[]) {
        const tdoc = await ContestModel.get(domainId, tid);
        if (!tdoc) throw new NotFoundError(tid);
        if (!this.user.own(tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
        if (tdoc.coin_distributed) {
            throw new ValidationError('coin_distributed', '', '该作业已发放过硬币');
        }
        if (!uids || uids.length === 0) {
            throw new ValidationError('uids', '', '请选择需要发放硬币的用户');
        }

        const ddoc = await DomainModel.get(domainId);
        const coinAmount = +(ddoc?.coin_amount || 2);

        const [, tsdocs] = await ContestModel.getAndListStatus(domainId, tid);

        let totalDistributed = 0;
        for (const tsdoc of tsdocs) {
            if (!uids.includes(tsdoc.uid)) continue;
            for (const pid of tdoc.pids) {
                if (tsdoc.detail?.[pid]?.status === STATUS.STATUS_ACCEPTED) {
                    await CoinModel.inc(
                        tsdoc.uid,
                        this.user._id,
                        coinAmount,
                        `答题：${tdoc.title}（ID:${pid}）`,
                        1,
                    );
                    totalDistributed++;
                }
            }
        }

        await ContestModel.edit(domainId, tid, { coin_distributed: true } as any);

        logger.info(`Contest ${tid} coin distribution: ${totalDistributed} coins distributed to ${uids.length} users by user ${this.user._id}`);
        this.response.redirect = this.url('contest_coin_distribute', { tid });
    }
}

class CoinSettingHandler extends Handler {
    async get() {
        this.response.template = 'domain_coin_setting.html';
        this.response.body = {
            coin_enabled: this.domain.coin_enabled || false,
            coin_amount: this.domain.coin_amount || 2,
        };
    }

    @param('coin_enabled', Types.Boolean)
    @param('coin_amount', Types.Int)
    async post( domainId: string, coin_enabled: boolean, coin_amount: number ) {
        await DomainModel.edit(domainId, {
            coin_enabled,
            coin_amount,
        });
        this.back();
    }
}

export default class ShopService extends Service {
    static Config = Schema.object({});
    constructor(ctx: Context, config: ReturnType<typeof ShopService.Config>) {
        super(ctx, 'Shop');
        ctx.inject(['setting'], (c) => {
            c.setting.AccountSetting(
                SettingModel.Setting('setting_storage', 'coin_now', 0, 'number', 'coin_now', null, 3),
                SettingModel.Setting('setting_storage', 'coin_all', 0, 'number', 'coin_all', null, 3)
            );
            c.setting.SystemSetting(
                SettingModel.Setting('domain_coin_setting', 'coin.uname_change_cost', 20, 'number', 'coin.uname_change_cost', '修改使用者名称所需硬币数量', 0)
            );
            c.setting.DomainSetting(
                SettingModel.Setting('setting_storage', 'coin_enabled', false, 'boolean', '自动发放硬币', '为此网域启用首次 AC 硬币发放功能',3),  
                SettingModel.Setting('setting_storage', 'coin_amount', 2, 'number', '每题硬币数量', '每题首次 AC 可获得的硬币数量',3)  
            );
        });

        ctx.on('record/judge', async (rdoc, updated, pdoc) => {
            try {
                if (rdoc.status !== STATUS.STATUS_ACCEPTED) return;
                if (rdoc.rejudged) return;
                if (rdoc.contest) return;
                if (!updated) return;

                const ddoc = await DomainModel.get(rdoc.domainId);
                const coinEnabled = ddoc?.coin_enabled || false;
                if (!coinEnabled) return;

                const result = await RecordModel.collStat.updateOne(
                    {
                        domainId: rdoc.domainId,
                        pid: rdoc.pid,
                        uid: rdoc.uid
                    },
                    {
                        $setOnInsert: {
                            _id: rdoc._id,
                            domainId: rdoc.domainId,
                            pid: rdoc.pid,
                            uid: rdoc.uid,
                            time: rdoc.time,
                            memory: rdoc.memory,
                            length: rdoc.code?.length || 0,
                            lang: rdoc.lang,
                        },
                    },
                    { upsert: true },
                );

                // 只有首次 AC 时才发放硬币
                if (result.upsertedCount > 0) {
                    const coinAmount = +(ddoc?.coin_amount || 2);
                    const domainName = ddoc?.name || rdoc.domainId;
                    await CoinModel.inc( rdoc.uid, ddoc.owner, coinAmount, `答题：${domainName}（ID:${rdoc.pid}）`, 1);
                    logger.info(`User ${rdoc.uid} earned ${coinAmount} coins for first AC on problem ${rdoc.pid} in domain ${domainName}`);
                }
            } catch (error) {
                logger.error('Error in coin reward plugin:', error);
            }
        });

        ctx.Route('coin_show', '/coin/show', CoinShowHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('coin_inc', '/coin/inc', CoinIncHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('coin_import', '/coin/import', CoinImportHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('coin_bill', '/coin/bill', CoinBillHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('coin_mall', '/coin/mall', CoinMallHandler, PRIV.PRIV_USER_PROFILE);
        ctx.Route('coin_myrecord', '/coin/myrecord', CoinMyRecordHandler, PRIV.PRIV_USER_PROFILE);
        ctx.Route('coin_exchange', '/coin/exchange/:id', CoinExchangeHandler, PRIV.PRIV_USER_PROFILE);
        ctx.Route('coin_record', '/coin/record', CoinRecordHandler, PRIV.PRIV_SET_PERM);
        // ctx.Route('coin_gift', '/coin/gift', CoinGiftHandler, PRIV.PRIV_USER_PROFILE);
        ctx.Route('goods_add', '/goods/add', GoodsAddHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('goods_manage', '/goods/manage', GoodsManageHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('shop_manage_entries', '/shop/manage/entries', ShopManageEntriesHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('goods_edit', '/goods/:id/edit', GoodsEditHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('uname_change', '/uname/change', UnameChangeHandler, PRIV.PRIV_USER_PROFILE);
        ctx.Route('domain_coin_setting', '/domain/coin', CoinSettingHandler, PRIV.PRIV_SET_PERM);
        ctx.Route('contest_coin_distribute', '/contest/:tid/coin', ContestCoinDistributeHandler);
        ctx.Route('homework_coin_distribute', '/homework/:tid/coin', ContestCoinDistributeHandler);
        ctx.injectUI('DomainManage', 'domain_coin_setting',{family: 'Properties', icon: 'info' }, PRIV.PRIV_SET_PERM);
        ctx.injectUI('UserDropdown', 'coin_mall', { icon: 'award', displayName: '硬币商城' });
        const shopBridge: ShopBridge = {
            goodsModel: GoodsModel,
            registerGoodsPurchaseModel,
            registerShopManageEntry,
            sanitizeHtml,
        };
        (global.Hydro as any).shopBridge = shopBridge;

        ctx.provide('coin', CoinModel);
        ctx.provide('shop', GoodsModel);
        ctx.provide('shop_bridge', shopBridge as any);
        ctx.i18n.load('zh', {
            coin_show: '展示硬币',
            coin_inc: '发放硬币',
            coin_import: '批量发放硬币',
            coin_bill: '发放纪录',
            coin_mall: '硬币商城',
            coin_myrecord: '兑换纪录',
            coin_exchange: '兑换商品',
            coin_record: '所有人的兑换纪录',
            coin_gift: '赠送硬币',
            goods_add: '新增商品',
            goods_manage: '管理商品',
            shop_manage_entries: '扩充管理',
            goods_edit: '编辑商品',
            uname_change: '修改使用者名称',
            contest_coin_distribute: '发放硬币',
            homework_coin_distribute: '发放硬币',
            domain_coin_setting: '硬币设定',
        });
    }
}
export { CoinModel, GoodsModel };
export type { Goods, GoodsPurchaseModel };
