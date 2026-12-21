// Standard prose craft and Grounded Prose Rules for Boxes & Kitties.
// Placed strictly below the immutable hashed Hard Rules Core (L0), and reconciled
// with Boxes & Kitties' tagged VN beat format, settled # RULING authority,
// narrationPerson, and writeForPlayer setting.

import { promptRoomFor } from '../budget.js';
import { normaliseProseSettings, PROSE_DEFAULTS } from './banned-names.js';

// The smallest prompt the compiler aims for. A context window too small for
// even this plus the output reserve is reported as context_too_small by the
// step runner instead of being trimmed silently.
export const SMALL_CONTEXT_BUDGET = 4150;

/**
 * Resolves the prompt input budget and automatic prose tiers from the model's
 * context window, orchestration profile, and prose settings. The input budget
 * is whatever the context window leaves once the output reserve
 * (BK_OUTPUT_FLOOR, 16,384, or the connection's higher limit) is kept free.
 */
export function resolveProsePlan({ limits = null, prose: proseInput = PROSE_DEFAULTS, orchestration = 'swift' } = {}) {
    const prose = normaliseProseSettings(proseInput);
    const contextTokens = Number(limits?.context);
    const inputBudget = Math.max(SMALL_CONTEXT_BUDGET, promptRoomFor(limits));
    let tierBand = 'small';
    if (Number.isFinite(contextTokens) && contextTokens >= 65536) {
        tierBand = 'large';
    } else if (Number.isFinite(contextTokens) && contextTokens >= 32768) {
        tierBand = 'medium';
    }

    let styleTier = 'off';
    if (prose.directorStyle !== 'minimal') {
        if (prose.styleBudget === 'compact' || prose.styleBudget === 'full') {
            styleTier = prose.styleBudget;
        } else {
            styleTier = tierBand === 'small' ? 'compact' : 'full';
        }
    }

    let groundedOn = false;
    if (prose.groundedRules === 'on') groundedOn = true;
    else if (prose.groundedRules === 'off') groundedOn = false;
    else if (tierBand === 'large') groundedOn = true;
    else if (tierBand === 'medium') groundedOn = orchestration === 'careful';

    return { prose, inputBudget, tierBand, styleTier, groundedOn, groundedInline: prose.groundedInline === true };
}

// Turn endings follow the bundled Director preset's main prompt (Turn End):
// the scene stops where it lands, and the choice cards ask.
export const TURN_END_LINE = 'End where the moment naturally lands: a remark, an action, a reaction, a consequence, a discovery, a silence, or unresolved tension. A question or new complication is optional; a character asks one only when they genuinely want the answer.';
export const TURN_STOP_LINE = 'Stop before any decision or reaction reserved for the player and leave it open inside the fiction. The choice cards carry the next decision, so the story never recaps, lists options, prompts the player to act, or has everyone pause and turn to them.';
export const NATURAL_STOP = 'Stop where the scene naturally lands, before the player\'s next decision. The choice cards ask for that decision, so the story itself never does.';

function personLine(voice) {
    return voice?.narrationPerson === 'third'
        ? 'Narrate in the third person, grounded in what is present and observable.'
        : 'Narrate in the second person ("you"), grounded in what is present and observable.';
}

function agencyLine(writeForPlayer, personaMode) {
    if (personaMode === 'full') {
        return 'Write the player character as a co-protagonist: their speech MUST use @say pc (expression):, and their actions and brief, grounded inner reactions tied to what just happened go in @narrate:. Do not invent strong feelings (shame, self-loathing, longing, desire, fear, etc.) unless the persona text or the player\'s own action or line suggests them for this moment, and keep them brief. NEVER quote the player character speaking inside @narrate:, and never invent a roll, a success, a cost or a new attempt for them, decide their next consequential action, or contradict what they chose or spoke.';
    }
    return writeForPlayer
        ? 'Player character speech MUST use @say pc (expression): (brief lines, colour only); NEVER quote the player character speaking inside @narrate: or attribute their words to the Game Master, and never decide their actions, invent new attempts, or contradict what they chose or spoke.'
        : 'Leave the player character\'s dialogue, decisions, unchosen actions, and inner monologue to the player; NEVER quote the player character speaking inside @narrate: or attribute their words to the Game Master, and narrate only what they chose and how the scene answers it.';
}

/**
 * Standard prose craft block (compact or full).
 * Always stays subordinate to the settled # RULING and Rules of the table.
 */
export function proseCraftBlock({ tier = 'compact', voice = null, writeForPlayer = false, personaMode = null } = {}) {
    if (tier === 'off') return '';

    if (tier === 'compact') {
        return [
            '# Prose craft',
            `- ${personLine(voice)} Write every beat using the requested tags (@narrate:, @say speakerId (expression):, @aside:, @aside speakerId (expression):, @epitaph:).`,
            '- The settled RULING or battle outcome is absolute fact. Show its exact result and costs on the page without softening failures, undoing harm, or inventing rolls.',
            `- ${agencyLine(writeForPlayer, personaMode)}`,
            '- Start at the exact endpoint of the previous beat. Carry prior events forward through consequences rather than recapping.',
            '- Apply prose guidance to narration by default, preserving character-specific dialogue.',
            '- Run NPCs independently with their own motives, limits, knowledge, and distinct speech rhythms. Answer what just happened through natural spoken exchanges (about 1 to 3 speakers in an ordinary turn): unequal lengths, contractions, fragments, indirect answers, interruptions, brief silence, or action where it fits each speaker, keeping formal voices intact. Use persona and card tics, catchphrases and puns contextually and sparingly, matched to the scene tone, never in every line (excluding the Game Master\'s own house voice).',
            '- Respond to the meaning and social effect of each line. Characters live inside their world and speak to each other and to the situation, never to an audience or a game. Avoid sitcom-style dialogue and dialogue beats.',
            '- Write concrete cause and effect with literal body movement, active setting details, and clear sensory cues. No editorial moralising; brief in-character banter and sharp exchanges are welcome when they fit the voices and moment.',
            `- ${TURN_END_LINE}`,
            `- ${TURN_STOP_LINE}`,
        ].join('\n');
    }

    return [
        '# Prose craft',
        '## Direction and continuity',
        `- ${personLine(voice)} Write every beat in the requested tagged format (@narrate:, @say speakerId (expression):, @aside:, @aside speakerId (expression):, @epitaph:).`,
        '- The settled RULING or battle outcome is authoritative truth. Depict every required outcome, cost, injury, and failure plainly; never soften setbacks or invent numbers.',
        `- ${agencyLine(writeForPlayer, personaMode)}`,
        '- Preserve chronology, physical states, positions, distances, injuries, possessions, knowledge, and consequences. Leave unspecified details open until the scene establishes them.',
        '- Begin at the exact endpoint of the previous beat with the next perceivable turn. Carry prior events forward through their effects rather than retelling them.',
        '- Give decisions, interactions, and consequences the most space. Compress routine travel; linger when attention, atmosphere, or tension matters.',
        '',
        '## Characters and dialogue',
        '- Derive behaviour from established characterisation, present circumstances, and what each character can actually perceive, know, and infer.',
        '- Give NPCs independent goals, priorities, rough edges, and limits: they initiate, cooperate, refuse, bargain, withdraw, and press their own interests.',
        '- Apply prose guidance to narration by default, preserving character-specific dialogue.',
        '- Treat persona and card traits, tics, catchphrases and puns as contextual tendencies matched to the scene tone rather than repeated in every line; never crack jokes beside a corpse unless the character deliberately deflects (excluding the Game Master\'s own house voice). Ground each character\'s vocabulary in their work, background, and habits.',
        '- Let dialogue arise naturally from the moment: pursue goals, test boundaries, lie, negotiate, hesitate, or shift trust when it fits. Give each speaker a distinct rhythm and diction, keeping formal voices formal and blunt voices blunt without forced slang or stock tics.',
        '- Let lines sound spoken rather than scripted: aim for about 1 to 3 speakers in an ordinary turn, answering the last relevant line or what just happened. Mix unequal lengths, contractions, fragments, indirect replies, interruptions, brief pauses, or physical action where natural instead of mechanical Q&A, recap, exposition, or forced quips. Brief in-character banter works when it fits the speakers and moment.',
        '- Let dialogue carry its own meaning; add explanation only when it reveals something the spoken exchange does not establish.',
        '- Respond to the meaning and social effect of each line, and carry promises, lies, insults, and disclosures forward. Process others\' words through a meaningful response or action rather than echoing them.',
        '- Characters live inside their world: they speak to each other and to the situation, never to an audience, a reader, or a game. Avoid sitcom-style dialogue and dialogue beats.',
        '- A turn may develop a single beat; quiet exchanges, straightforward cooperation, hesitation, and unresolved tension can all carry the scene. Give side characters their own interests and voices without making every bystander react.',
        '',
        '## Causality, narration and turn end',
        '- Resolve events through concrete cause and effect: event, uptake, appraisal, action, result. Track obstacles, light, weather, resources, access, and evidence.',
        '- Use concrete nouns, direct verbs, precise sensory details, and spatially clear paragraphs. Describe bodies and movement literally and consistently.',
        '- Treat the setting as active physical reality that constrains movement, privacy, safety, and timing. Default to grounded narration without editorial moral judgment.',
        `- ${TURN_END_LINE}`,
        `- ${TURN_STOP_LINE}`,
    ].join('\n');
}

export const GROUNDED_INLINE_TEXT_MAX = 4000;
export const DEFAULT_GROUNDED_INLINE_TEXT = 'Write immediate, concrete, observable prose on the first pass. Lead with direct physical action, posture, grip, distance, balance, and object handling. Show feeling through specific habits, voice shifts, breath, throat-clearing, quiet laughter, mutters, or broken phrases. Anchor every setting cue in real material detail: light source, residue, wear, layout, temperature, texture, and object placement. Give each speaker their own rhythm, goal, and plain diction rooted in their work and history.';

/**
 * Compact positive inline grounded-prose authoring instructions sent on the first
 * draft prompt without adding a post-processing pass. Custom text replaces the
 * built-in wording completely (never double-appended).
 */
export function groundedProseInlineBlock(enabled = false, customText = '') {
    if (!enabled) return '';
    const trimmed = typeof customText === 'string' ? customText.trim().slice(0, GROUNDED_INLINE_TEXT_MAX) : '';
    const body = trimmed || DEFAULT_GROUNDED_INLINE_TEXT;
    return `# Grounded prose (inline)\n${body}`;
}

/**
 * Grounded prose rules (concrete action and anti-cliche reinforcement).
 */
export function groundedProseBlock(enabled = false) {
    if (!enabled) return '';
    return [
        '# Grounded prose rules',
        'Write immediate, concrete prose. Show observable action, object handling, natural human sound, and sensory details tied to physical sources. Avoid abstract emotion, generic body-language clichés, stock metaphors, and negative-framed phrasing.',
        '',
        '## Core',
        '- State what happens directly through positive physical action.',
        '- Show reactions through character-specific gestures, habits, posture, grip, distance, balance, or handling of nearby objects.',
        '- Use natural human vocalisations: breath, throat-clearing, quiet laughter, mutters, broken phrases, coughs, voice shifts.',
        '- Ground setting details in material evidence: residue, light, layout, wear, temperature, texture, odour source, object placement.',
        '- Replace any cliché, vague emotion, generic body tic, or abstract metaphor with one concrete observable detail.',
        '',
        '## Avoid',
        '- Stock phrasing in narration: "not X but Y", "not quite X", litotes, negative parallelisms, "doesn\'t just X but Y", "they don\'t X", "that does it", "that lands", "not a question", "really looks at", "like a physical blow", "like a stone into still water", "a promise and/or a threat", rule of threes filler, word-counting emphasis, "A beat", "A pause", "starts. stops.", "somewhere, X...", architectural or accounting metaphors for non-specialists ("account book", "files it away", "load-bearing"), flat tone comparisons to weather or groceries, fragment chains ("Flat. Factual. Clinical."), "Your face is doing a thing", "no heat behind it", "no venom behind it", em dashes, and generic similes. Natural in-character spoken reactions (such as a startled "Are you sure?" or "Say that again.") are fine when they fit the speaker and moment.',
        '- Mechanical echoing: avoid characters parroting the prior line word for word for filler; brief startled echoes or callbacks are fine when genuinely in character.',
        '- Somatic tics: jaw tightening/working/shifting, mouths opening and closing, breath catching, whitening/pale knuckles, burning cheeks.',
        '- Stock scents and atmosphere: ozone, sandalwood, cedar, cardamom, "something distinctly X", "The room smells like X", "dust motes", "metallic tang of X".',
        '- Generic nicknames and shorthand: calling people "Gremlin", "Goblin", or "Menace"; possessive romantic shorthand ("Mine", forehead-touching after kisses).',
        '- Non-animal vocalisations on humans: purring, chirping, growling (animals, cats, and demihuman characters are exempt when it fits their species).',
        '- Audio formulas: "between an X and a Y", "half X, half Y", "makes a/an X sound", "strangled sound", "teakettle boiling".',
        '',
        '## Use instead',
        '- Character-specific physical action, posture, grip, distance, gaze, or balance changes.',
        '- Interaction with nearby objects, concrete environmental consequences, and sensory details with clear physical sources.',
    ].join('\n');
}
