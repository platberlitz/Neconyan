import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fixture } from './roleplay-transactions-fixture.js';
import { fixtureProse, largeLegacyCreatorDraft } from './creator-large-draft-fixture.js';
import { withRoleplayAccount } from '../src/roleplay-store.js';
import { saveCreatorDraft, getCreatorDraft, listCreatorDrafts, packedCreatorItem } from '../src/creator/store.js';
import { CREATOR_LORE_BUDGET, CREATOR_LORE_INDEX_BUDGET, CREATOR_UNDO_LIMIT, CREATOR_UNDO_STEP_LIMIT, createCreatorDraft, creatorAssistantContext, creatorUndoSkipped, editCreatorDraft, normalizeCreatorDraft, setCreatorField, setCreatorNickname, undoCreatorDraft, validateCreatorDraft, withCreatorTextEdit } from '../public/scripts/creator/model.js';
import { CREATOR_PACK_THRESHOLD, compactCreatorDraft, isPackedCreatorDraft, packCreatorDraft, readPackedCreatorValue, unpackCreatorDraft } from '../public/scripts/creator/draft-pack.js';
import { creatorPublicationCard } from '../public/scripts/creator/embedded-book.js';
import { buildCreatorInterview } from '../public/scripts/creator/interview.js';
import { buildCreatorLoreRequest } from '../public/scripts/creator/lore-proposals.js';
import { recoverCreatorServerReply } from '../public/scripts/creator/server-generation.js';
const { acceptCreatorGeneration, runCreatorGeneration, creatorGenerationStatus, creatorGenerationSource } = await import('../src/creator/generation.js');
const { readArtifact } = await import('../src/jobs/artifacts.js');

const MiB = 1024 * 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const sha = text => createHash('sha256').update(text).digest('hex');
const locked = (f, operation) => withRoleplayAccount(f.scope, null, operation);
const draftFile = (f, id) => path.join(f.scope.directories.root, 'creator', 'drafts', `${id}.json`);
let shared;
const legacy = () => shared ??= largeLegacyCreatorDraft();

function writeLegacyFile(f, draft, revision = sha(JSON.stringify(draft))) {
    fs.mkdirSync(path.dirname(draftFile(f, draft.id)), { recursive: true });
    fs.writeFileSync(draftFile(f, draft.id), JSON.stringify({ draft, revision, updatedAt: '2026-11-30T12:00:00.000Z' }));
    return revision;
}

function writeSettings(f) {
    fs.writeFileSync(path.join(f.scope.directories.root, 'settings.json'), JSON.stringify({
        _settingsRevision: 1, main_api: 'openai', active_generation: { api: 'openai', source: 'custom', model: 'fixture' },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://127.0.0.1:6000', custom_model: 'fixture' },
    }));
}

test('The synthetic dual-lorebook draft matches the reported size', () => {
    const draft = legacy();
    const size = bytes(draft);
    assert.ok(size > 14_000_000 && size < 15_000_000, `legacy draft is ${size} bytes, about 14.5 MB`);
    const text = ['description', 'personality', 'scenario', 'first_mes', 'mes_example'].reduce((total, field) => total + draft.card.data[field].length, 0);
    assert.ok(text > 25 * 1024 && text < 27 * 1024, `character text is ${text} characters`);
    assert.equal(draft.card.data.character_book.entries.length, 200);
    assert.equal(Object.keys(draft.books[1].data.entries).length, 260);
    validateCreatorDraft(draft);
});

test('Packing keeps each lorebook once and unpacks to the exact same draft', () => {
    const draft = legacy();
    const packed = packCreatorDraft(draft);
    const plain = JSON.stringify(draft);
    const compact = JSON.stringify(packed);
    assert.ok(isPackedCreatorDraft(packed));
    assert.ok(Buffer.byteLength(compact) < 3 * MiB, `packed draft is ${Buffer.byteLength(compact)} bytes`);
    assert.ok(Buffer.byteLength(compact) * 5 < Buffer.byteLength(plain));
    const unpacked = unpackCreatorDraft(JSON.parse(compact));
    assert.equal(JSON.stringify(unpacked), plain);
    assert.equal(JSON.stringify(packCreatorDraft(draft)), compact, 'packing is deterministic, so revisions stay stable');
    // Every copy is an independent object, so editing the working book never edits its baseline.
    unpacked.books[1].data.entries[0].content = 'Changed';
    assert.notEqual(unpacked.books[1].original.entries[0].content, 'Changed');
    assert.equal(readPackedCreatorValue(packed, ['card', 'data', 'name']), 'Mira Vale');
    assert.equal(readPackedCreatorValue(packed, ['source', 'avatar']), 'Mira.png');
    assert.equal(readPackedCreatorValue(packed, ['missing', 'path']), undefined);
    assert.equal(unpackCreatorDraft(draft), draft, 'older plain drafts pass through');
});

test('Packing round-trips awkward values and rejects damaged packs', () => {
    const repeated = { note: '\u0000 starts with the marker', text: 'x'.repeat(200) };
    const value = { a: repeated, b: structuredClone(repeated), list: [repeated, null, 1.5, true, '\u0000\u0000', ''], ['__proto__']: { kept: 'x'.repeat(100) }, gone: undefined, nan: Number.NaN };
    assert.ok(Object.hasOwn(value, '__proto__'));
    const packed = packCreatorDraft(value);
    const unpacked = unpackCreatorDraft(JSON.parse(JSON.stringify(packed)));
    assert.equal(JSON.stringify(unpacked), JSON.stringify(value));
    assert.equal(Object.getPrototypeOf(unpacked), Object.prototype);
    assert.ok(Object.hasOwn(unpacked, '__proto__'));
    assert.notEqual(unpacked.a, unpacked.b);
    assert.throws(() => unpackCreatorDraft({ $creatorPack: 1, table: ['\u00000'], root: '\u00000' }), /damaged/);
    assert.throws(() => unpackCreatorDraft({ $creatorPack: 1, table: [], root: '\u00007' }), /damaged/);
    assert.throws(() => unpackCreatorDraft(packed, { limit: 64 }), /too large/);
});

test('Ordinary drafts stay in the plain format older versions read; only huge ones are packed', t => {
    const f = fixture(t);
    const small = createCreatorDraft({ id: 'small', card: { data: { name: 'Mira' } } });
    small.books.push({ id: 'book', name: 'City', mode: 'linked', data: { entries: { 0: { uid: 0, key: ['dock'], content: 'Lore '.repeat(400) } } }, original: { entries: { 0: { uid: 0, key: ['dock'], content: 'Lore '.repeat(400) } } }, revision: 'r' });
    const plain = compactCreatorDraft(small);
    assert.ok(!isPackedCreatorDraft(plain));
    assert.notEqual(plain, small, 'the stored form is a snapshot');
    assert.deepEqual(plain, JSON.parse(JSON.stringify(small)));
    const saved = locked(f, lease => saveCreatorDraft(lease, plain, null));
    const file = JSON.parse(fs.readFileSync(draftFile(f, 'small'), 'utf8'));
    assert.ok(!isPackedCreatorDraft(file.draft), 'an older version can list and open it');
    assert.equal(file.draft.card.data.name, 'Mira');
    assert.ok(validateCreatorDraft(file.draft));
    assert.equal(file.revision, saved.revision);
    assert.ok(!isPackedCreatorDraft(packedCreatorItem(locked(f, lease => getCreatorDraft(lease, 'small'))).draft));

    const huge = legacy();
    assert.ok(JSON.stringify(huge).length > CREATOR_PACK_THRESHOLD);
    const stored = compactCreatorDraft(huge);
    assert.ok(isPackedCreatorDraft(stored));
    const hugeSaved = locked(f, lease => saveCreatorDraft(lease, stored, null));
    assert.ok(isPackedCreatorDraft(JSON.parse(fs.readFileSync(draftFile(f, huge.id), 'utf8')).draft));
    assert.equal(JSON.stringify(locked(f, lease => getCreatorDraft(lease, huge.id)).draft), JSON.stringify(huge));
    assert.equal(hugeSaved.revision, sha(JSON.stringify(huge)));

    const portraits = createCreatorDraft({ id: 'portraits' });
    portraits.media = [{ id: 'a', dataUrl: `data:image/png;base64,${fixtureProse(1, 5 * MiB)}` }];
    assert.ok(!isPackedCreatorDraft(compactCreatorDraft(portraits)), 'a draft that packs poorly stays plain');
});

test('A bloated saved draft is compacted on open without changing its revision, entries or Review baseline', t => {
    const f = fixture(t);
    const draft = legacy();
    const revision = writeLegacyFile(f, draft);
    const before = fs.statSync(draftFile(f, draft.id)).size;
    assert.equal(locked(f, lease => listCreatorDrafts(lease))[0].name, 'Mira Vale');
    const opened = locked(f, lease => getCreatorDraft(lease, draft.id));
    assert.equal(opened.revision, revision, 'open tabs keep saving against the same revision');
    assert.equal(JSON.stringify(opened.draft), JSON.stringify(draft));
    const after = fs.statSync(draftFile(f, draft.id)).size;
    assert.ok(after < 3 * MiB && after * 5 < before, `file shrank from ${before} to ${after} bytes`);
    assert.ok(isPackedCreatorDraft(JSON.parse(fs.readFileSync(draftFile(f, draft.id), 'utf8')).draft));
    assert.equal(locked(f, lease => listCreatorDrafts(lease))[0].name, 'Mira Vale');
    assert.deepEqual(creatorPublicationCard(opened.draft, { ccv3: true }), creatorPublicationCard(draft, { ccv3: true }));
    assert.equal(opened.draft.books[0].original.originalData.entries.length, 200);
    assert.equal(Object.keys(opened.draft.books[1].original.entries).length, 260);

    const reopened = locked(f, lease => getCreatorDraft(lease, draft.id));
    assert.equal(JSON.stringify(reopened.draft), JSON.stringify(draft));
    assert.ok(bytes(packedCreatorItem(reopened)) < 3 * MiB, '/get answers with the compact form');

    const edited = editCreatorDraft(opened.draft, next => { next.books[1].data.entries[7].content = 'A rewritten harbour record.'; });
    assert.equal(edited.history.length, 1);
    const payload = { draft: packCreatorDraft(edited), expectedRevision: opened.revision };
    assert.ok(bytes(payload) < 3 * MiB, `save request is ${bytes(payload)} bytes`);
    const saved = locked(f, lease => saveCreatorDraft(lease, JSON.parse(JSON.stringify(payload.draft)), payload.expectedRevision));
    assert.notEqual(saved.revision, revision);
    const stored = locked(f, lease => getCreatorDraft(lease, draft.id)).draft;
    assert.equal(stored.books[1].data.entries[7].content, 'A rewritten harbour record.');
    assert.equal(stored.books[1].original.entries[7].content, draft.books[1].original.entries[7].content, 'Review still shows the edit');
    assert.equal(undoCreatorDraft(stored).books[1].data.entries[7].content, draft.books[1].data.entries[7].content);
    const stale = editCreatorDraft(opened.draft, next => { next.card.data.name = 'Mira of the old tab'; });
    assert.throws(() => locked(f, lease => saveCreatorDraft(lease, packCreatorDraft(stale), revision)), error => error.code === 'CREATOR_CONFLICT');
});

test('Undo stores only what changed and caps the older steps', () => {
    const draft = legacy();
    let typed = draft;
    for (let index = 1; index <= 40; index++) typed = withCreatorTextEdit('description', () => setCreatorField(typed, 'description', `${draft.card.data.description} ${'more '.repeat(index)}`));
    assert.equal(typed.history.length, 1);
    assert.ok(bytes(typed.history) < 32 * 1024, `typing undo is ${bytes(typed.history)} bytes`);
    assert.ok(bytes(typed) < bytes(draft) + 64 * 1024, `draft with undo is ${bytes(typed)} bytes`);
    const undone = undoCreatorDraft(typed);
    assert.equal(undone.card.data.description, draft.card.data.description);
    for (const key of new Set([...Object.keys(undone), ...Object.keys(draft)])) {
        if (key !== 'future') assert.ok(JSON.stringify(undone[key]) === JSON.stringify(draft[key]), `${key} is restored exactly`);
    }
    assert.equal(undoCreatorDraft(undone, true).card.data.description, typed.card.data.description);

    const rewritten = editCreatorDraft(draft, next => {
        for (const entry of Object.values(next.books[1].data.entries)) entry.content = `${entry.content} Revised.`;
    });
    assert.equal(rewritten.history.length, 1, 'the newest step is kept even when it is larger than the older-step cap');
    assert.equal(creatorUndoSkipped(rewritten), null);
    assert.equal(creatorUndoSkipped(typed), null);
    assert.equal(undoCreatorDraft(rewritten).books[1].data.entries[0].content, draft.books[1].data.entries[0].content);

    let stepped = draft;
    for (let index = 0; index < 50; index++) {
        stepped = editCreatorDraft(stepped, next => {
            for (let uid = index * 5; uid < index * 5 + 5; uid++) next.books[1].data.entries[uid].content = `Step ${index} entry ${uid}`;
        });
    }
    const olderBytes = Buffer.byteLength(JSON.stringify(stepped.history.slice(0, -1)));
    assert.ok(stepped.history.length > 10 && stepped.history.length < 50, `${stepped.history.length} steps kept`);
    assert.ok(olderBytes <= CREATOR_UNDO_LIMIT + stepped.history.length * 64, `${olderBytes} bytes kept`);
    assert.equal(undoCreatorDraft(stepped).books[1].data.entries[249].content, draft.books[1].data.entries[249].content);
});

/** About 1.4 MB of lorebook, the size the review used. */
function bigBook(id = 'big', entries = 200, bytes = 7000) {
    return { id, name: 'Big archive', mode: 'copy', original: null, revision: null, data: { entries: Object.fromEntries(Array.from({ length: entries }, (_, uid) => [uid, { uid, key: [`place ${uid}`], comment: `Place ${uid}`, content: fixtureProse(uid + 1, bytes) }])) } };
}

test('Deleting a large lorebook can be undone and redone', () => {
    let draft = createCreatorDraft({ id: 'delete-big' });
    draft = editCreatorDraft(draft, next => { next.dossier = 'a'; });
    draft = editCreatorDraft(draft, next => { next.books.push(bigBook()); });
    const kept = structuredClone(draft.books[0]);
    const removed = editCreatorDraft(draft, next => { next.books = []; });
    assert.equal(creatorUndoSkipped(removed), null);
    assert.equal(removed.history.length, 3, 'older steps stay when the newest is large');
    const restored = undoCreatorDraft(removed);
    assert.deepEqual(restored.books, [kept]);
    assert.equal(restored.future.length, 1);
    assert.equal(creatorUndoSkipped(restored), null);
    assert.deepEqual(undoCreatorDraft(restored, true).books, []);
    const before = undoCreatorDraft(restored);
    assert.deepEqual(before.books, []);
    assert.equal(before.dossier, 'a');
});

test('Adding a large lorebook can be undone and then redone', () => {
    let draft = createCreatorDraft({ id: 'add-big' });
    draft = editCreatorDraft(draft, next => { next.dossier = 'a'; });
    const added = editCreatorDraft(draft, next => { next.books.push(bigBook()); });
    const undone = undoCreatorDraft(added);
    assert.deepEqual(undone.books, []);
    assert.equal(undone.future.length, 1, 'the redo step for the book is kept');
    assert.equal(creatorUndoSkipped(undone), null);
    const redone = undoCreatorDraft(undone, true);
    assert.deepEqual(redone.books, added.books);
    assert.equal(redone.history.length, 2);
});

test('A change over the per-step limit goes in without wiping the steps before it', () => {
    const huge = bigBook('huge', 1300, 7000);
    assert.ok(Buffer.byteLength(JSON.stringify(huge)) > CREATOR_UNDO_STEP_LIMIT);
    let draft = createCreatorDraft({ id: 'huge-step' });
    draft = editCreatorDraft(draft, next => { next.books.push(huge); });
    assert.equal(creatorUndoSkipped(draft), null, 'adding stores only a small removal step');
    draft = editCreatorDraft(draft, next => { next.dossier = 'a'; });
    draft = editCreatorDraft(draft, next => { next.dossier = 'ab'; });

    const removed = editCreatorDraft(draft, next => { next.books = []; });
    assert.equal(creatorUndoSkipped(removed), 'undo');
    assert.equal(removed.history.length, 2, 'the Dossier steps survive');
    const undone = undoCreatorDraft(removed);
    assert.equal(undone.dossier, 'a');
    assert.deepEqual(undone.books, []);
    assert.equal(undoCreatorDraft(undone).dossier, '');

    const empty = undoCreatorDraft(undoCreatorDraft(undoCreatorDraft(draft)));
    assert.deepEqual(empty.books, []);
    assert.equal(creatorUndoSkipped(empty), 'redo');
    assert.equal(empty.future.length, 2, 'the Dossier redo steps survive');
    assert.equal(undoCreatorDraft(empty, true).dossier, 'a');
});

test('Undo keeps the current tab and restores a removed book exactly', () => {
    let draft = createCreatorDraft({ id: 'tabs' });
    draft.books.push({ id: 'book', name: 'Book', mode: 'copy', data: { entries: { 0: { uid: 0, content: 'Kept' } } }, original: null, revision: null });
    draft = editCreatorDraft(draft, next => { next.card.data.name = 'Mira'; next.view.section = 'identity'; });
    draft = editCreatorDraft(draft, next => { next.books = []; });
    draft.view.section = 'lore';
    const undone = undoCreatorDraft(draft);
    assert.equal(undone.view.section, 'lore');
    assert.deepEqual(undone.books[0].data.entries[0], { uid: 0, content: 'Kept' });
    const twice = undoCreatorDraft(undone);
    assert.equal(twice.card.data.name, '');
    assert.equal(twice.view.section, 'lore');
    assert.equal(undoCreatorDraft(undoCreatorDraft(twice, true), true).books.length, 0);
});

test('Whole-draft undo steps from older versions become small patches', () => {
    const current = structuredClone(legacy());
    const previous = { ...structuredClone(current), history: undefined, future: undefined };
    current.card.data.description = 'A short replacement description.';
    current.history = [previous];
    assert.ok(bytes(current) > 27 * MiB, `legacy draft with undo is ${bytes(current)} bytes`);
    const normalized = normalizeCreatorDraft(current);
    assert.equal(normalized.history.length, 1);
    assert.ok(bytes(normalized.history) < 32 * 1024, `migrated undo is ${bytes(normalized.history)} bytes`);
    assert.ok(bytes(packCreatorDraft(normalized)) < 3 * MiB);
    const undone = undoCreatorDraft(normalized);
    assert.equal(undone.card.data.description, legacy().card.data.description);
    assert.equal(normalizeCreatorDraft(normalized), normalized, 'patch histories are left as they are');
});

test('A large-lorebook Interview server request stays far under the 8 MiB job limit', async t => {
    const f = fixture(t);
    writeSettings(f);
    const saved = locked(f, lease => saveCreatorDraft(lease, packCreatorDraft(legacy()), null));
    const question = 'What do you keep in the harbour archive?';
    const messages = buildCreatorInterview(saved.draft, question, { speaker: 'character' });
    const { job } = acceptCreatorGeneration(f.scope, { id: saved.draft.id, expectedRevision: saved.revision, submissionKey: 'interview-one', acknowledgement: { settingsRevision: 1 }, messages, recovery: { kind: 'interview', question, speaker: 'character' } });
    const input = readArtifact(f.scope.directories, job.id, 'creator-input');
    const size = bytes(input);
    assert.ok(size < 256 * 1024, `Interview job input is ${size} bytes`);
    const lore = JSON.stringify(JSON.parse(messages[1].content).character.lorebooks).length;
    assert.ok(lore <= CREATOR_LORE_BUDGET + CREATOR_LORE_INDEX_BUDGET + 1024, `the prompt carries ${lore} characters of lorebook`);
    assert.equal(input.draftId, saved.draft.id);
    assert.equal(input.revision, saved.revision);
    assert.deepEqual(input.draft.books, []);
    assert.equal(input.draft.card.data.character_book, undefined);
    assert.ok(!JSON.stringify(input.draft).includes('originalData'));
    assert.equal(JSON.parse(messages[1].content).character.lorebooks.length, 1, 'the linked and embedded copies of one book are sent once');
    await runCreatorGeneration({ directories: f.scope.directories, owner: job.owner, job, signal: new AbortController().signal, progress: async () => {} }, { generate: async () => ({ text: 'Ledgers, mostly.' }) });
    const result = creatorGenerationStatus(f.scope, { id: saved.draft.id, jobId: job.id }).result;
    const recovered = recoverCreatorServerReply(saved.draft, result);
    assert.deepEqual(recovered.interview.turns.map(turn => turn.text), [question, 'Ledgers, mostly.']);
});

test('Lore recovery keeps only its target book in the job snapshot', () => {
    const draft = legacy();
    const source = creatorGenerationSource(draft, { kind: 'lore', bookId: 'linked-book' });
    assert.deepEqual(source.books.map(book => book.id), ['linked-book']);
    assert.equal(source.books[0].original, undefined);
    assert.equal(JSON.stringify(source.books[0].data), JSON.stringify(draft.books[1].data));
    const messages = buildCreatorLoreRequest(draft, 'linked-book', 'Add a lighthouse.');
    const context = JSON.parse(messages[1].content).context;
    assert.deepEqual(context.lorebooks, [], 'entries already sent as the target book are not repeated as context');
    assert.ok(bytes({ draft: source, messages }) < 6 * MiB);
});

test('Assistant context lists each lorebook entry once', () => {
    const draft = legacy();
    const context = creatorAssistantContext(draft, { loreBudget: Infinity });
    assert.equal(context.lorebooks.length, 1);
    assert.equal(context.lorebooks[0].name, 'Harbour Archive');
    assert.equal(context.lorebooks[0].entries.length, 260);
    assert.equal(context.lorebookNote, undefined);
    const separate = structuredClone(draft);
    separate.books[1].name = 'Second Archive';
    const split = creatorAssistantContext(separate, { loreBudget: Infinity });
    assert.deepEqual(split.lorebooks.map(book => [book.name, book.entries.length]), [['Harbour Archive', 200], ['Second Archive', 60]]);
});

const counted = lorebooks => lorebooks.reduce((sum, book) => sum + book.entries.length + (book.index?.length ?? 0) + (book.unlisted ?? 0), 0);
const listedUids = lorebooks => lorebooks.flatMap(book => book.entries.map(entry => entry.uid));
const indexedUids = lorebooks => lorebooks.flatMap(book => (book.index ?? []).map(entry => entry.uid));

test('A huge lorebook sends always-on and relevant entries in full and lists the rest by title', () => {
    const draft = structuredClone(legacy());
    const linked = draft.books[1].data.entries;
    for (const uid of [250, 251]) linked[uid].constant = true;
    linked[252].agentBlacklisted = true;
    draft.card.data.description += ' She still owes a debt at alias 42.';
    const context = creatorAssistantContext(draft, { focus: 'Tell me about place 7 and the storm over place 120.' });
    const size = JSON.stringify(context.lorebooks).length;
    assert.ok(size <= CREATOR_LORE_BUDGET + CREATOR_LORE_INDEX_BUDGET + 1024, `lorebook text is ${size} characters`);
    assert.match(context.lorebookNote, /too large to send whole/);
    assert.equal(context.lorebooks.length, 1);
    assert.equal(counted(context.lorebooks), 259, 'every entry except the hidden one is sent, listed or counted');
    const full = listedUids(context.lorebooks);
    for (const uid of [250, 251, 7, 120, 42]) assert.ok(full.includes(uid), `entry ${uid} is sent in full`);
    assert.ok(!full.includes(1) && !full.includes(10) && !full.includes(70), '"place 7" does not pull in place 70 or place 1');
    assert.deepEqual(full, [...full].sort((a, b) => a - b), 'entries keep their book order');
    assert.ok(indexedUids(context.lorebooks).includes(0));
    assert.ok(!full.includes(252) && !indexedUids(context.lorebooks).includes(252), 'entries hidden from agents never appear');
    const listing = context.lorebooks[0].index[0];
    assert.deepEqual(Object.keys(listing), ['uid', 'comment', 'key']);
    assert.equal(listing.content, undefined);
    const whole = creatorAssistantContext(draft, { loreBudget: Infinity });
    assert.equal(counted(whole.lorebooks), 259);
});

test('Small lorebooks pass through whole and words match only as whole words', () => {
    const draft = createCreatorDraft({ id: 'small', card: { data: { name: 'Mira', description: 'Mira keeps the harbour.' } } });
    draft.books.push({ id: 'book', name: 'Harbour', mode: 'linked', revision: null, data: { entries: {
        0: { uid: 0, key: ['harbour'], comment: 'Harbour', content: 'Salt and rope.' },
        1: { uid: 1, key: ['港口'], comment: 'Port', content: 'A port in the east.' },
        2: { uid: 2, key: ['oath'], comment: 'Oath', content: 'A promise.', agentBlacklisted: true },
        3: { uid: 3, key: ['lighthouse'], comment: 'Lighthouse', content: 'Lamp oil. '.repeat(50) },
    } } });
    const context = creatorAssistantContext(draft, { focus: 'anything' });
    assert.deepEqual(context.lorebooks, [{ name: 'Harbour', owned: 'card', entries: [
        { uid: 0, comment: 'Harbour', key: ['harbour'], content: 'Salt and rope.' },
        { uid: 1, comment: 'Port', key: ['港口'], content: 'A port in the east.' },
        { uid: 3, comment: 'Lighthouse', key: ['lighthouse'], content: 'Lamp oil. '.repeat(50) },
    ] }]);
    assert.equal(context.lorebookNote, undefined);
    const tight = creatorAssistantContext(draft, { loreBudget: 200, focus: '我想去港口看看' });
    assert.deepEqual(listedUids(tight.lorebooks), [0, 1], 'the character text and a question without spaces both match');
    assert.deepEqual(indexedUids(tight.lorebooks), [3]);
    const harbours = creatorAssistantContext({ ...draft, card: { data: { name: 'Mira', description: 'Harbourmaster.' } } }, { loreBudget: 200 });
    assert.deepEqual(listedUids(harbours.lorebooks), [], 'a key inside a longer word does not match');
    assert.deepEqual(indexedUids(harbours.lorebooks), [0, 1, 3]);
});

test('One-character keys match in scripts without spaces, and marks stay part of their word', () => {
    const draft = createCreatorDraft({ id: 'scripts', card: { data: { name: 'Mira' } } });
    draft.books.push({ id: 'book', name: 'Words', mode: 'linked', revision: null, data: { entries: {
        0: { uid: 0, key: ['猫'], comment: '', content: 'A cat. '.repeat(40) },
        1: { uid: 1, key: ['राम'], comment: '', content: 'A name. '.repeat(40) },
        2: { uid: 2, key: ['ก'], comment: '', content: 'A letter. '.repeat(25) },
        3: { uid: 3, key: ['a'], comment: '', content: 'A letter. '.repeat(25) },
    } } });
    const cats = creatorAssistantContext(draft, { loreBudget: 400, focus: '猫が好き' });
    assert.deepEqual(listedUids(cats.lorebooks), [0]);
    const names = creatorAssistantContext(draft, { loreBudget: 400, focus: 'रामा आया' });
    assert.deepEqual(listedUids(names.lorebooks), [], 'राम does not match inside रामा');
    const named = creatorAssistantContext(draft, { loreBudget: 400, focus: 'राम आया' });
    assert.deepEqual(listedUids(named.lorebooks), [1]);
    const thai = creatorAssistantContext(draft, { loreBudget: 400, focus: 'ไก่' });
    assert.deepEqual(listedUids(thai.lorebooks), [2]);
    const latin = creatorAssistantContext(draft, { loreBudget: 400, focus: 'a cat' });
    assert.deepEqual(listedUids(latin.lorebooks), [], 'one Latin letter is too short to count');
});

test('A lorebook entry keyed by the Character name counts as relevant to the character', () => {
    const draft = createCreatorDraft({ id: 'nickname', card: { data: { name: 'Mira Vale', description: 'A shipwright.' } } });
    draft.books.push({ id: 'book', name: 'People', mode: 'linked', revision: null, data: { entries: {
        0: { uid: 0, key: ['Miri'], comment: 'Miri', content: 'Her friends call her this. '.repeat(5) },
        1: { uid: 1, key: ['harbour'], comment: 'Harbour', content: 'Salt and rope. '.repeat(20) },
    } } });
    const before = creatorAssistantContext(draft, { loreBudget: 300 });
    assert.deepEqual(listedUids(before.lorebooks), []);
    setCreatorNickname(draft.card, 'Miri');
    const named = creatorAssistantContext(draft, { loreBudget: 300 });
    assert.equal(named.character.nickname, 'Miri');
    assert.deepEqual(listedUids(named.lorebooks), [0]);
    assert.deepEqual(indexedUids(named.lorebooks), [1]);
});
