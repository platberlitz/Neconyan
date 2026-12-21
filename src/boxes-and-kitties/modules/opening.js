// Narrates the opening scene of a campaign before the first choice.

import { EXPRESSION_GUIDANCE } from '../prompts/narration-format.js';
import { STAGE_PROP_INSTRUCTION } from '../prompts/stage-prop.js';
import { PROP_DESIGN_INSTRUCTION } from '../prop-design.js';
import { lengthPhrase } from '../narrative-policy.js';
import { NATURAL_STOP } from '../prompts/prose-craft.js';
import { narrativeModule } from './narrative.js';

function task(ctx, policy) {
    const full = policy?.personaMode === 'full';
    return [
        'Open the story. Set the scene, show where the player character stands and why they are here.',
        'Let speakers answer the last relevant line or what just happened. Required facts may be carried by narration and one or two characters together, never one clue per head.',
        'Make it vivid and concrete: ground it in the premise, this act and its goal, the setting, the people present and the player character, in the Game Master voice.',
        policy?.custom
            ? `Short paragraphs, ${lengthPhrase(policy)} in total. ${NATURAL_STOP}`
            : `Two or three short paragraphs, about 100 to 180 words. ${NATURAL_STOP}`,
        'Write every line with a tag: @narrate: or @narrate (expression): for story text (never quote the player character speaking inside @narrate:), @say speakerId (expression): for a present character, @aside (expression): for one remark in your own Game Master voice, and @aside speakerId (expression): for an optional quiet aside from a present character (example: @aside npc-bren (worried): Keep your lantern low.).',
        EXPRESSION_GUIDANCE,
        full ? '' : ctx?.writeForPlayer ? 'Player character speech MUST use @say pc (expression): (short lines, colour only).' : 'Do not write spoken dialogue for the player character.',
        STAGE_PROP_INSTRUCTION,
        ctx?.story?.styledObjects === false ? '' : PROP_DESIGN_INSTRUCTION,
    ].filter(Boolean).join('\n');
}

export default narrativeModule({ id: 'opening', maxTokens: 260, task });
