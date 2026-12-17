/* eslint playwright/expect-expect: off -- Node assertions exercise the server Pawthfinder card view. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { roleplayHash } = await import('../src/roleplay-store.js');
const { captureRoleplayWorldInfo } = await import('../src/generation/world-info.js');
const { runRoleplayReplyJob } = await import('../src/generation/roleplay-execution.js');
const { captureChatProfile } = await import('../src/generation/profiles.js');
const { admitRoleplayJob } = await import('../src/roleplay-jobs.js');
const { readArtifact, providerStep } = await import('../src/jobs/artifacts.js');
const { getJob, releaseJob } = await import('../src/jobs/store.js');
const { pathfinderTreeForBook, pathfinderTreeViewForBook } = await import('../src/generation/pathfinder-retrieval.js');
const { applyPathfinderBookAction, searchPathfinderBook } = await import('../src/generation/pathfinder-book-actions.js');
const { capturePathfinderToolRequest, admitPathfinderToolJob, runPathfinderToolJob } = await import('../src/generation/pathfinder-tool-jobs.js');
const { pathfinderCardScopeFromSettings, pathfinderCardScopeFromSnapshot } = await import('../src/generation/world-info-pathfinder.js');

// Speaking card: Nova.png, tagged 'tag-a'. Entries 13, 14 and 15 are hidden from it.
const ENTRIES = () => ({
    12: { uid: 12, comment: 'Location: Observatory', key: ['telescope'], content: 'The telescope is broken.' },
    13: { uid: 13, comment: 'Faction: Hidden Guild', key: ['guild'], content: 'Only another card knows the guild.',
        characterFilter: { names: ['Other Card'], tags: [], isExclude: false } },
    14: { uid: 14, comment: 'Rule: Excluded Magic', key: ['magic'], content: 'Nova already covers this magic.' },
    15: { uid: 15, comment: 'Location: Forbidden Wing', key: ['wing'], content: 'Nova must not see the wing.',
        characterFilter: { names: ['Nova'], tags: [], isExclude: true } },
    16: { uid: 16, comment: 'Room: Tagged Study', key: ['study'], content: 'Tagged cards see the study.',
        characterFilter: { names: [], tags: ['tag-a'], isExclude: false } },
});
const HIDDEN_TEXT = ['Hidden Guild', 'Excluded Magic', 'Forbidden Wing', 'another card knows', 'covers this magic', 'must not see'];
const EXCLUSIONS = { version: 1, cards: [
    { avatar: 'Nova.png', entries: [{ book: 'Manual', uid: '14', title: 'Rule: Excluded Magic' }] },
    { avatar: 'Other.png', entries: [{ book: 'Manual', uid: '12', title: 'Location: Observatory' }] },
] };
const ACCOUNT_SETTINGS = (extra = {}) => ({
    tag_map: { 'Nova.png': ['tag-a'] },
    world_info_settings: { world_info: { globalSelect: [], cardEntryExclusions: EXCLUSIONS }, world_info_budget: 200 },
    ...extra,
});
const novaScope = () => pathfinderCardScopeFromSettings(ACCOUNT_SETTINGS(), 'Nova.png');

function assertNoHiddenText(text) {
    for (const hidden of HIDDEN_TEXT) assert.equal(String(text).includes(hidden), false, `"${hidden}" leaked`);
}

function prepareWorld(t, agentSettings = {}) {
    const f = fixture(t);
    f.records[1].extra = {};
    fs.writeFileSync(f.filename, f.records.map(record => JSON.stringify(record)).join('\n'));
    const directories = f.scope.directories;
    directories.worlds = path.join(directories.root, 'worlds');
    directories.inChatAgents = path.join(directories.root, 'InChatAgents');
    fs.mkdirSync(directories.worlds);
    fs.mkdirSync(directories.inChatAgents);
    const bookFile = path.join(directories.worlds, 'Manual.json');
    fs.writeFileSync(bookFile, JSON.stringify({ entries: ENTRIES(), originalData: { entries: [], extensions: {} }, originalDataUidMap: {} }));
    fs.writeFileSync(path.join(directories.inChatAgents, 'pathfinder.json'), JSON.stringify({ id: 'pathfinder', category: 'tool',
        name: 'Pathfinder', enabled: true, sourceTemplateId: 'tpl-pathfinder', settings: { enabledLorebooks: ['Manual'],
            includeContextualLorebooks: false, ...agentSettings } }));
    return { f, directories, bookFile, account: { accountId: f.scope.accountId, dataEpoch: f.scope.dataEpoch } };
}

test('the server card view keeps deterministic IDs, prunes hidden-only waypoints and never edits the book', () => {
    const book = { entries: ENTRIES() };
    const before = structuredClone(book);
    const hash = roleplayHash(book);
    const canonical = pathfinderTreeForBook('Manual', book, hash);
    const view = pathfinderTreeViewForBook('Manual', book, hash, novaScope());
    assert.deepEqual(book, before);
    assert.deepEqual(canonical.children.map(node => node.name).sort(), ['Characters', 'Locations', 'World Rules']);
    assert.deepEqual(view.children.map(node => node.name), ['Locations']);
    assert.equal(view.children[0].id, canonical.children.find(node => node.name === 'Locations').id);
    assert.deepEqual(view.children[0].entries, [12, 16]);
    assert.deepEqual(canonical.children.find(node => node.name === 'Locations').entries, [12, 15, 16]);
    assert.deepEqual(pathfinderTreeViewForBook('Manual', book, hash, null), canonical);
});

test('server search and book actions treat a hidden entry exactly like an unknown one', () => {
    const book = { entries: ENTRIES() };
    const hash = roleplayHash(book);
    const scope = novaScope();
    const root = searchPathfinderBook('Manual', book, hash, '', scope);
    assert.deepEqual(root.children.map(child => [child.name, child.count]), [['Locations', 2]]);
    assertNoHiddenText(JSON.stringify(root));
    const canonical = pathfinderTreeForBook('Manual', book, hash);
    const hiddenNode = canonical.children.find(node => node.name === 'Characters').id;
    const failure = run => { try { run(); } catch (error) { return { code: error.code, message: error.message }; } assert.fail('expected a refusal'); };
    assert.deepEqual(failure(() => searchPathfinderBook('Manual', book, hash, hiddenNode, scope)),
        failure(() => searchPathfinderBook('Manual', book, hash, 'node_00000000000000000000', scope)));
    const locations = searchPathfinderBook('Manual', book, hash, root.children[0].id, scope);
    assert.deepEqual(locations.entries.map(entry => entry.uid), [12, 16]);
    assertNoHiddenText(JSON.stringify(locations));

    const act = (tool, args) => () => applyPathfinderBookAction(book, { bookName: 'Manual', tool, args, callId: 'call', sourceHash: hash, scope });
    const unknown = failure(act('pathfinder_update', { uid: 99, title: 'Changed' }));
    assert.equal(unknown.code, 'PATHFINDER_TOOL_INVALID');
    for (const uid of [13, 14, 15]) {
        assert.deepEqual(failure(act('pathfinder_update', { uid, title: 'Changed' })), unknown);
        assert.deepEqual(failure(act('pathfinder_forget', { uid, hard_delete: true })), unknown);
        assert.deepEqual(failure(act('pathfinder_reorganize', { uid, target_node_id: root.nodeId })), unknown);
        assert.deepEqual(failure(act('pathfinder_merge_split', { action: 'merge', uid1: 12, uid2: uid })), unknown);
        assert.deepEqual(failure(act('pathfinder_merge_split', { action: 'split', uid, content1: 'A', content2: 'B' })), unknown);
    }
    assert.equal(applyPathfinderBookAction(book, { bookName: 'Manual', tool: 'pathfinder_update', args: { uid: 16, title: 'Study' },
        callId: 'call', sourceHash: hash, scope }).book.entries[16].comment, 'Study');
    // Without a card (a user action) the same entry remains editable.
    assert.equal(applyPathfinderBookAction(book, { bookName: 'Manual', tool: 'pathfinder_update', args: { uid: 13, title: 'Guild' },
        callId: 'call', sourceHash: hash }).book.entries[13].comment, 'Guild');
    const duplicate = applyPathfinderBookAction(book, { bookName: 'Manual', tool: 'pathfinder_remember', callId: 'dup', sourceHash: hash, scope,
        settings: { dedupDetection: true, dedupThreshold: 0.85 }, args: { title: 'Copy', content: 'Only another card knows the guild.' } });
    assert.equal(duplicate.result.duplicate, undefined);
    assert.equal(duplicate.changed, true);
});

test('a dual card uses its own exclusions, and snapshot scope reads the captured policy', () => {
    const settings = ACCOUNT_SETTINGS({ tag_map: {} });
    settings.world_info_settings.world_info.cardEntryExclusions = { version: 1, cards: [
        { avatar: 'Kaveh & Alhaitham.png', entries: [{ book: 'Manual', uid: '12', title: 'Location: Observatory' }] },
        { avatar: 'Kaveh.png', entries: [{ book: 'Manual', uid: '16', title: 'Room: Tagged Study' }] },
    ] };
    const dual = pathfinderCardScopeFromSettings(settings, 'Kaveh & Alhaitham.png');
    assert.equal(dual.characterFile, 'Kaveh & Alhaitham');
    assert.deepEqual(dual.excludedEntries, [JSON.stringify(['Manual', '12'])]);
    const snapshot = pathfinderCardScopeFromSnapshot({ avatar: 'Nova.png', characterFile: 'Nova', global: { characterTags: ['tag-a'] },
        worldInfoPolicy: { excludedEntries: [JSON.stringify(['Manual', '14'])], natural: {} } });
    assert.deepEqual(snapshot.excludedEntries, novaScope().excludedEntries);
    assert.deepEqual(snapshot.tags, ['tag-a']);
    const legacy = pathfinderCardScopeFromSnapshot({ avatar: 'Nova.png', characterFile: 'Nova', global: {} });
    assert.deepEqual(legacy.excludedEntries, []);
});

function retrievalWorld(t, { pipelineEnabled }) {
    const world = prepareWorld(t, { sidecarEnabled: !pipelineEnabled, pipelineEnabled });
    const { f, account } = world;
    fs.writeFileSync(path.join(world.directories.root, 'settings.json'), JSON.stringify(ACCOUNT_SETTINGS({
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:18000/v1', function_calling: true },
        extension_settings: {
            inChatAgents: { globalSettings: { enabled: true, pathfinderEnabled: true } },
            connectionManager: { profiles: [{ id: 'main', name: 'Main', api: 'custom', model: 'fixture', 'api-url': 'http://127.0.0.1:18000/v1' }] },
        },
    })));
    const source = f.source();
    const worldInfo = captureRoleplayWorldInfo(f.scope, account, source, { avatar: 'Nova.png', maxContext: 4000, serverPrompt: true });
    const binding = { kind: 'profile', ...captureChatProfile(f.scope.directories, 'main') };
    const { jobId } = admitRoleplayJob(f.scope, account, { operationKey: 'pathfinder-card', effect: 'append', source,
        request: { binding, maxTokens: 32, characterName: 'Nova', worldInfo, serverPrompt: true, messages: [] } });
    releaseJob(f.scope.directories, jobId);
    const context = () => ({ job: getJob(f.scope.directories, jobId), directories: f.scope.directories,
        owner: f.scope.owner, signal: new AbortController().signal });
    const controls = { function_calling: true, prompts: [{ identifier: 'main', role: 'system', system_prompt: true, content: '' },
        { identifier: 'chatHistory', marker: true, system_prompt: true }], prompt_order: [{ character_id: 100001,
        order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }] };
    const requests = [];
    const run = answer => runRoleplayReplyJob(context(), { contextLimit: () => 4096,
        promptBackend: () => ({ backend: 'chat', active: controls, profile: { model: 'fixture' }, source: 'custom' }),
        generate: async ({ beforeDispatch }) => { beforeDispatch(); return { text: 'A safe answer.' }; },
        generatePathfinder: async ({ messages, beforeDispatch, onProviderStep, jobContext }) => {
            const step = messages[0].content.includes('relevance filter') ? 'filter' : messages[0].content.includes('predictive lorebook') ? 'candidate' : 'legacy';
            requests.push({ step, messages });
            onProviderStep(`provider:pathfinder-card:${step}`);
            return providerStep(jobContext, `pathfinder-card:${step}`, async () => { beforeDispatch(); return { text: answer(step, messages) }; });
        } });
    return { ...world, worldInfo, jobId, run, requests };
}

test('bound pipeline retrieval offers and injects only lore the speaking card can see', async t => {
    const world = retrievalWorld(t, { pipelineEnabled: true });
    assert.deepEqual(world.worldInfo.worldInfoPolicy.excludedEntries, [JSON.stringify(['Manual', '14'])]);
    const names = ['["Manual",12] Location: Observatory', '["Manual",13] Faction: Hidden Guild', '["Manual",14] Rule: Excluded Magic',
        '["Manual",15] Location: Forbidden Wing', '["Manual",16] Room: Tagged Study'];
    await world.run(step => JSON.stringify(step === 'candidate' ? { candidates: names } : { selected: names }));
    assert.deepEqual(world.requests.map(request => request.step), ['candidate', 'filter']);
    for (const request of world.requests) assertNoHiddenText(JSON.stringify(request.messages));
    assert.match(world.requests[0].messages[1].content, /Location: Observatory/);
    assert.match(world.requests[0].messages[1].content, /Room: Tagged Study/);
    const saved = readArtifact(world.directories, world.jobId, 'roleplay-pathfinder');
    assert.deepEqual(saved.selected, [['Manual', 12], ['Manual', 16]]);
    assertNoHiddenText(saved.prompt.content);
});

test('bound legacy retrieval lists only the card view of the waypoint map', async t => {
    const world = retrievalWorld(t, { pipelineEnabled: false });
    await world.run((_step, messages) => [...messages[1].content.matchAll(/node_[a-f0-9]{20}/g)].map(match => match[0]).join('\n'));
    const prompt = world.requests[0].messages[1].content;
    assert.match(prompt, /Locations \(2 entries\)/);
    assert.equal(prompt.includes('Characters'), false);
    assert.equal(prompt.includes('World Rules'), false);
    const saved = readArtifact(world.directories, world.jobId, 'roleplay-pathfinder');
    assert.deepEqual(saved.selected, [['Manual', 12], ['Manual', 16]]);
    assertNoHiddenText(saved.prompt.content);
});

function toolWorld(t, agentSettings = {}) {
    const world = prepareWorld(t, { sidecarEnabled: true, ...agentSettings });
    fs.writeFileSync(path.join(world.directories.root, 'settings.json'), JSON.stringify(ACCOUNT_SETTINGS({
        extension_settings: { inChatAgents: { globalSettings: { enabled: true } } },
    })));
    const source = world.f.source();
    const capture = (name, args) => capturePathfinderToolRequest(world.f.scope, world.account, source,
        { avatar: 'Nova.png', agentId: 'pathfinder', name, args: { book: 'Manual', ...args }, callId: `call-${name}` });
    const execute = async (name, args) => {
        const request = capture(name, args);
        const { jobId } = admitPathfinderToolJob(world.f.scope, world.account, { operationKey: `op-${name}`, source, request });
        releaseJob(world.directories, jobId);
        return runPathfinderToolJob({ owner: world.f.scope.owner, directories: world.directories,
            job: getJob(world.directories, jobId), signal: new AbortController().signal });
    };
    return { ...world, capture, execute };
}

async function refusal(promise) {
    try {
        await promise;
    } catch (error) {
        return { code: error.code, message: error.message };
    }
    return assert.fail('expected a refusal');
}

test('tool jobs search only the speaking card view and refuse hidden UIDs like unknown ones', async t => {
    const search = toolWorld(t);
    const result = (await search.execute('Pathfinder_Search', {})).result.result;
    assert.deepEqual(result.children.map(child => [child.name, child.count]), [['Locations', 2]]);
    assertNoHiddenText(JSON.stringify(result));
    const book = JSON.parse(fs.readFileSync(search.bookFile, 'utf8'));
    const hiddenNode = pathfinderTreeForBook('Manual', book, roleplayHash(book)).children.find(node => node.name === 'World Rules').id;
    assert.deepEqual(await refusal((async () => search.capture('Pathfinder_Search', { node_id: hiddenNode }))()),
        await refusal((async () => search.capture('Pathfinder_Search', { node_id: 'node_00000000000000000000' }))()));

    const cases = [
        ['Pathfinder_Update', uid => ({ uid, title: 'Changed' })],
        ['Pathfinder_Forget', uid => ({ uid, hard_delete: true })],
        ['Pathfinder_MergeSplit', uid => ({ action: 'merge', uid1: 12, uid2: uid })],
    ];
    for (const [name, args] of cases) {
        const unknownWorld = toolWorld(t);
        const unknown = await refusal(unknownWorld.execute(name, args(99)));
        assert.equal(unknown.code, 'PATHFINDER_TOOL_INVALID');
        for (const uid of [13, 14, 15]) {
            const hiddenWorld = toolWorld(t);
            const bytes = fs.readFileSync(hiddenWorld.bookFile);
            assert.deepEqual(await refusal(hiddenWorld.execute(name, args(uid))), unknown, `${name} UID ${uid}`);
            assert.deepEqual(fs.readFileSync(hiddenWorld.bookFile), bytes);
        }
    }
});

test('a Remember duplicate check never names an entry hidden from the speaking card', async t => {
    const world = toolWorld(t, { dedupDetection: true, dedupThreshold: 0.85 });
    const done = await world.execute('Pathfinder_Remember', { title: 'Copy', content: 'Only another card knows the guild.' });
    assert.equal(done.result.status, 'done');
    assert.equal(done.result.result.duplicate, undefined);
    assert.notEqual(done.result.result.uid, 13);
});
