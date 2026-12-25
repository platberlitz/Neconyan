// The public identities a kamige shares with its writer and with Play. Card text stays in
// gatherMaterial on the server; this selection carries only the ids and names the story uses.

import { castGuestIdForAvatar } from '../cast-library.js';
import { getCastSelection } from '../store/cast.js';
import { resolveAsker } from './ask.js';

/** Invited people with the same runtime ids the frozen campaign cast uses. */
export function invitedKamigeCast(root, build) {
    const id = build.setup?.castSelection?.id;
    if (!root || !id) return [];
    const selection = getCastSelection(root, id);
    return (selection.items ?? []).flatMap(item => {
        const avatar = String(item.avatar ?? item.key ?? '');
        const name = String(item.name ?? '').trim();
        if (!avatar || !name) return [];
        return [{ id: castGuestIdForAvatar(avatar), name, role: item.role === 'starter' ? 'starter' : 'guest' }];
    });
}

/** Options shared by the chooser, drafting, exact checks and Play. */
export function kamigeCast(root, build, { gm } = {}) {
    return {
        gm: gm === undefined ? resolveAsker(root, build)?.gm ?? null : gm,
        invited: invitedKamigeCast(root, build),
    };
}
