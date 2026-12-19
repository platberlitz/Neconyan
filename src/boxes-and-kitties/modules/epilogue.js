// Narrates the end of a campaign and writes its epitaph.

import { EXPRESSION_GUIDANCE } from '../prompts/narration-format.js';
import { narrativeModule } from './narrative.js';

function task(ctx) {
    return [
        'Write the epilogue: how the tale ends, true to the ending in the RULING.',
        ctx.death ? 'The player character is dead. Keep it quiet and respectful; no jokes and no asides.' : '',
        'Two or three short paragraphs, about 100 to 180 words.',
        ctx.death
            ? 'Write every line with a tag: @narrate: or @narrate (expression): for story text (never quote the player character speaking inside @narrate:), @say speakerId (expression): for a present character.'
            : 'Write every line with a tag: @narrate: or @narrate (expression): for story text (never quote the player character speaking inside @narrate:), @say speakerId (expression): for a present character, @aside (expression): for one remark in your own Game Master voice, and @aside speakerId (expression): for an optional quiet aside from a present character (example: @aside npc-bren (pleased): We made it after all.).',
        EXPRESSION_GUIDANCE,
        ctx?.writeForPlayer && !ctx.death ? 'Player character speech MUST use @say pc (expression): (at most two short lines, colour only).' : 'Do not write spoken dialogue for the player character.',
        'Finish with one last line that starts @epitaph: and holds a single short sentence for the record.',
    ].filter(Boolean).join('\n');
}

export default narrativeModule({ id: 'epilogue', maxTokens: 300, task, epilogue: true });
