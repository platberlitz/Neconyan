import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { installFakeDom, textOf } from './boxes-and-kitties-fake-dom.js';

installFakeDom();
const { plaque } = await import('../public/scripts/boxes-and-kitties/components/plaque.js');
const { sceneChoices } = await import('../public/scripts/boxes-and-kitties/views/kamige-scene.js');
const { createHearing } = await import('../public/scripts/boxes-and-kitties/views/kamige-testimony.js');

const GAME = 'bcdefghijklmnopqrstu';
const CARD = { skill: null, band: null, risk: 'low', stakes: [], reward: [], target: null, chance: null, modifiers: [] };
const PRESSES = ['one', 'two'].map((id, index) => ({ ...CARD, id: `p${index + 1}`, kind: 'press', press: id, text: `Press statement ${index + 1}` }));
const COSTLY = { ...CARD, id: 'cost', kind: 'act', chance: 100, text: 'Show her the invitation', hearing: { route: 'costly', price: 'Dread rises' } };
const HINTS = { id: 'supper', texts: [], next: { level: 'nudge', costs: [{ type: 'resolve', value: -1 }] } };

const statement = (id, number, extra = {}) => ({ id, number, text: `Statement ${number}.`, pressed: null, broken: null, marked: false, ...extra });
const testimony = (extra = {}) => ({
    title: 'The woman who lays the table', npc: 'agnes', warning: null, open: true, patience: { now: 5, max: 5 },
    statements: [statement('one', 1), statement('two', 2)], said: null, hints: HINTS, ...extra,
});

/** A small table: the view in force, what was sent, and what the player was told. */
function table(kamige, answers = []) {
    const sent = [];
    const said = [];
    const cues = [];
    let view = {
        id: GAME,
        state: {
            seq: 7, turn: 12, phase: 'awaiting-choice', pending: null, kamige,
            sheet: { resolve: { now: 9 }, inventory: [{ key: 'slip', name: 'Van slip' }, { name: 'Plain rope' }] },
            adventure: { pockets: [{ key: 'bottle', name: 'Bottle of well water' }] },
            revealedFacts: [{ id: 'left', text: 'The twelfth place is laid left-handed.' }],
        },
    };
    const api = {
        call: async (method, path, body) => {
            sent.push({ path, body });
            const answer = answers.shift();
            if (answer instanceof Error) throw answer;
            return { ...answer, state: { ...view.state, seq: view.state.seq + 1, kamige: answer.kamige } };
        },
    };
    const hearing = createHearing({
        api,
        view: () => view,
        intent: async run => run().catch(() => null),
        update: next => {
            view = next;
            hearing.refresh();
        },
        cue: name => cues.push(name),
        say: text => said.push(text),
    });
    const pressed = jest.fn();
    const draw = (primary = PRESSES) => sceneChoices({
        state: view.state, primary, nodes: primary.map(choice => plaque(choice, { onChoose: pressed })), hearing,
    });
    const move = change => {
        view = { ...view, state: { ...view.state, ...change } };
        return draw([]);
    };
    return { sent, said, cues, pressed, draw, move };
}

const settle = async () => { for (let n = 0; n < 6; n++) await Promise.resolve(); };
const click = (box, selector) => box.querySelector(selector).click();
const options = box => box.querySelectorAll('.bk-present-option');

describe('Kamige hearing on the Choices page', () => {
    beforeEach(() => { installFakeDom(); });

    it('shows one statement at a time and presses it through its own card', () => {
        const play = table({ testimony: testimony() });
        const [box, ...rest] = play.draw();
        expect(rest).toEqual([]);
        expect(textOf(box.querySelector('.bk-hearing-text'))).toBe('Statement 1.');
        expect(box.querySelector('.bk-hearing-pips').getAttribute('aria-label')).toBe('Patience: 5 of 5');
        box.querySelectorAll('.bk-hearing-number')[1].click();
        expect(textOf(box.querySelector('.bk-hearing-text'))).toBe('Statement 2.');
        click(box, '.bk-hearing-press');
        expect(play.pressed.mock.calls.map(([choice]) => choice.press)).toEqual(['two']);
    });

    it('sends exactly one piece of evidence against the statement in view, and only after a second press', async () => {
        const play = table({ testimony: testimony() }, [{ result: { result: 'no-match' }, kamige: { testimony: testimony({ patience: { now: 4, max: 5 } }) } }]);
        const [box] = play.draw();
        box.querySelectorAll('.bk-hearing-number')[1].click();
        click(box, '.bk-hearing-present');
        expect(options(box).map(textOf)).toEqual(['Van slip', 'Bottle of well water', 'The twelfth place is laid left-handed.']);
        expect(box.querySelector('.bk-present-send').disabled).toBe(true);
        options(box)[2].click();
        expect(play.sent).toEqual([]);
        click(box, '.bk-present-send');
        await settle();
        expect(play.sent).toHaveLength(1);
        expect(play.sent[0].path).toBe(`/campaigns/${GAME}/present`);
        expect(play.sent[0].body).toMatchObject({ seq: 7, statement: 'two', evidence: { fact: 'left' } });
        expect(box.querySelector('.bk-hearing-pips').getAttribute('aria-label')).toBe('Patience: 4 of 5');
        expect(textOf(box.querySelector('.bk-hearing-notice'))).toMatch(/lose one patience/);
        expect(box.dataset.bkFlourish).toBe('false');
        expect(play.cues).toEqual(['item-refuse']);
    });

    it('marks a broken statement in words, with the flourish and its own cue', async () => {
        const broken = testimony({ statements: [statement('one', 1, { broken: 'She was poorly, love.' }), statement('two', 2)] });
        const play = table({ testimony: testimony() }, [{ result: { result: 'contradiction', text: 'She was poorly, love.' }, kamige: { testimony: broken } }]);
        const [box] = play.draw();
        click(box, '.bk-hearing-present');
        options(box)[0].click();
        click(box, '.bk-present-send');
        await settle();
        expect(textOf(box.querySelector('.bk-hearing-broken'))).toBe('Broken');
        expect(box.querySelectorAll('.bk-hearing-number')[0].getAttribute('aria-label')).toBe('Statement 1, broken');
        expect(box.dataset.bkFlourish).toBe('true');
        expect(play.cues).toEqual(['contradiction']);
        expect(play.said.at(-1)).toMatch(/account breaks\. She was poorly, love\./);
    });

    it('offers nothing to show against a statement that is already broken', () => {
        const [box] = table({ testimony: testimony({ statements: [statement('one', 1, { broken: 'She was poorly, love.' }), statement('two', 2)] }) }).draw();
        box.querySelectorAll('.bk-hearing-number')[0].click();
        expect(box.querySelector('.bk-hearing-present').disabled).toBe(true);
        box.querySelectorAll('.bk-hearing-number')[1].click();
        expect(box.querySelector('.bk-hearing-present').disabled).toBe(false);
    });

    it('names the weak point in words once it has been found', () => {
        const [box] = table({ testimony: testimony({ statements: [statement('one', 1), statement('two', 2, { marked: true })] }) }).draw();
        const numbers = box.querySelectorAll('.bk-hearing-number');
        expect(numbers[1].getAttribute('aria-label')).toBe('Statement 2, weak point');
        numbers[1].click();
        expect(textOf(box.querySelector('.bk-hearing-marked'))).toMatch(/Weak point/);
        expect(box.querySelector('.bk-hearing-broken')).toBeNull();
    });

    it('keeps the warning of a final hearing in view, before and during it', () => {
        const warning = 'This hearing is final. If your patience runs out, the story ends here.';
        for (const open of [false, true]) {
            const [box] = table({ testimony: { ...testimony(), open, warning } }).draw([]);
            expect(textOf(box.querySelector('.bk-hearing-warning'))).toBe(warning);
        }
    });

    it('says that the costly way never rolls and what it costs, with no odds', () => {
        const [, actions] = table({ testimony: testimony() }).draw([...PRESSES, COSTLY]);
        const card = actions.querySelector('.bk-plaque');
        expect(card.querySelector('.bk-odds')).toBeNull();
        expect(textOf(card.querySelector('.bk-plaque-terms'))).toBe('Always works, with no roll. Costs you: Dread rises.');
        expect(actions.querySelectorAll('.bk-plaque')).toHaveLength(1);
    });

    it('asks a question with no cards, offers people too, and sends no statement', async () => {
        const question = { question: 'Who is the twelfth chair for?', left: 3, max: 3, people: [{ id: 'rumia', name: 'Rumia Rudd' }], hints: null };
        const verdict = { kind: 'deduction', title: question.question, npc: null, reason: 'solved', text: 'It is hers.' };
        const play = table({ deduction: question }, [{ result: { result: 'right', text: 'It is hers.' }, kamige: { verdict } }]);
        const [box] = play.draw([]);
        click(box, '.bk-hearing-present');
        options(box).at(-1).click();
        click(box, '.bk-present-send');
        await settle();
        expect(play.sent[0].body.evidence).toEqual({ npc: 'rumia' });
        expect(play.sent[0].body).not.toHaveProperty('statement');
        expect(textOf(box)).toMatch(/You worked it out/);
        expect(textOf(box)).toMatch(/It is hers\./);
    });

    it('drops an outcome once the story has moved on', async () => {
        const paused = { title: 'The Woman Who Lays the Table', npc: 'agnes', warning: null, open: false };
        const play = table({ testimony: testimony() }, [{ result: { result: 'paused' }, kamige: { testimony: paused } }]);
        const [box] = play.draw();
        click(box, '.bk-hearing-present');
        options(box)[0].click();
        click(box, '.bk-present-send');
        await settle();
        const told = textOf(box.querySelector('.bk-hearing-notice'));
        expect(told).not.toBe('');
        // The same hearing still waits, so only the turn says that the news is old.
        const later = play.move({ turn: 13 });
        expect(later.map(textOf).join(' ')).not.toContain(told);
    });

    it('waits for a second press before it pays for a hint', async () => {
        const bought = testimony({ hints: { ...HINTS, texts: ['Watch her hands, not her words.'], next: null } });
        const play = table({ testimony: testimony() }, [{ result: { level: 'nudge', text: 'Watch her hands, not her words.' }, kamige: { testimony: bought } }]);
        const [box] = play.draw();
        click(box, '.bk-hearing-hint');
        expect(play.sent).toEqual([]);
        expect(textOf(box.querySelector('.bk-hearing-hint'))).toBe('Press again to pay');
        click(box, '.bk-hearing-hint');
        await settle();
        expect(play.sent[0]).toMatchObject({ path: `/campaigns/${GAME}/hint`, body: { puzzleId: 'supper' } });
        expect(textOf(box.querySelector('.bk-hearing-hints'))).toMatch(/Watch her hands/);
    });

    it('says what went wrong when the server refuses, and loses nothing', async () => {
        const refusal = Object.assign(new Error('You do not have that.'), { code: 'evidence_unknown' });
        const play = table({ testimony: testimony() }, [refusal]);
        const [box] = play.draw();
        click(box, '.bk-hearing-present');
        options(box)[0].click();
        click(box, '.bk-present-send');
        await settle();
        expect(textOf(box.querySelector('.bk-hearing-notice'))).toBe('You do not have that.');
        expect(box.querySelector('.bk-hearing-pips').getAttribute('aria-label')).toBe('Patience: 5 of 5');
        expect(box.querySelector('.bk-present-picker')).not.toBeNull();
    });
});
