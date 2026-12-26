import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import { inspect } from 'node:util';
import './roleplay-transactions-fixture.js';

const { cleanProviderData, cleanProviderText, createErrorEventFilter } = await import('../src/provider-error-cleaner.js');
const { SecretManager } = await import('../src/endpoints/secrets.js');
const { forwardFetchResponse } = await import('../src/util.js');
const { runBackendRequest } = await import('../src/endpoints/conversation-generation.js');
const { handleChatCompletionsGenerate, handleChatCompletionsStatus } = await import('../src/endpoints/backends/chat-completions.js');
const { handleTextCompletionsGenerate } = await import('../src/endpoints/backends/text-completions.js');
const { handleKoboldGenerate } = await import('../src/endpoints/backends/kobold.js');
const { handleNovelGenerate } = await import('../src/endpoints/novelai.js');
const { handleHordeSubmit } = await import('../src/endpoints/horde.js');
const { withCleanProviderErrors } = await import('../src/endpoints/backends/provider-rejections.js');
const { shownErrorText } = await import('../src/generation/conversation-jobs.js');

const SAVED = 'plainwordsasasavedkey', PROXY = 'proxywordwithnoform';
const SECRETS = ['gsk_abcdefghijklmnop1234', SAVED, 'hunter2pass', 'zzzsecret'];
const TEXT = `Invalid API key: ${SECRETS[0]}, not ${SAVED}. See https://user:hunter2pass@example.invalid/v1?key=zzzsecret for model claude-sonnet-4-20250514 (request req_12ab)`;
const CLEAN = 'Invalid API key: [redacted], not [redacted]. See https://[redacted]@example.invalid/v1?[redacted] for model claude-sonnet-4-20250514 (request req_12ab)';
const event = value => `data: ${JSON.stringify(value)}\n\n`;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-provider-keys-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const directories = { root };
for (const key of ['api_key_openrouter', 'api_key_novel', 'api_key_mistralai', 'api_key_cohere', 'api_key_ai21', 'api_key_aimlapi', 'api_key_electronhub', 'api_key_chutes', 'api_key_minimax', 'api_key_azure_openai', 'api_key_linkapi', 'api_key_custom']) {
    new SecretManager(directories).writeSecret(key, SAVED, 'test');
}
const request = { user: { profile: { handle: 'keys' }, directories }, headers: {} };
const leaks = value => [...SECRETS, PROXY].filter(secret => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').includes(secret));

test('an error keeps its shape, codes and numbers and loses every key', () => {
    const body = { error: { message: TEXT, type: 'insufficient_quota', code: 429, param: 'max_tokens', metadata: { raw: JSON.stringify({ error: { message: TEXT } }), reasons: ['violence'] } }, quota_error: true };
    const cleaned = JSON.parse(cleanProviderText(request, JSON.stringify(body)));
    assert.deepEqual(cleaned, { error: { ...body.error, message: CLEAN, metadata: { raw: JSON.stringify({ error: { message: CLEAN } }), reasons: ['violence'] } }, quota_error: true });
    assert.equal(cleanProviderText(request, TEXT), CLEAN);
    assert.equal(cleanProviderText(request, CLEAN), CLEAN, 'cleaning twice changes nothing');
    const proxied = { ...request, body: { proxy_password: PROXY, custom_include_headers: 'X-Title: Neconyan\nX-Api-Key: "headerwordnoform"' } };
    assert.equal(cleanProviderText(proxied, `Neconyan sent ${PROXY} and headerwordnoform`), 'Neconyan sent [redacted] and [redacted]');
});

test('a credential in Custom headers is hidden in every form the app accepts', () => {
    for (const custom_include_headers of ['X-Title: Neconyan\nX-Api-Key: headerwordnoform', '- X-Title: Neconyan\n- X-Api-Key: "headerwordnoform"', '{"X-Title": "Neconyan", "X-Api-Key": "headerwordnoform"}',
        '{\n  "X-Api-Key": "headerwordnoform",\n  "X-Title": "Neconyan"\n}', 'X-Api-Key: headerwordnoform # note', 'X-Api-Key: >-\n  headerwordnoform\nX-Title: Neconyan',
        'Authorization: Bearer headerwordnoform', 'X-Api-Key: "headerwordnoform"\nX-Title: [Neconyan']) {
        for (const where of [{ body: { custom_include_headers } }, { customApi: { includeHeaders: custom_include_headers } }]) {
            assert.equal(cleanProviderText({ ...request, ...where }, 'Neconyan sent headerwordnoform'), 'Neconyan sent [redacted]', custom_include_headers);
        }
    }
});

test('ordinary errors stay as they are, byte for byte', () => {
    for (const text of ['Overloaded', 'Your basic quota is used up.', 'The request failed basic validation checks.', 'Send a Bearer token.', 'Your Basic plan does not include gpt-4o-mini-search-preview-2025-03-11.', 'Bearer token is missing.', 'Did you mean meta-llama/Llama-3.3-70B-Instruct?',
        'This model\'s maximum context length is 32768 tokens. However, you requested 40000 tokens (8000 in the messages, 32000 in the completion).',
        'input length and `max_tokens` exceed context limit: 190000 + 20000 > 200000', 'API key not valid. Please pass a valid API key.',
        'request req_011CSHoEeqs5C35K2UUqR7Fy failed, trace 4bf92f3577b34da6a3ce929d0e0e4736', 'See https://platform.openai.com/account/api-keys.', '<html><title>502 Bad Gateway</title></html>',
        '{ "error": { "message": "Rate limit reached for org-abc123", "code": "rate_limit_exceeded" } }', '[ not JSON', '']) {
        assert.equal(cleanProviderText(request, text), text);
    }
    const reply = { choices: [{ message: { content: `I found ${SAVED}` } }] };
    assert.equal(cleanProviderData(request, reply), reply);
});

test('a key straight after an encoded space is hidden', () => {
    assert.deepEqual(['Bearer%20AIzaQm7TzR4vLp9XwYb2NcK8dHs6J', 'Bearer%20sk-abcdefghijklmnop'].map(text => cleanProviderText(request, text)), ['Bearer [redacted]', 'Bearer [redacted]']);
});

test('a token made of letters alone is hidden after Bearer', () => {
    assert.equal(cleanProviderText(request, 'Authorization: Bearer mysecrettoken'), 'Authorization: [redacted] [redacted]');
    assert.equal(cleanProviderText(request, 'Refused Bearer mysecrettoken.'), 'Refused Bearer [redacted]');
    assert.equal(cleanProviderText(request, 'Sent Basic user:hunter2pass and Bearer key:plainletters'), 'Sent Basic [redacted] and Bearer [redacted]');
    assert.equal(cleanProviderText(request, 'Sent Basic dXNlcjpwYXNz'), 'Sent Basic [redacted]');
});

test('without readable saved keys the words are left out and the codes stay', async () => {
    const broken = fs.mkdtempSync(path.join(root, 'broken-'));
    fs.writeFileSync(path.join(broken, 'secrets.json'), 'damaged');
    const unreadable = { user: { directories: { root: broken } } };
    assert.equal(cleanProviderText(unreadable, TEXT), '[redacted]');
    const { classifyGenerationOutcome, generationErrorEnvelope } = await import('../public/scripts/generation-outcome.js');
    const blocked = JSON.parse(cleanProviderText(unreadable, JSON.stringify({ error: { message: TEXT, code: 'content_filter', type: SECRETS[0] }, quota_error: true })));
    assert.deepEqual(blocked, { error: { message: '[redacted]', code: 'content_filter', type: '[redacted]' }, quota_error: true });
    assert.equal(classifyGenerationOutcome(blocked).status, 'blocked');
    assert.equal(cleanProviderData(unreadable, { error: { message: TEXT, type: 'insufficient_quota' } }).error.type, 'insufficient_quota');
    assert.equal(generationErrorEnvelope(cleanProviderData(unreadable, { error: TEXT })), true, 'an error stays an error');
});

test('a refusal that quotes a very long request keeps its reason and code, in any order', async () => {
    const { classifyGenerationOutcome } = await import('../public/scripts/generation-outcome.js');
    const said = { message: TEXT, code: 'content_filter' }, kept = { message: CLEAN, code: 'content_filter' };
    const echo = { messages: Array.from({ length: 40 }, () => ({ role: 'user', content: 'word '.repeat(3000) })) };
    for (const [body, expected] of [[{ body: echo, error: said }, { body: echo, error: kept }], [{ error: said, body: echo }, { error: kept, body: echo }]]) {
        const cleaned = JSON.parse(cleanProviderText(request, JSON.stringify(body)));
        assert.deepEqual(cleaned.error, kept);
        assert.equal(classifyGenerationOutcome(cleaned).status, 'blocked');
        assert.equal(JSON.stringify(cleaned), JSON.stringify(expected));
    }
    const words = 'word '.repeat(30_000);
    assert.equal(cleanProviderText(request, words + TEXT), words + CLEAN, 'one long text keeps its end');
});

test('hostile text is cleaned quickly', () => {
    const fill = (unit, length) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
    const units = ['a', '/', '/a', '?', '/a?', '/a?=', 'http://x/', 'https://x', 'http://x?', 'http://?', 'http://x#a)', 'key:', 'key ', 'key provided ', `token${' '.repeat(99)}`, 'Bearer ', 'Basic a', 'basic+', 'sk-', 'gsk_', 'token:"', '"', '['];
    for (const unit of units) {
        for (const text of [fill(unit, 1_000_000), JSON.stringify(Array.from({ length: 50 }, () => fill(unit, 20_000)))]) {
            const started = performance.now();
            cleanProviderText(request, text);
            const taken = Math.round(performance.now() - started);
            if (process.env.SHOW_TIMES) console.log(unit.slice(0, 12), taken);
            assert.ok(taken < 1000, `${text.length} of ${unit.slice(0, 12)} took ${taken} ms`);
        }
    }
});

/** Every split of `bytes` into pieces of `size`, through the filter. */
function filtered(text, size) {
    const bytes = Buffer.from(text), filter = createErrorEventFilter(request), out = [];
    for (let at = 0; at < bytes.length; at += size) out.push(filter.push(bytes.subarray(at, at + size)));
    out.push(filter.flush());
    return Buffer.concat(out).toString();
}

test('a stream without an error leaves byte for byte, however it is cut', () => {
    const long = 'x'.repeat(200_000);
    const streams = [
        event({ choices: [{ delta: { content: 'Café 😺 error "message" key: sk-abcdefghijklmnop1234' } }] }) + ': keep-alive\n\n' + event({ choices: [], usage: {}, error: null }) + 'data: [DONE]\n\n',
        'event: message_start\r\ndata: {"type":"message_start","message":{"content":[]}}\r\n\r\ndata: {"type":"ping"}\r\n\r\n',
        'data: {"a":1}\r\rdata: {"error":null}\r\r: note\r\rdata: [DONE]\r\r', 'data: {"a":1}\n\rdata: {"a":2}\r\r\ndata: {"a":3}\r\n\n',
        event({ choices: [{ delta: { content: SAVED }, error: null }], error: null }), event({ type: 'content-delta', delta: { message: { content: `error ${SAVED}` } } }),
        `${event({ choices: [{ delta: { content: long } }] })}\n\n\ndata: {"a":1}\n\ndata: {"choices":[{"delta":{"content":"cut err`,
        JSON.stringify({ choices: [{ message: { content: `error ${SAVED}` } }] }), '\n\r\n\n\r\n', '',
    ];
    for (const text of streams) for (const size of [1, 2, 3, 7, 64, 1000, 65_537, 1e9]) {
        if (size < 64 && text.length > 1e5) continue;
        assert.equal(filtered(text, size), text, `pieces of ${size}`);
    }
});

test('a finished event leaves at once, whatever ends its lines', () => {
    for (const eol of ['\n', '\r\n', '\r']) {
        for (const size of [1, 3, 1e9]) {
            const filter = createErrorEventFilter(request);
            for (const value of ['{"a":1}', '{"error":null}', '[DONE]', `{"a":"${'x'.repeat(70_000)}"}`, '{"a":2}']) {
                if (size === 1 && value.length > 1000) continue;
                const bytes = Buffer.from(`event: message${eol}data: ${value}${eol}${eol}`), out = [];
                for (let at = 0; at < bytes.length; at += size) out.push(filter.push(bytes.subarray(at, at + size)));
                assert.equal(Buffer.concat(out).toString(), bytes.toString(), `${JSON.stringify(eol)} in pieces of ${size}`);
            }
            assert.equal(filter.flush().length, 0);
        }
    }
});

test('an error right after an event too long to wait for is still cleaned', () => {
    for (const eol of ['\n', '\r\n', '\r']) for (let extra = 0; extra < 4; extra++) {
        const long = `data: {"a":"${'x'.repeat(70_000 + extra)}"}${eol}${eol}`;
        assert.equal(filtered(`${long}data: ${JSON.stringify({ error: TEXT })}${eol}${eol}`, 4), long + event({ error: CLEAN }));
    }
});

test('an error event is cleaned however it is cut, and only the error', () => {
    const kept = event({ choices: [{ delta: { content: `Hel ${SAVED}` } }] });
    const mixed = { choices: [{ delta: { content: `Tail ${SAVED}` }, finish_reason: 'error' }], error: { message: TEXT, code: 401 } };
    for (const [stream, expected] of [
        [kept + event({ error: { message: TEXT, code: 401 } }) + 'data: [DONE]\n\n', kept + event({ error: { message: CLEAN, code: 401 } }) + 'data: [DONE]\n\n'],
        [event(mixed), event({ ...mixed, error: { message: CLEAN, code: 401 } })],
        [`event: error\r\ndata: ${JSON.stringify({ message: TEXT })}\r\n\r\n`, `event: error\ndata: ${JSON.stringify({ message: CLEAN })}\n\n`],
        [`event: error\ndata: ${TEXT}\n\n`, `event: error\ndata: ${CLEAN}\n\n`],
        [event({ detail: TEXT }), event({ detail: CLEAN })],
        [event([{ error: { message: TEXT } }]), event([{ error: { message: CLEAN } }])],
        [event({ choices: [{ delta: { content: SAVED }, error: { message: TEXT } }] }), event({ choices: [{ delta: { content: SAVED }, error: { message: CLEAN } }] })],
        [event({ type: 'message-end', delta: { content: SAVED, error: TEXT } }), event({ type: 'message-end', delta: { content: SAVED, error: CLEAN } })],
        [`data: ${JSON.stringify({ error: { message: TEXT } })}\ndata: [DONE]\n\n`, `data: ${JSON.stringify({ error: { message: CLEAN } })}\ndata: [DONE]\n\n`],
        [`data: ${JSON.stringify({ error: { message: TEXT } })}\r\r`, event({ error: { message: CLEAN } })],
        [JSON.stringify({ error: TEXT }), JSON.stringify({ error: CLEAN })],
        [kept + event({ error: { message: TEXT } }).trimEnd(), kept + event({ error: { message: CLEAN } })],
    ]) for (const size of [1, 2, 3, 5, 64, 1e9]) assert.equal(filtered(stream, size), expected);
    assert.equal(filtered(`data: {"error":${'['.repeat(30_000)}${']'.repeat(30_000)}}\n\n${kept}`, 1e9), kept, 'an event too deep to clean is left out, and cannot stop the server');
});

/** An Express-like response that keeps what a browser would receive. */
function browser() {
    const response = new PassThrough();
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    return Object.assign(response, { statusCode: 200, socket: {}, setHeader() {}, getHeader() {}, headers: {},
        status(code) { this.statusCode = code; return this; },
        send(body) { this.headersSent = true; this.end(typeof body === 'string' ? body : JSON.stringify(body)); return this; },
        json(body) { return this.send(body); }, sendStatus(code) { return this.status(code).send(String(code)); },
        received: new Promise(resolve => response.on('end', () => resolve(Buffer.concat(chunks).toString()))) });
}

const chat = (source, extra = {}) => ({ chat_completion_source: source, model: 'fixture', messages: [{ role: 'user', content: 'Hello' }], ...extra });
const text = (type, extra = {}) => ({ api_type: type, api_server: 'http://provider.invalid', model: 'fixture', prompt: 'Hello', ...extra });
const proxy = { reverse_proxy: 'https://provider.invalid/v1', proxy_password: PROXY };
const PATHS = [
    ['openrouter', handleChatCompletionsGenerate, chat('openrouter')],
    ['custom', handleChatCompletionsGenerate, chat('custom', { custom_url: 'https://provider.invalid/v1' })],
    ...['claude', 'openai_responses', 'mistralai', 'deepseek', 'xai', 'makersuite'].map(source => [source, handleChatCompletionsGenerate, chat(source, proxy)]),
    ...['ai21', 'cohere', 'aimlapi', 'electronhub', 'chutes', 'minimax', 'linkapi'].map(source => [source, handleChatCompletionsGenerate, chat(source)]),
    ['linkapi claude', handleChatCompletionsGenerate, chat('linkapi', { model: 'claude-sonnet-4-5' })],
    ['azure_openai', handleChatCompletionsGenerate, chat('azure_openai', { azure_base_url: 'https://provider.invalid', azure_deployment_name: 'x', azure_api_version: '1' })],
    ...['ooba', 'koboldcpp', 'ollama'].map(type => [type, handleTextCompletionsGenerate, text(type)]),
    ['kobold', handleKoboldGenerate, { api_server: 'http://provider.invalid', prompt: 'Hello', gui_settings: true }, 'streaming'],
    ['novel', handleNovelGenerate, { model: 'kayra-v1', input: 'Hello', bad_words_ids: [] }, 'streaming'],
    ['horde', handleHordeSubmit, { prompt: 'Hello' }, 'never'],
];

/** Whether the route passes the provider's reason on. The others answered in Neconyan's own words before this change too. */
function showsReason(name, stream, status) {
    if (stream) return name !== 'ollama' || status !== 401;
    if (status === 401) return name !== 'novel';
    if (status === 200) return !['claude', 'openai_responses', 'makersuite', 'linkapi claude'].includes(name);
    return ['claude', 'linkapi claude', 'ooba', 'koboldcpp', 'ollama', 'kobold', 'novel', 'horde'].includes(name);
}

for (const [name, handler, body, streamField = 'stream'] of PATHS) {
    for (const stream of streamField === 'never' ? [false] : [false, true]) {
        test(`${name}, ${stream ? 'streamed' : 'whole'}: a refusal shows and logs no key`, async t => {
            const logs = [];
            for (const level of ['warn', 'error', 'info', 'log', 'debug']) t.mock.method(console, level, (...args) => logs.push(args.map(value => value instanceof Error ? value.stack : typeof value === 'string' ? value : JSON.stringify(value)).join(' ')));
            const said = `${TEXT} ${body.proxy_password ?? ''}`;
            for (const [status, reply] of [[401, { error: { message: said, code: 'invalid_api_key' } }], [500, said], ...stream ? [] : [[200, { error: { message: said } }]]]) {
                let calls = 0;
                const fetch = async () => { calls++; return new Response(typeof reply === 'string' ? reply : JSON.stringify(reply), { status }); };
                // node-fetch bodies are Node streams.
                const nodeFetch = async () => { const response = await fetch(); return { ok: response.ok, status, statusText: 'Refused', headers: response.headers, text: () => response.text(), json: () => response.json(), body: Readable.from([await response.clone().text()]) }; };
                const make = () => ({ ...request, socket: new EventEmitter(), on() {}, once() {}, off() {}, removeListener() {}, get() {}, query: {}, app: {}, fetch: nodeFetch, body: { ...structuredClone(body), [streamField]: stream } });
                const response = browser();
                await handler(make(), response);
                const received = await response.received;
                assert.ok(calls, 'the provider was asked');
                assert.deepEqual(leaks(received), []);
                assert.equal(/claude-sonnet-4-20250514 \(request req_12ab\)/.test(received), showsReason(name, stream, status), `${status}: ${received}`);
                const outcome = await runBackendRequest(request, handler, { ...structuredClone(body), [streamField]: stream }, { fetch: nodeFetch }).then(value => ({ value }), error => ({ error }));
                assert.deepEqual(leaks([outcome.value ?? null, outcome.error?.message, outcome.error?.stack, outcome.error?.body ?? null]), []);
            }
            assert.deepEqual(leaks(logs.join('\n')), []);
        });
    }
}

test('an error that begins with a key keeps its reason, up to the notice', async () => {
    const reason = 'is not valid for claude-sonnet-4 (request req_12ab)';
    for (const key of [SAVED, SECRETS[0]]) {
        for (const [handler, body] of [[handleChatCompletionsGenerate, chat('openrouter')], [handleChatCompletionsGenerate, chat('deepseek', proxy)], [handleTextCompletionsGenerate, text('ooba')]]) {
            for (const stream of [false, true]) {
                const refuse = said => async () => new Response(said, { status: 401 });
                const sent = { ...structuredClone(body), stream };
                const isWholeText = handler === handleTextCompletionsGenerate && !stream;
                const failed = said => runBackendRequest(request, handler, sent, { fetch: refuse(said) }).then(() => assert.fail('it was refused'), error => error);
                const error = await failed(JSON.stringify({ error: { message: `${key} ${reason}` } }));
                assert.ok(error.message.includes(`[redacted] ${reason}`), error.message);
                // A whole Text Completion refusal is raw JSON, which this notice has never shown.
                if (!isWholeText) assert.equal(shownErrorText(directories, error, 'Fallback'), `[redacted] ${reason}`);
                if (isWholeText) assert.equal(shownErrorText(directories, await failed(`${key} ${reason}`), 'Fallback'), `[redacted] ${reason}`);
                // Nothing but a key explains nothing, so the app's own sentence stands in.
                const bare = await failed(JSON.stringify({ error: { message: key } }));
                assert.deepEqual(leaks(bare.message), []);
                if (!isWholeText) assert.match(bare.message, /^The model provider could not complete the reply/);
            }
        }
    }
    assert.equal(shownErrorText(directories, new Error(SAVED), 'Fallback'), 'Fallback');
});

// An unsaved key of no known form, named by a longer word that itself ends in 'key'.
const UNSAVED = '0a1b2c3d4e5f60718293a4b5';
const NAMED_TWICE = [
    [`Access denied due to invalid key Ocp-Apim-Subscription-Key: ${UNSAVED} for claude-sonnet-4`, 'Access denied due to invalid key Ocp-Apim-Subscription-Key: [redacted] for claude-sonnet-4'],
    [`Invalid key: subscription-key ${UNSAVED} was refused`, 'Invalid key: subscription-key [redacted] was refused'],
];
const refusedByOpenRouter = (body, stream) => runBackendRequest(request, handleChatCompletionsGenerate, chat('openrouter', { stream }), { fetch: async () => new Response(JSON.stringify(body), { status: 401 }) })
    .then(() => assert.fail('it was refused'), error => error);

test('a key after a longer word that ends in key is hidden', () => {
    for (const [said, shown] of NAMED_TWICE) assert.equal(cleanProviderText(request, said), shown);
});

test('a key after a longer word that ends in key stays out of the notice and the saved job', async t => {
    for (const level of ['warn', 'error', 'info']) t.mock.method(console, level, () => {});
    for (const [said, shown] of NAMED_TWICE) {
        for (const stream of [false, true]) {
            const error = await refusedByOpenRouter({ error: { message: said } }, stream);
            assert.equal(shownErrorText(directories, error, 'Fallback'), shown);
            assert.equal(error.body.error.message, shown);
        }
    }
});

test('a field named for a credential is hidden, and other fields stay', async t => {
    const logs = [];
    for (const level of ['warn', 'error', 'info']) t.mock.method(console, level, (...args) => logs.push(args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ')));
    const names = ['api_key', 'apikey', 'api-key', 'apiKey', 'x-api-key', 'access_token', 'refresh_token', 'Authorization', 'proxy-authorization', 'password', 'client_secret', 'cookie', 'Set-Cookie'];
    const under = value => Object.fromEntries(names.map(name => [name, value]));
    const kept = { max_tokens: '4096', token_count: '12', key_id: 'key-7f3a', code: 'invalid_api_key', type: 'authentication_error', password_policy: 'strict', secret_name: 'primary' };
    const body = { error: { message: 'Upstream refused', ...under(UNSAVED), ...kept }, detail: { password: 'must have at least 8 characters', api_key: null, cookie: 12 } };
    const expected = { error: { message: 'Upstream refused', ...under('[redacted]'), ...kept }, detail: body.detail };
    assert.deepEqual(JSON.parse(cleanProviderText(request, JSON.stringify(body))), expected);
    assert.deepEqual(cleanProviderData(request, body), expected);
    // A streamed refusal is what passes the provider's own fields on to the job.
    const error = await refusedByOpenRouter(body, true);
    assert.deepEqual(error.body, expected);
    assert.ok(logs.length && !logs.join('\n').includes(UNSAVED), logs.join('\n'));
});

test('a refusal that breaks off keeps its status and shows no address', async t => {
    const server = http.createServer((_, response) => {
        response.writeHead(429, { 'Content-Type': 'application/json', 'Content-Length': 1000 });
        response.write('{"error":');
        setTimeout(() => response.destroy(), 20);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}`;
    for (const [handler, body] of [[handleTextCompletionsGenerate, text('ooba', { api_server: url })], [handleChatCompletionsGenerate, chat('custom', { custom_url: `${url}/v1` })], [handleChatCompletionsGenerate, chat('deepseek', { reverse_proxy: url, proxy_password: PROXY })]]) {
        for (const stream of [true, false]) {
            const error = await runBackendRequest(request, handler, { ...body, stream }).then(() => assert.fail('it was refused'), error => error);
            // A whole DeepSeek refusal has always become HTTP 500.
            assert.equal(error.providerStatus, body.chat_completion_source === 'deepseek' && !stream ? 500 : 429, `${body.api_type ?? body.chat_completion_source} ${stream}`);
            assert.doesNotMatch(`${error.message} ${JSON.stringify(error.body ?? null)}`, /127\.0\.0\.1/);
        }
    }
    // A stopped request stays a stopped request.
    const stopped = Object.assign(new Error('Stopped'), { name: 'AbortError' });
    await assert.rejects(withCleanProviderErrors(request, async () => ({ ok: false, status: 429, text: async () => { throw stopped; } }))(url, {}), stopped);
});

test('an error inside a started stream reaches the browser and a reconnect without keys', async () => {
    const response = browser();
    await forwardFetchResponse({ ok: true, status: 200, statusText: 'OK', body: Readable.from([event({ choices: [{ delta: { content: 'Hel' } }] }), event({ error: { message: TEXT, code: 401 } })]) }, response, request);
    assert.equal(await response.received, event({ choices: [{ delta: { content: 'Hel' } }] }) + event({ error: { message: CLEAN, code: 401 } }));
    const responses = browser();
    await handleChatCompletionsGenerate({ ...request, socket: new EventEmitter(), on() {}, once() {}, off() {}, removeListener() {}, get() {}, body: chat('openai_responses', { ...proxy, stream: true }),
        fetch: async () => ({ ok: true, status: 200, statusText: 'OK', headers: new Headers(), body: Readable.from([event({ type: 'response.failed', response: { error: { message: TEXT } } })]) }) }, responses);
    assert.equal(await responses.received, event({ error: { message: CLEAN } }) + 'data: [DONE]\n\n');
    await assert.rejects(runBackendRequest(request, handleTextCompletionsGenerate, text('ollama', { stream: true }),
        { fetch: async () => ({ ok: true, status: 200, statusText: 'OK', headers: new Headers(), body: Readable.from([JSON.stringify({ error: TEXT }) + '\n']) }) }),
    error => error.message === `Ollama reported an error: ${CLEAN}`);
});

test('a resumable reply is recorded without keys, and keeps an unfinished tail', async () => {
    const response = browser();
    const resumable = { ...request, resumableGeneration: { done: false, onCancel: () => () => {}, keepEventStreamAlive() {} } };
    const upstream = Readable.from([event({ error: { message: TEXT } }).slice(0, 40), event({ error: { message: TEXT } }).slice(40), 'data: {"cut']);
    await forwardFetchResponse({ ok: true, status: 200, statusText: 'OK', body: upstream }, response, resumable);
    assert.equal(await response.received, event({ error: { message: CLEAN } }) + 'data: {"cut');
});

test('what leaves a server job holds no key, wherever the handler put it', async () => {
    const thrown = Object.assign(new Error(TEXT, { cause: new Error(TEXT) }), { code: 'E_TEST', status: 418 });
    await assert.rejects(runBackendRequest(request, () => { throw thrown; }, { stream: false }), error => error.message === CLEAN
        && error.code === 'E_TEST' && error.status === 418 && !leaks(error.stack).length && error.cause === undefined);
    await assert.rejects(runBackendRequest(request, (_, response) => { response.reportStreamError(new Error(TEXT)); response.end(); }, { stream: true }), error => error.message === CLEAN);
    await assert.rejects(runBackendRequest(request, (_, response) => response.status(400).send({ error: { message: `${'word '.repeat(98)}${SAVED}` } }), { stream: false }),
        error => error.message === `${'word '.repeat(98)}[redacted]` && !leaks(error.body).length);
    // The cut at 500 characters comes after the cleaning, so it cannot leave half a key.
    const long = `${'word '.repeat(98)}${SAVED}`;
    await assert.rejects(runBackendRequest(request, handleTextCompletionsGenerate, text('ollama', { stream: true }),
        { fetch: async () => ({ ok: true, status: 200, statusText: 'OK', headers: new Headers(), body: Readable.from([JSON.stringify({ error: long }) + '\n']) }) }), error => error.message.endsWith('word [redacted]'));
});

test('a long unfinished event still counts as a working provider', async () => {
    const handler = (outgoing, response) => forwardFetchResponse({ ok: true, status: 200, statusText: 'OK', body: Readable.from((async function* () {
        yield event({ choices: [{ delta: { content: 'First ' } }] });
        yield 'data: {"choices":[{"delta":{"content":"';
        for (let index = 0; index < 12; index++) { await new Promise(resolve => setTimeout(resolve, 20)); yield 'x'; }
        yield '"},"finish_reason":"stop"}]}\n\n';
    })()) }, response, outgoing);
    const reply = await runBackendRequest(request, handler, { stream: true }, { idleTimeoutMs: 100 });
    assert.equal(reply.choices[0].message.content, `First ${'x'.repeat(12)}`);
});

test('a slow reader still pauses the provider, and a broken provider still delivers what it sent', async () => {
    const upstream = new PassThrough();
    const slow = Object.assign(new EventEmitter(), { socket: {}, writableEnded: false, writes: [], setHeader() {}, write(chunk) { this.writes.push(String(chunk)); return false; }, end() { this.writableEnded = true; } });
    await forwardFetchResponse({ ok: true, status: 200, statusText: 'OK', body: upstream }, slow, request);
    upstream.write(event({ a: 1 }));
    await new Promise(setImmediate);
    assert.equal(upstream.isPaused(), true);
    upstream.write(event({ a: 2 }));
    await new Promise(setImmediate);
    assert.equal(slow.writes.length, 1);
    slow.emit('drain');
    await new Promise(setImmediate);
    assert.deepEqual(slow.writes, [event({ a: 1 }), event({ a: 2 })]);
    slow.emit('drain');
    upstream.write('data: {"cut');
    await new Promise(setImmediate);
    upstream.destroy(new Error('socket hang up'));
    await new Promise(setImmediate);
    assert.equal(slow.writes.at(-1), 'data: {"cut');
    assert.equal(slow.writableEnded, true);
});

test('token limits, quota and blocked replies are still recognised after cleaning', async () => {
    const { outputTokenRetryLimit } = await import('../public/scripts/extensions/in-chat-agents/companion/companion-shared.js');
    const { classifyGenerationOutcome } = await import('../public/scripts/generation-outcome.js');
    const limit = `Key ${SAVED}: This model's maximum context length is 32768 tokens. However, you requested 40000 tokens (8000 in the messages, 32000 in the completion).`;
    const fetch = reply => async () => new Response(JSON.stringify(reply), { status: 400 });
    await assert.rejects(runBackendRequest(request, handleChatCompletionsGenerate, chat('openrouter', { stream: false }), { fetch: fetch({ error: { message: limit } }) }),
        error => outputTokenRetryLimit(error.message, 32000) === 24704 && error.providerStatus === 400 && !leaks(error.message).length);
    const blocked = cleanProviderData(request, { error: { message: TEXT, code: 'content_filter' } });
    assert.equal(classifyGenerationOutcome(blocked).status, 'blocked');
});

test('a long list of models with a message beside it keeps every name', async t => {
    for (const level of ['warn', 'error', 'info']) t.mock.method(console, level, () => {});
    const list = Array.from({ length: 700 }, (_, index) => ({ id: `maker/model-${index}`, description: 'A model for long stories. See https://example.invalid/models?id=1. '.repeat(5) }));
    for (const body of [chat('custom', { custom_url: 'https://provider.invalid/v1' }), chat('openrouter')]) {
        for (const message of ['', 'ok', TEXT]) {
            let sent;
            await handleChatCompletionsStatus({ ...request, body, fetch: async () => new Response(JSON.stringify({ success: true, message, data: list })) },
                { send(value) { sent = value; }, sendStatus() {}, status() { return this; } });
            assert.deepEqual(sent.data.map(model => model.id), list.map(model => model.id));
            // Custom adds what it knows about each model.
            assert.deepEqual(sent.data.map(({ id, description }) => ({ id, description })), list, `${body.chat_completion_source} '${message}'`);
            assert.equal(sent.message, message === TEXT ? CLEAN : message);
        }
    }
    assert.deepEqual(cleanProviderData(request, { message: 'Refused', data: { detail: TEXT } }).data, { detail: CLEAN }, 'only a list is left alone');
});

test('the connection check shows no key', async t => {
    const logs = [];
    for (const level of ['warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args.join(' ')));
    let sent;
    for (const reply of [{ error: true, message: TEXT }, { error: { message: TEXT } }]) {
        await handleChatCompletionsStatus({ ...request, body: chat('custom', { custom_url: 'https://provider.invalid/v1' }), fetch: async () => new Response(JSON.stringify(reply)) },
            { send(value) { sent = value; }, sendStatus() {}, status() { return this; } });
        assert.match(JSON.stringify(sent), /claude-sonnet-4-20250514/);
        assert.deepEqual(leaks([sent, logs]), []);
    }
    await handleChatCompletionsStatus({ ...request, body: chat('custom', { custom_url: 'https://provider.invalid/v1' }), fetch: async () => new Response(JSON.stringify({ error: { message: TEXT } }), { status: 400 }) },
        { send(value) { sent = value; }, sendStatus() {}, status() { return this; } });
    assert.match(sent.message, /claude-sonnet-4-20250514/);
    assert.deepEqual(leaks([sent, logs]), []);
});

test('an unreachable Google connection shows and logs no key', async t => {
    const logs = [];
    for (const level of ['warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args.map(value => typeof value === 'string' ? value : inspect(value)).join(' ')));
    // Port 1 refuses every connection, so nothing leaves this machine.
    for (const body of [chat('makersuite', { reverse_proxy: 'http://127.0.0.1:1', proxy_password: PROXY }), chat('custom', { custom_url: 'http://127.0.0.1:1', custom_api_format: 'gemini' })]) {
        let sent;
        logs.length = 0;
        await handleChatCompletionsStatus({ ...request, body }, { send(value) { sent = value; }, sendStatus() {}, status() { return this; } });
        assert.equal(sent.error, true);
        assert.match(logs.join(), /ECONNREFUSED/);
        assert.deepEqual(leaks([sent, logs]), []);
    }
});

test('a connection check without readable saved keys still says why it failed', async t => {
    const logs = [];
    for (const level of ['warn', 'error']) t.mock.method(console, level, (...args) => logs.push(args.map(value => typeof value === 'string' ? value : inspect(value)).join(' ')));
    const broken = fs.mkdtempSync(path.join(root, 'broken-'));
    fs.writeFileSync(path.join(broken, 'secrets.json'), 'damaged');
    const check = async body => {
        let sent;
        logs.length = 0;
        await handleChatCompletionsStatus({ ...request, user: { ...request.user, directories: { root: broken } }, body }, { send(value) { sent = value; }, sendStatus() {}, status() { return this; } });
        return sent;
    };
    const sent = await check(chat('custom', { custom_url: 'http://127.0.0.1:1', custom_api_format: 'gemini' }));
    assert.match(sent.message, /JSON/);
    assert.match(logs.join(), /JSON/);
    await check(chat('makersuite', { reverse_proxy: 'http://127.0.0.1:1', proxy_password: PROXY }));
    assert.match(logs.join(), /ECONNREFUSED/);
    assert.deepEqual(leaks(logs), []);
});
