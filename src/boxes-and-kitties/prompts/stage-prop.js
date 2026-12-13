// Concise narrator guidance for optional in-world stage objects (plan §2.4).
// Pure string builder so opening and turn narration share the exact syntax.

export const STAGE_PROP_INSTRUCTION = [
    'Optional stage object (only when the scene genuinely shows a sign, poster, letter, flyer, terminal readout, or clue; never required, at most one):',
    'Add one final trailing line: @prop <kind> <skin>: <title> | <line 1> | <line 2>',
    'Allowed kinds: poster, letter, flyer, terminal, clue. Allowed skins: paper, ink, signal.',
    'Keep the title under 64 characters and 1 to 4 short lines under 160 characters each. Plain text or simple <strong>, <em>, <code>, <br> only; no links or attributes.',
].join('\n');
