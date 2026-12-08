import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './roleplay-transactions-fixture.js';
import { withRoleplayAccount } from '../src/roleplay-store.js';
import { saveCreatorDraft, getCreatorDraft } from '../src/creator/store.js';
import { acceptCreatorProposal, createCreatorDraft } from '../public/scripts/creator/model.js';
import { startCreatorConversion } from '../public/scripts/creator/conversion.js';
import { importCreatorServerProposal, recoverCreatorServerReply } from '../public/scripts/creator/server-generation.js';
import { readArtifact } from '../src/jobs/artifacts.js';
const { acceptCreatorGeneration, runCreatorGeneration, creatorGenerationStatus } = await import('../src/creator/generation.js');
const { setJobState } = await import('../src/jobs/store.js');

function setup(t, configure = () => {}) {
    const f = fixture(t);
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        _settingsRevision: 1, main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' },
    }));
    const draft = createCreatorDraft({ id: 'writing' });
    draft.dossier = 'Mira repairs ships for {{user}}.';
    configure(draft);
    draft.proposals.push(startCreatorConversion(draft, ['name', 'description']));
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, null));
    const request = { id: draft.id, expectedRevision: saved.revision, proposalId: draft.proposals[0].id, submissionKey: 'writing-one', acknowledgement: { settingsRevision: 1 } };
    const job = acceptCreatorGeneration(f.scope, request).job;
    const controller = new AbortController();
    const context = { directories: f.scope.directories, owner: job.owner, job, signal: controller.signal, progress: async () => {} };
    const status = () => creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id });
    return { ...f, draft, saved, request, job, controller, context, status };
}

test('Catelier runs every saved step without a page, preserves literals and never overwrites the draft', async t => {
    const f = setup(t);
    let calls = 0;
    await runCreatorGeneration(f.context, { generate: async options => {
        calls++;
        const source = JSON.parse(options.messages[1].content);
        assert.match(source.dossier, /\{\{user\}\}/);
        assert.equal(options.preparedMessages, true);
        return { text: JSON.stringify({ fields: calls === 1 ? { name: 'Mira' } : { description: 'A shipwright.' } }) };
    } });
    assert.equal(calls, 2);
    assert.equal(f.status().result.proposal.plan.next, 2);
    assert.equal(f.status().result.complete, true);
    assert.deepEqual(withRoleplayAccount(f.scope, null, lease => getCreatorDraft(lease, f.draft.id)), f.saved);
    await runCreatorGeneration(f.context, { generate: () => assert.fail('Completed work must not call the provider twice') });
    const recovered = structuredClone(f.draft);
    importCreatorServerProposal(recovered, f.status().result);
    assert.equal(recovered.card.data.description, '');
    assert.equal(recovered.proposals[0].changes[1].after, 'A shipwright.');
    assert.throws(() => importCreatorServerProposal(recovered, f.status().result), /changed/);
    const changed = structuredClone(f.draft); changed.dossier = 'New source';
    assert.throws(() => importCreatorServerProposal(changed, f.status().result), /Dossier/);
});

test('Catelier retains finished steps on failure and resumes only the unfinished step', async t => {
    const f = setup(t);
    let calls = 0;
    await assert.rejects(runCreatorGeneration(f.context, { generate: async () => {
        if (++calls === 2) throw new Error('Provider unavailable');
        return { text: '{"fields":{"name":"Mira"}}' };
    } }), /Provider unavailable/);
    assert.equal(f.status().result.proposal.plan.next, 1);
    assert.equal(f.status().result.complete, false);
    await runCreatorGeneration(f.context, { generate: async options => {
        assert.deepEqual(JSON.parse(options.messages[1].content).requestedFields, ['description']);
        return { text: '{"fields":{"description":"Resumed"}}' };
    } });
    assert.equal(f.status().result.proposal.changes[0].after, 'Mira');
    assert.equal(f.status().result.proposal.changes[1].after, 'Resumed');
});

test('Catelier deduplicates submissions, rejects concurrent paid work and isolates draft readback', async t => {
    const f = setup(t);
    assert.equal(acceptCreatorGeneration(f.scope, f.request).job.id, f.job.id);
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...f.request, proposalId: 'other' }), /different work/);
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...f.request, submissionKey: 'second' }), /already has/);
    assert.throws(() => creatorGenerationStatus(f.scope, { id: 'other', jobId: f.job.id }), /unavailable/);
    f.controller.abort();
    await assert.rejects(runCreatorGeneration(f.context, { generate: () => assert.fail('Cancelled work must not dispatch') }), { name: 'AbortError' });
    setJobState(f.scope.directories, f.job.id, 'cancelled');
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...f.request, submissionKey: 'stale', expectedRevision: 'stale' }), /Save the current draft/);
});

test('recovered field suggestions reject later edits and locks', () => {
    const source = createCreatorDraft({ id: 'field' });
    const result = { source, recovery: { kind: 'field', target: 'description' }, text: '{"value":"A shipwright."}' };
    assert.equal(recoverCreatorServerReply(source, result).card.data.description, 'A shipwright.');
    const changed = structuredClone(source); changed.card.data.description = 'My edit';
    assert.throws(() => recoverCreatorServerReply(changed, result), /changed/);
    changed.card.data.description = ''; changed.locks.push('description');
    assert.throws(() => recoverCreatorServerReply(changed, result), /locked/);
});

test('server questions wait for the author before generating fields', async t => {
    const f = setup(t, draft => { draft.writing = { askQuestionsFirst: true }; });
    let calls = 0;
    await runCreatorGeneration(f.context, { generate: async () => {
        calls++;
        return { text: '{"questions":["Where does Mira work?"]}' };
    } });
    assert.equal(calls, 1);
    assert.equal(f.status().result.proposal.plan.phase, 'answers');
    assert.deepEqual(f.status().result.proposal.changes, []);
});

test('server cancellation during a later field retains the earlier proposal', async t => {
    const f = setup(t);
    let calls = 0;
    await assert.rejects(runCreatorGeneration(f.context, { generate: async () => {
        if (++calls === 2) f.controller.abort();
        return { text: '{"fields":{"name":"Mira","description":"Do not apply"}}' };
    } }), { name: 'AbortError' });
    assert.equal(f.status().result.proposal.plan.next, 1);
    assert.deepEqual(f.status().result.proposal.changes.map(change => change.field), ['name']);
});

test('server writing sends the prefill and keeps prose and seeded reasoning out of the proposal', async t => {
    const step = field => JSON.stringify({ fields: { [field]: field === 'name' ? 'Mira' : 'A shipwright.' } });
    for (const [prefill, replies] of [
        ['Sure! Here is the JSON:', ['{"fields":{"name":"Mira"}}', '\n```json\n' + step('description') + '\n```']],
        ['Sure!\n{', ['"fields":{"name":"Mira"}}', step('description').slice('{'.length)]],
        ['<think>Check the {fake} brace.</think>\n{"fields":', ['{"name":"Mira"}}', '{"description":"A shipwright."}}']],
        ['<think>Planning for {user}', ['</think>\n' + step('name'), ' and {more} braces.\n</think>\n' + step('description')]],
    ]) {
        const f = setup(t, draft => { draft.writing = { connection: { prefill } }; });
        let calls = 0;
        await runCreatorGeneration(f.context, { generate: async options => {
            // The trailing prefill carries the marker the server uses to leave it out when the model refuses it.
            assert.deepEqual(options.messages.at(-1), { role: 'assistant', content: prefill, prefill: true }, `prompt for ${JSON.stringify(prefill)}`);
            return { text: replies[calls++] };
        } });
        assert.equal(calls, 2, prefill);
        assert.deepEqual(f.status().result.proposal.changes.map(change => change.after), ['Mira', 'A shipwright.'], prefill);
        assert.equal(f.status().result.complete, true);
    }
    for (const [reply, error] of [['{"fields":{"name":"cut off', /incomplete text/], ['I cannot help with this request.', /refused/]]) {
        const f = setup(t, draft => { draft.writing = { connection: { prefill: 'Sure! Here is the JSON:' } }; });
        await assert.rejects(runCreatorGeneration(f.context, { generate: async () => ({ text: reply }) }), error);
        assert.equal(f.status().result, null);
    }
});

test('server length-limited replies never become proposals', async t => {
    const f = setup(t);
    await assert.rejects(runCreatorGeneration(f.context, { generate: async () => ({
        text: '{"fields":{"name":"Truncated"}}', response: { choices: [{ finish_reason: 'length' }] },
    }) }), /complete reply/);
    assert.equal(f.status().result, null);
});

test('server writing never previews a prefill the model did not accept', async t => {
    const prefill = 'Sure! Here is the JSON:';
    const step = field => JSON.stringify({ fields: { [field]: field === 'name' ? 'Mira' : 'A shipwright.' } });
    const f = setup(t, draft => { draft.writing = { connection: { prefill } }; });
    const replies = [step('name'), step('description')];
    let calls = 0;
    await runCreatorGeneration(f.context, { generate: async options => {
        assert.deepEqual(options.messages.at(-1), { role: 'assistant', content: prefill, prefill: true });
        return { text: replies[calls++], response: { choices: [{ finish_reason: 'stop', assistant_prefill_skipped: true }] } };
    } });
    // The last preview is written once the reply is complete, after the verdict is known.
    assert.equal(readArtifact(f.scope.directories, f.job.id, 'creator-preview').text, replies[1]);
    assert.deepEqual(f.status().result.proposal.changes.map(change => change.after), ['Mira', 'A shipwright.']);
});

test('server field regeneration preserves the other proposed fields and plan', async t => {
    const f = setup(t);
    await runCreatorGeneration(f.context, { generate: async options => ({ text: JSON.stringify({ fields:
        JSON.parse(options.messages[1].content).requestedFields[0] === 'name' ? { name: 'Mira' } : { description: 'Original description' },
    }) }) });
    const draft = structuredClone(f.draft);
    importCreatorServerProposal(draft, f.status().result);
    setJobState(f.scope.directories, f.job.id, 'completed');
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, f.saved.revision));
    const { job } = acceptCreatorGeneration(f.scope, { ...f.request, expectedRevision: saved.revision, submissionKey: 'revise', reviseField: 'description' });
    let calls = 0;
    await runCreatorGeneration({ ...f.context, job }, { generate: async options => {
        calls++;
        assert.deepEqual(JSON.parse(options.messages[1].content).requestedFields, ['description']);
        return { text: '{"fields":{"description":"Revised description"}}' };
    } });
    const { result } = creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id });
    assert.equal(calls, 1);
    assert.deepEqual(result.proposal.plan, draft.proposals[0].plan);
    assert.equal(result.proposal.changes[0].after, 'Mira');
    assert.equal(result.proposal.changes[1].after, 'Revised description');
    importCreatorServerProposal(draft, result);
    assert.equal(draft.card.data.description, '');
});

test('server field regeneration records settled answers and new questions, and keeps edits made while it waited', async t => {
    const f = setup(t);
    await runCreatorGeneration(f.context, { generate: async options => ({ text: JSON.stringify(
        JSON.parse(options.messages[1].content).requestedFields[0] === 'name'
            ? { fields: { name: 'Mira' }, questions: ['Where is her yard?'] }
            : { fields: { description: 'Original description' } },
    ) }) });
    let draft = structuredClone(f.draft);
    importCreatorServerProposal(draft, f.status().result);
    assert.deepEqual(draft.proposals[0].questions, ['Where is her yard?']);
    draft.proposals[0].answers = { 'Where is her yard?': 'Saltmere' };
    setJobState(f.scope.directories, f.job.id, 'completed');
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, f.saved.revision));
    const { job } = acceptCreatorGeneration(f.scope, { ...f.request, expectedRevision: saved.revision, submissionKey: 'revise-answers', reviseField: 'description' });
    await runCreatorGeneration({ ...f.context, job }, { generate: async options => {
        assert.deepEqual(JSON.parse(options.messages[1].content).answers, [{ question: 'Where is her yard?', answer: 'Saltmere' }]);
        return { text: JSON.stringify({ fields: { description: 'Revised in Saltmere' }, questions: ['Who taught her?'], coverage: ['Her yard'] }) };
    } });
    const { result } = creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id });
    assert.equal(result.reviseField, 'description');
    assert.deepEqual(result.proposal.resolved, [{ question: 'Where is her yard?', answer: 'Saltmere' }]);
    assert.deepEqual(result.proposal.answers, {});
    assert.deepEqual(result.proposal.questions, ['Who taught her?']);
    assert.deepEqual(result.proposal.coverage, ['Her yard']);

    // While the server wrote, the author accepted the name, left a note and answered the new question early.
    draft = acceptCreatorProposal(draft, draft.proposals[0], ['name']);
    draft.proposals[0].note = 'Keep it salty';
    draft.proposals[0].answers = { 'Where is her yard?': 'Saltmere', 'Who taught her?': 'Her aunt' };
    importCreatorServerProposal(draft, result);
    const merged = draft.proposals[0];
    assert.equal(draft.card.data.name, 'Mira');
    assert.deepEqual(merged.changes.map(change => [change.field, change.after]), [['description', 'Revised in Saltmere']]);
    assert.equal(merged.plan.accepted.name, 'Mira');
    assert.equal(merged.note, 'Keep it salty');
    assert.deepEqual(merged.resolved, [{ question: 'Where is her yard?', answer: 'Saltmere' }]);
    assert.deepEqual(merged.answers, { 'Who taught her?': 'Her aunt' });
    assert.deepEqual(merged.questions, ['Who taught her?']);
    assert.throws(() => importCreatorServerProposal(draft, { ...result, proposal: { ...result.proposal, id: 'gone' } }), /changed while the server was writing/);
});

test('editing the field the server is rewriting keeps the saved result for review instead', async t => {
    const f = setup(t);
    await runCreatorGeneration(f.context, { generate: async options => ({ text: JSON.stringify({ fields:
        JSON.parse(options.messages[1].content).requestedFields[0] === 'name' ? { name: 'Mira' } : { description: 'Original description' },
    }) }) });
    const draft = structuredClone(f.draft);
    importCreatorServerProposal(draft, f.status().result);
    setJobState(f.scope.directories, f.job.id, 'completed');
    const saved = withRoleplayAccount(f.scope, null, lease => saveCreatorDraft(lease, draft, f.saved.revision));
    const { job } = acceptCreatorGeneration(f.scope, { ...f.request, expectedRevision: saved.revision, submissionKey: 'revise-edited', reviseField: 'description' });
    await runCreatorGeneration({ ...f.context, job }, { generate: async () => ({ text: '{"fields":{"description":"Server text"}}' }) });
    const { result } = creatorGenerationStatus(f.scope, { id: draft.id, jobId: job.id });
    draft.proposals[0].changes[1].after = 'My own description';
    assert.throws(() => importCreatorServerProposal(draft, result), /changed while the server was writing/);
    assert.equal(draft.proposals[0].changes[1].after, 'My own description');
});

test('a cancelled server request that is still winding down does not block a fresh one', async t => {
    const f = setup(t);
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...f.request, submissionKey: 'too-soon' }), /already has/);
    setJobState(f.scope.directories, f.job.id, 'running');
    const cancelled = creatorGenerationStatus(f.scope, { id: f.draft.id, jobId: f.job.id, cancel: true });
    assert.equal(cancelled.job.cancellation.requested, true);
    assert.notEqual(['completed', 'failed', 'cancelled', 'interrupted', 'conflict'].includes(cancelled.job.state), true);
    const replacement = acceptCreatorGeneration(f.scope, { ...f.request, submissionKey: 'after-cancel' }).job;
    assert.notEqual(replacement.id, f.job.id);
    assert.throws(() => acceptCreatorGeneration(f.scope, { ...f.request, submissionKey: 'third' }), /already has/);
});
