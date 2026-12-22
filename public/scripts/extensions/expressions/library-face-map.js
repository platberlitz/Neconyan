/** Matches the chat expressions with the Boxes & Kitties tabletop faces. Shared by the page and the server. */

export const LIBRARY_FACES = Object.freeze([
    'neutral', 'pleased', 'worried', 'grim', 'smug', 'shocked',
    'flustered', 'wince', 'laughing', 'thinking', 'proud', 'mourning',
    'combat-ready', 'combat-struck',
]);

/** Chat expressions tried for each tabletop face, in order. */
export const TO_LIBRARY = Object.freeze({
    neutral: ['neutral'],
    pleased: ['joy', 'approval', 'optimism', 'relief', 'gratitude'],
    worried: ['nervousness', 'fear', 'caring'],
    grim: ['disapproval', 'anger', 'sadness'],
    smug: ['pride', 'amusement'],
    shocked: ['surprise', 'realization', 'fear'],
    flustered: ['embarrassment', 'nervousness'],
    wince: ['disappointment', 'remorse', 'annoyance', 'disgust'],
    laughing: ['amusement', 'excitement', 'joy'],
    thinking: ['curiosity', 'confusion', 'realization'],
    proud: ['pride', 'admiration', 'gratitude'],
    mourning: ['grief', 'sadness', 'remorse'],
    'combat-ready': [],
    'combat-struck': [],
});

/** The chat expression each tabletop face becomes. Faces with no counterpart are left out. */
export const FROM_LIBRARY = Object.freeze({
    neutral: 'neutral',
    pleased: 'joy',
    worried: 'nervousness',
    grim: 'disapproval',
    shocked: 'surprise',
    flustered: 'embarrassment',
    wince: 'disappointment',
    laughing: 'amusement',
    thinking: 'curiosity',
    proud: 'pride',
    mourning: 'grief',
});

/** Moods close enough to share a tabletop face when they have no picture of their own. */
export const SIMILAR_MOODS = Object.freeze({
    pleased: ['approval', 'optimism', 'relief', 'gratitude'],
    worried: ['fear'],
    grim: ['anger', 'annoyance'],
    shocked: ['realization'],
    wince: ['remorse'],
    laughing: ['excitement'],
    thinking: ['confusion'],
    proud: ['admiration'],
    mourning: ['sadness'],
});

/**
 * One row per tabletop face. An empty label means the face has nothing to copy.
 * @param {string[]} labels Chat expressions that have a picture
 * @returns {{ face: string, label: string }[]}
 */
export function mapToLibrary(labels) {
    const ready = new Set(labels);
    return LIBRARY_FACES.map(face => ({
        face,
        label: ready.has(face) ? face : TO_LIBRARY[face].find(label => ready.has(label)) ?? '',
    }));
}

/**
 * One row per Library picture. An empty label means 'Do not copy'.
 * @param {string[]} faces Tabletop faces that have a picture
 * @param {string[]} labels Every chat expression, custom ones included
 * @returns {{ face: string, label: string }[]}
 */
export function mapFromLibrary(faces, labels = []) {
    const ready = new Set(faces);
    const known = new Set(labels);
    return LIBRARY_FACES.filter(face => ready.has(face)).map(face => ({
        face,
        label: known.has(face) ? face : FROM_LIBRARY[face] ?? '',
    }));
}

/**
 * Extra rows for similar moods that have no picture and are not already a target.
 * @param {{ face: string, label: string }[]} map Rows being copied
 * @param {string[]} filled Chat expressions that already have a picture
 * @returns {{ face: string, label: string }[]}
 */
export function similarRows(map, filled) {
    const taken = new Set([...filled, ...map.map(row => row.label)]);
    const rows = [];
    for (const { face, label } of map) {
        if (!label) continue;
        for (const mood of SIMILAR_MOODS[face] ?? []) {
            if (taken.has(mood)) continue;
            taken.add(mood);
            rows.push({ face, label: mood });
        }
    }
    return rows;
}
