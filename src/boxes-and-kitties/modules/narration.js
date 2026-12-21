// Narrates one resolved turn in the Game Master's voice (plan 9.3, 9.5).

import { EXPRESSION_GUIDANCE } from '../prompts/narration-format.js';
import { STAGE_PROP_INSTRUCTION } from '../prompts/stage-prop.js';
import { PROP_DESIGN_INSTRUCTION } from '../prop-design.js';
import { lengthPhrase } from '../narrative-policy.js';
import { NATURAL_STOP } from '../prompts/prose-craft.js';
import { narrativeModule } from './narrative.js';

const FORMAT = [
    'Write every line with a tag:',
    '@narrate: or @narrate (expression): story text in the second person (never quote the player character speaking inside @narrate:)',
    '@say speakerId (expression): a line spoken by someone in the PRESENT list (or @say pc for the player character only when permitted below)',
    '@aside: or @aside (expression): one short remark in your own Game Master voice, used sparingly',
    '@aside speakerId (expression): an optional brief mutter, whisper, or aside from someone in the PRESENT list (sparingly)',
    EXPRESSION_GUIDANCE,
    'Example:',
    '@narrate (thinking): The lock gives with a click that sounds far too loud. Then the floor gives as well.',
    '@say npc-bren (shocked): "Rope! Take the rope!"',
    '@aside npc-bren (worried): That timber was rotten before we touched it.',
    '@narrate (wince): You catch it one-handed. Your lantern does not make the trip.',
].join('\n');

function task(ctx, policy) {
    const lines = [
        'Narrate this turn: what the player character did as chosen, then the concrete result the RULING states.',
        'Show every MUST SHOW item and ruling consequence plainly as events happening on the page; do not copy rule labels verbatim.',
        'Let speakers answer the last relevant line or what just happened. MUST SHOW facts may be carried by narration and one or two characters together, never one clue per head.',
        'Make it vivid and concrete: ground it in this act and its beats, the scene, the people present and the player character, in the Game Master voice.',
        policy?.custom
            ? `Short paragraphs, ${lengthPhrase(policy)} in total. ${NATURAL_STOP}`
            : `Two to four short paragraphs, about 120 to 200 words. ${NATURAL_STOP}`,
        FORMAT,
        'Return only those tagged lines with no markdown code fences or introductory preamble.',
        ctx?.writeForPlayer && policy?.personaMode !== 'full' ? '@say pc (expression): an optional short spoken line or brief reaction for the player character (sparingly, colour only, never choosing or attempting an action)' : '',
        STAGE_PROP_INSTRUCTION,
        ctx?.story?.styledObjects === false ? '' : PROP_DESIGN_INSTRUCTION,
    ].filter(Boolean);
    if (ctx.callout) lines.splice(1, 0, 'A <gm_callout> is active: call out the player\'s impossible or rule-breaking attempt directly in-character, do not grant it, and depict every consequence in MUST SHOW.');
    if (ctx.critical) lines.splice(1, 0, 'This is a critical failure. Make it a disaster on the page.');
    if (ctx.death) lines.splice(1, 0, 'The player character dies in this scene. Show it plainly; nobody comes to save them.');
    return lines.join('\n');
}

export default narrativeModule({ id: 'narration', maxTokens: 260, task });
