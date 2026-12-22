import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/**
 * A mock OpenAI-compatible host with one path prefix per endpoint family, each answering in the
 * documented shape of that family. Every request is recorded so tests can read what was sent.
 */
export const CUSTOM_CAPABILITY_FIXTURES = {
    openrouter: {
        models: [
            { id: 'acme/reasoner-large', supported_parameters: ['max_tokens', 'temperature', 'top_p', 'min_p', 'seed', 'reasoning'],
                reasoning: { supported_efforts: ['low', 'medium', 'high'], mandatory: false, default_effort: 'medium' } },
            { id: 'acme/always-thinks', supported_parameters: ['temperature', 'reasoning'],
                reasoning: { supported_efforts: ['max', 'high'], mandatory: true } },
            { id: 'acme/minimal-none', supported_parameters: ['temperature', 'reasoning'],
                reasoning: { supported_efforts: ['minimal', 'none', 'high'] } },
            { id: 'acme/no-reasoning', supported_parameters: ['temperature', 'top_p', 'seed'] },
        ],
    },
    nanogpt: {
        models: [{ id: 'n/one' }, { id: 'n/empty' }],
        detailed: [
            { id: 'n/one', supported_parameters: ['temperature', 'min_p', 'reasoning_effort'], reasoning_efforts: ['low', 'high'] },
            { id: 'n/empty', supported_parameters: [], capabilities: { reasoning: false } },
        ],
    },
    litellm: {
        models: [{ id: 'lite-think' }, { id: 'lite-plain' }],
        info: [
            { model_name: 'lite-think', model_info: { supported_openai_params: ['temperature', 'top_p', 'seed', 'reasoning_effort'], supports_reasoning: true } },
            { model_name: 'lite-plain', model_info: { supported_openai_params: ['temperature', 'seed'], supports_reasoning: false } },
        ],
        groups: [{ model_group: 'lite-think', supported_reasoning_efforts: ['low', 'medium', 'high'] }],
    },
    llamacpp: {
        models: [{ id: 'local-gguf', owned_by: 'llamacpp' }],
        props: { chat_template_caps: { reasoning_effort_levels: ['low', 'medium', 'high'] } },
    },
    ollama: {
        models: [{ id: 'gpt-oss:20b' }, { id: 'llama3:8b' }],
        show: {
            'gpt-oss:20b': { capabilities: ['completion', 'thinking'], thinking: { values: ['low', 'medium', 'high'] } },
            'llama3:8b': { capabilities: ['completion'], thinking: { values: [false] } },
        },
    },
    // One upstream model behind several routing prefixes, each with its own limits. The bare name reports nothing.
    kimi: {
        models: [
            { id: 'kimi/kimi-k3', supported_parameters: ['temperature', 'top_k', 'seed', 'reasoning'],
                reasoning: { supported_efforts: ['low', 'high'], mandatory: false } },
            { id: '[kimi]kimi-k3', supported_parameters: ['min_p', 'reasoning'],
                reasoning: { supported_efforts: ['medium', 'max'], mandatory: false } },
            { id: '[kimi] kimi-k3', supported_parameters: ['repetition_penalty', 'reasoning'],
                reasoning: { supported_efforts: ['minimal', 'low'], mandatory: true } },
            { id: 'kimi-k3' },
        ],
    },
    kimiplain: { models: [{ id: 'kimi/kimi-k3' }, { id: '[kimi]kimi-k3' }, { id: '[kimi] kimi-k3' }] },
    plain: { models: [{ id: 'plain-model' }, { id: 'plain-other' }] },
    redirect: { models: [{ id: 'redirected-model' }] },
};

function json(response, status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
}

function chatReply(response, body) {
    const text = 'Mock reply.';
    if (body?.stream) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] }) + '\n\n');
        response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
        return;
    }
    json(response, 200, {
        id: 'mock', object: 'chat.completion', model: body?.model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
    });
}

export async function createCustomCapabilityProvider(port = 0) {
    const requests = [];
    const server = createServer(async (request, response) => {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
        const url = new URL(request.url, 'http://127.0.0.1');

        if (url.pathname === '/__requests') return json(response, 200, requests);
        if (url.pathname === '/__reset') {
            requests.length = 0;
            return json(response, 200, { ok: true });
        }
        requests.push({ method: request.method, path: url.pathname + url.search, authorization: request.headers.authorization ?? null, headers: request.headers, body });

        const [, family, ...rest] = url.pathname.split('/');
        const fixture = CUSTOM_CAPABILITY_FIXTURES[family];
        const route = '/' + rest.join('/');
        if (!fixture) return json(response, 404, { error: 'unknown family' });

        if (request.method === 'POST' && route === '/v1/chat/completions') return chatReply(response, body);
        if (request.method === 'GET' && route === '/v1/models') {
            if (family === 'nanogpt' && url.searchParams.get('detailed') === 'true') return json(response, 200, { object: 'list', data: fixture.detailed });
            return json(response, 200, { object: 'list', data: fixture.models });
        }
        if (family === 'litellm' && request.method === 'GET' && route === '/v1/model/info') return json(response, 200, { data: fixture.info });
        if (family === 'litellm' && request.method === 'GET' && route === '/model_group/info') return json(response, 200, { data: fixture.groups });
        if (family === 'llamacpp' && request.method === 'GET' && route === '/props') return json(response, 200, fixture.props);
        if (family === 'ollama' && request.method === 'GET' && route === '/api/tags') {
            return json(response, 200, { models: fixture.models.map(model => ({ name: model.id, model: model.id })) });
        }
        if (family === 'ollama' && request.method === 'POST' && route === '/api/show') {
            const shown = fixture.show[body?.model];
            return shown ? json(response, 200, shown) : json(response, 404, { error: 'model not found' });
        }
        if (family === 'redirect' && route === '/v1/model/info') {
            response.writeHead(302, { Location: `http://127.0.0.1:${server.address().port}/litellm/v1/model/info` });
            return response.end();
        }
        return json(response, 404, { error: 'not found' });
    });
    await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    return {
        server,
        requests,
        origin,
        url: family => `${origin}/${family}/v1`,
        reset: () => { requests.length = 0; },
        close: () => new Promise(resolve => server.close(resolve)),
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const provider = await createCustomCapabilityProvider(Number(process.env.CUSTOM_CAPABILITY_FIXTURE_PORT) || 4492);
    console.log('Custom capability fixture provider: ' + provider.origin);
}
