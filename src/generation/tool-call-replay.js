import { compactReasoningReplay, REASONING_REPLAY_KEYS, ReasoningReplayCollector } from '../../public/scripts/custom-reasoning-protocol.js';
import { getChatProtocolSource } from '../../public/scripts/custom-api-format.js';

const MESSAGE_KEYS = REASONING_REPLAY_KEYS.filter(key => key !== 'extra_content');

/** One collector per reply: it gathers what the provider wants back beside a tool call. */
export function createReplayCollector(payload) {
    return new ReasoningReplayCollector(getChatProtocolSource(payload), { source: payload?.chat_completion_source, model: payload?.model,
        format: payload?.custom_api_format, style: payload?.custom_thought_request });
}

/** Keep the fields that belong on the assistant message; the ones on a single call stay with that call. */
export function readMessageReplay(collector) {
    const replay = collector.replay ?? {};
    return compactReasoningReplay(Object.fromEntries(MESSAGE_KEYS.filter(key => replay[key]).map(key => [key, replay[key]])));
}

function callExtras(response) {
    const calls = response?.choices?.[0]?.message?.tool_calls;
    if (Array.isArray(calls)) return calls;
    const parts = response?.responseContent?.parts ?? response?.candidates?.[0]?.content?.parts;
    return Array.isArray(parts) ? parts.filter(part => part?.functionCall).map(part => ({ signature: part.thoughtSignature })) : [];
}

/**
 * The assistant turn that asked for tools, as the next round of the same reply sends it back.
 * Only use it for the connection and model that wrote the reply.
 * @param {object} response Raw provider reply
 * @param {{id: string, name: string, arguments: object}[]} calls Calls read from that reply, in the same order
 */
export function toolCallMessage(response, calls, content = '') {
    const extras = callExtras(response);
    return { role: 'assistant', content, tool_calls: calls.map((call, index) => ({
        id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        ...(typeof extras[index]?.signature === 'string' && extras[index].signature ? { signature: extras[index].signature } : {}),
        ...(extras[index]?.extra_content && typeof extras[index].extra_content === 'object' ? { extra_content: extras[index].extra_content } : {}),
    })), ...(response?.reasoning_replay ?? {}) };
}
