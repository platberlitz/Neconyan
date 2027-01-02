/* global globalThis */
import { parse } from '@adobe/css-tools';
import { beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modeRoot = path.join(repoRoot, 'public', 'scripts', 'boxes-and-kitties');
const stylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties.css'), 'utf8');
const panelsStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-panels.css'), 'utf8');
const layoutsStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-layouts.css'), 'utf8');
const studioStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-studio.css'), 'utf8');
const effectsStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-effects.css'), 'utf8');
const battleStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-battle.css'), 'utf8');
const audioStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-audio.css'), 'utf8');
const playStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-play.css'), 'utf8');
const chatroomStylesheet = fs.readFileSync(path.join(repoRoot, 'public', 'css', 'neconyan-boxes-and-kitties-chatroom.css'), 'utf8');
const combinedStylesheet = `${stylesheet}\n${panelsStylesheet}\n${layoutsStylesheet}\n${studioStylesheet}\n${effectsStylesheet}\n${battleStylesheet}\n${audioStylesheet}\n${playStylesheet}\n${chatroomStylesheet}`;

const BK_CSS_1 = Object.freeze({
    surfaces: ['--bk-table', '--bk-page', '--bk-plaque', '--bk-tray'],
    inkAndLines: ['--bk-ink', '--bk-ink-quiet', '--bk-rule', '--bk-accent', '--bk-accent-line', '--bk-on-accent'],
    shape: ['--bk-radius-page', '--bk-radius-plaque', '--bk-seal-size', '--bk-plaque-gap', '--bk-shadow', '--bk-space'],
    reading: ['--bk-font-narration', '--bk-narration-size', '--bk-narration-leading', '--bk-measure', '--bk-voice-strength'],
    stage: ['--bk-stage-height', '--bk-scrim', '--bk-vignette', '--bk-sprite-scale', '--bk-sprite-shift', '--bk-focus-x', '--bk-focus-y'],
    atmosphere: ['--bk-genre-hue', '--bk-tint-strength', '--bk-grain'],
});

const STABLE_HOOKS = ['bk-stage', 'bk-plate', 'bk-story', 'bk-plaque', 'bk-seal', 'bk-tray', 'bk-stamp', 'bk-crest', 'bk-clock', 'bk-token', 'bk-ruling', 'bk-sheet', 'bk-chronicle', 'bk-colophon'];
const ALLOWED_SOURCE_TOKENS = new Set([
    '--neco-canvas', '--neco-surface', '--neco-raised', '--neco-rail', '--neco-ink', '--neco-muted', '--neco-border',
    '--neco-ginger', '--neco-ginger-hover', '--neco-on-accent', '--neco-sidebar-offset', '--neco-sidebar-offset-right', '--neco-svg-paw',
]);

function kebab(name) {
    return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

class FakeNode {
    constructor() {
        this.childNodes = [];
        this.parentNode = null;
    }

    get firstChild() {
        return this.childNodes[0] ?? null;
    }

    append(...nodes) {
        for (const item of nodes) {
            const node = item instanceof FakeNode ? item : new FakeText(String(item));
            node.parentNode?.removeChild(node);
            node.parentNode = this;
            this.childNodes.push(node);
        }
    }

    removeChild(node) {
        this.childNodes = this.childNodes.filter(child => child !== node);
        node.parentNode = null;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }

    replaceChildren(...nodes) {
        for (const child of [...this.childNodes]) {
            child.remove();
        }
        this.append(...nodes);
    }

    get textContent() {
        return this.childNodes.map(child => child.textContent).join('');
    }

    set textContent(value) {
        this.replaceChildren();
        if (value !== '' && value !== null && value !== undefined) {
            this.append(new FakeText(String(value)));
        }
    }
}

class FakeText extends FakeNode {
    constructor(data) {
        super();
        this.data = data;
    }

    get textContent() {
        return this.data;
    }
}

class FakeElement extends FakeNode {
    constructor(tagName) {
        super();
        this.tagName = tagName.toUpperCase();
        this.attributes = new Map();
        this.listeners = new Map();
        const element = this;
        this.dataset = new Proxy({}, {
            set(_target, key, value) {
                element.setAttribute(`data-${kebab(String(key))}`, String(value));
                return true;
            },
            get(_target, key) {
                return element.getAttribute(`data-${kebab(String(key))}`) ?? undefined;
            },
        });
        this.style = { setProperty: (name, value) => this.setAttribute('style', `${name}: ${value}`) };
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    toggleAttribute(name, force) {
        const on = force ?? !this.hasAttribute(name);
        if (on) this.setAttribute(name, '');
        else this.removeAttribute(name);
        return on;
    }

    get className() {
        return this.getAttribute('class') ?? '';
    }

    set className(value) {
        this.setAttribute('class', value);
    }

    get hidden() {
        return this.hasAttribute('hidden');
    }

    set hidden(value) {
        this.toggleAttribute('hidden', Boolean(value));
    }

    get disabled() {
        return this.hasAttribute('disabled');
    }

    set disabled(value) {
        this.toggleAttribute('disabled', Boolean(value));
    }

    get classList() {
        const names = () => new Set(this.className.split(/\s+/).filter(Boolean));
        const write = set => { this.className = [...set].join(' '); };
        return {
            add: (...added) => write(new Set([...names(), ...added])),
            remove: (...removed) => write([...names()].filter(name => !removed.includes(name))),
            contains: name => names().has(name),
            toggle: (name, force) => {
                const on = force ?? !names().has(name);
                if (on) write(new Set([...names(), name])); else write([...names()].filter(other => other !== name));
                return on;
            },
        };
    }

    addEventListener(type, listener) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }

    removeEventListener() {}

    querySelectorAll(selector) {
        const matches = node => (selector.startsWith('.')
            ? node.className.split(/\s+/).includes(selector.slice(1))
            : node.tagName === selector.toUpperCase());
        const found = [];
        const walk = node => {
            for (const child of node.childNodes) {
                if (!(child instanceof FakeElement)) continue;
                if (matches(child)) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }
}

function installFakeDom() {
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: tag => new FakeElement(tag),
        createElementNS: (_namespace, tag) => new FakeElement(tag),
        createTextNode: text => new FakeText(text),
        getElementById: () => null,
    };
}

function collect(node, found = { classes: new Set(), attributes: new Set(), tags: new Set() }) {
    if (node instanceof FakeElement) {
        found.tags.add(node.tagName.toLowerCase());
        for (const name of node.className.split(/\s+/).filter(Boolean)) {
            found.classes.add(name);
        }
        for (const [name, value] of node.attributes) {
            if (name.startsWith('data-bk-')) {
                found.attributes.add(name);
                found.attributes.add(`${name}=${value}`);
            }
        }
    }
    for (const child of node.childNodes) {
        collect(child, found);
    }
    return found;
}

const sheet = {
    name: 'Wren Ashdown', archetype: 'scout', look: '',
    attributes: {}, skills: { stealth: 55, notice: 40 },
    health: { now: 9, max: 12 }, resolve: { now: 6, max: 8 }, supplies: 3,
    statuses: [{ id: 'bleeding', label: 'Bleeding', since: 2 }],
    scars: [{ group: 'body', source: 'fall', turn: 2 }],
    inventory: [{ key: 'lamp', name: 'Brass lamp', tags: [], bonus: { skill: 'notice', value: 5 }, uses: null, consumable: false, damaged: false }],
    secondWinds: 1,
};

const turn = {
    n: 3, act: 1, sceneTitle: 'The Stair', location: 'stair',
    choiceSets: [{ set: 1, source: 'template', burned: false, choices: [{ id: 'c1', text: 'Creep down', skill: 'stealth', band: 'trained', risk: 'medium', kind: 'act', target: 55 }] }],
    chosen: 'c1', spoken: null, skill: 'stealth', roll: 81, target: 55, outcome: 'CRITICAL FAILURE',
    effects: [{ type: 'health', delta: -5 }, { type: 'doom', delta: 1 }],
    narration: 'The step gives way.\n\nSomething below hears it.', narrationSource: 'template',
};

const view = {
    id: 'abcdefghijklmnopqrst',
    title: 'The Lantern Below',
    frozen: { tier: 'feral', length: 'standard', genre: 'cosmic-horror', limits: { rerollsPerTurn: 1, rerollsPerCampaign: 4, secondWinds: 2, turnCap: 40 } },
    world: { title: 'The Lantern Below', pitch: 'A lamp that should not be lit.' },
    state: {
        seq: 7, status: 'active', turn: 4, act: 1, phase: 'awaiting-advance', sheet,
        clocks: { doom: { now: 5, max: 8 }, objective: { now: 2, max: 6 } },
        scene: { title: 'The Stair', locationName: 'The old stair' },
        npcs: [],
        choices: { set: 1, offered: [], turnRerollsUsed: 0, campaignRerollsUsed: 0, rerollsLeft: 4 },
        advance: { act: 1, offers: [{ id: 'train-most', training: { stealth: 8 } }, { id: 'train-two', training: { notice: 4, lore: 4 } }, { id: 'hardy', maxHealth: 4, heal: 8 }] },
        journal: ['Found the lamp.'], revealedFacts: [], turns: [turn],
    },
};

const battleActors = [
    { id: 'pc', side: 'party', kind: 'pc', name: 'Wren Ashdown', role: null, hp: 9, hpMax: 12, guard: 2, guardMax: 4, statuses: [{ id: 'marked', label: 'Marked', rounds: 2 }], downed: false, dying: null, out: null, resource: { label: 'Nerve', cur: 3, max: 6 }, cooldowns: { 'lamp-flare': 1 }, stance: null },
    { id: 'bella', side: 'party', kind: 'member', name: 'Bella', role: 'controller', hp: 10, hpMax: 14, guard: 0, guardMax: 2, statuses: [], downed: false, dying: null, out: null, resource: null, cooldowns: {}, stance: 'protective', morale: 7 },
    { id: 'tam', side: 'party', kind: 'member', name: 'Tam Wren', role: 'striker', hp: 0, hpMax: 16, guard: 0, guardMax: 0, statuses: [], downed: true, dying: null, out: 'dead', resource: null, cooldowns: {}, stance: 'balanced' },
    { id: 'e-captain-1', side: 'foe', kind: 'enemy', name: 'Wrecker Captain', role: 'elite', hp: 20, hpMax: 34, guard: 4, guardMax: 10, statuses: [{ id: 'pinned', label: 'Pinned', rounds: 1 }], downed: false, dying: null, out: null, weak: ['ranged'], resist: [] },
    { id: 'e-wrecker-1', side: 'foe', kind: 'enemy', name: 'Wrecker 1', role: 'minion', hp: 0, hpMax: 6, guard: 0, guardMax: 0, statuses: [], downed: true, dying: null, out: null },
    { id: 'e-wrecker-2', side: 'foe', kind: 'enemy', name: 'Wrecker 2', role: 'minion', hp: 6, hpMax: 6, guard: 0, guardMax: 0, statuses: [], downed: false, dying: null, out: 'fled' },
    { id: 'e-wrecker-3', side: 'foe', kind: 'enemy', name: 'Wrecker 3', role: 'minion', hp: 6, hpMax: 6, guard: 0, guardMax: 0, statuses: [], downed: false, dying: null, out: null },
];

const battleView = {
    ...view,
    state: {
        ...view.state,
        phase: 'awaiting-choice',
        mode: 'battle',
        powers: { cards: [
            { id: 'lamp-flare', name: 'Lamp Flare', kind: 'strike', band: 'heavy', cost: 2, cooldown: 2, drawback: { kind: 'exposed', note: 'Leaves you open to a counter' } },
            { id: 'salt-ward', name: 'Salt Ward', kind: 'guard', band: 'standard', cost: 1, cooldown: 0 },
        ] },
        battle: {
            encounterId: 'quay', name: 'Wreckers on the Quay', frame: 'fight', pool: 'health', guardLabel: 'Guard',
            round: 3, maxRounds: 10, escalationFrom: 7, escalation: 0, escalatesNext: true, result: null, yieldOffered: false, canEscape: true,
            objective: { label: 'Hold the gate', text: 'Keep them off the gate.', progress: 1, need: 3, done: false },
            actors: battleActors,
            intents: [
                { enemyId: 'e-captain-1', kind: 'heavy', band: 'heavy', area: false, targetId: 'pc', label: 'Heavy blow at Wren Ashdown', harm: 9 },
                { enemyId: 'e-wrecker-3', kind: 'attack', band: 'light', area: false, targetId: null, label: 'Wrecker 3 readies an attack.' },
            ],
            setups: [{ status: 'pinned', by: 'bella', on: 'e-captain-1', round: 3 }],
            narration: 'The quay shakes.',
            report: {
                round: 2, of: 10,
                actions: [
                    { n: 1, name: 'Wren Ashdown', side: 'party', verb: 'Strike', targetName: 'Wrecker 1', roll: 31, target: 62, outcome: 'SUCCESS', detail: '7 harm.', fumble: false },
                    { n: 2, name: 'Bella', side: 'party', verb: 'House Rules', targetName: 'Wrecker Captain', roll: 70, target: 55, outcome: 'FAILURE', detail: 'Fumble: Bella is left Exposed.', fumble: true },
                    { n: 3, name: 'Wrecker Captain', side: 'foe', verb: 'Heavy blow', targetName: 'Tam Wren', roll: 5, target: 60, outcome: 'CRITICAL SUCCESS', detail: '18 harm.', fumble: false },
                    { n: 4, name: 'Wrecker 2', side: 'foe', verb: 'Flee', targetName: null, roll: null, target: null, outcome: 'SUCCESS', detail: '', fumble: false },
                ],
                mustShow: ['Tam Wren is dead: a heavy blow.', 'Wrecker 2 flees.'],
            },
        },
    },
};

const battleChoices = [
    { id: 'b1', text: 'Strike Wrecker 3', skill: 'melee', band: 'trained', risk: 'medium', kind: 'battle', target: 60, card: { type: 'strike', targetId: 'e-wrecker-3' } },
    { id: 'b2', text: 'Lamp Flare on Wrecker Captain', skill: 'lore', band: 'trained', risk: 'high', kind: 'battle', target: 55, card: { type: 'power', powerId: 'salt-ward', targetId: 'e-captain-1' } },
    { id: 'b3', text: 'Follow up Bella\'s Pin', skill: 'melee', band: 'trained', risk: 'medium', kind: 'battle', target: 70, card: { type: 'combo', memberId: 'bella', setup: 'pinned', targetId: 'e-captain-1' } },
    { id: 'b4', text: 'Coordinate with Bella', skill: 'persuade', band: 'trained', risk: 'low', kind: 'battle', target: 70, card: { type: 'coordinate', memberId: 'bella' } },
    { id: 'b5', text: 'Defend', skill: 'defence', band: 'trained', risk: 'low', kind: 'battle', target: 70, card: { type: 'defend' } },
    { id: 'b6', text: 'Reposition', skill: 'athletics', band: 'trained', risk: 'low', kind: 'battle', target: 70, card: { type: 'reposition', to: 'far' } },
    { id: 'b7', text: 'Attempt retreat', skill: 'athletics', band: 'trained', risk: 'medium', kind: 'battle', target: 50, card: { type: 'retreat' } },
    { id: 'b8', text: 'Yield and let them take you', skill: 'persuade', band: 'trained', risk: 'low', kind: 'battle', target: 90, card: { type: 'yield', noCheck: true } },
];

const chronicle = {
    schema: 'bk-chronicle/1', campaignId: view.id, title: 'The Lantern Below',
    scenario: { id: 'the-lantern-below', source: 'bundled' }, gm: { id: 'house-gm', kind: 'bundled' },
    genre: 'cosmic-horror', difficulty: 'feral', length: 'standard',
    startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-02T10:00:00.000Z',
    world: view.world, character: sheet,
    ending: { class: 'death', id: 'fell', title: 'Down the Stair', cause: 'Health ran out.', turn: 3 },
    summary: { turns: 3, criticalFailures: 1, criticalSuccesses: 0, rerollsUsed: 1, secondWindsUsed: 1, scars: 1, doomFinal: 5, fallbackTurns: 0 },
    opening: { text: 'The lamp is cold.', source: 'template' },
    turns: [turn],
    epilogue: { text: 'No one lit the lamp again.', source: 'template' },
    epitaph: 'She went first.',
    seal: { headHash: 'abcdef0123456789', seedCommit: 'x', seedReveal: 'y', rulesVersion: 1, rulesHash: 'z' },
};

let drawn;

beforeAll(async () => {
    installFakeDom();
    const { plaque, seal } = await import('../public/scripts/boxes-and-kitties/components/plaque.js');
    const { tray, stamp } = await import('../public/scripts/boxes-and-kitties/components/tray.js');
    const { sheetPanel } = await import('../public/scripts/boxes-and-kitties/components/sheet.js');
    const { clock } = await import('../public/scripts/boxes-and-kitties/components/clocks.js');
    const { renderHall } = await import('../public/scripts/boxes-and-kitties/views/hall.js');
    const { renderSetup } = await import('../public/scripts/boxes-and-kitties/views/setup.js');
    const { renderActBreak } = await import('../public/scripts/boxes-and-kitties/views/act-break.js');
    const { renderEnding } = await import('../public/scripts/boxes-and-kitties/views/ending.js');
    const { renderChronicle } = await import('../public/scripts/boxes-and-kitties/views/chronicle.js');
    const { createBattleView } = await import('../public/scripts/boxes-and-kitties/views/battle.js');
    const noop = () => {};
    const choice = { id: 'c1', text: 'Creep down', skill: 'stealth', band: 'trained', risk: 'deadly', kind: 'act', stakes: ['harm'], reward: [], target: 55 };
    const battle = createBattleView({ onStance: noop, onSheet: noop });
    battle.update(battleView, { stances: {}, choosing: true });
    battle.stage.querySelector('.bk-actor-token').listeners.get('click')[0]();
    await import('../public/scripts/boxes-and-kitties/views/battle-inspect.js');
    await new Promise(resolve => setTimeout(resolve, 0));
    const battleDeck = battle.deck(battleView, battleChoices.map(entry => ({ choice: entry, node: plaque(entry, { state: 'rest', onChoose: noop }) })), 'b');
    const root = new FakeElement('div');
    root.append(
        plaque(choice, { state: 'rest', onChoose: noop }),
        plaque({ ...choice, risk: 'low' }, { state: 'chosen' }),
        plaque({ ...choice, risk: 'high' }, { state: 'locked' }),
        seal(choice),
        tray(turn, {}),
        ...['CRITICAL SUCCESS', 'SUCCESS', 'PARTIAL SUCCESS', 'FAILURE'].map(outcome => stamp(outcome)),
        sheetPanel(view, {}),
        clock('Doom', { now: 5, max: 8 }, 'doom'),
        renderHall({
            overview: { active: [{ id: view.id, title: view.title, tier: 'feral', length: 'standard', turn: 4, status: 'active', startedAt: chronicle.startedAt }], archivedCount: 1, limits: { maxActiveCampaigns: 3 }, scenarios: [] },
            archive: { items: [{ id: 'bcdefghijklmnopqrstu', title: 'Old run', tier: 'housecat', length: 'short', turn: 9, startedAt: chronicle.startedAt, endedAt: chronicle.endedAt, ending: { class: 'death' } }] },
            actions: { newGame: noop, close: noop, openCampaign: noop, openChronicle: noop },
        }),
        renderSetup({
            overview: { scenarios: [{ id: 'the-lantern-below', title: 'The Lantern Below', pitch: 'A lamp.', genre: 'cosmic-horror', length: 'standard', recommendedTier: 'alley-cat' }] },
            rules: { tiers: { housecat: { label: 'Housecat' }, 'alley-cat': { label: 'Alley Cat' } }, lengths: { short: { label: 'Short' }, standard: { label: 'Standard' } }, archetypes: { scout: { label: 'Scout' } } },
            settings: { defaultTier: 'alley-cat', defaultLength: 'standard' },
            actions: { begin: async () => {}, back: noop },
        }),
        sheetPanel({ ...view, persona: { name: 'Mira', title: 'Lamp keeper', notes: ['Rival'], portraitFrom: 'note', portraitUrl: `/api/boxes-and-kitties/campaigns/${view.id}/portrait?v=abcdef012345` } }, {}),
        renderSetup({
            overview: { scenarios: [{ id: 'the-lantern-below', title: 'The Lantern Below', pitch: 'A lamp.', genre: 'cosmic-horror', length: 'standard', recommendedTier: 'alley-cat' }] },
            rules: { tiers: { housecat: { label: 'Housecat' } }, lengths: { short: { label: 'Short' } }, archetypes: { scout: { label: 'Scout' } } },
            settings: { defaultTier: 'housecat', defaultLength: 'short' },
            personas: {
                recentId: 'mira.png',
                maxNotes: 3,
                caps: { note: 1500, campaignNotes: 1200 },
                personas: [{
                    id: 'mira.png', name: 'Mira', title: 'Lamp keeper', descriptionPreview: 'Keeps the lamp.', portraitUrl: '/api/boxes-and-kitties/persona-thumbnail/mira.png',
                    notes: [
                        { id: 'rival', name: 'Rival', preview: 'A rival.', length: 40, portraitUrl: '/api/boxes-and-kitties/persona-note-portrait/mira.png/rival' },
                        { id: 'long', name: 'Long', preview: 'A long note.', length: 2400, portraitUrl: null },
                    ],
                }],
            },
            notes: { notes: [{ id: 'cdefghijklmnopqrstuv', name: 'Quiet run', text: 'Keep it quiet.', personaId: null, scenarioId: null }] },
            api: { suggestCharacter: async () => ({ archetype: 'scout', label: 'Scout', reasons: [] }), createNote: async () => ({}), deleteNote: async () => ({}) },
            actions: { begin: async () => {}, back: noop },
        }),
        renderActBreak(view, { onAdvance: noop }),
        renderEnding({ result: { chronicle, verified: true, verification: 'verified' }, actions: { back: noop, openChronicle: noop } }),
        renderChronicle({
            result: { chronicle, verified: true, verification: 'verified' },
            campaignId: view.id,
            api: { exportUrl: (id, format) => `/api/boxes-and-kitties/archive/${id}/export?format=${format}` },
            signal: new AbortController().signal,
            actions: { back: noop },
        }),
        battle.stage,
        battle.side,
        battle.report(battleView),
        ...battleDeck,
    );
    drawn = collect(root);
});

describe('Boxes & Kitties CSS contract bk-css/1', () => {
    const ast = parse(stylesheet, { source: 'neconyan-boxes-and-kitties.css' });
    const rootDeclarations = new Map();
    for (const rule of ast.stylesheet.rules) {
        if (rule.type === 'rule' && rule.selectors.includes('#bk-root')) {
            for (const declaration of rule.declarations) {
                if (declaration.type === 'declaration') rootDeclarations.set(declaration.property, declaration.value);
            }
        }
    }

    test.each(Object.entries(BK_CSS_1))('declares every %s token on #bk-root', (_group, tokens) => {
        for (const token of tokens) {
            expect({ token, declared: rootDeclarations.has(token) }).toEqual({ token, declared: true });
        }
    });

    test('builds the tokens only from the shared accent-aware sources', () => {
        const used = [...combinedStylesheet.matchAll(/var\((--neco-[a-z0-9-]+)/g)].map(match => match[1]);
        expect(used.length).toBeGreaterThan(0);
        expect([...new Set(used)].filter(token => !ALLOWED_SOURCE_TOKENS.has(token))).toEqual([]);
        expect(rootDeclarations.get('--bk-accent')).toBe('var(--neco-ginger)');
        expect(rootDeclarations.get('--bk-on-accent')).toBe('var(--neco-on-accent)');
    });

    test('guards the accent line on light pages and darkens quiet ink under Windows 98', () => {
        expect(stylesheet).toMatch(/:root\[data-sb-surface-tone='light'\] #bk-root \{[^}]*--bk-accent-line:/);
        expect(stylesheet).toMatch(/:root\[data-sb-theme='windows-98'\] #bk-root \{[^}]*--bk-ink-quiet:/);
    });

    test('keeps what every table needs in the sheets that load without opening the studio or a fight', () => {
        const entry = fs.readFileSync(path.join(modeRoot, 'index.js'), 'utf8');
        const parts = [...entry.match(/BASE_STYLESHEETS = [\s\S]*?\]\);/)[0].matchAll(/sheetUrl\('([^']*)'\)/g)].map(match => match[1]);
        const base = parts.map(part => fs.readFileSync(path.join(repoRoot, 'public', 'css', `neconyan-boxes-and-kitties${part}.css`), 'utf8')).join('\n');
        expect(base).toMatch(/\[data-bk-tight\] \.bk-working-face[^}]*display: none/);
        expect(base).toMatch(/\[data-bk-tight\] \.bk-working-cue[^}]*\{ position: absolute/);
        expect(base).toMatch(/\[data-bk-tight='row'\] \.bk-working-actions > button \{[^}]*min-width: 44px/);
        expect(base).toMatch(/\.bk-topbar-titles \{ grid-template-columns: minmax\(0, 1fr\)/);
    });

    test('draws the stable class hooks', () => {
        const tableSource = fs.readFileSync(path.join(modeRoot, 'views', 'table.js'), 'utf8');
        for (const hook of STABLE_HOOKS) {
            const present = drawn.classes.has(hook) || new RegExp(`['" ]${hook}['" ]`).test(tableSource);
            expect({ hook, present }).toEqual({ hook, present: true });
            expect({ hook, styled: stylesheet.includes(`.${hook}`) }).toEqual({ hook, styled: true });
        }
    });

    test('draws the state attributes the stylesheet relies on', () => {
        for (const attribute of [
            'data-bk-state=rest', 'data-bk-state=chosen', 'data-bk-state=locked', 'data-bk-risk=deadly',
            'data-bk-outcome=critical-success', 'data-bk-outcome=success', 'data-bk-outcome=partial',
            'data-bk-outcome=failure', 'data-bk-outcome=critical-failure', 'data-bk-ending=death', 'data-bk-vital', 'data-bk-clock',
        ]) {
            expect({ attribute, drawn: drawn.attributes.has(attribute) }).toEqual({ attribute, drawn: true });
        }
    });

    test('draws the persona picker and the sheet portrait for the class check', () => {
        for (const name of ['bk-persona-option', 'bk-persona-portrait', 'bk-persona-note', 'bk-campaign-notes', 'bk-preset', 'bk-suggest-go', 'bk-sheet-portrait', 'bk-sheet-persona']) {
            expect({ name, drawn: drawn.classes.has(name) }).toEqual({ name, drawn: true });
        }
    });

    test('styles every class the views draw', () => {
        // Behaviour hooks on shell buttons: the shell owns their look.
        const behaviourHooks = new Set([
            'bk-heading', 'bk-new-game', 'bk-close', 'bk-back', 'bk-begin', 'bk-rest-less', 'bk-rest-more',
            'bk-advance-go', 'bk-open-chronicle', 'bk-copy', 'bk-export', 'bk-scn-make', 'bk-scn-import', 'bk-scn-file', 'bk-scn-build',
            // Surprise Me's 'Build it with me' and the 'Kept surprises' list: styled by .bk-button, [data-bk-pair] and .bk-srp-set.
            'bk-srp-build', 'bk-srp-build-row', 'bk-srp-kept',
        ]);
        const unstyled = [...drawn.classes]
            .filter(name => name.startsWith('bk-') && !/^bk-button-/.test(name) && !behaviourHooks.has(name))
            .filter(name => !new RegExp(`\\.${name}(?![\\w-])`).test(combinedStylesheet));
        expect(unstyled).toEqual([]);
    });

    test('draws the battle hooks and state attributes', () => {
        for (const name of ['bk-battle', 'bk-actor', 'bk-intent', 'bk-party-strip', 'bk-power', 'bk-combo', 'bk-report', 'bk-inspect', 'bk-power-inert', 'bk-exit', 'bk-fumble', 'bk-ribbon', 'bk-round-dial', 'bk-battle-sheet', 'bk-deck-group']) {
            expect({ name, drawn: drawn.classes.has(name) }).toEqual({ name, drawn: true });
        }
        for (const attribute of [
            'data-bk-side=party', 'data-bk-side=foe', 'data-bk-intent=heavy', 'data-bk-intent=attack',
            'data-bk-actor-state=up', 'data-bk-actor-state=downed', 'data-bk-actor-state=dead', 'data-bk-actor-state=fled',
        ]) {
            expect({ attribute, drawn: drawn.attributes.has(attribute) }).toEqual({ attribute, drawn: true });
        }
        for (const hook of ['[data-bk-mode=\'battle\']', '--bk-hp:', '--bk-guard:', '--bk-resource:', '--bk-intent:', '--bk-downed:', '[data-bk-b-report=\'short\']', '[data-bk-b-harm=\'bars\']', '[data-bk-b-deck=\'list\']', '[data-bk-b-layout=\'compact\']', '[data-bk-b-party-strip=\'sheet\']', '[data-bk-b-enemies=\'sprites\']']) {
            expect({ hook, styled: combinedStylesheet.includes(hook) }).toEqual({ hook, styled: true });
        }
    });

    test('styles the speaker focus, aside box, sprite fit and motion hooks', () => {
        for (const hook of [
            '[data-bk-focus=\'listening\']', '[data-bk-focus=\'speaking\']', '[data-bk-talk=\'true\']', '[data-bk-framing=\'whole\']',
            '[data-bk-fresh=\'true\']', '[data-bk-cue=\'hit\']', '[data-bk-aside-side=\'start\']',
            '.bk-aside-box', '.bk-bubble--context', '.bk-page-inner--aside', '.bk-hit-num',
            '--bk-x', '--bk-y', '--bk-w', '--bk-h', '[data-bk-cutout=\'false\']', '[data-bk-solo=\'drop\']', '.bk-roll-strip', '--bk-focal-zoom', '--bk-rest-filter',
        ]) {
            expect({ hook, styled: combinedStylesheet.includes(hook) }).toEqual({ hook, styled: true });
        }
        expect(combinedStylesheet).toMatch(/--bk-rest-filter:\s*grayscale\(/);
    });

    test('draws headings as h1, h2 or role=heading only', () => {
        expect([...drawn.tags].filter(tag => /^h[3-6]$/.test(tag))).toEqual([]);
    });
});
