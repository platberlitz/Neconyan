/* global globalThis */
import { beforeEach, expect, jest, test } from '@jest/globals';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import { createLabClient } from '../public/scripts/labs-client.js';
import { storyProviderDestination } from '../public/scripts/chat-request-controls.js';

let client;
const originalSource = { instanceId: 'saved-chat', rawHash: 'original', revision: 4 };
let source;
const flushMetadata = jest.fn();
jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ flushDebouncedMetadataSave: flushMetadata }));
jest.unstable_mockModule('../public/scripts/roleplay-save-chain.js', () => ({ confirmedRoleplayChat: () => source }));
jest.unstable_mockModule('../public/scripts/neconyan-conversation/roleplay-workflows.js', () => ({ capturePagePrompts: async () => [] }));
jest.unstable_mockModule('../public/scripts/operations-client.js', () => ({ getOperationClient: async () => client }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ uuidv4: randomUUID }));
jest.unstable_mockModule('../public/lib.js', () => ({ sha256: text => createHash('sha256').update(text).digest('hex') }));
const { runStoryRewrite } = await import('../public/scripts/story-rewrite-operation.js');
const { rewriteControlEvidence } = await import('../public/scripts/story-rewrite-evidence.js');
beforeEach(() => {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
    source = originalSource;
    flushMetadata.mockReset();
});

function fixture() {
    const local = new Map(), records = new Map(), submissions = [];
    let lost = false, beforePost;
    const request = jest.fn(async (url, options) => {
        if (!url.endsWith('/submit')) {
            const result = records.get(url.split('/').at(-1));
            if (!result) throw Object.assign(new Error('Missing record'), { status: 404 });
            return result;
        }
        beforePost?.();
        options.beforeSend?.();
        const body = JSON.parse(options.body);
        submissions.push(body);
        const record = { kind: body.kind, key: body.key, state: 'completed', result: { text: body.prompt } };
        records.set(body.key, record);
        if (lost) { lost = false; throw new Error('Acceptance response lost'); }
        return { record };
    });
    client = createLabClient({ account: 'writer', request, storage: { getItem: k => local.get(k), setItem: (k,v) => local.set(k,v), removeItem: k => local.delete(k) } });
    const scopes = [];
    const rewrite = (prompt, options = {}) => runStoryRewrite({ locator: { group: false, avatar: 'card.png', chat: 'Story' },
        storyRewrite: { owner: 'writer', epoch: 2, profileId: 'selected', controls: 'controls', target: { index: 4, selected: 'brass' } },
        maxTokens: 150, prompt, prompts: {}, validate: () => {}, acknowledge: async () => ({ account: 'writer', settingsRevision: 3 }),
        runAcknowledged: (host, kind, input, opts) => { scopes.push(opts.scope); return host.run(kind, input, opts); }, ...options });
    return { local, records, request, submissions, scopes, rewrite, lose: () => { lost = true; }, beforePost: hook => { beforePost = hook; } };
}

test('a pending metadata save must finish before source capture and cannot bless a concurrent selection edit', async () => {
    const f = fixture();
    const next = { ...originalSource, rawHash: 'updated metadata', revision: originalSource.revision + 1 };
    flushMetadata.mockImplementationOnce(async () => { source = next; return true; });
    await expect(f.rewrite('First selection')).resolves.toBe('First selection');
    expect(f.submissions[0].storyRewrite.source).toEqual(next);

    let changed = false;
    flushMetadata.mockImplementationOnce(async () => { changed = true; return true; });
    await expect(f.rewrite('Edited', { validate: () => { if (changed) throw new Error('Selection changed'); } })).rejects.toThrow('Selection changed');
    flushMetadata.mockResolvedValueOnce(false);
    await expect(f.rewrite('Failed save')).rejects.toThrow('Save this solo chat');
    expect(f.submissions).toHaveLength(1);
});

test('a lost acknowledgement followed by a metadata save holds the original job', async () => {
    const f = fixture();
    f.lose();
    await expect(f.rewrite('Same selection')).rejects.toThrow('Acceptance response lost');
    const [originalEntry] = [...f.local];
    flushMetadata.mockImplementationOnce(async () => {
        source = { ...originalSource, rawHash: 'metadata', revision: originalSource.revision + 1 };
        return true;
    });
    await expect(f.rewrite('Same selection')).rejects.toThrow('Review the earlier rewrite in Jobs');
    expect([...f.local]).toEqual([originalEntry]);
    expect(f.submissions).toHaveLength(1);
});

test('lost acceptance is recovered by exact key without a second submit and an accepted key from another scope is refused', async () => {
    const f = fixture();
    f.lose();
    await expect(f.rewrite('First selection')).rejects.toThrow('Acceptance response lost');
    await expect(f.rewrite('First selection')).resolves.toBe('First selection');
    await expect(f.rewrite('Second selection')).resolves.toBe('Second selection');
    const storageKey = 'neconyan-labs:writer:' + f.scopes.at(-1);
    for (const key of ['', 'fabricated', f.submissions[0].key]) {
        f.local.set(storageKey, JSON.stringify({ key }));
        const previous = f.request.mock.calls.length;
        await expect(f.rewrite('Second selection')).rejects.toThrow('Review the earlier rewrite in Jobs');
        expect(f.request).toHaveBeenCalledTimes(previous);
    }
    expect(f.submissions.map(item => item.prompt)).toEqual(['First selection', 'Second selection']);
});

test('a retained provisional body is verified and Stop or a stale source immediately before transport submits nothing', async () => {
    const f = fixture();
    const stop = new AbortController();
    f.beforePost(() => stop.abort('user-stop'));
    await expect(f.rewrite('Original', { signal: stop.signal })).rejects.toBe('user-stop');
    const [key, json] = [...f.local][0];
    const retained = JSON.parse(json);
    retained.body.prompt = 'Wrong selection';
    f.local.set(key, JSON.stringify(retained));
    await expect(f.rewrite('Original')).rejects.toThrow('different selection');
    const g = fixture();
    let changed = false;
    g.beforePost(() => { changed = true; });
    await expect(g.rewrite('Phrase', { validate: () => { if (changed) throw new Error('Stale source'); } })).rejects.toThrow('Stale source');
    expect([...f.submissions, ...g.submissions]).toEqual([]);
});

test('ordinary HTTP produces the same opaque digest and routing query parameters are distinct', async () => {
    const profile = { id: 'solo', api: 'custom', 'api-url': 'https://example.test/v1?version=2&api_key=private' };
    const secure = await rewriteControlEvidence(profile, { temperature: 0 }, null);
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    expect(await rewriteControlEvidence(profile, { temperature: 0 }, null)).toBe(secure);
    expect(await rewriteControlEvidence({ ...profile, 'api-url': 'https://example.test/v1?version=3&api_key=private' }, { temperature: 0 }, null)).not.toBe(secure);
    expect(await rewriteControlEvidence({ ...profile, 'api-url': 'https://example.test/v1?version=2&api_key=rotated' }, { temperature: 0 }, null)).toBe(secure);
    expect(secure).toMatch(/^[a-f0-9]{64}$/u);
});

test.each([
    ['azure_openai', 'azure_base_url'], ['azure_openai', 'azure_deployment_name'], ['azure_openai', 'azure_api_version'],
    ['vertexai', 'vertexai_region'], ['vertexai', 'vertexai_express_project_id'], ['workers_ai', 'workers_ai_account_id'],
    ['openrouter', 'openrouter_providers'], ['nanogpt', 'nanogpt_allowed_providers'], ['zai', 'zai_endpoint'],
    ['minimax', 'minimax_endpoint'], ['siliconflow', 'siliconflow_endpoint'], ['linkapi', 'linkapi_endpoint'],
    ['custom', 'custom_url'], ['custom', 'custom_include_body'], ['claude', 'reverse_proxy'],
])('Follow active distinguishes a %s destination switch via %s with an unchanged model', (source, field) => {
    const selection = { api: 'openai', source, model: 'same' };
    const signature = settings => JSON.stringify(storyProviderDestination(selection, settings));
    expect(signature({ [field]: 'first' })).not.toBe(signature({ [field]: 'second' }));
    expect(signature({ [field]: 'first', proxy_password: 'rotated', unrelated: 'changed' })).toBe(signature({ [field]: 'first' }));
});
