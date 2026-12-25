// The public identities a kamige shares with its writer and with Play. Card text stays in
// gatherMaterial on the server; this selection carries only the ids and names the story uses.

import { castGuestIdForAvatar } from '../cast-library.js';
import { getCastSelection } from '../store/cast.js';
import { StoreError } from '../store/paths.js';
import { resolveAsker } from './ask.js';

/** What a sealed kamige says about an invited person it can no longer name. */
const UNNAMED = { id: null, name: null, role: null };

/** One invited person as the story names them. */
export function invitedPerson(item) {
    const avatar = String(item?.avatar ?? item?.key ?? '');
    const name = String(item?.name ?? '').trim();
    if (!avatar || !name) return null;
    return { id: castGuestIdForAvatar(avatar), name, role: item.role === 'starter' ? 'starter' : 'guest' };
}

/** The invited people as the build last saved them, for when the selection itself is gone. */
function remembered(build) {
    return (build.setup?.castSelection?.people ?? []).flatMap(person => {
        const id = typeof person?.id === 'string' ? person.id : '';
        const name = typeof person?.name === 'string' ? person.name.trim() : '';
        if (!id || !name) return [];
        return [{ id, name, role: person.role === 'starter' ? 'starter' : 'guest' }];
    });
}

/** A selection that is not there is not an error in the build: the build keeps the people it named. */
function readInvited(root, build) {
    const id = build.setup?.castSelection?.id;
    if (!root || !id) return { invited: [], missing: [] };
    try {
        return { invited: (getCastSelection(root, id).items ?? []).flatMap(item => invitedPerson(item) ?? []), missing: [] };
    } catch (error) {
        if (!(error instanceof StoreError) || error.status !== 404) throw error;
        const invited = remembered(build);
        return { invited, missing: invited.length ? invited : [UNNAMED] };
    }
}

/** Invited people with the same runtime ids the frozen campaign cast uses. */
export function invitedKamigeCast(root, build) {
    return kamigeCast(root, build, { gm: null }).invited;
}

/** The invited people the build can no longer find. A sealed kamige says how many, never who. */
export function missingInvited(root, build) {
    const { missing } = build.sealed ? { missing: readInvited(root, build).missing } : kamigeCast(root, build, { gm: null });
    return build.sealed ? (missing.length ? [{ ...UNNAMED }] : []) : missing;
}

/** What the writer is told when an invited person can no longer be found. */
export function castMissingMessage(missing) {
    const names = missing.map(person => person.name).filter(Boolean);
    const who = names.length === 0 ? 'An invited character' : names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const again = names.length === 1 ? `invite ${names[0]} again` : 'invite them again';
    return `${who} can no longer be found in your library, so this kamige cannot be written or played until you ${again} on the Brief tab, under Bring along. Nothing you have written has been changed.`;
}

/** Options shared by the chooser, drafting, exact checks and Play. */
export function kamigeCast(root, build, { gm } = {}) {
    return {
        gm: gm === undefined ? resolveAsker(root, build)?.gm ?? null : gm,
        ...readInvited(root, build),
    };
}
