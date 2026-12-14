import {
    paginateBeats,
    paginateBeatText,
    phoneCharLimitForPreset,
    stageActorsForBeat,
} from '../public/scripts/boxes-and-kitties/shared/beats.js';

describe('Boxes & Kitties beat auto-pagination and stage actor continuity', () => {
    test('returns expected phone char limits across all 9 presets (0 for scrollable Casebook Column)', () => {
        expect(phoneCharLimitForPreset('phantom-stage')).toBe(220);
        expect(phoneCharLimitForPreset('cinema-dock')).toBe(220);
        expect(phoneCharLimitForPreset('standing-stage')).toBe(220);
        expect(phoneCharLimitForPreset('casebook-column')).toBe(0);
        expect(phoneCharLimitForPreset('pantheon-plaque')).toBe(240);
        expect(phoneCharLimitForPreset('classic-adv')).toBe(220);
        expect(phoneCharLimitForPreset('nvl-overlay')).toBe(520);
        expect(phoneCharLimitForPreset('storybook-folio')).toBe(260);
        expect(phoneCharLimitForPreset('tactical-minimal')).toBe(260);
    });

    test('paginates long paragraphs cleanly at sentence and word boundaries without cutting words', () => {
        const longText = [
            'The lantern swings low over the wet flagstones while rain taps against the copper awning.',
            'Three alleys branch away into the fog, each smelling of wet timber, salt water, and toasted chestnuts.',
            'A brass bell chimes once from the watchtower above the wharf, warning latecomers that the harbour chain is rising.',
        ].join(' ');
        const chunks = paginateBeatText(longText, { maxChars: 140 });
        expect(chunks.length).toBeGreaterThanOrEqual(2);
        for (const chunk of chunks) {
            expect(chunk.length).toBeLessThanOrEqual(140);
        }
        expect(chunks.join(' ')).toBe(longText);
    });

    test('paginateBeats stamps pagePart and pageTotal on split beats and leaves short or report beats intact', () => {
        const longBeat = {
            kind: 'line',
            tag: 'narrate',
            role: 'gm',
            speakerName: 'Beau',
            text: 'First sentence of a very long narration block that easily crosses the single-card budget. Second sentence continues with vivid details about the rain-slick cobbles. Third sentence finishes the opening movement with a distant bell.',
        };
        const reportBeat = {
            kind: 'report',
            tag: 'narrate',
            role: 'gm',
            speakerName: 'Battle',
            text: 'A'.repeat(400),
        };
        const out = paginateBeats([longBeat, reportBeat], { maxChars: 110 });
        const split = out.filter((b) => b.kind === 'line');
        expect(split.length).toBeGreaterThanOrEqual(2);
        expect(split[0].pagePart).toBe(1);
        expect(split[0].pageTotal).toBe(split.length);
        expect(split[split.length - 1].pagePart).toBe(split.length);
        const keptReport = out.find((b) => b.kind === 'report');
        expect(keptReport.text.length).toBe(400);
        expect(keptReport.pagePart).toBeUndefined();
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
        expect(npcTurn.nextOther).toMatchObject({ name: 'Rook', portraitUrl: npcUrl });

        const choices = stageActorsForBeat(null, { gm, previousOther: npcTurn.nextOther, pageKind: 'choices' });
        expect(choices.primary).toMatchObject({ role: 'gm', state: 'dimmed' });
        expect(choices.secondary).toMatchObject({ name: 'Rook', state: 'dimmed' });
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
