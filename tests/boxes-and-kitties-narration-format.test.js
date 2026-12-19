import { describe, expect, it } from '@jest/globals';

import {
    cutAtSentence,
    EXPRESSIONS,
    parseNarration,
    plainNarration,
    renderLines,
    stripReasoning,
} from '../src/boxes-and-kitties/prompts/narration-format.js';

const SPEAKERS = { 'npc-mira': { alive: true }, 'npc-hob': { alive: false }, 'gm-avatar': { alive: true } };

describe('parseNarration', () => {
    it('parses the worked example into typed lines', () => {
        const text = [
            '@narrate: The lock gives with a click that sounds far too loud. Then the floor gives as well.',
            '@say npc-mira (shocked): "Rope! Take the rope!"',
            '@narrate: You catch it one-handed. Your lantern does not make the trip.',
            '@aside: I did mention the floor, my lord. Twice. (;´∀`)',
        ].join('\n');
        const parsed = parseNarration(text, { speakers: SPEAKERS });
        expect(parsed.ok).toBe(true);
        expect(parsed.flags).toEqual([]);
        expect(parsed.lines).toEqual([
            { tag: 'narrate', text: 'The lock gives with a click that sounds far too loud. Then the floor gives as well.' },
            { tag: 'say', speaker: 'npc-mira', expression: 'shocked', text: '"Rope! Take the rope!"' },
            { tag: 'narrate', text: 'You catch it one-handed. Your lantern does not make the trip.' },
            { tag: 'aside', text: 'I did mention the floor, my lord. Twice. (;´∀`)' },
        ]);
        expect(renderLines(parsed.lines)).toBe(text);
    });

    it('joins untagged lines to the previous line and starts with narration', () => {
        const parsed = parseNarration('The door creaks.\nIt keeps creaking.\n@say npc-mira: Quiet.\nShe means it.', { speakers: SPEAKERS });
        expect(parsed.lines).toEqual([
            { tag: 'narrate', text: 'The door creaks. It keeps creaking.' },
            { tag: 'say', speaker: 'npc-mira', expression: 'neutral', text: 'Quiet. She means it.' },
        ]);
    });

    it('drops unknown and dead speakers cleanly instead of converting them into GM narration, while unknown tags fall back', () => {
        const parsed = parseNarration('@shout: Run!\n@say npc-nobody (grim): Hello.\n@say npc-hob (pleased): I live.', { speakers: SPEAKERS });
        expect(parsed.lines).toEqual([{ tag: 'narrate', text: 'Run!' }]);
        expect(parsed.flags).toEqual(expect.arrayContaining(['unknown-tag', 'unknown-speaker', 'dead-speaker']));
    });

    it('parses @player, @pc, and persona name aliases cleanly without misattributing to narration', () => {
        const aliases = { player: 'pc', you: 'pc', 'lady sera': 'pc', 'lady-sera': 'pc', sera: 'pc' };
        const speakers = { ...SPEAKERS, pc: { alive: true } };
        const names = { 'npc-mira': 'Mira', pc: 'Lady Sera' };
        const raw = [
            '@narrate: Rain rattles the shutters.',
            '@player (pleased): "Keep the lantern high."',
            '@say Lady Sera (grim): "Stay close."',
        ].join('\n');
        const allowed = parseNarration(raw, { speakers, names, aliases, writeForPlayer: true });
        expect(allowed.ok).toBe(true);
        expect(allowed.lines).toEqual([
            { tag: 'narrate', text: 'Rain rattles the shutters.' },
            { tag: 'player', speaker: 'pc', expression: 'pleased', text: '"Keep the lantern high."' },
            { tag: 'player', speaker: 'pc', expression: 'grim', text: '"Stay close."' },
        ]);
        expect(renderLines(allowed.lines)).toContain('@say pc (pleased): "Keep the lantern high."');
        const disallowed = parseNarration(raw, { speakers, names, aliases, writeForPlayer: false });
        expect(disallowed.lines).toEqual([{ tag: 'narrate', text: 'Rain rattles the shutters.' }]);
        expect(disallowed.flags).toContain('pc-say');
    });

    it('removes lines spoken for the player character', () => {
        const parsed = parseNarration('@narrate: The rope holds.\n@say pc: I am the best.', { speakers: SPEAKERS });
        expect(parsed.lines).toEqual([{ tag: 'narrate', text: 'The rope holds.' }]);
        expect(parsed.flags).toContain('pc-say');
    });

    it('maps common expression aliases and falls back to neutral for unknown expressions', () => {
        const aliased = parseNarration([
            '@narrate (curious): Shadows lengthen.',
            '@say npc-mira (furious): No.',
            '@say npc-mira (nervous): Wait.',
            '@say npc-mira (determined): Move.',
            '@say npc-mira (soft): There.',
            '@say npc-mira (xylophone): Huh.',
            '@aside (anxious): Watch your step.',
        ].join('\n'), { speakers: SPEAKERS });
        expect(aliased.lines[0].expression).toBe('thinking');
        expect(aliased.lines[1].expression).toBe('grim');
        expect(aliased.lines[2].expression).toBe('worried');
        expect(aliased.lines[3].expression).toBe('grim');
        expect(aliased.lines[4].expression).toBe('pleased');
        expect(aliased.lines[5].expression).toBe('neutral');
        expect(aliased.lines[6]).toEqual({ tag: 'aside', expression: 'worried', text: 'Watch your step.' });
        expect(EXPRESSIONS).toHaveLength(12);
    });

    it('keeps every aside by default, honours an explicit aside limit and drops kaomoji outside asides', () => {
        const parsed = parseNarration('@narrate: You step in (・_・;) quietly.\n@aside: One.\n@aside: Two.', { speakers: SPEAKERS });
        expect(parsed.lines).toEqual([
            { tag: 'narrate', text: 'You step in quietly.' },
            { tag: 'aside', text: 'One.' },
            { tag: 'aside', text: 'Two.' },
        ]);
        expect(parsed.flags).toContain('kaomoji');
        expect(parsed.flags).not.toContain('aside-over-limit');
        const limited = parseNarration('@narrate: You step in.\n@aside: One.\n@aside: Two.', { speakers: SPEAKERS, asidesPerTurn: 1 });
        expect(limited.lines.filter(line => line.tag === 'aside')).toHaveLength(1);
        expect(limited.flags).toContain('aside-over-limit');
        const none = parseNarration('@narrate: Fine.\n@aside: Oh dear (・_・;)', { kaomoji: 'none' });
        expect(none.lines[1].text).toBe('Oh dear');
    });

    it('strips leaked reasoning', () => {
        const parsed = parseNarration('<think>The user wants a twist.</think>\n@narrate: The bell rings.');
        expect(parsed.lines).toEqual([{ tag: 'narrate', text: 'The bell rings.' }]);
        expect(parsed.flags).toContain('reasoning');
        expect(stripReasoning('Okay, the user wants narration.\n@narrate: Rain.')).toBe('@narrate: Rain.');
        expect(stripReasoning('<think>never closed')).toBe('');
    });

    it('cuts a list of choices and the closing question', () => {
        const parsed = parseNarration('@narrate: The hall is dark. What do you do?\n1. Light a match\n2. Wait\n3. Run');
        expect(parsed.lines).toEqual([{ tag: 'narrate', text: 'The hall is dark.' }]);
        expect(parsed.flags).toEqual(expect.arrayContaining(['choice-list', 'what-next']));
    });

    it('removes sentences that state the numbers', () => {
        const parsed = parseNarration('@narrate: You rolled a 71 against 45. The pick snaps in the lock.');
        expect(parsed.lines).toEqual([{ tag: 'narrate', text: 'The pick snaps in the lock.' }]);
        expect(parsed.flags).toContain('numbers');
    });

    it('cuts an overlong reply at the last complete sentence', () => {
        const sentence = 'The water climbs another stair. ';
        const parsed = parseNarration(`@narrate: ${sentence.repeat(10)}`, { maxChars: 100 });
        expect(parsed.flags).toContain('too-long');
        expect(parsed.chars).toBeLessThanOrEqual(125);
        expect(parsed.lines[0].text.endsWith('.')).toBe(true);
        expect(cutAtSentence('One. Two three four', 10)).toBe('One.');
    });

    it('fails when nothing narrates', () => {
        expect(parseNarration('').ok).toBe(false);
        expect(parseNarration('@aside: Only an aside.').ok).toBe(false);
        expect(parseNarration('@say pc: Me.').ok).toBe(false);
    });

    it('reads the epitaph only in epilogues', () => {
        const text = '@narrate: The lantern goes out.\n@epitaph: Here lies Pip, who checked the floor.';
        expect(parseNarration(text, { epilogue: true }).epitaph).toBe('Here lies Pip, who checked the floor.');
        const stray = parseNarration(text);
        expect(stray.epitaph).toBeNull();
        expect(stray.flags).toContain('stray-epitaph');
        expect(parseNarration(`@narrate: End.\n@epitaph: ${'x'.repeat(300)}`, { epilogue: true }).epitaph).toHaveLength(120);
    });

    it('splits blank-line paragraphs into separate narration beats and splits untagged speaker prose', () => {
        const text = [
            'The bell swings once in the mist.',
            '',
            'Mira: "Hold the lantern higher."',
            '',
            'Mira says, "Something moved by the pilings."',
        ].join('\n');
        const parsed = parseNarration(text, { speakers: SPEAKERS, names: { 'npc-mira': 'Mira' } });
        expect(parsed.ok).toBe(true);
        expect(parsed.lines).toEqual([
            { tag: 'narrate', text: 'The bell swings once in the mist.' },
            { tag: 'say', speaker: 'npc-mira', expression: 'neutral', text: 'Hold the lantern higher.' },
            { tag: 'say', speaker: 'npc-mira', expression: 'neutral', text: 'Something moved by the pilings.' },
        ]);
    });
    it('parses @say pc into player lines only when writeForPlayer is on, keeping every line whole and dropping echoes', () => {
        const text = [
            '@narrate: Rain rattles against the shutters.',
            '@say pc (thinking): "Hold the lantern higher."',
            '@say pc (pleased): "Not a step further."',
            '@say pc (grim): "Third line stays too."',
        ].join('\n');
        const off = parseNarration(text, { speakers: SPEAKERS, writeForPlayer: false });
        expect(off.lines.every(line => line.tag !== 'player')).toBe(true);
        const on = parseNarration(text, { speakers: SPEAKERS, writeForPlayer: true });
        expect(on.ok).toBe(true);
        expect(on.lines.filter(line => line.tag === 'player')).toEqual([
            { tag: 'player', speaker: 'pc', expression: 'thinking', text: '"Hold the lantern higher."' },
            { tag: 'player', speaker: 'pc', expression: 'pleased', text: '"Not a step further."' },
            { tag: 'player', speaker: 'pc', expression: 'grim', text: '"Third line stays too."' },
        ]);
        expect(on.flags).not.toContain('pc-over-limit');
        const limited = parseNarration(text, { speakers: SPEAKERS, writeForPlayer: true, playerLinesPerTurn: 2 });
        expect(limited.lines.filter(line => line.tag === 'player')).toHaveLength(2);
        expect(limited.flags).toContain('pc-over-limit');

        const echoed = parseNarration(
            '@narrate: The door creaks.\n@say pc: "Hold the boat!"\n@say pc (worried): "Watch the pier."',
            { speakers: SPEAKERS, writeForPlayer: true, spoken: 'Hold the boat!' },
        );
        expect(echoed.flags).toContain('pc-echo');
        expect(echoed.lines.filter(line => line.tag === 'player')).toEqual([
            { tag: 'player', speaker: 'pc', expression: 'worried', text: '"Watch the pier."' },
        ]);

        const clipped = parseNarration(
            `@narrate: Fog rolls in.\n@say pc: "${'word '.repeat(60)}"`,
            { speakers: SPEAKERS, writeForPlayer: true },
        );
        const pcLine = clipped.lines.find(line => line.tag === 'player');
        expect(pcLine.text).toBe(`"${'word '.repeat(60)}"`);
        expect(pcLine.text.length).toBeGreaterThan(200);
    });

    it('parses NPC asides with speaker + expression, reversed form, separate GM/NPC caps, dead/unknown/pc guards, and round-trips cleanly', () => {
        const text = [
            '@narrate: Rain rattles the brass lantern over the pier.',
            '@aside: Bold choice, checking the latch in a gale.',
            '@aside npc-mira (smug): Nobody remembers the cellar bolt.',
            '@aside (worried) Mira: Second character aside stays.',
            '@aside ghost (grim): Unknown speaker demotes to narrate.',
            '@aside npc-hob (grim): Dead speaker drops.',
            '@aside pc (wry): Player aside only when writeForPlayer is on.',
        ].join('\n');
        const parsed = parseNarration(text, {
            speakers: SPEAKERS,
            names: { 'npc-mira': 'Mira Holt', 'npc-hob': 'Old Sal' },
            aliases: { holt: 'npc-mira' },
            writeForPlayer: false,
        });
        expect(parsed.ok).toBe(true);
        expect(parsed.flags).toContain('aside-unknown-speaker');
        expect(parsed.flags).toContain('dead-speaker');
        expect(parsed.flags).not.toContain('aside-over-limit');
        expect(parsed.lines).toEqual([
            { tag: 'narrate', text: 'Rain rattles the brass lantern over the pier.' },
            { tag: 'aside', text: 'Bold choice, checking the latch in a gale.' },
            { tag: 'aside', speaker: 'npc-mira', expression: 'smug', text: 'Nobody remembers the cellar bolt.' },
            { tag: 'aside', speaker: 'npc-mira', expression: 'worried', text: 'Second character aside stays.' },
            { tag: 'narrate', text: 'Unknown speaker demotes to narrate.' },
        ]);

        // Reversed head `@aside (expr) Name:` resolves by display name / first word / alias
        const reversed = parseNarration('@narrate: The gate clicks.\n@aside (worried) Holt: Keep your voice down.', {
            speakers: SPEAKERS,
            names: { 'npc-mira': 'Mira Holt' },
            aliases: { holt: 'npc-mira' },
        });
        expect(reversed.lines[1]).toEqual({ tag: 'aside', speaker: 'npc-mira', expression: 'worried', text: 'Keep your voice down.' });

        // Round-trip renderLines preserves speaker & expression on NPC asides
        expect(renderLines(reversed.lines)).toBe('@narrate: The gate clicks.\n@aside npc-mira (worried): Keep your voice down.');

        // PC aside allowed when writeForPlayer is true
        const pcAside = parseNarration('@narrate: Fog coils.\n@aside pc (smug): Never a quiet dock.', {
            speakers: SPEAKERS,
            writeForPlayer: true,
        });
        expect(pcAside.lines[1]).toEqual({ tag: 'aside', speaker: 'pc', expression: 'smug', text: 'Never a quiet dock.' });
    });
});

describe('plainNarration', () => {
    it('names speakers and brackets asides', () => {
        const lines = [
            { tag: 'narrate', text: 'Rain.' },
            { tag: 'say', speaker: 'npc-mira', expression: 'grim', text: 'Inside.' },
            { tag: 'player', speaker: 'pc', expression: 'wry', text: 'Right behind you.' },
            { tag: 'aside', text: 'I brought an umbrella.' },
            { tag: 'aside', speaker: 'npc-mira', expression: 'smug', text: 'It leaks.' },
        ];
        expect(plainNarration(lines, { 'npc-mira': 'Mira', pc: 'Pip' })).toBe('Rain.\n\nMira: Inside.\n\nPip: Right behind you.\n\n(I brought an umbrella.)\n\nMira: (It leaks.)');
    });
});
