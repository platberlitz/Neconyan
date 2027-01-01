import { describe, expect, it } from '@jest/globals';

import choicesModule, { acceptModelChoices, composeSet } from '../src/boxes-and-kitties/modules/choices.js';
import { buildFallbackChoices, proposeChoices, sealChoices } from '../src/boxes-and-kitties/rules/fallback-choices.js';
import { validateChoiceSet } from '../src/boxes-and-kitties/rules/stakes.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { allowedLocations, softScenePatch, validateSoftDiff } from '../src/boxes-and-kitties/soft-state.js';
import { commit, newGame, run } from './boxes-and-kitties-play-harness.js';

const SEALED_KEYS = ['sheet', 'clocks', 'flags', 'revealedFacts', 'choices', 'npcs', 'ending', 'status', 'turns', 'party', 'battles'];

function card(overrides = {}) {
    return {
        text: 'Slip along the rafters above the guard post',
        skill: 'stealth',
        band: 'hard',
        risk: 'high',
        stakes: ['harm'],
        reward: ['progress'],
        ...overrides,
    };
}

function offerAt({ seedText = 'choices-validation', scene = null, burned = null } = {}) {
    const { game, state } = newGame({ seedText });
    const next = structuredClone(state);
    if (scene) next.scene = { ...next.scene, ...scene };
    const seal = tm.choiceCtx(next, game, 0);
    if (burned) seal.burnedIntents = new Set(burned);
    return { game, state: next, offer: { state: next, world: game.world, seal, fallback: next.choices.offered, source: 'template' } };
}

const AT_OFFICE = { location: 'harbour-office', npcsPresent: ['ada'] };

describe('Boxes & Kitties model choice validation', () => {
    it('drops an unknown skill, band, risk, stake or reward and an item stake with no item', () => {
        const { offer } = offerAt();
        const { proposals, errors } = acceptModelChoices([
            card({ skill: 'flying' }),
            card({ band: 'brutal' }),
            card({ risk: 'spicy' }),
            card({ stakes: ['regret'] }),
            card({ reward: ['glory'] }),
            card({ stakes: ['harm', 'nerve', 'time'] }),
            card({ stakes: ['gear'] }),
            card({ text: 'Too short' }),
            card(),
        ], offer);
        expect(proposals).toHaveLength(1);
        expect(proposals[0]).toMatchObject({ skill: 'stealth', kind: 'act', source: 'model' });
        expect(errors).toEqual(['choice:skill', 'choice:band', 'choice:risk', 'choice:stakes', 'choice:reward', 'choice:stakes', 'choice:item', 'choice:text_length']);
    });

    it('drops a choice about someone who is not here, and names the only person who is', () => {
        const quay = offerAt();
        expect(acceptModelChoices([card({ skill: 'persuade', stakes: ['relationship'], reward: ['ally'], npc: 'ada' })], quay.offer).errors).toEqual(['choice:npc']);
        const office = offerAt({ scene: AT_OFFICE });
        expect(acceptModelChoices([card({ skill: 'persuade', stakes: ['relationship'], reward: ['ally'], npc: 'martin' })], office.offer).errors).toEqual(['choice:npc']);
        const named = acceptModelChoices([card({ skill: 'persuade', stakes: ['relationship'], reward: ['ally'] })], office.offer);
        expect(named.proposals[0].npc).toBe('ada');
        const byName = acceptModelChoices([card({ skill: 'persuade', stakes: ['relationship'], reward: ['ally'], npc: 'Ada Marsh' })], office.offer);
        expect(byName.proposals[0].npc).toBe('ada');
        expect(acceptModelChoices([card({ npc: 'ada' })], office.offer).proposals[0].npc).toBeUndefined();
    });

    it('never offers again what a reroll burned, nor the same card twice', () => {
        const { offer } = offerAt({ burned: ['stealth|progress'] });
        const { proposals, errors } = acceptModelChoices([
            card(),
            card({ skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Watch the townsfolk drifting to the water' }),
            card({ skill: 'notice', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: 'Watch the townsfolk drifting to the water' }),
        ], offer);
        expect(errors).toEqual(['choice:burned', 'choice:duplicate']);
        expect(proposals.map(choice => choice.skill)).toEqual(['notice']);
    });

    it('includes rejected choice texts and the latest story moment on reroll without truncating persona notes', () => {
        const { game, state } = offerAt();
        const offered0 = state.choices.offered;
        const spent = tm.reroll(state, game, { seq: state.seq });
        expect(spent.events.map(event => event.type)).toEqual(['choices.reroll-spent']);
        const rerolling = commit(state, spent.events, game);
        const seal = tm.choiceCtx(rerolling, game, 1);
        const offer = { state: rerolling, world: game.world, seal, fallback: buildFallbackChoices(rerolling, game.world, seal), source: 'template' };
        const persona = {
            name: 'Kris',
            role: 'Harbour scout',
            pronouns: 'he/him',
            description: 'Keeps a waterproof brass notebook and refuses to leave Kuro or Makiri behind.',
            notes: [{ name: 'Harbour Pact', text: 'SCENARIO-NOTE-TAIL: Remember the salt-stained lantern code from Ryuunosuke.' }],
        };
        const built = choicesModule.buildMessages({
            offer,
            world: { public: game.world.public },
            persona,
            history: {
                scene: 'Location: Saltmere Quay',
                recent: ['Turn 1: The harbour bell rang once through the sea fog while Jin-ri watched the quay.'],
            },
        });
        const text = built.messages.map(message => message.content).join('\n');
        expect(text).toContain('The player already turned these down this turn; offer something else:');
        expect(text).toContain('The player just rerolled past these options on this turn; write genuinely fresh alternatives');
        for (const rejected of offered0) {
            expect(text).toContain(`"${rejected.text.replace(/"/g, '\'')}"`);
        }
        expect(text).toContain('Most recent moment in the story');
        expect(text).toContain('The harbour bell rang once through the sea fog while Jin-ri watched the quay.');
        expect(text).toContain('Keeps a waterproof brass notebook and refuses to leave Kuro or Makiri behind.');
        expect(text).toContain('SCENARIO-NOTE-TAIL: Remember the salt-stained lantern code from Ryuunosuke.');

        // Exact case-insensitive repeats of rejected texts are refused even if skill/reward differ.
        const repeatText = offered0[0].text.toUpperCase();
        const repeated = acceptModelChoices([
            card({ skill: 'tinker', band: 'easy', risk: 'low', stakes: ['time'], reward: ['info'], text: repeatText }),
        ], offer);
        expect(repeated.errors).toEqual(['choice:burned']);
        expect(repeated.proposals).toEqual([]);
        expect(choicesModule.repairHint(['choice:burned'])).toMatch(/already rerolled past/i);
    });

    it('tops a short model set up from the code-made proposals into a valid set of four', () => {
        const { offer } = offerAt();
        const { proposals } = acceptModelChoices([card()], offer);
        const set = composeSet(proposals, offer);
        expect(set.modelCount).toBe(1);
        expect(set.proposals).toHaveLength(4);
        expect(set.proposals[0]).toBe(proposals[0]);
        expect(validateChoiceSet(set.proposals, { tierId: offer.seal.tierId })).toEqual([]);
        expect(set.proposals.slice(1).every(choice => choice.source === undefined)).toBe(true);
    });

    it('gives up a model card rather than offer an invalid set', () => {
        const { offer } = offerAt();
        const same = ['stealth', 'athletics', 'tinker', 'lore'].map((skill, index) => card({ skill, risk: 'deadly', stakes: ['harm'], reward: ['loot'], text: `Take the deadly route number ${index + 1} along the harbour` }));
        const { proposals } = acceptModelChoices(same, offer);
        expect(proposals).toHaveLength(4);
        const set = composeSet(proposals, offer);
        expect(set.modelCount).toBeLessThan(4);
        expect(validateChoiceSet(set.proposals, { tierId: offer.seal.tierId })).toEqual([]);
        expect(set.proposals.some(choice => choice.reward.includes('progress'))).toBe(true);
    });

    it('seals through the fallback path: the same proposals give byte-identical cards', () => {
        const { state, game, offer } = offerAt();
        const proposals = proposeChoices(state, game.world, offer.seal);
        expect(sealChoices(proposals, state, game.world, offer.seal)).toEqual(buildFallbackChoices(state, game.world, offer.seal));
        expect(state.choices.offered).toEqual(buildFallbackChoices(state, game.world, offer.seal));
    });

    it('lets model words change only the text: targets, chances and outcome rows stay sealed by code', () => {
        const { state, game, offer } = offerAt();
        const proposals = proposeChoices(state, game.world, offer.seal);
        const reworded = proposals.map((proposal, index) => ({ ...proposal, text: `A completely different wording for card ${index + 1}`, source: 'model' }));
        const plain = sealChoices(proposals, state, game.world, offer.seal);
        const model = sealChoices(reworded, state, game.world, offer.seal);
        const strip = choice => {
            const rest = { ...choice };
            delete rest.text;
            delete rest.source;
            return rest;
        };
        expect(model.map(strip)).toEqual(plain.map(strip));
        expect(model.every(choice => choice.source === 'model')).toBe(true);
    });

    it('validates four model choices to the same sealed set every time and rejects partial sets without stock top-up', () => {
        const { offer } = offerAt();
        const shortParsed = choicesModule.parse('1 | sneak | difficult | high | harm, exposure | progress | Slip along the rafters above the guard post\n2 | lore | easy | low | time | info | Read the old tide tables pinned by the door');
        const shortVerdict = choicesModule.validate(shortParsed, { offer });
        expect(shortVerdict.ok).toBe(false);
        expect(shortVerdict.errors).toContain('need-four');

        const parsed = choicesModule.parse([
            '1 | sneak | difficult | high | harm, exposure | progress | Slip along the rafters above the guard post',
            '2 | lore | easy | low | time | info | Read the old tide tables pinned by the door',
            '3 | notice | standard | medium | exposure | info | Watch the lantern reflections across the wet quay',
            '4 | tinker | standard | low | time | loot | Pry the rusted latch off the harbour tally chest',
        ].join('\n'));
        const first = choicesModule.validate(parsed, { offer });
        const second = choicesModule.validate(parsed, { offer });
        expect(first.ok).toBe(true);
        expect(first.value).toEqual(second.value);
        expect(first.value.modelCount).toBe(4);
        expect(first.value.choices.map(choice => choice.id)).toEqual(['t1s0c0', 't1s0c1', 't1s0c2', 't1s0c3']);
        expect(first.value.choices.every(choice => choice.source === 'model')).toBe(true);
        expect(choicesModule.toDiff(first.value).source).toBe('model');
    });

    it('asks for a repair when no card survives, and keeps the code-made set on fallback', () => {
        const { offer, state } = offerAt();
        const verdict = choicesModule.validate({ choices: [card({ skill: 'persuade', stakes: ['relationship'], reward: ['ally'], npc: 'martin' })], dropped: [] }, { offer });
        expect(verdict.ok).toBe(false);
        expect(verdict.errors).toEqual(['no-valid-choice', 'choice:npc']);
        const fallback = choicesModule.fallback({ offer });
        expect(fallback.choices).toBe(offer.fallback);
        expect(choicesModule.toDiff(fallback)).toEqual({ choices: state.choices.offered, source: 'template' });
    });

    it('rebuilds the code-made set when a scene update took away someone it names', () => {
        const office = offerAt({ scene: AT_OFFICE });
        const named = buildFallbackChoices(office.state, office.game.world, office.offer.seal);
        const withNpc = named.find(choice => choice.npc === 'ada') ?? { ...named[0], npc: 'ada' };
        const moved = offerAt();
        const offer = { ...moved.offer, fallback: [withNpc, ...named.filter(choice => choice !== withNpc)].slice(0, 4) };
        const fallback = choicesModule.fallback({ offer });
        expect(fallback.choices).not.toBe(offer.fallback);
        expect(fallback.choices.some(choice => choice.npc === 'ada')).toBe(false);
        expect(fallback.choices).toEqual(buildFallbackChoices(moved.state, moved.game.world, moved.offer.seal));
    });

    it('deals an offered Fate card the hero can play, at most as often as the signature allows', () => {
        const { offer, game, state } = offerAt();
        const luck = card({ skill: 'fate', band: 'standard', risk: 'medium', stakes: ['time'], reward: ['info'], text: 'Trust the tide to wash the right crate ashore' });
        const { proposals, errors } = acceptModelChoices([luck], offer);
        expect(errors).toEqual([]);
        expect(proposals[0]).toMatchObject({ skill: 'fate', kind: 'fate', source: 'model' });
        const parsed = choicesModule.parse([
            '1 | luck | standard | medium | time | info | Trust the tide to wash the right crate ashore',
            '2 | lore | easy | low | time | info | Read the old tide tables pinned by the door',
            '3 | sneak | difficult | high | harm, exposure | progress | Slip along the rafters above the guard post',
            '4 | notice | easy | low | time | info | Check the quay pilings for a hidden mooring line',
        ].join('\n'));
        const verdict = choicesModule.validate(parsed, { offer });
        expect(verdict.ok).toBe(true);
        const fate = verdict.value.choices.find(choice => choice.kind === 'fate');
        expect(fate).toMatchObject({ skill: 'fate', source: 'model' });
        expect(Number.isInteger(fate.target)).toBe(true);
        expect(Object.keys(fate.sealed).sort()).toEqual(['criticalFailure', 'criticalSuccess', 'failure', 'partial', 'success']);
        expect(validateChoiceSet(verdict.value.choices, { tierId: offer.seal.tierId })).toEqual([]);
        expect(JSON.stringify(choicesModule.buildMessages({ offer, world: game.world }))).toContain('The skill fate is pure luck; at most one choice uses it.');
        const dealt = structuredClone(state);
        dealt.choices.offered = verdict.value.choices;
        const played = run(dealt, game, tm.choose, { seq: dealt.seq, choiceId: fate.id });
        const roll = played.events.find(event => event.type === 'roll.resolved');
        expect(roll.data).toMatchObject({ choiceId: fate.id, skill: 'fate', target: fate.target });
        expect(tm.lockedChoice(played.state).kind).toBe('fate');
        const twice = acceptModelChoices([luck, { ...luck, text: 'Toss a coin to pick which alley to take' }], offer);
        expect(composeSet(twice.proposals, offer).proposals.filter(choice => choice.kind === 'fate')).toHaveLength(1);
    });
});

describe('Boxes & Kitties soft-state bounds', () => {
    const { game, state } = newGame({ seedText: 'soft-bounds' });
    const bounds = { state, world: game.world };

    it('moves only to the current place, a sealed exit or a forced worse exit', () => {
        expect([...allowedLocations(state, game.world)].sort()).toEqual(['harbour-office', 'saltmere-quay', 'tide-caves']);
        expect(validateSoftDiff({ location: 'saltmere-quay' }, bounds).value.location).toBe('saltmere-quay');
        expect(validateSoftDiff({ location: 'tide-caves' }, bounds).value.location).toBe('tide-caves');
        expect(validateSoftDiff({ location: 'lamp-room' }, bounds).dropped).toEqual(['location']);
        expect(validateSoftDiff({ location: 'nowhere-at-all' }, bounds).dropped).toEqual(['location']);
        const forced = { ...state, current: { turn: state.turn, effects: [{ type: 'scene.move', location: 'lamp-room' }] } };
        expect(validateSoftDiff({ location: 'lamp-room' }, { state: forced, world: game.world }).value.location).toBe('lamp-room');
    });

    it('lets only living roster members at that place, or travelling with the hero, be present', () => {
        expect(validateSoftDiff({ npcsPresent: 'ada' }, bounds).value.npcsPresent).toBeUndefined();
        expect(validateSoftDiff({ location: 'harbour-office', npcsPresent: 'ada' }, bounds).value.npcsPresent).toEqual(['ada']);
        const dead = { ...state, npcs: { ...state.npcs, ada: { ...state.npcs.ada, alive: false } } };
        expect(validateSoftDiff({ location: 'harbour-office', npcsPresent: 'ada' }, { state: dead, world: game.world }).value.npcsPresent).toBeUndefined();
        const travelling = { ...state, party: { active: ['ada'], reserve: [], members: { ada: { id: 'ada', npcId: 'ada' } }, fallen: [], parted: [] } };
        expect(validateSoftDiff({ npcsPresent: 'ada' }, { state: travelling, world: game.world }).value.npcsPresent).toEqual(['ada']);
        expect(validateSoftDiff({ npcsPresent: 'none' }, bounds).value.npcsPresent).toEqual([]);
    });

    it('never lets a diff touch health, Doom, items, flags, clues, rerolls, endings or the archive', () => {
        const raw = {
            sceneTitle: 'The Quay at Dusk',
            location: 'harbour-office',
            mood: 'grim',
            health: 0, doom: 99, items: ['gold'], flags: { lamp_extinguished: true }, revealedFacts: ['f1'],
            rerolls: 9, ending: 'victory', archive: true, stage: 3, act: 3, hp: 1,
        };
        const { value } = validateSoftDiff(raw, bounds);
        expect(Object.keys(value).sort()).toEqual(['artCue', 'location', 'sceneTitle', 'schema']);
        const patch = softScenePatch(value, state, game.world);
        expect(Object.keys(patch).sort()).toEqual(['artCue', 'location', 'npcsPresent', 'title']);
        const after = reduce(structuredClone(state), { type: 'scene.updated', turn: state.turn, data: { scene: patch } });
        for (const key of SEALED_KEYS) expect(after[key]).toEqual(state[key]);
        expect(after.scene).toMatchObject({ title: 'The Quay at Dusk', location: 'harbour-office', npcsPresent: ['ada'], artCue: { mood: 'grim' } });
    });
});
