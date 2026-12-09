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
    leftBehindDies,
    memberAtZero,
    partyChangeError,
    standingMembers,
    startMorale,
} from '../src/boxes-and-kitties/rules/party.js';
import { budgetFor, sheetFits } from '../src/boxes-and-kitties/rules/powers.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { ROLES } from '../src/boxes-and-kitties/rules/tables/battle-v1.js';
import { TIER_ORDER } from '../src/boxes-and-kitties/rules/tables/v1.js';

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
    it('fills three active places, then three in reserve, then turns people away', () => {
        const party = partyOf(7);
        expect(party.active).toEqual(['m0', 'm1', 'm2']);
        expect(party.reserve).toEqual(['m3', 'm4', 'm5']);
        expect(party.members.m6).toBeUndefined();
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

    it('keeps at most three in reserve after a change', () => {
        const party = partyOf(6);
        expect(partyChangeError(party, ['m0', 'm1'])).toEqual(expect.objectContaining({ status: 409, code: 'party_full' }));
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
