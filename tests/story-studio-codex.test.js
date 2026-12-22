import { captureSource, assertCurrentSource } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    MARK_CLASS,
    TRACE_TAIL,
    activationView,
    applyMarks,
    bookRows,
    buildOptimizePrompt,
    cleanOptimizedContent,
    collectText,
    entriesInBook,
    entityModel,
    entryTitle,
    forcedActivation,
    manuscriptTail,
    newEntryDraft,
    planMarks,
    splitKeyList,
    textHash,
    toggleEntry,
    traceContext,
    unifiedSearch,
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex-model.js';
import { findEntityRanges, lorebookEntities, mergeEntities, mewmoryEntities, searchMemoryRecords } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/entities.js';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const source = relative => readFileSync(fileURLToPath(new URL(relative, extensionRoot)), 'utf8');

// A text node and element pair just complete enough for the mark pass.
class FakeText {
    constructor(data) {
        this.nodeType = 3;
        this.data = data;
        this.parentNode = null;
    }
    splitText(offset) {
        const rest = new FakeText(this.data.slice(offset));
        this.data = this.data.slice(0, offset);
        const index = this.parentNode.childNodes.indexOf(this);
        this.parentNode.childNodes.splice(index + 1, 0, rest);
        rest.parentNode = this.parentNode;
        return rest;
    }
    replaceWith(node) {
        const index = this.parentNode.childNodes.indexOf(this);
        this.parentNode.childNodes.splice(index, 1, node);
        node.parentNode = this.parentNode;
    }
}

class FakeElement {
    constructor(tagName, children = []) {
        this.nodeType = 1;
        this.tagName = tagName;
        this.dataset = {};
        this.childNodes = [];
        this.className = '';
        for (const child of children) this.append(child);
    }
    append(node) {
        node.parentNode = this;
        this.childNodes.push(node);
    }
    set textContent(value) {
        this.childNodes = [];
        if (value !== '') this.append(new FakeText(value));
    }
}

const flat = node => node.childNodes.map(child => (child.nodeType === 3 ? child.data : `[${child.dataset.sbstoryEntity}:${flat(child)}]`)).join('');

const serif = { id: 'lore:Openings:1:0', name: 'Lady Seraphine', aliases: ['Seraphine'], source: 'lorebook', world: 'Openings', uid: 1, title: 'Lady Seraphine', summary: 'A duellist.', constant: false };
const mew = { id: 'mem:town', name: 'Harrowsgate', aliases: [], source: 'mewmory', recordId: 'r-town', title: 'Harrowsgate', summary: 'A port town.', pinned: false };

describe('Story Studio Codex marks', () => {
    it('plans nothing when no name appears, and leaves the plan keyed by text', () => {
        const root = new FakeElement('DIV', [new FakeText('Nobody here.')]);
        const plan = planMarks(root, [serif]);
        expect(plan.plan).toEqual([]);
        expect(planMarks(new FakeElement('DIV', [new FakeText('Nobody here.')]), [serif]).key).toBe(plan.key);
        expect(planMarks(new FakeElement('DIV', [new FakeText('Nobody there.')]), [serif]).key).not.toBe(plan.key);
        expect(planMarks(root, [mew]).key).not.toBe(plan.key);
        expect(collectText(root)).toHaveLength(1);
    });

    it('skips the name search for a block already marked for the same key', () => {
        const root = new FakeElement('DIV', [new FakeText('Seraphine bowed.')]);
        const { key } = planMarks(root, [serif]);
        const seen = [];
        const plan = planMarks(root, [serif], { isCurrent: value => (seen.push(value), value === key) });
        expect(plan).toEqual({ key, plan: [], current: true });
        expect(seen).toEqual([key]);
        expect(planMarks(root, [serif], { isCurrent: () => false }).plan).toHaveLength(1);
    });

    it('keeps the fingerprint short and stable', () => {
        expect(textHash('Seraphine')).toBe(textHash('Seraphine'));
        expect(textHash('Seraphine')).not.toBe(textHash('Seraphina'));
        expect(textHash('x'.repeat(50000)).length).toBeLessThan(20);
    });

    it('wraps every occurrence in its own text node, twice in one node included', () => {
        const text = new FakeText('Seraphine bowed. Seraphine smiled.');
        const root = new FakeElement('DIV', [text]);
        const plan = planMarks(root, [serif]);
        expect(plan.plan).toHaveLength(1);
        expect(plan.plan[0].ranges.map(range => [range.start, range.end])).toEqual([[0, 9], [17, 26]]);
        applyMarks(plan, tagName => new FakeElement(tagName));
        expect(flat(root)).toBe(`[${serif.id}:Seraphine] bowed. [${serif.id}:Seraphine] smiled.`);
        const marks = root.childNodes.filter(node => node.nodeType === 1);
        expect(marks.every(mark => mark.className === MARK_CLASS)).toBe(true);
    });

    it('leaves a name alone when an element boundary cuts it in two', () => {
        const root = new FakeElement('P', [new FakeText('Enter Ser'), new FakeElement('B', [new FakeText('aphine')]), new FakeText(' now.')]);
        const plan = planMarks(root, [serif]);
        expect(plan.plan).toEqual([]);
        applyMarks(plan, tagName => new FakeElement(tagName));
        expect(flat(root)).toBe('Enter Ser[undefined:aphine] now.');
    });

    it('skips controls and styles when collecting text', () => {
        const root = new FakeElement('DIV', [
            new FakeText('Seraphine'),
            new FakeElement('TEXTAREA', [new FakeText('Seraphine')]),
            new FakeElement('STYLE', [new FakeText('.Seraphine')]),
        ]);
        const plan = planMarks(root, [serif]);
        expect(plan.plan).toHaveLength(1);
    });

    it('prefers the longer name when names overlap', () => {
        const root = new FakeElement('DIV', [new FakeText('Lady Seraphine came.')]);
        const plan = planMarks(root, [serif]);
        expect(plan.plan[0].ranges).toHaveLength(1);
        applyMarks(plan, tagName => new FakeElement(tagName));
        expect(flat(root)).toBe('[lore:Openings:1:0:Lady Seraphine] came.');
    });

    it('builds the quick-card model with a source badge', () => {
        expect(entityModel(serif)).toMatchObject({ source: 'lorebook', sourceLabel: 'Lorebook', world: 'Openings', uid: 1 });
        expect(entityModel(mew)).toMatchObject({ source: 'mewmory', sourceLabel: 'Mewmory', recordId: 'r-town', pinned: false });
    });

    it('turns lorebook entries and memory records into one entity per name', () => {
        const entities = lorebookEntities([
            { uid: 3, world: 'Towns', key: ['Harrowsgate', 'the Gate'], keysecondary: [], content: 'x'.repeat(900), comment: 'Harrowsgate', disable: false },
            { uid: 4, world: 'Towns', key: ['Off'], content: 'y', disable: true },
        ]);
        expect(entities.map(entity => entity.name)).toEqual(['Harrowsgate', 'the Gate']);
        expect(entities[0].summary).toHaveLength(600);
        expect(entities[0].source).toBe('lorebook');
        expect(mewmoryEntities([{ kind: 'entity', entityId: 'town', name: 'Harrowsgate', text: 'A port.', excluded: false }, { kind: 'event', name: 'Storm' }]))
            .toMatchObject([{ id: 'mem:town', source: 'mewmory' }]);
    });
});

describe('Story Studio Codex entries', () => {
    const entries = [
        { uid: 1, world: 'Openings', key: ['candle'], content: 'The candle.', comment: 'Candle', constant: false, disable: false },
        { uid: 2, world: 'Towns', key: ['Harrowsgate'], content: 'A town.', comment: 'Harrowsgate', constant: true, disable: false },
        { uid: 3, world: 'Towns', key: ['ghost'], content: 'Boo.', comment: 'Ghost', disable: true },
    ];

    it('lists the entries of one book or all of them', () => {
        expect(entriesInBook(entries, 'Towns').map(entry => entry.uid)).toEqual([2, 3]);
        expect(entriesInBook(entries)).toHaveLength(3);
        expect(entriesInBook(null, 'Towns')).toEqual([]);
    });

    it('toggles only the two switch fields and never mutates the entry', () => {
        expect(toggleEntry(entries[0], 'constant')).toMatchObject({ constant: true, uid: 1 });
        expect(toggleEntry(entries[0], 'disable')).toMatchObject({ disable: true });
        expect(toggleEntry(entries[0], 'content')).toBe(entries[0]);
        expect(entries[0].constant).toBe(false);
    });

    it('prepares a new entry from typed keys', () => {
        expect(splitKeyList(' Seraphine, Seraphine,, the Duchess ')).toEqual(['Seraphine', 'the Duchess']);
        expect(newEntryDraft({ keys: 'a, b', comment: ' A ', content: 'Text' })).toEqual({
            key: ['a', 'b'], keysecondary: [], comment: 'A', content: 'Text', constant: false, disable: false,
        });
    });

    it('names an entry from its title, comment or first key', () => {
        expect(entryTitle({ comment: 'Candle' })).toBe('Candle');
        expect(entryTitle({ key: ['wisp'] })).toBe('wisp');
        expect(entryTitle({})).toBe('Untitled');
    });

    it('traces what the next send activates, constants first', () => {
        const rows = traceContext(entries, 'They walked to Harrowsgate.\nA ghost flickered.');
        expect(rows.map(row => row.title)).toEqual(['Harrowsgate', 'Candle']);
        expect(rows[0]).toMatchObject({ active: true, state: 'always', world: 'Towns' });
        expect(rows[1]).toMatchObject({ active: false });
        const lit = traceContext(entries, 'A candle guttered.');
        expect(lit.find(row => row.title === 'Candle')).toMatchObject({ active: true, state: 'matched' });
        expect(lit.find(row => row.title === 'Harrowsgate').state).toBe('always');
        expect(lit.find(row => row.title === 'Candle').keys).toEqual(['candle']);
    });

    it('labels a keyword entry as matched and a rolled entry with its own percentage', () => {
        const rolled = traceContext([{ uid: 9, world: 'Towns', comment: 'Fog', key: ['fog'], probability: 40, constant: false }], 'Fog rolled in.');
        expect(rolled[0]).toMatchObject({ active: true, state: 'chance', probability: 40 });
        expect(source('src/codex.js')).toContain('`chance ${Math.round(row.probability ?? 0)}%`');
    });

    it('reuses the inspection Mewmory just made instead of asking the server again', () => {
        const codex = source('src/codex.js');
        expect(codex).toContain('window.addEventListener(\'mewmory:updated\', onMewmoryUpdated, options);');
        const handler = codex.slice(codex.indexOf('function onMewmoryUpdated()'), codex.indexOf('function syncEntities()'));
        expect(handler).toContain('if (!document.body.classList.contains(\'sbstory\') || mewmory.loading) return;');
        expect(handler).toContain('reusableMemoryView(mewmory.view, initialMemoryView, getMewmoryLocator(), mewmory.filters)');
        const fn = codex.slice(codex.indexOf('function reusableMemoryView('), codex.indexOf('/** Mewmory announces each refresh'));
        const reuse = runInNewContext('(' + fn.trim() + ')');
        const locator = { chat: 'Draft', avatar: 'A.png', group: false };
        const view = { locator: { ...locator } };
        expect(reuse(view, null, locator, {})).toBe(true);
        expect(reuse(view, view, locator, {})).toBe(false);
        expect(reuse(view, null, { ...locator, avatar: 'B.png' }, {})).toBe(false);
        expect(reuse(view, null, locator, { search: 'hero' })).toBe(false);
    });

    it('forces a whole entry, content included, for the next reply', () => {
        const forced = forcedActivation(entries, 'Towns', '2');
        expect(forced).toMatchObject({ uid: 2, world: 'Towns', content: 'A town.', key: ['Harrowsgate'] });
        expect(forced).not.toBe(entries[1]);
        expect(forcedActivation(entries, 'Openings', 2)).toBeNull();
        expect(forcedActivation(null, 'Towns', 2)).toBeNull();
    });

    it('reads only the end of the manuscript', () => {
        const chat = [{ mes: 'One.' }, { is_system: true, mes: 'System.' }, { mes: '   ' }, { is_user: true, mes: 'Two?' }, { mes: 'Three.' }];
        expect(manuscriptTail(chat, 2)).toBe('Two?\nThree.');
        expect(TRACE_TAIL).toBe(4000);
    });

    it('merges the chat books with the global books switched on', () => {
        const rows = bookRows([{ kind: 'chat', name: 'Chat Book' }, { kind: 'chat', name: 'Chat Book' }], ['Openings', 'Chat Book']);
        expect(rows.map(row => [row.name, row.kind])).toEqual([['Chat Book', 'chat'], ['Openings', 'global']]);
    });
});

describe('Story Studio Codex wiring', () => {
    const codex = source('src/codex.js');
    // The entry loads the writing tools on first use, so the wiring lives in the tools module.
    const tools = source('src/main.js');
    const css = source('style.css');

    it('registers the Codex panel and draws Memory inside the Librarian', () => {
        expect(codex).toContain('registerInspectorPanel(\'codex\'');
        expect(codex).not.toContain('registerInspectorPanel(\'memory\'');
        expect(codex).toContain('export function renderMemoryPanel(container)');
        const wiring = source('src/studio-wiring.js');
        expect(wiring).toContain('renderMemory: container => codex.renderMemoryPanel(container)');
        expect(tools).toContain('codex.mount()');
        expect(tools).toContain('wiring.installStudioWiring({ getWorkshop, showStories })');
    });

    it('marks a redrawn passage again without waiting for the next data refresh', () => {
        const body = codex.slice(codex.indexOf('export function onChatChanged()'));
        const handler = body.slice(0, body.indexOf('\n}\n'));
        expect(handler).toContain('renderEntityMarks();\n    if (highlightOn()) scheduleDataRefresh();');
    });

    it('writes lorebooks through the revision-guarded host save', () => {
        expect(codex).toContain('saveWorldInfo(book, data, true)');
        expect(codex).toContain('WORLDINFO_FORCE_ACTIVATE');
        expect(codex).toContain('listLorebookLinks');
        expect(codex).toContain('createWorldInfoEntry');
    });

    it('keeps memory and the Author\'s Note on the host APIs', () => {
        expect(codex).toContain('requestMewmory(');
        expect(codex).toContain('changeMewmory(\'record/action\'');
        expect(codex).toContain('resolveActiveAuthorsNote');
        expect(codex).toContain('setFloatingPrompt');
    });

    it('sets pins and exclusions explicitly instead of toggling blind', () => {
        for (const action of ['pin_on', 'pin_off', 'exclude_on', 'exclude_off']) expect(codex).toContain(`'${action}'`);
        expect(codex).not.toMatch(/memoryAction\([^)]*'(pin|exclude)'\)/);
    });

    it('shows the story recap and runs the contradiction check only on request', () => {
        expect(codex).toContain('requestMewmory(\'story\'');
        expect(codex).toContain('requestMewmory(\'conflicts\'');
        expect(codex).toMatch(/Check now/);
    });

    it('forces whole entries, never a bare book and uid', () => {
        expect(codex).toContain('forcedActivation(');
        expect(codex).not.toMatch(/WORLDINFO_FORCE_ACTIVATE,\s*\[\{\s*world/);
    });

    it('never rewrites stored messages to highlight names', () => {
        expect(codex).not.toMatch(/\.mes\s*=[^=]/);
        expect(codex).toContain('dataset.sbstoryEntityStamp');
    });

    it('styles the marks and the quick card with reduced-motion guards', () => {
        expect(css).toContain(`.${MARK_CLASS}`);
        expect(css).toContain('.sbstory-entity-card');
        expect(css).toMatch(/body\.reduced-motion \.sbstory-entity-mark/);
        expect(css).not.toMatch(/\/\//);
    });
});

describe('Story Studio Codex aliases and merged cards', () => {
    const lore = [{ uid: 4, world: 'Cast', key: ['Edda Vane', '/ed+a/i'], keysecondary: ['the Ferrywoman', 'Edda Vane'], comment: 'Edda', content: 'Keeps the ferry.', disable: false }];

    it('highlights secondary keys as aliases and skips regex keys', () => {
        const entities = lorebookEntities(lore);
        expect(entities.map(entity => entity.name)).toEqual(['Edda Vane']);
        expect(entities[0].aliases).toEqual(['the Ferrywoman']);
        const ranges = findEntityRanges(entities, 'At dusk the Ferrywoman waited for Edda Vane.');
        expect(ranges.map(range => range.entity.id)).toEqual([entities[0].id, entities[0].id]);
    });

    it('merges a Lorebook entry and a Mewmory entity with the same name into one card', () => {
        const memory = mewmoryEntities([
            { kind: 'entity', id: 'edda', entityId: 'edda', name: 'Ferrywoman', aliases: ['the Ferrywoman'], text: 'Lost her brother.', pinned: true },
            { kind: 'entity', entityId: 'gull', name: 'Gull', text: 'A bird.' },
        ]);
        const merged = mergeEntities(lorebookEntities(lore), memory);
        expect(merged.map(entity => entity.source)).toEqual(['merged', 'mewmory']);
        expect(merged[0]).toMatchObject({ id: 'merged:Cast:4', name: 'Edda Vane', world: 'Cast', uid: 4, recordId: 'edda', pinned: true });
        expect(merged[0].aliases).toEqual(expect.arrayContaining(['the Ferrywoman', 'Ferrywoman']));
        const model = entityModel(merged[0]);
        expect(model).toMatchObject({ source: 'merged', sourceLabel: 'Lorebook + Mewmory', hasLore: true, hasMemory: true, memorySummary: 'Lost her brother.' });
        expect(entityModel(merged[1])).toMatchObject({ hasLore: false, hasMemory: true });
    });

    it('finds Mewmory records by name, alias or text', () => {
        const records = [{ id: 'a', name: 'Edda', aliases: ['Ferrywoman'], text: 'x' }, { id: 'b', name: 'Gull', text: 'harbour bird' }, { id: 'c', name: 'Hidden', text: 'harbour', excluded: true }];
        expect(searchMemoryRecords(records, 'ferry').map(record => record.id)).toEqual(['a']);
        expect(searchMemoryRecords(records, 'harbour').map(record => record.id)).toEqual(['b']);
    });
});

describe('Story Studio Codex activation, search and Optimize', () => {
    const estimated = [{ title: 'Candle', active: true, state: 'matched' }, { title: 'Ghost', active: false, state: 'off' }];

    it('shows lore the last send really activated before any estimate', () => {
        const view = activationView({ entries: [{ world: 'Towns', uid: 2, comment: 'Harrowsgate', constant: true }, { entry: { world: 'Towns', uid: 2, comment: 'Harrowsgate' } }, { book: 'Openings', uid: 1, key: ['candle'] }], at: 1700 }, estimated);
        expect(view).toMatchObject({ mode: 'activated', label: 'Activated last send', at: 1700 });
        expect(view.rows.map(row => [row.title, row.state])).toEqual([['Harrowsgate', 'always'], ['candle', 'matched']]);
        expect(activationView([], estimated)).toMatchObject({ mode: 'activated', rows: [], note: 'The last send activated no entries.' });
    });

    it('falls back to a labelled estimate when there is no live trace', () => {
        const view = activationView(undefined, estimated);
        expect(view).toMatchObject({ mode: 'estimated', label: 'Estimated next send', at: null });
        expect(view.rows.map(row => row.title)).toEqual(['Candle']);
    });

    it('searches World Info, the Author\'s Note, the character instruction and Mewmory together', () => {
        const entries = [{ comment: 'Harbour', key: ['dock'], content: 'Salt.' }, { comment: 'Hill', key: ['top'], keysecondary: ['harbour view'], content: 'Wind.' }, { comment: 'Moor', key: ['bog'], content: 'Mud.' }];
        const found = unifiedSearch({ entries, note: 'Keep the harbour foggy.', characterNote: 'Short lines.', records: [{ name: 'Harbourmaster', text: 'Grumpy.' }, { name: 'Gull', text: 'x', excluded: true }] }, 'harbour');
        expect(found.entries.map(entry => entry.comment)).toEqual(['Harbour', 'Hill']);
        expect(found).toMatchObject({ note: true, characterNote: false });
        expect(found.records.map(record => record.name)).toEqual(['Harbourmaster']);
        expect(unifiedSearch({ characterNote: 'Short lines.' }, 'instruction').characterNote).toBe(true);
        expect(unifiedSearch({ entries }, '').entries).toHaveLength(3);
    });

    it('asks for a tighter entry and keeps only the rewritten text', () => {
        const prompt = buildOptimizePrompt({ comment: 'Edda', key: ['Edda', 'Ferrywoman'], content: 'Edda keeps the ferry. Edda keeps the ferry.' }, { excerpt: 'Edda rowed.' });
        expect(prompt.system).toMatch(/Keep every established fact/);
        expect(prompt.user).toContain('Entry title: Edda\nKeys: Edda, Ferrywoman\n\n[Entry]\nEdda keeps the ferry.');
        expect(prompt.user).toContain('[Recent manuscript excerpt for reference]\nEdda rowed.');
        expect(cleanOptimizedContent('```\nHere is the rewritten entry:\nEdda runs the ferry.\n```')).toBe('Edda runs the ferry.');
        expect(cleanOptimizedContent('Edda runs the ferry.')).toBe('Edda runs the ferry.');
    });
});

describe('Story Studio Codex quick card and editor wiring', () => {
    const codex = source('src/codex.js');

    it('reads the live activation trace through a host hook', () => {
        expect(codex).toContain('hooks.getLastActivatedLore');
        expect(codex).toContain('activationView(');
    });

    it('offers Edit and Pin to scene on the quick card', () => {
        expect(codex).toContain('\'Pin to scene\'');
        expect(codex).toContain('sbstory-entity-edit');
        expect(codex).toContain('openCodexEditor(');
        expect(codex).toContain('mergeEntities(');
    });

    it('searches every part of the Codex and exposes Author\'s Note depth and interval', () => {
        expect(codex).toContain('unifiedSearch(');
        expect(codex).toContain('NOTE_KEYS.depth');
        expect(codex).toContain('NOTE_KEYS.interval');
    });

    it('optimizes an entry with a word diff and a revision-guarded Accept', () => {
        expect(codex).toContain('\'Optimize\'');
        expect(codex).toContain('diffWords(');
        expect(codex).toContain('\'Accept\'');
        expect(codex).toContain('\'Discard\'');
        expect(codex).toContain('The entry changed after the rewrite started. Nothing was saved.');
    });

    it.each([false, true])('publishes Workshop handoffs only to the originating story (navigate=%s)', async navigate => {
        const handler = name => {
            const start = codex.indexOf('async function ' + name + '(');
            return codex.slice(start, codex.indexOf('\n}', start) + 2);
        };
        for (const action of ['note', 'codex']) {
            const a = { currentUserHandle: 'writer', chatId: 'A', chat: [], chatMetadata: { note: 'First note' } };
            const b = { ...a, chatId: 'B', chat: [], chatMetadata: { note: 'Other note' } };
            let context = a;
            const published = [];
            const host = { value: 'Other note' };
            let release, started;
            const writing = new Promise(resolve => { started = resolve; });
            const pending = new Promise(resolve => { release = resolve; });
            const saved = async () => { started(); await pending; return true; };
            a.saveMetadata = saved;
            const deps = {
                api: { ctx: () => context }, source: () => captureSource(context), assertCurrentSource,
                newEntryDraft, targetBook: () => 'Book A', loadWorldInfo: async () => ({ entries: {} }),
                createWorldInfoEntry: () => ({ uid: 0 }), saveWorldInfo: saved,
                loadEntries: async () => published.push('entries'), syncEntities: () => published.push('entities'),
                openCodexEditor: () => published.push('editor'), NOTE_KEYS: { prompt: 'note' },
                setFloatingPrompt: () => published.push('prompt'), document: { getElementById: () => host }, rerender: () => published.push('memory'),
            };
            const handoffs = runInNewContext([handler('createEntry'), handler('saveIdeaToCodex'), handler('sendIdeaToAuthorsNote'),
                '({ saveIdeaToCodex, sendIdeaToAuthorsNote })'].join('\n'), deps);
            const result = action === 'note' ? handoffs.sendIdeaToAuthorsNote('A-only text', { mode: 'replace' })
                : handoffs.saveIdeaToCodex({ title: 'A-only title', content: 'A-only text', keys: ['A'] });
            await writing;
            if (navigate) context = b;
            release();
            const rejection = await result.then(() => '', error => error.message);
            const updates = action === 'note' ? ['prompt', 'memory'] : ['entries', 'entities', 'editor'];
            expect(rejection).toBe(navigate ? 'The open story changed. Reopen it to retry.' : '');
            expect(published).toEqual(navigate ? [] : updates);
            expect(host.value).toBe(!navigate && action === 'note' ? 'A-only text' : 'Other note');
            expect(b.chatMetadata.note).toBe('Other note');
        }
    });

    it('shares Codex and Mewmory context with the Workshop', () => {
        expect(codex).toContain('provideWorkshopHost(');
        expect(codex).toContain('getCodexContext');
        expect(codex).toContain('getMemoryContext');
    });
});
