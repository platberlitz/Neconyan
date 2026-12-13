import { describe, expect, test } from '@jest/globals';
import { endingClassLabel, tierDisplayLabel } from '../public/scripts/boxes-and-kitties/shared/hall-labels.js';
import { beatsForTurn, stageActorsForBeat } from '../public/scripts/boxes-and-kitties/shared/beats.js';

describe('Boxes & Kitties Wave 2 UI helpers', () => {
    test('tierDisplayLabel formats Ironcat continuation transparently', () => {
        expect(tierDisplayLabel('ironcat', { continuedFromSave: false })).toBe('Ironcat');
        expect(tierDisplayLabel('ironcat', { continuedFromSave: true })).toBe('Ironcat · Continued from save');
        expect(tierDisplayLabel('ironcat', { kittyless: true, continuedFromSave: true })).toBe('Ironman · Continued from save');
        expect(tierDisplayLabel('feral', { continuedFromSave: true })).toBe('Feral');
        expect(endingClassLabel('continued')).toBe('Continued from save');
    });

    test('stageActorsForBeat resolves invited library cast portraits and caps stage at 2 standing figures', () => {
        const members = Array.from({ length: 24 }, (_, idx) => ({
            id: `c-${String(idx + 1).padStart(20, '0')}`,
            name: `Library Guest ${idx + 1}`,
            role: idx === 0 ? 'starter' : 'guest',
            portraitUrl: `/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/cast/c-${String(idx + 1).padStart(20, '0')}/portrait`,
        }));
        const view = {
            id: 'aaaaaaaaaaaaaaaaaaaa',
            frozen: { gm: { id: 'beau', name: 'Beau' } },
            state: { cast: [], npcs: [] },
            invitedCast: { count: members.length, members },
        };
        const beats = beatsForTurn({
            n: 2,
            lines: [
                { tag: 'say', speaker: members[5].id, text: 'I found the lantern chronicle.' },
            ],
        }, view);
        const sayBeat = beats.find(entry => entry.tag === 'say');
        expect(sayBeat).toBeTruthy();
        expect(sayBeat.speakerName).toBe('Library Guest 6');
        expect(sayBeat.portraitUrl).toBe(members[5].portraitUrl);

        const actors = stageActorsForBeat(sayBeat, {
            gm: { name: 'Beau', spriteUrl: 'assets/boxes-and-kitties/gm/beau/neutral.webp' },
            previousOther: { name: 'Library Guest 1', portraitUrl: members[0].portraitUrl },
        });
        const standing = [actors.primary, actors.secondary].filter(Boolean);
        expect(standing.length).toBeLessThanOrEqual(2);
        expect(actors.primary.name).toBe('Library Guest 6');
        expect(actors.primary.portraitUrl).toBe(members[5].portraitUrl);
    });
});
