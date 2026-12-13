import { QIG_FUNCTION_TOOL_CANCELLED, QIG_FUNCTION_TOOL_NAME, qigFunctionToolResult } from './extensions/quick-image-gen/lib/function-tool.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const marked = row => row?.extra?.generation_tool_turn === true;
const batch = row => row?.extra?.tool_invocations !== undefined;
const image = row => row?.extra?.inline_image && row.extra.media?.[0]?.source === 'generated';

export function toolFailure(row) {
    const calls = row?.extra?.tool_invocations;
    if (!row?.is_system || !row.extra?.isSmallSys || !Array.isArray(calls)) return null;
    for (const call of calls) {
        if (call?.error) return 'error';
        if (call?.name !== QIG_FUNCTION_TOOL_NAME) continue;
        if (call.result === QIG_FUNCTION_TOOL_CANCELLED) return 'cancelled';
        if (call.result === 'The user chose not to generate the picture. Continue the reply without it.') return 'declined';
        if (String(call.result).startsWith('The picture could not be generated')) return 'error';
    }
    return null;
}

function complete(row) {
    const extra = row?.extra;
    return row?.is_user === false && typeof row.mes === 'string' && extra && !extra.generation_outcome
        && !extra.reasoning_unclosed && !extra.reasoning_continuation_empty && !extra.interrupted
        && !extra.structured_prefill?.pending && !extra.draft
        && !['length', 'max_tokens', 'max_output_tokens', 'error', 'cancelled', 'interrupted'].includes(extra.generation_finish_reason);
}

function generated(row) {
    return complete(row) && !row.is_system && !batch(row) && !image(row) && !row.extra.isSmallSys
        && row.gen_started && row.gen_finished && text(row.name) && text(row.extra.model) && text(row.extra.api);
}

// A manual QIG message has exactly the same shape. Only accept a contiguous
// ordered set whose count and stored titles reproduce each tool result.
function matchesBatch(row, images, ids) {
    const calls = row?.extra?.tool_invocations;
    if (!complete(row) || !row.is_system || !row.extra.isSmallSys || !text(row.mes)
        || row.extra.files?.length || row.extra.media?.length || row.extra.file || row.extra.image
        || !Array.isArray(calls) || !calls.length || toolFailure(row)) return false;
    let offset = 0;
    for (const call of calls) {
        if (!text(call?.id) || ids.has(call.id) || !text(call.name) || typeof call.parameters !== 'string'
            || typeof call.result !== 'string' || call.error !== false) return false;
        ids.add(call.id);
        if (call.name !== QIG_FUNCTION_TOOL_NAME) continue;
        const count = Number(/^(\d+) pictures are /.exec(call.result)?.[1] ?? 1);
        if (!count || count > images.length - offset) return false;
        const prompt = images[offset].extra.media[0].title;
        if (!text(prompt) || qigFunctionToolResult({ count, prompt }) !== call.result) return false;
        for (let i = 0; i < count; i++) {
            if (images[offset++].extra.media[0].title !== prompt) return false;
        }
    }
    return offset === images.length;
}

function readTurn(records, first, last) {
    const ids = new Set();
    const assistants = [], tools = [], pictures = [];
    let index = first;
    do {
        if (marked(records[index])) {
            const opener = records[index++];
            if (!generated(opener) || (!text(opener.mes) && !text(opener.extra.reasoning))) return null;
            assistants.push(opener);
        }
        const images = [];
        while (index <= last && image(records[index])) {
            const row = records[index++];
            const media = row.extra.media;
            if (!complete(row) || batch(row) || marked(row) || row.extra.isSmallSys || !Array.isArray(media)
                || media.length !== 1 || media[0].type !== 'image' || !text(media[0].url)) return null;
            images.push(row);
            pictures.push(row);
        }
        if (index >= last || !matchesBatch(records[index], images, ids)) return null;
        tools.push(records[index++]);
    } while (index <= last && (marked(records[index]) || image(records[index]) || batch(records[index])));

    const final = records[index], next = records[index + 1];
    if (index > last || !generated(final) || !text(final.mes) || marked(final) || batch(next) || image(next)) return null;
    assistants.push(final);
    if (assistants.some(row => row.name !== final.name || row.original_avatar !== final.original_avatar || row.extra.gen_id !== final.extra.gen_id)
        || pictures.some(row => row.name !== final.name)
        || [...assistants, ...tools].some(row => row.extra.api !== final.extra.api || row.extra.model !== final.extra.model)) return null;

    return { first, last: index, steps: ids.size + assistants.filter(row => text(row.extra.reasoning)).length };
}

/** Only enter a turn at a proven boundary. A clipped or rejected round must never restart at its next batch. */
export function findToolReplyGroups(records, first = 0, last = records.length - 1) {
    const groups = [];
    for (let i = first; i <= last; i++) {
        const previous = records[i - 1], row = records[i];
        if (!previous?.is_user && !(marked(row) && !marked(previous) && !batch(previous) && !image(previous) && !generated(previous))) continue;
        if (!marked(row) && !batch(row) && !image(row)) continue;
        const group = readTurn(records, i, last);
        if (group) {
            groups.push(group);
            i = group.last;
        }
    }
    return groups;
}
