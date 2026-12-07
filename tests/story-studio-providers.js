import { createServer } from 'node:http';

async function startProvider(name) {
    const provider = {
        model: `studio-${name}`, preset: `Studio ${name}`, calls: [], tokenizations: [], reply: () => `${name} reply`,
    };
    const server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'GET' && request.url.endsWith('/models')) {
            response.end(JSON.stringify({ data: [{ id: provider.model, object: 'model' }] }));
            return;
        }
        const chat = request.url.endsWith('/chat/completions');
        const tokenize = request.url === '/tokenize';
        if (request.method !== 'POST' || (!tokenize && !request.url.endsWith('/completions'))) {
            response.writeHead(404).end();
            return;
        }
        try {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString());
            if (tokenize) {
                if (body.model !== provider.model || typeof body.prompt !== 'string') {
                    response.writeHead(400).end();
                    return;
                }
                provider.tokenizations.push(body.model);
                const tokens = Array.from(Buffer.from(body.prompt));
                response.end(JSON.stringify({ count: tokens.length, tokens }));
                return;
            }
            provider.calls.push(body);
            const content = await provider.reply(body);
            const choices = [chat ? { finish_reason: 'stop', message: { role: 'assistant', content } } : { finish_reason: 'stop', text: content }];
            if (!body.stream) {
                response.end(JSON.stringify({ model: provider.model, choices }));
                return;
            }
            response.setHeader('Content-Type', 'text/event-stream');
            response.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`);
        } catch {
            response.writeHead(500).end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    provider.url = `http://127.0.0.1:${server.address().port}/v1`;
    provider.close = () => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    });
    return provider;
}

/** Two independently observed local chat-completion endpoints for routing tests. */
export async function withStoryProviders(task) {
    const active = await startProvider('active');
    try {
        const bound = await startProvider('bound');
        try { return await task({ active, bound }); }
        finally { await bound.close(); }
    } finally { await active.close(); }
}
