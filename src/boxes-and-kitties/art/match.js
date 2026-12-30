import {
    ART_MANIFEST,
    ASSET_MAP,
    ENDING_PLATE_IDS,
    GENRE_CORE_BG,
    SCENARIO_COVER_IDS,
    scenarioCoverId,
    uprightUrlFor,
    genreChapterIdFor,
} from './manifest.js';
import { resolveGmAppearance } from './gm-appearance.js';
import { lookKeyFor, ownLook } from '../genres.js';
import { storyBackground } from './story-art.js';
import { isWorkroomPerson, workroomFace } from './workroom-cast.js';
import { houseFaces } from '../rules/house-face.js';
import { canonicalNpcName } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

export function isArtPlaceholder(value) {
    return typeof value === 'string' && value.trim().startsWith('bk-art/');
}

export function hasRealActorArt(actor) {
    if (!actor || typeof actor !== 'object') return false;
    for (const candidate of [actor.portrait, actor.sprite, actor.portraitUrl]) {
        if (typeof candidate !== 'string') continue;
        const trimmed = candidate.trim();
        if (!trimmed || isArtPlaceholder(trimmed)) continue;
        return true;
    }
    return false;
}

const STOP_WORDS = new Set([
    'a', 'an', 'and', 'at', 'by', 'for', 'from', 'in', 'into', 'is', 'it',
    'of', 'on', 'or', 'out', 'over', 'the', 'their', 'this', 'through', 'to',
    'under', 'up', 'with', 'without', 'near', 'past', 'between', 'across',
    'bg', 'gm', 'cover', 'sprite', 'portrait', 'pack', 'scene', 'art', 'image',
    'kittyless', 'safe', 'core', 'battle',
]);

// Curated offline-safe alias map for common place, role and mood phrases.
const TOKEN_ALIASES = Object.freeze({
    tearoom: ['tea', 'shop', 'teahouse', 'parlour'],
    teahouse: ['tea', 'shop', 'tearoom', 'parlour'],
    bakery: ['tea', 'shop', 'parlour', 'cosy'],
    cafe: ['tea', 'shop', 'parlour', 'tavern'],
    tavern: ['tavern', 'inn', 'saloon', 'pub'],
    inn: ['inn', 'tavern', 'saloon', 'pub'],
    pub: ['pub', 'tavern', 'inn', 'saloon'],
    alehouse: ['tavern', 'inn', 'pub'],
    saloon: ['saloon', 'tavern', 'inn'],
    harbour: ['harbour', 'dock', 'port', 'ship', 'sea'],
    harbor: ['harbour', 'dock', 'port', 'ship', 'sea'],
    dock: ['dock', 'harbour', 'port', 'wharf', 'ship'],
    docks: ['dock', 'harbour', 'port', 'wharf', 'ship'],
    wharf: ['wharf', 'dock', 'harbour', 'port'],
    pier: ['pier', 'dock', 'harbour', 'wharf'],
    quay: ['quay', 'dock', 'harbour', 'port'],
    ship: ['ship', 'deck', 'galleon', 'vessel', 'sea'],
    galleon: ['galleon', 'ship', 'deck', 'sea'],
    vessel: ['ship', 'deck', 'galleon'],
    deck: ['deck', 'ship', 'galleon'],
    forest: ['forest', 'woods', 'woodland', 'grove', 'wilderness'],
    woods: ['woods', 'forest', 'woodland', 'wilderness'],
    woodland: ['forest', 'woods', 'wilderness'],
    grove: ['grove', 'forest', 'woods', 'shrine'],
    glade: ['glade', 'forest', 'woods'],
    castle: ['castle', 'throne', 'keep', 'citadel', 'hall'],
    keep: ['keep', 'castle', 'citadel', 'fortress'],
    citadel: ['citadel', 'castle', 'fortress', 'throne'],
    fortress: ['fortress', 'castle', 'citadel', 'keep'],
    throne: ['throne', 'hall', 'castle', 'court'],
    alley: ['alley', 'street', 'backstreet', 'lane', 'neon'],
    backstreet: ['backstreet', 'alley', 'street'],
    street: ['street', 'alley', 'road', 'square'],
    road: ['road', 'path', 'trail', 'street'],
    lane: ['lane', 'alley', 'street', 'village'],
    crypt: ['crypt', 'tomb', 'catacomb', 'graveyard', 'cellar'],
    tomb: ['tomb', 'crypt', 'catacomb', 'graveyard'],
    catacomb: ['catacomb', 'crypt', 'tomb', 'underground'],
    catacombs: ['catacomb', 'crypt', 'tomb', 'underground'],
    graveyard: ['graveyard', 'cemetery', 'crypt', 'tomb'],
    cemetery: ['cemetery', 'graveyard', 'crypt', 'tomb'],
    manor: ['manor', 'mansion', 'estate', 'parlour', 'hall'],
    mansion: ['mansion', 'manor', 'estate', 'hall'],
    parlour: ['parlour', 'manor', 'salon', 'drawing', 'room'],
    parlor: ['parlour', 'manor', 'salon', 'drawing', 'room'],
    vault: ['vault', 'bank', 'museum', 'safe', 'gallery'],
    bank: ['bank', 'vault', 'safe'],
    museum: ['museum', 'gallery', 'vault', 'hall'],
    gallery: ['gallery', 'museum', 'hall'],
    casino: ['casino', 'lounge', 'vault', 'penthouse'],
    bridge: ['bridge', 'command', 'deck', 'crossing'],
    corridor: ['corridor', 'hallway', 'airlock', 'passage'],
    airlock: ['airlock', 'corridor', 'bay', 'station'],
    starship: ['starship', 'bridge', 'corridor', 'airlock', 'station'],
    station: ['station', 'airlock', 'bridge', 'hangar', 'depot'],
    ruin: ['ruins', 'ruin', 'wasteland', 'outpost'],
    ruins: ['ruins', 'ruin', 'wasteland', 'outpost'],
    wasteland: ['wasteland', 'ruins', 'desert', 'badlands'],
    bunker: ['bunker', 'shelter', 'vault', 'outpost'],
    camp: ['camp', 'campfire', 'ridge', 'clearing', 'outpost'],
    campfire: ['campfire', 'camp', 'ridge', 'forest'],
    cave: ['cave', 'cavern', 'grotto', 'underground'],
    cavern: ['cavern', 'cave', 'grotto', 'underground'],
    temple: ['temple', 'shrine', 'monastery', 'courtyard', 'sanctum'],
    shrine: ['shrine', 'temple', 'monastery', 'courtyard'],
    monastery: ['monastery', 'temple', 'shrine', 'courtyard'],
    library: ['library', 'archive', 'study', 'hall'],
    archive: ['archive', 'library', 'study', 'vault'],
    office: ['office', 'precinct', 'study', 'desk'],
    precinct: ['precinct', 'office', 'station'],
    lab: ['lab', 'laboratory', 'workshop', 'foundry'],
    laboratory: ['laboratory', 'lab', 'workshop'],
    workshop: ['workshop', 'foundry', 'lab', 'clockwork'],
    market: ['market', 'bazaar', 'square', 'plaza', 'street'],
    bazaar: ['bazaar', 'market', 'square', 'plaza'],
    village: ['village', 'town', 'square', 'lane'],
    town: ['town', 'village', 'square', 'street'],
    train: ['train', 'carriage', 'rail', 'station'],
    airship: ['airship', 'sky', 'deck', 'zeppelin'],
    foundry: ['foundry', 'workshop', 'boiler', 'factory'],
    // Actor role and archetype aliases
    boss: ['boss', 'overlord', 'villain', 'mastermind', 'captain'],
    overlord: ['boss', 'overlord', 'villain'],
    villain: ['boss', 'villain', 'mastermind'],
    mastermind: ['boss', 'mastermind', 'villain'],
    mage: ['caster', 'mage', 'witch', 'sorcerer', 'occultist'],
    wizard: ['caster', 'mage', 'sorcerer'],
    witch: ['caster', 'witch', 'mage', 'occultist'],
    sorcerer: ['caster', 'sorcerer', 'mage'],
    cultist: ['caster', 'cultist', 'occultist', 'minion'],
    hacker: ['caster', 'hacker', 'netrunner', 'decker'],
    netrunner: ['caster', 'netrunner', 'hacker'],
    alchemist: ['caster', 'alchemist', 'scientist'],
    knight: ['brute', 'knight', 'guard', 'enforcer'],
    guard: ['brute', 'guard', 'enforcer', 'sentinel'],
    enforcer: ['brute', 'enforcer', 'thug', 'bruiser'],
    thug: ['brute', 'thug', 'bruiser', 'enforcer'],
    bruiser: ['brute', 'bruiser', 'thug'],
    golem: ['brute', 'golem', 'mech', 'automaton'],
    mech: ['brute', 'mech', 'golem', 'cyborg'],
    rogue: ['skirmisher', 'rogue', 'assassin', 'scout', 'bandit'],
    assassin: ['skirmisher', 'assassin', 'rogue', 'ninja'],
    scout: ['skirmisher', 'scout', 'ranger', 'sniper'],
    sniper: ['skirmisher', 'sniper', 'gunslinger', 'scout'],
    bandit: ['skirmisher', 'bandit', 'raider', 'outlaw'],
    pirate: ['skirmisher', 'pirate', 'buccaneer', 'raider'],
    gunslinger: ['skirmisher', 'gunslinger', 'duelist', 'outlaw'],
    duelist: ['skirmisher', 'duelist', 'swordsman', 'fencer'],
    spy: ['skirmisher', 'spy', 'infiltrator', 'agent'],
    grunt: ['minion', 'grunt', 'henchman', 'footpad'],
    henchman: ['minion', 'henchman', 'grunt', 'thug'],
    goblin: ['minion', 'goblin', 'imp', 'raider'],
    skeleton: ['minion', 'skeleton', 'undead', 'ghoul'],
    drone: ['minion', 'drone', 'bot', 'automaton'],
    swarm: ['minion', 'swarm', 'horde', 'pack'],
    companion: ['ally', 'companion', 'partner', 'friend'],
    partner: ['ally', 'partner', 'companion'],
    healer: ['ally', 'healer', 'medic', 'cleric'],
    medic: ['ally', 'medic', 'healer', 'doctor'],
    detective: ['ally', 'detective', 'investigator', 'inspector'],
    scholar: ['ally', 'scholar', 'sage', 'archivist'],
    merchant: ['ally', 'merchant', 'trader', 'shopkeeper'],
});

const CONTRADICTION_PAIRS = Object.freeze([
    ['underground', 'sky'],
    ['underground', 'rooftop'],
    ['crypt', 'sky'],
    ['crypt', 'sunlit'],
    ['cave', 'airship'],
    ['underwater', 'desert'],
    ['cosy', 'dread'],
    ['peaceful', 'horror'],
    ['bright', 'abyss'],
    ['sea', 'desert'],
    ['ocean', 'canyon'],
]);

const ROLE_CANONICAL = new Set(['brute', 'minion', 'caster', 'skirmisher', 'boss', 'ally']);

const GENRE_SHORT_PREFIX = new Set([
    'hf', 'df', 'gh', 'ch', 'cm', 'cp', 'so', 'pa',
    'nd', 'ww', 'ps', 'sp', 'uf', 'wx', 'sw', 'hc',
]);

let cachedIndexVersion = null;
let cachedIndex = null;

function versionedAssetUrl(assetId, variant = null) {
    const params = new URLSearchParams();
    if (variant) params.set('variant', variant);
    params.set('v', ART_MANIFEST.artVersion);
    return `/api/boxes-and-kitties/art/asset/${assetId}?${params.toString()}`;
}

export function fnv1a(input) {
    const str = String(input ?? '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}

export function focusToPercent(focus) {
    if (!focus || typeof focus !== 'object') return { x: 50, y: 50 };
    const rawX = Number(focus.x);
    const rawY = Number(focus.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return { x: 50, y: 50 };
    const isFraction = rawX >= 0 && rawX <= 1 && rawY >= 0 && rawY <= 1;
    const x = Math.max(0, Math.min(100, Math.round(isFraction ? rawX * 100 : rawX)));
    const y = Math.max(0, Math.min(100, Math.round(isFraction ? rawY * 100 : rawY)));
    return { x, y };
}

/** Focus in percent, plus the measured head box (`head: { top, h }` as fractions) when the manifest has one. */
function headFocus(asset) {
    const focus = focusToPercent(asset?.focus);
    const top = Number(asset?.head?.top);
    const h = Number(asset?.head?.h);
    if (!(top >= 0 && top < 1 && h > 0 && h <= 1)) return focus;
    return { ...focus, headTop: Math.round(top * 1000) / 10, headH: Math.round(h * 1000) / 10, framing: 'standing' };
}

export function normalisePhrase(text) {
    return String(text ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

export function normaliseTokens(text, { expandAliases = true } = {}) {
    const phrase = normalisePhrase(text);
    if (!phrase) return new Set();
    const raw = phrase.split(' ').filter(Boolean);
    const out = new Set();
    for (const token of raw) {
        if (token.length < 2 || STOP_WORDS.has(token) || GENRE_SHORT_PREFIX.has(token)) continue;
        out.add(token);
        if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) {
            out.add(token.slice(0, -1));
        }
        if (expandAliases) {
            const alias = TOKEN_ALIASES[token] || (token.endsWith('s') ? TOKEN_ALIASES[token.slice(0, -1)] : null);
            if (alias) {
                for (const a of alias) out.add(a);
            }
        }
    }
    for (let i = 0; i < raw.length - 1; i += 1) {
        const joined = `${raw[i]}${raw[i + 1]}`;
        const alias = TOKEN_ALIASES[joined];
        if (alias) {
            out.add(joined);
            for (const a of alias) out.add(a);
        }
    }
    return out;
}

function extractPrefixedTags(tags, prefix) {
    const out = new Set();
    for (const tag of (tags ?? [])) {
        if (typeof tag === 'string' && tag.startsWith(prefix)) {
            const val = normalisePhrase(tag.slice(prefix.length));
            if (val) out.add(val);
        }
    }
    return out;
}

function stripIdPrefix(id) {
    const parts = String(id || '').split('-').filter(Boolean);
    if (parts.length > 2 && (parts[0] === 'bg' || parts[0] === 'arch' || parts[0] === 'comp' || parts[0] === 'boss')) {
        return parts.slice(2).join(' ');
    }
    return parts.join(' ');
}

// Calibrated upper-body/head focal percentages for low or crouching creatures whose
// 512x768 canvas in the signed v1.1.0 art pack carries substantial transparent headroom.
const CREATURE_FOCUS_OVERRIDES = Object.freeze({
    'sp-df-corpse-rat-swarm': Object.freeze({ x: 49, y: 68 }),
    'sp-sw-wolf-pack': Object.freeze({ x: 44, y: 51 }),
    'sp-hf-wyvern-whelp': Object.freeze({ x: 52, y: 48 }),
    'sp-pa-ash-hound': Object.freeze({ x: 30, y: 47 }),
    'sp-ww-bone-coyote': Object.freeze({ x: 29, y: 45 }),
    'sp-gh-gargoyle': Object.freeze({ x: 49, y: 43 }),
    'sp-ww-mine-horror': Object.freeze({ x: 49, y: 38 }),
    'sp-cm-angry-goose': Object.freeze({ x: 50, y: 36 }),
});

function indexAsset(asset) {
    const slugPhrase = normalisePhrase(stripIdPrefix(asset.id));
    const slugTokens = normaliseTokens(slugPhrase, { expandAliases: false });
    const archetypePhrase = normalisePhrase(asset.archetype || '');
    const tags = Array.isArray(asset.tags) ? asset.tags : [];
    const moods = extractPrefixedTags(tags, 'mood-');
    const arenas = extractPrefixedTags(tags, 'arena:');
    const plainTags = tags.filter(t => typeof t === 'string' && !t.startsWith('mood-') && !t.startsWith('arena:') && !t.startsWith('role-'));

    const placeTokens = new Set([
        ...normaliseTokens(slugPhrase),
        ...normaliseTokens(archetypePhrase),
        ...normaliseTokens(plainTags.join(' ')),
        ...normaliseTokens(asset.alt || ''),
    ]);

    const side = tags.includes('ally') || asset.kind === 'companion-portrait' || asset.role === 'ally'
        ? 'ally'
        : (tags.includes('enemy') || asset.kind === 'archetype-sprite' || asset.kind === 'boss-sprite' ? 'enemy' : 'neutral');

    return Object.freeze({
        asset,
        id: asset.id,
        kind: asset.kind,
        genre: asset.genre || null,
        chapter: asset.chapter || null,
        role: asset.role || null,
        side,
        isCore: Boolean(asset.coreFile) || tags.includes('core'),
        coreFile: asset.coreFile || null,
        focus: CREATURE_FOCUS_OVERRIDES[asset.id] || headFocus(asset),
        scenario: asset.scenario || null,
        names: Array.isArray(asset.names) ? asset.names.map(normalisePhrase).filter(Boolean) : [],
        slugPhrase,
        slugTokens,
        archetypePhrase,
        placeTokens,
        moods,
        arenas,
    });
}

export function getArtSearchIndex(manifest = ART_MANIFEST) {
    const version = manifest?.artVersion || 'unknown';
    if (cachedIndex && cachedIndexVersion === version && manifest === ART_MANIFEST) {
        return cachedIndex;
    }
    const entries = (manifest?.assets ?? []).map(indexAsset);
    const byKind = new Map();
    const byId = new Map();
    const coreBgByGenre = new Map();
    const scenarioExpressionsByBase = new Map();
    for (const entry of entries) {
        byId.set(entry.id, entry);
        if (entry.asset?.subkind === 'genre-outfit') continue;
        if (entry.kind === 'scenario-sprite-expression') {
            const baseId = entry.asset?.baseAssetId || '';
            const expr = entry.asset?.expression || '';
            if (baseId && expr) {
                if (!scenarioExpressionsByBase.has(baseId)) scenarioExpressionsByBase.set(baseId, new Map());
                scenarioExpressionsByBase.get(baseId).set(expr, entry);
            }
            continue;
        }
        if (!byKind.has(entry.kind)) byKind.set(entry.kind, []);
        byKind.get(entry.kind).push(entry);
        if (entry.kind === 'background' && entry.genre && entry.coreFile) {
            coreBgByGenre.set(entry.genre, entry);
        }
    }
    const built = Object.freeze({ version, entries, byKind, byId, coreBgByGenre, scenarioExpressionsByBase });
    if (manifest === ART_MANIFEST) {
        cachedIndex = built;
        cachedIndexVersion = version;
    }
    return built;
}

function hasContradiction(queryTokens, candidateTokens) {
    for (const [a, b] of CONTRADICTION_PAIRS) {
        if ((queryTokens.has(a) && candidateTokens.has(b) && !candidateTokens.has(a) && !queryTokens.has(b))
            || (queryTokens.has(b) && candidateTokens.has(a) && !candidateTokens.has(b) && !queryTokens.has(a))) {
            return true;
        }
    }
    return false;
}

function countOverlap(a, b) {
    let count = 0;
    for (const token of a) {
        if (b.has(token)) count += 1;
    }
    return count;
}

function compareScores(a, b) {
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

function pickBestCandidate(candidates, scoreOf, seedKey) {
    let best = null;
    let bestScore = null;
    let bestTie = 0;
    for (const candidate of candidates) {
        const score = scoreOf(candidate);
        if (!score) continue;
        const tie = fnv1a(`${seedKey}|${candidate.id}`);
        if (!best) {
            best = candidate;
            bestScore = score;
            bestTie = tie;
            continue;
        }
        const cmp = compareScores(score, bestScore);
        if (cmp > 0 || (cmp === 0 && (tie < bestTie || (tie === bestTie && candidate.id < best.id)))) {
            best = candidate;
            bestScore = score;
            bestTie = tie;
        }
    }
    return best ? { entry: best, score: bestScore } : null;
}

function allowedGenresFor(descriptor) {
    const genres = [];
    const primary = typeof descriptor?.genre === 'string' && descriptor.genre.trim() ? descriptor.genre.trim() : '';
    const secondary = typeof descriptor?.secondaryGenre === 'string' && descriptor.secondaryGenre.trim() ? descriptor.secondaryGenre.trim() : '';
    if (primary) genres.push(primary);
    if (secondary && secondary !== primary) genres.push(secondary);
    return { primary, secondary, set: new Set(genres) };
}

function chapterReady(entry, installedChapters) {
    if (!entry?.chapter) return false;
    return installedChapters instanceof Set && installedChapters.has(entry.chapter);
}

/**
 * Matches the best backdrop for a public scene/scenario descriptor.
 * Priority (when useArtPacks is true):
 *   1. Compatible semantic match in installed primary or disclosed secondary genre
 *   2. Neutral installed backdrop in primary genre, then secondary genre
 *   3. Bundled core backdrop for primary genre (then secondary genre)
 *   4. null (plain theme)
 * When useArtPacks is false, steps 1 and 2 are skipped cleanly.
 */
export function matchBackdrop({ descriptor = {}, installedChapters = new Set(), useArtPacks = true } = {}) {
    const index = getArtSearchIndex();
    const { primary, secondary, set: allowedGenres } = allowedGenresFor(descriptor);

    if (useArtPacks && allowedGenres.size > 0) {
        const available = (index.byKind.get('background') ?? []).filter(
            entry => allowedGenres.has(entry.genre) && chapterReady(entry, installedChapters),
        );

        if (available.length > 0) {
            const locationName = normalisePhrase(descriptor.locationName || '');
            const locationId = normalisePhrase(descriptor.locationId || '');
            const placeText = [
                descriptor.locationName,
                descriptor.locationId,
                descriptor.heading,
                descriptor.title,
                descriptor.artCue,
                ...(descriptor.locationTags ?? []),
            ].filter(Boolean).join(' ');
            const queryTokens = normaliseTokens(placeText);
            const moodTokens = normaliseTokens([descriptor.mood, descriptor.tone, descriptor.artCue].filter(Boolean).join(' '));
            const arenaTokens = normaliseTokens([
                descriptor.arena,
                descriptor.battleTerrain,
                ...(descriptor.arenaTags ?? []),
            ].filter(Boolean).join(' '));
            const seedKey = `${descriptor.seed || descriptor.id || 'bk'}|${descriptor.locationId || descriptor.heading || 'scene'}`;

            // Step 1: semantic match with lexicographical ranking.
            const semantic = pickBestCandidate(available, entry => {
                if (queryTokens.size > 0 && hasContradiction(queryTokens, entry.placeTokens)) return null;
                const allSlugTokensMatched = entry.slugTokens.size > 0
                    && [...entry.slugTokens].every(token => queryTokens.has(token));
                const exactPhrase = allSlugTokensMatched
                    || (locationName && entry.slugPhrase && (locationName.includes(entry.slugPhrase) || entry.slugPhrase.includes(locationName)))
                    || (locationId && entry.slugPhrase && (locationId.includes(entry.slugPhrase) || entry.slugPhrase.includes(locationId)))
                    ? 1 : 0;
                const placeMatches = countOverlap(queryTokens, entry.placeTokens);
                let arenaMatches = 0;
                for (const arena of entry.arenas) {
                    if (arenaTokens.has(arena) || queryTokens.has(arena)) arenaMatches += 1;
                }
                let moodMatches = 0;
                for (const mood of entry.moods) {
                    if (moodTokens.has(mood) || queryTokens.has(mood)) moodMatches += 1;
                }
                if (exactPhrase === 0 && placeMatches === 0 && arenaMatches === 0 && moodMatches === 0) return null;
                const isPrimary = entry.genre === primary ? 1 : 0;
                return [exactPhrase, placeMatches, arenaMatches, moodMatches, isPrimary];
            }, seedKey);

            if (semantic) {
                return {
                    asset: semantic.entry.asset,
                    assetId: semantic.entry.id,
                    url: versionedAssetUrl(semantic.entry.id),
                    source: 'pack',
                    focus: semantic.entry.focus,
                    genre: semantic.entry.genre,
                    installed: true,
                    matched: true,
                };
            }

            // Step 2: neutral installed backdrop in primary genre, then secondary genre.
            const nonContradictory = available.filter(entry => !hasContradiction(queryTokens, entry.placeTokens));
            const pool = nonContradictory.length > 0 ? nonContradictory : available;
            const primaryPool = pool.filter(entry => entry.genre === primary);
            const fallbackPool = primaryPool.length > 0 ? primaryPool : pool.filter(entry => entry.genre === secondary);
            const neutral = pickBestCandidate(fallbackPool, entry => [entry.genre === primary ? 1 : 0, entry.isCore ? 0 : 1], `${seedKey}|neutral`);
            if (neutral) {
                return {
                    asset: neutral.entry.asset,
                    assetId: neutral.entry.id,
                    url: versionedAssetUrl(neutral.entry.id),
                    source: 'pack',
                    focus: neutral.entry.focus,
                    genre: neutral.entry.genre,
                    installed: true,
                    matched: false,
                };
            }
        }
    }

    // Step 3: bundled core backdrop for primary (then secondary) genre.
    const coreFile = (primary && GENRE_CORE_BG.get(primary)) || (secondary && GENRE_CORE_BG.get(secondary)) || null;
    if (coreFile) {
        const coreGenre = (primary && GENRE_CORE_BG.has(primary)) ? primary : secondary;
        const coreEntry = index.coreBgByGenre.get(coreGenre) || null;
        return {
            asset: coreEntry?.asset ?? null,
            assetId: coreEntry?.id ?? null,
            url: `/img/boxes-and-kitties/core/${coreFile}`,
            source: 'core',
            focus: coreEntry?.focus ?? { x: 50, y: 50 },
            genre: coreGenre,
            installed: false,
            matched: false,
        };
    }

    // Step 4: plain theme (no random unrelated genre).
    return null;
}

function inferActorRole(actor, queryTokens) {
    const explicit = normalisePhrase(actor?.role || '');
    if (ROLE_CANONICAL.has(explicit)) return explicit;
    if (actor?.boss === true || actor?.tier === 'boss') return 'boss';
    for (const role of ['boss', 'caster', 'brute', 'skirmisher', 'minion']) {
        if (queryTokens.has(role)) return role;
    }
    return '';
}

function inferActorSide(actor) {
    const side = normalisePhrase(actor?.side || '');
    if (side === 'ally' || side === 'party' || side === 'player') return 'ally';
    if (side === 'enemy' || side === 'foe' || side === 'hostile') return 'enemy';
    const kind = normalisePhrase(actor?.kind || '');
    if (kind === 'party' || kind === 'ally' || kind === 'companion' || kind === 'npc' || kind === 'cast') return 'ally';
    if (kind === 'enemy' || kind === 'foe' || kind === 'boss') return 'enemy';
    if (normalisePhrase(actor?.role || '') === 'boss') return 'enemy';
    return 'ally';
}

const GENERIC_ACTOR_TOKENS = new Set([
    'ally', 'party', 'companion', 'member', 'character', 'npc', 'cast', 'guest',
    'starter', 'battle', 'role', 'portrait', 'sprite', 'enemy', 'foe', 'hostile',
    'kittyless', 'safe', 'high', 'fantasy', 'cyberpunk', 'cosy', 'mystery', 'sci',
    'fi', 'space', 'opera', 'cosmic', 'horror', 'urban', 'slice', 'life', 'steampunk',
    'historical', 'noir', 'romance', 'adventure', 'comedy', 'drama', 'dieselpunk',
    'western', 'pirate', 'mythic', 'post', 'apocalyptic',
]);

function stripActorOrdinal(text) {
    return String(text || '')
        .replace(/(?:\s+#?\d+|\s+[IVX]{1,4})$/i, '')
        .trim();
}

function identifyingTokens(tokens) {
    const out = new Set();
    for (const token of tokens) {
        if (!GENERIC_ACTOR_TOKENS.has(token)) out.add(token);
    }
    return out;
}

/**
 * Matches a compatible installed sprite for a public actor (ally, cast NPC, enemy, or boss).
 * Never returns a foe for an ally or an ally for a foe. Returns null when useArtPacks is false.
 * When allowBestEffort is false (used for party and cast attribution), requires an actual
 * archetype/slug phrase match or non-generic identifying token overlap rather than picking an
 * unrelated portrait by hash.
 */
export function matchActorSprite({
    actor = {},
    descriptor = {},
    installedChapters = new Set(),
    useArtPacks = true,
    allowBestEffort = true,
} = {}) {
    if (!useArtPacks) return null;
    const index = getArtSearchIndex();
    const { primary, secondary, set: allowedGenres } = allowedGenresFor(descriptor);
    if (allowedGenres.size === 0) return null;

    const side = inferActorSide(actor);
    const cleanedName = stripActorOrdinal(actor.name);
    const actorText = [
        cleanedName,
        actor.role,
        actor.archetype,
        actor.title,
        actor.epithet,
        actor.summary,
        actor.trait,
        ...(actor.tags ?? []),
    ].filter(Boolean).join(' ');
    const queryTokens = normaliseTokens(actorText);
    const queryIdentifying = identifyingTokens(queryTokens);
    const desiredRole = inferActorRole(actor, queryTokens);
    const isBoss = side === 'enemy' && desiredRole === 'boss';

    let candidates;
    if (side === 'ally') {
        candidates = (index.byKind.get('companion-portrait') ?? []).filter(
            entry => entry.side === 'ally' && allowedGenres.has(entry.genre) && chapterReady(entry, installedChapters),
        );
    } else {
        const bosses = (index.byKind.get('boss-sprite') ?? []).filter(
            entry => entry.side === 'enemy' && allowedGenres.has(entry.genre) && chapterReady(entry, installedChapters),
        );
        const archetypes = (index.byKind.get('archetype-sprite') ?? []).filter(
            entry => entry.side === 'enemy' && allowedGenres.has(entry.genre) && chapterReady(entry, installedChapters),
        );
        candidates = isBoss ? [...bosses, ...archetypes] : archetypes;
    }

    if (candidates.length === 0) return null;

    const actorPhrase = normalisePhrase([actor.archetype, actor.role, cleanedName].filter(Boolean).join(' '));
    const seedKey = `${descriptor.seed || descriptor.id || 'bk'}|actor|${actor.id || cleanedName || side}`;

    const best = pickBestCandidate(candidates, entry => {
        const bossKindBonus = isBoss && entry.kind === 'boss-sprite' ? 2 : (isBoss ? 0 : 1);
        const exactArchetype = (entry.archetypePhrase && actorPhrase.includes(entry.archetypePhrase))
            || (entry.slugPhrase && actorPhrase.includes(entry.slugPhrase))
            ? 1 : 0;
        const exactRole = desiredRole && entry.role === desiredRole ? 1 : 0;
        const entryIdentifying = identifyingTokens(entry.placeTokens);
        const identifyingOverlap = countOverlap(queryIdentifying, entryIdentifying);
        const tokenMatches = countOverlap(queryTokens, entry.placeTokens);
        if (!allowBestEffort && exactArchetype === 0 && identifyingOverlap === 0) {
            return null;
        }
        const primaryGenre = entry.genre === primary ? 1 : (entry.genre === secondary ? 0 : -1);
        return [bossKindBonus, exactArchetype, exactRole, identifyingOverlap, tokenMatches, primaryGenre];
    }, seedKey);

    if (!best) return null;
    return {
        asset: best.entry.asset,
        assetId: best.entry.id,
        url: `api/boxes-and-kitties/art/asset/${best.entry.id}`,
        source: 'pack',
        genre: best.entry.genre,
        role: best.entry.role,
        focus: best.entry.focus ?? { x: 50, y: 20 },
    };
}

/**
 * Matches sanitised preview art for a scenario card or setup draft using only public fields.
 */
export function matchScenarioArt({ scenario = {}, installedChapters = new Set(), useArtPacks = true } = {}) {
    if (!scenario || typeof scenario !== 'object') return null;
    const primary = scenario.genre || '';
    const secondary = scenario.secondaryGenre || '';
    const coverChapter = ASSET_MAP.get(SCENARIO_COVER_IDS[scenario.id])?.chapter;
    const chapter = coverChapter === `story-${scenario.id}` ? coverChapter : genreChapterIdFor(primary);
    const chapterInstalled = Boolean(chapter && installedChapters.has(chapter));
    const coversInstalled = installedChapters.has('covers');

    // Exact bundled cover only for known bundled scenarios when covers pack is installed and art packs are enabled.
    const coverAssetId = useArtPacks ? scenarioCoverId(scenario.id, installedChapters) : null;

    const backdrop = matchBackdrop({
        descriptor: {
            id: scenario.id || 'scenario',
            genre: primary,
            secondaryGenre: secondary,
            title: scenario.title || '',
            heading: scenario.pitch || scenario.hook || '',
            locationName: scenario.locationName || '',
            artCue: scenario.artCue || '',
            mood: scenario.tone || scenario.mood || '',
        },
        installedChapters,
        useArtPacks,
    });

    const coverUrl = coverAssetId
        ? versionedAssetUrl(coverAssetId)
        : (backdrop?.url ?? null);
    const coverPhoneUrl = coverAssetId ? versionedAssetUrl(coverAssetId, 'phone') : null;

    return {
        coverUrl,
        coverPhoneUrl,
        coverAssetId,
        bgUrl: backdrop?.url ?? null,
        bgAssetId: backdrop?.assetId ?? null,
        bgSource: backdrop?.source ?? null,
        focus: backdrop?.focus ?? { x: 50, y: 50 },
        chapter,
        installed: Boolean((useArtPacks && chapterInstalled) || coverAssetId),
        chapterInstalled,
        coversInstalled,
        useArtPacks: Boolean(useArtPacks),
    };
}

function hasPublicActorIdentity(entry) {
    return Boolean(
        (typeof entry?.name === 'string' && entry.name.trim())
        || (typeof entry?.role === 'string' && entry.role.trim())
        || (typeof entry?.archetype === 'string' && entry.archetype.trim())
        || (typeof entry?.title === 'string' && entry.title.trim()),
    );
}

function collectPublicCast(state, world = null) {
    const out = [];
    const seen = new Set();
    const castObj = state?.cast;
    if (castObj && typeof castObj === 'object' && !Array.isArray(castObj)) {
        for (const [id, entry] of Object.entries(castObj)) {
            if (!entry || typeof entry !== 'object') continue;
            const cleanId = entry.id || id;
            if (!cleanId || seen.has(cleanId) || !hasPublicActorIdentity(entry)) continue;
            seen.add(cleanId);
            out.push({ ...entry, id: cleanId, kind: 'cast', side: entry.side || 'ally' });
        }
    }
    const disclosed = new Set([
        ...(Array.isArray(state?.met) ? state.met : []),
        ...(Array.isArray(state?.scene?.npcsPresent) ? state.scene.npcsPresent : []),
    ]);
    const people = state?.register?.people ?? {};
    const worldCast = Array.isArray(world?.sealed?.cast) ? world.sealed.cast : [];
    // Keep hostile cast entries typed as enemies so pack boss/foe art can match them.
    for (const entry of worldCast) {
        if (!entry || typeof entry !== 'object') continue;
        const cleanId = entry.id;
        if (!cleanId || seen.has(cleanId) || !disclosed.has(cleanId)) continue;
        if (!hasPublicActorIdentity(entry)) continue;
        seen.add(cleanId);
        out.push({
            id: cleanId,
            name: canonicalNpcName(people[cleanId]?.name, entry.name, cleanId),
            role: people[cleanId]?.role || entry.role || '',
            archetype: entry.archetype || '',
            title: entry.title || '',
            epithet: entry.epithet || '',
            portrait: entry.portrait || '',
            sprite: entry.sprite || '',
            tags: Array.isArray(entry.tags) ? entry.tags : [],
            kind: 'cast',
            side: entry.side || (entry.disposition === 'hostile' ? 'enemy' : 'ally'),
        });
    }
    for (const id of disclosed) {
        if (seen.has(id)) continue;
        const person = people[id];
        if (!person) continue;
        const name = canonicalNpcName(person.name, id);
        const role = person.role || '';
        if (!hasPublicActorIdentity({ name, role })) continue;
        seen.add(id);
        out.push({
            id, name, role, archetype: '', title: '', epithet: '', portrait: '', sprite: '', tags: [], kind: 'cast', side: 'ally',
        });
    }
    return out;
}

function collectPublicParty(state) {
    const out = [];
    const party = state?.party;
    if (!party || typeof party !== 'object') return out;
    const members = party.members && typeof party.members === 'object' ? party.members : {};
    const ids = [...new Set([...(party.active ?? []), ...(party.reserve ?? [])])];
    for (const id of ids) {
        const entry = members[id];
        if (!entry || typeof entry !== 'object') continue;
        if (entry.gm) continue;
        out.push({ ...entry, id: entry.id || id, kind: 'party', side: 'ally' });
    }
    return out;
}

function isFoeSide(side) {
    const clean = normalisePhrase(side || '');
    return clean === 'foe' || clean === 'enemy' || clean === 'hostile';
}

function isAllySide(side) {
    const clean = normalisePhrase(side || '');
    return clean === 'party' || clean === 'ally' || clean === 'player';
}

function collectPublicEnemies(state) {
    const out = [];
    const battle = state?.battle || state?.current?.battleClose?.snapshot;
    if (!battle || typeof battle !== 'object') return out;
    const actors = battle.actors && typeof battle.actors === 'object' ? Object.values(battle.actors) : [];
    const foes = Array.isArray(battle.enemies) ? battle.enemies : [];
    const seen = new Set();
    for (const actor of actors) {
        if (!actor || typeof actor !== 'object') continue;
        if (isAllySide(actor.side)) continue;
        if (actor.side && !isFoeSide(actor.side)) continue;
        if (!actor.side && actor.kind !== 'foe' && actor.kind !== 'enemy' && actor.kind !== 'boss') continue;
        const id = actor.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ ...actor, id, kind: 'enemy', side: 'enemy' });
    }
    for (const actor of foes) {
        if (!actor || typeof actor !== 'object') continue;
        if (isAllySide(actor.side)) continue;
        if (actor.side && !isFoeSide(actor.side)) continue;
        const id = actor.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ ...actor, id, kind: 'enemy', side: 'enemy' });
    }
    return out;
}

function actorFocusEntry(focus, framing = 'standing') {
    const x = Number.isFinite(Number(focus?.x)) ? Math.round(Number(focus.x)) : 50;
    const y = Number.isFinite(Number(focus?.y)) ? Math.round(Number(focus.y)) : 20;
    const resolvedFraming = typeof focus?.framing === 'string' && focus.framing
        ? focus.framing
        : (y >= 34 ? 'creature' : framing);
    const entry = { x, y, framing: resolvedFraming };
    if (focus?.headH > 0) Object.assign(entry, { headTop: focus.headTop, headH: focus.headH });
    return entry;
}

/**
 * Combat poses whose raised weapon or tail pushes the face out of the battle frame; these keep the neutral picture.
 * Found by looking at every combat pose in the real battle card, because the manifest has no head box per pose.
 */
const OFF_FRAME_POSES = /\/sc-(?:ashfall-road-sparrow|crown-of-thistles-hill-troll|salt-and-thunder-mister-barnacle)-combat-ready$/;

/** The combat face for someone in the current battle: struck by the same rule the battle screen uses. */
function combatFace(fighter, expressions) {
    if (!fighter || !expressions) return null;
    const struck = fighter.alive === false || Boolean(fighter.downed)
        || (Number(fighter.hpMax) > 0 && Number(fighter.hp) <= Number(fighter.hpMax) * 0.4);
    const url = expressions[struck ? 'combat-struck' : 'combat-ready'] ?? null;
    return url && !OFF_FRAME_POSES.test(url) ? url : null;
}

/**
 * A bundled scenario's own sprite for one of its people, matched by the
 * scenario id and the person's exact in-game name. Nothing else can use it.
 */
// Authored third-encounter pursuit skirmishers whose encounter names differ from their scenario portrait names.
// Scoped strictly to each scenario and its numbered skirmisher pair (1 or 2).
const SCENARIO_PURSUIT_SPRITE_ALIASES = Object.freeze({
    'the-glass-vault': Object.freeze({ 'rival crew': 'rival crew thief' }),
    'murder-at-wren-cottage': Object.freeze({ 'sharp tongued heiress': 'pemberton sister' }),
    'the-quiet-between-stars': Object.freeze({ 'bounty hunter': 'hired hunter' }),
    'blackwater-manor': Object.freeze({ 'wailing shade': 'drowned heir' }),
});

function scenarioSpriteAlias(scenarioId, rawName) {
    const table = SCENARIO_PURSUIT_SPRITE_ALIASES[scenarioId];
    if (!table || !rawName) return '';
    const trimmed = normalisePhrase(rawName);
    if (table[trimmed]) return table[trimmed];
    const numbered = trimmed.match(/^(.+?)\s+[12]$/);
    return numbered ? (table[numbered[1]] ?? '') : '';
}

export function matchScenarioSprite({ actor, scenarioId, installedChapters, useArtPacks = true, index = getArtSearchIndex() } = {}) {
    if (!useArtPacks || !scenarioId || !actor?.name) return null;
    const raw = normalisePhrase(actor.name);
    const name = normalisePhrase(stripActorOrdinal(actor.name));
    const alias = scenarioSpriteAlias(scenarioId, raw);
    const list = index.byKind.get('scenario-sprite') ?? [];
    const entry = list.find(item => item.scenario === scenarioId && item.names.includes(name) && chapterReady(item, installedChapters))
        || (alias ? list.find(item => item.scenario === scenarioId && item.names.includes(alias) && chapterReady(item, installedChapters)) : null);
    if (!entry) return null;
    const exprMap = index.scenarioExpressionsByBase?.get(entry.id);
    const expressions = {};
    if (exprMap) {
        for (const [expr, exprEntry] of exprMap.entries()) {
            if (chapterReady(exprEntry, installedChapters)) {
                expressions[expr] = `api/boxes-and-kitties/art/asset/${exprEntry.id}`;
            }
        }
    }
    return {
        asset: entry.asset,
        assetId: entry.id,
        url: `api/boxes-and-kitties/art/asset/${entry.id}`,
        source: 'pack',
        focus: entry.focus,
        ...(Object.keys(expressions).length ? { expressions } : {}),
    };
}

// Which downloaded pictures suit each sort of target the story model picks for.
export const ART_PICK_KINDS = Object.freeze({
    scene: Object.freeze(['background']),
    ally: Object.freeze(['companion-portrait']),
    foe: Object.freeze(['archetype-sprite', 'boss-sprite']),
});

// Foes are keyed by name, because battles reuse their actor ids and a numbered
// group shares one picture. `who` tells a changed place or person apart.
function actorPickTarget(actor) {
    const type = inferActorSide(actor) === 'enemy' ? 'foe' : 'ally';
    const who = normalisePhrase(stripActorOrdinal(actor.name || actor.role || actor.archetype || ''));
    const key = type === 'foe' ? `foe:${who.replaceAll(' ', '-').slice(0, 80)}` : `ally:${actor.id}`;
    return { key, type, who };
}

function scenePickTarget(scene) {
    const heading = normalisePhrase(scene?.title || scene?.heading || '').slice(0, 160);
    return scene?.location
        ? { key: `location:${scene.location}`, type: 'scene', who: '' }
        : { key: 'scene', type: 'scene', who: heading };
}

/** The model's pick for a target: undefined when undecided or no longer installed, null for none. */
function pickedEntry(target, artPicks, installedChapters) {
    const record = artPicks && Object.hasOwn(artPicks, target.key) ? artPicks[target.key] : null;
    if (!record || record.who !== target.who) return undefined;
    if (record.id === null) return null;
    const entry = getArtSearchIndex().byId.get(record.id);
    return entry && ART_PICK_KINDS[target.type].includes(entry.kind) && chapterReady(entry, installedChapters) ? entry : undefined;
}

function pickedBackdrop({ scene, artPicks, descriptor, installedChapters }) {
    const entry = pickedEntry(scenePickTarget(scene), artPicks, installedChapters);
    if (entry === undefined) return undefined;
    if (entry === null) return matchBackdrop({ descriptor, installedChapters, useArtPacks: false });
    return {
        asset: entry.asset,
        assetId: entry.id,
        url: versionedAssetUrl(entry.id),
        source: 'pack',
        focus: entry.focus ?? { x: 50, y: 50 },
        genre: entry.genre,
        installed: true,
        matched: true,
    };
}

/**
 * The place and people on stage whose downloaded picture the story model may
 * choose: only kinds that are not drawn automatically, and nobody who already
 * has their own picture. Uses only public campaign/state fields.
 */
export function artPickTargets({ campaign = {}, state = {}, world = null, installedChapters = new Set(), assetsManifest = null } = {}) {
    if (state?.table?.useArtPacks === false || ownLook(campaign?.frozen, state?.table)) return [];
    const targets = new Map();
    const manual = slot => {
        const ref = state?.assets?.[slot];
        return Boolean(ref?.url && !ref.auto && !assetsManifest?.items?.[ref.assetId]?.auto);
    };
    const describe = parts => [...new Set(parts.flat().filter(part => typeof part === 'string' && part.trim()).map(part => part.trim()))].join('; ');
    if (state?.table?.autoArt?.backgrounds !== true) {
        const scene = state?.scene ?? {};
        const target = scenePickTarget(scene);
        const place = (world?.sealed?.locations ?? []).find(entry => entry.id === scene.location);
        const text = describe([scene.locationName || place?.name, scene.title, scene.heading, scene.artCue, scene.mood || state?.turns?.at?.(-1)?.mood]);
        const drawnForStory = storyBackground({ state, storyId: campaign?.frozen?.scenario?.id, installedChapters });
        if (text && !drawnForStory && !manual(target.key) && !manual('scene')) targets.set(target.key, { ...target, text });
    }
    if (state?.table?.autoArt?.sprites !== true) {
        const scenarioId = campaign?.frozen?.scenario?.id || null;
        for (const [kind, actors] of [
            ['party', collectPublicParty(state)],
            ['enemy', collectPublicEnemies(state)],
            ['cast', collectPublicCast(state, world)],
        ]) {
            for (const actor of actors) {
                const target = actorPickTarget(actor);
                if (!target.who || targets.has(target.key) || hasRealActorArt(actor) || manual(`${kind}:${actor.id}`)) continue;
                if (isWorkroomPerson(actor, campaign?.frozen?.storyGenders)
                    || matchScenarioSprite({ actor, scenarioId, installedChapters })) continue;
                const text = describe([stripActorOrdinal(actor.name), actor.role, actor.archetype, actor.title, actor.epithet, actor.summary, actor.trait, actor.tags ?? []]);
                targets.set(target.key, { ...target, text });
            }
        }
    }
    return [...targets.values()];
}

/**
 * Matches scene backdrop, cover, ending plate, actor sprites, actorFocus, and read-compat battleSprites for an active campaign.
 * Uses only public campaign/state fields (never sealed spoilers).
 */
export function matchCampaignArt({
    campaign = {},
    state = {},
    world = null,
    installedChapters = new Set(),
    useArtPacks = true,
    assetsManifest = [],
    gmAppearance = null,
    artIndex = null,
    artPicks = null,
} = {}) {
    // An own look never borrows a pack's stage, portraits or outfits.
    const own = ownLook(campaign?.frozen, state?.table);
    const genre = own ? '' : campaign?.frozen?.genre || '';
    const wardrobeGenre = lookKeyFor(campaign?.frozen, state?.table) || '';
    const secondaryGenre = own ? '' : campaign?.frozen?.secondaryGenre || '';
    const scenarioId = campaign?.frozen?.scenario?.id || null;
    const chapter = genreChapterIdFor(genre);
    const coversInstalled = installedChapters.has('covers');
    const gmInstalled = installedChapters.has('gm');

    const resolvedGm = gmAppearance ?? resolveGmAppearance({
        gm: campaign?.frozen?.gm ?? null,
        genreKey: wardrobeGenre,
        table: state?.table ?? null,
        assets: state?.assets ?? null,
        assetsManifest,
        campaignId: campaign?.id ?? null,
        installedChapters,
        useArtPacks,
    });

    const latestTurn = Array.isArray(state?.turns) && state.turns.length
        ? state.turns[state.turns.length - 1]
        : null;
    const scene = state?.scene ?? {};
    const battle = state?.battle ?? null;

    const descriptor = {
        id: campaign?.id || 'campaign',
        seed: campaign?.id || 'campaign',
        genre,
        secondaryGenre,
        locationId: scene.location || '',
        locationName: scene.locationName || scene.place || '',
        heading: scene.heading || scene.title || '',
        artCue: scene.artCue || latestTurn?.artCue || '',
        mood: scene.mood || latestTurn?.mood || '',
        arena: battle?.arena || battle?.terrain || '',
        arenaTags: Array.isArray(battle?.tags) ? battle.tags : [],
    };

    // The story model's picks lead for every kind that is not drawn automatically.
    const picksFor = kind => (useArtPacks && !own && state?.table?.autoArt?.[kind] !== true ? artPicks : null);
    const scenePicks = picksFor('backgrounds');
    const spritePicks = picksFor('sprites');
    const picked = scenePicks ? pickedBackdrop({ scene, artPicks: scenePicks, descriptor, installedChapters }) : undefined;
    const matched = picked === undefined ? matchBackdrop({ descriptor, installedChapters, useArtPacks }) : picked;
    const drawnForStory = useArtPacks && !own ? storyBackground({ state, storyId: scenarioId, installedChapters }) : null;
    const backdrop = drawnForStory ?? matched;

    const coverId = useArtPacks ? scenarioCoverId(scenarioId, installedChapters) : null;
    const endingClass = state?.ending?.class || '';
    const storyGenders = campaign?.frozen?.storyGenders ?? null;
    const endingId = useArtPacks && coversInstalled && endingClass && !storyGenders ? (ENDING_PLATE_IDS[endingClass] || null) : null;

    const hasResolvedGmCombat = Boolean(
        (resolvedGm.source === 'pack-genre' || resolvedGm.source === 'saved' || resolvedGm.source === 'pack-base')
        && resolvedGm.combatSprites?.ready
        && resolvedGm.combatSprites?.struck,
    );

    // Semantic sprite matches keyed by public actor slots (unversioned allowlisted sprite paths).
    const actorSprites = {};
    const actorFocus = {};
    const usePackSprites = useArtPacks && !own;
    if (usePackSprites || storyGenders) {
        const groups = [
            ['party', collectPublicParty(state), false],
            ['cast', collectPublicCast(state, world), false],
            ['enemy', collectPublicEnemies(state), true],
        ];
        // A pick of "none" is an answer too: it returns no picture rather than undecided.
        const pickedSprite = actor => {
            const entry = spritePicks ? pickedEntry(actorPickTarget(actor), spritePicks, installedChapters) : undefined;
            if (entry === undefined) return null;
            return entry ? { url: `api/boxes-and-kitties/art/asset/${entry.id}`, focus: entry.focus ?? { x: 50, y: 20 } } : {};
        };
        const fighters = Object.values((battle || state?.current?.battleClose?.snapshot)?.actors ?? {});
        for (const [kind, actors, allowBestEffort] of groups) {
            for (const actor of actors) {
                if (hasRealActorArt(actor)) continue;
                const storyFace = workroomFace(actor, storyGenders, usePackSprites ? installedChapters : null);
                const scenarioFace = usePackSprites
                    ? matchScenarioSprite({ actor, scenarioId, installedChapters, index: artIndex ?? undefined })
                    : null;
                const match = storyFace ?? scenarioFace
                    ?? (usePackSprites && !isWorkroomPerson(actor, storyGenders)
                        ? pickedSprite(actor) ?? matchActorSprite({ actor, descriptor, installedChapters, useArtPacks, allowBestEffort })
                        : null);
                if (match?.url) {
                    const slot = `${kind}:${actor.id}`;
                    actorSprites[slot] = match.url;
                    actorFocus[slot] = actorFocusEntry(match.focus);
                    if (match.expressions) {
                        const fighter = kind === 'enemy' ? actor : kind === 'party' && fighters.find(entry => entry?.id === actor.id);
                        for (const [expr, exprUrl] of Object.entries(match.expressions)) {
                            // The browser fetches listed combat pictures at once, so only those a fight can need are listed.
                            if (expr.startsWith('combat-') && !fighter && (kind !== 'party' || expr !== 'combat-ready')) continue;
                            actorSprites[`${slot}:${expr}`] = exprUrl;
                            actorFocus[`${slot}:${expr}`] = actorFocus[slot];
                        }
                        // The battle screen asks for the plain slot, so that slot wears the combat face meanwhile.
                        const face = combatFace(fighter, match.expressions);
                        if (face) {
                            actorSprites[`${slot}:neutral`] = match.url;
                            actorFocus[`${slot}:neutral`] = actorFocus[slot];
                            actorSprites[slot] = face;
                        }
                    }
                }
            }
        }
        if (usePackSprites && state?.party?.members && typeof state.party.members === 'object') {
            for (const member of Object.values(state.party.members)) {
                const memberGm = String(member?.gm || '').trim().toLowerCase();
                if (!memberGm) continue;
                const memberAppearance = resolveGmAppearance({
                    gm: { id: memberGm, kind: 'bundled' },
                    genreKey: wardrobeGenre,
                    table: { matchGmOutfitToGenre: state?.table?.matchGmOutfitToGenre, useArtPacks },
                    installedChapters,
                    useArtPacks,
                });
                const hasMemberCombat = (memberAppearance.source === 'pack-genre' || memberAppearance.source === 'pack-base')
                    && memberAppearance.combatSprites?.ready
                    && memberAppearance.combatSprites?.struck;
                if (hasMemberCombat) {
                    actorSprites[`gm:${memberGm}:combat-ready`] = memberAppearance.combatSprites.ready;
                    actorFocus[`gm:${memberGm}:combat-ready`] = actorFocusEntry(memberAppearance.combatSprites.readyFocus);
                    actorSprites[`gm:${memberGm}:combat-struck`] = memberAppearance.combatSprites.struck;
                    actorFocus[`gm:${memberGm}:combat-struck`] = actorFocusEntry(memberAppearance.combatSprites.struckFocus);
                }
            }
        }
    }

    const linked = houseFaces(world);
    if (linked.length) {
        const met = new Set([...(state?.met ?? []), ...(state?.scene?.npcsPresent ?? [])]);
        const party = Object.values(state?.party?.members ?? {});
        const fighters = (battle || state?.current?.battleClose?.snapshot)?.actors ?? {};
        for (const person of linked) {
            const members = party.filter(member => member.npcId === person.id || member.id === person.id);
            if (!met.has(person.id) && !members.length) continue;
            const appearance = campaign?.frozen?.gm?.id === person.houseFace ? resolvedGm : resolveGmAppearance({
                gm: { id: person.houseFace, kind: 'bundled' },
                genreKey: wardrobeGenre,
                table: { matchGmOutfitToGenre: state?.table?.matchGmOutfitToGenre },
                installedChapters,
                useArtPacks,
            });
            const storySprite = useArtPacks && !own
                ? matchScenarioSprite({ actor: person, scenarioId, installedChapters, index: artIndex ?? undefined })
                : null;
            const poses = appearance.source === 'core-base' ? {} : {
                'combat-ready': appearance.combatSprites.ready,
                'combat-struck': appearance.combatSprites.struck,
            };
            const expressions = { ...appearance.normalSprites, ...poses, ...storySprite?.expressions };
            const neutral = storySprite?.url || expressions.neutral;
            if (!neutral) continue;
            for (const [slot, fighter] of [
                [`cast:${person.id}`, null],
                ...members.map(member => [`party:${member.id}`, fighters[member.id]]),
            ]) {
                actorSprites[slot] = combatFace(fighter, expressions) || neutral;
                actorFocus[slot] = actorFocusEntry(storySprite?.focus);
                for (const [expression, url] of Object.entries(expressions)) {
                    if (!url || (expression.startsWith('combat-') && !fighter)) continue;
                    actorSprites[`${slot}:${expression}`] = url;
                    actorFocus[`${slot}:${expression}`] = actorFocus[slot];
                }
            }
        }
    }

    if (hasResolvedGmCombat) {
        actorSprites['gm:combat-ready'] = resolvedGm.combatSprites.ready;
        actorFocus['gm:combat-ready'] = actorFocusEntry(resolvedGm.combatSprites.readyFocus);
        actorSprites['gm:combat-struck'] = resolvedGm.combatSprites.struck;
        actorFocus['gm:combat-struck'] = actorFocusEntry(resolvedGm.combatSprites.struckFocus);
    }

    // Legacy read-compatibility battleSprites (resolving GM combat poses from the elected outfit family!).
    let battleSprites = null;
    const gmCombat = hasResolvedGmCombat
        ? {
            ready: resolvedGm.combatSprites.readyVersioned,
            struck: resolvedGm.combatSprites.struckVersioned,
        }
        : null;
    if (useArtPacks || gmCombat) {
        const index = getArtSearchIndex();
        const genres = [genre, secondaryGenre].filter(Boolean);
        const allies = [];
        const foes = [];
        let boss = null;
        if (useArtPacks) {
            for (const g of genres) {
                if (!installedChapters.has(`genre-${g}`)) continue;
                if (!allies.length) {
                    allies.push(...(index.byKind.get('companion-portrait') ?? [])
                        .filter(entry => entry.genre === g)
                        .map(entry => versionedAssetUrl(entry.id)));
                }
                if (!foes.length) {
                    foes.push(...(index.byKind.get('archetype-sprite') ?? [])
                        .filter(entry => entry.genre === g)
                        .map(entry => versionedAssetUrl(entry.id)));
                }
                if (!boss) {
                    const found = (index.byKind.get('boss-sprite') ?? []).find(entry => entry.genre === g);
                    if (found) boss = versionedAssetUrl(found.id);
                }
            }
        }
        if (allies.length || foes.length || boss || gmCombat) {
            battleSprites = { boss, foes, allies, gmCombat };
        }
    }

    return {
        sceneBg: backdrop?.url ?? null,
        sceneBgUpright: uprightUrlFor(backdrop?.assetId),
        sceneBgChapter: chapter,
        sceneBgAssetId: backdrop?.assetId ?? null,
        sceneBgSource: backdrop?.source ?? 'none',
        sceneBgFocal: backdrop?.focus ?? { x: 50, y: 50 },
        sceneBgInstalled: Boolean(backdrop?.installed),
        // An automatic drawing keeps the place it already had before the story's own picture arrived.
        sceneBgKeepsDrawing: Boolean(drawnForStory && !matched?.installed),
        gmInstalled,
        coversInstalled,
        endingPlate: endingId ? versionedAssetUrl(endingId) : null,
        cover: coverId ? versionedAssetUrl(coverId) : null,
        coverUrl: coverId ? versionedAssetUrl(coverId) : null,
        coverPhoneUrl: coverId ? versionedAssetUrl(coverId, 'phone') : null,
        useArtPacks: Boolean(useArtPacks),
        actorSprites,
        actorFocus,
        battleSprites,
        gmAppearance: {
            gmIdentity: resolvedGm.gmIdentity,
            isHouseGm: resolvedGm.isHouseGm,
            genreKey: resolvedGm.genreKey,
            familyKey: resolvedGm.familyKey,
            appearanceKey: resolvedGm.appearanceKey,
            revision: resolvedGm.revision,
            source: resolvedGm.source,
            status: resolvedGm.status,
            chapter: resolvedGm.chapter,
            chapterInstalled: resolvedGm.chapterInstalled,
            needsChapterDownload: resolvedGm.needsChapterDownload,
            packOutfit: resolvedGm.packOutfit,
            matchEnabled: resolvedGm.matchEnabled,
            groupId: resolvedGm.groupId,
            overrideManualGm: Boolean(resolvedGm.overrideManualGm),
            hasManualGm: resolvedGm.hasManualGm,
            savedOutfitsCount: resolvedGm.savedOutfitsCount,
            confirmed: resolvedGm.confirmed,
            wearing: resolvedGm.wearing,
            neutral: resolvedGm.neutral,
            normalSprites: resolvedGm.normalSprites,
            substitutions: resolvedGm.substitutions,
        },
    };
}
