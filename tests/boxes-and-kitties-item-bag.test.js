/* global document */
import { beforeAll, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

let createItemBag;
let isSettled;
let speakerOf;
let resolveActorArt;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    ({ createItemBag, isSettled } = await import('../public/scripts/boxes-and-kitties/components/item-bag.js'));
    ({ speakerOf } = await import('../public/scripts/boxes-and-kitties/shared/beats.js'));
    ({ resolveActorArt } = await import('../public/scripts/boxes-and-kitties/shared/actor-art.js'));
});

const ID = 'abcdefghijklmnopqrst';
const verbs = (on = {}, reasons = {}) => ['use', 'combine', 'show', 'give', 'use-on'].map(id => ({
    id,
    enabled: Boolean(on[id]),
    reason: on[id] ? null : (reasons[id] ?? null),
}));

function viewOf({ phase = 'awaiting-choice', pending = null, seq = 7, objects = [], quick = { left: 1, max: 1 } } = {}) {
    return {
        id: ID,
        state: {
            seq,
            phase,
            pending,
            sheet: {
                inventory: [
                    { key: 'tonic-1', name: 'Salt tonic', tags: ['consumable'], uses: 2, consumable: 'heal-8', damaged: false },
                    { key: 'rope-1', name: 'Tarred rope', tags: ['tool'], bonus: { skill: 'athletics', value: 5 }, damaged: false },
                    { key: 'hook-1', name: 'Iron hook', tags: ['tool'], damaged: true },
                    { key: 'tin-1', name: 'Tin of good biscuits', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false },
                ],
            },
            adventure: {
                version: 'bk-adventure/1',
                pockets: [{ key: 'key-1', name: 'Brass key', tags: ['key'] }],
                items: [
                    { key: 'tonic-1', kind: 'remedy', verbs: verbs({ use: true, combine: true }, { show: 'Nobody here to show it to', give: 'Nobody here to give it to', 'use-on': 'Nothing here to use it on' }) },
                    { key: 'rope-1', kind: 'tool', verbs: verbs({ combine: true }, { use: 'It helps by itself when a check fits it' }) },
                    { key: 'hook-1', kind: 'plain', verbs: verbs({ combine: true }, { use: 'It is damaged' }) },
                    { key: 'tin-1', kind: 'gift', verbs: verbs({ give: true }, { use: 'Give it to someone' }) },
                    { key: 'key-1', kind: 'key', verbs: verbs({ show: true, 'use-on': objects.length > 0 }, { use: 'Show it, or use it on something' }) },
                ],
                targets: { npcs: [{ id: 'ada', name: 'Ada Marsh' }], objects },
                quick,
                primed: [],
                leftBehind: ['Old lantern'],
                leads: [],
                talk: null,
            },
        },
    };
}

function harness(viewOptions, reply = () => ({ seq: 8, result: { action: 'use', result: 'applied', line: null, effects: [{ type: 'item.use', key: 'tonic-1' }, { type: 'health', value: 8 }] } })) {
    const posted = [];
    const cues = [];
    const said = [];
    let refetched = 0;
    let view = viewOf(viewOptions);
    const api = {
        call: async (method, path, body) => {
            posted.push({ method, path, body });
            const out = reply(body);
            if (out instanceof Error) throw out;
            return out;
        },
    };
    const bag = createItemBag({
        api,
        getView: () => view,
        onRefetch: async () => { refetched += 1; },
        cue: name => cues.push(name),
        say: text => said.push(text),
    });
    dom.mount(bag.node);
    bag.update(view);
    return {
        bag,
        node: bag.node,
        posted,
        cues,
        said,
        get refetched() { return refetched; },
        setView(next) { view = next; bag.update(next); },
        slot: key => bag.node.querySelectorAll('.bk-bag-slot').find(entry => entry.dataset?.bkKey === key),
        verb: id => bag.node.querySelectorAll('.bk-bag-verb').find(entry => entry.dataset?.bkVerb === id),
        chip: label => bag.node.querySelectorAll('.bk-bag-chip').find(entry => entry.textContent.trim() === label),
    };
}

describe('Boxes & Kitties item bag', () => {
    test('lays out eight gear slots, a Pockets row and what was left behind, with no text box anywhere', () => {
        const t = harness();
        const grids = t.node.querySelectorAll('.bk-bag-grid');
        expect(grids).toHaveLength(2);
        expect(grids[0].querySelectorAll('.bk-bag-slot')).toHaveLength(8);
        expect(grids[0].querySelectorAll('.bk-bag-empty')).toHaveLength(4);
        expect(t.node.querySelector('.bk-bag-label').textContent).toBe('Pockets');
        expect(grids[1].querySelectorAll('.bk-bag-slot').map(entry => entry.dataset.bkKey)).toEqual(['key-1']);
        expect(t.slot('tonic-1').getAttribute('aria-label')).toBe('Salt tonic, x2');
        expect(t.slot('hook-1').getAttribute('aria-label')).toBe('Iron hook, damaged');
        expect(t.slot('tonic-1').dataset.bkKind).toBe('remedy');
        expect(t.node.querySelector('.bk-bag-quick').textContent).toBe('Quick uses left: 1 of 1');
        expect(t.node.querySelector('.bk-bag-left').textContent).toBe('Left behind: Old lantern');
        expect(t.node.querySelector('.bk-bag-wait')).toBeNull();
        expect(t.node.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0);
    });

    test('offers only the verbs the server allows and says why the others are off', () => {
        const t = harness();
        t.slot('rope-1').click();
        expect(t.slot('rope-1').getAttribute('aria-pressed')).toBe('true');
        expect(t.node.querySelector('.bk-bag-detail-name').textContent).toBe('Tarred rope');
        expect(t.node.querySelector('.bk-bag-effect').textContent).toBe('+5 Athletics when a check fits it');
        expect(t.node.querySelectorAll('.bk-bag-verb').map(entry => entry.dataset.bkVerb)).toEqual(['use', 'combine', 'show', 'give']);
        expect(t.node.querySelectorAll('.bk-bag-verb').map(entry => entry.hasAttribute('disabled'))).toEqual([true, false, true, true]);
        expect(t.node.querySelectorAll('.bk-bag-reasons li').map(entry => entry.textContent)).toEqual(['Use: It helps by itself when a check fits it']);
        expect(t.node.querySelectorAll('input, textarea, select, [contenteditable]')).toHaveLength(0);

        t.slot('rope-1').click();
        expect(t.node.querySelector('.bk-bag-detail')).toBeNull();
    });

    test('uses an item in two taps, shows what it did and hands the table a fresh view', async () => {
        const t = harness();
        t.slot('tonic-1').click();
        t.verb('use').click();
        await settle();
        expect(t.posted).toHaveLength(1);
        expect(t.posted[0].method).toBe('POST');
        expect(t.posted[0].path).toBe(`/campaigns/${ID}/item`);
        expect(Object.keys(t.posted[0].body).sort()).toEqual(['itemKey', 'requestId', 'seq', 'verb']);
        expect(t.posted[0].body).toMatchObject({ seq: 7, verb: 'use', itemKey: 'tonic-1' });
        expect(typeof t.posted[0].body.requestId).toBe('string');
        expect(t.cues).toEqual(['item-use']);
        expect(t.node.querySelector('.bk-bag-notice').textContent).toMatch(/Salt tonic/);
        expect(t.node.querySelector('.bk-bag-notice').textContent).toMatch(/8/);
        expect(t.said).toEqual([t.node.querySelector('.bk-bag-notice').textContent]);
        expect(t.refetched).toBe(1);
        expect(t.node.querySelector('.bk-bag-detail')).toBeNull();
    });

    test('combines by picking the second item, and a wrong pair reads the GM refusal', async () => {
        const t = harness({}, body => ({ seq: 8, result: { action: body.verb, result: 'no-match', line: 'That does not go together.', effects: [] } }));
        t.slot('rope-1').click();
        t.verb('combine').click();
        expect(t.node.querySelector('.bk-bag-ask').getAttribute('aria-label')).toBe('Pick the second item');
        expect(t.verb('combine').getAttribute('aria-pressed')).toBe('true');
        t.slot('hook-1').click();
        await settle();
        expect(t.posted.map(entry => entry.body)).toEqual([expect.objectContaining({ verb: 'combine', itemKey: 'rope-1', withKey: 'hook-1' })]);
        expect(t.cues).toEqual(['item-refuse']);
        expect(t.node.querySelector('.bk-bag-notice').textContent).toBe('That does not go together.');
        expect(t.slot('rope-1').getAttribute('aria-pressed')).toBe('true');
    });

    test('gives to a person from chips, and Escape or Cancel backs out without sending', async () => {
        const t = harness({}, () => ({ seq: 8, result: { action: 'give', result: 'applied', line: null, effects: [{ type: 'item.use', key: 'tin-1' }, { type: 'npc.disposition', npc: 'ada', value: 1 }] } }));
        t.slot('tin-1').click();
        t.verb('give').click();
        expect(t.node.querySelector('.bk-bag-prompt').textContent).toBe('Give it to');
        expect(document.activeElement).toBe(t.chip('Ada Marsh'));

        t.node.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' }));
        expect(t.node.querySelector('.bk-bag-ask')).toBeNull();
        expect(document.activeElement).toBe(t.slot('tin-1'));

        t.verb('give').click();
        t.chip('Cancel').click();
        expect(t.node.querySelector('.bk-bag-ask')).toBeNull();
        expect(t.posted).toHaveLength(0);

        t.verb('give').click();
        t.chip('Ada Marsh').click();
        await settle();
        expect(t.posted.map(entry => entry.body)).toEqual([expect.objectContaining({ verb: 'give', itemKey: 'tin-1', npc: 'ada' })]);
        expect(t.cues).toEqual(['item-use']);
    });

    test('a present given in a kamige is answered with thanks, not with what a present is for', async () => {
        const t = harness({}, () => ({ seq: 8, result: { action: 'give', result: 'applied', line: 'They take it with thanks.', effects: [{ type: 'item.use', key: 'tin-1' }] } }));
        t.slot('tin-1').click();
        t.verb('give').click();
        t.node.querySelectorAll('.bk-bag-chip').find(entry => entry.textContent === 'Ada Marsh').click();
        await settle();
        expect(t.node.querySelector('.bk-bag-notice').textContent).toBe('Used Tin of good biscuits. They take it with thanks.');
    });

    test('asks what to use a key item on when the scene has objects', async () => {
        const t = harness({ objects: [{ id: 'door', name: 'Cellar door' }] }, () => ({ seq: 8, result: { action: 'use-on', result: 'no-match', line: 'Nothing happens.', effects: [] } }));
        t.slot('key-1').click();
        expect(t.verb('use').hasAttribute('disabled')).toBe(false);
        t.verb('use').click();
        expect(t.node.querySelector('.bk-bag-prompt').textContent).toBe('On what?');
        expect(t.chip('On myself')).toBeUndefined();
        t.chip('Cellar door').click();
        await settle();
        expect(t.posted.map(entry => entry.body)).toEqual([expect.objectContaining({ verb: 'use-on', itemKey: 'key-1', object: 'door' })]);
    });

    test('queues one action while the GM writes, can cancel it, and sends it once the table settles', async () => {
        const t = harness({ phase: 'narrating', pending: { turn: 3 } });
        expect(isSettled(viewOf({ phase: 'narrating' }).state)).toBe(false);
        expect(t.node.querySelector('.bk-bag-wait').textContent).toBe('The GM is writing. Pick one action to queue it.');

        t.slot('tonic-1').click();
        t.verb('use').click();
        expect(t.posted).toHaveLength(0);
        expect(t.bag.queued).toEqual({ verb: 'use', itemKey: 'tonic-1' });
        expect(t.node.querySelector('.bk-bag-queued span').textContent).toBe('Queued: Use Salt tonic');

        t.node.querySelector('.bk-bag-unqueue').click();
        expect(t.bag.queued).toBeNull();
        expect(t.node.querySelector('.bk-bag-queued')).toBeNull();

        t.slot('rope-1').click();
        t.verb('combine').click();
        t.slot('hook-1').click();
        t.slot('tonic-1').click();
        t.verb('use').click();
        expect(t.node.querySelector('.bk-bag-queued span').textContent).toBe('Queued: Use Salt tonic');

        t.setView(viewOf({ phase: 'narrating', pending: { turn: 3 }, seq: 9 }));
        expect(t.posted).toHaveLength(0);
        t.setView(viewOf({ seq: 10 }));
        await settle();
        expect(t.posted.map(entry => entry.body)).toEqual([expect.objectContaining({ seq: 10, verb: 'use', itemKey: 'tonic-1' })]);
        expect(t.bag.queued).toBeNull();
        expect(t.node.querySelector('.bk-bag-wait')).toBeNull();
    });

    test('a refused request shows the server message and the refusal sound', async () => {
        const t = harness({}, () => Object.assign(new Error('No quick use left this turn'), { status: 409 }));
        t.slot('tonic-1').click();
        t.verb('use').click();
        await settle();
        expect(t.node.querySelector('.bk-bag-notice').textContent).toBe('No quick use left this turn');
        expect(t.cues).toEqual(['item-refuse']);
        expect(t.slot('tonic-1').getAttribute('aria-pressed')).toBe('true');
    });

    test('draws nothing without the adventure rules and nothing after it is put away', () => {
        const t = harness();
        const off = viewOf();
        delete off.state.adventure;
        t.setView(off);
        expect(t.node.childNodes).toHaveLength(0);
        t.setView(viewOf());
        expect(t.node.childNodes.length).toBeGreaterThan(0);
        t.bag.destroy();
        expect(t.node.childNodes).toHaveLength(0);
        t.bag.update(viewOf());
        expect(t.node.childNodes).toHaveLength(0);
    });

    test('includes showOnly targets under Show and omits them under Give, while keeping companions in both', () => {
        const t = harness();
        const next = viewOf();
        next.state.adventure.targets.npcs = [
            { id: 'ada', name: 'Ada Marsh' },
            { id: 'c-11111111111111111111', name: 'Mina Finch' },
            { id: 'gm:table', name: 'Bella', showOnly: true },
        ];
        t.setView(next);
        t.slot('key-1').click();
        t.verb('show').click();
        expect(t.chip('Ada Marsh')).toBeTruthy();
        expect(t.chip('Mina Finch')).toBeTruthy();
        expect(t.chip('Bella')).toBeTruthy();

        t.slot('tin-1').click();
        t.verb('give').click();
        expect(t.chip('Ada Marsh')).toBeTruthy();
        expect(t.chip('Mina Finch')).toBeTruthy();
        expect(t.chip('Bella')).toBeUndefined();
    });

    test('speakerOf and actor-art resolve frozen starter castId and out-of-story gm:table without raw IDs', () => {
        const minaPortrait = '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/cast/c-11111111111111111111/portrait';
        const bellaSprite = 'img/boxes-and-kitties/bella/neutral.webp';
        const view = {
            gm: { displayName: 'Bella', id: 'bella', kind: 'house', sprites: { neutral: bellaSprite } },
            art: { actorSprites: { 'cast:c-11111111111111111111': minaPortrait } },
            state: {
                party: {
                    active: [{ id: 'ally-1', castId: 'c-11111111111111111111', name: 'Mina Finch', role: 'scout', portraitUrl: minaPortrait }],
                    reserve: [],
                },
                npcs: {},
            },
        };
        const mina = speakerOf({ tag: 'say', speaker: 'c-11111111111111111111' }, view);
        expect(mina.name).toBe('Mina Finch');
        expect(mina.role).toBe('party');
        expect(mina.portraitUrl).toBe(minaPortrait);
        expect(resolveActorArt(view, { id: 'c-11111111111111111111', name: 'Mina Finch' }).url).toBe(minaPortrait);

        const gm = speakerOf({ tag: 'say', speaker: 'gm:table' }, view);
        expect(gm.name).toBe('Bella');
        expect(gm.role).toBe('gm');
        expect(gm.roleLabel).toBe('Game Master');
        expect(resolveActorArt(view, { id: 'gm:table', name: 'Bella' }).url).toBe(`/${bellaSprite}`);
    });
});
