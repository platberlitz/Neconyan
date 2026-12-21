import { describe, expect, it } from '@jest/globals';

import {
    allyMember,
    battleStats,
    buildMember,
    changeParty,
    desertsAfterBreak,
    emptyParty,
    gmMember,
    injuryFor,
    joinParty,
    isMemberId,
    leftBehindDies,
    memberAtZero,
    memberIdFor,
    partyChangeError,
    standingMembers,
    startMorale,
} from '../src/boxes-and-kitties/rules/party.js';
import { budgetFor, sheetFits } from '../src/boxes-and-kitties/rules/powers.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { ROLES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { GENRES } from '../src/boxes-and-kitties/genres.js';
import { bundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { STOCK_CAST, stockAllies, stockContext } from '../src/boxes-and-kitties/worldgen/stock.js';
import { checkWorld } from '../src/boxes-and-kitties/worldgen/checks.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';

function member(id, extra = {}) {
    return { ...buildMember({ id, name: id, role: 'striker' }), ...extra };
}

function partyOf(count) {
    let party = emptyParty();
    for (let i = 0; i < count; i++) party = joinParty(party, member(`m${i}`));
    return party;
}

describe('party: members', () => {
    it('builds a member sheet from its role', () => {
        const sheet = buildMember({ id: 'tam', name: 'Tam Wren', role: 'vanguard', loyalty: 8 });
        expect(sheet).toEqual(expect.objectContaining({
            schema: 'bk.member/1', id: 'tam', role: 'vanguard', hpMax: ROLES.vanguard.hp, guardMax: ROLES.vanguard.guard,
            speed: ROLES.vanguard.speed, rating: ROLES.vanguard.rating, loyalty: 8, stance: 'balanced', injuries: [], status: 'reserve',
        }));
        expect(startMorale(sheet)).toBe(9);
    });

    it.each(TIER_ORDER)('Beau and Bella keep their signature powers inside the member budget on %s', (tierId) => {
        const beau = gmMember('beau', { tierId });
        const bella = gmMember('bella', { tierId });
        expect(beau.role).toBe('vanguard');
        expect(bella.role).toBe('controller');
        expect(beau.powers.map((card) => card.name)).toEqual(['Silver Tray Parry', 'Impeccable Timing']);
        expect(bella.powers.map((card) => card.name)).toEqual(['Withering Appraisal', 'House Rules']);
        const budget = budgetFor(tierId, { member: true });
        expect(sheetFits(beau.powers, budget)).toBe(true);
        expect(sheetFits(bella.powers, budget)).toBe(true);
        expect(() => gmMember('nobody')).toThrow(TypeError);
    });

    it('turns the scenario ally into a member with at most two clamped powers', () => {
        const entry = LANTERN_BELOW_WORLD.sealed.allies[0];
        const tam = allyMember(entry, { tierId: 'feral' });
        expect(tam.id).toBe(entry.id);
        expect(tam.powers.length).toBeLessThanOrEqual(2);
        expect(sheetFits(tam.powers, budgetFor('feral', { member: true }))).toBe(true);
    });

    it('takes injuries off health and rating', () => {
        const hurt = member('m', { injuries: [{ group: 'combat' }, { group: 'utility' }] });
        const stats = battleStats(hurt, 1.25);
        expect(stats.hpMax).toBe(Math.round(ROLES.striker.hp * 1.25) - 8);
        expect(stats.rating).toBe(ROLES.striker.rating - 10);
        expect(injuryFor(hurt)).toEqual({ group: 'social', hp: 4, rating: 5, n: 3 });
    });
});

describe('party: the line-up', () => {
    it('fills three active battle places and keeps unlimited allies at camp', () => {
        const party = partyOf(7);
        expect(party.active).toEqual(['m0', 'm1', 'm2']);
        expect(party.reserve).toEqual(['m3', 'm4', 'm5', 'm6']);
        expect(party.members.m6.status).toBe('reserve');
        expect(standingMembers(party)).toEqual(['m0', 'm1', 'm2']);
    });

    it('never takes back the fallen', () => {
        const party = { ...partyOf(1), fallen: [{ id: 'gone', name: 'Gone' }] };
        expect(joinParty(party, member('gone')).members.gone).toBeUndefined();
    });

    it('rejects bad party changes with clear codes', () => {
        const party = partyOf(5);
        expect(partyChangeError(party, 'm0')).toEqual(expect.objectContaining({ status: 400, code: 'bad_party' }));
        expect(partyChangeError(party, ['m0', 'm0'])).toEqual(expect.objectContaining({ status: 400, code: 'bad_party' }));
        expect(partyChangeError(party, ['m0', 'm1', 'm2', 'm3'])).toEqual(expect.objectContaining({ status: 409, code: 'party_full' }));
        expect(partyChangeError(party, ['ghost'])).toEqual(expect.objectContaining({ status: 400, code: 'unknown_member' }));
        expect(partyChangeError(party, ['m3', 'm4'])).toBeNull();
        const changed = changeParty(party, ['m3', 'm4']);
        expect(changed.active).toEqual(['m3', 'm4']);
        expect(changed.reserve).toEqual(['m0', 'm1', 'm2']);
        expect(changed.members.m0.status).toBe('reserve');
    });

    it('allows unlimited camp members when swapping active fighters while still capping active at three', () => {
        const party = partyOf(8);
        expect(partyChangeError(party, ['m0', 'm1'])).toBeNull();
        expect(partyChangeError(party, ['m0', 'm1', 'm2', 'm3'])).toEqual(expect.objectContaining({ status: 409, code: 'party_full' }));
        const swapped = changeParty(party, ['m5', 'm6', 'm7']);
        expect(swapped.active).toEqual(['m5', 'm6', 'm7']);
        expect(swapped.reserve).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    });
});

describe('party: a member at 0 (spec 14.8)', () => {
    const fresh = member('m');

    it('Housecat only downs a member, even after three injuries', () => {
        expect(memberAtZero('housecat', { ...fresh, injuries: [1, 2, 3] }, { band: 'deadly', critical: true }).fate).toBe('downed');
        expect(leftBehindDies('housecat')).toBe(false);
    });

    it('Alley Cat downs a member; leaving them behind kills them', () => {
        expect(memberAtZero('alley-cat', fresh, { band: 'deadly', critical: true }).fate).toBe('downed');
        expect(leftBehindDies('alley-cat')).toBe(true);
    });

    it('Feral gives two rounds to stabilise, but heavy, area, critical or a second downing kills', () => {
        expect(memberAtZero('feral', fresh)).toEqual({ fate: 'dying', rounds: 2, cause: null });
        expect(memberAtZero('feral', fresh, { band: 'heavy' }).fate).toBe('dead');
        expect(memberAtZero('feral', fresh, { area: true }).fate).toBe('dead');
        expect(memberAtZero('feral', fresh, { critical: true }).fate).toBe('dead');
        expect(memberAtZero('feral', { ...fresh, downsThisAct: 1 }).fate).toBe('dead');
    });

    it('Ironcat gives one round, and heavy or critical blows kill at once', () => {
        expect(memberAtZero('ironcat', fresh)).toEqual({ fate: 'dying', rounds: 1, cause: null });
        expect(memberAtZero('ironcat', fresh, { band: 'deadly' }).fate).toBe('dead');
        expect(memberAtZero('ironcat', fresh, { critical: true }).fate).toBe('dead');
    });

    it('a fourth downing kills on every tier but Housecat', () => {
        for (const tierId of ['alley-cat', 'feral', 'ironcat']) {
            expect(memberAtZero(tierId, { ...fresh, injuries: [1, 2, 3] }).fate).toBe('dead');
        }
    });

    it('desertion after a morale break follows the tier', () => {
        expect(desertsAfterBreak('housecat', 0)).toBe(false);
        expect(desertsAfterBreak('alley-cat', 0)).toBe(true);
        expect(desertsAfterBreak('alley-cat', 1)).toBe(false);
        expect(desertsAfterBreak('feral', 2)).toBe(true);
        expect(desertsAfterBreak('ironcat', 3)).toBe(true);
        expect(desertsAfterBreak('ironcat', 4)).toBe(false);
    });
});

describe('ally ids from names of any length', () => {
    const LONG_NAMES = [
        'Lady Evangeline Rooke',
        'Brother Bartholomew Ashgrove-Pennington',
        'Captain Maximiliana Wolfenstein-Hargreaves the Third',
        'Élodie Fairweather-Ångström',
        '9 Lives Larkspur',
        'E Smith',
        'Pc',
        '!!!',
        'x'.repeat(200),
    ];

    function everyName() {
        const names = new Set(LONG_NAMES);
        for (const genre of Object.values(GENRES)) {
            for (const name of genre.namingBank.people) names.add(name);
            for (const archetype of genre.allyArchetypes) names.add(archetype.name);
        }
        for (const { world } of Object.values(bundledScenarios().entries)) {
            for (const person of world.sealed.cast) names.add(person.name);
            for (const ally of world.sealed.allies) names.add(ally.name);
        }
        return [...names];
    }

    it('turns a 26 character ally slug into a valid id that stays the same', () => {
        const id = memberIdFor('ally-Lady Evangeline Rooke', 'ally-striker');
        expect(isMemberId(id)).toBe(true);
        expect(id).toMatch(/^ally-lady-evangelin-[0-9a-f]{4}$/);
        expect(memberIdFor('ally-Lady Evangeline Rooke', 'ally-striker')).toBe(id);
        expect(memberIdFor('ally-Sir Hesketh Marr')).toBe('ally-sir-hesketh-marr');
    });

    it('keeps two long names that share a start apart', () => {
        expect(memberIdFor('ally-Lady Evangeline Rooke')).not.toBe(memberIdFor('ally-Lady Evangeline Rookwood'));
    });

    it('builds a member from every genre, scenario and Surprise Me name in every tier', () => {
        for (const genreId of Object.keys(GENRES)) {
            for (const name of everyName()) {
                const ctx = stockContext({ genreId, seed: `ids:${name}`, seeds: { cast: Array.from({ length: STOCK_CAST + 1 }, () => name) } });
                const [ally] = stockAllies(ctx);
                expect(isMemberId(ally.id)).toBe(true);
                for (const tierId of TIER_ORDER) expect(allyMember(ally, { tierId, genreId }).id).toBe(ally.id);
            }
        }
    });

    it('still builds a member from a world saved with an over-long ally id', () => {
        const entry = { id: 'ally-lady-evangeline-rooke', name: 'Lady Evangeline Rooke', role: 'striker', joinsAct: 1 };
        const first = allyMember(entry);
        expect(isMemberId(first.id)).toBe(true);
        expect(allyMember(entry).id).toBe(first.id);
        expect(allyMember({ ...entry, id: undefined }).id).toBe(memberIdFor(entry.name, 'ally'));
    });

    it('every bundled scenario seals allies with valid ids and the checker refuses a bad one', () => {
        for (const { world } of Object.values(bundledScenarios().entries)) {
            for (const ally of world.sealed.allies) expect(isMemberId(ally.id)).toBe(true);
            const broken = structuredClone(world);
            broken.sealed.allies = [{ ...broken.sealed.allies[0], id: 'ally-lady-evangeline-rooke' }];
            expect(checkWorld(broken).errors).toContain('ally.ally-lady-evangeline-rooke:id');
        }
    });
});

describe('party: clean retreat leaves nobody behind (BK06)', () => {
    it('keeps a downed dying ally alive on a clean retreat with noCost and empty leftBehind', async () => {
        const { newGame, startBattle } = await import('./boxes-and-kitties-play-harness.js');
        const { resolveRound } = await import('../src/boxes-and-kitties/rules/battle.js');
        const { game, state } = newGame({ tierId: 'feral', party: { companion: 'beau' } });
        const { battle, sheet, turn } = startBattle({ game, state }, 'quay-wreckers');
        const member = Object.values(battle.actors).find(a => a.kind === 'member');
        Object.assign(member, { hp: 0, downed: { dying: 2, round: 1 } });
        battle.round = 2;
        const res = resolveRound(battle, {
            card: { type: 'retreat', skill: 'athletics', band: 'standard' },
            sheet,
            tierId: game.tierId,
            ctx: { ...game, turn, committedDraws: { [`${turn}:battle:2:check:pc`]: { roll: 1 } } },
        });
        expect(res.end.result).toBe('escaped');
        expect(res.end.noCost).toBe(true);
        expect(res.log.actions[0].detail).toBe('everyone gets away clean');
        expect(battle.leftBehind).toEqual([]);
        expect(res.end.died).toEqual([]);
    });
});
