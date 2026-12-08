export const MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES = 30;
export const LENGTH_TRIMMER_TEMPLATE_ID = 'tpl-length-trimmer';
export const DEFAULT_LENGTH_TARGET = 'About 300 to 450 words';
export const TRANSLATOR_TEMPLATE_ID = 'tpl-translator';
export const DEFAULT_TARGET_LANGUAGE = 'English';

export function normalizePromptTransformContextMessages(value) {
    const numeric = Math.trunc(Number(value));
    return Number.isFinite(numeric) && numeric > 0 ? Math.min(MAX_PROMPT_TRANSFORM_CONTEXT_MESSAGES, numeric) : 0;
}

export function getAgentLengthTarget(agent) {
    const value = typeof agent?.settings?.lengthTarget === 'string' ? agent.settings.lengthTarget.trim() : '';
    return value || DEFAULT_LENGTH_TARGET;
}

export function getAgentTargetLanguage(agent) {
    const value = typeof agent?.settings?.targetLanguage === 'string' ? agent.settings.targetLanguage.trim() : '';
    return value || DEFAULT_TARGET_LANGUAGE;
}

/** Translators rewrite the finished reply after every other transform, so nothing edits it in another language. */
export function isTranslatorAgent(agent) {
    return String(agent?.sourceTemplateId ?? '').trim() === TRANSLATOR_TEMPLATE_ID;
}

export const PROOFREADER_TEMPLATE_ID = 'tpl-proofreader';
export const CHARACTER_CONTEXT_TAG = 'character_context';
export const MAX_CHARACTER_CONTEXT_LENGTH = 600;
const MAX_CHARACTER_CONTEXT_SOURCE_LENGTH = 400;
const MAX_CHARACTER_CONTEXT_UNIT_LENGTH = 240;

const SPECIES_LABELS = 'species|race|ancestry|heritage|breed';
const ANATOMY_LABELS = 'anatomy|tails?|ears?|wings?|horns?|antlers?|fur|scales?|feathers?|paws?|claws?|hooves?|fangs?|whiskers?|muzzle|snout|animal (?:traits?|features?)';
const GENERAL_LABELS = 'appearance|body|physique|physical(?: (?:appearance|description|features?|traits?))?|features?|traits?|looks?|description';
const STRUCTURED_LABEL_RE = new RegExp(`^(?:[\\w' {}.-]{1,40}?'s?\\s+)?(${SPECIES_LABELS}|${ANATOMY_LABELS}|${GENERAL_LABELS})"?\\s*(?:[:=(]|\\s-\\s)`, 'i');
const SPECIES_LABEL_RE = new RegExp(`^(?:${SPECIES_LABELS})$`, 'i');
const ANATOMY_LABEL_RE = new RegExp(`^(?:${ANATOMY_LABELS})$`, 'i');
const SPECIES_CUE_RE = new RegExp(`\\b(?:${[
    'cat', 'cats', 'cat-?girl', 'cat-?boy', 'feline', 'neko', 'nekomimi', 'kitsune', 'fox', 'fox-?girl', 'vulpine', 'wolf', 'wolves', 'wolf-?girl',
    'werewolf', 'lupine', 'dog', 'dog-?girl', 'canine', 'inu', 'bunny', 'bunny-?girl', 'bunnies', 'rabbit', 'usagi', 'lapine', 'bear-?girl', 'mouse', 'mice',
    'squirrel', 'raccoon', 'tanuki', 'deer', 'cow', 'cow-?girl', 'bovine', 'horse', 'equine', 'sheep', 'goat', 'lizard', 'reptil(?:e|ian)', 'dragon',
    'dragonkin', 'kobold', 'lamia', 'naga', 'snake', 'serpent', 'harpy', 'avian', 'bird', 'owl', 'mermaid', 'merman', 'merfolk', 'siren', 'shark',
    'centaur', 'minotaur', 'satyr', 'faun', 'tiger', 'lion', 'leopard', 'panther', 'monster-?girl', 'monster girl', 'beast-?(?:man|men|kin|folk)',
    'kemonomimi', 'demi-?human', 'anthro', 'anthropomorphic', 'furry', 'therian', 'elf', 'elves', 'elven', 'demon', 'demoness', 'succubus',
    'incubus', 'oni', 'tiefling', 'slime-?girl',
].join('|')})\\b`, 'i');
const ANATOMY_CUE_RE = /\b(?:tails?|paws?|paw-?pads|fur|furred|whiskers|muzzle|snout|talons|wings|winged|horns|horned|antlers|hooves|hoofed|scales|scaled|feathers|feathered|(?:cat|fox|wolf|dog|bunny|rabbit|animal|pointed|pointy|floppy|furry|fluffy|lop) ears|ears (?:twitch|flick|flatten|perk|droop|fold|swivel)\w*)\b/i;
const WRAPPER_TAG_RE = /<\s*\/?\s*(?:character_context|assistant_response|recent_chat)\b[^>]*>/gi;

/** Proofreader rewrites get the speaker's species notes; append, intercept and companion-note runs do not. */
export function shouldIncludePromptTransformCharacterContext(agent, { mode = 'rewrite', generationType = '', intercept = false } = {}) {
    return String(agent?.sourceTemplateId ?? '').trim() === PROOFREADER_TEMPLATE_ID && mode !== 'append' && !intercept
        && String(generationType ?? '').trim().toLowerCase() !== 'companion_output';
}

function cleanCharacterContextUnit(value) {
    return String(value ?? '')
        .replace(WRAPPER_TAG_RE, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\{\{[^{}]*\}\}/g, ' ')
        .replace(/^[\s>#*•\-+[\]"{]+/, '')
        .replace(/\*\*|__/g, '')
        .replace(/[[\]{}]+\s*$/, '')
        .replace(/^([\w ]{1,40})"\s*:\s*"([^"]*)"?,?$/, '$1: $2')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Clips at a sentence or clause; only a single over-long field may be cut at a word. */
function clipCharacterContextUnit(text, limit, allowWordCut) {
    if (text.length <= limit) return text;
    const head = text.slice(0, limit + 1);
    const sentence = head.match(/^[\s\S]*[.!?;](?=\s)/);
    if (sentence && sentence[0].length >= limit / 3) return sentence[0].trim();
    const clause = head.lastIndexOf(', ');
    if (clause >= limit / 3) return head.slice(0, clause).trim();
    const word = head.lastIndexOf(' ');
    return allowWordCut && word > 0 ? head.slice(0, word).trim() : '';
}

function hasCharacterContextCue(text) {
    return SPECIES_CUE_RE.test(text) || ANATOMY_CUE_RE.test(text);
}

/** Labelled species and anatomy fields first, then other labelled fields, then cue sentences from prose. */
function characterContextUnits(text) {
    const units = [];
    const fields = text.split(/\r?\n|\]\s*\[|(?<=\))\s+(?=[A-Z][\w ]{0,30}\()|,\s*(?="\w+"\s*:)/);
    for (const field of fields) {
        const line = cleanCharacterContextUnit(field);
        if (!line) continue;
        const label = line.match(STRUCTURED_LABEL_RE)?.[1];
        if (label && (SPECIES_LABEL_RE.test(label) || ANATOMY_LABEL_RE.test(label))) {
            units.push({ text: line, rank: SPECIES_LABEL_RE.test(label) ? 0 : 1 });
            continue;
        }
        if (label && line.length <= MAX_CHARACTER_CONTEXT_UNIT_LENGTH) {
            if (hasCharacterContextCue(line)) units.push({ text: line, rank: 1 });
            continue;
        }
        for (const sentence of line.split(/(?<=[.!?])\s+/)) {
            const unit = cleanCharacterContextUnit(sentence);
            if (unit && hasCharacterContextCue(unit)) units.push({ text: unit, rank: label ? 1 : 2 });
        }
    }
    return units.sort((a, b) => a.rank - b.rank).map(unit => unit.text);
}

/**
 * A compact read-only note of each speaker's species and animal traits, taken from card text, so Proofreader can
 * check tails, ears and reach against the cards. Empty when no card mentions a species or an animal trait.
 * @param {{ name?: string, label?: string, texts?: string[] }[]} sources Speaker first; later sources only fill leftover room.
 * @param {{ resolve?: (text: string, source: object) => string, maxLength?: number }} [options] `resolve` fills name macros per source.
 */
export function buildPromptTransformCharacterContext(sources, { resolve = value => value, maxLength = MAX_CHARACTER_CONTEXT_LENGTH } = {}) {
    let remaining = Math.max(0, Number(maxLength) || 0);
    const sections = [];
    for (const source of Array.isArray(sources) ? sources : []) {
        const seen = new Set();
        const name = cleanCharacterContextUnit(source?.name) || 'Character';
        const heading = source?.label ? `${name} (${cleanCharacterContextUnit(source.label)}):` : `${name}:`;
        let budget = Math.min(remaining, MAX_CHARACTER_CONTEXT_SOURCE_LENGTH) - heading.length - 1;
        const lines = [];
        for (const raw of Array.isArray(source?.texts) ? source.texts : []) {
            const text = typeof raw === 'string' && raw.trim() ? String(resolve(raw, source) ?? '') : '';
            for (const unit of text ? characterContextUnits(text) : []) {
                const key = unit.toLowerCase();
                if (seen.has(key) || budget < 24) continue;
                const limit = Math.min(budget - 3, MAX_CHARACTER_CONTEXT_UNIT_LENGTH);
                const clipped = clipCharacterContextUnit(unit, limit, limit === MAX_CHARACTER_CONTEXT_UNIT_LENGTH);
                if (!clipped) continue;
                seen.add(key);
                lines.push(`- ${clipped}`);
                budget -= clipped.length + 3;
            }
        }
        if (!lines.length) continue;
        const section = [heading, ...lines].join('\n');
        sections.push(section);
        remaining -= section.length + 1;
    }
    return sections.join('\n');
}

/** Wraps the note for a rewrite request; empty in, empty out. */
export function formatPromptTransformCharacterContext(context) {
    const text = String(context ?? '').replace(WRAPPER_TAG_RE, ' ').trim();
    return text
        ? `Species and body notes from the character cards. Read-only reference to check whether an action fits the species, anatomy and reach: never echo this block or copy unmentioned details (colours, markings, ear shapes, tail descriptions, species labels) into the reply.\n<${CHARACTER_CONTEXT_TAG}>\n${text}\n</${CHARACTER_CONTEXT_TAG}>\n\n`
        : '';
}

/** Swaps {{char}}/{{user}} and their legacy forms for names, without running any other macro in card text. */
export function resolveCharacterContextNames(text, { char = '', user = '' } = {}) {
    return String(text ?? '')
        .replace(/\{\{\s*char\s*\}\}|<BOT>|<CHAR>/gi, char || 'the character')
        .replace(/\{\{\s*user\s*\}\}|<USER>/gi, user || 'the user');
}

/** The caller supplies only messages preceding the target, never later chat. */
export function buildPromptTransformRecentChat(records, count, unwrap = value => value, { skipUserMessages = false } = {}) {
    const limit = normalizePromptTransformContextMessages(count);
    const lines = [];
    for (let index = records.length - 1; index >= 0 && lines.length < limit; index--) {
        const entry = records[index];
        if (!entry || entry.is_system || (skipUserMessages && entry.is_user)) continue;
        const text = unwrap(String(entry.mes ?? '')).trim();
        if (!text) continue;
        const name = String(entry.name ?? '').trim() || (entry.is_user ? 'User' : 'Assistant');
        lines.unshift(`${name}: ${text}`);
    }
    return lines.join('\n\n');
}
