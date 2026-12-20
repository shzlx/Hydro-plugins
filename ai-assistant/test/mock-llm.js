#!/usr/bin/env node
// Minimal OpenAI-compatible mock server used by local verification.
// Usage: node mock-llm.mjs [port]
const http = require('http');

const port = Number(process.argv[2] || process.env.MOCK_LLM_PORT || 18999);

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}

const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
        sendJson(res, 200, { ok: true });
        return;
    }
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        sendJson(res, 404, { error: { message: 'not found' } });
        return;
    }
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
        let body;
        try {
            body = JSON.parse(raw);
        } catch (e) {
            sendJson(res, 400, { error: { message: 'invalid JSON body' } });
            return;
        }
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const prompt = messages.map((m) => String(m.content || '')).join('\n');
        console.log('[mock-llm] model=%s auth=%s promptLen=%d', body.model, req.headers.authorization ? 'present' : 'none', prompt.length);

        if (prompt.includes('__MOCK_500__')) {
            sendJson(res, 500, { error: { message: 'mock upstream failure' } });
            return;
        }
        if (prompt.includes('__MOCK_TIMEOUT__')) {
            setTimeout(() => sendJson(res, 200, { id: 'late' }), 5000);
            return;
        }
        if (prompt.includes('__MOCK_INVALID_JSON__')) {
            sendJson(res, 200, {
                id: 'mock-invalid', object: 'chat.completion', model: body.model,
                choices: [{ index: 0, message: { role: 'assistant', content: '这不是 JSON 响应' }, finish_reason: 'stop' }],
            });
            return;
        }
        if (prompt.includes('__MOCK_FENCED_JSON__')) {
            const content = '```json\n' + JSON.stringify({
                summary: '代码围栏包裹的 JSON 响应',
                errorReasons: [{ type: '边界条件', reason: '未处理 n = 1 的边界情况' }],
                knowledgePoints: [{ name: '循环结构', category: '基础语法', description: '需要覆盖边界输入' }],
                solutionApproach: [{ step: 1, content: '先特判 n = 1' }],
                improvementSuggestions: ['补充边界测试'],
                pitfallTips: ['注意数据范围'],
            }) + '\n```';
            sendJson(res, 200, {
                id: 'mock-fenced', object: 'chat.completion', model: body.model,
                choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            });
            return;
        }

        const titleMatch = prompt.match(/题目名称：\s*(.+)/);
        const title = titleMatch ? titleMatch[1].trim() : '错题';
        const analysis = {
            summary: `围绕「${title}」的错题分析结果`,
            errorReasons: [
                { type: '边界条件遗漏', reason: '代码在处理最小输入时未进入正确分支，导致样例之外的数据出错。' },
            ],
            knowledgePoints: [
                { name: '循环与边界处理', category: '基础语法', description: '需要明确循环上下界并覆盖边界输入。' },
            ],
            solutionApproach: [
                { step: 1, content: '重新梳理题意，写出输入输出与边界条件。' },
                { step: 2, content: '按题目要求构造正确算法，并用小数据手工验证。' },
            ],
            improvementSuggestions: [
                '提交前用 n = 1、最大值、特殊字符等边界数据自测。',
                '整理同类题的常见错误清单。',
            ],
            pitfallTips: [
                '注意数据范围，防止整型溢出。',
                '注意输入输出格式和换行。',
            ],
        };
        const content = JSON.stringify(analysis);
        sendJson(res, 200, {
            id: 'mock-' + Date.now(),
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: body.model || 'mock-model',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
        });
    });
});

server.listen(port, '127.0.0.1', () => {
    console.log(`[mock-llm] listening on http://127.0.0.1:${port}/v1/chat/completions`);
});
