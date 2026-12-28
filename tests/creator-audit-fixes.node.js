import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import express from 'express';
import apiBodyErrorMiddleware, { apiBodyError } from '../src/middleware/api-body-errors.js';
import { PAYLOAD_TOO_LARGE_MESSAGE, parseJsonResponse, readJsonResponse, responseErrorMessage } from '../public/scripts/json-response.js';
import { anyAbortSignal } from '../public/scripts/creator/abort-signals.js';
import { CREATOR_AUTOSAVE_DELAY, CREATOR_AUTOSAVE_MAX_WAIT, creatorAutosaveDelay } from '../public/scripts/creator/autosave.js';
import { createCreatorDraft, editCreatorDraft } from '../public/scripts/creator/model.js';
import { parseCreatorLoreProposal } from '../public/scripts/creator/lore-proposals.js';
import { creatorPublicationCard } from '../public/scripts/creator/embedded-book.js';
import { creatorCardExport } from '../public/scripts/creator/export.js';
import { reviseScratchpadCreatorDraft, scratchpadCreatorDraft } from '../public/scripts/creator/scratchpad-draft.js';
import { mergeCreatorServerProposal } from '../public/scripts/creator/server-merge.js';

const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

async function listen(app) {
    const server = await new Promise(resolve => { const value = app.listen(0, '127.0.0.1', () => resolve(value)); });
    return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test('API body errors answer in JSON instead of an HTML page', async t => {
    const app = express();
    // Express's own fallback logs every error outside the test environment.
    app.set('env', 'test');
    app.use('/api/creator', express.json({ limit: '1kb' }));
    app.post('/api/creator/save', (request, response) => response.json({ ok: true }));
    app.use('/page', express.json({ limit: '1kb' }));
    app.post('/page', (request, response) => response.json({ ok: true }));
    app.use(apiBodyErrorMiddleware());
    const server = await listen(app);
    t.after(server.close);
    const post = (path, body) => fetch(server.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });

    const large = await post('/api/creator/save', JSON.stringify({ text: 'x'.repeat(4096) }));
    assert.equal(large.status, 413);
    assert.match(large.headers.get('content-type'), /application\/json/);
    assert.equal(large.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await large.json(), { error: PAYLOAD_TOO_LARGE_MESSAGE, message: PAYLOAD_TOO_LARGE_MESSAGE, code: 'PAYLOAD_TOO_LARGE' });

    const broken = await post('/api/creator/save', '{"draft":');
    assert.equal(broken.status, 400);
    assert.equal((await broken.json()).code, 'INVALID_JSON');

    assert.deepEqual(await (await post('/api/creator/save', '{"draft":{}}')).json(), { ok: true });
    // Pages outside the API keep Express's own error handling.
    const page = await post('/page', JSON.stringify({ text: 'x'.repeat(4096) }));
    assert.equal(page.status, 413);
    assert.doesNotMatch(page.headers.get('content-type'), /json/);

    assert.equal(apiBodyError({ type: 'entity.too.large' }).status, 413);
    assert.equal(apiBodyError(new Error('Other')), null);
    assert.equal(apiBodyError(null), null);
    const main = source('../src/server-main.js');
    assert.match(main, /function applyHtmlErrorMiddleware\(\) \{\s+app\.use\(apiBodyErrorMiddleware\(\)\);/);
});

test('responses that are not JSON become plain errors that keep the HTTP status', async () => {
    const html = '<html><body><h1>413 Request Entity Too Large</h1></body></html>';
    assert.deepEqual(await readJsonResponse(new Response(html, { status: 413 })), { data: null, readable: false });
    assert.deepEqual(await readJsonResponse(new Response('', { status: 200 })), { data: null, readable: false });
    assert.deepEqual(await readJsonResponse(new Response('{"ok":true}')), { data: { ok: true }, readable: true });
    assert.deepEqual(await readJsonResponse({ ok: true, status: 200, json: async () => ({ ok: true }) }), { data: { ok: true }, readable: true });
    assert.deepEqual(await readJsonResponse({ ok: false, status: 413, json: async () => { throw new SyntaxError('The string did not match the expected pattern.'); } }), { data: null, readable: false });

    assert.equal(responseErrorMessage(new Response(null, { status: 413 }), null), PAYLOAD_TOO_LARGE_MESSAGE);
    assert.equal(responseErrorMessage(new Response(null, { status: 502 }), null, 'Catelier could not finish this request.'), 'Catelier could not finish this request. The server answered with HTTP 502.');
    assert.equal(responseErrorMessage(new Response(null, { status: 409 }), { message: 'Saved elsewhere.' }), 'Saved elsewhere.');
    assert.equal(responseErrorMessage(new Response(null, { status: 400 }), { error: { message: 'Bad key.' } }), 'Bad key.');
    assert.equal(responseErrorMessage(new Response(null, { status: 200 }), null, 'Unreadable.'), 'Unreadable.');

    await assert.rejects(parseJsonResponse(new Response(html, { status: 413 })), { message: PAYLOAD_TOO_LARGE_MESSAGE, status: 413, code: 'PAYLOAD_TOO_LARGE' });
    await assert.rejects(parseJsonResponse(new Response('<html>Bad gateway</html>', { status: 502 })), { message: 'The server answered in a form that could not be read. The server answered with HTTP 502.', status: 502, code: 'UNREADABLE_RESPONSE' });
    await assert.rejects(parseJsonResponse(new Response('<html></html>', { status: 200 })), { message: 'The server answered in a form that could not be read.', code: 'UNREADABLE_RESPONSE' });
    assert.deepEqual(await parseJsonResponse(new Response('{"error":"Nope"}', { status: 500 })), { error: 'Nope' });

    const client = source('../public/scripts/custom-request.js');
    assert.doesNotMatch(client, /await response\.json\(\)/);
});

test('combined abort signals work without AbortSignal.any', () => {
    const first = new AbortController();
    const second = new AbortController();
    const combined = anyAbortSignal([first.signal, null, second.signal], { any: null });
    assert.equal(combined.aborted, false);
    second.abort('stop');
    assert.equal(combined.aborted, true);
    assert.equal(combined.reason, 'stop');

    const early = new AbortController();
    early.abort('early');
    const already = anyAbortSignal([new AbortController().signal, early.signal], { any: null });
    assert.equal(already.aborted, true);
    assert.equal(already.reason, 'early');

    const only = new AbortController();
    assert.equal(anyAbortSignal([undefined, only.signal], { any: null }), only.signal);
    let used = false;
    anyAbortSignal([first.signal, second.signal], { any: signals => { used = signals.length === 2; return first.signal; } });
    assert.equal(used, true);
    for (const file of ['../public/scripts/creator/assistant.js', '../public/scripts/creator/server-generation.js']) {
        assert.doesNotMatch(source(file), /AbortSignal\.any\(|\.toReversed\(/);
    }
});

test('autosave waits for a pause but never longer than its cap', () => {
    assert.equal(CREATOR_AUTOSAVE_DELAY, 500);
    assert.equal(CREATOR_AUTOSAVE_MAX_WAIT, 5000);
    assert.equal(creatorAutosaveDelay(1000, 1000), 500);
    assert.equal(creatorAutosaveDelay(1000, 5000), 500);
    assert.equal(creatorAutosaveDelay(1000, 5800), 200);
    assert.equal(creatorAutosaveDelay(1000, 9000), 0);
    // Typing every 300 ms keeps pushing the plain debounce back; the cap still saves within five seconds.
    const start = 0;
    let saved = null;
    let timer = null;
    for (let now = start; now < 20000 && saved === null; now += 300) {
        if (timer !== null && timer <= now) saved = timer;
        else timer = now + creatorAutosaveDelay(start, now);
    }
    assert.ok(saved !== null && saved <= start + CREATOR_AUTOSAVE_MAX_WAIT, `saved at ${saved}`);
});

test('the Catelier page and its preload use the same stylesheet address', () => {
    assert.match(source('../public/scripts/neconyan-tabs.js'), /href: 'css\/neconyan-creator\.css'/);
    assert.match(source('../public/index.html'), /href="css\/neconyan-creator\.css"/);
});

function loreDraft() {
    const draft = createCreatorDraft({ id: 'lore', card: { data: { name: 'Mira' } } });
    draft.dossier = 'Mira works at Saltmere Docks with her aunt Hesper.';
    draft.writing = { loreBrackets: false };
    draft.books.push({ id: 'book', name: 'Harbour', mode: 'linked', revision: 'r', data: { entries: {
        0: { uid: 0, comment: 'Saltmere Docks', key: ['Saltmere', 'the docks'], keysecondary: [], content: 'Old docks.', constant: false },
    } } });
    return draft;
}

test('Dossier extraction skips concepts the book already holds', () => {
    const draft = loreDraft();
    const output = JSON.stringify({ description: null, coverage: ['From the Dossier'], entries: [
        { uid: null, title: '  saltmere   DOCKS ', keys: ['Harbour front'], content: 'Again.', constant: false },
        { uid: null, title: 'The yard', keys: ['the docks', 'SALTMERE'], content: 'Same keys.', constant: false },
        { uid: null, title: 'Hesper', keys: ['Hesper', 'Aunt Hesper'], content: 'Her aunt.', constant: false },
        { uid: null, title: 'Aunt', keys: ['hesper'], content: 'Repeated in one reply.', constant: false },
    ] });
    const proposal = parseCreatorLoreProposal(draft, 'book', output, 'keep', 'dossier');
    assert.deepEqual(Object.values(proposal.data.entries).map(entry => entry.comment), ['Saltmere Docks', 'Hesper']);
    assert.deepEqual(proposal.coverage, ['From the Dossier', 'Skipped because this book already covers them: saltmere   DOCKS, The yard, Aunt.']);
    const repeated = JSON.stringify({ description: null, coverage: [], entries: [{ uid: null, title: 'Saltmere Docks', keys: ['Saltmere'], content: 'Again.', constant: false }] });
    assert.throws(() => parseCreatorLoreProposal(draft, 'book', repeated, 'keep', 'dossier'), /already in this book/);
    // Ordinary lore writing may still add a related entry on purpose.
    const card = parseCreatorLoreProposal(draft, 'book', repeated, 'keep', 'card');
    assert.equal(Object.keys(card.data.entries).length, 2);
});

test('published and exported cards drop empty tag and greeting rows the editor added', () => {
    const draft = createCreatorDraft({ id: 'rows', card: { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Mira', tags: ['harbour', ''], alternate_greetings: ['Hello.'], extensions: {} } } });
    // An imported list the author never touched keeps its exact shape.
    assert.deepEqual(creatorPublicationCard(draft).data.tags, ['harbour', '']);
    const edited = editCreatorDraft(draft, next => {
        next.card.data.tags.push('  ');
        next.card.data.alternate_greetings.push('', '   ', 'Second.');
        next.card.data.group_only_greetings = [''];
    });
    assert.deepEqual(edited.card.data.alternate_greetings, ['Hello.', '', '   ', 'Second.']);
    const card = creatorPublicationCard(edited);
    assert.deepEqual(card.data.tags, ['harbour']);
    assert.deepEqual(card.data.alternate_greetings, ['Hello.', 'Second.']);
    assert.deepEqual(card.data.group_only_greetings, []);
    assert.deepEqual(creatorPublicationCard(edited, { ccv3: true }).data.alternate_greetings, ['Hello.', 'Second.']);
    const exported = creatorCardExport(edited);
    assert.deepEqual(exported.data.tags, ['harbour']);
    assert.deepEqual(exported.data.alternate_greetings, ['Hello.', 'Second.']);
});

test('reapplying an edited Scratchpad proposal updates the draft it created', () => {
    const proposed = { type: 'creator', action: 'create', name: 'Mira', dossier: 'She repairs ships.', fields: { description: 'A shipwright.' } };
    const created = scratchpadCreatorDraft(proposed, 'scratchpad-one');
    const worked = editCreatorDraft(created, next => { next.card.data.personality = 'Patient.'; next.card.data.scenario = 'At the docks.'; });
    assert.equal(reviseScratchpadCreatorDraft(worked, proposed, structuredClone(proposed)), null);
    const edited = { ...proposed, name: 'Mira Vale', dossier: 'She repairs ships and sails.', fields: { description: 'A shipwright.', scenario: 'At sea.' } };
    const revised = reviseScratchpadCreatorDraft(worked, proposed, edited);
    assert.equal(revised.card.data.name, 'Mira Vale');
    assert.equal(revised.dossier, 'She repairs ships and sails.');
    assert.equal(revised.card.data.scenario, 'At sea.');
    assert.equal(revised.card.data.personality, 'Patient.');
    assert.equal(revised.card.data.description, 'A shipwright.');
    assert.equal(revised.history.length, worked.history.length + 1);
    const nicknamed = reviseScratchpadCreatorDraft(worked, proposed, { ...proposed, fields: { ...proposed.fields, nickname: '  Miri ' } });
    assert.equal(nicknamed.card.data.nickname, '  Miri ');
    const cleared = reviseScratchpadCreatorDraft(nicknamed, { ...proposed, fields: { ...proposed.fields, nickname: 'Miri' } }, proposed);
    assert.equal(cleared, null, 'leaving a field out of the edit keeps what the draft has');

    const changes = source('../public/scripts/scratchpad/changes.js');
    assert.match(changes, /reviseScratchpadCreatorDraft\(existing\.draft, change, value\)/);
    assert.match(changes, /expectedRevision: existing\.revision/);
});

test('server proposals merge with answers, notes and accepted fields made while waiting', () => {
    const before = {
        id: 'p', kind: 'conversion', note: '', answers: {}, questions: ['Where is her yard?'], coverage: [],
        plan: { phase: 'fields', next: 1, steps: [{ fields: ['name'] }, { fields: ['description'] }], before: { name: '', description: '' }, accepted: {} },
        changes: [{ field: 'name', before: '', after: 'Mira' }],
    };
    const current = structuredClone(before);
    current.note = 'Keep it short';
    current.answers = { 'Where is her yard?': 'Saltmere' };
    current.changes = [];
    current.plan.before.name = 'Mira';
    current.plan.accepted.name = 'Mira';
    const written = structuredClone(before);
    written.plan.next = 2;
    written.changes.push({ field: 'description', before: '', after: 'She repairs ships.' });
    written.coverage = ['Her trade'];
    const merged = mergeCreatorServerProposal(current, before, written);
    assert.equal(merged.note, 'Keep it short');
    assert.deepEqual(merged.answers, { 'Where is her yard?': 'Saltmere' });
    assert.deepEqual(merged.questions, ['Where is her yard?']);
    assert.deepEqual(merged.changes.map(change => change.field), ['description']);
    assert.equal(merged.plan.next, 2);
    assert.equal(merged.plan.accepted.name, 'Mira');
    assert.deepEqual(merged.coverage, ['Her trade']);
    assert.deepEqual(mergeCreatorServerProposal(before, before, written), written);
    assert.throws(() => mergeCreatorServerProposal(current, before, written, { exact: true }), /changed while the server was writing/);
    const moved = structuredClone(current);
    moved.plan.next = 2;
    assert.throws(() => mergeCreatorServerProposal(moved, before, written), /changed while the server was writing/);
});

test('Design a display and the Simple Mode library restore respect newer choices', () => {
    const regex = source('../public/scripts/creator/regex.js');
    assert.match(regex, /requestCreatorReply\(workspace, source, \[[\s\S]*?\], \{ signal: controller\.signal, isCurrent \}\)/);
    assert.match(regex, /normalizeCreatorTrimStrings\(kit\.trimStrings, uiText\('The model returned an incomplete display\. Nothing was applied\.'\)\)/);
    assert.match(regex, /if \(!isCurrent\(\)\) throw new Error\(uiText\('The display changed while Catelier was designing it\./);
    assert.equal(regex.match(/previewCreatorRegex\(kit\.pattern, kit\.replacement, kit\.sample, kit\.trimStrings\)/g)?.length, 2);
    assert.match(regex, /const trimStrings = normalizeCreatorTrimStrings\(kit\.trimStrings, uiText\('Keep each preview field within 100,000 characters\.'\)\);[\s\S]*?regex_scripts\.push\(\{[^}]*\btrimStrings,/);
    const tabs = source('../public/scripts/neconyan-tabs.js');
    const list = tabs.slice(tabs.indexOf('async function showCharacterListView('), tabs.indexOf('async function showCharacterListView(') + 3000);
    assert.match(list, /await setCharacterListEntityView\(normalizedView\);\s+\/\/[^\n]*\n\s+if \(panel instanceof HTMLElement && panel\.dataset\.menuType !== normalizedView\) \{\s+return false;/);
    assert.match(tabs, /toggleCharacterPanel\(\{ restoreView: !restoreCreator \}\);/);
});

test('a downloaded damaged recovery copy is named after its draft where any of it can be read, with the local date', async () => {
    const { creatorRecoveryFileName } = await import('../public/scripts/creator/export.js');
    const { packCreatorDraft } = await import('../public/scripts/creator/draft-pack.js');
    const lateEvening = new Date(2026, 11, 2, 23, 59);
    assert.equal(creatorRecoveryFileName('{"draft": {"schema": 1, "id": "broken_draft-7", "card": {"data": {"name": "Mi', lateEvening), 'catelier-damaged-recovery-broken-draft-7-2026-12-02.json');
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { schema: 99, id: 'newer', card: { data: { name: ' Mïra / Vale! ' } } } }), lateEvening), 'catelier-damaged-recovery-mïra-vale-2026-12-02.json');
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { schema: 99, id: 'unnamed', card: { data: { name: '' } } } }), lateEvening), 'catelier-damaged-recovery-unnamed-2026-12-02.json');
    const packed = packCreatorDraft(createCreatorDraft({ id: 'packed', card: { data: { name: 'Packed Mira' } } }));
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: packed, revision: null }), new Date(2027, 0, 5)), 'catelier-damaged-recovery-packed-mira-2027-01-05.json');
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { name: 'x'.repeat(200) } }), lateEvening), 'catelier-damaged-recovery-2026-12-02.json');
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { id: '🐱'.repeat(100) } }), lateEvening), 'catelier-damaged-recovery-2026-12-02.json');
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { id: 'ネコ'.repeat(40) } }), lateEvening), `catelier-damaged-recovery-${'ネコ'.repeat(30)}-2026-12-02.json`);
    assert.equal(creatorRecoveryFileName('\u0000not json at all', lateEvening), 'catelier-damaged-recovery-2026-12-02.json');
    assert.equal(creatorRecoveryFileName('null', lateEvening), 'catelier-damaged-recovery-2026-12-02.json');
});

test('a downloaded damaged previous recovery copy gets its own name, so it never replaces the current copy\'s file', async () => {
    const { creatorRecoveryFileName } = await import('../public/scripts/creator/export.js');
    const lateEvening = new Date(2026, 11, 2, 23, 59);
    const damaged = '{"draft": {"schema": 1, "id": "broken_draft-7", "card": {"data": {"name": "Mi';
    assert.equal(creatorRecoveryFileName(damaged, lateEvening, true), 'catelier-damaged-previous-recovery-broken-draft-7-2026-12-02.json');
    assert.notEqual(creatorRecoveryFileName(damaged, lateEvening, true), creatorRecoveryFileName(damaged, lateEvening));
    assert.equal(creatorRecoveryFileName(JSON.stringify({ draft: { schema: 99, id: 'newer', card: { data: { name: ' Mïra / Vale! ' } } } }), lateEvening, true), 'catelier-damaged-previous-recovery-mïra-vale-2026-12-02.json');
    assert.equal(creatorRecoveryFileName('\u0000not json at all', lateEvening, true), 'catelier-damaged-previous-recovery-2026-12-02.json');
    assert.equal(creatorRecoveryFileName(damaged, lateEvening, false), 'catelier-damaged-recovery-broken-draft-7-2026-12-02.json');
});

test('a damaged previous recovery copy gets its own notice, and one notice covers both damaged copies', async () => {
    const { creatorDamagedRecoveryNotice } = await import('../public/scripts/creator/export.js');
    const current = 'The local recovery copy on this device is damaged and cannot be opened. Drafts saved to your account are not affected.';
    assert.equal(creatorDamagedRecoveryNotice(true, false), current);
    assert.equal(creatorDamagedRecoveryNotice(false, true), 'The previous local recovery copy on this device is damaged and cannot be opened. Download it first to keep a copy as a file, then clear it to remove it. Drafts saved to your account are not affected.');
    assert.equal(creatorDamagedRecoveryNotice(true, true), 'The current and previous local recovery copies on this device are damaged and cannot be opened. Download each first to keep a copy as a file, then discard or clear it to remove it. Drafts saved to your account are not affected.');
    assert.equal(creatorDamagedRecoveryNotice(false, false), '');
    assert.equal(creatorDamagedRecoveryNotice(undefined, undefined), '');
    // A failed save keeps the status line for its own message, so home() passes no previous notice then.
    assert.match(source('../public/scripts/creator/index.js'), /creatorDamagedRecoveryNotice\(stored\?\.damaged, previousRecovery\?\.damaged && !saveFailed\)/);
});

test('two damaged recovery copies get download buttons that name their copy, and one damaged copy keeps the short label', async () => {
    const { creatorDamagedRecoveryDownloadLabel } = await import('../public/scripts/creator/export.js');
    assert.equal(creatorDamagedRecoveryDownloadLabel(false, false), 'Download it first');
    assert.equal(creatorDamagedRecoveryDownloadLabel(true, false), 'Download it first');
    assert.equal(creatorDamagedRecoveryDownloadLabel(false, true), 'Download current copy');
    assert.equal(creatorDamagedRecoveryDownloadLabel(true, true), 'Download previous copy');
    const home = source('../public/scripts/creator/index.js');
    assert.match(home, /const bothDamaged = Boolean\(stored\?\.damaged && previousRecovery\?\.damaged\);/);
    assert.match(home, /button\(creatorDamagedRecoveryDownloadLabel\(false, bothDamaged\), \(\) => this\.run\(\(\) => \{\s+const text = this\.session\.recoveryText\(\);/);
    assert.match(home, /button\(creatorDamagedRecoveryDownloadLabel\(true, bothDamaged\), \(\) => this\.run\(\(\) => \{\s+const text = this\.session\.recoveryText\(true\);/);
});
