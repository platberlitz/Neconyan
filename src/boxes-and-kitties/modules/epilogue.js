// Narrates the end of a campaign and writes its epitaph.

import { narrativeModule } from './narrative.js';

function task(ctx) {
    return [
        'Write the epilogue: how the tale ends, true to the ending in the RULING.',
        ctx.death ? 'The player character is dead. Keep it quiet and respectful; no jokes and no asides.' : '',
        'Two or three short paragraphs, about 100 to 180 words.',
        'Write every line with a tag: @narrate: for story text, @say speakerId (expression): for a present character, @aside: for one remark in your own voice.',
        ctx?.writeForPlayer && !ctx.death ? 'You may also add at most two short lines as @say pc (expression): for the player character (colour only).' : '',
        'Finish with one last line that starts @epitaph: and holds a single short sentence for the record.',
    ].filter(Boolean).join('\n');
}

export default narrativeModule({ id: 'epilogue', maxTokens: 300, task, epilogue: true });
