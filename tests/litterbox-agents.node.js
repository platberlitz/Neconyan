import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENT_STORAGE_LIMITS } from '../public/scripts/extensions/in-chat-agents/setup-presets.js';
import { keyToEnv, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { router: agentsRouter } = await import('../src/endpoints/in-chat-agents.js');
const { router: litterboxRouter, recoverLitterbox } = await import('../src/endpoints/litterbox.js');
const { agentRecordRevision } = await import('../src/in-chat-agent-storage.js');
const { initialiseRoleplayAccount } = await import('../src/roleplay-store.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');

const AGENT = { id: 'agent-a', name: 'Weather', prompt: 'Describe the sky.', enabled: true, sourceTemplateId: 'tpl-weather', companion: { batchAgentIds: ['agent-b'] } };
const KIT = { id: 'kit-a', name: 'Mystery', description: 'Clues', agentTemplateIds: ['tpl-weather'], customAgents: [{ id: 'inner', name: 'Clue keeper', enabled: false }], builtin: false };

async function prepared(t, { enabled = true } = {}) {
    const flag = keyToEnv('litterbox.enabled');
    if (enabled) process.env[flag] = 'true';
    const owner = 'litterbox-agents';
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-litterbox-agents-'));
    t.after(() => {
        delete process.env[flag];
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const root = path.join(temp, owner);
    const directories = { ...Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, value]) => [key, path.join(root, value)])), root };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    const base = initialiseRoleplayAccount({ owner, directories });

    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((request, _response, next) => {
        request.user = { directories, profile: { handle: owner } };
        next();
    });
    app.use('/api/in-chat-agents', agentsRouter);
    app.use('/api/litterbox', litterboxRouter);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    const post = async (url, body = {}, headers = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${url}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
        });
        return { status: response.status, json: await response.json(), revision: response.headers.get('X-Neconyan-Revision') };
    };
    const agentFile = id => path.join(directories.inChatAgents, `${id}.json`);
    const kitFile = id => path.join(directories.inChatAgentGroups, `${id}.json`);
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    const items = async () => (await post('litterbox/list')).json.items;
    const chatTypes = scopes => fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
        extension_settings: { inChatAgents: { globalSettings: { enabledAgentIdsByChatType: scopes } } },
    }));
    fs.writeFileSync(agentFile('agent-a'), JSON.stringify(AGENT));
    fs.writeFileSync(kitFile('kit-a'), JSON.stringify(KIT));
    return { root, directories, base, post, agentFile, kitFile, read, items, chatTypes };
}

const deleteAgent = (p, extra = {}) => p.post('in-chat-agents/delete', { id: 'agent-a', ...extra });

test('a deleted Agent waits in the Litterbox and comes back under its old id', async t => {
    const p = await prepared(t);
    const kept = fs.readFileSync(p.agentFile('agent-a'));
    const deleted = await p.post('in-chat-agents/delete', { id: 'agent-a' }, { 'If-Match': agentRecordRevision(AGENT) });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.revision, 'missing');
    assert.equal(deleted.json.ok, true);
    assert.equal(fs.existsSync(p.agentFile('agent-a')), false);
    const [item] = await p.items();
    assert.deepEqual([item.id, item.kind, item.label], [deleted.json.litterbox.id, 'agent', 'Weather']);

    const restored = await p.post('litterbox/restore', { id: item.id });
    assert.equal(restored.status, 200);
    assert.deepEqual([restored.json.recordId, restored.json.name, restored.json.renamedFrom, restored.json.report], ['agent-a', 'Weather', null, []]);
    assert.deepEqual(fs.readFileSync(p.agentFile('agent-a')), kept);
    assert.deepEqual(await p.items(), []);
});

test('a deleted starter kit comes back with the Agents it holds', async t => {
    const p = await prepared(t);
    const deleted = await p.post('in-chat-agents/groups/delete', { id: 'kit-a' });
    assert.equal(fs.existsSync(p.kitFile('kit-a')), false);
    assert.deepEqual((await p.items()).map(item => [item.kind, item.label]), [['agent-group', 'Mystery']]);
    assert.equal((await p.post('litterbox/restore', { id: deleted.json.litterbox.id })).status, 200);
    assert.deepEqual(p.read(p.kitFile('kit-a')), KIT);
});

test('the chat types an Agent was on for are kept until the page has put them back', async t => {
    const p = await prepared(t);
    p.chatTypes({ individual: ['agent-a', 'agent-b'], group: ['agent-b'] });
    const { id } = (await deleteAgent(p)).json.litterbox;
    const restored = await p.post('litterbox/restore', { id });
    assert.deepEqual(restored.json.linked, { chatTypes: ['individual'] });
    assert.deepEqual((await p.post('litterbox/list')).json.restored.map(answer => answer.recordId), ['agent-a']);
    await p.post('litterbox/restore/done', { id });
    assert.deepEqual((await p.post('litterbox/list')).json.restored, []);
});

test('an Agent that is in the library already is not added twice', async t => {
    const p = await prepared(t);
    const { id } = (await deleteAgent(p)).json.litterbox;
    // Written past the save route, which would have removed the copy.
    fs.writeFileSync(p.agentFile('agent-a'), JSON.stringify(AGENT));
    const restored = await p.post('litterbox/restore', { id });
    assert.deepEqual(restored.json.report, [{ code: 'already-in-library' }]);
    assert.deepEqual(fs.readdirSync(p.directories.inChatAgents).filter(name => name.endsWith('.json')), ['agent-a.json']);
    assert.deepEqual(await p.items(), []);
});

test('an Agent whose id was taken comes back beside the one in the library', async t => {
    const p = await prepared(t);
    const changed = { ...AGENT, prompt: 'Something else' };
    const names = [];
    for (let round = 0; round < 2; round++) {
        fs.writeFileSync(p.agentFile('agent-a'), JSON.stringify(AGENT));
        const { id } = (await deleteAgent(p)).json.litterbox;
        fs.writeFileSync(p.agentFile('agent-a'), JSON.stringify(changed));
        const { json } = await p.post('litterbox/restore', { id });
        names.push(json.name);
        assert.notEqual(json.recordId, 'agent-a');
        assert.equal(json.renamedFrom, 'Weather');
        assert.deepEqual(json.report, [{ code: 'agent-copy' }]);
        // Switched off, or it would run beside the live one.
        assert.deepEqual(p.read(p.agentFile(json.recordId)), { ...AGENT, id: json.recordId, name: json.name, enabled: false });
        assert.deepEqual(p.read(p.agentFile('agent-a')), changed);
    }
    assert.deepEqual(names, ['Weather (restored)', 'Weather (restored 2)']);
});

test('a damaged Agent file in its place is left alone', async t => {
    const p = await prepared(t);
    const { id } = (await deleteAgent(p)).json.litterbox;
    fs.writeFileSync(p.agentFile('agent-a'), '{');
    const { status, json } = await p.post('litterbox/restore', { id });
    assert.equal(status, 200);
    assert.deepEqual(json.report, [{ code: 'agent-copy' }]);
    assert.equal(fs.readFileSync(p.agentFile('agent-a'), 'utf8'), '{');
    assert.equal(p.read(p.agentFile(json.recordId)).prompt, AGENT.prompt);
});

test('a restore says when the built-in Agent was added again meanwhile', async t => {
    const p = await prepared(t);
    const { id } = (await deleteAgent(p)).json.litterbox;
    fs.writeFileSync(p.agentFile('rebuilt'), JSON.stringify({ ...AGENT, id: 'rebuilt' }));
    const { json } = await p.post('litterbox/restore', { id });
    assert.deepEqual([json.recordId, json.report], ['agent-a', [{ code: 'template-copy' }]]);
});

test('Agents from one template that were there before the delete are not called newer copies', async t => {
    const p = await prepared(t);
    for (const id of ['twin', 'triplet']) fs.writeFileSync(p.agentFile(id), JSON.stringify({ ...AGENT, id }));
    const ids = [];
    // The last one stays, and the second is deleted while the first is already in the Litterbox.
    for (const id of ['agent-a', 'twin']) ids.push((await p.post('in-chat-agents/delete', { id })).json.litterbox.id);
    for (const id of ids) assert.deepEqual((await p.post('litterbox/restore', { id })).json.report, []);
});

test('a full library refuses the restore and keeps the item', async t => {
    const p = await prepared(t);
    const { id } = (await deleteAgent(p)).json.litterbox;
    for (let n = 0; n < AGENT_STORAGE_LIMITS.agentCount; n++) fs.writeFileSync(p.agentFile(`fill-${n}`), JSON.stringify({ id: `fill-${n}` }));
    const refused = await p.post('litterbox/restore', { id });
    assert.deepEqual([refused.status, refused.json], [413, {
        error: 'Your Agents library is full. Delete or export some Agents, then restore.', code: 'LITTERBOX_LIBRARY_FULL',
    }]);
    assert.deepEqual((await p.items()).map(item => item.state), ['committed']);
    fs.unlinkSync(p.agentFile('fill-0'));
    assert.equal((await p.post('litterbox/restore', { id })).status, 200);
    assert.deepEqual(p.read(p.agentFile('agent-a')), AGENT);
});

test('a record saved back unchanged leaves the Litterbox, and a changed one does not', async t => {
    const p = await prepared(t);
    await deleteAgent(p);
    await p.post('in-chat-agents/groups/delete', { id: 'kit-a' });
    assert.equal((await p.post('in-chat-agents/save', AGENT, { 'If-Match': 'missing' })).status, 200);
    assert.deepEqual((await p.items()).map(item => item.kind), ['agent-group']);
    assert.equal((await p.post('in-chat-agents/groups/save', KIT)).status, 200);
    assert.deepEqual(await p.items(), []);

    await deleteAgent(p);
    assert.equal((await p.post('in-chat-agents/save', { ...AGENT, prompt: 'New' })).status, 200);
    assert.deepEqual((await p.items()).map(item => item.kind), ['agent']);
});

test('a saved setup never goes to the Litterbox', async t => {
    const p = await prepared(t);
    const setup = { id: 'setup-a', name: 'Recovery before Delete agents', version: 1, agents: [AGENT], globalSettings: {} };
    assert.equal((await p.post('in-chat-agents/presets/save', setup)).status, 200);
    assert.deepEqual((await p.post('in-chat-agents/presets/delete', { id: 'setup-a' })).json, { ok: true });
    assert.deepEqual(await p.items(), []);
});

test('refused, permanent, internal and repeated deletes keep nothing', async t => {
    const p = await prepared(t);
    const stale = await p.post('in-chat-agents/delete', { id: 'agent-a' }, { 'If-Match': 'another revision' });
    assert.equal(stale.status, 409);
    assert.deepEqual(p.read(p.agentFile('agent-a')), AGENT);
    assert.equal((await deleteAgent(p, { disposal: 'later' })).status, 400);
    assert.equal(fs.existsSync(p.agentFile('agent-a')), true);
    for (const disposal of ['for-good', 'internal']) {
        fs.writeFileSync(p.agentFile('agent-a'), JSON.stringify(AGENT));
        assert.deepEqual((await deleteAgent(p, { disposal })).json, { ok: true });
        assert.equal(fs.existsSync(p.agentFile('agent-a')), false);
    }
    assert.deepEqual((await deleteAgent(p)).json, { ok: true });
    assert.deepEqual(await p.items(), []);
});

test('a full disk deletes nothing', async t => {
    const p = await prepared(t);
    t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const refused = await deleteAgent(p);
    assert.deepEqual([refused.status, refused.json.code], [507, 'LITTERBOX_NO_ROOM']);
    assert.deepEqual(p.read(p.agentFile('agent-a')), AGENT);
});

test('a server that stops in the middle of a delete or a restore loses nothing', async t => {
    const p = await prepared(t);
    const rename = fs.renameSync;
    let stopped = () => false;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (String(to).endsWith('manifest.json') && stopped()) throw Object.assign(new Error('stopped'), { code: 'EIO' });
        return rename(from, to);
    });
    stopped = () => !fs.existsSync(p.agentFile('agent-a'));
    assert.equal((await deleteAgent(p)).status, 500);
    stopped = () => false;
    recoverLitterbox(p.base);
    const [item] = await p.items();
    assert.equal(item.state, 'committed');

    stopped = () => fs.existsSync(p.agentFile('agent-a'));
    assert.equal((await p.post('litterbox/restore', { id: item.id })).status, 500);
    stopped = () => false;
    recoverLitterbox(p.base);
    assert.deepEqual(p.read(p.agentFile('agent-a')), AGENT);
    assert.deepEqual(await p.items(), []);
});

test('with the Litterbox off an Agent is deleted as before', async t => {
    const p = await prepared(t, { enabled: false });
    assert.deepEqual((await deleteAgent(p)).json, { ok: true });
    assert.equal(fs.existsSync(p.agentFile('agent-a')), false);
    assert.equal(fs.existsSync(path.join(p.root, 'litterbox')), false);
});
