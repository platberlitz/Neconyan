import assert from 'node:assert/strict';
import test from 'node:test';
import { createCreatorDraft, creatorAssistantContext, creatorAssistantLorebooks, creatorLorebookNote, editCreatorDraft, setCreatorField } from '../public/scripts/creator/model.js';
import { creatorPrefill, joinCreatorPrefill } from '../public/scripts/creator/prefill.js';
import {
    CREATOR_LORE_LOOKUP_CHARS, CREATOR_LORE_LOOKUP_ENTRIES, CREATOR_LORE_LOOKUP_ROUNDS,
    applyCreatorLorePull, applyCreatorPlanLore, applyCreatorPlanWeb, creatorIndexedUids, creatorLoreLookupMessages,
    creatorLoreNeedsLookup, creatorLorePullStatus, creatorLoreSource, creatorReferenceNames, creatorRequestFocus,
    creatorRequestLorebooks, creatorWebBrief, findCreatorLorebooks, mergeCreatorLorePull, mergeCreatorLoreInto,
    parseCreatorLoreLookup, resolveCreatorLoreLookup, runCreatorLoreLookup,
} from '../public/scripts/creator/lore-context.js';
import { buildDossierRequest } from '../public/scripts/creator/dossier.js';
import { startCreatorConversion } from '../public/scripts/creator/conversion.js';
import { buildCreatorFieldRequest } from '../public/scripts/creator/field-generation.js';
import { buildCreatorInterview } from '../public/scripts/creator/interview.js';
import { buildCreatorLoreRequest } from '../public/scripts/creator/lore-proposals.js';
import { buildCreatorWritingRequest } from '../public/scripts/creator/assistant.js';
import { CREATOR_AGENT_LORE_BUDGET, creatorAgentMessages, startCreatorAgentProcessing } from '../public/scripts/creator/agent-processing.js';
import { buildAiPurrksGenerationMessages } from '../public/scripts/purrks/model.js';

const entry = (uid, content, extra = {}) => ({ uid, comment: `Entry ${uid}`, key: [uid], content, ...extra });
const reference = (name, entries) => ({ name, data: { entries: Object.fromEntries(entries.map((item, index) => [index, item])) }, owned: 'reference' });
// 30 entries of about 5000 characters: far past the 64000 inline budget, so the book travels as an index.
const bigBook = (name = 'Big book', size = 30, length = 5000) => reference(name, Array.from({ length: size }, (_, index) => entry(`${name.toLowerCase()}#${index + 1}`, `Detail ${index + 1} `.repeat(Math.ceil(length / 10)).slice(0, length))));

function draftWith(options = {}) {
    const draft = createCreatorDraft({ id: 'lore' });
    Object.assign(draft, options);
    return draft;
}

test('Reference lorebooks join the assistant context as read-only books the card does not own', () => {
    const draft = draftWith();
    const books = [reference('Harbour', [entry('tide', 'The tide bell rings at dawn.'), entry('customs', 'Customs officers wear grey.')])];
    const context = creatorAssistantContext(draft, { referenceBooks: books });
    assert.deepEqual(context.lorebooks, [{ name: 'Harbour', owned: 'reference', entries: [
        { uid: 'tide', comment: 'Entry tide', key: ['tide'], content: 'The tide bell rings at dawn.' },
        { uid: 'customs', comment: 'Entry customs', key: ['customs'], content: 'Customs officers wear grey.' },
    ] }]);
    assert.match(context.lorebookNote, /"owned": "reference" books are read-only background/);
    assert.match(context.lorebookNote, /never propose edits to it/);
    assert.equal(draft.books.length, 0, 'reference books never become card books');
    assert.equal(creatorLorebookNote([{ name: 'Own', owned: 'card', entries: [] }]), '');
});

test('The draft book wins over a library book with the same name and duplicate entries are sent once', () => {
    const draft = draftWith();
    draft.books.push({ id: 'card-book', name: 'harbour', mode: 'copy', data: { entries: { 0: entry('tide', 'The card version of the tide bell.') } }, detached: false });
    const books = [reference('Harbour', [entry('tide', 'The library version of the tide bell.'), entry('customs', 'Customs officers wear grey.')]), reference('Customs', [entry('customs', 'Customs officers wear grey.'), entry('harbour office', 'The harbour office opens at noon.')])];
    const lorebooks = creatorAssistantLorebooks(draft, { referenceBooks: books });
    assert.deepEqual(lorebooks.map(book => [book.name, book.owned]), [['harbour', 'card'], ['Customs', 'reference']], 'a library book named like a card book is dropped');
    assert.deepEqual(lorebooks[0].entries.map(item => [item.uid, item.content]), [['tide', 'The card version of the tide bell.']]);
    assert.deepEqual(lorebooks[1].entries.map(item => item.uid), ['customs', 'harbour office']);
    assert.equal(draft.books.length, 1, 'the draft book list is untouched');
    const source = creatorLoreSource(draft, books);
    assert.deepEqual(Object.keys(source), ['harbour\0tide', 'customs\0customs', 'customs\0harbour office'], 'the lookup source follows the same rule');
    assert.equal(source['harbour\0tide'].content, 'The card version of the tide bell.');
});

test('Disabled and agent-blacklisted reference entries stay out of the context', () => {
    const books = [reference('Rules', [entry('on', 'Kept.'), entry('off', 'Skipped.', { disable: true }), entry('blocked', 'Skipped too.', { agentBlacklisted: true })])];
    assert.deepEqual(creatorAssistantLorebooks(draftWith(), { referenceBooks: books })[0].entries.map(item => item.uid), ['on']);
});

test('creatorReferenceNames lists reference books and, when asked, the active global books', () => {
    const draft = draftWith({ referenceBooks: ['Alpha', ' Beta ', 'alpha'], includeGlobalLorebooks: true });
    assert.deepEqual(creatorReferenceNames(draft, ['Gamma', 'alpha', '']), ['Alpha', 'Beta', 'Gamma']);
    draft.includeGlobalLorebooks = false;
    assert.deepEqual(creatorReferenceNames(draft, ['Gamma']), ['Alpha', 'Beta']);
    assert.deepEqual(creatorReferenceNames(createCreatorDraft({ id: 'x' }), []), []);
});

test('Draft validation defaults and checks the reference and web search keys', () => {
    const draft = createCreatorDraft({ id: 'keys' });
    assert.deepEqual(draft.referenceBooks, []);
    assert.equal(draft.includeGlobalLorebooks, false);
    assert.equal(draft.webSearch, false);
    const invalid = value => editCreatorDraft(structuredClone(draft), next => Object.assign(next, value));
    assert.throws(() => invalid({ referenceBooks: 'nope' }), /reference/i);
    assert.throws(() => invalid({ referenceBooks: [42] }), /reference/i);
    assert.throws(() => invalid({ includeGlobalLorebooks: 'yes' }), /global/i);
    assert.throws(() => invalid({ webSearch: 1 }), /web search/i);
    const valid = editCreatorDraft(structuredClone(draft), next => { next.referenceBooks = ['Fine']; next.includeGlobalLorebooks = true; next.webSearch = true; });
    assert.deepEqual(valid.referenceBooks, ['Fine']);
    assert.equal(valid.webSearch, true);
});

test('Large reference lorebooks travel as an index until the model asks for entries', () => {
    const draft = draftWith({ dossier: 'A story about the harbour master.' });
    const lorebooks = creatorAssistantLorebooks(draft, { referenceBooks: [bigBook()] });
    assert.equal(lorebooks.length, 1);
    assert.equal(lorebooks[0].owned, 'reference');
    assert.ok(lorebooks[0].index.length > 0, 'an index lists the entries left out');
    assert.equal(creatorLoreNeedsLookup(lorebooks), true);
    const whole = creatorAssistantLorebooks(draft, { referenceBooks: [reference('Small', [entry('s', 'Small.')])] });
    assert.equal(creatorLoreNeedsLookup(whole), false, 'books within budget need no lookup');
    assert.equal(creatorLoreNeedsLookup([]), false);
});

test('The lookup protocol asks for entries by book and uid, caps the pull and fails open', () => {
    const draft = draftWith();
    const books = [bigBook()];
    const lorebooks = creatorAssistantLorebooks(draft, { budget: 2000, referenceBooks: books });
    const source = creatorLoreSource(draft, books);
    const messages = creatorLoreLookupMessages({ focus: 'The harbour master.', lorebooks, pulled: [] });
    assert.match(messages[0].content, /too large to send whole/);
    const request = JSON.parse(messages[1].content);
    assert.equal(request.task, 'lorebook_lookup');
    assert.equal(request.focus, 'The harbour master.');
    assert.deepEqual(request.lorebooks[0].index.map(item => item.uid), lorebooks[0].index.map(item => item.uid));
    assert.equal(request.lorebooks[0].entries, undefined, 'the lookup sees only the index');
    const parsed = parseCreatorLoreLookup(JSON.stringify({ entries: [{ book: 'big book', uid: 'big book#3' }, ['Big book', 'big book#7'], 'big book#99'] }), lorebooks);
    assert.deepEqual(parsed.picks, [{ book: 'Big book', uid: 'big book#3' }, { book: 'Big book', uid: 'big book#7' }], 'picks carry the book name as the index lists it');
    assert.equal(parsed.unreadable, false);
    const { pulled, missing } = resolveCreatorLoreLookup(parsed.picks, source, { limitChars: 11000 });
    assert.deepEqual(pulled.map(item => item.uid), ['big book#3', 'big book#7']);
    assert.equal(pulled[0].book, 'Big book');
    assert.equal(missing, 0);
    assert.equal(resolveCreatorLoreLookup(parsed.picks, source, { limitChars: 6000 }).pulled.length, 1, 'the character cap limits the pull');
    assert.equal(resolveCreatorLoreLookup([{ book: 'Big book', uid: 'nope' }], source).missing, 1, 'an entry the source lacks is counted, never invented');
    assert.deepEqual(parseCreatorLoreLookup('not json at all', lorebooks).picks, []);
    assert.equal(parseCreatorLoreLookup('not json at all', lorebooks).unreadable, true);
    assert.deepEqual(parseCreatorLoreLookup('{"entries":[{"book":"Nope","uid":"x"}]}', lorebooks).picks, [], 'unknown books are ignored');
    assert.deepEqual(parseCreatorLoreLookup('{"entries":[{"book":"Big book","uid":"big book#3"},{"book":"Big book","uid":"big book#3"}]}', lorebooks).picks.length, 1, 'repeated picks count once');
    // A model may name a listed entry by its title or one of its keys instead of its uid.
    const titled = parseCreatorLoreLookup(JSON.stringify({ entries: [{ book: 'Big book', comment: lorebooks[0].index[2].comment }, { book: 'Big book', key: lorebooks[0].index[5].key[0] }] }), lorebooks);
    assert.deepEqual(titled.picks, [{ book: 'Big book', uid: lorebooks[0].index[2].uid }, { book: 'Big book', uid: lorebooks[0].index[5].uid }]);
    assert.deepEqual(parseCreatorLoreLookup('{"entries":[{"book":"Big book","comment":"not a listed title"}]}', lorebooks).picks, [], 'titles the index does not list are ignored');
});

test('Pulled entries move from the index into the inline entries and into the proposal plan', () => {
    const books = [bigBook()];
    const lorebooks = creatorAssistantLorebooks(draftWith(), { budget: 2000, referenceBooks: books });
    const pulled = [{ book: 'Big book', uid: 'big book#3', comment: 'Entry big book#3', key: ['big book#3'], content: 'Detail 3 '.repeat(300) }];
    const merged = mergeCreatorLorePull(structuredClone(lorebooks), pulled);
    assert.equal(merged[0].index.length, lorebooks[0].index.length - 1);
    assert.equal(merged[0].entries.length, 1);
    assert.equal(merged[0].owned, 'reference');
    const messages = [{ role: 'system', content: 'Write.' }, { role: 'user', content: JSON.stringify({ instruction: 'x', context: { lorebooks } }) }];
    const augmented = applyCreatorLorePull(structuredClone(messages), pulled);
    assert.equal(augmented[1].content.includes('big book#3'), true);
    const proposal = startCreatorConversion(draftWith({ dossier: 'Dossier text.' }), ['name', 'description'], { referenceBooks: books });
    assert.equal(proposal.plan.lore.lookup, 'pending');
    assert.equal(proposal.plan.lore.focus, 'Dossier text.');
    const updated = applyCreatorPlanLore(proposal, pulled);
    assert.equal(updated.plan.lore.lookup, 'done');
    assert.deepEqual(updated.plan.lore.pulled.map(item => item.uid), ['big book#3']);
    assert.equal(updated.plan.source.lorebooks[0].entries.length, 1);
    assert.equal(updated.plan.source.lorebooks[0].index.length, lorebooks[0].index.length - 1);
    assert.equal(proposal.plan.lore.lookup, 'pending', 'the original proposal is not mutated');
    assert.match(creatorLorePullStatus(pulled), /^Checked lorebooks: pulled 1 entry from Big book\.$/);
    assert.equal(creatorLorePullStatus([]), 'Checked lorebooks: nothing extra was needed.');
});

test('Agent plans keep their own budgeted lorebooks and merge pulled entries into them', () => {
    let draft = draftWith();
    draft = setCreatorField(draft, 'description', 'Mira repairs ships.');
    const books = [bigBook()];
    const agents = [{ id: 'a1', name: 'Proofread', prompt: 'Proofread the field.', connectionProfile: '', connectionFallbacks: [], maxTokens: 400, regexScripts: [] }];
    const proposal = startCreatorAgentProcessing(draft, agents, ['description'], { referenceBooks: books });
    assert.equal(proposal.plan.lore.books.length, 1);
    assert.ok(JSON.stringify(proposal.plan.lore.books).length < CREATOR_AGENT_LORE_BUDGET * 1.2);
    assert.equal(proposal.plan.lore.lookup, 'pending');
    const messages = creatorAgentMessages(proposal);
    const user = JSON.parse(messages[1].content);
    assert.equal(user.lorebooks[0].owned, 'reference');
    assert.match(user.lorebookNote, /read-only background/);
    assert.match(messages[0].content, /canon/);
    const pulled = [{ book: 'Big book', uid: 'big book#3', comment: 'Entry big book#3', key: ['big book#3'], content: 'Detail 3 '.repeat(300) }];
    const updated = applyCreatorPlanLore(proposal, pulled);
    assert.equal(updated.plan.lore.books[0].entries[0].uid, 'big book#3');
    assert.equal(proposal.plan.lore.books[0].entries.length, 0);
});

test('runCreatorLoreLookup bounds the rounds and never throws on unreadable or failing replies', async () => {
    const draft = draftWith();
    const books = [bigBook()];
    const lorebooks = creatorAssistantLorebooks(draft, { budget: 2000, referenceBooks: books });
    const source = creatorLoreSource(draft, books);
    const asked = [];
    const pulled = await runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async prompt => { asked.push(prompt); return JSON.stringify({ entries: [{ book: 'Big book', uid: 'big book#3' }], more: false }); } });
    assert.equal(asked.length, 1);
    assert.equal(pulled.length, 1);
    assert.deepEqual(asked[0].map(message => message.role), ['system', 'user']);
    let rounds = 0;
    const more = await runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async () => { rounds++; return JSON.stringify({ entries: [{ book: 'Big book', uid: `big book#${rounds}` }], more: true }); } });
    assert.equal(rounds, CREATOR_LORE_LOOKUP_ROUNDS, 'the rounds are capped');
    assert.equal(more.length, CREATOR_LORE_LOOKUP_ROUNDS);
    const many = await runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async () => JSON.stringify({ entries: Array.from({ length: CREATOR_LORE_LOOKUP_ENTRIES + 20 }, (_, index) => ({ book: 'Big book', uid: `big book#${index + 1}` })) }) });
    assert.ok(many.length <= CREATOR_LORE_LOOKUP_ENTRIES);
    assert.ok(many.reduce((sum, item) => sum + item.content.length, 0) <= CREATOR_LORE_LOOKUP_CHARS);
    assert.deepEqual(await runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async () => { throw new Error('provider down'); } }), [], 'a failing lookup fails open');
    assert.deepEqual(await runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async () => 'I cannot help with that.' }), []);
    await assert.rejects(runCreatorLoreLookup({ focus: 'harbour', lorebooks, source, ask: async () => { throw new DOMException('Cancelled', 'AbortError'); } }), { name: 'AbortError' });
});

test('creatorRequestFocus and creatorRequestLorebooks read the lorebooks and focus of a request', () => {
    assert.equal(creatorRequestFocus([{ role: 'system', content: 's' }, { role: 'user', content: JSON.stringify({ instruction: 'Add depth.' }) }]), 'Add depth.');
    assert.equal(creatorRequestFocus([{ role: 'user', content: JSON.stringify({ question: 'Who are you?' }) }]), 'Who are you?');
    assert.equal(creatorRequestFocus([{ role: 'user', content: JSON.stringify({ step: { label: 'Description' } }) }]), 'Description');
    assert.equal(creatorRequestFocus([{ role: 'user', content: 'plain text' }]), '');
    assert.deepEqual(creatorRequestLorebooks([{ role: 'user', content: JSON.stringify({ context: { lorebooks: [{ name: 'A', entries: [] }] } }) }]), [{ name: 'A', entries: [] }]);
    assert.deepEqual(creatorRequestLorebooks([{ role: 'user', content: JSON.stringify({ lorebooks: [{ name: 'A', entries: [] }] }) }]), [{ name: 'A', entries: [] }]);
    assert.deepEqual(creatorRequestLorebooks([{ role: 'user', content: 'plain text' }]), null, 'a request without lorebooks needs no lookup');
    assert.equal(creatorLoreNeedsLookup(creatorRequestLorebooks([{ role: 'user', content: '{not json' }])), false);
    assert.deepEqual(findCreatorLorebooks({ deeper: { lorebooks: [{ name: 'A', entries: [] }] } }), [{ name: 'A', entries: [] }]);
    assert.equal(findCreatorLorebooks({ lorebooks: 'nope' }), null);
    assert.deepEqual(creatorIndexedUids([{ name: 'A', entries: [], index: [{ uid: 'x' }] }]).size, 1);
});

test('creatorWebBrief shares public character context only', () => {
    const draft = draftWith({ privateNotes: 'A secret.' });
    draft.dossier = 'Dossier notes.';
    draft.card.data.name = 'Mira';
    const brief = creatorWebBrief(draft);
    assert.equal(brief[0].role, 'user');
    assert.match(brief[0].text, /Mira/);
    assert.match(brief[0].text, /Dossier notes\./);
    assert.equal(brief[0].text.includes('A secret.'), false, 'private notes never reach the search planner');
});

test('applyCreatorPlanWeb and creatorPlanWeb cache one search per proposal', () => {
    const proposal = { plan: { lore: { focus: 'Research the docks.', lookup: 'done', pulled: [] } } };
    const web = { prompt: '<web_search_results>Results</web_search_results>', acknowledgement: 'Searching.', metadata: { sources: [{ title: 'T', url: 'https://example.com' }] } };
    const updated = applyCreatorPlanWeb(proposal, web);
    assert.equal(updated.plan.web.prompt, web.prompt);
    assert.equal(proposal.plan.web, undefined);
});

test('mergeCreatorLoreInto rewrites the lorebooks inside a nested source', () => {
    const source = { instruction: 'x', context: { lorebooks: [{ name: 'Big book', owned: 'reference', entries: [], index: [{ uid: 'a', comment: 'A', key: ['a'] }] }] } };
    const pulled = [{ book: 'Big book', uid: 'a', comment: 'A', key: ['a'], content: 'Content a.' }];
    const merged = mergeCreatorLoreInto(source, pulled);
    assert.equal(merged.context.lorebooks[0].entries[0].uid, 'a');
    assert.equal(source.context.lorebooks[0].entries.length, 0);
});

test('Dossier, field, interview, lore, writing-partner and Purrks requests carry the reference lorebooks', () => {
    const draft = draftWith({ dossier: 'Mira repairs ships in the harbour.' });
    draft.card.data.name = 'Mira';
    const books = [reference('Harbour', [entry('tide', 'The tide bell rings at dawn.')])];
    const expected = [{ name: 'Harbour', owned: 'reference', entries: [{ uid: 'tide', comment: 'Entry tide', key: ['tide'], content: 'The tide bell rings at dawn.' }] }];
    const dossier = JSON.parse(buildDossierRequest(draft, ['name'], { referenceBooks: books }).messages[1].content);
    assert.deepEqual(dossier.lorebooks, expected);
    assert.match(dossier.lorebookNote, /read-only background/);
    const field = JSON.parse(buildCreatorFieldRequest(draft, 'description', { referenceBooks: books })[1].content);
    assert.deepEqual(field.character.lorebooks, expected);
    const interview = JSON.parse(buildCreatorInterview(draft, 'Who are you?', { referenceBooks: books })[1].content);
    assert.deepEqual(interview.character.lorebooks, expected);
    const cardBook = { id: 'b1', name: 'Own', mode: 'copy', data: { entries: {} }, detached: false };
    draft.books.push(cardBook);
    const lore = JSON.parse(buildCreatorLoreRequest(draft, 'b1', 'Add entries.', 'keep', 'card', { referenceBooks: books })[1].content);
    assert.deepEqual(lore.context.lorebooks, expected);
    const partner = JSON.parse(buildCreatorWritingRequest(draft, 'Add depth.', ['description'], { referenceBooks: books }).messages[1].content);
    assert.deepEqual(partner.context.lorebooks, expected);
    const purrks = buildAiPurrksGenerationMessages(draft.card, { lorebooks: expected, lorebookNote: 'Note.' });
    const purrkUser = JSON.parse(purrks[1].content);
    assert.deepEqual(purrkUser.lorebooks, expected);
    assert.equal(purrkUser.lorebookNote, 'Note.');
    const plain = buildAiPurrksGenerationMessages(draft.card);
    assert.equal(plain[1].content.startsWith('{'), false, 'the Purrks prompt without lorebooks stays plain text');
});

test('Within the budget the lorebooks travel whole, with no lookup step', () => {
    const draft = draftWith({ dossier: 'Mira repairs ships.' });
    const books = [reference('Harbour', [entry('tide', 'The tide bell rings at dawn.')])];
    const proposal = startCreatorConversion(draft, ['name'], { referenceBooks: books });
    assert.equal(proposal.plan.lore.lookup, 'none');
    assert.deepEqual(proposal.plan.lorebooks, undefined);
    assert.equal(proposal.plan.source.lorebooks[0].entries.length, 1);
});

test('parseCreatorLoreLookup handles prose prefills with stray braces, tight fences and reasoning while rejecting truncated JSON', () => {
    const lorebooks = creatorAssistantLorebooks(draftWith(), { budget: 2000, referenceBooks: [bigBook()] });
    const expected = [{ book: 'Big book', uid: 'big book#3' }];
    const payload = JSON.stringify({ entries: expected, more: false });

    for (const reply of [
        `Sure! Let's pick {some note} and here is the JSON: ${payload}`,
        `Note: { draft\n${payload}`,
        `Note: {\n${payload}`,
        `Note: [draft\n${payload}`,
        `Note: "draft\n${payload}`,
        `Here is my pick:\n\`\`\`json${payload}\`\`\``,
        `Sure! Let's pick {some note}:\n\`\`\`json\n${payload}\n\`\`\``,
        `<think>Check {draft} and {"entries":[]}</think>\n${payload}`,
        `${payload} prose {`,
        `${payload} prose [`,
        `\`\`\`json\n${payload}\n\`\`\`\nnote {`,
        `\`\`\`json\n${payload}\n\`\`\`\nnote [`,
    ]) {
        const parsed = parseCreatorLoreLookup(reply, lorebooks);
        assert.deepEqual(parsed.picks, expected, reply);
        assert.equal(parsed.unreadable, false, reply);
    }

    // Joined through creatorPrefill + joinCreatorPrefill like assistant.js and src/creator/generation.js.
    for (const [prefillText, reply] of [
        ['Sure! Note {draft}\n{', '"entries":[{"book":"Big book","uid":"big book#3"}],"more":false}'],
        ['Sure! Note {draft}\n', `Sure! Note {draft}\n\`\`\`json\n${payload}\n\`\`\``],
        ['<think>Check {draft}.</think>\n{', '"entries":[{"book":"Big book","uid":"big book#3"}],"more":false}'],
    ]) {
        const prefill = creatorPrefill({ prefill: prefillText }, 'other');
        const joined = joinCreatorPrefill(reply, prefill);
        const parsed = parseCreatorLoreLookup(joined, lorebooks);
        assert.deepEqual(parsed.picks, expected, prefillText);
        assert.equal(parsed.unreadable, false, prefillText);
    }

    for (const broken of [
        '{"entries":[{"book":"Big book","uid":"big book#3"}',
        'Sure! Here is the JSON:\n{"entries":[{"book":"Big book","uid":"big book#3"}',
        '```json\n{"entries":[{"book":"Big book","uid":"big book#3"}\n```',
        'Note: { draft\n{"entries":[{"book":"Big book","uid":"big book#3"}',
        '{"name":"A","nested":{"x":1}',
        '{"meta": {"a": 1}, "broken": [1, 2,]}',
        '{"meta": {"a": 1}, "name": "Alice" "age": 30}',
        `{"broken": x, "later": ${payload}}`,
        `[x, ${payload}]`,
        '['.repeat(10000),
    ]) {
        const parsed = parseCreatorLoreLookup(broken, lorebooks);
        assert.deepEqual(parsed, { picks: [], more: false, unreadable: true }, broken);
    }
});
