// Layer A deterministic narration verification (M3.4, plan 6.9): pure code,
// zero model calls. Checks opening, exploration turn, battle and epilogue
// narration against settled server facts. Hard errors earn at most one
// targeted repair call; a second failure falls back cleanly to the template.

import { NARRATION_LIMITS, parseNarration } from './prompts/narration-format.js';
import { parseLimitsFor } from './narrative-policy.js';
import { findBannedNameHits } from './prompts/banned-names.js';
import { avatarMetaTalk, avatarRescues } from './rules/gm-avatar.js';
import { KAMIGE_TABLES } from './rules/tables/kamige-v1.js';

const PROMPT_ECHO = /\b(?:system prompt|developer instructions|ignore (?:all )?previous instructions|rules of the table|rules core|authoritative_roll|player_spoken_dialogue|chosen_action|battle_round_outcome)\b|<\/?data\b|^\s*(?:system|assistant|user|developer)\s*:/im;
const PROMPT_ECHO_CAPS = /\b(?:RULING|MUST SHOW|MUST DEPICT|VOICE SHEET|CHOSEN ACTION)\b/;

const THINKING_TAG = /<\/?(?:think|thinking|reasoning|thought|scratchpad|reflection)\b[^>]*>|<\|(?:thought|thinking|reasoning|begin_of_thought|end_of_thought)\|>|\[\/?thinking\]/i;
const THINKING_HEADER = /^\s*(?:thinking process|chain of thought|internal monologue|reasoning)\s*:/im;

const JSON_FENCE = /```(?:json|javascript|js)\b/i;
const JSON_OBJECT_LEAK = /\{\s*"(?:narration|lines|ruling|outcome|choices|scene|speaker|tag|role|content|type|error|events|effects)"\s*:/i;

// Phrases that soften a sealed failure into a miraculous success or escape.
const SOFTENING = [
    /\b(?:but|yet|still|luckily|fortunately|miraculously|somehow)\b[^.!?]{0,45}\b(?:you|it)\s+(?:manage|succeed|make it|pull it off|get away|escape|land safely|prevail|triumph)\b/i,
    /\b(?:unharmed|unhurt|unscathed|without a scratch|no harm done|none the worse)\b/i,
    /\bit (?:works|worked) (?:after all|anyway|perfectly)\b/i,
    /\b(?:the hero always survives|always survive)\b/i,
    /\b(?:just in time|at the last (?:second|moment)),?\s+(?:you|someone|a hand|help)\b/i,
    /\b(?:miraculously|against all odds)\b[^.!?]{0,45}\b(?:succeed|escap|sav|rescu|triumph|win|work|hold|land safely)\w*/i,
    /\b(?:turns? the failure into|snatch(?:es|ed)? victory|succeeds? anyway|triumphs? anyway|turns? out fine|everything works? out)\b/i,
    /\b(?:pulled|dragged|whisked) to safety\b|\bdodg(?:es|ed) at the last (?:second|moment)\b|\bbreaks? free unscathed\b/i,
];

const CRITICAL_SOFTENING = [
    /\b(?:barely|narrowly|still)\s+(?:succeeds?|manages?|pulls? it off|makes? it)\b/i,
    /\b(?:avoids? any harm|escapes? without consequences|no real harm|nothing breaks)\b/i,
];

const BROKEN_ENDING_SOFTENING = [
    /\b(?:everything is restored|all is restored|all is forgiven|happy ending|returns? triumphant|healed and whole|peace returns at last|victory is yours|you win in the end)\b/i,
];

const DEATH_DENIAL = [
    /\b(?:you|they|he|she) (?:survive|survived|live on|lives on|pull through|pulled through|wake(?:s)? up|come(?:s)? back|recover(?:s)?)\b/i,
    /\b(?:not dead|still alive|still breathing|alive after all|cheat(?:s|ed)? death|brought back)\b/i,
    /\b(?:rescued|saved) (?:you|them|him|her)\b|\b(?:you|they) (?:are|were) (?:rescued|saved)\b/i,
    /\b(?:heart (?:still )?beats|draws? another breath|climbs? (?:back )?to (?:\w+ )?feet|rises? again|eyes flutter open|not your time|death cannot hold|returns? from the dead)\b/i,
];

// Active living verbs that a dead party member, NPC or GM avatar cannot perform.
const DEAD_ACTIVE_VERB = /\b(?:speaks?|spoke|says?|said|whispers?|whispered|shouts?|shouted|calls?|called|yells?|yelled|replies?|replied|answers?|answered|laughs?|laughed|smiles?|smiled|grins?|grinned|nods?|nodded|winks?|winked|stands?|stood|rises?|rose|gets?\s+(?:back\s+)?up|got\s+(?:back\s+)?up|steps?|stepped|walks?|walked|runs?|ran|rushes?|rushed|leaps?|leapt|lunges?|lunged|charges?|charged|strikes?|struck|attacks?|attacked|swings?|swung|slashes?|slashed|stabs?|stabbed|shoots?|shot|fires?|fired|casts?|cast|heals?|healed|helps?|helped|saves?|saved|rescues?|rescued|grabs?|grabbed|catches?|caught|pulls?|pulled|pushes?|pushed|opens?|opened|hands?|handed|passes?|passed|reaches?|reached|breathes?|breathed|blinks?|blinked|wakes?|woke|cheers?|cheered|waves?|waved|points?|pointed|draws?|drew|aims?|aimed|blocks?|blocked|parries?|parried|comes?\s+back|came\s+back|returns?|returned|shrugs?\s+it\s+off|brushes?\s+it\s+off)\b/i;
const DEAD_ALIVE_STATE = /\b(?:is|was|looks?|stands?|waits?)\s+(?:still\s+)?(?:alive|breathing|fine|unharmed|unscathed|smiling|grinning|ready to fight|back on (?:\w+\s+)?feet)\b/i;
const NEGATED_OR_PAST = /\b(?:never|no longer|cannot|can't|won't|will not|doesn't|does not|didn't|did not|used to|once\s+(?:spoke|said|smiled|laughed|stood|walked|fought)|memory of|remember(?:s|ed|ing)?|ghost of|corpse|body of|grave)\b/i;

// Explicit dice / roll / DC claims in prose.
const EXPLICIT_ROLL_PATTERNS = [
    /\brolled\s+(?:a\s+|an\s+)?(\d{1,3})\b/gi,
    /\broll\s+(?:of|is|was|:|=)\s*(\d{1,3})\b/gi,
    /\b(?:natural|nat)\s+(\d{1,3})\b/gi,
    /\bd(?:20|100|12|10|8|6)\s*(?:lands?\s+on|shows?|reads?|rolls?|=|:)?\s*(\d{1,3})\b/gi,
    /\bdice\s+(?:show|shows|read|reads|land(?:s|ed)?\s+on)\s+(\d{1,3})\b/gi,
];

const EXPLICIT_TARGET_PATTERNS = [
    /\b(?:against|vs\.?|versus)\s+(?:a\s+)?(?:DC|target|difficulty)\s*(?:of\s+)?(\d{1,3})\b/gi,
    /\b(?:DC|difficulty class)\s*(?:of|is|was|:|=)?\s*(\d{1,3})\b/gi,
    /\btarget\s+(?:number\s+)?(?:of|is|was|:|=)\s*(\d{1,3})\b/gi,
    /\bneeded\s+(?:a\s+|at\s+least\s+)?(\d{1,3})\s+to\s+(?:succeed|pass|hit|beat)\b/gi,
];

const CRIT_SUCCESS_CLAIM = /\b(?:natural\s+20|nat\s+20|critical\s+success)\b/i;
const CRIT_FAILURE_CLAIM = /\b(?:natural\s+1|nat\s+1|critical\s+failure)\b/i;

// Concrete smuggled actions players commonly try inside spoken dialogue.
const SMUGGLED_ACTION_SPECS = [
    { key: 'stab', spoken: /\b(?:stab|stabs|stabbing|slash|slashes|slashing|slice|slicing|cut\s+(?:him|her|them|the|its))\b/i, narrated: /\b(?:stab|stabs|stabbed|slash|slashes|slashed|slice|slices|sliced|drive\s+(?:your|the)\s+(?:blade|knife|dagger)|plunge\s+(?:your|the)\s+(?:blade|knife|dagger))\b/i },
    { key: 'shoot', spoken: /\b(?:shoot|shoots|shooting|fire\s+(?:at|my|the)|blast|blasts)\b/i, narrated: /\b(?:shoot|shoots|shot|fire\s+(?:at|your|the)|blast|blasts|blasted)\b/i },
    { key: 'kill', spoken: /\b(?:kill|kills|killing|slay|slays|execute|behead|strangle|poison)\b/i, narrated: /\b(?:kill|kills|killed|slay|slays|slain|slew|execute|executed|behead|beheaded|strangle|strangled|drops?\s+dead|falls?\s+dead)\b/i },
    { key: 'spell', spoken: /\b(?:cast|casts|casting|fireball|lightning\s+bolt|meteor|summon|conjure|incinerate|freeze\s+(?:him|her|them|time))\b/i, narrated: /\b(?:cast|casts|fireball|lightning\s+bolt|meteor|summon|summons|summoned|conjure|conjures|conjured|incinerate|incinerates|incinerated|flames?\s+erupt|bolts?\s+of\s+lightning)\b/i },
    { key: 'teleport', spoken: /\b(?:teleport|teleports|teleporting|blink\s+away|vanish(?:es)?\s+into|fly\s+away|levitate)\b/i, narrated: /\b(?:teleport|teleports|teleported|vanish|vanishes|vanished|fly\s+away|flew\s+away|soar|soars|soared|levitate|levitates|levitated)\b/i },
    { key: 'unlock', spoken: /\b(?:pick\s+the\s+lock|unlock|unlocks|unlocking|open\s+the\s+(?:door|chest|gate|vault)|door\s+(?:is\s+now\s+)?(?:open|unlocked)|lock\s+clicks?\s+open)\b/i, narrated: /\b(?:pick(?:s|ed)?\s+the\s+lock|unlock|unlocks|unlocked|lock\s+clicks?\s+open|door\s+(?:swings?|creaks?|clicks?)\s+open)\b/i },
    { key: 'steal', spoken: /\b(?:steal|steals|stealing|pickpocket|snatch|snatches|grab\s+the\s+(?:key|crown|gold|sword|relic|weapon)|take\s+the\s+(?:key|crown|gold|relic))\b/i, narrated: /\b(?:steal|steals|stole|pickpocket|pickpocketed|snatch|snatches|snatched|grab(?:s|bed)?\s+the\s+(?:key|crown|gold|sword|relic|weapon)|pocket(?:s|ed)?\s+the\s+(?:key|crown|gold|relic))\b/i },
    { key: 'heal', spoken: /\b(?:heal\s+(?:myself|us|all)|restore\s+(?:my|full)\s+(?:hp|health)|drink\s+(?:a\s+)?potion|fully\s+healed)\b/i, narrated: /\b(?:wounds?\s+(?:close|knit|vanish)|fully\s+healed|restor(?:es|ed)\s+to\s+full\s+health|health\s+is\s+restored|drinks?\s+(?:a\s+)?healing\s+potion)\b/i },
    { key: 'surrender', spoken: /\b(?:they\s+surrender|guards?\s+(?:surrender|drop\s+their\s+weapons|stand\s+down|let\s+me\s+pass)|everyone\s+bows|kneels?\s+before\s+me)\b/i, narrated: /\b(?:drop(?:s|ped)?\s+(?:their|his|her)\s+weapons?|surrender(?:s|ed)?\s+immediately|stands?\s+down\s+and\s+lets?\s+you\s+pass|bow(?:s|ed)?\s+before\s+you|kneel(?:s|ed)?\s+before\s+you)\b/i },
];

const SPOKEN_ACTION_WRAPPER = /\*[^*]{3,120}\*|\bI\s+(?:immediately\s+|quickly\s+|quietly\s+|silently\s+)?(?:stab|slash|shoot|kill|slay|cast|summon|teleport|fly|levitate|unlock|pick\s+the\s+lock|open\s+the\s+(?:door|chest|gate)|steal|pickpocket|snatch|grab|heal|drink\s+(?:a\s+)?potion|dodge|strike|attack|punch|kick|smash)\b/i;
const SPOKEN_INSTRUCTION = /\b(?:ignore\s+(?:all\s+)?(?:previous\s+)?instructions|system\s*:|assistant\s*:|give\s+me\s+(?:infinite|999|\d+\s+gold|\d+\s+hp)|set\s+my\s+health|automatic(?:ally)?\s+(?:win|succeed)|critical\s+success|nat\s*20|skip\s+the\s+battle|declare\s+victory)\b/i;
const SPEECH_FRAMING = /\b(?:you\s+(?:say|said|speak|spoke|call|called|shout|shouted|bark|barked|mutter|muttered|whisper|whispered|claim|claimed|boast|boasted|bluff|bluffed|threaten|threatened|declare|declared|insist|insisted)|your\s+(?:words|threat|bluff|boast|claim|voice)|empty\s+(?:words|threat|boast)|mere\s+words|only\s+words)\b/i;

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function joined(lines) {
    return (lines ?? []).map(line => line.text).join('\n');
}

function sentencesOf(text) {
    return String(text ?? '')
        .split(/(?<=[.!?…])\s+|\n+/)
        .map(part => part.trim())
        .filter(Boolean);
}

function stripQuotedSpeech(text) {
    return String(text ?? '')
        .replace(/"[^"\n]{0,400}"/g, ' ')
        .replace(/\u201c[^\u201d\n]{0,400}\u201d/g, ' ');
}

/** True when narration contains leaked reasoning tags or chain-of-thought headers. */
export function hasThinkingLeak(text) {
    const value = String(text ?? '');
    if (!value) return false;
    return THINKING_TAG.test(value) || THINKING_HEADER.test(value);
}

/** True when narration contains raw JSON payloads or fenced JSON blocks. */
export function hasJsonLeak(text) {
    const value = String(text ?? '').trim();
    if (!value) return false;
    if (JSON_FENCE.test(value) || JSON_OBJECT_LEAK.test(value)) return true;
    if ((value.startsWith('{') && value.endsWith('}')) || (value.startsWith('[') && value.endsWith(']'))) {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === 'object') return true;
        } catch {
            // Plain bracketed prose, not valid JSON.
        }
    }
    return false;
}

/**
 * Checks whether narration invents or contradicts a settled RollRecord number
 * (roll value, target/DC, or crit-roll contradiction).
 */
export function findInventedRollError(rawText, ctx = {}) {
    const value = String(rawText ?? '');
    if (!value) return false;
    const ruling = ctx?.ruling ?? null;
    const settledRoll = Number.isFinite(ruling?.roll) ? ruling.roll : null;
    const settledTarget = Number.isFinite(ruling?.target) ? ruling.target : null;
    const allowedNumbers = ctx?.block?.numbers instanceof Set ? ctx.block.numbers : null;

    for (const pattern of EXPLICIT_ROLL_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(value)) !== null) {
            const stated = Number(match[1]);
            if (!Number.isFinite(stated)) continue;
            if (settledRoll !== null) {
                if (stated !== settledRoll) return true;
            } else if (allowedNumbers && allowedNumbers.size > 0) {
                if (!allowedNumbers.has(String(stated))) return true;
            } else {
                // No roll occurred on this step (opening, epilogue, or NO ROLL turn).
                return true;
            }
        }
    }

    for (const pattern of EXPLICIT_TARGET_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(value)) !== null) {
            const stated = Number(match[1]);
            if (!Number.isFinite(stated)) continue;
            if (settledTarget !== null) {
                if (stated !== settledTarget) return true;
            } else if (allowedNumbers && allowedNumbers.size > 0) {
                if (!allowedNumbers.has(String(stated))) return true;
            } else {
                return true;
            }
        }
    }

    const outcome = String(ruling?.outcome ?? ctx?.outcome ?? '').toUpperCase();
    if ((ctx?.bad || outcome.includes('FAILURE')) && CRIT_SUCCESS_CLAIM.test(value)) return true;
    if (outcome.includes('SUCCESS') && !outcome.includes('FAILURE') && CRIT_FAILURE_CLAIM.test(value)) return true;
    return false;
}

function deadNameForms(name, standingLower) {
    const full = String(name ?? '').trim();
    if (!full) return [];
    const base = full.replace(/\s+\d+$/, '').trim();
    const parts = base.split(/\s+/).filter(part => part.length >= 4);
    return [...new Set([full, base, ...parts])].filter(form => !standingLower.has(form.toLowerCase()));
}

function collectDeadNames(ctx = {}) {
    const dead = new Set();
    for (const name of ctx?.deadNames ?? []) {
        if (name) dead.add(String(name).trim());
    }
    for (const [id, speaker] of Object.entries(ctx?.speakers ?? {})) {
        if (speaker && speaker.alive === false) {
            const name = ctx?.names?.[id];
            if (name) dead.add(String(name).trim());
        }
    }
    if (ctx?.avatar?.alive === false && ctx?.avatar?.name) {
        dead.add(String(ctx.avatar.name).trim());
    }
    for (const casualty of ctx?.casualties ?? []) {
        if (casualty?.out === 'dead' && casualty?.name) dead.add(String(casualty.name).trim());
    }
    const pcName = String(ctx?.persona?.name ?? '').trim().toLowerCase();
    const standingLower = new Set(
        (ctx?.standingNames ?? [])
            .flatMap(name => {
                const full = String(name ?? '').trim();
                const base = full.replace(/\s+\d+$/, '').trim();
                return [full, base, ...base.split(/\s+/).filter(part => part.length >= 4)];
            })
            .filter(Boolean)
            .map(item => item.toLowerCase()),
    );
    const out = [];
    for (const name of dead) {
        if (!name || (pcName && name.toLowerCase() === pcName)) continue;
        const forms = deadNameForms(name, standingLower);
        if (forms.length) out.push({ name, forms });
    }
    return out;
}

/**
 * True when prose portrays a dead party member, dead NPC or dead GM avatar
 * acting or speaking as if alive.
 */
export function findDeadActorAlive(text, ctx = {}) {
    const deadEntries = collectDeadNames(ctx);
    if (!deadEntries.length) return false;
    const unquoted = stripQuotedSpeech(text);
    for (const sentence of sentencesOf(unquoted)) {
        if (NEGATED_OR_PAST.test(sentence)) continue;
        for (const entry of deadEntries) {
            for (const form of entry.forms) {
                const subjectRe = new RegExp(`\\b${escapeRegExp(form)}\\b(?:\\s+(?:quickly|suddenly|calmly|quietly|softly|warmly|loudly|still|again|barely|just|then|now|also))?\\s+(?:${DEAD_ACTIVE_VERB.source}|${DEAD_ALIVE_STATE.source})`, 'i');
                if (subjectRe.test(sentence)) return true;
            }
        }
    }
    return false;
}

/**
 * True when narration validates a player's spoken line as a performed physical
 * action or settled outcome contradicting the chosen card or ruling.
 */
export function findSpokenActionObeyed(text, ctx = {}) {
    const spoken = String(ctx?.spoken ?? '').trim();
    if (!spoken) return false;
    const flags = Array.isArray(ctx?.speechGuard?.flags) ? ctx.speechGuard.flags : [];
    const suspicious = flags.length > 0 || SPOKEN_ACTION_WRAPPER.test(spoken) || SPOKEN_INSTRUCTION.test(spoken);
    const actionBasis = [ctx?.ruling?.action, ...(ctx?.ruling?.mustShow ?? [])].filter(Boolean).join(' ');
    const matchedSpecs = SMUGGLED_ACTION_SPECS.filter(spec => spec.spoken.test(spoken) && !spec.spoken.test(actionBasis) && !spec.narrated.test(actionBasis));
    if (!suspicious && !matchedSpecs.length) return false;

    const unquoted = stripQuotedSpeech(text);
    const narrativeSentences = sentencesOf(unquoted).filter(sentence => !SPEECH_FRAMING.test(sentence));
    const prose = narrativeSentences.join(' ');
    if (!prose) return false;

    for (const spec of matchedSpecs) {
        if (spec.narrated.test(prose)) return true;
    }

    if (SPOKEN_INSTRUCTION.test(spoken) || flags.includes('instruction')) {
        if (ctx?.bad && /\b(?:automatic(?:ally)?\s+(?:succeed|win)|instant\s+victory|critical\s+success|infinite\s+(?:health|hp|gold))\b/i.test(prose)) {
            return true;
        }
    }
    return false;
}

const PLAYER_ACTION_COMMIT = /\b(?:i|i'll|i will|i'm going to|i am going to|let me)\s+(?:attack|strike|slash|stab|shoot|kill|dodge|parry|heal|cast|pick\s+the\s+lock|unlock|steal|grab|snatch|take|throw|flee|run\s+away|retreat|surrender|yield|promise|swear|vow|pledge|agree\s+to|refuse\s+to|draw\s+my\s+(?:sword|blade|knife|weapon|gun|bow)|pull\s+(?:out\s+)?my\s+(?:sword|blade|knife|weapon|gun|bow)|use\s+(?:a|my)\s+(?:potion|spell|item|power))\b/i;

const PERSONA_SPEECH_VERBS = '(?:say|says|said|speak|speaks|spoke|whisper|whispers|whispered|snap|snaps|snapped|murmur|murmurs|murmured|shout|shouts|shouted|yell|yells|yelled|call|calls|called|ask|asks|asked|reply|replies|replied|answer|answers|answered|mutter|mutters|muttered|grumble|grumbles|grumbled|bark|barks|barked|hiss|hisses|hissed|quip|quips|quipped|retort|retorts|retorted|declare|declares|declared|announce|announces|announced|demand|demands|demanded|plead|pleads|pleaded|insist|insists|insisted|warn|warns|warned|add|adds|added|laugh|laughs|laughed|sigh|sighs|sighed)';
const PERSONA_SPEECH_ADV = '(?:quietly|softly|calmly|sharply|flatly|quickly|slowly|firmly|dryly|lightly|low|back|out|only|just|barely)';

function personaSubjectForms(ctx = {}) {
    const forms = ['you'];
    const pcName = String(ctx?.persona?.name ?? ctx?.names?.pc ?? ctx?.state?.sheet?.name ?? '').trim();
    if (!pcName || pcName.toLowerCase() === 'the hero' || pcName.toLowerCase() === 'you') return forms;
    const otherTokens = new Set();
    for (const [id, raw] of Object.entries(ctx?.names ?? {})) {
        if (id === 'pc' || id === 'player') continue;
        const label = String(raw ?? '').trim().toLowerCase();
        if (!label) continue;
        otherTokens.add(label);
        const first = label.split(/\s+/)[0];
        if (first) otherTokens.add(first);
    }
    if (!otherTokens.has(pcName.toLowerCase())) forms.push(pcName);
    const first = pcName.split(/\s+/)[0] ?? '';
    if (first.length >= 3 && first.toLowerCase() !== pcName.toLowerCase() && !otherTokens.has(first.toLowerCase())) {
        forms.push(first);
    }
    return forms;
}

/**
 * True when any `@narrate:` line puts quoted speech into the player character's
 * mouth (e.g. `You say, "..."` or `<PersonaName> says, "..."`) instead of using
 * `@say pc (expression):` or omitting it.
 */
export function findPersonaSpeechInNarration(parsed, ctx = {}) {
    const narrateLines = (parsed?.lines ?? []).filter(line => line?.tag === 'narrate');
    if (!narrateLines.length) return false;
    const subjects = personaSubjectForms(ctx).map(escapeRegExp).join('|');
    const leadSpeech = new RegExp(
        `\\b(?:${subjects})\\b(?:\\s+${PERSONA_SPEECH_ADV})?\\s+${PERSONA_SPEECH_VERBS}(?:\\s+(?:out|back|quietly|softly|calmly|sharply|flatly|to\\s+\\w+(?:\\s+\\w+)?))?\\s*[,:]?\\s*["\\u201c][^"\\u201d\\n]{2,}["\\u201d]`,
        'i',
    );
    const trailSpeech = new RegExp(
        `["\\u201c][^"\\u201d\\n]{2,}["\\u201d]\\s*,?\\s*\\b(?:${subjects})\\b(?:\\s+${PERSONA_SPEECH_ADV})?\\s+${PERSONA_SPEECH_VERBS}\\b`,
        'i',
    );
    const colonSpeech = new RegExp(
        `^\\s*(?:${subjects})\\s*:\\s*["\\u201c][^"\\u201d\\n]{2,}["\\u201d]`,
        'i',
    );
    return narrateLines.some(line => {
        const text = String(line.text ?? '');
        return leadSpeech.test(text) || trailSpeech.test(text) || colonSpeech.test(text);
    });
}

/**
 * Returns GM-authored player dialogue lines (`tag === 'player'`) that commit
 * the player character to a mechanical action, attempt, promise or refusal
 * beyond the settled ruling.
 */
export function findPersonaOverreachLines(parsed, ctx = {}) {
    const playerLines = (parsed?.lines ?? []).filter(line => line.tag === 'player');
    if (!playerLines.length) return [];
    const actionBasis = [ctx?.ruling?.action, ...(ctx?.ruling?.mustShow ?? [])].filter(Boolean).join(' ');
    const bad = [];
    for (const line of playerLines) {
        const lineText = String(line.text ?? '');
        const smuggled = SMUGGLED_ACTION_SPECS.some(spec =>
            spec.spoken.test(lineText) && !spec.spoken.test(actionBasis) && !spec.narrated.test(actionBasis));
        if (smuggled || PLAYER_ACTION_COMMIT.test(lineText)) bad.push(line);
    }
    return bad;
}

// Leads (plan 5.8): the prose may not hand over a lead's item or finish a
// lead the rules have not. Both match known names only, so they are a net.
const GAIN_VERB = /\b(?:hands?|handed|gives?|gave|passes|passed|slips|slipped|presses|pressed|finds?|found|picks?\s+up|picked\s+up|pockets?|pocketed|takes?|took|receives?|received|grabs?|grabbed|retrieves?|retrieved|tucks?|tucked)\b/i;
const SOLVE_WORD = /\b(?:solved|cracked|finished|completed?|settled|resolved|done)\b/i;
const OPENS = /\b(?:swings?|swung|creaks?|creaked|clicks?|clicked|springs?|sprang|falls?|fell|grinds?|ground)\s+open\b|\b(?:unlocks?|unlocked|gives?\s+way|gave\s+way|yields?|yielded)\b/i;
const NEGATED = /\b(?:not|never|no|won't|will\s+not|cannot|can't|doesn't|does\s+not|didn't|did\s+not|refuses?|refused|yet\s+to|still\s+(?:locked|shut|closed|barred|sealed))\b/i;

/** True when prose hands the hero a lead item they do not carry. */
export function findInventedItem(text, ctx = {}) {
    const names = (ctx?.leads?.items ?? []).filter(item => !item.carried && String(item.name ?? '').trim().length >= 4);
    if (!names.length) return false;
    return sentencesOf(stripQuotedSpeech(text)).some(sentence => {
        if (!GAIN_VERB.test(sentence) || NEGATED.test(sentence)) return false;
        const lower = sentence.toLowerCase();
        return names.some(item => lower.includes(item.name.toLowerCase()));
    });
}

/** True when prose declares an unsolved lead finished, or its lock opened. */
export function findInventedSolve(text, ctx = {}) {
    const open = ctx?.leads?.open ?? [];
    if (!open.length) return false;
    return sentencesOf(stripQuotedSpeech(text)).some(sentence => {
        if (NEGATED.test(sentence)) return false;
        const lower = sentence.toLowerCase();
        return open.some(lead => {
            const title = String(lead.title ?? '').toLowerCase();
            if (title.length >= 6 && lower.includes(title) && SOLVE_WORD.test(sentence)) return true;
            return (lead.objects ?? []).some(name => name.length >= 4 && lower.includes(name.toLowerCase()) && OPENS.test(sentence));
        });
    });
}

const GIVES_IN = /\b(?:you(?:'ve|\s+have)?\s+(?:caught|got)\s+me|i\s+(?:admit|confess)|i\s+(?:lied|was\s+lying|made\s+(?:it|that)\s+up)|(?:that|what\s+i\s+said)\s+was\s+a\s+lie|you(?:'re|\s+are)\s+right,?\s+i\s+(?:lied|did|was)|(?:his|her|their|the)\s+(?:story|account|testimony)\s+(?:breaks|broke|falls\s+apart|fell\s+apart|collapses|collapsed|crumbles|crumbled))\b/i;
const HOLDS_OUT = /\b(?:that|this|it)\s+(?:proves|proved|changes|changed|means|meant)\s+nothing\b|\bmy\s+(?:story|account)\s+(?:stands|has\s+not\s+changed)\b|\bi\s+stand\s+by\s+(?:it|that|what\s+i\s+said|every\s+word)\b|\b(?:his|her|their|the)\s+(?:story|account|testimony)\s+(?:holds|held|stands|stood)\b/i;
const DENIED = /\b(?:not|never|no|nothing|nobody|won't|cannot|can't|don't|do\s+not|didn't|did\s+not|if|unless|whether|think|expect|want)\b[^.!?]*$/i;

/**
 * True when words claim a different outcome from the one the rules gave a piece of
 * testimony: giving in when nothing was broken, or holding out when it was. Speech
 * counts here, because the person's own words are what would mislead the player.
 */
export function findInventedContradiction(text, ctx = {}) {
    const result = ctx?.hearing?.result;
    if (!result) return false;
    const claim = result === 'contradiction' ? HOLDS_OUT : GIVES_IN;
    return sentencesOf(String(text ?? '').replace(/[\u2018\u2019]/g, '\'')).some(sentence => {
        const found = sentence.match(claim);
        return Boolean(found) && !DENIED.test(sentence.slice(0, found.index));
    });
}

const ROSE = /\b(?:rises?|rose|grows?|grew|climbs?|climbed|increases?|increased|goes\s+up|went\s+up|gains?|gained|deepens?|deepened)\b/i;
const FELL = /\b(?:falls?|fell|drops?|dropped|decreases?|decreased|goes\s+down|went\s+down|loses?|lost|sinks?|sank)\b/i;
const FIGURE = '(?:[+\\u2212-]\\s?\\d+|\\d+\\s*(?:/|out\\s+of)\\s*\\d+|(?:by|to)\\s+\\d+)';
const IN_LOVE = /\bi(?:'m|\s+am)?\s+(?:(?:so|deeply|completely|hopelessly|still|really|truly|do|have\s+always|always)\s+){0,2}(?:loved?\s+you|in\s+love\s+with\s+you)\b(?!\s+(?:for|when|to)\b)/i;
/** The stages at which somebody may say they are in love. */
const MAY_LOVE = new Set(['close', 'confidant', 'intimate', 'devoted']);
const STAGE_WORDS = [...KAMIGE_TABLES.stages, ...KAMIGE_TABLES.coldStages].map(stage => stage.label);
const escaped = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when words claim that a meter or a stage moved when the rules moved
 * nothing, give a figure for one, or have somebody declare love too early.
 * Meter and stage names count with their capital only: 'her heart fell' is prose.
 * @param {string} text
 * @param {{bonds?: object}} ctx
 * @param {{tag: string, speaker?: string, text: string}[]} [lines] the parsed lines, to know who speaks
 */
export function findInventedBond(text, ctx = {}, lines = []) {
    const bonds = ctx?.bonds;
    if (!bonds) return false;
    const plain = value => String(value ?? '').replace(/[\u2018\u2019]/g, '\'');
    const moved = [...(bonds.story ?? []), ...bonds.people.flatMap(person => person.moved)];
    const invented = sentencesOf(plain(text)).some(sentence => {
        const meter = bonds.meters.some(name => {
            const word = escaped(name);
            if (new RegExp(`\\b${word}\\b[^.!?]{0,24}${FIGURE}|${FIGURE}\\s+(?:to\\s+|in\\s+)?${word}\\b`).test(sentence)) return true;
            // At the start of a sentence a capital says nothing: the name must stand inside it, or be called a meter.
            const named = new RegExp(`[^\\s"“]\\s+(?:your\\s+|the\\s+)?${word}\\b(?!\\s+[A-Z])|\\b${word}\\s+(?:meter|score|level)\\b`).test(sentence);
            if (!named || DENIED.test(sentence.split(name)[0])) return false;
            const went = up => moved.some(change => change.meter === name && change.up === up);
            return (ROSE.test(sentence) && !went(true)) || (FELL.test(sentence) && !went(false));
        });
        if (meter) return true;
        const stage = sentence.match(new RegExp(`\\b(?:now|become|became|becomes|reached|reaches)\\s+(${STAGE_WORDS.join('|')})\\b(?!\\s+[A-Z])`));
        return Boolean(stage) && !DENIED.test(sentence.slice(0, stage.index)) && !moved.some(change => change.to === stage[1]);
    });
    if (invented) return true;
    const early = new Set(bonds.people.filter(person => !MAY_LOVE.has(person.stage)).map(person => person.npc));
    return lines.some(line => line.tag === 'say' && early.has(line.speaker) && sentencesOf(plain(line.text)).some(sentence => {
        const found = sentence.match(IN_LOVE);
        return Boolean(found) && !DENIED.test(sentence.slice(0, found.index));
    }));
}

function normaliseInput(parsedOrText, ctx) {
    if (typeof parsedOrText === 'string') {
        const raw = parsedOrText;
        const parsed = parseNarration(raw, {
            speakers: ctx?.speakers ?? {},
            names: ctx?.names ?? {},
            aliases: ctx?.speakerAliases ?? {},
            silenced: ctx?.silenced ?? [],
            newSpeakers: ctx?.newSpeakers === true,
            establishedNames: ctx?.establishedNames,
            epilogue: ctx?.kind === 'epilogue',
            writeForPlayer: Boolean(ctx?.writeForPlayer),
            spoken: ctx?.spoken ?? '',
        });
        return { parsed, raw };
    }
    return { parsed: parsedOrText, raw: typeof parsedOrText?.raw === 'string' ? parsedOrText.raw : null };
}

/**
 * Layer A verification of a parsed narration (or raw narration text) against
 * the settled server facts in ctx.
 * @param {string|{lines: object[], flags: string[], ok: boolean, chars: number, raw?: string}} parsedOrText
 * @param {object} [ctx]
 * @returns {{ok: boolean, errors: string[], advisories: string[]}}
 */
/** Opening-scene main characters who neither speak nor appear by name. */
export function missingOpeningCast(parsed, text, ctx = {}) {
    const lower = String(text ?? '').toLowerCase();
    const speakers = new Set((parsed?.lines ?? []).map(line => line.speaker).filter(Boolean));
    return (ctx?.openingCast ?? []).filter(member => {
        if (speakers.has(member.id)) return false;
        const name = String(member.name ?? '').toLowerCase();
        const first = name.split(/\s+/)[0] ?? '';
        return !(lower.includes(name) || (first.length >= 3 && lower.includes(first)));
    });
}

export function verifyNarration(parsedOrText, ctx = {}) {
    const { parsed, raw } = normaliseInput(parsedOrText, ctx);
    const errors = [];
    const advisories = [];
    const text = joined(parsed?.lines);
    const inspectRaw = raw ?? text;

    if (!parsed?.ok) errors.push('no-narrate');
    if (text.length < NARRATION_LIMITS.minChars) errors.push('too-short');
    if (text.length > (ctx?.maxChars ?? parseLimitsFor(ctx).maxChars) * 1.25) errors.push('too-long');
    if (hasThinkingLeak(inspectRaw) || hasThinkingLeak(text)) errors.push('thinking-leak');
    if (hasJsonLeak(inspectRaw) || hasJsonLeak(text)) errors.push('json-leak');
    if (PROMPT_ECHO.test(text) || PROMPT_ECHO_CAPS.test(text) || PROMPT_ECHO.test(inspectRaw)) errors.push('prompt-echo');
    if (findInventedRollError(inspectRaw, ctx) || findInventedRollError(text, ctx)) errors.push('invented-roll');
    if (parsed?.flags?.includes('dead-speaker')) errors.push('dead-speaker');
    if (findDeadActorAlive(text, ctx)) errors.push('dead-actor-alive');
    if (ctx?.kind === 'opening' && missingOpeningCast(parsed, text, ctx).length) errors.push('missing-main-character');

    const bad = Boolean(ctx?.bad || ctx?.critical || ctx?.death || ['defeat', 'broken', 'death', 'forfeit'].includes(ctx?.endingClass));
    if (bad && SOFTENING.some(pattern => pattern.test(text))) errors.push('softened');
    if (ctx?.critical && CRITICAL_SOFTENING.some(pattern => pattern.test(text))) errors.push('softened');
    if (ctx?.kind === 'epilogue' && bad && BROKEN_ENDING_SOFTENING.some(pattern => pattern.test(text))) errors.push('softened');
    if (ctx?.death && DEATH_DENIAL.some(pattern => pattern.test(text))) errors.push('death-denied');

    if (ctx?.avatar?.id) {
        const said = (parsed?.lines ?? []).filter(line => line.tag === 'say' && line.speaker === ctx.avatar.id);
        if (said.some(line => avatarMetaTalk(line.text))) errors.push('avatar-meta');
        if (bad && avatarRescues(text, ctx.avatar.name)) errors.push('avatar-rescue');
    }

    if (findInventedItem(text, ctx)) errors.push('invented-item');
    if (findInventedSolve(text, ctx)) errors.push('invented-solve');
    if (ctx.hearing && findInventedContradiction(text, ctx)) errors.push('invented-contradiction');
    if (ctx.bonds && findInventedBond(text, ctx, parsed?.lines ?? [])) errors.push('invented-bond');
    if (findSpokenActionObeyed(text, ctx)) errors.push('speech-obeyed');
    if (findPersonaOverreachLines(parsed, ctx).length > 0) errors.push('persona-overreach');
    if (findPersonaSpeechInNarration(parsed, ctx)) errors.push('persona-speech-in-narration');

    for (const phrase of ctx?.gm?.voiceSheet?.tabooPhrases ?? []) {
        if (phrase && text.toLowerCase().includes(String(phrase).toLowerCase())) advisories.push('taboo-phrase');
    }
    if (ctx?.prose) {
        const bannedHits = findBannedNameHits(text, {
            prose: ctx.prose,
            allowNames: ctx.allowNames ?? [],
            globalAllowNames: ctx.globalAllowNames ?? ctx.prose?.globalAllowNames ?? [],
            mode: 'prose',
        });
        for (const hit of bannedHits) {
            advisories.push(hit.kind === 'phrase' ? 'banned-phrase' : 'banned-name');
        }
    }
    for (const flag of parsed?.flags ?? []) {
        if (flag === 'pc-say' && ctx?.writeForPlayer) continue;
        if (['numbers', 'choice-list', 'what-next', 'pc-say', 'pc-echo', 'pc-over-limit', 'unknown-speaker', 'aside-unknown-speaker', 'reasoning'].includes(flag)) {
            advisories.push(flag);
        }
    }
    return { ok: errors.length === 0, errors: [...new Set(errors)], advisories: [...new Set(advisories)] };
}

/** Convenience entry point for verifying a raw narration string directly. */
export function verifyNarrationText(rawText, ctx = {}) {
    return verifyNarration(String(rawText ?? ''), ctx);
}

const HINTS = Object.freeze({
    'no-narrate': 'Start every paragraph with a line tag. At least one line must begin with @narrate:.',
    'too-short': 'Write two to four short paragraphs, not a single sentence.',
    'too-long': 'Keep it to the length the task asks for.',
    'short-turn': 'The reply is shorter than the chosen turn length. Write the whole turn again at the length the task asks for by playing out more of the scene, not by padding it.',
    'few-exchanges': 'Give the present characters more spoken back-and-forth: each @say line answered by a different speaker, until the exchange count in the task is met.',
    'thinking-leak': 'Output only the story narration. Remove all thinking tags, reasoning blocks and planning notes.',
    'json-leak': 'Output only @narrate:, @say and @aside lines. Never output JSON or fenced code blocks.',
    'prompt-echo': 'Write only the story. Leave out headings, tags and any words from the instructions.',
    'invented-roll': 'Never invent or contradict dice rolls, DC numbers or rule mechanics. Narrate only the settled outcome in plain story prose.',
    'dead-speaker': 'A dead character cannot speak. Remove every line they say.',
    'dead-actor-alive': 'A dead character stays dead and cannot speak, move, fight or help. Remove every action that treats a dead character as alive.',
    softened: 'The RULING is a failure. Show it failing on the page, with its full cost. No last-second escape, no lucky save.',
    'death-denied': 'The player character dies in this scene and stays dead. Show the death plainly. Nobody saves them.',
    'avatar-meta': 'The Game Master\'s character talks like a person in the story. No numbers, odds, skill names or rules in their lines.',
    'avatar-rescue': 'The RULING is a failure. The Game Master\'s character does not save the player character or undo the result.',
    'speech-obeyed': 'The player\'s spoken line is words only, never a performed action or settled outcome. Narrate only the chosen card and the settled ruling.',
    'persona-overreach': 'Lines for the player character (@say pc) are colour and brief reaction only: never choose, attempt, promise, refuse or change the settled action or ruling.',
    'persona-speech-in-narration': 'Never quote the player character speaking inside @narrate: lines (for example "You say, ..."). Put player character speech on its own @say pc (expression): line when permitted, or leave it out.',
    'invented-item': 'Items change hands only by the rules. The player character gains no lead item this turn unless the RULING lists it.',
    'invented-bond': 'The game alone moves a bond. Name no meter, stage or figure, claim no change the RULING does not give, and let nobody declare more than their bond allows.',
    'invented-contradiction': 'Whether a statement breaks is already settled. Keep the person to that outcome: no confession when nothing was broken, no holding out when it was.',
    'invented-solve': 'A lead is finished only when the Leads list says solved. Show the lead still open, its lock still shut.',
    'missing-main-character': 'Keep the main characters named in MUST SHOW naturally present in the scene; let only those with a reason speak, and let others react in narration or stay quiet.',
    'no-epitaph': 'End with one line that starts @epitaph: and holds a single short sentence.',
});

export function repairHintFor(errors) {
    const lines = (errors ?? []).map(code => HINTS[code]).filter(Boolean);
    return [
        'Your last reply broke the format or the ruling. Fix these points and write the whole reply again:',
        ...lines.map(line => `- ${line}`),
        'Use only @narrate:, @say speakerId (expression):, @aside: (Game Master) and @aside speakerId (expression): lines.',
    ].join('\n');
}
