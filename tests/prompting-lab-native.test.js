import { expect, jest, test } from '@jest/globals';

const actual = await import('../public/scripts/labs-client.js');
let client;
jest.unstable_mockModule('../public/scripts/labs-client.js', () => ({ ...actual, getLabClient: async () => client }));
const { runPromptingLab } = await import('../public/scripts/extensions/third-party/Neconyan-Prompting-Lab/src/native.js');

const slot = 'neconyan-labs:alice:prompting:transfer:import';
const offline = () => new TypeError('Failed to fetch');
const answer = (status, code = null) => Object.assign(new Error(`answered ${status}`), { status, code });
const importFile = text => runPromptingLab('transfer', { operation: 'import', text });

/** A real Labs client whose jobs end in the given states, in order. `faults` fail the next requests. */
function server(...endings) {
    const entries = new Map(), records = new Map(), sent = [], faults = [];
    let count = 0;
    const request = async (url, options) => {
        const body = url.endsWith('/submit') && JSON.parse(options.body);
        if (body) sent.push(body);
        if (faults.length) throw faults.shift();
        if (!body) return records.get(url.split('/').pop());
        const record = { key: body.key, kind: body.kind, state: 'accepted', jobId: body.key };
        records.set(body.key, record);
        return { record };
    };
    const observeJob = (key, options) => queueMicrotask(async () => {
        const state = endings.shift() ?? 'completed';
        if (state === 'completed') records.set(key, { ...records.get(key), state, result: { from: key } });
        await options.onSnapshot({ state });
        options.onDone({ state, error: { message: 'That file is not readable as JSON' } });
    });
    client = actual.createLabClient({ request, observeJob, account: 'alice', uuid: () => `request-${++count}`, storage: {
        getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key),
    } });
    const keep = state => {
        entries.set(slot, JSON.stringify({ key: 'earlier' }));
        records.set('earlier', { key: 'earlier', kind: 'prompting.transfer', state, jobId: 'earlier' });
    };
    const keys = () => sent.map(body => body.key), texts = () => sent.map(body => body.text);
    return { entries, sent, faults, keep, keys, texts };
}

test('after a damaged suite file, the next chosen file is the one sent', async () => {
    const f = server('failed');
    await expect(importFile('damaged')).rejects.toThrow('not readable');
    await expect(importFile('good')).resolves.toEqual({ from: 'request-2' });
    expect(f.texts()).toEqual(['damaged', 'good']);
});

test('an unanswered request is repeated for the same file and replaced by another', async () => {
    const f = server();
    f.faults.push(offline(), offline());
    await expect(importFile('first')).rejects.toThrow('Failed to fetch');
    await expect(importFile('first')).rejects.toThrow('Failed to fetch');
    await expect(importFile('second')).resolves.toEqual({ from: 'request-2' });
    expect(f.keys()).toEqual(['request-1', 'request-1', 'request-2']);
    expect(f.texts()).toEqual(['first', 'first', 'second']);
    expect(f.entries.size).toBe(0);
});

// [what is kept, how its job ends now, the answer to reading it]
test.each([['accepted', 'failed'], ['refused'], ['accepted', 'completed', answer(404)],
    ['accepted', 'completed', answer(409, 'LAB_WORK_CHANGED')]])('kept import case %# gives way to the new file', async (state, ending = 'completed', fault) => {
    const f = server(ending);
    f.keep(state);
    if (fault) f.faults.push(fault);
    await expect(importFile('good')).resolves.toEqual({ from: 'request-1' });
    expect(f.texts()).toEqual(['good']);
});

test.each([offline(), answer(503), answer(409, 'ROLEPLAY_BUSY')])('a kept import that cannot be read just now stays kept (%s)', async fault => {
    const f = server();
    f.keep('accepted');
    f.faults.push(fault);
    await expect(importFile('good')).rejects.toBe(fault);
    expect(f.entries.get(slot)).toBe(JSON.stringify({ key: 'earlier' }));
    expect(f.sent).toEqual([]);
});

test('a resent file the server ties to an earlier account state gets a new key next time', async () => {
    const f = server();
    f.faults.push(offline(), answer(409, 'LAB_WORK_CHANGED'));
    await expect(importFile('same')).rejects.toThrow('Failed to fetch');
    await expect(importFile('same')).rejects.toThrow('answered 409');
    await expect(importFile('same')).resolves.toEqual({ from: 'request-2' });
    expect(f.keys()).toEqual(['request-1', 'request-1', 'request-2']);
});

test.each(['requests', 'suite', 'scene'])('paid %s work keeps its earlier request and is not sent again', async kind => {
    const f = server('interrupted', 'interrupted');
    const run = prompt => runPromptingLab(kind, { operation: 'compare', prompt });
    f.faults.push(offline());
    await expect(run('first')).rejects.toThrow('Failed to fetch');
    await expect(run('second')).rejects.toMatchObject({ jobState: 'interrupted' });
    await expect(run('third')).rejects.toMatchObject({ jobState: 'interrupted' });
    expect(f.sent.map(body => [body.key, body.prompt])).toEqual([['request-1', 'first'], ['request-1', 'first']]);
});
