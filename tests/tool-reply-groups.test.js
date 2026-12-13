import { describe, expect, test } from '@jest/globals';
import { findToolReplyGroups, toolFailure } from '../public/scripts/tool-reply-groups.js';
import { QIG_FUNCTION_TOOL_CANCELLED, qigFunctionToolResult } from '../public/scripts/extensions/quick-image-gen/lib/function-tool.js';

const user = { is_user: true, mes: 'Please show me.' };
const provider = { api: 'custom', model: 'harbour' };
const final = { is_user: false, name: 'Nova', mes: 'Here.', gen_started: 1, gen_finished: 2, extra: { ...provider, reasoning: 'Done' } };
const opener = { ...final, mes: 'One moment.', extra: { ...provider, generation_tool_turn: true, reasoning: 'Draw' } };
const image = { name: 'Nova', is_user: false, is_system: false, mes: 'Generated image',
    extra: { inline_image: true, media: [{ type: 'image', source: 'generated', title: 'Sketch', url: '/user/images/example.png' }] } };
const call = { id: 'a', name: 'lookup', parameters: '{}', result: 'yes', error: false };
const picture = { ...call, id: 'picture', name: 'generate_image', result: qigFunctionToolResult({ prompt: 'Sketch' }) };
const batch = (...calls) => ({ is_user: false, is_system: true, mes: '<details>...</details>', extra: { ...provider, isSmallSys: true, tool_invocations: calls } });
const tools = batch(call);
const pictures = batch(picture);
const extra = (record, fields) => ({ ...record, extra: { ...record.extra, ...fields } });

function freeze(input) {
    if (input && typeof input === 'object') {
        Object.freeze(input);
        Object.values(input).forEach(freeze);
    }
    return input;
}

describe('complete browser Roleplay tool replies', () => {
    test.each([
        ['image', [opener, image, pictures, final], 3],
        ['hidden image with an edited caption', [opener, { ...image, is_system: true, mes: 'The pier.' }, pictures, final], 3],
        ['omitted opener', [image, pictures, final], 2],
        ['one call, no thoughts', [tools, extra(final, { reasoning: ' ' })], 1],
        ['only reasoning before a call', [{ ...opener, mes: '' }, tools, final], 3],
        ['two images, one call', [opener, image, image, batch({ ...picture, result: qigFunctionToolResult({ prompt: 'Sketch', count: 2 }) }), final], 3],
        ['two rounds and a multi-call batch', [opener, tools, batch({ ...call, id: 'b' }, { ...call, id: 'c' }), final], 5],
        ['two marked rounds', [opener, tools, opener, image, pictures, final], 5],
    ])('%s', (_, records, steps) => {
        const chat = freeze([user, ...records]);
        expect(findToolReplyGroups(chat, 1, records.length)).toEqual([{ first: 1, last: records.length, steps }]);
        expect(findToolReplyGroups(chat, 2, records.length)).toEqual([]);
        expect(findToolReplyGroups(chat, 0, records.length - 1)).toEqual([]);
    });

    test('independent mounted groups keep their original indices', () => {
        const chat = freeze([user, tools, final, user, opener, tools, final]);
        expect(findToolReplyGroups(chat, 0, 6)).toEqual([{ first: 1, last: 2, steps: 2 }, { first: 4, last: 6, steps: 3 }]);
        expect(findToolReplyGroups(chat, 2, 6)).toEqual([{ first: 4, last: 6, steps: 3 }]);
    });

    test.each([
        ['unmarked generated middle', [opener, tools, final, tools, final]],
        ['cut at tool', [opener, tools]],
        ['unmarked assistant before batch', [final, tools, final]],
        ['intervening narration', [opener, { mes: 'Aside', is_system: true }, tools, final]],
        ['different speaker', [opener, tools, { ...final, name: 'Miso' }]],
        ['different avatar', [{ ...opener, original_avatar: 'a.png' }, tools, { ...final, original_avatar: 'b.png' }]],
        ['different group generation', [extra(opener, { gen_id: 5 }), tools, extra(final, { gen_id: 6 })]],
        ['different model', [opener, extra(tools, { model: 'other' }), final]],
        ['wrong provider', [opener, tools, extra(final, { api: 'other' })]],
        ['non-generated final', [opener, tools, { ...final, gen_started: undefined }]],
        ['empty follow-up', [opener, tools, { ...final, mes: ' ' }]],
        ['missing follow-up', [opener, tools, opener]],
        ['user reply', [opener, tools, user]],
        ['malformed row', [opener, batch(), final]],
        ['invalid call', [opener, batch(null), final]],
        ['attached file', [opener, extra(tools, { files: [{ name: 'notes' }] }), final]],
        ['attached media', [opener, extra(tools, { media: [{ type: 'image' }] }), final]],
        ['user batch', [opener, { ...tools, is_user: true }, final]],
        ['duplicate id', [opener, batch(call, call), final]],
        ['errored call', [opener, batch({ ...call, error: true }), final]],
        ['cancelled image', [opener, batch({ ...picture, result: QIG_FUNCTION_TOOL_CANCELLED }), final]],
        ['missing image', [opener, pictures, final]],
        ['unexpected image', [opener, image, tools, final]],
        ['extra image', [opener, image, image, pictures, final]],
        ['other speaker image', [opener, { ...image, name: 'Miso' }, pictures, final]],
        ['manual substitution or wildcard', [opener, image, batch({ ...picture, result: qigFunctionToolResult({ prompt: 'Other' }) }), final]],
        ['length stop', [opener, tools, extra(final, { generation_finish_reason: 'length' })]],
        ['open reasoning', [opener, tools, extra(final, { reasoning_unclosed: true })]],
        ...['blocked', 'error', 'truncated'].map(status => [status, [opener, tools, extra(final, { generation_outcome: { version: 1, status } })]]),
    ])('rejects %s even in a clipped window', (_, records) => {
        const chat = freeze([user, ...records]);
        for (let first = 0; first < chat.length; first++) {
            for (let last = first; last < chat.length; last++) expect(findToolReplyGroups(chat, first, last)).toEqual([]);
        }
    });

    test('string-valued declines and cancellations are not successes', () => {
        expect(toolFailure(batch({ ...picture, result: 'The user chose not to generate the picture. Continue the reply without it.' }))).toBe('declined');
        expect(toolFailure(batch({ ...picture, result: QIG_FUNCTION_TOOL_CANCELLED }))).toBe('cancelled');
        expect(toolFailure(batch({ ...call, error: true }))).toBe('error');
    });
});
