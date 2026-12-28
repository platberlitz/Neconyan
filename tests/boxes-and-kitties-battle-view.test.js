/* global document */
import { parse } from '@adobe/css-tools';
import { beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import { installMiniDom, settle, waitFor } from './boxes-and-kitties-mini-dom.js';

const FOE_ART = 'img/boxes-and-kitties/core/beau-neutral.webp';
let page;
let createBattleView;
let plaque;

beforeAll(async () => {
    page = installMiniDom();
    ({ createBattleView } = await import('../public/scripts/boxes-and-kitties/views/battle.js'));
    ({ plaque } = await import('../public/scripts/boxes-and-kitties/components/plaque.js'));
});

const strike = (id, targetId, isDefault) => ({
    id, text: 'Strike', kind: 'battle', risk: 'medium', chance: 60, band: 'standard',
    card: { type: 'attack', groupId: 'strike', targetId, default: isDefault },
});
const guard = { id: 'guard', text: 'Hold the line', kind: 'battle', risk: 'low', chance: 80, band: 'standard', card: { type: 'defend', groupId: 'guard', default: true } };

function battleView({ round = 1, seq = 4, offered = [strike('strike-a', 'foe-a', true), strike('strike-b', 'foe-b', false), guard] } = {}) {
    return {
        id: 'cmp-1',
        art: {},
        state: {
            seq, turn: 3, mode: 'battle', phase: 'awaiting-choice', powers: { cards: [] },
            choices: { set: 0, offered },
            battle: {
                encounterId: 'quay', name: 'The quay', frame: 'fight', round, maxRounds: 6, intents: [],
                likelyOrder: ['pc', 'foe-a', 'foe-b'],
                actors: [
                    { id: 'pc', kind: 'pc', side: 'party', name: 'Alex Reed', hp: 10, hpMax: 10 },
                    { id: 'foe-a', kind: 'enemy', side: 'foe', name: 'Alex Thorn', hp: 8, hpMax: 8, portraitUrl: FOE_ART },
                    { id: 'foe-b', kind: 'enemy', side: 'foe', name: 'Brute', hp: 8, hpMax: 8 },
                ],
            },
        },
    };
}

function mountBattle(chosen = []) {
    const battle = createBattleView({ onChoose: (choice, opts) => chosen.push([choice.id, opts]) });
    const holder = page.mount(document.createElement('div'));
    holder.append(battle.stage, battle.side);
    const deckHost = page.mount(document.createElement('section'));
    const draw = (view) => {
        battle.update(view, { choosing: true });
        const offered = view.state.choices.offered;
        const primary = offered.filter(choice => choice.card?.default !== false);
        const entries = primary.map(choice => ({ choice, node: plaque(choice, { onChoose: () => battle.preview(choice) }) }));
        deckHost.replaceChildren(...battle.deck(view, entries, `${view.state.seq}:0`, offered));
    };
    return { battle, holder, deckHost, draw };
}

const groupPlaque = (host, key) => host.querySelector(`.bk-plaque[data-bk-group-key="${key}"]`);

describe('Boxes & Kitties battle view', () => {
    test('Back after retargeting returns focus to the plaque that opened the preview', () => {
        const { battle, deckHost, draw } = mountBattle();
        draw(battleView());
        groupPlaque(deckHost, 'strike').click();
        deckHost.querySelector('.bk-target-chip[data-bk-target-id="foe-b"]').click();
        expect(battle.stage.querySelector('.bk-actor[data-actor-id="foe-b"]').dataset.bkTargeted).toBe('true');
        deckHost.querySelector('.bk-preview-cancel').click();
        expect(document.activeElement).toBe(groupPlaque(deckHost, 'strike'));
        expect(battle.stage.dataset.bkPreviewing).toBe('false');
        battle.destroy();
    });

    test('a table save keeps the preview and a new round clears it before the stage is drawn', () => {
        const chosen = [];
        const { battle, deckHost, draw } = mountBattle(chosen);
        draw(battleView());
        groupPlaque(deckHost, 'strike').click();
        deckHost.querySelector('.bk-target-chip[data-bk-target-id="foe-b"]').click();

        draw(battleView({ seq: 5 }));
        expect(battle.stage.dataset.bkPreviewing).toBe('true');
        expect(battle.stage.querySelector('.bk-actor[data-actor-id="foe-b"]').dataset.bkTargeted).toBe('true');
        expect(groupPlaque(deckHost, 'strike').getAttribute('aria-pressed')).toBe('true');

        draw(battleView({ seq: 6, round: 2 }));
        expect(battle.stage.dataset.bkPreviewing).toBe('false');
        expect(battle.stage.querySelectorAll('.bk-actor[data-bk-targeted="true"]')).toHaveLength(0);
        expect(deckHost.querySelector('.bk-preview-slot').hidden).toBe(true);
        expect(chosen).toEqual([]);

        groupPlaque(deckHost, 'strike').click();
        deckHost.querySelector('.bk-target-chip[data-bk-target-id="foe-b"]').click();
        deckHost.querySelector('.bk-preview-confirm').click();
        expect(chosen).toEqual([['strike-b', { confirmed: true }]]);
        battle.destroy();
    });

    test('order pips follow the speaking actor by id when two actors share a first name', () => {
        const { battle, draw } = mountBattle();
        draw(battleView());
        const speaking = () => battle.stage.querySelectorAll('.bk-order-pip[data-bk-speaking="true"]').map(pip => pip.dataset.actorId);
        expect(battle.stage.querySelectorAll('.bk-order-pip').map(pip => pip.textContent)).toEqual(['Alex Reed', 'Alex Thorn', 'Brute']);
        battle.setSpeaker({ actorId: 'foe-a', text: 'Hold still.' });
        expect(speaking()).toEqual(['foe-a']);
        battle.setSpeaker({ actorId: 'pc', text: 'Never.' });
        expect(speaking()).toEqual(['pc']);
        battle.setSpeaker({ actorId: 'foe-a', text: 'Then fall.' });
        expect(speaking()).toEqual(['foe-a']);
        battle.destroy();
    });

    test('the live speaker line fills from an empty header and follows name and portrait changes', () => {
        const { battle, draw } = mountBattle();
        draw(battleView());
        const cutout = () => battle.stage.querySelector('.bk-battle-speaker');
        battle.setSpeaker({ speakerName: 'A stranger', text: '', portraitUrl: FOE_ART });
        expect(cutout().querySelector('.bk-speaker-name').textContent).toBe('A stranger');
        expect(cutout().querySelector('.bk-speaker-line').textContent).toBe('');
        const first = cutout();
        battle.setSpeaker({ speakerName: 'A stranger', text: 'Who', portraitUrl: FOE_ART });
        battle.setSpeaker({ speakerName: 'A stranger', text: 'Who goes there?', portraitUrl: FOE_ART });
        expect(cutout()).toBe(first);
        expect(cutout().querySelector('.bk-speaker-line').textContent).toBe('Who goes there?');

        battle.setSpeaker({ speakerName: 'A ferryman', text: 'Who goes there?', portraitUrl: FOE_ART });
        expect(cutout().querySelector('.bk-speaker-name').textContent).toBe('A ferryman');

        battle.setSpeaker({ speakerName: 'A ferryman', text: 'Who goes there?', portraitUrl: 'img/boxes-and-kitties/core/bella-neutral.webp' });
        expect(cutout().querySelector('.bk-speaker-img').getAttribute('src')).toContain('bella-neutral');

        battle.setSpeaker({ speakerName: 'A ferryman', text: 'Row on.', portraitUrl: 'img/boxes-and-kitties/core/bella-neutral.webp' });
        expect(cutout().querySelector('.bk-speaker-line').textContent).toBe('Row on.');
        battle.setSpeaker(null);
        expect(cutout()).toBeNull();
        battle.destroy();
    });

    test('an unreadable tall portrait is framed whole on the speaker cutout and the inspect sheet', async () => {
        const { battle, draw } = mountBattle();
        draw(battleView());
        battle.setSpeaker({ actorId: 'foe-a', text: 'Hold still.' });
        const loadImage = (img, frame) => {
            Object.assign(img, { complete: true, naturalWidth: 300, naturalHeight: 1200 });
            frame.rect = { width: 52, height: 52 };
            img.dispatchEvent(new Event('load', { bubbles: false }));
        };
        const speakerFrame = battle.stage.querySelector('.bk-speaker-frame');
        await waitFor(() => speakerFrame.querySelector('img').listenerCount('load'));
        loadImage(speakerFrame.querySelector('img'), speakerFrame);
        expect(speakerFrame.dataset.bkFraming).toBe('whole');

        battle.stage.querySelector('.bk-actor[data-actor-id="foe-a"] .bk-actor-token').click();
        const thumb = await waitFor(() => battle.stage.querySelector('.bk-inspect-thumb'));
        await waitFor(() => thumb.querySelector('img').listenerCount('load'));
        loadImage(thumb.querySelector('img'), thumb);
        expect(thumb.dataset.bkFraming).toBe('whole');

        const css = fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties.css', import.meta.url), 'utf8');
        const rules = parse(css).stylesheet.rules.filter(rule => rule.type === 'rule');
        const covers = (rule, frame) => rule.selectors.some(selector => selector.includes(frame) && selector.trim().endsWith(' img'));
        const whole = rules.filter(rule => rule.selectors.some(selector => selector.includes('[data-bk-framing=\'whole\']')));
        const zoom = rules.filter(rule => rule.declarations.some(d => d.property === 'scale' && d.value.includes('--bk-focal-zoom')));
        for (const frame of ['.bk-medallion', '.bk-speaker-frame', '.bk-inspect-thumb']) {
            expect(whole.some(rule => covers(rule, frame) && rule.declarations.some(d => d.property === 'object-fit' && d.value === 'contain'))).toBe(true);
            expect(zoom.some(rule => covers(rule, frame))).toBe(true);
        }
        battle.destroy();
    });

    test('a redrawn card frames the picture it kept, even when the new copy never loads', async () => {
        const { battle, draw } = mountBattle();
        const card = () => battle.stage.querySelector('.bk-actor[data-actor-id="foe-a"] .bk-medallion');
        draw(battleView());
        const first = card();
        await waitFor(() => first.querySelector('img').listenerCount('load'));
        const picture = first.querySelector('img');
        Object.assign(picture, { complete: true, naturalWidth: 300, naturalHeight: 600 });
        first.rect = { width: 166, height: 64 };
        picture.dispatchEvent(new Event('load', { bubbles: false }));
        expect(first.dataset.bkFraming).toBe('whole');

        draw(battleView({ round: 2 }));
        const second = card();
        expect(second).not.toBe(first);
        expect(second.querySelector('img')).toBe(picture);
        expect(second.dataset.bkFraming).not.toBe('whole');
        second.rect = { width: 166, height: 64 };
        page.runFrames();
        expect(second.dataset.bkFraming).toBe('whole');
        expect(second.style.getPropertyValue('--bk-focal-y')).toBe('100%');
        battle.destroy();
        page.runFrames();
        expect(page.frames.size).toBe(0);
    });

    test('a portrait attached a moment after it is made is still framed, and one never shown stops trying', async () => {
        const { fitBattleBust } = await import('../public/scripts/boxes-and-kitties/components/bust-fit.js');
        const make = () => {
            const box = document.createElement('span');
            const img = document.createElement('img');
            Object.assign(img, { complete: true, naturalWidth: 300, naturalHeight: 600 });
            box.rect = { width: 166, height: 64 };
            box.append(img);
            fitBattleBust(img, box, FOE_ART, { x: 50, y: 20 });
            return box;
        };
        const late = make();
        page.runFrames();
        page.runFrames();
        expect(late.dataset.bkFraming).toBeUndefined();
        page.mount(late);
        page.runFrames();
        expect(late.dataset.bkFraming).toBe('whole');

        make();
        for (let frame = 0; frame < 40; frame += 1) page.runFrames();
        expect(page.frames.size).toBe(0);
        make();
        expect(page.frames.size).toBe(1);
        fitBattleBust();
        expect(page.frames.size).toBe(0);
    });

    test('closing and destroying the battle starts no new image work and releases fit observations', async () => {
        const { battle, draw } = mountBattle();
        const created = [];
        const make = document.createElement;
        document.createElement = (tag) => { created.push(tag); return make(tag); };
        try {
            for (let round = 1; round <= 3; round += 1) {
                draw(battleView({ round }));
                battle.setSpeaker({ actorId: 'foe-a', text: `Round ${round}` });
                await waitFor(() => battle.stage.querySelectorAll('img').every(img => img.complete || img.listenerCount('load')));
                for (const img of battle.stage.querySelectorAll('img').filter(img => !img.complete)) {
                    Object.assign(img, { complete: true, naturalWidth: 300, naturalHeight: 600 });
                    img.parentNode.rect = { width: 52, height: 52 };
                    img.dispatchEvent(new Event('load', { bubbles: false }));
                }
                page.runFrames();
            }
            battle.stage.querySelector('.bk-actor[data-actor-id="foe-a"] .bk-actor-token').click();
            await waitFor(() => battle.stage.querySelector('.bk-inspect'));
            expect(page.observed.size).toBeGreaterThan(0);

            created.length = 0;
            battle.close();
            await settle();
            page.runFrames();
            expect(created.filter(tag => tag === 'img')).toEqual([]);
            expect(battle.stage.childNodes).toHaveLength(0);
            expect([...page.observed].filter(node => !node.isConnected)).toEqual([]);
            expect(page.frames.size).toBe(0);

            draw(battleView({ round: 4 }));
            await settle();
            created.length = 0;
            battle.destroy();
            await settle();
            page.runFrames();
            expect(created.filter(tag => tag === 'img')).toEqual([]);
            expect([...page.observed].filter(node => !node.isConnected)).toEqual([]);
            expect(page.frames.size).toBe(0);
        } finally {
            document.createElement = make;
        }
    });
});
