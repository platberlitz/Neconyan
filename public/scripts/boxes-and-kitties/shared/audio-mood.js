const clockUrgent = clock => Number(clock?.max) > 0 && (Number(clock?.now) || 0) >= clock.max * 0.75;
export const AUDIO_MOODS = Object.freeze(['hall', 'story', 'tension', 'battle', 'boss', 'epilogue']);

export const MOOD_TITLES = Object.freeze({
    hall: 'Hall',
    story: 'Exploration',
    tension: 'Mystery and tension',
    battle: 'Battle',
    boss: 'Showdown',
    epilogue: 'Epilogue',
});

/** A mood with no track of its own plays its neighbour's music. */
export const MOOD_BORROW = Object.freeze({ tension: 'story', boss: 'battle', epilogue: 'hall' });

export const MOOD_CROSSFADE_MS = Object.freeze({ hall: 2500, story: 2500, tension: 2500, battle: 1500, boss: 1500, epilogue: 3000 });

/** Story and tension swap only after the new mood has held this long, so music does not flicker. */
export const MOOD_HOLD_MS = 8000;

export const GENRE_FAMILIES = Object.freeze({
    fantasy: Object.freeze(['high-fantasy', 'dark-fantasy', 'wuxia']),
    horror: Object.freeze(['cosmic-horror', 'gothic-horror']),
    future: Object.freeze(['cyberpunk', 'space-opera', 'post-apocalypse']),
    intrigue: Object.freeze(['noir-detective', 'cosy-mystery', 'heist-caper', 'urban-fantasy']),
    frontier: Object.freeze(['weird-west', 'pirate-seas', 'steampunk', 'survival-wilderness']),
});

const HALL_SCREENS = new Set(['hall', 'setup', 'studio', 'asset-studio', 'art-packs', 'chronicle']);
const TENSE_CUES = new Set(['tense', 'grim', 'dread', 'danger', 'ominous']);
const SETTLED_PHASES = new Set(['ending', 'sealed']);

export function familyForGenre(genre, families = GENRE_FAMILIES) {
    if (typeof genre !== 'string' || !genre) return '';
    for (const [family, genres] of Object.entries(families || {})) {
        if (Array.isArray(genres) && genres.includes(genre)) return family;
    }
    return '';
}

function inBattle(state) {
    return state?.mode === 'battle' && Boolean(state.battle);
}

function bossFight(state) {
    const battle = state.battle || {};
    const foes = (battle.actors || []).filter(actor => actor && actor.side !== 'party' && actor.kind !== 'pc' && actor.kind !== 'member');
    if (foes.some(actor => actor.role === 'boss')) return true;
    if (battle.frame === 'showdown' && foes.some(actor => actor.role === 'elite')) return true;
    return Boolean(state.choices?.finale);
}

function lowHealth(sheet) {
    const max = Number(sheet?.health?.max) || 0;
    const now = Number(sheet?.health?.now);
    return max > 0 && Number.isFinite(now) && now > 0 && now <= max / 3;
}

/**
 * The music mood for what is on screen. `screen` is the mode's view name ('hall', 'table',
 * 'ending', ...); `view` is the Table payload when one is open.
 */
export function moodForView(screen, view) {
    const state = view?.state || {};
    if (screen === 'ending' || state.status === 'ending' || SETTLED_PHASES.has(state.phase)) return 'epilogue';
    if (!screen || HALL_SCREENS.has(screen)) return 'hall';
    if (inBattle(state)) return bossFight(state) ? 'boss' : 'battle';
    const cue = String(state.scene?.artCue?.mood || '').toLowerCase();
    if (TENSE_CUES.has(cue) || clockUrgent(state.clocks?.doom) || lowHealth(state.sheet) || state.choices?.finale || state.kamige?.testimony?.open) return 'tension';
    return 'story';
}

/** True when moving between these moods should wait out the hold time. */
export function moodNeedsHold(from, to) {
    return (from === 'story' && to === 'tension') || (from === 'tension' && to === 'story');
}

function tierOf(track, genre, family) {
    if (genre && Array.isArray(track.genres) && track.genres.includes(genre) && track.family !== 'essentials' && track.family !== 'core') return 0;
    if (family && track.family === family) return 1;
    if (track.family === 'essentials') return 2;
    if (track.family === 'core') return 3;
    return 4;
}

function tracksForMood(tracks, mood) {
    return tracks.filter(track => track?.kind === 'music' && track.url
        && (Array.isArray(track.moods) ? track.moods.includes(mood) : track.mood === mood));
}

/**
 * Picks the music for a mood: the campaign's genre first, then its family, then the essentials
 * pack, then the bundled core loop. `rotation` turns through equally good tracks in a fixed order.
 */
export function pickMusic(tracks, { mood, genre = '', families = GENRE_FAMILIES, rotation = 0 } = {}) {
    const list = Array.isArray(tracks) ? tracks : [];
    const family = familyForGenre(genre, families);
    let wanted = AUDIO_MOODS.includes(mood) ? mood : 'story';
    let candidates = tracksForMood(list, wanted);
    let borrowed = false;
    if (!candidates.length && MOOD_BORROW[wanted]) {
        wanted = MOOD_BORROW[wanted];
        candidates = tracksForMood(list, wanted);
        borrowed = true;
    }
    if (!candidates.length) return null;
    const best = Math.min(...candidates.map(track => tierOf(track, genre, family)));
    const pool = candidates.filter(track => tierOf(track, genre, family) === best).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const index = ((Math.trunc(Number(rotation)) || 0) % pool.length + pool.length) % pool.length;
    const track = pool[index];
    const shared = Boolean(track.mood) && track.mood !== mood;
    return { track, mood, playedAs: shared ? track.mood : wanted, borrowed: borrowed || shared };
}

/** Tension borrowing the story loop plays it quieter and duller. */
export function moodShaping(mood, borrowed) {
    if (mood === 'tension' && borrowed) return { gainDb: -4, lowPassHz: 1400 };
    if (mood === 'epilogue' && borrowed) return { gainDb: -2, lowPassHz: 0 };
    return { gainDb: 0, lowPassHz: 0 };
}

/** Volume sliders run 0 to 100 in steps of 5; gain follows a squared curve. */
export function sliderGain(value) {
    const n = Math.max(0, Math.min(100, Number(value) || 0)) / 100;
    return n * n;
}

export function dbToGain(db) {
    return 10 ** ((Number(db) || 0) / 20);
}
