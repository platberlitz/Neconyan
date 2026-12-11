/* global globalThis */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreatorDraft, acceptCreatorProposal, PROPOSAL_FIELDS } from '../public/scripts/creator/model.js';
import { agentStepCaption, creatorFieldLabel, writingProgress } from '../public/scripts/creator/captions.js';
import { startCreatorAgentProcessing, creatorAgentMessages, finishCreatorAgentStep } from '../public/scripts/creator/agent-processing.js';
import { mergeCreatorStep } from '../public/scripts/creator/conversion.js';

test('ordered agents revise only selected fields and individual greetings with review and stale guards', () => {
    const draft = createCreatorDraft({ id: 'agents', card: { data: { name: 'Mira', description: 'Old description', alternate_greetings: ['First alternative', 'Second alternative'] } } });
    draft.dossier = 'Private dossier';
    const agents = [{ id: 'one', name: 'First agent', prompt: 'Make it concrete.' }, { id: 'two', name: 'Second agent', prompt: '', regexScripts: [{ findRegex: '/concrete/g', replaceString: 'precise' }] }];
    let proposal = startCreatorAgentProcessing(draft, agents, ['description', 'alternate_greetings:1']);
    assert.equal(proposal.plan.steps.length, 4);
    assert.equal(proposal.plan.steps[0].agent.id, 'one');
    assert.equal(proposal.plan.steps[2].agent.id, 'two');
    assert.ok(!JSON.stringify(creatorAgentMessages(proposal)).includes('Private dossier'));
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'A concrete description'));
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'A concrete greeting'));
    assert.match(creatorAgentMessages(proposal)[1].content, /A concrete description/);
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'A concrete description'));
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'A concrete greeting'));
    assert.equal(draft.card.data.description, 'Old description');
    assert.equal(proposal.changes.find(change => change.field === 'description').after, 'A precise description');
    assert.deepEqual(proposal.changes.find(change => change.field === 'alternate_greetings').after, ['First alternative', 'A precise greeting']);
    draft.card.data.description = 'Edited while waiting';
    assert.throws(() => acceptCreatorProposal(draft, proposal), /changed/);
    draft.locks.push('description');
    assert.throws(() => startCreatorAgentProcessing(draft, agents, ['description']), /Unlock/);
});

test('accepting an agent pass keeps its text available to the remaining agents', () => {
    let draft = createCreatorDraft({ id: 'partial-agents', card: { data: { alternate_greetings: ['Original', 'Untouched'] } } });
    const agents = [{ name: 'First', prompt: 'First pass' }, { name: 'Second', prompt: 'Second pass' }];
    let proposal = startCreatorAgentProcessing(draft, agents, ['alternate_greetings:0']);
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'First pass'));
    draft.proposals = [proposal];
    draft = acceptCreatorProposal(draft, proposal);
    proposal = draft.proposals[0];
    assert.equal(JSON.parse(creatorAgentMessages(proposal)[1].content).text, 'First pass');
    proposal = mergeCreatorStep(draft, proposal, finishCreatorAgentStep(proposal, 'Second pass'));
    assert.deepEqual(proposal.changes[0].before, ['First pass', 'Untouched']);
    assert.deepEqual(proposal.changes[0].after, ['Second pass', 'Untouched']);
    draft.proposals = [proposal];
    draft = acceptCreatorProposal(draft, proposal);
    assert.deepEqual(draft.card.data.alternate_greetings, ['Second pass', 'Untouched']);
});

test('agent steps keep their stored label and are shown with the agent name and the field in the app words', t => {
    const names = { 'Character name ({{char}})': 'Charaktername', 'First greeting': 'Erste Begrüßung', 'Main prompt': 'Haupt-Prompt', 'Alternate greeting ${0}': 'Alternative Begrüßung ${0}', Delete: 'Löschen' };
    const previous = globalThis.SillyTavern;
    globalThis.SillyTavern = { getContext: () => ({ translate: (text, key = text, { fallbackKey } = {}) => names[key] ?? names[fallbackKey] ?? text }) };
    t.after(() => { if (previous === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previous; });
    const draft = createCreatorDraft({ id: 'agent-captions', card: { data: { name: 'Mira', nickname: 'Mi', first_mes: 'Hello.', system_prompt: 'Be Mira.', alternate_greetings: ['Hi.'] } } });
    // The name of this agent is also a caption of the app: it must stay as its owner wrote it.
    const proposal = startCreatorAgentProcessing(draft, [{ id: 'delete', name: 'Delete', prompt: 'Tidy up.' }], ['nickname', 'first_mes', 'system_prompt', 'alternate_greetings:0']);
    // Whole steps are compared by their stored label, so it stays the English text with the raw field code.
    assert.deepEqual(proposal.plan.steps.map(step => step.label), ['Delete: nickname', 'Delete: first mes', 'Delete: system prompt', 'Delete: alternate greeting 1']);
    const shown = proposal.plan.steps.map((_, next) => writingProgress({ ...proposal.plan, next }, true));
    assert.deepEqual(shown.map(line => line.replace(/^Writing \d of 4: /, '').replace(/\. Finished steps are saved for review\.$/, '')),
        ['Delete: Charaktername', 'Delete: Erste Begrüßung', 'Delete: Haupt-Prompt', 'Delete: Alternative Begrüßung 1']);
    const notes = proposal.plan.steps.map((_, next) => JSON.parse(finishCreatorAgentStep({ ...proposal, plan: { ...proposal.plan, next } }, 'Done.')).coverage[0]);
    assert.deepEqual(notes, ['Delete: Charaktername: reviewed by the selected agent.', 'Delete: Erste Begrüßung: reviewed by the selected agent.', 'Delete: Haupt-Prompt: reviewed by the selected agent.', 'Delete: Alternative Begrüßung 1: reviewed by the selected agent.']);
    assert.deepEqual(proposal.plan.steps.map(step => step.label), ['Delete: nickname', 'Delete: first mes', 'Delete: system prompt', 'Delete: alternate greeting 1']);
    // Every field an agent can reach has a name; a step without an agent name or with an unknown field shows its stored label.
    for (const field of PROPOSAL_FIELDS.filter(item => item !== 'alternate_greetings')) assert.ok(creatorFieldLabel(field), field);
    assert.equal(agentStepCaption({ fields: ['first_mes'], label: 'Stored label', agent: {} }), 'Stored label');
    assert.equal(agentStepCaption({ fields: ['unknown_field'], label: 'Delete: unknown field', agent: { name: 'Delete' } }), 'Delete: unknown field');
    assert.equal(agentStepCaption({ fields: ['description'], label: 'Description' }), 'Description');
});
