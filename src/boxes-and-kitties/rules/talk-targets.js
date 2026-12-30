import { resolvePartyCastLink } from '../party-cast-link.js';
import { gmIsStoryFace } from './house-face.js';

export const GM_TABLE_ID = 'gm:table';

function isListedGone(party, id) {
    return (party?.fallen ?? []).some(entry => entry === id || entry?.id === id)
        || (party?.parted ?? []).some(entry => entry === id || entry?.id === id);
}

function isLivePartyMember(party, id, member) {
    if (!member || member.alive === false || member.out) return false;
    if (['fallen', 'parted', 'dead'].includes(member.status)) return false;
    if (member.health?.now <= 0) return false;
    return !isListedGone(party, id);
}

/** Living, frozen starters in party order, before sorting out their scene roles. */
export function travellingStarters(state, cast) {
    const party = state.party;
    const active = party?.active ?? [];
    const roster = [...active, ...(party?.reserve ?? [])];
    const people = new Map();
    for (const [index, id] of roster.entries()) {
        const member = party.members?.[id];
        if (!isLivePartyMember(party, id, member) || member.gm) continue;
        const card = resolvePartyCastLink(member, cast?.members, { memberId: id });
        if (card?.role !== 'starter' || people.has(card.id)) continue;
        people.set(card.id, { member, card, reserve: index >= active.length, position: index + 1 });
    }
    return [...people.values()];
}

// Ordinary travelling Talk must leave locals to their authored scene roles.
export function talkPartners(state, { cast, gm, world } = {}) {
    if (!state?.adventure || state.status !== 'active' || state.choices?.finale
        || !['exploration', 'dialogue'].includes(state.mode ?? 'exploration')) return [];
    const people = new Map();
    for (const { card } of travellingStarters(state, cast)) {
        if (state.npcs?.[card.id]) continue;
        people.set(card.id, { id: card.id, name: card.name, role: 'companion' });
    }
    const avatar = state.avatar;
    if (avatar || gm?.asNpc) {
        if (avatar?.alive && avatar.health?.now > 0) {
            people.set(avatar.id, { id: avatar.id, name: avatar.name, role: 'avatar' });
        }
    } else if (gm?.displayName && !gmIsStoryFace(world, gm)) {
        people.set(GM_TABLE_ID, { id: GM_TABLE_ID, name: gm.displayName, role: 'narrator' });
    }
    return [...people.values()];
}

export function findPartnerMember(state, npcId, partner = null) {
    if (!npcId || npcId === GM_TABLE_ID) return null;
    const party = state?.party;
    const members = party?.members;
    if (!members) return null;
    const roster = [...(party.active ?? []), ...(party.reserve ?? [])];
    const isAvatar = npcId === state.avatar?.id || partner?.role === 'avatar';
    if (isAvatar) {
        if (!state.avatar?.alive || !(state.avatar.health?.now > 0)) return null;
        for (const id of roster) {
            const member = members[id];
            if (member?.gm && isLivePartyMember(party, id, member)) return member;
        }
        return null;
    }
    for (const id of roster) {
        const member = members[id];
        if (!isLivePartyMember(party, id, member) || member.gm) continue;
        if (member.castId === npcId || member.id === npcId) return member;
    }
    return null;
}

export function partnerCanReceiveGift(state, person) {
    return Boolean(findPartnerMember(state, person?.id, person));
}

export function partnerDisposition(state, npcId, partner = null) {
    return memberDisposition(findPartnerMember(state, npcId, partner));
}

export function memberDisposition(member) {
    const loyalty = Number(member?.loyalty);
    if (!member || !Number.isFinite(loyalty)) return 0;
    if (loyalty >= 9) return 2;
    if (loyalty >= 7) return 1;
    if (loyalty >= 4) return 0;
    return -1;
}
