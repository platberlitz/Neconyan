import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

export const PLAN = 'Weigh the two roads.';
export const ANSWER = 'Take the north road.';
export const TOOL_ANSWER = 'The tool says north.';

/** The wording OpenAI documents for a sampler a model does not take. */
const unsupported = name => ({ status: 400, body: { error: { message: `Unsupported parameter: '${name}' is not supported with this model.`, type: 'invalid_request_error', param: name, code: 'unsupported_parameter' } } });
const refused = message => ({ status: 400, body: { error: { message, type: 'invalid_request_error', code: 400, status: 'INVALID_ARGUMENT' } } });

const MODELS = ['gemini-helium', 'proxy/gemini-helium', 'gemini-helium-rc', 'strict-gemini-helium', 'gpt-6.3-astra', 'claude-sonnet-5-6', 'openrouter-style', 'levels-model', 'plain-model'];

function modelEntry(id) {
    return id === 'levels-model' ? { id, object: 'model', reasoning: { supported_efforts: ['low', 'high'], mandatory: false } } : { id, object: 'model' };
}

function streamEvents(response, events, { named = false, done = true } = {}) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of events) {
        if (named) response.write(`event: ${event.type}\n`);
        response.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    response.end(done ? 'data: [DONE]\n\n' : '');
}

function send(response, status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
}

const firstTool = body => body.tools?.[0]?.function?.name ?? body.tools?.[0]?.name ?? body.tools?.[0]?.functionDeclarations?.[0]?.name ?? body.tools?.[0]?.function_declarations?.[0]?.name;

/** Google's own compatibility layer and third-party proxies in front of it, OpenRouter and LiteLLM shapes. */
function chatCompletions(body) {
    const model = String(body.model);
    const gemini = model.includes('gemini');
    const wantsThoughts = body.extra_body?.google?.thinking_config?.include_thoughts === true;
    if (model.startsWith('strict-') && body.extra_body) return refused('Unrecognized request argument supplied: extra_body');
    if (gemini && body.reasoning_effort === 'max') return refused('Invalid value at \'reasoning_effort\': \'max\'. Supported values are: \'minimal\', \'low\', \'medium\', \'high\', and \'xhigh\'.');
    if (model.includes('gpt-6.3-astra')) {
        const name = ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'].find(key => body[key] !== undefined);
        if (name) return unsupported(name);
    }
    const toolTurn = body.messages.findLast(message => message.tool_calls);
    const answered = hasPendingToolResult(body.messages, message => message.role === 'tool', message => message.role === 'assistant');
    if (answered && gemini && !toolTurn?.tool_calls?.[0]?.extra_content?.google?.thought_signature) {
        return refused('Function call is missing a thought_signature in functionCall parts.');
    }
    if (answered && model.includes('claude') && !toolTurn?.thinking_blocks?.[0]?.signature) {
        return refused('messages.1.content.0.type: Expected `thinking` or `redacted_thinking`, but found `tool_use`.');
    }

    const message = { role: 'assistant', content: answered ? TOOL_ANSWER : ANSWER };
    let deltas = null;
    if (gemini && !model.endsWith('-rc') && wantsThoughts) {
        message.content = `<thought>${PLAN}</thought>${message.content}`;
    } else if (gemini && wantsThoughts) {
        message.reasoning_content = PLAN;
    } else if (gemini) {
        message.reasoning_content = null;
    } else if (model.includes('claude')) {
        message.reasoning_content = PLAN;
        message.thinking_blocks = [{ type: 'thinking', thinking: PLAN, signature: 'claude-signature' }];
    } else if (model === 'openrouter-style') {
        message.reasoning = PLAN;
        message.reasoning_details = [{ type: 'reasoning.text', text: PLAN, signature: 'router-signature', index: 0 }];
    }
    const tool = !answered && firstTool(body);
    if (tool) {
        message.content = message.content.replace(ANSWER, '');
        message.tool_calls = [{ index: 0, id: 'call-1', type: 'function', function: { name: tool, arguments: '{}' },
            ...(gemini ? { extra_content: { google: { thought_signature: 'google-signature' } } } : {}) }];
    }
    const finish = tool ? 'tool_calls' : 'stop';
    if (body.stream) {
        const { content, role, ...rest } = message;
        // Cut in the middle of both tags, as a network can.
        const pieces = content.startsWith('<thought>') ? [content.slice(0, 4), content.slice(4, 20), content.slice(20, 9 + PLAN.length + 4), content.slice(9 + PLAN.length + 4)] : [content];
        deltas = [{ role, ...rest }, ...pieces.map(piece => ({ content: piece }))];
        return { events: [...deltas.map(delta => ({ choices: [{ index: 0, delta, finish_reason: null }] })), { choices: [{ index: 0, delta: {}, finish_reason: finish }] }] };
    }
    return { status: 200, body: { id: 'mock', object: 'chat.completion', model, choices: [{ index: 0, message, finish_reason: finish }],
        usage: { prompt_tokens: 10, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 120 } } } };
}

// The browser can add an instruction after a tool result, so the result need not be the last message.
function hasPendingToolResult(turns, isResult, isModelTurn) {
    if (!Array.isArray(turns)) return false;
    const result = turns.findLastIndex(isResult);
    return result >= 0 && result > turns.findLastIndex(isModelTurn);
}

function responses(body) {
    const name = ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty'].find(key => body[key] !== undefined);
    if (name) return unsupported(name);
    const answered = hasPendingToolResult(body.input, item => item.type === 'function_call_output', item => item.role === 'assistant');
    if (answered && !body.input.some(item => item.type === 'reasoning' && item.encrypted_content)) {
        return refused('Item \'fc_1\' of type \'function_call\' was provided without its required \'reasoning\' item: \'rs_1\'.');
    }
    const summary = body.reasoning?.summary ? [{ type: 'summary_text', text: PLAN }] : [];
    const output = [{ type: 'reasoning', id: 'rs_1', summary, ...(body.include?.includes('reasoning.encrypted_content') ? { encrypted_content: 'openai-encrypted' } : {}) }];
    const tool = !answered && firstTool(body);
    const text = answered ? TOOL_ANSWER : ANSWER;
    output.push(tool
        ? { type: 'function_call', id: 'fc_1', call_id: 'call-1', name: tool, arguments: '{}', status: 'completed' }
        : { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] });
    const complete = { id: 'resp_1', object: 'response', status: 'completed', model: body.model, output, usage: { input_tokens: 10, output_tokens: 20 } };
    if (!body.stream) return { status: 200, body: complete };
    return { named: true, done: false, events: [
        { type: 'response.created', response: { ...complete, status: 'in_progress', output: [] } },
        ...(summary.length ? [{ type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: PLAN }] : []),
        { type: 'response.output_item.done', output_index: 0, item: output[0] },
        ...(tool ? [
            { type: 'response.output_item.added', output_index: 1, item: { ...output[1], arguments: '', status: 'in_progress' } },
            { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_1', delta: '{}' },
        ] : [{ type: 'response.output_text.delta', output_index: 1, delta: text }]),
        { type: 'response.output_item.done', output_index: 1, item: output[1] },
        { type: 'response.completed', response: complete },
    ] };
}

function messages(body) {
    if (['temperature', 'top_p', 'top_k'].some(key => body[key] !== undefined)) return refused('`temperature` is not supported on this model.');
    const thinks = body.thinking && body.thinking.type !== 'disabled';
    const answered = hasPendingToolResult(body.messages,
        message => Array.isArray(message.content) && message.content.some(part => part.type === 'tool_result'), message => message.role === 'assistant');
    if (answered && thinks && !body.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'thinking' && part.signature === 'claude-signature'))) {
        return refused('messages.1.content.0.type: Expected `thinking` or `redacted_thinking`, but found `tool_use`.');
    }
    const content = thinks ? [{ type: 'thinking', thinking: body.thinking.display === 'summarized' ? PLAN : '', signature: 'claude-signature' }] : [];
    const tool = !answered && firstTool(body);
    content.push(tool ? { type: 'tool_use', id: 'toolu_1', name: tool, input: {} } : { type: 'text', text: answered ? TOOL_ANSWER : ANSWER });
    const stop_reason = tool ? 'tool_use' : 'end_turn';
    if (!body.stream) return { status: 200, body: { id: 'msg_1', type: 'message', role: 'assistant', content, stop_reason, usage: { input_tokens: 10, output_tokens: 20 } } };
    const events = [{ type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }];
    content.forEach((block, index) => {
        const empty = { thinking: { type: 'thinking', thinking: '', signature: '' }, text: { type: 'text', text: '' }, tool_use: { ...block, input: {} } }[block.type];
        events.push({ type: 'content_block_start', index, content_block: empty });
        if (block.type === 'thinking') {
            if (block.thinking) events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: block.thinking } });
            events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } });
        } else if (block.type === 'text') {
            events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } });
        } else {
            events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: '{}' } });
        }
        events.push({ type: 'content_block_stop', index });
    });
    events.push({ type: 'message_delta', delta: { stop_reason } }, { type: 'message_stop' });
    return { named: true, done: false, events };
}

function gemini(body, stream) {
    const config = body.generationConfig ?? {};
    if (config.thinkingConfig?.thinkingLevel && String(config.thinkingConfig.thinkingLevel).toLowerCase() === 'max') return refused('Invalid value at generation_config.thinking_config.thinking_level');
    const parts = [];
    const answered = hasPendingToolResult(body.contents, turn => turn.parts?.some(part => part.functionResponse), turn => turn.role === 'model');
    if (answered && !body.contents.some(turn => turn.parts?.some(part => part.functionCall && part.thoughtSignature === 'google-signature'))) {
        return refused('Function call is missing a thought_signature in functionCall parts.');
    }
    if (config.thinkingConfig?.includeThoughts) parts.push({ text: PLAN, thought: true });
    const tool = !answered && firstTool(body);
    parts.push(tool ? { functionCall: { name: tool, args: {} }, thoughtSignature: 'google-signature' } : { text: answered ? TOOL_ANSWER : ANSWER, thoughtSignature: 'google-signature' });
    const reply = part => ({ candidates: [{ index: 0, content: { role: 'model', parts: part }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10 } });
    return stream ? { done: false, events: parts.map(part => reply([part])) } : { status: 200, body: reply(parts) };
}

/**
 * A stand-in for OpenAI, Anthropic, Google and OpenAI-compatible proxies. It follows their documented
 * request rules and reply shapes, so requests they would refuse are refused here too.
 */
export async function createThinkingProvider(port = 0) {
    const calls = [];
    const server = createServer(async (request, response) => {
        const url = new URL(request.url, 'http://provider.invalid');
        if (url.pathname === '/__requests') return send(response, 200, calls);
        if (url.pathname === '/__reset') {
            calls.length = 0;
            return send(response, 200, {});
        }
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = raw ? JSON.parse(raw) : null;
        const key = request.headers.authorization?.replace('Bearer ', '') ?? request.headers['x-api-key'] ?? url.searchParams.get('key') ?? '';
        calls.push({ method: request.method, path: url.pathname, key, headers: request.headers, body });
        if (request.method === 'GET') {
            return url.searchParams.has('key')
                ? send(response, 200, { models: MODELS.map(id => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] })) })
                : send(response, 200, { object: 'list', data: MODELS.map(modelEntry) });
        }
        const generate = url.pathname.match(/:(generateContent|streamGenerateContent)$/);
        let result = { status: 404, body: { error: { message: `No route ${url.pathname}` } } };
        if (generate) result = gemini(body, generate[1] === 'streamGenerateContent');
        else if (url.pathname.endsWith('/chat/completions')) result = chatCompletions(body);
        else if (url.pathname.endsWith('/responses')) result = responses(body);
        else if (url.pathname.endsWith('/messages')) result = messages(body);
        if (result.events) return streamEvents(response, result.events, result);
        return send(response, result.status, result.body);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    return {
        origin,
        url: `${origin}/v1`,
        calls,
        get generations() { return calls.filter(call => call.method === 'POST'); },
        reset() { calls.length = 0; },
        close: () => new Promise(resolve => {
            server.closeAllConnections();
            server.close(resolve);
        }),
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const provider = await createThinkingProvider(Number(process.argv[2]) || 0);
    console.log(provider.origin);
}
