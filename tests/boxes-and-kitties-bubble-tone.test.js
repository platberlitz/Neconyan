import {
    BUBBLE_THEMES,
    BUBBLE_TONES,
    classifyBubbleTone,
    classifyBubbleToneDetail,
    isAutoComicEnabled,
    normalizeAutoComic,
    normalizeBubbleTheme,
} from '../public/scripts/boxes-and-kitties/shared/bubble-tone.js';
import {
    beatsForLines,
    paginateBeats,
} from '../public/scripts/boxes-and-kitties/shared/beats.js';
import {
    UI_FIELDS,
    UI_GROUPS,
    checkUi,
    defaultUi,
    resolveUi,
} from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';

const MOCK_VIEW = {
    gm: { id: 'beau', name: 'Beau', sprite: 'img/boxes-and-kitties/core/gm-beau-neutral.webp' },
    state: {
        character: { name: 'Sir Bartholomew Whiskers the Third of Lantern Harbour' },
        party: [],
        npcs: [{ id: 'guard', name: 'Harbour Guard' }],
    },
};

describe('Boxes & Kitties bubble themes and automatic comic speech cues', () => {
    test('exposes all five selectable bubble themes and Match the line toggle in ui-schema', () => {
        expect(UI_GROUPS).toContain('bubble');
        expect(UI_FIELDS.bubble.theme.values).toEqual([
            'storybook',
            'classic-vn',
            'crisp-pill',
            'comic-manga',
            'parchment',
        ]);
        expect(UI_FIELDS.bubble.autoComic.values).toEqual(['auto', 'on', 'off']);

        const resolvedDefault = resolveUi(defaultUi(), { device: 'desktop' });
        expect(resolvedDefault.bubble.theme).toBe('storybook');
        expect(resolvedDefault.bubble.autoComic).toBe('auto');

        const custom = checkUi({
            preset: 'cinema-dock',
            overrides: {
                bubble: { theme: 'comic-manga', autoComic: 'auto' },
            },
        });
        expect(resolveUi(custom, { device: 'desktop' }).bubble).toEqual({
            theme: 'comic-manga',
            autoComic: 'auto',
        });
    });

    test('enforces locked v5-q4-comic-cues rule: default ON in comic-manga, opt-in elsewhere', () => {
        expect(isAutoComicEnabled({ theme: 'comic-manga', autoComic: 'auto' })).toBe(true);
        for (const theme of BUBBLE_THEMES) {
            if (theme === 'comic-manga') continue;
            expect(isAutoComicEnabled({ theme, autoComic: 'auto' })).toBe(false);
            expect(isAutoComicEnabled({ theme, autoComic: 'on' })).toBe(true);
            expect(isAutoComicEnabled({ theme, autoComic: 'off' })).toBe(false);
        }
        expect(isAutoComicEnabled({ theme: 'comic-manga', autoComic: 'off' })).toBe(false);
        expect(normalizeBubbleTheme('layout')).toBe('storybook');
        expect(normalizeBubbleTheme('unknown-theme')).toBe('storybook');
        expect(normalizeAutoComic(true)).toBe('on');
        expect(normalizeAutoComic(false)).toBe('off');
    });

    test('classifies exclaim, question, whisper, thought, callout, and normal lines accurately', () => {
        expect(BUBBLE_TONES).toEqual(['normal', 'exclaim', 'question', 'whisper', 'thought', 'callout']);

        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Watch the lantern rope!' })).toBe('exclaim');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: '"Drop the crate right now!!"' })).toBe('exclaim');
        expect(classifyBubbleTone({ tag: 'say', role: 'gm', text: 'Incoming squall！' })).toBe('exclaim');

        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Did the ferryman leave the key?' })).toBe('question');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: '«Where did the lantern go?»' })).toBe('question');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Are you serious؟' })).toBe('question');

        const mixed = classifyBubbleToneDetail({ tag: 'say', role: 'npc', text: 'You climbed the bell tower?!' });
        expect(mixed.tone).toBe('question');
        expect(mixed.mixed).toBe(true);

        expect(classifyBubbleTone({ tag: 'aside', role: 'gm', text: 'Two guards pause by the dock.' })).toBe('whisper');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: '(Keep your voice down, he is right above us.)' })).toBe('whisper');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Psst... the side gate is unlocked.' })).toBe('whisper');

        expect(classifyBubbleTone({ tag: 'thought', role: 'player', text: 'The rope looks frayed.' })).toBe('thought');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', expression: 'thinking', text: 'Hmm, the lock might fit.' })).toBe('thought');

        expect(classifyBubbleTone({ tag: 'callout', role: 'gm', text: 'The tide hits the seawall.' })).toBe('callout');
        expect(classifyBubbleTone({ tag: 'say', role: 'gm', text: 'Warning: the lantern oil is leaking across the planks!' })).toBe('callout');

        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Rain settles over the harbour.' })).toBe('normal');
    });

    test('handles kaomojis, URLs, inline code, mid-sentence punctuation, and non-dialogue safely', () => {
        expect(classifyBubbleTone({ tag: 'say', role: 'gm', text: 'Watch out, my lord!! (´• ω •`)ゞ' })).toBe('exclaim');
        expect(classifyBubbleTone({ tag: 'say', role: 'gm', text: 'Did you hear that bell? (o_o)' })).toBe('question');
        expect(classifyBubbleTone({ tag: 'say', role: 'gm', text: 'All quiet on the quay (´• ω •`)ゞ' })).toBe('normal');

        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Check https://example.com/map?dock=3&tide=high for routes.' })).toBe('normal');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'The plaque reads `alert! ?` in brass.' })).toBe('normal');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Whoa! That startled me, anyway the boat is ready.' })).toBe('normal');
        expect(classifyBubbleTone({ tag: 'say', role: 'npc', text: 'Wait? No, it was only a seagull.' })).toBe('normal');

        expect(classifyBubbleTone({ kind: 'report', tag: 'say', role: 'gm', text: 'Critical hit!' })).toBe('normal');
        expect(classifyBubbleTone({ kind: 'rules', tag: 'say', role: 'gm', text: 'Roll under 64!' })).toBe('normal');
        expect(classifyBubbleTone({ tag: 'narrate', role: 'gm', text: 'Thunder cracks above the harbour!' })).toBe('normal');
    });

    test('classifies beats before pagination and preserves tone and exact text across split pages', () => {
        const longExclaim = `${'The bells are ringing across the harbour and the tide gate is jamming fast, '.repeat(6)}hurry!!`;
        const beats = beatsForLines([
            { tag: 'say', speaker: 'guard', text: longExclaim },
            { tag: 'say', speaker: 'pc', text: 'Can we wedge the iron bar before the chain snaps?' },
        ], '', MOCK_VIEW);

        expect(beats[0].tone).toBe('exclaim');
        expect(beats[1].tone).toBe('question');
        expect(beats[1].speakerName).toBe('Sir Bartholomew Whiskers the Third of Lantern Harbour');

        const paged = paginateBeats(beats, { maxChars: 140 });
        expect(paged.length).toBeGreaterThan(2);
        const firstBeatPages = paged.filter(b => b.speakerId === beats[0].speakerId);
        expect(firstBeatPages.length).toBeGreaterThan(1);
        for (const page of firstBeatPages) {
            expect(page.tone).toBe('exclaim');
        }
        expect(firstBeatPages.map(p => p.text).join(' ')).toContain('hurry!!');
    });
});
