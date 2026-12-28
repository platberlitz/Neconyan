import { splitToFit } from '../public/scripts/boxes-and-kitties/components/page-fit.js';
import { stageActorsForBeat } from '../public/scripts/boxes-and-kitties/shared/beats.js';
import { bareSpeech, quoteSpeech } from '../public/scripts/boxes-and-kitties/components/bubble.js';
import { unmark } from '../public/scripts/boxes-and-kitties/shared/narration-format.js';

describe('Boxes & Kitties beat auto-pagination and stage actor continuity', () => {
    const upTo = limit => part => part.length <= limit;
    const words = parts => parts.map(part => part.text).join(' ');

    test('splits a long text at sentence ends, and every word appears once and in order', () => {
        const text = [
            'The lantern swings low over the wet flagstones while rain taps against the copper awning.',
            'Three alleys branch away into the fog, each smelling of wet timber, salt water, and toasted chestnuts.',
            'A brass bell chimes once from the watchtower above the wharf, warning latecomers that the harbour chain is rising.',
        ].join(' ');
        const parts = splitToFit(text, upTo(140));
        expect(parts).toHaveLength(3);
        for (const part of parts) {
            expect(part.text.length).toBeLessThanOrEqual(140);
            expect(part.text.endsWith('.')).toBe(true);
            expect(text.slice(part.from).trim().startsWith(part.text)).toBe(true);
        }
        expect(words(parts)).toBe(text);
        expect(splitToFit(text, () => true)).toEqual([{ from: 0, text }]);
    });

    test('splits a very long sentence at a comma, then at a space, and only then inside a word', () => {
        const commas = 'She counted the lamps along the quay, the ropes coiled beneath them, the gulls asleep on the rail and the boats beyond.';
        expect(splitToFit(commas, upTo(70))[0].text).toBe('She counted the lamps along the quay, the ropes coiled beneath them,');
        const spaces = 'one two three four five six seven eight nine ten';
        const parts = splitToFit(spaces, upTo(14));
        expect(parts[0].text).toBe('one two three');
        expect(words(parts)).toBe(spaces);
        expect(splitToFit('a'.repeat(25), upTo(10)).map(part => part.text).join('')).toBe('a'.repeat(25));
        expect(splitToFit('no room at all', () => false).map(part => part.text).join('')).toBe('noroomatall');
    });

    test('does not end a page after a title such as Mr.', () => {
        expect(splitToFit('We asked for Mr. Pell at the desk by the door.', upTo(20))[0].text).not.toMatch(/Mr\.$/);
    });

    test('moves words onto a short final sentence without dropping punctuation', () => {
        const text = 'The rain rattled on the tiles, but he kept counting. “Wait!”';
        const parts = splitToFit(text, upTo(53));
        expect(parts).toHaveLength(2);
        expect(words(parts)).toBe(text);
        expect(parts[1].text.length).toBeGreaterThan(15);
        expect(parts.every(part => part.text.length <= 53)).toBe(true);
    });

    test('uses one set of quotes for speech and keeps dialogue mixed with actions readable', () => {
        expect(bareSpeech('"Close the case."')).toBe('Close the case.');
        expect(bareSpeech('closes the case."')).toBe('closes the case.');
        expect(bareSpeech('"Yes," she said, "now."')).toBe('"Yes," she said, "now."');
        expect(quoteSpeech('“"Close the case."”')).toBe('‘Close the case.’');
        expect(quoteSpeech(unmark('*Folds arms* "There is nobody here."'))).toBe('Folds arms "There is nobody here."');
    });

    test('takes the marks off emphasis and leaves other asterisks alone', () => {
        expect(unmark('She *really. Truly* meant **it**.')).toBe('She really. Truly meant it.');
        expect(unmark('5*3 and 2 * 4 * 6')).toBe('5*3 and 2 * 4 * 6');
        expect(unmark('Footnote*')).toBe('Footnote*');
    });

    test('keeps GM sprite visible and softly dimmed during narration, brightening on GM speech and aside beats', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const npcUrl = '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true, expression: 'neutral' };

        const narration = stageActorsForBeat(
            { role: 'gm', tag: 'narrate', text: 'Rain settles on the quay.' },
            { gm },
        );
        expect(narration.primary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'dimmed' });

        const gmSpeech = stageActorsForBeat(
            { role: 'gm', tag: 'say', text: 'Mind the loose board.' },
            { gm },
        );
        expect(gmSpeech.primary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'active' });

        const gmAside = stageActorsForBeat(
            { role: 'gm', tag: 'aside', text: 'You hear a soft purr.' },
            { gm },
        );
        expect(gmAside.primary).toMatchObject({ role: 'gm', state: 'active' });

        const npcTurn = stageActorsForBeat(
            { role: 'npc', tag: 'say', speakerId: 'npc-1', speakerName: 'Rook', portraitUrl: npcUrl, isCatArt: false },
            { gm },
        );
        expect(npcTurn.primary).toMatchObject({ role: 'npc', name: 'Rook', portraitUrl: npcUrl, state: 'active' });
        expect(npcTurn.secondary).toMatchObject({ role: 'gm', portraitUrl: gmUrl, state: 'dimmed' });
        expect(npcTurn.speakerId).toBe('npc-1');
        expect(npcTurn.primary.actorId).toBe('npc-1');

        const choices = stageActorsForBeat(null, { gm, pageKind: 'choices' });
        expect(choices.speakerId).toBeNull();
        expect(choices.primary).toMatchObject({ role: 'gm', state: 'dimmed' });
        expect(choices.secondary).toBeNull();
    });

    test('respects Kittyless mode by hiding cat-art sprites while preserving non-cat portraits', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const npcUrl = '/api/boxes-and-kitties/campaigns/abcdefghijklmnopqrst/portrait';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true };
        const npc = { role: 'npc', tag: 'say', speakerId: 'npc-1', speakerName: 'Rook', portraitUrl: npcUrl, isCatArt: false };
        const res = stageActorsForBeat(npc, { gm, kittyless: true });
        expect(res.primary).toMatchObject({ name: 'Rook', state: 'active' });
        expect(res.secondary).toBeNull();
    });

    test('never promotes the GM as primary actor on a player beat without persona art', () => {
        const gmUrl = '/img/boxes-and-kitties/core/gm-neutral.webp';
        const gm = { name: 'Beau', portraitUrl: gmUrl, isCatArt: true };
        const pcBeat = { role: 'player', tag: 'player', speakerId: 'pc', speakerName: 'Lady Sera', portraitUrl: '', text: 'Wait here.' };
        const res = stageActorsForBeat(pcBeat, { gm, persona: null, personaMode: 'auto' });
        expect(res.primary).toBeNull();
        expect(res.secondary).toMatchObject({ role: 'gm', state: 'dimmed' });
    });

    test('resolves NPC asides under the NPC with an Aside badge while keeping empty asides as GM', async () => {
        const { beatsForLines } = await import('../public/scripts/boxes-and-kitties/shared/beats.js');
        const view = {
            gm: { displayName: 'Beau', portrait: 'img/boxes-and-kitties/gm-beau-neutral.webp' },
            state: {
                sheet: { name: 'Pip' },
                npcs: [{ id: 'ada', name: 'Ada Marsh', role: 'harbourmaster', sprite: 'img/boxes-and-kitties/ada.webp' }],
                party: [],
            },
        };
        const beats = beatsForLines([
            { tag: 'aside', text: 'Keep your eyes peeled.' },
            { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She hid the spare key.' },
        ], '', view);
        expect(beats[0]).toMatchObject({ role: 'gm', speakerName: 'Beau', tag: 'aside', badge: '' });
        expect(beats[1]).toMatchObject({ role: 'npc', speakerId: 'ada', speakerName: 'Ada Marsh', tag: 'aside', expression: 'smug', badge: 'Aside', badgeTone: 'aside' });
    });
});
