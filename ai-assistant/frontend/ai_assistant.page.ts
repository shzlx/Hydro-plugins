import { addPage, NamedPage } from '@hydrooj/ui-default';

function createElement<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function formatErrorMessage(error: any): string {
    if (!error) return '分析失败，请稍后重试。';
    let message = String(error.message || '分析失败，请稍后重试。');
    if (Array.isArray(error.params)) {
        message = message.replace(/\{(\d+)\}/g, (match, index) => {
            const value = error.params[Number(index)];
            return value === undefined || value === null ? match : String(value);
        });
    }
    return message;
}

function appendList(container: HTMLElement, title: string, items: any[], renderItem: (item: any, index: number) => HTMLElement | null, ordered = false) {
    const heading = createElement('h3', undefined, title);
    container.appendChild(heading);
    const list = createElement(ordered ? 'ol' : 'ul');
    for (const [index, item] of (items || []).entries()) {
        const node = renderItem(item, index);
        if (!node) continue;
        const li = createElement('li');
        li.appendChild(node);
        list.appendChild(li);
    }
    if (!list.children.length) {
        list.appendChild(createElement('li', undefined, '暂无'));
    }
    container.appendChild(list);
}

function renderAnalysis(container: HTMLElement, data: any) {
    container.textContent = '';
    const analysis = data?.analysis || {};
    if (analysis.summary) {
        const summary = createElement('p', undefined, analysis.summary);
        summary.style.fontWeight = 'bold';
        container.appendChild(summary);
    }

    appendList(container, '错误原因', analysis.errorReasons, (item) => {
        const wrap = createElement('span');
        if (item?.type) {
            const type = createElement('strong', undefined, `${item.type}：`);
            wrap.appendChild(type);
        }
        wrap.appendChild(document.createTextNode(String(item?.reason || '')));
        return wrap;
    });

    appendList(container, '知识点定位', analysis.knowledgePoints, (item) => {
        const wrap = createElement('span');
        const name = createElement('strong', undefined, String(item?.name || '未命名知识点'));
        wrap.appendChild(name);
        if (item?.category) wrap.appendChild(document.createTextNode(`（${item.category}）`));
        if (item?.description) wrap.appendChild(document.createTextNode(`：${item.description}`));
        return wrap;
    });

    appendList(container, '解题思路', analysis.solutionApproach, (item) => (
        createElement('span', undefined, String(item?.content || ''))
    ), true);

    appendList(container, '改进建议', analysis.improvementSuggestions, (item) => (
        createElement('span', undefined, String(item || ''))
    ));

    appendList(container, '易错点提示', analysis.pitfallTips, (item) => (
        createElement('span', undefined, String(item || ''))
    ));

    if (data?.meta) {
        const remaining = typeof data.meta.remainingQuota === 'number'
            ? `，本次扣除 1 次，剩余使用次数：${data.meta.remainingQuota} 次`
            : '';
        const meta = createElement('p', 'help-text', `模型：${data.meta.model || '-'}，耗时：${data.meta.elapsedMs ?? '-'} ms${remaining}`);
        container.appendChild(meta);
    }
}

function applyQuotaValue(value: any) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return;
    const quotaEl = document.getElementById('ai-assistant-quota-value');
    if (quotaEl) {
        quotaEl.textContent = String(num);
        quotaEl.setAttribute('data-quota', String(num));
    }
    const panelEl = document.getElementById('ai-assistant-panel');
    if (panelEl) panelEl.dataset.quota = String(num);
    if (num <= 0) {
        document.querySelectorAll('.ai-assistant-submit').forEach((button) => {
            (button as HTMLButtonElement).disabled = true;
        });
    }
}

function showResultState(mode: 'loading' | 'error' | 'success', messageOrData?: any) {
    const section = document.getElementById('ai-assistant-result-section');
    const container = document.getElementById('ai-assistant-result');
    if (!section || !container) return;
    section.style.display = '';
    if (mode === 'loading') {
        container.textContent = '';
        container.appendChild(createElement('p', undefined, 'AI 正在分析，请稍候……'));
        return;
    }
    if (mode === 'error') {
        container.textContent = '';
        const error = createElement('p', undefined, messageOrData);
        error.style.color = '#c0392b';
        container.appendChild(error);
        return;
    }
    renderAnalysis(container, messageOrData);
}

async function submitAnalysisForm(form: HTMLFormElement) {
    if (form.dataset.busy === '1') return;
    const panel = document.getElementById('ai-assistant-panel');
    if (!panel || panel.dataset.enabled !== 'true') {
        showResultState('error', 'AI 错题分析未启用或未完成配置，请联系管理员。');
        return;
    }
    if (Number(panel.dataset.quota) <= 0) {
        showResultState('error', 'AI 错题分析使用次数不足，请先前往硬币商城购买使用次数。');
        return;
    }
    const submitButton = form.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    const originalText = submitButton?.textContent || '';
    form.dataset.busy = '1';
    if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = '分析中…';
    }
    showResultState('loading');
    const payload: Record<string, string> = {};
    new FormData(form).forEach((value, key) => {
        payload[key] = String(value);
    });
    try {
        const response = await fetch('/ai-assistant/analyze', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });
        let data: any = null;
        try {
            data = await response.json();
        } catch (e) {
            data = null;
        }
        if (!response.ok || !data || data.error || !data.ok) {
            throw new Error(formatErrorMessage(data?.error) || `请求失败（HTTP ${response.status}）`);
        }
        showResultState('success', data);
        if (data?.meta && typeof data.meta.remainingQuota === 'number') {
            applyQuotaValue(data.meta.remainingQuota);
        }
        const section = document.getElementById('ai-assistant-result-section');
        if (section?.scrollIntoView) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e: any) {
        showResultState('error', e?.message || '分析失败，请稍后重试。');
    } finally {
        form.dataset.busy = '0';
        if (submitButton) {
            submitButton.textContent = originalText;
            submitButton.disabled = panel.dataset.enabled !== 'true' || Number(panel.dataset.quota) <= 0;
        }
    }
}

addPage(new NamedPage('ai_assistant', () => {
    for (const id of ['ai-assistant-record-form', 'ai-assistant-manual-form']) {
        const form = document.getElementById(id) as HTMLFormElement | null;
        if (!form) continue;
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            submitAnalysisForm(form);
        });
    }
}));

function addRecordSidebarEntry(rid: string) {
    if (document.getElementById('ai-assistant-side-entry')) return;
    const side = document.querySelector('.medium-3.columns');
    if (!side) return;
    const section = createElement('div', 'section side');
    section.id = 'ai-assistant-side-entry';
    const header = createElement('div', 'section__header');
    header.appendChild(createElement('h1', 'section__title', 'AI 错题分析'));
    const body = createElement('div', 'section__body');
    const link = createElement('a', 'rounded primary button', '分析这次提交');
    link.href = `/ai-assistant?rid=${rid}`;
    body.appendChild(link);
    section.appendChild(header);
    section.appendChild(body);
    side.appendChild(section);
}

addPage(new NamedPage('record_detail', () => {
    const user = (window as any).UserContext;
    if (!user || !user._id) return;
    const match = window.location.pathname.match(/\/record\/([0-9a-fA-F]{24})/);
    if (!match) return;
    addRecordSidebarEntry(match[1]);
}));
