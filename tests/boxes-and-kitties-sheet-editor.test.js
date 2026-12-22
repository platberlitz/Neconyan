/* global globalThis */
import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

// Setup's 'Character sheet' step (plan 8.4, 8.11): the points-left counters, steppers that
// stop at the budget instead of leaving it, edits saved only once every point is spent,
// the Simple Mode summary card, and the sheet panel's new rows (plan 8.7).

let editorModule;
let rowsModule;
let dom;

const BUDGET = {
    attributeMin: 3, attributeMax: 8, attributeTotal: 35, attributeShape: [8, 7, 6, 6, 6, 6, 6],
    trainingTotal: 60, trainingMax: 25, trainingShape: [25, 20, 15, 15, 10, 10, 10, 10, 10, 10, 10, 10],
    ranksTotal: 4, rankMax: 2, rankCost: 5, specialitiesMin: 2, specialitiesMax: 4,
    text: { skillLabel: 24, name: 32, sentence: 160, groundedIn: 80 }, counts: {},
};
const TRAINING = { melee: 0, ranged: 0, defence: 0, athletics: 0, stealth: 0, survival: 10, tinker: 5, lore: 25, notice: 10, persuade: 0, deceive: 0, intimidate: 0 };
const SHEET = {
    kind: 'persona',
    attributes: { strength: 3, perception: 8, endurance: 5, presence: 4, intelligence: 7, agility: 4, luck: 4 },
    training: TRAINING,
    skillLabels: { lore: 'Old Maps' },
    specialities: [{ id: 'sp1', name: 'Channel Pilot', parent: 'survival', rank: 1 }, { id: 'sp2', name: 'Star Sighting', parent: 'notice', rank: 1 }],
    traits: [{ id: 't1', name: 'Candle Reader', sentence: 'Sharp over a map.', edgeId: 'skill-alone', edgeParam: 'lore', flawId: 'skill-party', flawParam: 'notice', points: 1, edgeRule: '+5 to Old Maps when acting alone', flawRule: '-5 to Notice with the party beside them' }],
    perks: [{ id: 'p1', name: 'Fen Sense', sentence: 'Knows the water.', effectId: 'skill-ten-alone', param: 'survival', points: 2, rule: '+10 to Survival when acting alone' }],
    weaknesses: [{ id: 'w1', name: 'Bookish', sentence: 'No fighter.', effectId: 'harm-alone', param: null, points: 1, rule: '2 more harm taken when acting alone' }],
    clampNotes: ['Perception 9 lowered to 8: the limit at creation is 8.'],
    ratings: { lore: 53, notice: 42, survival: 30, tinker: 33 },
    use: {},
};
const CATALOGUE = [
    { id: 'harm-alone', points: 1, params: [], strength: '2 less harm taken when acting alone', cost: '2 more harm taken when acting alone', strengthAllowed: true },
    { id: 'nerve-hurt', points: 1, params: [], strength: '1 less Resolve lost at half Health or less', cost: '1 more Resolve lost at half Health or less', strengthAllowed: true },
];

beforeAll(async () => {
    dom = installMiniDom();
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    editorModule = await import('../public/scripts/boxes-and-kitties/views/sheet-editor.js');
    rowsModule = await import('../public/scripts/boxes-and-kitties/components/sheet-rows.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
    dom.document.documentElement.classList.toggle('neconyan-simple-mode', false);
});

function fakeApi() {
    const calls = [];
    let view = { draftId: 'abcdefghijklmnopqrst', status: 'ready', revision: 3, personaId: 'wren.png', budget: BUDGET, sheet: structuredClone(SHEET), catalogue: CATALOGUE };
    const api = {
        calls,
        respond: null,
        call: async (method, path, body) => {
            calls.push({ method, path, body: structuredClone(body) });
            const scripted = api.respond?.(method, path, body);
            if (scripted) return structuredClone(scripted);
            if (method === 'PUT') view = { ...view, revision: view.revision + 1, sheet: { ...structuredClone(SHEET), ...body.sheet } };
            return structuredClone(view);
        },
    };
    return api;
}

async function mount(api, persona = () => ({ id: 'wren.png', noteIds: [] })) {
    const editor = editorModule.createSheetEditor({
        api,
        context: () => ({ ensureDraft: async () => 'abcdefghijklmnopqrst', persona: persona(), tier: 'feral', archetypeLabel: 'Scholar', powers: [] }),
    });
    dom.document.body.append(editor.element);
    await editor.open();
    await settle();
    return editor;
}

const section = id => dom.document.querySelector(`[data-bk-sheet-section='${id}']`);
const counter = id => section(id).querySelector('p.bk-quiet').textContent;
const row = (id, label) => [...section(id).querySelectorAll('li')].find(item => item.textContent.startsWith(label));
const press = (id, label, which) => row(id, label).querySelector(`button[aria-label='One ${which}: ${label}']`);

describe('the Character sheet step', () => {
    test('counts the points left and stops the steppers at the budget', async () => {
        const api = fakeApi();
        await mount(api);
        expect(counter('attributes')).toBe('0 points left');
        expect(press('attributes', 'Strength', 'more').hasAttribute('disabled')).toBe(true);
        expect(press('attributes', 'Strength', 'less').hasAttribute('disabled')).toBe(true);
        press('attributes', 'Luck', 'less').dispatchEvent(new globalThis.Event('click'));
        await settle();
        expect(counter('attributes')).toBe('1 points left');
        // Perception is already the one 8; Intelligence is the one 7, so it may not climb either.
        expect(press('attributes', 'Perception', 'more').hasAttribute('disabled')).toBe(true);
        expect(press('attributes', 'Intelligence', 'more').hasAttribute('disabled')).toBe(true);
        expect(press('attributes', 'Strength', 'more').hasAttribute('disabled')).toBe(false);
        await new Promise(done => setTimeout(done, 450));
        expect(api.calls.filter(call => call.method === 'PUT')).toHaveLength(0);
        press('attributes', 'Strength', 'more').dispatchEvent(new globalThis.Event('click'));
        await new Promise(done => setTimeout(done, 450));
        await settle();
        const put = api.calls.find(call => call.method === 'PUT');
        expect(put.body.sheet.attributes).toMatchObject({ strength: 4, luck: 3 });
        expect(put.body.revision).toBe(3);
        expect(counter('skills')).toBe('0 training points left');
        expect(row('skills', 'Old Maps')).toBeTruthy();
        expect(section('attributes').textContent).toContain('Perception 9 lowered to 8: the limit at creation is 8.');
    });

    test('hands Begin the ready sheet, or nothing on the archetype route', async () => {
        const api = fakeApi();
        const editor = await mount(api);
        expect(await editor.forBegin()).toEqual({ sheetDraftId: 'abcdefghijklmnopqrst', sheetRevision: 3 });
        const archetype = [...dom.document.querySelectorAll('button')].find(item => item.textContent === 'Use an archetype instead');
        archetype.dispatchEvent(new globalThis.Event('click'));
        await settle();
        expect(dom.document.body.textContent).toContain('You will play the Scholar archetype');
        expect(await editor.forBegin()).toEqual({});
    });

    test('another persona starts from a draft of its own, never the sheet on screen', async () => {
        const api = fakeApi();
        let persona = { id: 'wren.png', noteIds: [] };
        const editor = await mount(api, () => persona);
        expect(section('perks').textContent).toContain('+10 to Survival when acting alone');
        persona = { id: 'bram.png', noteIds: [] };
        await editor.open();
        await settle();
        expect(section('perks')).toBeNull();
        expect(await editor.forBegin()).toEqual({});
        // The server answers with the new persona and no sheet yet, then the draft fails.
        const answers = { status: 'drafting', sheet: null };
        api.respond = (method, path) => (method === 'POST'
            ? { jobId: 'j1', sheet: { draftId: 'abcdefghijklmnopqrst', revision: 4, personaId: 'bram.png', budget: BUDGET, ...answers } }
            : path.endsWith('/sheet') ? { draftId: 'abcdefghijklmnopqrst', revision: 4, personaId: 'bram.png', budget: BUDGET, status: 'failed', reason: 'model_error', sheet: null } : null);
        const draft = [...dom.document.querySelectorAll('button')].find(item => item.textContent === 'Draft from my persona');
        draft.dispatchEvent(new globalThis.Event('click'));
        await settle();
        const posts = api.calls.filter(call => call.method === 'POST');
        expect(posts).toHaveLength(1);
        expect(posts[0].body).toMatchObject({ revision: 3, persona: { id: 'bram.png' }, section: null });
        expect(section('perks')).toBeNull();
        await new Promise(done => setTimeout(done, 700));
        await settle();
        expect(dom.document.body.textContent).toContain('Your sheet could not be drafted');
        expect(section('perks')).toBeNull();
        expect(await editor.forBegin()).toEqual({});
    });

    test('a change still waiting to be saved goes before a redraft, and a double press drafts once', async () => {
        const api = fakeApi();
        await mount(api);
        const name = section('perks').querySelector('input');
        name.value = 'Fen Nose';
        name.dispatchEvent(new globalThis.Event('input'));
        api.respond = (method, path, body) => (method === 'POST'
            ? { jobId: 'j1', sheet: { draftId: 'abcdefghijklmnopqrst', status: 'ready', revision: body.revision + 1, personaId: 'wren.png', budget: BUDGET, sheet: structuredClone(SHEET) } }
            : null);
        const redraft = section('traits').querySelector('button[aria-label=\'Redraft traits\']');
        redraft.dispatchEvent(new globalThis.Event('click'));
        redraft.dispatchEvent(new globalThis.Event('click'));
        await new Promise(done => setTimeout(done, 450));
        await settle();
        expect(api.calls.filter(call => call.method !== 'GET').map(call => [call.method, call.body.revision])).toEqual([['PUT', 3], ['POST', 4]]);
        expect(api.calls.find(call => call.method === 'PUT').body.sheet.perks[0].name).toBe('Fen Nose');
        expect(dom.document.querySelector('.bk-error').hidden).toBe(true);
    });

    test('Simple Mode shows a summary card with Looks good and Redraft, and no steppers', async () => {
        dom.document.documentElement.classList.toggle('neconyan-simple-mode', true);
        await mount(fakeApi());
        const card = dom.document.querySelector('[data-bk-sheet-summary]');
        expect(card.textContent).toContain('Strongest skills: Old Maps, Notice, Tinker');
        expect(card.textContent).toContain('Specialities: Channel Pilot, Star Sighting');
        expect(card.textContent).toContain('Perks: Fen Sense');
        expect([...card.querySelectorAll('button')].map(item => item.textContent)).toEqual(['Looks good', 'Redraft']);
        expect(dom.document.querySelector('[data-bk-sheet-section]')).toBeNull();
    });
});

describe('the sheet panel rows', () => {
    test('name no level for a campaign without levelling (plan 9.9)', () => {
        const panel = rowsModule.sheetRows({ level: 1, attributes: SHEET.attributes, ratings: {}, scale: {}, specialities: [], traits: [], perks: [], weaknesses: [] });
        expect(panel.querySelector('.bk-section-title').textContent).toBe('Attributes and skills');
        expect(panel.textContent).not.toContain('Level');
    });

    test('show attributes out of ten, ratings with scale words, specialities under their skill and closed groups', () => {
        const panel = rowsModule.sheetRows({
            level: 1,
            attributes: SHEET.attributes,
            skillLabels: { lore: 'Old Maps' },
            ratings: { melee: 12, lore: 53 },
            scale: { melee: 'Low', lore: 'Average' },
            specialities: [{ id: 'sp1', name: 'Channel Pilot', parent: 'survival', rank: 1, rule: '+5 to Survival when a move uses it' }],
            traits: [{ name: 'Candle Reader', sentence: 'Sharp over a map.', rule: '+5 to Old Maps when acting alone; -5 to Notice with the party beside them' }],
            perks: [{ name: 'Fen Sense', sentence: '', rule: '+10 to Survival when acting alone' }],
            weaknesses: [],
        }, { level: 1, marks: 0, needed: 3 });
        const text = panel.textContent;
        expect(text).toContain('Level 1');
        const attrs = [...panel.querySelectorAll('.bk-vt-attrs li')];
        expect(attrs.map(cell => cell.getAttribute('aria-label'))).toEqual(['Strength 3/10', 'Perception 8/10', 'Endurance 5/10', 'Presence 4/10', 'Intelligence 7/10', 'Agility 4/10', 'Luck 4/10']);
        expect(attrs.map(cell => cell.textContent)).toEqual(['Str3/10', 'Per8/10', 'End5/10', 'Pre4/10', 'Int7/10', 'Agi4/10', 'Luc4/10']);
        expect(text).toContain('Old Maps53 Average');
        expect(text).toContain('Melee12 Low');
        // A speciality sits inside its parent skill's line.
        expect(panel.querySelector('[data-bk-skill=\'survival\']').textContent).toContain('Channel Pilot: +5 to Survival when a move uses it');
        const groups = [...panel.querySelectorAll('details')];
        expect(groups.map(group => group.dataset.bkSheetGroup)).toEqual(['traits', 'perks']);
        expect(groups.every(group => !group.hasAttribute('open'))).toBe(true);
    });

    test('add no motion of their own', () => {
        const source = ['views/sheet-editor.js', 'components/sheet-rows.js'].map(file => fs.readFileSync(new URL(`../public/scripts/boxes-and-kitties/${file}`, import.meta.url), 'utf8')).join('\n');
        expect(source).not.toMatch(/animate\(|transition|revealUi/);
    });
});
