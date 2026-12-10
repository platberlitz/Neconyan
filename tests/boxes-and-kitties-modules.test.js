import { describe, expect, it } from '@jest/globals';

import battleNarrationModule, { depicts, dropForeignNumbers, revives } from '../src/boxes-and-kitties/modules/battle-narration.js';
import { battleBlockFromEvent, readBattleBlock } from '../src/boxes-and-kitties/prompts/battle-block.js';
import { battleContext } from '../src/boxes-and-kitties/prompts/context.js';
import { battleTemplate } from '../src/boxes-and-kitties/templates/battle-narration.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

const BLOCK = [
    '<battle_round_outcome round="3" of="10" frame="fight" trust="authoritative">',
    'ORDER: Robin, Mira, Gate Warden',
    '1 Robin: Exposing Strike on Gate Warden. roll 31 vs 62, SUCCESS. 7 harm, Guard broken.',
    '2 Mira: Strike on Gate Warden. roll 70 vs 60, FAILURE.',
    '3 Gate Warden: Heavy blow on Mira. roll 12 vs 60, SUCCESS. 9 harm.',
    'MUST SHOW: Mira goes down.',
    'STANDING: Robin 17 of 28. Mira down. Gate Warden 20 of 34.',
    'NEXT: Gate Warden goes for Robin.',
    '</battle_round_outcome>',
].join('\n');

function ctxFor(block = BLOCK) {
    return {
        persona: { name: 'Robin' },
        gm: { id: 'house-gm', voiceSheet: { kaomoji: { allowed: false } } },
        speakers: { 'e-gate-warden-1': { alive: true } },
        names: { 'e-gate-warden-1': 'Gate Warden', 'm-mira': 'Mira' },
        silenced: ['m-mira'],
        block: readBattleBlock(block),
        casualties: [{ id: 'm-mira', name: 'Mira', out: 'down' }],
        casualtySpeakers: ['m-mira'],
        standingNames: ['Robin', 'Gate Warden'],
        bad: false,
        death: false,
        template: battleTemplate(block, { pcName: 'Robin' }),
    };
}

function check(text, ctx = ctxFor()) {
    const parsed = battleNarrationModule.parse(text, ctx);
    return { parsed, verdict: battleNarrationModule.validate(parsed, ctx) };
}

const GOOD = [
    'Your blade finds the gap under the Gate Warden\'s arm and its guard folds open.',
    '@narrate: Mira lunges after you, but the Warden turns her blow aside with a shrug of iron.',
    '@narrate: Then the Warden brings its great maul round. It catches Mira square, and she goes down hard on the wet stones, out of the fight.',
    '@say e-gate-warden-1 (grim): "One less."',
].join('\n');

describe('Boxes & Kitties battle block', () => {
    it('reads every part of a saved round block', () => {
        const read = readBattleBlock(BLOCK);
        expect(read).toMatchObject({ round: 3, of: 10, frame: 'fight', order: ['Robin', 'Mira', 'Gate Warden'], mustShow: ['Mira goes down.'] });
        expect(read.actions[0]).toMatchObject({ n: 1, name: 'Robin', verb: 'Exposing Strike', targetName: 'Gate Warden', roll: 31, target: 62, outcome: 'SUCCESS' });
        expect(read.actions[2].detail).toBe('9 harm.');
        expect([...read.numbers]).toEqual(expect.arrayContaining(['7', '9', '17', '28', '20', '34']));
        expect(readBattleBlock('no block here')).toBeNull();
        expect(battleBlockFromEvent({ data: { report: BLOCK } })).toBe(BLOCK);
    });

    it('turns each action line into one plain sentence and keeps every MUST SHOW item', () => {
        const { text } = battleTemplate(BLOCK, { pcName: 'Robin', battleName: 'the Gate' });
        expect(text).toContain('round 3 of the Gate.');
        expect(text).toContain('Your Exposing Strike on Gate Warden lands: 7 harm, Guard broken.');
        expect(text).toContain('Gate Warden\'s Heavy blow on Mira lands: 9 harm.');
        expect(text.split('\n\n')[1]).toBe('Mira goes down.');
    });
});

describe('Boxes & Kitties battle narration module', () => {
    it('accepts narration that shows every MUST SHOW item and keeps the fallen silent', () => {
        const { verdict } = check(GOOD);
        expect(verdict.errors).toEqual([]);
        expect(verdict.ok).toBe(true);
    });

    it('asks for a rewrite when a MUST SHOW item is missing', () => {
        const { verdict } = check('Your blade finds the gap and the Gate Warden reels. Mira strikes and misses, and the Warden swings its maul round at her with a roar across the quay.');
        expect(verdict.errors).toContain('must-show-missing');
        expect(verdict.missing).toEqual(['Mira goes down.']);
        expect(battleNarrationModule.repairHint(verdict.errors)).toMatch(/MUST SHOW item by name/);
    });

    it('removes one line from a downed fighter and fails on the second', () => {
        const once = check(`${GOOD}\n@say m-mira (hurt): "I can still fight!"`);
        expect(once.parsed.lines.some(line => line.speaker === 'm-mira')).toBe(false);
        expect(once.verdict.errors).not.toContain('casualty-spoke');
        expect(once.verdict.advisories).toContain('casualty-say');
        const twice = check(`${GOOD}\n@say m-mira (hurt): "I can still fight!"\n@say m-mira (hurt): "Help me up."`);
        expect(twice.verdict.errors).toContain('casualty-spoke');
    });

    it('fails narration that brings a downed fighter back to her feet', () => {
        const { verdict } = check(`${GOOD}\n@narrate: A moment later Mira gets back up, shaking her head.`);
        expect(verdict.errors).toContain('casualty-revived');
        expect(revives('The other Wrecker comes back for more.', ['Wrecker 1'], '', ['Wrecker 2'])).toBe(false);
        expect(revives('Wrecker 1 comes back for more.', ['Wrecker 1'], '', ['Wrecker 2'])).toBe(true);
        expect(revives('The fallen get back up laughing.', ['Wrecker 1'], '', ['Wrecker 2'])).toBe(true);
        expect(revives('Everyone stays unharmed.', [], '', ['Wrecker 2'])).toBe(false);
    });

    it('drops a sentence whose number the block does not hold', () => {
        const numbers = readBattleBlock(BLOCK).numbers;
        expect(dropForeignNumbers('The maul lands for 9 harm. It deals 40 more. Mira falls.', numbers)).toEqual({ text: 'The maul lands for 9 harm. Mira falls.', dropped: true });
        const { parsed, verdict } = check(`${GOOD}\n@narrate: The Warden still has 99 lives left.`);
        expect(parsed.lines.map(line => line.text).join(' ')).not.toContain('99');
        expect(verdict.advisories).toContain('battle-number');
    });

    it('counts the player character as you when checking what was shown', () => {
        expect(depicts('You go down under the blow.', 'Robin goes down.', 'Robin')).toBe(true);
        expect(depicts('Mira goes down under the blow.', 'Robin goes down.', 'Robin')).toBe(false);
        expect(depicts('The fight grows fiercer by the second.', 'The fight escalates: Doom +1, enemies +5 to hit.')).toBe(true);
    });

    it('falls back to the template, which states every casualty', () => {
        const ctx = ctxFor();
        const value = battleNarrationModule.fallback(ctx);
        const diff = battleNarrationModule.toDiff(value, ctx);
        expect(diff.narration).toContain('Mira goes down.');
        expect(battleNarrationModule.validate({ ...value, ok: true, chars: diff.narration.length, flags: [] }, ctx).errors).not.toContain('must-show-missing');
    });
});

describe('Boxes & Kitties battle narration context', () => {
    it('builds the prompt from the saved block, with the fallen marked and silenced', () => {
        const { game, state } = newGame({ tierId: 'feral', seedText: 'modules', party: { companion: 'beau' } });
        let after = startBattle({ game, state }, 'quay-wreckers');
        let picked = null;
        playBattle({ game, state: after }, {
            onRound: (result, next) => {
                if (!picked && next.battle && Object.values(next.battle.actors).some(actor => actor.downed || actor.out)) picked = next;
            },
        });
        expect(picked).not.toBeNull();
        after = picked;
        const battle = after.battle;
        const block = readBattleBlock(battle.lastReport);
        const loaded = { campaign: { id: game.campaignId, frozen: {} }, world: LANTERN_BELOW_WORLD, state: after, persona: null, gm: { id: 'beau', voiceSheet: {} } };
        const ctx = battleContext(loaded, { report: battle.lastReport, block, actors: Object.values(battle.actors), previous: battle.previousReport, battleName: battle.name }, { text: '' });
        const fallen = Object.values(battle.actors).filter(actor => actor.downed || actor.out);
        expect(ctx.casualties.map(entry => entry.id)).toEqual(fallen.map(actor => actor.id));
        expect(ctx.ruling.battle).toBe(battle.lastReport);
        expect(ctx.ruling.roster).toMatch(/DOWNED|DEAD|FLED/);
        for (const id of ctx.casualtySpeakers) {
            expect(ctx.speakers[id]).toBeUndefined();
            expect(ctx.silenced).toContain(id);
        }
        const prompt = battleNarrationModule.buildMessages(ctx).messages.map(message => message.content).join('\n');
        expect(prompt).toContain('<battle_round_outcome');
        expect(prompt).not.toContain('# RULING');
        expect(prompt).toContain('# Who is in this fight');
    });
});
