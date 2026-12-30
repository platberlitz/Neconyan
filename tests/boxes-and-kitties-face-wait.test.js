/* global document */
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { MiniEvent, installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

const mode = '../public/scripts/boxes-and-kitties/';
const ART = '/api/boxes-and-kitties/art/asset/';
const loaders = [];
let page;
let pages;
let createTable;
let createBattleView;

jest.unstable_mockModule(`${mode}session.js`, () => ({ followCampaign: () => ({ close() {}, poke() {} }), isWaiting: () => false }));
jest.unstable_mockModule(`${mode}views/story-pages.js`, () => ({
    shortLandscapeMedia: () => ({ matches: false }),
    createStoryPages: (options) => {
        pages = options;
        const element = document.createElement('div');
        element.append(options.choicesBox);
        return { element, render() {}, restoreChoices() {}, setLayout() {}, destroy() {}, next() {}, prev() {}, isOnChoicesPage: () => true };
    },
    latestTurn: () => null,
}));

beforeAll(async () => {
    page = installMiniDom();
    global.matchMedia = query => ({ matches: query.includes('min-width: 769px'), addEventListener() {}, removeEventListener() {} });
    global.Image = class {
        constructor() { loaders.push(this); }
    };
    ({ createTable } = await import(`${mode}views/table.js`));
    ({ createBattleView } = await import(`${mode}views/battle.js`));
});

beforeEach(() => { loaders.length = 0; });

/** Lets one picture arrive in the sprite cache. */
async function arrive(url) {
    const loader = await waitFor(() => loaders.find(entry => entry.src === url && entry.onload));
    loader.onload();
    await settle();
}

const say = (who, face) => ({ tag: 'say', role: 'npc', speakerId: who, speakerName: who, expression: face || 'neutral', portraitUrl: `${ART}sc-${who}${face ? `-${face}` : ''}`, text: 'Hello.' });

describe('Boxes & Kitties faces that have not loaded yet', () => {
    test('the stage keeps a loaded picture of the speaker until the new face is ready', async () => {
        const root = page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
        root.dataset.bkDevice = 'desktop';
        const view = {
            id: 'aaaaaaaaaaaaaaaaaaaa', frozen: { tier: 'alley-cat', gm: {} }, save: {},
            art: { actorSprites: { 'cast:ada': `${ART}sc-ada`, 'cast:bo': `${ART}sc-bo` } },
            state: {
                seq: 4, turn: 3, act: 1, status: 'active', mode: 'story', phase: 'awaiting-choice', turns: [],
                sheet: { name: 'Wren', health: { now: 10, max: 10 }, statuses: [], inventory: [] },
                powers: { cards: [] }, choices: { set: 0, offered: [] },
            },
        };
        const table = createTable({ api: {}, view, setBusy() {}, actions: { ensureBattleStyles: async () => {}, back() {}, sealed() {} } });
        root.replaceChildren(table.element);
        const slot = () => table.element.querySelectorAll('.bk-actor-slot').find(node => !node.hidden && ['ada', 'bo'].includes(node.dataset.bkActorId));
        const shown = () => { const img = slot().querySelector('img.bk-actor-sprite'); img.complete = true; img.naturalWidth = 768; return img.getAttribute('src'); };
        await arrive(`${ART}sc-ada`);
        await arrive(`${ART}sc-bo`);

        pages.onBeatChange(say('ada'), 'beat');
        expect(shown()).toBe(`${ART}sc-ada`);
        pages.onBeatChange(say('ada', 'grim'), 'beat');
        expect(shown()).toBe(`${ART}sc-ada`);
        await arrive(`${ART}sc-ada-grim`);
        expect(shown()).toBe(`${ART}sc-ada-grim`);

        pages.onBeatChange(say('bo', 'shocked'), 'beat');
        expect(slot().dataset.bkActorId).toBe('bo');
        expect(shown()).toBe(`${ART}sc-bo`);
        await arrive(`${ART}sc-bo-shocked`);
        expect(shown()).toBe(`${ART}sc-bo-shocked`);

        pages.onFaces([`${ART}sc-ada-pleased`]);
        expect(loaders.filter(entry => entry.src === `${ART}sc-ada-pleased`)).toHaveLength(1);
        pages.onFaces([`${ART}sc-ada-pleased`, `${ART}sc-ada-grim`]);
        expect(loaders.filter(entry => entry.src === `${ART}sc-ada-pleased`)).toHaveLength(1);
        expect(loaders.filter(entry => entry.src === `${ART}sc-ada-grim`)).toHaveLength(1);
        table.destroy();
    });

    test('the round battle picture keeps the present face until the spoken one has loaded', () => {
        const made = [];
        const create = document.createElement;
        document.createElement = function (...args) { const node = create.apply(this, args); if (args[0] === 'img') made.push(node); return node; };
        const battle = createBattleView({ onChoose() {} });
        try {
            page.mount(document.createElement('div')).append(battle.stage, battle.side);
            battle.update({
                id: 'cmp-1',
                art: { actorSprites: { 'enemy:foe': `${ART}sc-foe`, 'enemy:foe:grim': `${ART}sc-foe-grim`, 'enemy:foe:pleased': `${ART}sc-foe-pleased`, 'enemy:lone:grim': `${ART}sc-lone-grim` } },
                state: {
                    seq: 4, turn: 3, mode: 'battle', phase: 'awaiting-choice', powers: { cards: [] }, choices: { set: 0, offered: [] },
                    battle: {
                        encounterId: 'quay', name: 'The quay', frame: 'fight', round: 1, maxRounds: 6, intents: [], likelyOrder: ['pc', 'foe', 'lone'],
                        actors: [
                            { id: 'pc', kind: 'pc', side: 'party', name: 'Wren', hp: 10, hpMax: 10 },
                            { id: 'foe', kind: 'enemy', side: 'foe', name: 'Brute', hp: 8, hpMax: 8 },
                            { id: 'lone', kind: 'enemy', side: 'foe', name: 'Loner', hp: 8, hpMax: 8 },
                        ],
                    },
                },
            }, { choosing: true });
            const round = () => battle.stage.querySelector('.bk-speaker-img').getAttribute('src').split('/').pop();
            const load = name => made.filter(node => node.getAttribute('src') === `${ART}${name}`).forEach(node => node.dispatchEvent(new MiniEvent('load')));

            battle.setSpeaker({ actorId: 'foe', expression: 'grim', text: 'Hold still.' });
            expect(round()).toBe('sc-foe');
            load('sc-foe-grim');
            expect(round()).toBe('sc-foe-grim');
            battle.setSpeaker({ actorId: 'foe', expression: 'pleased', text: 'Good.' });
            expect(round()).toBe('sc-foe-grim');
            load('sc-foe-pleased');
            expect(round()).toBe('sc-foe-pleased');
            battle.setSpeaker({ actorId: 'lone', expression: 'grim', text: 'Mine.' });
            expect(round()).toBe('sc-lone-grim');
        } finally {
            document.createElement = create;
            battle.destroy();
        }
    });
});
