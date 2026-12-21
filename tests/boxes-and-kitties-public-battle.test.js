import { describe, expect, it } from '@jest/globals';

import { publicBattle, publicCard, publicParty, publicPowers } from '../src/boxes-and-kitties/store/public-battle.js';
import { newGame, playBattle, startBattle } from './boxes-and-kitties-play-harness.js';

function battleFor(tierId) {
    const setup = newGame({ tierId, seedText: `public-battle|${tierId}`, archetype: 'bruiser', party: { companion: 'bella' } });
    return startBattle(setup, 'quay-wreckers');
}

describe('the public battle projection', () => {
    it('never shows enemy patterns, accuracy, morale, resources or the sealed encounter', () => {
        const state = battleFor('alley-cat');
        const view = publicBattle(state.battle);
        const text = JSON.stringify(view);
        for (const hidden of ['pattern', 'accuracy', 'lastReport', 'rewards', 'arena', 'reserve', 'onYield', 'captureBranch']) {
            expect(text.includes(`"${hidden}"`)).toBe(false);
        }
        const foes = view.actors.filter(actor => actor.side === 'foe');
        expect(foes.length).toBeGreaterThan(0);
        for (const foe of foes) {
            expect(foe).not.toHaveProperty('resource');
            expect(foe).not.toHaveProperty('cooldowns');
            expect(foe).not.toHaveProperty('morale');
            expect(foe).not.toHaveProperty('powers');
        }
        const pc = view.actors.find(actor => actor.id === 'pc');
        expect(pc.resource.max).toBeGreaterThan(0);
        expect(view.actors[0].id).toBe('pc');
    });

    it('shows weaknesses only once they are revealed', () => {
        const state = battleFor('alley-cat');
        const captain = Object.values(state.battle.actors).find(actor => actor.name === 'Wrecker Captain');
        expect(captain.weak).toEqual(['ranged']);
        const hidden = publicBattle(state.battle).actors.find(actor => actor.id === captain.id);
        expect(hidden.weak).toEqual([]);
        const revealed = publicBattle({ ...state.battle, revealed: { [captain.id]: ['ranged'] } })
            .actors.find(actor => actor.id === captain.id);
        expect(revealed.weak).toEqual(['ranged']);
    });

    it('tells harder tiers less about what the foes will do next', () => {
        const detail = {};
        for (const tierId of ['housecat', 'alley-cat', 'feral', 'ironcat']) {
            const intents = publicBattle(battleFor(tierId).battle).intents;
            expect(intents.length).toBeGreaterThan(0);
            detail[tierId] = intents;
        }
        expect(detail.housecat.every(intent => typeof intent.harm === 'number')).toBe(true);
        for (const tierId of ['alley-cat', 'feral', 'ironcat']) {
            expect(detail[tierId].some(intent => 'harm' in intent)).toBe(false);
        }
        expect(detail.ironcat.some(intent => intent.targetId && intent.targetId !== intent.enemyId)).toBe(false);
        expect(detail.ironcat.every(intent => 'band' in intent)).toBe(true);
    });

    it('shows the last round as a tally without the NEXT line', () => {
        const setup = newGame({ tierId: 'alley-cat', seedText: 'public-battle|report', archetype: 'bruiser', party: { companion: 'bella' } });
        const state = startBattle(setup, 'quay-wreckers');
        expect(publicBattle(state.battle).report).toBeNull();
        let battle = null;
        playBattle({ game: setup.game, state }, { onRound: (result, after) => { battle ??= after.battle; } });
        const report = publicBattle(battle).report;
        expect(report.round).toBe(1);
        expect(report.actions.length).toBeGreaterThan(0);
        const pc = report.actions.find(action => action.side === 'party');
        expect(pc.name).toBeTruthy();
        expect(typeof pc.roll === 'number' || pc.roll === null).toBe(true);
        expect(report.actions.every(action => ['party', 'foe'].includes(action.side))).toBe(true);
        expect(JSON.stringify(report)).not.toContain('NEXT');
        expect(Array.isArray(report.mustShow)).toBe(true);
    });

    it('projects the party and frozen powers without sealed member state', () => {
        const state = battleFor('feral');
        const party = publicParty(state.party);
        expect(party.active.map(member => member.id).sort()).toEqual(['bella', 'tam']);
        expect(party.fallen).toEqual([]);
        expect(party.active[0]).not.toHaveProperty('downsThisAct');
        const powers = publicPowers(state.powers);
        expect(powers.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(powers.cards.length).toBeGreaterThan(0);
        expect(publicBattle(null)).toBeNull();
    });
});

describe('Boxes & Kitties public battle cards', () => {
    it('passes the foes an area power reaches to the preview, and nothing else extra', () => {
        const card = { type: 'power', powerId: 'volley', targetId: 'e1', areaIds: ['e1', 'e2'], harmBand: 'heavy', extra: [{ source: 'tier', value: 5 }], skill: 'ranged' };
        const view = publicCard(card);
        expect(view.areaIds).toEqual(['e1', 'e2']);
        expect(view.extra).toBeUndefined();
        expect(publicCard({ type: 'power', powerId: 'cut', targetId: 'e1' }).areaIds).toBeUndefined();
    });
});
