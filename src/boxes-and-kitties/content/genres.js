import { deepFreeze } from '../rules/canonical.js';

// Phase 1 genre stubs. Bundled genre packs move to default/content with the
// Hall; until then the rules read these frozen records.
export const GENRES = deepFreeze({
    'cosmic-horror': {
        schema: 'bk.genre/1',
        id: 'cosmic-horror',
        label: 'Cosmic Horror',
        vitalLabels: { health: 'Health', resolve: 'Sanity', supplies: 'Supplies' },
        clockLabels: { doom: 'The Stars Align', objective: 'The Truth' },
        mechanics: { signatureRule: 'forbidden-knowledge' },
        endingsFlavour: {
            triumph: 'The door is shut, and you remember why.',
            victory: 'The door is shut. You do not remember everything, and that is a mercy.',
            pyrrhic: 'The door is shut. Part of you is on the other side.',
            defeat: 'The stars come right.',
            broken: 'You understand, at last, and cannot stop understanding.',
            death: 'They find your notes. They should not read them.',
            forfeit: 'You leave on the morning coach and do not look back at the light.',
        },
    },
    'cosy-mystery': {
        schema: 'bk.genre/1',
        id: 'cosy-mystery',
        label: 'Cosy Mystery',
        vitalLabels: { health: 'Health', resolve: 'Composure', supplies: 'Supplies' },
        clockLabels: { doom: 'The Trail Goes Cold', objective: 'The Case' },
        mechanics: { signatureRule: 'gentle-stakes' },
        endingsFlavour: {
            triumph: 'The culprit is named over tea, and everyone agrees you were marvellous.',
            victory: 'The case is closed, give or take a loose thread.',
            pyrrhic: 'The case is closed, but the village will not look at you the same way.',
            defeat: 'The trail goes cold, and the culprit sends a cheerful postcard.',
            broken: 'You hang up your magnifying glass for good.',
            death: 'You hang up your magnifying glass for good.',
            forfeit: 'You leave the case to the constable.',
        },
    },
});

export function genreFor(id) {
    if (!Object.hasOwn(GENRES, id)) {
        throw new RangeError(`Unknown genre '${id}'.`);
    }
    return GENRES[id];
}
