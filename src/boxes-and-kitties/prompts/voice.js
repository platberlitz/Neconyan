// The Voice Sheet (bk.voice/1): how a Game Master sounds, never what happens.
// Every GM, bundled or adapted from a character card, reduces to this shape.

export const VOICE_SCHEMA = 'bk.voice/1';
export const VOICE_RENDER_CAP = 1400;

export const VOICE_LIMITS = Object.freeze({
    identity: 240,
    register: 120,
    sentenceRhythm: 120,
    humour: 160,
    tic: 100,
    tics: 4,
    asideStyle: 120,
    reaction: 160,
    taboo: 40,
    taboos: 8,
    sampleLine: 160,
    sampleLines: 3,
    titleForPlayer: 80,
    nudge: 160,
    nudges: 3,
    calloutLine: 180,
    calloutLines: 4,
});

const KAOMOJI_LEVELS = ['none', 'sparing', 'frequent'];
const FREQUENCIES = ['none', 'low', 'medium'];
const PERSONS = ['second', 'third'];

function line(value, max) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (text.length <= max) return text;
    const head = text.slice(0, max);
    const cut = head.match(/^.*[.!?)](?=\s|$)/);
    return (cut && cut[0].length > max * 0.5 ? cut[0] : head).trim();
}

function list(values, count, max) {
    if (!Array.isArray(values)) return [];
    return values.map(value => line(value, max)).filter(Boolean).slice(0, count);
}

/** Clamps any object into a valid Voice Sheet, field by field. */
export function clampVoiceSheet(input, defaults = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const base = defaults && typeof defaults === 'object' ? defaults : {};
    const pick = (key, max) => line(source[key], max) || line(base[key], max);
    const asides = source.asides && typeof source.asides === 'object' ? source.asides : (base.asides ?? {});
    const pickList = (key, count, max) => {
        const own = list(source[key], count, max);
        return own.length ? own : list(base[key], count, max);
    };
    const nudges = pickList('speechNudges', VOICE_LIMITS.nudges, VOICE_LIMITS.nudge);
    const callouts = pickList('calloutLines', VOICE_LIMITS.calloutLines, VOICE_LIMITS.calloutLine);
    return {
        schema: VOICE_SCHEMA,
        identity: pick('identity', VOICE_LIMITS.identity) || 'A Game Master who tells the story plainly and fairly.',
        register: pick('register', VOICE_LIMITS.register) || 'plain, warm, British spelling',
        narrationPerson: PERSONS.includes(source.narrationPerson) ? source.narrationPerson
            : (PERSONS.includes(base.narrationPerson) ? base.narrationPerson : 'second'),
        sentenceRhythm: pick('sentenceRhythm', VOICE_LIMITS.sentenceRhythm) || 'short to medium sentences',
        humour: pick('humour', VOICE_LIMITS.humour) || 'light and dry',
        tics: pickList('tics', VOICE_LIMITS.tics, VOICE_LIMITS.tic),
        asides: {
            frequency: FREQUENCIES.includes(asides.frequency) ? asides.frequency : 'low',
            maxPerTurn: Number.isInteger(asides.maxPerTurn) ? Math.max(0, Math.min(1, asides.maxPerTurn)) : 1,
            style: line(asides.style, VOICE_LIMITS.asideStyle) || 'brief, in brackets, never about outcomes',
        },
        onPlayerFailure: pick('onPlayerFailure', VOICE_LIMITS.reaction) || 'states the facts plainly; does not soften them',
        onPlayerDeath: pick('onPlayerDeath', VOICE_LIMITS.reaction) || 'plain, respectful and sad; no jokes',
        onPlayerSuccess: pick('onPlayerSuccess', VOICE_LIMITS.reaction) || 'pleased for the player',
        tabooPhrases: pickList('tabooPhrases', VOICE_LIMITS.taboos, VOICE_LIMITS.taboo),
        sampleLines: pickList('sampleLines', VOICE_LIMITS.sampleLines, VOICE_LIMITS.sampleLine),
        titleForPlayer: pick('titleForPlayer', VOICE_LIMITS.titleForPlayer) || 'the name of the player character',
        kaomoji: KAOMOJI_LEVELS.includes(source.kaomoji) ? source.kaomoji
            : (KAOMOJI_LEVELS.includes(base.kaomoji) ? base.kaomoji : 'none'),
        speechNudges: nudges,
        ...(callouts.length ? { calloutLines: callouts } : {}),
    };
}

/** The sheet as prompt text. Speech nudges stay out: they are table copy. */
export function renderVoiceSheet(sheet, { nudges = false } = {}) {
    const voice = clampVoiceSheet(sheet);
    const parts = [
        `Identity: ${voice.identity}`,
        `Register: ${voice.register}`,
        `Narration person: ${voice.narrationPerson}`,
        `Sentence rhythm: ${voice.sentenceRhythm}`,
        `Humour: ${voice.humour}`,
    ];
    if (voice.tics.length) parts.push(`Tics: ${voice.tics.join('; ')}`);
    parts.push(`Asides: ${voice.asides.frequency}, max ${voice.asides.maxPerTurn} per turn; ${voice.asides.style}`);
    parts.push(`On failure: ${voice.onPlayerFailure}`);
    parts.push(`On death: ${voice.onPlayerDeath}`);
    parts.push(`On success: ${voice.onPlayerSuccess}`);
    if (voice.tabooPhrases.length) parts.push(`Never says: ${voice.tabooPhrases.join(', ')}`);
    if (voice.sampleLines.length) parts.push(['Sample lines:', ...voice.sampleLines.map(sample => `- ${sample}`)].join('\n'));
    parts.push(`Player title: ${voice.titleForPlayer}`);
    parts.push(`Kaomoji: ${voice.kaomoji}`);
    if (nudges && voice.speechNudges.length) parts.push(['Speech nudges:', ...voice.speechNudges.map(nudge => `- ${nudge}`)].join('\n'));
    let text = parts.join('\n');
    while (text.length > VOICE_RENDER_CAP && parts.length > 5) {
        parts.splice(parts.findIndex(part => part.startsWith('Sample lines:')) >= 0
            ? parts.findIndex(part => part.startsWith('Sample lines:')) : parts.length - 1, 1);
        text = parts.join('\n');
    }
    return text.slice(0, VOICE_RENDER_CAP);
}

/** The plain Game Master used when a campaign has none. */
export const PLAIN_VOICE = Object.freeze(clampVoiceSheet({
    identity: 'A plain Game Master who tells the story clearly and fairly.',
    register: 'plain, warm, British spelling',
    sentenceRhythm: 'short to medium sentences',
    humour: 'light and dry',
    kaomoji: 'none',
    titleForPlayer: 'the name of the player character',
}));
