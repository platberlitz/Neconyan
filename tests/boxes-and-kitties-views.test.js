/* global globalThis */
import { beforeAll, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { createInitialState, dispositionWord } from '../src/boxes-and-kitties/store/state.js';
import { CAMPAIGN_ID, makeWorld } from './boxes-and-kitties-fixtures.js';

// Plan M3.2: the Sheet, Clocks, Journal, Cast, Relationships and Map views are
// drawn from the public campaign view alone. A sealed marker in the world must
// never reach the projection, and so never reach a view.

const stylesheet = fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties.css', import.meta.url), 'utf8');

function kebab(name) {
    return name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

class FakeNode {
    constructor() {
        this.childNodes = [];
        this.parentNode = null;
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
        for (const child of [...this.childNodes]) child.remove();
        this.append(...nodes);
    }

    get firstChild() {
        return this.childNodes[0] ?? null;
    }

    get textContent() {
        return this.childNodes.map(child => child.textContent).join('');
    }

    set textContent(value) {
        this.replaceChildren();
        if (value !== '' && value !== null && value !== undefined) this.append(new FakeText(String(value)));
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
        this.localName = tagName.toLowerCase();
        this.attributes = new Map();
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
        if (value) this.setAttribute('hidden', '');
        else this.removeAttribute('hidden');
    }

    addEventListener() {}

    querySelectorAll() {
        return [];
    }
}

function installFakeDom() {
    globalThis.Node = FakeNode;
    globalThis.document = {
        createElement: tag => new FakeElement(tag),
        createElementNS: (_namespace, tag) => new FakeElement(tag),
        createTextNode: text => new FakeText(text),
    };
}

function walk(node, found = []) {
    if (node instanceof FakeElement) found.push(node);
    for (const child of node.childNodes) walk(child, found);
    return found;
}

const hasClass = (node, name) => node.className.split(/\s+/).includes(name);
const byClass = (root, name) => walk(root).filter(node => hasClass(node, name));
const one = (root, name) => byClass(root, name)[0] ?? null;
const words = root => walk(root).flatMap(node => [...node.attributes.values()]).join(' ') + ' ' + root.textContent;

const SEALED = [
    'MARKER-SECRET', 'MARKER-HIDDEN-FACT', 'MARKER-UNSEEN-ROOM', 'marker-unseen-room-id', 'MARKER-UNMET-NAME',
    'marker-unmet-id', 'MARKER-AFFORDANCE', 'MARKER-TAG', 'MARKER-LAIR', 'marker-lair-id',
];

function sealedWorld() {
    const world = makeWorld();
    world.public = { title: 'The Lantern Below', setting: 'A wet harbour town.' };
    world.sealed.locations = [
        { id: 'quay', name: 'Saltmere Quay', tags: ['MARKER-TAG'], links: ['office', 'marker-unseen-room-id'], affordances: [{ id: 'a', text: 'MARKER-AFFORDANCE' }] },
        { id: 'office', name: 'The Harbour Office', tags: [], links: ['quay', 'marker-lair-id'], affordances: [] },
        { id: 'marker-unseen-room-id', name: 'MARKER-UNSEEN-ROOM', tags: ['MARKER-TAG'], links: ['quay', 'marker-lair-id'], affordances: [{ id: 'b', text: 'MARKER-AFFORDANCE' }] },
        { id: 'marker-lair-id', name: 'MARKER-LAIR', tags: [], links: ['office', 'marker-unseen-room-id'], affordances: [] },
    ];
    world.sealed.cast = [
        { id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', disposition: 'wary', secret: 'MARKER-SECRET', health: 777, location: 'quay' },
        { id: 'tom', name: 'Tom Gull', role: 'fisher', disposition: 'neutral', secret: 'MARKER-SECRET', location: 'office' },
        { id: 'marker-unmet-id', name: 'MARKER-UNMET-NAME', role: 'MARKER-SECRET', disposition: 'hostile', secret: 'MARKER-SECRET', location: 'marker-lair-id' },
    ];
    world.sealed.facts = [
        { id: 'f1', text: 'The lamp oil is fresh.', hidden: true },
        { id: 'f2', text: 'MARKER-HIDDEN-FACT', hidden: true },
    ];
    return world;
}

function campaignFor(views = null) {
    return {
        id: CAMPAIGN_ID,
        title: 'The Lantern Below',
        frozen: {
            tier: 'alley-cat',
            length: 'standard',
            genre: 'cosmic-horror',
            limits: { rerollsPerTurn: 1, rerollsPerCampaign: 6, secondWinds: 1, turnCap: 30 },
            ...(views ? { views } : {}),
        },
    };
}

// Starts at the quay with Ada, makes her friendlier, reveals one clue, walks to
// the office where Tom is, and lets a day pass at night.
function playedState(world) {
    const sheet = buildCharacter({ name: 'Wren Ashdown', archetype: 'scout' }, 'alley-cat');
    const start = createInitialState({ sheet, world, tierId: 'alley-cat', lengthId: 'standard' });
    return applyPreview(start, [
        { type: 'effects.applied', turn: 1, data: { effects: [{ type: 'npc.disposition', npc: 'ada', value: 1 }, { type: 'fact.reveal', id: 'f1' }] } },
        { type: 'scene.updated', turn: 1, data: { scene: { title: 'Harbour Office', location: 'office', npcsPresent: ['tom'], artCue: { mood: 'tense', timeOfDay: 'night' }, timeAdvance: 'day' } } },
        { type: 'turn.narrated', turn: 1, data: { turn: 1, narration: 'You walk up the hill.', journal: ['Ada warmed to you at the quay.'] } },
    ]);
}

function viewFor({ views = null, world = sealedWorld() } = {}) {
    return publicCampaign(campaignFor(views), world, playedState(world));
}

let ui;

beforeAll(async () => {
    installFakeDom();
    ui = {
        ...await import('../public/scripts/boxes-and-kitties/components/trackers.js'),
        ...await import('../public/scripts/boxes-and-kitties/components/sheet.js'),
        ...await import('../public/scripts/boxes-and-kitties/ui.js'),
        ...await import('../public/scripts/boxes-and-kitties/look-css.js'),
        ...await import('../public/scripts/boxes-and-kitties/shared/ui-schema.js'),
    };
});

describe('public projection for the tracker views', () => {
    it('keeps every sealed marker out of the browser view', () => {
        const json = JSON.stringify(viewFor());
        for (const marker of SEALED) expect(json).not.toContain(marker);
        expect(json).not.toContain('777');
    });

    it('lists only the people met, with no secret or health', () => {
        const { state } = viewFor();
        expect(state.cast.map(person => person.id)).toEqual(['ada', 'tom']);
        expect(state.cast[0]).toEqual({ id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', alive: true, present: false, disposition: 'neutral' });
        expect(state.cast[1]).toMatchObject({ id: 'tom', present: true, disposition: 'neutral' });
        for (const person of state.cast) expect(Object.keys(person).sort()).toEqual(['alive', 'disposition', 'id', 'name', 'present', 'role']);
    });

    it('draws visited places by name and each unexplored exit as its own unnamed door', () => {
        const { map } = viewFor().state;
        const visited = map.nodes.filter(node => node.visited);
        expect(visited).toEqual([
            { key: 'quay', name: 'Saltmere Quay', visited: true, current: false },
            { key: 'office', name: 'The Harbour Office', visited: true, current: true },
        ]);
        const doors = map.nodes.filter(node => !node.visited);
        // The unseen room and the lair are two different doors, and neither is named.
        expect(doors).toEqual([
            { key: 'unknown-1', name: null, visited: false, current: false },
            { key: 'unknown-2', name: null, visited: false, current: false },
        ]);
        expect(map.links).toEqual([['quay', 'office'], ['quay', 'unknown-1'], ['office', 'unknown-2']]);
    });

    it('counts days and sends the views kept at setup', () => {
        const view = viewFor({ views: { map: false, cast: true, clues: false, journal: true, clock: true } });
        expect(view.state.time).toEqual({ day: 2 });
        expect(view.frozen.views).toEqual({ map: false, cast: true, clues: false, journal: true, clock: true });
        expect(viewFor().frozen.views).toEqual({ map: true, cast: true, clues: true, journal: true, clock: true });
    });

    it('rebuilds places and people for a state saved before they were tracked', () => {
        const world = sealedWorld();
        const old = playedState(world);
        delete old.visited;
        delete old.met;
        delete old.day;
        const next = applyPreview(old, [{ type: 'summary.updated', turn: 2, data: { text: 'x', throughTurn: 1 } }]);
        expect(next.visited).toEqual(['office']);
        expect(next.met).toEqual(['tom']);
        expect(next.day).toBe(1);
    });
});

describe('disposition steps', () => {
    it('maps the five steps from hostile to devoted', () => {
        expect([-2, -1, 0, 1, 2].map(dispositionWord)).toEqual(['hostile', 'wary', 'neutral', 'friendly', 'devoted']);
        expect(dispositionWord(9)).toBe('devoted');
        expect(dispositionWord(-9)).toBe('hostile');
        expect(ui.DISPOSITIONS).toEqual(['hostile', 'wary', 'neutral', 'friendly', 'devoted']);
        expect(ui.dispositionStep('friendly')).toBe(3);
        expect(ui.dispositionStep('nonsense')).toBe(2);
        expect(ui.dispositionLabel('devoted')).toBe('Devoted');
    });

    it('fills one step per level and always writes the word', () => {
        for (const [word, filled] of [['hostile', 1], ['wary', 2], ['neutral', 3], ['friendly', 4], ['devoted', 5]]) {
            const meter = ui.relationshipMeter(word);
            const steps = byClass(meter, 'bk-bond-step');
            expect(steps).toHaveLength(5);
            expect(steps.filter(step => step.getAttribute('data-bk-on') === 'true')).toHaveLength(filled);
            expect(one(meter, 'bk-bond-word').textContent).toBe(ui.dispositionLabel(word));
            expect(meter.getAttribute('data-bk-disposition')).toBe(word);
        }
    });
});

describe('views drawn from a fixture state', () => {
    it('draws the Cast with presence, life and relationship', () => {
        const view = viewFor();
        view.state.cast.push({ id: 'old', name: 'Old Harrow', role: 'keeper', alive: false, present: false, disposition: 'hostile' });
        const panel = ui.castPanel(view);
        const people = byClass(panel, 'bk-person');
        expect(people.map(node => one(node, 'bk-person-name').textContent)).toEqual(['Tom Gull', 'Ada Marsh', 'Old Harrow']);
        expect(people[0].getAttribute('data-bk-present')).toBe('true');
        expect(one(people[0], 'bk-person-here').textContent).toBe('Here now');
        expect(one(people[2], 'bk-person-fallen').textContent).toBe('Fallen');
        expect(one(people[2], 'bk-bond')).toBeNull();
        expect(one(people[1], 'bk-bond-word').textContent).toBe('Neutral');
        for (const marker of SEALED) expect(words(panel)).not.toContain(marker);
    });

    it('lights visited places, marks where the hero stands and leaves doors unnamed', () => {
        const panel = ui.mapPanel(viewFor());
        const nodes = byClass(panel, 'bk-map-node');
        expect(nodes.map(node => node.getAttribute('data-bk-place'))).toEqual(['visited', 'current', 'unknown', 'unknown']);
        expect(byClass(nodes[1], 'bk-map-ring')).toHaveLength(1);
        expect(byClass(nodes[0], 'bk-map-ring')).toHaveLength(0);
        expect(nodes[2].textContent).toBe('?');
        expect(byClass(panel, 'bk-map-road')).toHaveLength(3);
        expect(byClass(panel, 'is-unknown')).toHaveLength(2);
        const here = walk(panel).filter(node => node.getAttribute('data-bk-place') === 'current' && node.tagName === 'LI');
        expect(here[0].textContent).toBe('The Harbour OfficeYou are here');
        expect(one(panel, 'bk-map-figure').getAttribute('aria-label')).toBe('You are at The Harbour Office. 2 places visited. 2 ways not yet explored.');
        expect(one(panel, 'bk-map-doors').textContent).toBe('2 ways not yet explored');
        for (const marker of SEALED) expect(words(panel)).not.toContain(marker);
    });

    it('lays the map out in rows from the first place and wraps long names', () => {
        const layout = ui.layoutMap({ nodes: [{ key: 'a', visited: true, name: 'A' }, { key: 'b', visited: true, name: 'B' }, { key: 'c', visited: false }, { key: 'd', visited: true, name: 'D' }], links: [['a', 'b'], ['a', 'c'], ['x', 'a']] });
        const at = Object.fromEntries(layout.nodes.map(node => [node.key, node]));
        expect(at.a.y).toBeLessThan(at.b.y);
        expect(at.b.y).toBe(at.c.y);
        expect(at.d.y).toBeGreaterThan(at.b.y);
        expect(layout.links).toHaveLength(2);
        expect(ui.labelLines('The Very Long Lighthouse Stair Of Doom', 100)).toEqual(['The Very Long', 'Lighthouse…']);
        expect(ui.labelLines('Quay', 300)).toEqual(['Quay']);
    });

    it('writes the Journal and the Clues', () => {
        const panel = ui.notesPanel(viewFor());
        expect(byClass(panel, 'bk-section-title').map(node => node.textContent)).toEqual(['Journal', 'Clues']);
        const lists = byClass(panel, 'bk-journal-list');
        expect(lists[0].textContent).toBe('Ada warmed to you at the quay.');
        expect(lists[1].textContent).toBe('The lamp oil is fresh.');
        for (const marker of SEALED) expect(words(panel)).not.toContain(marker);
    });

    it('draws the Sheet with skills, clocks, the in-world clock and the people here', () => {
        const view = viewFor();
        const panel = ui.sheetPanel(view, { people: true });
        expect(one(panel, 'bk-name').textContent).toContain('Wren Ashdown');
        expect(byClass(panel, 'bk-vital').map(node => node.getAttribute('data-bk-vital'))).toEqual(['health', 'resolve']);
        expect(byClass(panel, 'bk-clock').map(node => node.getAttribute('data-bk-clock'))).toEqual(['doom', 'objective']);
        const skills = byClass(panel, 'bk-skills')[0].childNodes;
        expect(skills).toHaveLength(12);
        const values = skills.map(row => Number(row.childNodes[1].textContent));
        expect(values).toEqual([...values].sort((a, b) => b - a));
        expect(one(panel, 'bk-world-clock').textContent).toBe('Day 2 · Night');
        expect(one(panel, 'bk-people-here').textContent).toBe('People hereTom GullNeutral');
        expect(byClass(panel, 'bk-sheet-portrait')).toHaveLength(0);
    });

    it('sets the persona portrait through the loaded-images helper', () => {
        const view = { ...viewFor(), persona: { name: 'Mira', portraitFrom: 'persona', portraitUrl: '/api/boxes-and-kitties/campaigns/x/portrait?v=1' } };
        const image = one(ui.sheetPanel(view), 'bk-sheet-portrait');
        expect(image.getAttribute('src')).toBe('/api/boxes-and-kitties/campaigns/x/portrait?v=1');
        expect(image.getAttribute('alt')).toBe('Wren Ashdown\'s portrait');
    });
});

describe('empty states', () => {
    const blank = () => {
        const view = viewFor();
        view.state = { ...view.state, cast: [], map: { nodes: [], links: [] }, journal: [], revealedFacts: [], npcs: [], time: { day: 1 }, scene: { ...view.state.scene, artCue: null } };
        return view;
    };

    it('says what fills each view', () => {
        const view = blank();
        expect(one(ui.castPanel(view), 'bk-quiet').textContent).toBe('No one met yet. People you meet join this list with how they feel about you.');
        expect(one(ui.mapPanel(view), 'bk-quiet').textContent).toBe('The map fills in as you travel.');
        expect(byClass(ui.notesPanel(view), 'bk-quiet').map(node => node.textContent)).toEqual(['Nothing written down yet.', 'No clues found yet.']);
        expect(one(ui.peopleHere(view), 'bk-quiet').textContent).toBe('No one else is here.');
    });

    it('leaves the in-world clock out until the story has said the time', () => {
        expect(ui.worldClock(blank())).toBeNull();
        const dawn = blank();
        dawn.state.scene.artCue = { timeOfDay: 'dawn' };
        expect(ui.worldClock(dawn).textContent).toBe('Day 1 · Dawn');
        const later = blank();
        later.state.time = { day: 3 };
        expect(ui.worldClock(later).textContent).toBe('Day 3');
    });
});

describe('view and widget settings', () => {
    it('drops the views switched off at setup', () => {
        const view = viewFor({ views: { map: false, cast: false, clues: false, journal: true, clock: false } });
        expect(ui.logPages(view).map(page => page.id)).toEqual(['notes']);
        expect(ui.worldClock(view)).toBeNull();
        expect(one(ui.sheetPanel(view), 'bk-world-clock')).toBeNull();
        // With Cast and Map off, the Journal still lists who was met and where the hero has been.
        const titles = byClass(ui.notesPanel(view), 'bk-section-title').map(node => node.textContent);
        expect(titles).toEqual(['Journal', 'People met', 'Places']);
        expect(ui.logPages(viewFor({ views: { map: false, cast: false, clues: false, journal: false, clock: true } }))).toEqual([]);
        expect(ui.logPages(viewFor({ views: { map: true, cast: true, clues: true, journal: false, clock: true } })).map(page => page.label)).toEqual(['Clues', 'Cast', 'Map']);
        expect(ui.logPages(viewFor()).map(page => page.label)).toEqual(['Journal', 'Cast', 'Map']);
    });

    it('tags every sheet widget so Table Studio placement can hide it', () => {
        const panel = ui.sheetPanel(viewFor(), { people: true });
        const widgets = new Set(walk(panel).map(node => node.getAttribute('data-bk-widget')).filter(Boolean));
        expect([...widgets].sort()).toEqual(['clocks', 'people', 'second-winds', 'statuses']);
        for (const widget of widgets) {
            expect(stylesheet).toContain(`#bk-root[data-bk-w-${widget}='hidden'] [data-bk-widget='${widget}']:not([data-bk-surface='true'])`);
        }
    });

    it('writes each widget placement onto #bk-root where the stylesheet reads it', () => {
        const root = new FakeElement('div');
        const values = ui.resolveUi({ preset: 'storybook-folio', overrides: { widgets: { people: 'hidden', clocks: 'sheet' } } });
        ui.applyLook(root, values, 'storybook-folio');
        expect(root.getAttribute('data-bk-w-people')).toBe('hidden');
        expect(root.getAttribute('data-bk-w-clocks')).toBe('sheet');
        expect(root.getAttribute('data-bk-w-statuses')).toBe('pinned');
    });
});
