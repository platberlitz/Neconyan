import { isHouseGmIdentity } from '../content/gm-wardrobe.js';

export function houseFaces(world) {
    return (world?.sealed?.cast ?? []).filter(person => person.houseFace);
}

export function storyHouseFaces(world) {
    const faces = houseFaces(world);
    return faces.length ? { houseFaces: faces.map(person => ({ id: person.houseFace, name: person.name })) } : {};
}

const comparableName = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

export function sameHouseFace(person, identity, { byName = false } = {}) {
    return person.houseFace === identity.id
        || (byName && comparableName(person.name) === comparableName(identity.name));
}

/** Only the Home character's identity travels, never its extension data. */
export function homeHouseFace(card) {
    return [card?.data?.extensions, card?.extensions]
        .map(extensions => extensions?.neconyan_home_character?.id)
        .find(isHouseGmIdentity);
}
