import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    MARK_CLASS,
    TRACE_TAIL,
    applyMarks,
    bookRows,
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
} from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex-model.js';
import { lorebookEntities, mewmoryEntities } from '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/entities.js';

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
        expect(handler).toMatch(/if \(mewmory\.view && Object\.keys\(mewmory\.filters \|\| \{\}\)\.length === 0\) \{\s+memoryView = mewmory\.view;/);
        expect(handler.indexOf('memoryView = mewmory.view')).toBeLessThan(handler.indexOf('loadMemory()'));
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
    const index = source('index.js');
    const css = source('style.css');

    it('registers the Codex and Memory inspector panels', () => {
        expect(codex).toContain('registerInspectorPanel(\'codex\'');
        expect(codex).toContain('registerInspectorPanel(\'memory\'');
        expect(index).toContain('codex.mount()');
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
