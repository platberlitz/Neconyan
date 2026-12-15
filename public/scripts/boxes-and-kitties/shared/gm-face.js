/* Game Master expression mapping derived from the public view. */

export const GM_EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);

const OUTCOME_FACES = Object.freeze({
    'CRITICAL SUCCESS': 'proud',
    'SUCCESS': 'pleased',
    'PARTIAL SUCCESS': 'thinking',
    'FAILURE': 'worried',
    'CRITICAL FAILURE': 'wince',
});

const ENDING_FACES = Object.freeze({
    death: 'mourning',
    triumph: 'proud',
    victory: 'proud',
    pyrrhic: 'thinking',
    defeat: 'grim',
    broken: 'grim',
    forfeit: 'grim',
});

const SPRITE_PATH = /^(?:img\/boxes-and-kitties\/[\w./-]{1,160}\.webp|api\/boxes-and-kitties\/gms\/[\w-]{1,64}\/[\w.-]{1,80}|\/?api\/boxes-and-kitties\/art\/asset\/[a-z0-9-]{1,64}(?:\?v=[\w.-]{1,64})?|\/?api\/boxes-and-kitties\/campaigns\/[a-z2-7]{20}\/assets\/[a-z0-9-]{1,40})$/;
const PORTRAIT_PATH = /^\/?api\/boxes-and-kitties\/campaigns\/[a-z2-7]{20}\/(?:portrait|cast\/c-[a-f0-9]{20}\/portrait)(?:\?v=[a-z0-9._-]{1,64})?$/i;

function newestTurn(turns) {
    if (!Array.isArray(turns)) return null;
    return turns.reduce((last, turn) => (Number(turn?.n) > Number(last?.n || 0) ? turn : last), null);
}

export function expressionFor(view) {
    const state = view?.state || {};
    const ending = state.ending?.class;
    if (ending && ENDING_FACES[ending]) return ENDING_FACES[ending];
    if (state.mode === 'battle') return 'grim';
    if (state.phase === 'narrating' || state.phase === 'rerolling') return 'thinking';
    const turn = newestTurn(state.turns);
    return OUTCOME_FACES[turn?.outcome] || 'neutral';
}

export function gmName(gm) {
    const name = gm?.displayName;
    return typeof name === 'string' && name.trim() ? name.trim() : 'The House';
}

export function spriteUrl(path) {
    if (typeof path !== 'string' || !SPRITE_PATH.test(path)) return '';
    return path.startsWith('/') ? path : `/${path}`;
}

/**
 * The sprite for an expression, falling back to neutral, then any sprite.
 */
export function spriteFor(sprites, expression) {
    if (!sprites || typeof sprites !== 'object') return '';
    const direct = spriteUrl(sprites[expression]);
    if (direct) return direct;
    const neutral = spriteUrl(sprites.neutral);
    if (neutral) return neutral;
    for (const value of Object.values(sprites)) {
        const url = spriteUrl(value);
        if (url) return url;
    }
    return '';
}

/**
 * Distinct sprite files, so the table can keep one image per drawing and
 * switch faces without a reload flash.
 */
export function distinctSprites(sprites) {
    const files = new Set();
    for (const expression of GM_EXPRESSIONS) {
        const url = spriteFor(sprites, expression);
        if (url) files.add(url);
    }
    return [...files];
}

export function safePortraitUrl(url) {
    if (typeof url !== 'string' || !url.trim()) return '';
    const trimmed = url.trim();
    const sprite = spriteUrl(trimmed) || spriteUrl(trimmed.replace(/^\/+/, ''));
    if (sprite) return sprite;
    if (PORTRAIT_PATH.test(trimmed)) return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return '';
}

export function personaPortraitOf(view) {
    return safePortraitUrl(view?.persona?.portraitUrl || view?.state?.persona?.portraitUrl || view?.frozen?.persona?.portraitUrl);
}

/**
 * Resolve generated/assigned Persona sprite art (`pc:<expr>` -> `pc:neutral` -> any approved `pc:*`).
 */
export function personaSpriteArtOf(view, expression = 'neutral') {
    const expr = String(expression ?? '').trim().toLowerCase() || 'neutral';
    const actorSprites = view?.art?.actorSprites;
    if (actorSprites && typeof actorSprites === 'object') {
        const pcMap = actorSprites.pc && typeof actorSprites.pc === 'object' ? actorSprites.pc : null;
        const candidates = [
            pcMap?.[expr],
            actorSprites[`pc:${expr}`],
            pcMap?.neutral,
            actorSprites['pc:neutral'],
        ];
        if (pcMap) {
            for (const value of Object.values(pcMap)) candidates.push(value);
        }
        for (const [key, value] of Object.entries(actorSprites)) {
            if (key.startsWith('pc:')) candidates.push(value);
        }
        for (const candidate of candidates) {
            const safe = safePortraitUrl(candidate);
            if (safe) return safe;
        }
    }
    const assets = view?.assets;
    if (assets && typeof assets === 'object') {
        const direct = [assets[`pc:${expr}`], assets['pc:neutral']];
        for (const entry of direct) {
            const url = typeof entry === 'string' ? entry : (entry?.url || entry?.path || '');
            const safe = safePortraitUrl(url);
            if (safe) return safe;
        }
    }
    return '';
}

export function hasPersonaSpriteArt(view) {
    return Boolean(personaSpriteArtOf(view));
}

export function personaSpriteOf(view, expression = 'neutral') {
    return personaSpriteArtOf(view, expression) || personaPortraitOf(view);
}
