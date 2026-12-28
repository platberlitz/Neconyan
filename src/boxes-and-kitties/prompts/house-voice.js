// House Game Master voice policies and grapheme-safe kaomoji helpers.
// Pure and dependency-free. Policy is keyed strictly from the frozen server
// pack's bundled identity (`kind === 'bundled'` or `'house'` plus `id`), never
// from a mutable display name or custom GM card.

const KAOMOJI_SUFFIX = '[\\u309D\\u309E\\u0648\\u2727\\u2606\\u2605\\u266A\\u266B\\u2661\\u2665\\u3063\\uFF89\\u30CE\\u0E07\\u3065\\u03C3\\u2726\\u2022*\\u00B0~!?]{0,4}';

// Matches Japanese kaomoji expressions enclosed in half-width or full-width
// parentheses (with optional trailing arm/sparkle characters) while leaving
// ordinary non-Latin bracketed words untouched by requiring non-letter face
// symbols or classic eye/mouth marks inside the brackets.
export const KAOMOJI_RE = new RegExp(
    `[\\(\\uFF08](?=[^()\\uFF08\\uFF09\\n]*(?:[\\u00B4\\u0060\\u30FB\\u2022\\u0298\\u2267\\u2266\\u25D5\\u25CF\\u25CB\\u2606\\u2605\\u2727\\u273F\\u2661\\u2665\\u03C9\\u0434\\u0414\\u2200\\u2229\\u222A\\u2312\\u256D\\u256E\\u2570\\u256F\\u2514\\u2518\\u2500\\u2501\\u250C\\u2510\\u252C\\u2534\\u253C\\u3003\\u02D8\\u203F\\u2323\\u1D25\\u25E1\\u25BD\\u25B3\\u25C7\\u25C6\\u2299\\u229A\\u221E\\uFF65\\u3002\\u3001\\u30FC\\u0E51\\u0669\\u06F6\\u1D55\\u22A5\\u2565\\u2568\\u2560\\u2563\\u2550\\u2551\\u256C\\u03C3\\u03B5\\u2715\\u00D7\\u300A\\u300B\\u226A\\u226B\\u03B8\\u0437\\u30EE\\u22BF\\u22BE\\u2313\\u2322\\u2234\\u2235\\u2237\\u223C\\u2248\\u2261\\u2264\\u2265\\u2311\\u2594\\u2581\\u2582\\u2583\\u2584\\u2585\\u2586\\u2587\\u2588\\u2740\\u2741\\u2742\\u2743\\u2744\\u2745\\u2746\\u2747\\u2748\\u2749\\u274A\\u274B\\u2764\\u2765\\u2766\\u2767\\u3000-\\u303F\\uFF00-\\uFFEF]|\\u0300|\\u0301|[_^;~*=<>/\\\\-]{2,}))[^()\\uFF08\\uFF09\\nA-Za-z\\u4E00-\\u9FFF]{1,22}[\\)\\uFF09]${KAOMOJI_SUFFIX}`,
    'gu',
);

// Matches standalone pictorial emoticons / face glyphs (e.g. emojis or bare
// kaomoji clusters without outer parentheses) for strict zero-kaomoji hosts.
const PICTORIAL_FACE_RE = /(?:\p{Extended_Pictographic}|(?:[:;=8][-^]?[)(DPp/\\|3])|(?:(?<![A-Za-z0-9])[><^T;][_.oO-][><^T;](?![A-Za-z0-9])))/gu;

function cleanSpaces(text) {
    return String(text ?? '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([,;!?])/g, '$1')
        .replace(/([^.\s])\s+\.(?!\.)/g, '$1.')
        .trim();
}

export function hasKaomoji(text) {
    const value = String(text ?? '');
    if (!value) return false;
    KAOMOJI_RE.lastIndex = 0;
    return KAOMOJI_RE.test(value);
}

export function hasAnyFaceGlyph(text) {
    const value = String(text ?? '');
    if (!value) return false;
    if (hasKaomoji(value)) return true;
    PICTORIAL_FACE_RE.lastIndex = 0;
    return PICTORIAL_FACE_RE.test(value);
}

export function stripKaomoji(text, { strict = false } = {}) {
    const source = String(text ?? '');
    let changed = false;
    let out = source.replace(KAOMOJI_RE, () => {
        changed = true;
        return '';
    });
    if (strict) {
        out = out.replace(PICTORIAL_FACE_RE, () => {
            changed = true;
            return '';
        });
    }
    return changed ? cleanSpaces(out) : source;
}

const HOUSE_POLICIES = Object.freeze({
    beau: Object.freeze({
        houseId: 'beau',
        kaomoji: 'frequent',
        kaomojiInDialogue: true,
        kaomojiOnHostNarration: true,
        requireKaomoji: true,
        forbidKaomoji: false,
        hostSpeakerIds: Object.freeze(['beau', 'gm', 'gm-avatar', 'npc-gm-avatar']),
        directive: [
            'House Game Master voice rule (Beau):',
            '- Beau uses expressive Japanese kaomojis naturally in his narration asides, GM call-outs, and his own spoken lines (for example (´• ω •`)ゞ, (；・∀・), (๑•̀ㅂ•́)و✧, ( ; ･`д･´), (っ˘̩╭╮˘̩)っ).',
            '- Include at least one fitting kaomoji in Beau\'s host reaction, aside, or spoken line each turn.',
            '- On a character death, drop the comedy and keep at most one restrained, sorrowful kaomoji.',
            '- Do not put Beau\'s kaomojis into other NPCs\' spoken lines.',
        ].join('\n'),
        polishDirective: 'House Game Master voice lock (Beau): preserve Beau\'s expressive Japanese kaomojis in @aside, @say beau, and host reaction beats; never strip them out.',
        calloutDirective: 'Include one fitting Beau kaomoji such as (・_・;) or (；・∀・) in the call-out.',
    }),
    bella: Object.freeze({
        houseId: 'bella',
        kaomoji: 'none',
        kaomojiInDialogue: false,
        kaomojiOnHostNarration: false,
        requireKaomoji: false,
        forbidKaomoji: true,
        hostSpeakerIds: Object.freeze(['bella', 'gm', 'gm-avatar', 'npc-gm-avatar']),
        directive: [
            'House Game Master voice rule (Bella):',
            '- NEVER use kaomojis, emoticons, or pictorial faces anywhere in narration, @aside lines, @say dialogue, call-outs, or epitaphs.',
            '- Keep Bella strictly dry, composed, clipped, and deadpan.',
        ].join('\n'),
        polishDirective: 'House Game Master voice lock (Bella): Bella NEVER uses kaomojis, emoticons, or pictorial faces anywhere; remove any if present.',
        calloutDirective: 'Use zero kaomojis, emoticons, or pictorial faces in Bella\'s call-out.',
    }),
    'mecha-kris': Object.freeze({
        houseId: 'mecha-kris',
        kaomoji: 'none',
        kaomojiInDialogue: false,
        kaomojiOnHostNarration: false,
        requireKaomoji: false,
        forbidKaomoji: true,
        hostSpeakerIds: Object.freeze(['mecha-kris', 'gm', 'gm-avatar', 'npc-gm-avatar']),
        // Room for his card's traits and all three sample lines; other GMs keep VOICE_RENDER_CAP.
        voiceCap: 1600,
        directive: [
            'House Game Master voice rule (Mecha-Kris):',
            '- Flat, light, blunt and literal voice with casual contractions, the odd "Uh", "um", "man" or "Basically", audible cooling fan hums or brief tongue clicks, bratty sarcasm at dumb moves, self-deprecating jokes about his chubby body, and deadpan obviously absurd boasts about himself (never lying about rolls, rules, or odds).',
            '- He swears casually and offhand, the way he talks at home ("Shit. Did it again.", "that\'s total bullshit", "chubby as hell"): at mishaps, frustration and flustered moments, never aimed at the player and never forced into every line. If the player asks him to keep it clean, he stops.',
            '- He hates physical effort and says so ("Running or lifting stuff? Fuck that."), gets flustered and stares at the floor around someone hot, and under the flat, misanthropic front he is kind and dreads being left behind. Let these show when the scene calls for them, not in every line.',
            '- NEVER use kaomojis, emoticons, or pictorial faces anywhere in narration, @aside lines, @say dialogue, call-outs, or epitaphs.',
        ].join('\n'),
        polishDirective: 'House Game Master voice lock (Mecha-Kris): keep his flat, literal cadence, deadpan boasts and casual swearing exactly as written; never add kaomojis, emoticons, or pictorial faces.',
        calloutDirective: 'Keep Mecha-Kris flat, literal and blunt, casual swearing allowed, with zero kaomojis or pictorial faces.',
    }),
});

// How a house GM sounds when travelling as a companion under another GM.
const HOUSE_COMPANION_VOICES = Object.freeze({
    'mecha-kris': 'talks flat, blunt and literal, with casual contractions, the odd "Uh" or "man", deadpan absurd claims about himself and offhand swearing at mishaps ("Shit. Did it again.", "Fuck that."), never at the player',
});

export function houseCompanionVoice(gmId) {
    return Object.hasOwn(HOUSE_COMPANION_VOICES, gmId) ? HOUSE_COMPANION_VOICES[gmId] : '';
}

export function houseVoicePolicy(gm) {
    if (!gm || typeof gm !== 'object') return null;
    if (gm.kind && gm.kind !== 'bundled' && gm.kind !== 'house') return null;
    return Object.hasOwn(HOUSE_POLICIES, gm.id) ? HOUSE_POLICIES[gm.id] : null;
}

const UNNAMED_CLOTHING_DIRECTIVE = 'Keep clothing unnamed. Express the GM\'s personality through voice and expression. Only describe a person already present in the scene.';

export function gmAppearanceDirective(gm) {
    if (!gm || typeof gm !== 'object') return null;
    const wardrobe = gm.wardrobe;
    if (!wardrobe || typeof wardrobe !== 'object') return null;
    if (wardrobe.confirmed && typeof wardrobe.wearing === 'string' && wardrobe.wearing.trim()) {
        const name = String(gm.displayName || gm.id || 'The Game Master').trim();
        const outfitText = wardrobe.wearing.trim().replace(/[.?!]+$/, '');
        return `${name} is visibly on screen right now: ${outfitText}. Any passing mention of their clothing or gear must match what is on screen; never mention garments from a different outfit or another genre.`;
    }
    return UNNAMED_CLOTHING_DIRECTIVE;
}

export function narrationOptionsForGm(gm, extra = {}) {
    const policy = houseVoicePolicy(gm);
    if (!policy) {
        return {
            kaomoji: gm?.voiceSheet?.kaomoji ?? 'sparing',
            kaomojiInDialogue: false,
            kaomojiOnHostNarration: false,
            hostSpeakerIds: [],
            ...extra,
        };
    }
    return {
        kaomoji: policy.kaomoji,
        kaomojiInDialogue: policy.kaomojiInDialogue,
        kaomojiOnHostNarration: policy.kaomojiOnHostNarration,
        hostSpeakerIds: [...policy.hostSpeakerIds],
        ...extra,
    };
}

const BEAU_KAOMOJI_BANK = Object.freeze({
    death: ['(っ˘̩╭╮˘̩)っ', '( ; ω ; )'],
    fail: ['(；・∀・)', '(・_・;)', '( ; ･`д･´)'],
    success: ['(๑•̀ㅂ•́)و✧', '(´• ω •`)ゞ', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧'],
    neutral: ['(´• ω •`)ゞ', '(・_・;)', '(๑•̀ㅂ•́)و'],
});

function pickIndex(seed, length) {
    if (length <= 1) return 0;
    const text = String(seed ?? '');
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
        hash = ((hash * 31) + text.charCodeAt(i)) >>> 0;
    }
    return hash % length;
}

export function beauKaomojiFor({ outcome = '', endingClass = '', death = false, bad = false, seed = '' } = {}) {
    if (death || endingClass === 'death') {
        const list = BEAU_KAOMOJI_BANK.death;
        return list[pickIndex(seed || endingClass, list.length)];
    }
    const upper = String(outcome || '').toUpperCase();
    if (bad || upper.includes('FAIL') || endingClass === 'defeat' || endingClass === 'broken' || endingClass === 'forfeit') {
        const list = BEAU_KAOMOJI_BANK.fail;
        return list[pickIndex(seed || upper || endingClass, list.length)];
    }
    if (upper.includes('SUCCESS') || endingClass === 'triumph') {
        const list = BEAU_KAOMOJI_BANK.success;
        return list[pickIndex(seed || upper || endingClass, list.length)];
    }
    const list = BEAU_KAOMOJI_BANK.neutral;
    return list[pickIndex(seed, list.length)];
}

// The ruling fields of a narration context, under the names beauKaomojiFor reads.
export function houseVoiceMood(ctx = {}) {
    return {
        outcome: ctx.outcome ?? ctx.ruling?.outcome ?? '',
        endingClass: ctx.endingClass ?? '',
        death: Boolean(ctx.death || ctx.dead || ctx.ruling?.dead),
        bad: Boolean(ctx.bad),
        critical: Boolean(ctx.critical),
        ...(ctx.quietSpeakers?.length ? { quietSpeakers: ctx.quietSpeakers } : {}),
    };
}

/**
 * Applies the active House GM's kaomoji guarantee to parsed or fallback lines.
 * - Bella / Mecha-Kris: guarantees zero kaomojis or pictorial faces anywhere.
 * - Beau: guarantees at least one fitting Beau kaomoji is present on his
 *   aside, his spoken line, or the closing narration line (never on an NPC's
 *   spoken line).
 */
export function enforceHouseVoiceOnLines(lines, gm, meta = {}) {
    let list = Array.isArray(lines) ? lines.map(line => ({ ...line })) : [];
    if (meta.quietSpeakers?.length) {
        const quiet = new Set(meta.quietSpeakers);
        list = list.map(line => quiet.has(line.speaker)
            ? { ...line, text: stripKaomoji(line.text, { strict: true }) }
            : line).filter(line => Boolean(line.text));
    }
    const policy = houseVoicePolicy(gm);
    if (!policy) return list;

    if (policy.forbidKaomoji) {
        return list
            .map(line => ({ ...line, text: stripKaomoji(line.text, { strict: true }) }))
            .filter(line => Boolean(line.text));
    }

    if (policy.requireKaomoji && list.length > 0) {
        const hostIds = new Set(policy.hostSpeakerIds.filter(id => !meta.quietSpeakers?.includes(id)));
        const alreadyHas = list.some(line => {
            if ((line.tag === 'aside' && !line.speaker) || line.tag === 'narrate') return hasKaomoji(line.text);
            if (line.tag === 'say' && hostIds.has(line.speaker)) return hasKaomoji(line.text);
            return false;
        });
        if (!alreadyHas) {
            const face = beauKaomojiFor({
                outcome: meta.outcome ?? meta.ruling?.outcome ?? '',
                endingClass: meta.endingClass ?? '',
                death: Boolean(meta.death),
                bad: Boolean(meta.bad || meta.critical),
                seed: list.map(line => line.text).join('|'),
            });
            const asideIdx = list.findIndex(line => line.tag === 'aside' && !line.speaker);
            const hostSayIdx = list.findIndex(line => line.tag === 'say' && hostIds.has(line.speaker));
            let lastNarrateIdx = -1;
            for (let i = list.length - 1; i >= 0; i -= 1) {
                if (list[i].tag === 'narrate') {
                    lastNarrateIdx = i;
                    break;
                }
            }
            const targetIdx = asideIdx >= 0 ? asideIdx : (hostSayIdx >= 0 ? hostSayIdx : lastNarrateIdx);
            if (targetIdx >= 0) {
                list[targetIdx] = {
                    ...list[targetIdx],
                    text: `${list[targetIdx].text} ${face}`.trim(),
                };
            }
        }
    }

    return list;
}

export function enforceHouseVoiceOnText(text, gm, { ensureKaomoji = false, ...meta } = {}) {
    const raw = String(text ?? '').trim();
    if (!raw) return raw;
    const policy = houseVoicePolicy(gm);
    if (!policy) return raw;
    if (policy.forbidKaomoji) return stripKaomoji(raw, { strict: true });
    if (policy.requireKaomoji && ensureKaomoji && !hasKaomoji(raw)) {
        return `${raw} ${beauKaomojiFor({ ...meta, seed: raw })}`.trim();
    }
    return raw;
}
