// Shared identity resolver linking a campaign party member to its frozen Supporting Cast card.
// Matches only by declared cast/npc links or exact frozen id when no conflicting link is declared.
// Never matches by display name so distinct people who share a name remain separate.

export function resolvePartyCastLink(member, castMembers = [], { memberId = '' } = {}) {
    if (!member || typeof member !== 'object' || member.gm) return null;
    const list = Array.isArray(castMembers) ? castMembers : [];
    if (!list.length) return null;
    const byId = new Map();
    for (const entry of list) {
        if (entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id) {
            byId.set(entry.id, entry);
        }
    }
    if (!byId.size) return null;

    const declaredCastId = typeof member.castId === 'string' && member.castId.trim()
        ? member.castId.trim()
        : '';
    if (declaredCastId) {
        return byId.get(declaredCastId) ?? null;
    }

    const declaredNpcId = typeof member.npcId === 'string' && member.npcId.trim()
        ? member.npcId.trim()
        : '';
    if (declaredNpcId) {
        return byId.get(declaredNpcId) ?? null;
    }

    // Legacy saves built starter leads before `castId` was stored; match ONLY by exact frozen id.
    const exactId = String(member.id || memberId || '').trim();
    if (!exactId) return null;
    return byId.get(exactId) ?? null;
}

/** Returns the resolved frozen Supporting Cast card id for a party member, or null. */
export function partyCastIdFor(member, castMembers = [], opts = {}) {
    return resolvePartyCastLink(member, castMembers, opts)?.id ?? null;
}

/** Builds a Map<partyMemberId, castMember> for every linked member in a party object. */
export function buildPartyCastMap(partyMembers, castMembers = []) {
    const out = new Map();
    if (!partyMembers || typeof partyMembers !== 'object') return out;
    for (const [key, member] of Object.entries(partyMembers)) {
        const linked = resolvePartyCastLink(member, castMembers, { memberId: key });
        if (linked) out.set(member?.id || key, linked);
    }
    return out;
}
