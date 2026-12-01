/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';

let account = 'owner';
let sequence = 0;
const fetchMock = jest.fn();
globalThis.fetch = fetchMock;
jest.unstable_mockModule('../public/script.js', () => ({ getRequestHeaders: () => ({}) }));
jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => account }));
const { readBucket, sendReply, generateImage } = await import('../public/scripts/scratchpad/api.js');

function request() {
    return { submissionKey: `first-${++sequence}`, source: { kind: 'roleplay', key: `source-${sequence}` }, sessionId: 'session', text: 'A question.', context: 'Original context.' };
}

function receipt(body) {
    return { job: { id: 'saved-job' }, bucket: { source: body.source } };
}

beforeEach(() => {
    account = 'owner';
    fetchMock.mockReset();
});

test.each(['network', 'server', 'unreadable'])('a lost %s acceptance retries the original request rather than paying for another reply', async failure => {    const body = request();
    fetchMock.mockImplementationOnce(async () => {
        if (failure === 'network') throw new Error('Connection lost after acceptance');
        return new Response(failure === 'server' ? '{}' : 'unreadable', { status: failure === 'server' ? 502 : 200 });
    });
    await expect(sendReply(body)).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(Response.json(receipt(body)));
    await expect(sendReply({ ...body, submissionKey: 'new-key', context: 'Changed since the lost response.' })).resolves.toEqual(receipt(body));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(body);
});

test('a definite refusal allows corrected settings and a new submission', async () => {
    const body = request();
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Choose a profile.' }, { status: 400 }));
    await expect(sendReply(body)).rejects.toThrow('Choose a profile');
    const corrected = { ...body, submissionKey: 'corrected', chatProfileId: 'chosen' };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(body)));
    await sendReply(corrected);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(corrected);
});

test.each([sendReply, generateImage])('a definitive Scratchpad failure frees the submission key', async submit => {
    const body = { ...request(), messageId: 'reply', index: 0 };
    fetchMock.mockResolvedValueOnce(Response.json({ code: 'SCRATCHPAD_DAMAGED', message: 'Saved file kept.' }, { status: 500 }));
    await expect(submit(body)).rejects.toThrow('Saved file kept.');
    const next = { ...body, submissionKey: 'new-after-repair' };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(next)));
    await submit(next);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(next);
});

test('an unresolved request is not reused for a different account', async () => {
    const body = request();
    fetchMock.mockRejectedValueOnce(new Error('Offline'));
    await expect(sendReply(body)).rejects.toThrow();
    account = 'other';
    const other = { ...body, submissionKey: 'other-account' };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(body)));
    await sendReply(other);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(other);
    expect(fetchMock.mock.calls[1][1].headers['X-Neconyan-Account']).toBe('other');
});

test('an uncertain send keeps its files but does not replace a later selection', async () => {
    const first = { ...request(), attachments: [{ name: 'notes.txt', kind: 'text', size: 3, text: 'old' }] };
    fetchMock.mockRejectedValueOnce(new Error('Offline'));
    await expect(sendReply(first)).rejects.toThrow();
    const next = { ...first, submissionKey: 'different-files', attachments: [{ ...first.attachments[0], text: 'new' }] };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(next)));
    await sendReply(next);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(next);
    fetchMock.mockResolvedValueOnce(Response.json(receipt(first)));
    await sendReply({ ...first, submissionKey: 'retry-files', context: 'changed' });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual(first);
});

test('an uncertain empty Send retries its original user message, not a different unanswered one', async () => {
    const first = { ...request(), text: '', replyTo: 'first-question' };
    fetchMock.mockRejectedValueOnce(new Error('Offline'));
    await expect(sendReply(first)).rejects.toThrow();
    const next = { ...first, submissionKey: 'next-question', replyTo: 'next-question' };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(next)));
    await sendReply(next);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(next);
    fetchMock.mockResolvedValueOnce(Response.json(receipt(first)));
    await sendReply({ ...first, submissionKey: 'retry-question', context: 'changed' });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual(first);
});

test.each([
    ['rehearsal', { rehearsal: true }],
    ['discussion', { discuss: true }],
    ['General context', { source: { kind: 'general', key: 'general', personaId: 'Other.png' } }],
])('an uncertain Send is not reused for a different %s', async (_kind, change) => {
    const first = { ...request(), ...(change.source ? { source: { ...change.source, personaId: 'First.png' } } : {}) };
    fetchMock.mockRejectedValueOnce(new Error('Offline'));
    await expect(sendReply(first)).rejects.toThrow();
    const next = { ...first, ...change, submissionKey: 'different-send' };
    fetchMock.mockResolvedValueOnce(Response.json(receipt(next)));
    await sendReply(next);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(next);
    fetchMock.mockResolvedValueOnce(Response.json(receipt(first)));
    await sendReply({ ...first, submissionKey: 'retry-send', context: 'Updated context text.' });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual(first);
});

test.each(['network', 'server', 'unreadable'])('a lost image %s acceptance retains its exact original submission and acknowledgement', async failure => {
    const body = { submissionKey: `image-${++sequence}`, source: { kind: 'general', key: 'general', avatar: 'Nova.png' },
        sessionId: `session-${sequence}`, messageId: 'reply', index: 0, acknowledgement: { settingsRevision: 7 } };
    fetchMock.mockImplementationOnce(async () => {
        if (failure === 'network') throw new Error('Image acceptance lost');
        return new Response(failure === 'server' ? '{}' : 'bad-json', { status: failure === 'server' ? 502 : 200 });
    });
    await expect(generateImage(body)).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(Response.json(receipt(body)));
    await expect(generateImage({ ...body, submissionKey: 'replacement', acknowledgement: { settingsRevision: 9 } })).resolves.toEqual(receipt(body));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(body);
});

test('request failures keep their status, payload reason and network wording', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 418 }));
    await expect(readBucket({ kind: 'roleplay', key: 'chat' })).rejects.toThrow('Scratchpad request failed (418).');
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Saved file kept.' }, { status: 409 }));
    await expect(readBucket({ kind: 'roleplay', key: 'chat' })).rejects.toThrow('Saved file kept.');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(readBucket({ kind: 'roleplay', key: 'chat' })).rejects.toThrow('Scratchpad could not reach the server. Check your connection and try again.');
});
