// Unified Story & Prose Controls: NSFW Mode, Gooner Mode, Scene Focuses,
// standalone craft switches, 9 editable tones (up to 2 active), turn length
// and the dialogue floor.

import { TURN_LENGTH_LIMITS, validMinExchanges, validTargetWords } from '../narrative-policy.js';

const MAX_ACTIVE_TONES = 2;
const MAX_TONE_INSTRUCTION_CHARS = 320;
const MAX_TONE_NOTE_CHARS = 160;

export const STORY_LIMITS = Object.freeze({
    maxActiveTones: MAX_ACTIVE_TONES,
    toneInstructionChars: MAX_TONE_INSTRUCTION_CHARS,
    toneNoteChars: MAX_TONE_NOTE_CHARS,
    minTargetWords: TURN_LENGTH_LIMITS.minWords,
    maxTargetWords: TURN_LENGTH_LIMITS.maxWords,
    maxExchanges: TURN_LENGTH_LIMITS.maxExchanges,
});

export const SCENE_FOCUSES = Object.freeze([
    Object.freeze({
        id: 'none',
        label: 'As written',
        hint: 'Use the campaign\'s setting and the chosen GM. Add no extra focus.',
        prose: '',
        choice: '',
    }),
    Object.freeze({
        id: 'everydayMagic',
        label: 'Everyday magic',
        hint: 'Treat one established impossibility as routine.',
        prose: 'Treat one established impossibility as routine. Show its effect on an ordinary task and let somebody handle it practically.',
        choice: 'Offer a choice that works around a known oddity without granting any new ability.',
    }),
    Object.freeze({
        id: 'quiet',
        label: 'Quiet moments',
        hint: 'Give an ordinary job, meal or small kindness a little room.',
        prose: 'Give an ordinary job, meal or small kindness a little room. Keep strange things in the background and show the next decision clearly.',
        choice: 'Offer a practical approach without postponing an active threat.',
    }),
    Object.freeze({
        id: 'keepsakes',
        label: 'Keepsakes',
        hint: 'Let an existing absence show through one familiar object, place or habit.',
        prose: 'Let an existing absence show through one familiar object, place or habit. Show who still tends to it and what they do differently.',
        choice: 'Let one available action bring in an established keepsake or promise.',
    }),
    Object.freeze({
        id: 'bargains',
        label: 'Fairy-tale bargains',
        hint: 'Let someone state the known terms of an offer before a choice.',
        prose: 'Let someone state the known terms of an offer before a choice. Give the warning a concrete detail and leave acceptance to the player.',
        choice: 'Offer a choice to ask about, contest or meet terms already supplied; never invent a new price.',
    }),
    Object.freeze({
        id: 'farce',
        label: 'Straight-faced farce',
        hint: 'Treat one absurd rule or procedure as entirely normal.',
        prose: 'Treat one absurd rule or procedure as entirely normal. Let a serious character pursue a real aim through it and let the practical snag carry the joke.',
        choice: 'Let one option use an existing absurd convention to pursue a valid aim.',
    }),
]);

export const SCENE_FOCUS_IDS = Object.freeze(SCENE_FOCUSES.map(f => f.id));
const SCENE_FOCUS_MAP = new Map(SCENE_FOCUSES.map(f => [f.id, f]));

export const STORY_SWITCHES = Object.freeze([
    Object.freeze({
        id: 'friction',
        label: 'Social friction',
        hint: 'Let someone protect a known interest in their own words.',
        prose: 'Let someone protect a known interest. Give a hesitation, question or refusal a reason in their own words and show what made a concession possible. Settled success stays success: never demand another check or turn a willing ally hostile.',
        choice: 'A choice may appeal to that character\'s stated priority.',
    }),
    Object.freeze({
        id: 'warningSigns',
        label: 'Warning signs',
        hint: 'Point out one observable sign of an established danger.',
        prose: 'Point out one observable sign of an established danger. Let a witness notice the pattern and make an already available response legible before escalation. Add no new hazard, hidden information, predicted result or difficulty change.',
        choice: 'A choice may investigate the visible sign directly.',
    }),
    Object.freeze({
        id: 'callbacks',
        label: 'Callbacks',
        hint: 'Bring one unfinished task, phrase, favour or object from visible history back in.',
        prose: 'Bring one unfinished task, phrase, favour or object from visible history into the present action. Show the connection through use or a remark. Invent no new history, maturity date, forced payment or new quest.',
        choice: 'A choice may revisit a known lead or promise from visible history.',
    }),
]);

export const STORY_SWITCH_IDS = Object.freeze(STORY_SWITCHES.map(s => s.id));
const STORY_SWITCH_MAP = new Map(STORY_SWITCHES.map(s => [s.id, s]));

export const TONES = Object.freeze([
    Object.freeze({
        id: 'comedy',
        label: 'Comedy',
        hint: 'Timing and reversals',
        instruction: 'Let a confident plan meet an awkward fact. Give the speaker a practical reply and an observer one well-timed aside. Offer a resourceful way round the snag. Let the cost stand.',
    }),
    Object.freeze({
        id: 'angst',
        label: 'Angst',
        hint: 'What it costs to speak',
        instruction: 'Show a familiar gesture left unfinished. Let someone stop short of saying what matters. An aside can notice the gap. Offer a choice between exposure and restraint without choosing for the player.',
    }),
    Object.freeze({
        id: 'romance',
        label: 'Slow-burn romance',
        hint: 'Gradual, mutual attention',
        instruction: 'Let one person remember a small preference. Put the interest in what they offer and leave room for an answer. An aside may notice the care. Offer a step closer with an easy way to decline.',
    }),
    Object.freeze({
        id: 'fluff',
        label: 'Fluff',
        hint: 'Everyday care',
        instruction: 'Give an ordinary act of care room to finish. Let the cast talk about the task and an observer notice who helped. Offer a small kindness that fits the current goal. Keep the trouble real.',
    }),
    Object.freeze({
        id: 'melodrama',
        label: 'Melodrama',
        hint: 'Open declarations',
        instruction: 'Bring an existing conflict into the open with one bold gesture or declaration. Let a witness react plainly. Make a choice feel public or personal through its wording, keeping its actual stakes.',
    }),
    Object.freeze({
        id: 'dryWit',
        label: 'Dry wit',
        hint: 'Understatement',
        instruction: 'Describe the inconvenient fact precisely. Give a speaker a short, literal reply. Let a dry aside end there. Phrase one sensible approach with understatement and leave the joke unexplained.',
    }),
    Object.freeze({
        id: 'grit',
        label: 'Grit',
        hint: 'Practical consequences',
        instruction: 'Show the visible cost of the last action. Keep speech economical and let an aside register what is running out. Word a choice around a real constraint. Preserve every available chance of success.',
    }),
    Object.freeze({
        id: 'whimsy',
        label: 'Whimsy',
        hint: 'Playful observation',
        instruction: 'Notice an odd pattern in familiar things. Let a speaker follow its logic for a moment and a witness add one precise observation. Offer an inventive use of what is already here.',
    }),
    Object.freeze({
        id: 'darkHumour',
        label: 'Dark humour',
        hint: 'Humour under strain',
        instruction: 'Let a capable character make one bleak observation about their predicament. Aim an aside at the absurd rule or bad bargain. Offer a wry but credible response. Give injury and grief their due.',
    }),
]);

export const TONE_IDS = Object.freeze(TONES.map(t => t.id));
const TONE_MAP = new Map(TONES.map(t => [t.id, t]));

const ALLOWED_STORY_KEYS = new Set([
    'nsfwMode',
    'goonerMode',
    'focus',
    'switches',
    'tones',
    'toneInstructions',
    'note',
    'targetWords',
    'minExchanges',
    'styledObjects',
    'dialogueReplies',
]);

// 'Dialogue replies' in Table Studio: Written asks the story model for each
// reply in a conversation; Quick shows the authored reply and calls no model.
export const DIALOGUE_REPLIES = Object.freeze(['written', 'quick']);

export const STORY_DEFAULTS = Object.freeze({
    nsfwMode: false,
    goonerMode: false,
    focus: 'none',
    switches: Object.freeze({
        friction: false,
        warningSigns: false,
        callbacks: false,
    }),
    tones: Object.freeze([]),
    toneInstructions: Object.freeze({}),
    note: '',
    targetWords: null,
    minExchanges: 0,
    styledObjects: true,
    dialogueReplies: 'written',
});

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function cleanStoryText(text, maxChars) {
    return String(text ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\u2014\u2013]/g, ' - ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxChars);
}

export function defaultToneInstruction(toneId) {
    return TONE_MAP.get(toneId)?.instruction || '';
}

export function normaliseToneInstructionDefaults(input, base = {}) {
    const out = {};
    if (isPlainObject(base)) {
        for (const id of TONE_IDS) {
            if (typeof base[id] === 'string') {
                const cleaned = cleanStoryText(base[id], MAX_TONE_INSTRUCTION_CHARS);
                if (cleaned) out[id] = cleaned;
            }
        }
    }
    if (!isPlainObject(input)) return out;
    for (const id of TONE_IDS) {
        if (!Object.prototype.hasOwnProperty.call(input, id)) continue;
        const raw = input[id];
        if (raw === null) {
            delete out[id];
            continue;
        }
        if (typeof raw === 'string') {
            const cleaned = cleanStoryText(raw, MAX_TONE_INSTRUCTION_CHARS);
            if (!cleaned || cleaned === defaultToneInstruction(id)) delete out[id];
            else out[id] = cleaned;
        }
    }
    return out;
}

export function normaliseStorySettings(input, base = STORY_DEFAULTS) {
    const prior = isPlainObject(base) ? base : STORY_DEFAULTS;
    const src = isPlainObject(input) ? input : {};

    const priorSwitches = isPlainObject(prior.switches) ? prior.switches : STORY_DEFAULTS.switches;
    const srcSwitches = isPlainObject(src.switches) ? src.switches : {};
    const switches = {};
    for (const id of STORY_SWITCH_IDS) {
        switches[id] = typeof srcSwitches[id] === 'boolean'
            ? srcSwitches[id]
            : Boolean(priorSwitches[id]);
    }

    const rawFocus = typeof src.focus === 'string' ? src.focus : prior.focus;
    const focus = SCENE_FOCUS_MAP.has(rawFocus) ? rawFocus : 'none';

    const rawTones = Array.isArray(src.tones)
        ? src.tones
        : (Array.isArray(prior.tones) ? prior.tones : []);
    const tones = [];
    for (const id of rawTones) {
        if (typeof id !== 'string' || !TONE_MAP.has(id) || tones.includes(id)) continue;
        tones.push(id);
        if (tones.length >= MAX_ACTIVE_TONES) break;
    }

    const toneInstructions = normaliseToneInstructionDefaults(
        isPlainObject(src.toneInstructions) ? src.toneInstructions : {},
        isPlainObject(prior.toneInstructions) ? prior.toneInstructions : {},
    );
    // Keep only non-empty custom overrides that differ from the built-in default
    // when input omitted a custom value or matched built-in verbatim.
    for (const id of Object.keys(toneInstructions)) {
        if (toneInstructions[id] === defaultToneInstruction(id)) {
            delete toneInstructions[id];
        }
    }

    const noteSource = typeof src.note === 'string'
        ? src.note
        : (typeof prior.note === 'string' ? prior.note : '');

    return {
        nsfwMode: typeof src.nsfwMode === 'boolean' ? src.nsfwMode : Boolean(prior.nsfwMode),
        goonerMode: typeof src.goonerMode === 'boolean' ? src.goonerMode : Boolean(prior.goonerMode),
        focus,
        switches,
        tones,
        toneInstructions,
        note: cleanStoryText(noteSource, MAX_TONE_NOTE_CHARS),
        targetWords: validTargetWords(src.targetWords !== undefined ? src.targetWords : prior.targetWords),
        minExchanges: validMinExchanges(src.minExchanges !== undefined ? src.minExchanges : prior.minExchanges),
        styledObjects: typeof src.styledObjects === 'boolean' ? src.styledObjects : prior.styledObjects !== false,
        dialogueReplies: DIALOGUE_REPLIES.includes(src.dialogueReplies)
            ? src.dialogueReplies
            : DIALOGUE_REPLIES.includes(prior.dialogueReplies) ? prior.dialogueReplies : STORY_DEFAULTS.dialogueReplies,
    };
}

/**
 * A normalised story with every tone lacking a custom instruction written as
 * null, so normaliseStorySettings(patch, prior) replaces the prior map instead
 * of merging into it. Older partial patches still merge as before.
 */
export function storyReplacementPatch(story) {
    const custom = isPlainObject(story?.toneInstructions) ? story.toneInstructions : {};
    const toneInstructions = {};
    for (const id of TONE_IDS) toneInstructions[id] = typeof custom[id] === 'string' && custom[id] ? custom[id] : null;
    return { ...story, toneInstructions };
}

export function cloneStorySettings(story) {
    return normaliseStorySettings(story, STORY_DEFAULTS);
}

export function effectiveToneInstruction(story, toneId) {
    const custom = isPlainObject(story?.toneInstructions) ? story.toneInstructions[toneId] : '';
    if (typeof custom === 'string' && custom.trim()) {
        return cleanStoryText(custom, MAX_TONE_INSTRUCTION_CHARS);
    }
    return defaultToneInstruction(toneId);
}

/**
 * Copy saved per-tone account defaults into an initial Setup draft only.
 * Never merge account defaults at turn generation, campaign load or resume.
 */
export function applyToneDefaultsToDraft(storyInput, toneInstructionDefaults) {
    const base = normaliseStorySettings(storyInput, STORY_DEFAULTS);
    const defaults = normaliseToneInstructionDefaults(toneInstructionDefaults, {});
    const merged = { ...defaults, ...base.toneInstructions };
    return normaliseStorySettings({ ...base, toneInstructions: merged }, STORY_DEFAULTS);
}

export function isToneDefaultsPatchValid(value) {
    if (!isPlainObject(value)) return false;
    for (const [key, entry] of Object.entries(value)) {
        if (!TONE_MAP.has(key)) return false;
        if (entry !== null && (typeof entry !== 'string' || entry.length > MAX_TONE_INSTRUCTION_CHARS)) {
            return false;
        }
    }
    return true;
}

export function isStoryPatchValid(value) {
    if (!isPlainObject(value)) return false;
    for (const key of Object.keys(value)) {
        if (!ALLOWED_STORY_KEYS.has(key)) return false;
    }
    if (value.nsfwMode !== undefined && typeof value.nsfwMode !== 'boolean') return false;
    if (value.goonerMode !== undefined && typeof value.goonerMode !== 'boolean') return false;
    if (value.focus !== undefined && (typeof value.focus !== 'string' || !SCENE_FOCUS_MAP.has(value.focus))) {
        return false;
    }
    if (value.switches !== undefined) {
        if (!isPlainObject(value.switches)) return false;
        for (const [key, flag] of Object.entries(value.switches)) {
            if (!STORY_SWITCH_MAP.has(key)) return false;
            if (typeof flag !== 'boolean') return false;
        }
    }
    if (value.tones !== undefined) {
        if (!Array.isArray(value.tones)) return false;
        if (value.tones.length > MAX_ACTIVE_TONES) return false;
        const seen = new Set();
        for (const id of value.tones) {
            if (typeof id !== 'string' || !TONE_MAP.has(id) || seen.has(id)) return false;
            seen.add(id);
        }
    }
    if (value.toneInstructions !== undefined && !isToneDefaultsPatchValid(value.toneInstructions)) {
        return false;
    }
    if (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > MAX_TONE_NOTE_CHARS)) {
        return false;
    }
    if (value.targetWords !== undefined && value.targetWords !== null && validTargetWords(value.targetWords) === null) return false;
    if (value.minExchanges !== undefined && value.minExchanges !== validMinExchanges(value.minExchanges)) return false;
    if (value.styledObjects !== undefined && typeof value.styledObjects !== 'boolean') return false;
    if (value.dialogueReplies !== undefined && !DIALOGUE_REPLIES.includes(value.dialogueReplies)) return false;
    return true;
}

export function hasActiveStoryDirections(storyInput) {
    const story = normaliseStorySettings(storyInput, STORY_DEFAULTS);
    return Boolean(
        story.nsfwMode
        || story.goonerMode
        || story.focus !== 'none'
        || STORY_SWITCH_IDS.some(id => story.switches[id])
        || story.tones.length > 0,
    );
}

export function publicStoryCatalog() {
    return {
        limits: { ...STORY_LIMITS },
        focuses: SCENE_FOCUSES.map(({ id, label, hint }) => ({ id, label, hint })),
        switches: STORY_SWITCHES.map(({ id, label, hint }) => ({ id, label, hint })),
        tones: TONES.map(({ id, label, hint, instruction }) => ({ id, label, hint, defaultInstruction: instruction })),
    };
}

function activeSwitchList(story) {
    return STORY_SWITCH_IDS.filter(id => story.switches[id]).map(id => STORY_SWITCH_MAP.get(id));
}

function buildExplicitModeLines(story, { mode, piece, compact }) {
    const lines = [];
    const nsfw = story.nsfwMode;
    const gooner = story.goonerMode;
    if (!nsfw && !gooner) return lines;

    if (mode === 'choices') {
        if (gooner && nsfw) {
            lines.push('- Explicit & erotic comedy choices: favour 2 or 3 distinct, escalating erotic approaches written with blunt, direct wording where the scene supports them, while keeping at least 1 grounded practical option.');
        } else if (gooner) {
            lines.push('- Erotic comedy choices: favour 2 or 3 distinct, escalating erotic comedy approaches that lean into absurd impulse and immediate chemistry, while keeping at least 1 grounded practical option.');
        } else if (nsfw) {
            lines.push('- NSFW choices: if the scene already invites intimacy or private closeness, let 1 choice offer a direct intimate approach; keep the remaining choices practical and grounded.');
        }
        return lines;
    }

    if (compact) {
        if (gooner && nsfw) {
            lines.push('- Gooner + NSFW Mode: immediate absurd erotic-comedy shift with raw, direct anatomical mechanics, explicit character-true dirty talk, cartoonish bodily excess played straight, and about 3 distinct italicised lewd sound cues across the whole turn.');
        } else if (gooner) {
            lines.push('- Gooner Mode: immediate absurd erotic-comedy shift overriding calmer genre tones; instant somatic escalation, distinct character voices, cartoonish bodily excess played straight, dirty broken dialogue, and about 3 distinct italicised lewd sound cues across the whole turn.');
        } else if (nsfw) {
            lines.push('- NSFW Mode: keep non-intimate scenes ordinary; once intimacy or sex starts, write raw concrete anatomical mechanics, direct explicit language without euphemism, character-true vulgar dirty talk, and give the intimate beat space.');
        }
        return lines;
    }

    if (gooner) {
        lines.push('- Gooner Mode (immediate genre shift): treat this turn as absurd erotic comedy and unapologetic pornography, overriding calmer prior genre tones while keeping every mechanical ruling and character identity intact.');
        lines.push('- Let mundane cues, posture, proximity or remarks spark instant erotic combustion and somatic persona hijack, keeping each character\'s own speech quirks and idiolect intact.');
        lines.push('- Play cartoonish bodily excess, hair-trigger arousal and overwhelming physical reactions completely straight; linger on micro-paced sensory gluttony and filthy, breathy, broken dialogue with vulgar anatomical slang.');
        if (piece === 'part1') {
            lines.push('- Sound cues (Part 1 of 2): place at most 1 or 2 distinct italicised lewd sound cues in this opening part so both parts together stay around 3 distinct cues total.');
        } else if (piece === 'part2') {
            lines.push('- Sound cues (Part 2 of 2): finish up to about 3 distinct italicised lewd sound cues across Parts 1 and 2 combined, without repeating a sound already used in Part 1.');
        } else {
            lines.push('- Sound cues: aim for about 3 distinct italicised lewd sound cues across the whole turn (never per bubble), varying each sound instead of repeating one.');
        }
    }

    if (nsfw) {
        if (gooner) {
            lines.push('- NSFW Mode (combined with Gooner Mode): sharpen the escalation with blunt, concrete physical mechanics: exact anatomical contact, friction, rhythm, wetness, temperature, bodily fluids, flushed skin, breath and crude explicit talk. Do not delay Gooner Mode waiting for a quiet build-up.');
        } else {
            lines.push('- NSFW Mode (conditional on intimacy): keep ordinary non-sexual scenes completely ordinary. Once sexual or intimate contact begins, switch to raw, blunt, concrete physical mechanics: exact anatomical contact, pressure, friction, rhythm, wetness, temperature, bodily fluids, vulgar sounds and lewd onomatopoeia.');
            lines.push('- Cut vague or poetic euphemisms in favour of direct anatomical wording. Keep dirty talk crude and faithful to each character\'s voice and power dynamic, and let the intimate moment take centre stage while pausing non-urgent background plot hurry.');
        }
    }

    if (mode === 'battle') {
        lines.push('- Battle boundary: keep HP, KO, turn order, status effects and enemy resistance real even while applying the active explicit mode.');
    }

    return lines;
}

export function storyDirectionsBlock(storyInput, {
    mode = 'full',
    dead = false,
    piece = null,
    writeForPlayer = false,
} = {}) {
    if (dead) return '';
    const story = normaliseStorySettings(storyInput, STORY_DEFAULTS);
    if (!hasActiveStoryDirections(story)) return '';

    const focus = SCENE_FOCUS_MAP.get(story.focus);
    const switches = activeSwitchList(story);
    const tones = story.tones.map(id => TONE_MAP.get(id)).filter(Boolean);
    const compact = mode === 'compact' || mode === 'plan' || mode === 'epilogue';

    if (mode === 'choices') {
        const lines = ['# Story directions for choices'];
        lines.push(...buildExplicitModeLines(story, { mode: 'choices', piece: null, compact: true }));
        if (focus && focus.id !== 'none') {
            lines.push(`- Scene focus (${focus.label}): ${focus.choice}`);
        }
        for (const sw of switches) {
            lines.push(`- ${sw.label}: ${sw.choice}`);
        }
        if (tones.length > 0) {
            const labels = tones.map((t, idx) => `${idx === 0 ? 'Main' : 'Second'} tone ${t.label}`).join('; ');
            lines.push(`- Active tones (${labels}): shape option wording to fit the active tones without forcing the player's reaction or inventing unestablished stakes.`);
            for (const t of tones) {
                lines.push(`  - ${t.label}: ${effectiveToneInstruction(story, t.id)}`);
            }
            if (story.note) {
                lines.push(`  - Extra tone note: ${story.note}`);
            }
        }
        lines.push('- Keep all choices grounded in settled facts, legal moves and player agency.');
        return lines.join('\n');
    }

    if (mode === 'plan') {
        const lines = ['# Story directions for scene beats'];
        lines.push(...buildExplicitModeLines(story, { mode: 'plan', piece: null, compact: true }));
        if (focus && focus.id !== 'none') {
            lines.push(`- Scene focus (${focus.label}): ${focus.prose}`);
        }
        for (const sw of switches) {
            lines.push(`- ${sw.label}: ${sw.prose}`);
        }
        if (tones.length > 0) {
            tones.forEach((t, idx) => {
                const role = idx === 0 ? 'Main tone' : 'Second tone';
                lines.push(`- ${role} (${t.label}): ${effectiveToneInstruction(story, t.id)}`);
            });
            if (story.note) lines.push(`- Tone note: ${story.note}`);
        }
        lines.push('- Plan beats that serve these active directions alongside required rulings and cast voices.');
        return lines.join('\n');
    }

    const lines = ['# Story directions'];
    lines.push(...buildExplicitModeLines(story, { mode, piece, compact }));

    if (focus && focus.id !== 'none') {
        lines.push(`- Scene focus (${focus.label}): ${focus.prose}`);
    }

    for (const sw of switches) {
        lines.push(`- ${sw.label}: ${sw.prose}`);
    }

    if ((focus && focus.id !== 'none') || switches.length > 0) {
        if (piece === 'part2') {
            lines.push('- Optional scene detail budget: if Part 1 already spent the one optional focus or switch detail, continue its consequence rather than adding a second unrelated detail.');
        } else {
            lines.push('- Optional scene detail budget: spend at most 1 optional focus or switch detail across the whole scene, shared across narration, speech and aside; required mechanical facts never count against it.');
        }
    }

    if (tones.length > 0) {
        lines.push('- Tone framing: use available lines only. Preserve the voices of the GM and each speaker. Offer intentions, leave results and the player\'s reply open.');
        tones.forEach((t, idx) => {
            const role = idx === 0 ? 'Main tone' : 'Second tone';
            lines.push(`- ${role} (${t.label}): ${effectiveToneInstruction(story, t.id)}`);
        });
        if (story.note) {
            lines.push(`- Tone note: ${story.note}`);
        }
    }

    if (mode === 'epilogue') {
        lines.push('- Epilogue scope: honour active story directions gently as the campaign closes without overturning the final outcome.');
    }

    const boundaries = [
        'Preserve settled dice rulings, MUST SHOW items, HP/KO/death facts, speaker permissions, banned names and zero em-dashes.',
    ];
    if (!writeForPlayer) {
        boundaries.push('Leave the player\'s own words, choices and reactions open.');
    }
    if (story.nsfwMode || story.goonerMode || tones.some(t => ['comedy', 'melodrama', 'darkHumour'].includes(t.id)) || story.focus === 'farce') {
        boundaries.push('Where general grounded-prose limits on explicit sensations, sound cues, comedy timing or bold declarations clash with these active directions, follow these active story directions.');
    }
    lines.push(`- Guardrails: ${boundaries.join(' ')}`);

    return lines.join('\n');
}

export function storyEditorBlock(storyInput, { dead = false, editor = 'proofreader' } = {}) {
    if (dead) return '';
    const story = normaliseStorySettings(storyInput, STORY_DEFAULTS);
    if (!hasActiveStoryDirections(story)) return '';

    const preserve = [];
    if (story.goonerMode) {
        preserve.push('Gooner Mode is ON: preserve absurd erotic-comedy exaggeration, explicit vulgar dirty talk, somatic excess and distinct italicised lewd sound cues (around 3 across the turn). Do not sanitise, tone down or strip them into polite grounded prose.');
    }
    if (story.nsfwMode) {
        preserve.push('NSFW Mode is ON: when intimate or sexual action is underway, preserve raw anatomical wording, explicit sensations, vulgar sounds and direct dirty talk rather than softening them into euphemisms.');
    }
    if (story.focus !== 'none') {
        const focus = SCENE_FOCUS_MAP.get(story.focus);
        if (focus) preserve.push(`Scene focus (${focus.label}): preserve the intentional focus detail${focus.id === 'farce' ? ' and straight-faced absurd procedure' : ''}.`);
    }
    for (const sw of activeSwitchList(story)) {
        preserve.push(`${sw.label} is ON: preserve the intentional ${sw.label.toLowerCase()} beat.`);
    }
    if (story.tones.length > 0) {
        const labels = story.tones.map(id => TONE_MAP.get(id)?.label).filter(Boolean);
        preserve.push(`Active tones (${labels.join(', ')}): preserve intentional tone phrasing${story.tones.includes('melodrama') ? ', including open bold declarations' : ''}${story.tones.includes('comedy') || story.tones.includes('darkHumour') ? ', including deliberate comedic timing and wry asides' : ''}.`);
        if (story.note) preserve.push(`Tone note: ${story.note}`);
    }

    const header = editor === 'dialogue'
        ? '# Active story directions (preserve in dialogue)'
        : '# Active story directions (preserve while editing)';
    return [
        header,
        ...preserve.map(line => `- ${line}`),
        '- Still fix em-dashes, banned names, repetition, broken grammar, speaker IDs and factual errors.',
    ].join('\n');
}
