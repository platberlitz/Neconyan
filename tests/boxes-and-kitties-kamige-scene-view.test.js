/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from '@jest/globals';
import { installFakeDom, textOf } from './boxes-and-kitties-fake-dom.js';

installFakeDom();
const { h } = await import('../public/scripts/boxes-and-kitties/ui.js');
const { plaque } = await import('../public/scripts/boxes-and-kitties/components/plaque.js');
const { createHearing, nameChapter, pointTo, sceneChoices } = await import('../public/scripts/boxes-and-kitties/views/kamige-scene.js');
const { renderEnding } = await import('../public/scripts/boxes-and-kitties/views/ending.js');
const { renderChronicle } = await import('../public/scripts/boxes-and-kitties/views/chronicle.js');
const { renderHall } = await import('../public/scripts/boxes-and-kitties/views/hall.js');
const { CLASSES } = await import('../public/scripts/boxes-and-kitties/builder/kamige-parts.js');
const { createPromptPanel } = await import('../public/scripts/boxes-and-kitties/components/prompt-panel.js');
const { createKamigeSetup } = await import('../public/scripts/boxes-and-kitties/views/kamige-setup.js');
const { monogramOf } = await import('../public/scripts/boxes-and-kitties/shared/actor-art.js');

const CHECK = { id: 'c1', kind: 'act', text: 'Mend the oven', skill: 'tinker', band: 'fair', risk: 'low', stakes: ['time'], reward: [], target: 60, chance: 60, modifiers: [] };
const ANSWER = { id: 'd1', kind: 'decision', text: 'Tell him the truth about the letter', skill: null, band: null, risk: null, stakes: [], reward: [], target: null, chance: null, modifiers: [] };
const MOVE_ON = { ...ANSWER, id: 'm1', kind: 'scene-on', text: 'Move on' };
const PROMPT = 'What do you tell him?';

const draw = (primary, { state = 'rest', decision = null, talkRow = null } = {}) => sceneChoices({
    state: { kamige: { decision } },
    primary,
    nodes: primary.map(choice => plaque(choice, { state })),
    talkRow,
});

describe('Kamige Choices page', () => {
    beforeEach(() => { installFakeDom(); });

    it('puts the question first, then answers, people, actions and Move on', () => {
        const talkRow = h('div', { class: 'bk-talk-row' });
        const [question, answers, people, actions, on] = draw([CHECK, MOVE_ON, ANSWER], { decision: { prompt: PROMPT }, talkRow });
        expect(textOf(question)).toBe(PROMPT);
        expect(answers.getAttribute('aria-label')).toBe('Your answer');
        expect(people).toBe(talkRow);
        expect(actions.getAttribute('aria-label')).toBe('Actions');
        expect(on.getAttribute('aria-label')).toBe('Move on');
    });

    it('shows odds on a checked action and none on an answer or Move on', () => {
        const [, answers, actions, on] = draw([ANSWER, CHECK, MOVE_ON], { decision: { prompt: PROMPT } });
        expect(actions.querySelector('.bk-odds')).not.toBeNull();
        for (const [group, choice] of [[answers, ANSWER], [on, MOVE_ON]]) {
            const card = group.querySelector('.bk-plaque');
            expect(card.querySelector('.bk-odds')).toBeNull();
            expect(textOf(card)).toBe(choice.text);
            expect(card.dataset.choiceId).toBe(choice.id);
        }
    });

    it('asks the usual question and leaves out empty groups when nothing is to decide', () => {
        const parts = draw([CHECK]);
        expect(parts).toHaveLength(2);
        expect(textOf(parts[0])).toBe('What do you do?');
    });

    it('says at the route question whose story is closed, and says nothing in any other scene', () => {
        const page = kind => sceneChoices({
            state: {
                cast: [{ id: 'toby', name: 'Toby' }, { id: 'noor', name: 'Noor Castellan' }],
                kamige: { decision: { prompt: PROMPT }, scene: { kind, present: ['toby', 'noor'] }, bonds: [{ npc: 'toby', closed: null }, { npc: 'noor', closed: ['toby'] }] },
            },
            primary: [ANSWER],
            nodes: [plaque(ANSWER, { state: 'rest' })],
        });
        const [question, reason, answers] = page('route-lock');
        expect(textOf(question)).toBe(PROMPT);
        expect(textOf(reason)).toMatch(/^Noor's own story is closed this time\. .* Toby\.$/);
        expect(answers.getAttribute('aria-label')).toBe('Your answer');
        expect(page('story')).toHaveLength(2);
    });

    it('names two rules in its own words, and leaves a campaign its names', () => {
        const hardRules = [
            { id: 'permanent-fumbles', title: 'Permanent critical failures', kamigeTitle: 'Rolls keep their result', detail: 'Campaign.', kamige: 'Kamige.' },
            { id: 'reroll-cap', title: 'Tier-scaled reroll cap', detail: 'Both.' },
        ];
        const titles = options => [...createPromptPanel(options).element.querySelectorAll('.bk-hard-rules-list strong')].map(textOf);
        expect(titles({ hardRules, kamige: true })).toEqual(['Rolls keep their result', 'Tier-scaled reroll cap']);
        expect(titles({ hardRules })).toEqual(['Permanent critical failures', 'Tier-scaled reroll cap']);
        expect(titles({ kamige: true })).toEqual(expect.arrayContaining(['Rolls keep their result', 'When your story ends']));
        expect(titles({})).toEqual(expect.arrayContaining(['Permanent critical failures', 'Permadeath and archive lock']));
    });

    it('says on the ending whose story it was, and nothing for a campaign', () => {
        const ending = story => renderEnding({ result: { chronicle: { ending: { class: 'victory', title: 'The end', story } } }, actions: {} });
        const line = story => ending(story).querySelector('.bk-ending-story');
        expect(textOf(line({ name: 'Billie Oduya', title: null }))).toBe('Billie Oduya\'s story');
        expect(textOf(line({ name: 'Kit Arkwright', title: 'What the Sexton Buried' }))).toBe('What the Sexton Buried');
        expect(textOf(line({ name: null, title: null }))).toBe('Your own story');
        expect(line(undefined)).toBeNull();
    });

    it('calls a dearly bought win a victory at a price in a kamige, and keeps the campaign\'s words', () => {
        const ended = { class: 'pyrrhic', title: 'The end' };
        const book = () => {
            const element = renderChronicle({ result: { chronicle: { ending: ended } }, campaignId: 'c1', api: { exportUrl: () => '' }, actions: {} });
            [...element.querySelectorAll('button')].find(button => textOf(button).includes('Next')).click();
            return element;
        };
        const pages = () => [
            renderEnding({ result: { chronicle: { ending: ended } }, actions: {} }),
            book(),
            renderHall({ overview: {}, archive: { items: [{ id: 'c1', title: 'A game', ending: ended }] }, actions: {} }),
        ].map(textOf);
        const root = h('div', { id: 'bk-root' });
        document.body.append(root);
        for (const page of pages()) expect(page).toContain('Pyrrhic victory');
        root.dataset.bkKind = 'kamige';
        for (const page of pages()) {
            expect(page).toContain('Victory at a price');
            expect(page).not.toContain('Pyrrhic');
        }
        // The stored value is untouched, so saved builds and files keep working.
        expect(CLASSES.find(({ id }) => id === 'pyrrhic').label).toBe('Victory at a price');
    });

    it('says when an answer is locked', () => {
        const [, answers] = draw([ANSWER], { state: 'locked', decision: { prompt: PROMPT } });
        expect(textOf(answers)).toContain('Locked');
    });

    it('marks the card a typed sentence belongs to, with the reason above it', () => {
        const box = h('div', {}, draw([ANSWER, MOVE_ON], { decision: { prompt: PROMPT } }));
        pointTo(box, { choiceId: 'd1', text: 'Press that line to say it.' });
        const card = box.querySelector('[data-bk-pointed]');
        expect(card.dataset.choiceId).toBe('d1');
        const note = box.querySelector('.bk-kamige-pointer');
        expect(textOf(note)).toBe('Press that line to say it.');
        expect(card.getAttribute('aria-describedby')).toBe(note.getAttribute('id'));
        expect(note.nextSibling).toBe(card);
    });

    it('puts the sentence at the top when it points to Items', () => {
        const box = h('div', {}, draw([CHECK]));
        pointTo(box, { item: 'knife', verb: 'give', text: 'Use it from Items.' });
        expect(textOf(box.firstChild)).toBe('Use it from Items.');
        expect(box.querySelector('[data-bk-pointed]')).toBeNull();
    });
});

describe('Initials for a missing portrait', () => {
    it('leaves out a nickname in quotes and keeps every other name as it was', () => {
        expect(monogramOf('Tobias \'Toby\' Penhallow')).toBe('TP');
        expect(monogramOf('Noor Castellan')).toBe('NC');
        expect(monogramOf('D\'Arcy O\'Neil')).toBe('DO');
        expect(monogramOf('Beau')).toBe('BE');
    });
});

describe('Kamige setup words', () => {
    it('describes no difficulty by its rerolls, which a kamige does not have', () => {
        const { tiers, rolls } = createKamigeSetup([{ id: 'kneading-you', focus: 'romance' }]);
        expect(Object.keys(tiers).sort()).toEqual(['feral', 'ironcat']);
        expect(Object.values(tiers).join(' ')).not.toMatch(/reroll/i);
        expect(rolls).toMatch(/no rerolls/);
    });

    it('says once that saving is free, and once that endings go to the Album', () => {
        const { saves, ending, notes } = createKamigeSetup([{ id: 'kneading-you', focus: 'romance' }]);
        const said = [saves, ending, ...notes.map(textOf)].join(' ');
        expect(said.match(/save and load freely/g)).toHaveLength(1);
        expect(said.match(/Album/g)).toHaveLength(1);
    });

    it('says what a build warns of before it begins, and whether it has bonds', () => {
        const setup = createKamigeSetup([{ id: 'kneading-you', focus: 'romance' }]);
        const said = () => setup.notes.filter(node => !node.hidden).map(textOf).join(' ');
        const description = 'A short stay. Content level: Grim. Being buried alive.';
        setup.show({ source: 'build', focus: 'mystery', bonds: false, description });
        expect(said()).toContain(description);
        expect(textOf(setup.element)).toContain('Focus: Mystery');
        expect(textOf(setup.element)).toContain('Bonds and routes: off.');
        setup.show({ source: 'build', focus: 'romance', bonds: true });
        expect(said()).not.toContain('Grim');
        expect(textOf(setup.element)).toContain('Bonds and routes: on.');
        setup.show({ source: 'bundled', description });
        expect(said()).not.toContain('Grim');
    });
});

describe('Kamige strip', () => {
    it('counts chapters, with the turn or the round of a fight', () => {
        const strip = h('span', {});
        nameChapter(strip, 2, 13, null);
        expect(textOf(strip)).toBe('Chapter 2 · Turn 13');
        nameChapter(strip, 2, 13, { round: 3, maxRounds: 8 });
        expect(textOf(strip)).toBe('Chapter 2 · Round 3 of 8');
    });
});

describe('Kamige hearing on the scene page', () => {
    const open = {
        title: 'The woman who lays the table', npc: 'agnes', warning: null, open: true, patience: { now: 5, max: 5 },
        statements: [{ id: 'one', number: 1, text: 'Always for twelve.', pressed: null, broken: null, marked: false }],
        said: null, hints: null,
    };
    const hearingOf = kamige => createHearing({
        api: {}, view: () => ({ id: 'bcdefghijklmnopqrstu', state: { turn: 1, phase: 'awaiting-choice', kamige, sheet: { inventory: [] }, revealedFacts: [] } }),
        intent: () => {}, update: () => {}, cue: () => {}, say: () => {},
    });

    it('asks for nothing in a story without a hearing or a question', () => {
        expect(hearingOf({ testimony: null, deduction: null, verdict: null }).draw({ primary: [], nodes: [] })).toBe(null);
    });

    it('is asked for late by every file that needs it', () => {
        const root = fileURLToPath(new URL('../public/scripts/boxes-and-kitties/', import.meta.url));
        const early = fs.readdirSync(root, { recursive: true }).map(String).filter(file => file.endsWith('.js')).flatMap(file => {
            const source = fs.readFileSync(path.join(root, file), 'utf8');
            return [...source.matchAll(/^\s*(?:import|export)\b[^;(]*?['"]([^'"]+)['"]/gm)]
                .map(match => path.basename(match[1]))
                .filter(name => name === 'kamige-testimony.js' || (name === 'present-picker.js' && path.basename(file) !== 'kamige-testimony.js'))
                .map(name => `${file} imports ${name}`);
        });
        expect(early).toEqual([]);
    });

    it('holds the place until the hearing has loaded, then shows it', async () => {
        // Jest cannot link one file from two imports at a time, so what the parts share is loaded first.
        await import('../public/scripts/boxes-and-kitties/api-play.js');
        await import('../public/scripts/boxes-and-kitties/shared/lead-labels.js');
        const page = h('div', {});
        const host = hearingOf({ testimony: open }).draw({ primary: [], nodes: [] });
        page.append(host);
        expect(host.getAttribute('aria-busy')).toBe('true');
        expect(textOf(page)).not.toMatch(/Always for twelve/);
        for (let n = 0; n < 50 && !/Always for twelve/.test(textOf(page)); n++) await new Promise(resolve => setTimeout(resolve, 5));
        expect(textOf(page)).toMatch(/Always for twelve/);
    });
});
