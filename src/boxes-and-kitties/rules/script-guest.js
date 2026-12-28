const NAME_TOKEN = '{guest}';

export function guestLine(world, state, bucket, id) {
    const pair = world?.sealed?.kamige?.scripts?.guest?.[bucket]?.[id];
    if (!pair) return null;
    const name = state.kamige?.guest;
    return name ? pair[0].replace(NAME_TOKEN, () => name) : pair[1];
}

export function guestLineProblems(guest, sceneIds, endingIds, max) {
    if (!guest || typeof guest !== 'object' || Array.isArray(guest)) return ['script.guest:invalid'];
    const ids = { scenes: sceneIds, endings: endingIds };
    const errors = [];
    for (const [bucket, entries] of Object.entries(guest)) {
        if (!Object.hasOwn(ids, bucket) || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
            errors.push(`script.guest.${bucket}:invalid`);
            continue;
        }
        for (const [id, pair] of Object.entries(entries)) {
            const text = entry => typeof entry === 'string' && entry.trim() && entry.length <= max;
            if (!ids[bucket].has(id)) errors.push(`script.guest.${bucket}.${id}:unknown`);
            if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(text)
                || pair[0].split(NAME_TOKEN).length !== 2 || pair[1].includes(NAME_TOKEN)) {
                errors.push(`script.guest.${bucket}.${id}:text`);
            }
        }
    }
    return errors;
}
