import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCreatorDraft, editCreatorDraft, setCreatorField, undoCreatorDraft } from '../public/scripts/creator/model.js';
import { applyCreatorGlobalSettings, creatorGlobalSettings } from '../public/scripts/creator/settings.js';
import { mergeCreatorStep, startCreatorConversion } from '../public/scripts/creator/conversion.js';
import { importCreatorServerProposal, recoverCreatorServerProposal } from '../public/scripts/creator/server-generation.js';

const undo = draft => undoCreatorDraft(draft);
const redo = draft => undoCreatorDraft(draft, true);
const unrecorded = (draft, operation) => editCreatorDraft(draft, operation, { record: false });
const STEP = JSON.stringify({ fields: { name: 'Mira', description: 'A shipwright from Saltmere.' }, questions: ['Who taught her?'] });

function writingDraft() {
    const draft = createCreatorDraft({ id: 'writing' });
    draft.dossier = 'Mira repairs ships for {{user}}.';
    return draft;
}

function finishWriting(draft, proposal) {
    let next = proposal;
    while (next.plan.next < next.plan.steps.length) next = mergeCreatorStep(draft, next, STEP);
    return next;
}

test('a Creator name typed after an edit survives Undo and Redo of that edit', () => {
    let draft = createCreatorDraft({ id: 'library', card: { data: { name: 'Mira', creator: 'Alice', description: 'Old' } }, avatar: 'Mira.png' });
    draft = setCreatorField(draft, 'description', 'New');
    // The Creator field is shared with the account and saved without an undo step of its own.
    draft = unrecorded(draft, next => { next.card.data.creator = 'Bob'; });
    const account = creatorGlobalSettings(draft, { shareCreator: true });
    applyCreatorGlobalSettings(draft, account);

    const undone = undo(draft);
    applyCreatorGlobalSettings(undone, account);
    assert.equal(undone.card.data.description, 'Old');
    assert.equal(undone.card.data.creator, 'Bob');
    assert.equal(undone.history.length, 0);

    const redone = redo(undone);
    applyCreatorGlobalSettings(redone, account);
    assert.equal(redone.card.data.description, 'New');
    assert.equal(redone.card.data.creator, 'Bob');
});

test('Undo keeps writing that arrived while the author typed', () => {
    let draft = writingDraft();
    const proposal = startCreatorConversion(draft, ['name', 'description']);
    draft = editCreatorDraft(draft, next => { next.proposals.push(proposal); });
    // The author types while the first step is still being written.
    draft = setCreatorField(draft, 'scenario', 'A harbour at dusk.');
    const written = finishWriting(draft, draft.proposals[0]);
    draft = unrecorded(draft, next => { next.proposals[0] = written; });

    const undone = undo(draft);
    assert.equal(undone.card.data.scenario, '');
    assert.deepEqual(undone.proposals, [written], 'the written proposal stays after undoing the typing');

    const earlier = undo(undone);
    assert.deepEqual(earlier.proposals, [written], 'undoing the step that added it keeps a proposal that holds writing');
    assert.equal(earlier.history.length, 0);

    const redone = redo(undone);
    assert.equal(redone.card.data.scenario, 'A harbour at dusk.');
    assert.deepEqual(redone.proposals, [written]);
});

test('Undo still removes a proposal that holds no writing yet', () => {
    let draft = writingDraft();
    draft = editCreatorDraft(draft, next => { next.proposals.push(startCreatorConversion(next, ['name'])); });
    draft = unrecorded(draft, next => { next.privateNotes = 'Kept'; });
    const undone = undo(draft);
    assert.deepEqual(undone.proposals, []);
    assert.equal(undone.privateNotes, 'Kept');
    assert.equal(redo(undone).proposals.length, 1);
});

test('a server result imported after an edit survives Undo and can still be recovered', () => {
    let draft = writingDraft();
    const before = startCreatorConversion(draft, ['name', 'description']);
    draft = editCreatorDraft(draft, next => { next.proposals.push(before); });
    draft = editCreatorDraft(draft, next => { next.privateNotes = 'Typed while the server wrote.'; });
    const result = { proposal: finishWriting(draft, before), before, complete: true };
    draft = unrecorded(draft, next => importCreatorServerProposal(next, result));

    const undone = undo(draft);
    assert.equal(undone.privateNotes, '');
    assert.deepEqual(undone.proposals, [result.proposal]);
    assert.throws(() => importCreatorServerProposal(structuredClone(undone), result), /changed/, 'importing twice is still refused');

    const recovered = editCreatorDraft(undone, next => recoverCreatorServerProposal(next, result));
    assert.deepEqual(recovered.proposals, [result.proposal]);
    assert.equal(recovered.history.length, undone.history.length, 'recovering a result already in the draft adds no step');

    const redone = redo(undone);
    assert.equal(redone.privateNotes, 'Typed while the server wrote.');
    assert.deepEqual(redone.proposals, [result.proposal]);

    const rejected = editCreatorDraft(redone, next => { next.proposals = []; });
    const restored = editCreatorDraft(rejected, next => recoverCreatorServerProposal(next, result));
    assert.deepEqual(restored.proposals, [result.proposal], 'a rejected result comes back for review');
    assert.deepEqual(undo(restored).proposals, []);

    const fresh = editCreatorDraft(writingDraft(), next => { next.proposals.push(structuredClone(before)); });
    assert.deepEqual(editCreatorDraft(fresh, next => recoverCreatorServerProposal(next, result)).proposals, [result.proposal]);
    const moved = editCreatorDraft(rejected, next => { next.dossier = 'Another dossier.'; });
    assert.throws(() => editCreatorDraft(moved, next => recoverCreatorServerProposal(next, result)), /Dossier/);
});

test('an unrecorded change to the same text wins, and Undo moves on to the step before', () => {
    let draft = writingDraft();
    draft = editCreatorDraft(draft, next => { next.privateNotes = 'First'; });
    draft = editCreatorDraft(draft, next => { next.card.data.description = 'Mine'; });
    draft = unrecorded(draft, next => { next.card.data.description = 'Written later'; });
    assert.equal(draft.history.length, 1, 'the description step no longer has anything to restore');
    const undone = undo(draft);
    assert.equal(undone.card.data.description, 'Written later');
    assert.equal(undone.privateNotes, '');
});
