/** Every sound-effect cue the Table can ask for. `fallback` names the cue played when a pack is missing. */
export const SFX_CUES = Object.freeze([
    { id: 'ui-tap', group: 'interface', label: 'Soft tap' },
    { id: 'ui-open', group: 'interface', label: 'Open' },
    { id: 'ui-close', group: 'interface', label: 'Close' },
    { id: 'ui-back', group: 'interface', label: 'Back', fallback: 'ui-close' },
    { id: 'page-next', group: 'interface', label: 'Page turn' },
    { id: 'page-prev', group: 'interface', label: 'Page back', fallback: 'page-next' },
    { id: 'choice-tap', group: 'choices', label: 'Card tap' },
    { id: 'choice-confirm', group: 'choices', label: 'Choice made' },
    { id: 'choice-deal', group: 'choices', label: 'Cards dealt' },
    { id: 'dice-roll', group: 'dice', label: 'Dice in the box' },
    { id: 'dice-shake', group: 'dice', label: 'Dice shake', fallback: 'dice-roll' },
    { id: 'dice-land', group: 'dice', label: 'Dice settle' },
    { id: 'crit-success', group: 'dice', label: 'Brilliant success' },
    { id: 'success', group: 'dice', label: 'Success cue' },
    { id: 'partial', group: 'dice', label: 'Partial success cue' },
    { id: 'failure', group: 'dice', label: 'Failure cue' },
    { id: 'crit-fail', group: 'dice', label: 'Disaster' },
    { id: 'aside-chime', group: 'story', label: 'Aside' },
    { id: 'callout', group: 'story', label: 'Callout' },
    { id: 'act-break', group: 'story', label: 'Act break', fallback: 'page-next' },
    { id: 'item-equip', group: 'story', label: 'Item used', fallback: 'ui-tap' },
    { id: 'card-place', group: 'story', label: 'Items combined', fallback: 'choice-confirm' },
    { id: 'door-close', group: 'story', label: 'Item refused', fallback: 'ui-close' },
    { id: 'contradiction', group: 'story', label: 'Contradiction found', fallback: 'crit-success' },
    { id: 'heart-event', group: 'story', label: 'Bond change', fallback: 'stinger-level-up' },
    { id: 'ending-triumph', group: 'story', label: 'Happy ending', fallback: 'stinger-victory' },
    { id: 'ending-sorrow', group: 'story', label: 'Sad ending', fallback: 'stinger-defeat' },
    { id: 'save-done', group: 'interface', label: 'Saved', fallback: 'ui-tap' },
    { id: 'error-soft', group: 'interface', label: 'Something went wrong', fallback: 'ui-close' },
    { id: 'battle-start', group: 'battle', label: 'Battle begins' },
    { id: 'battle-hit', group: 'battle', label: 'Hit' },
    { id: 'battle-guard', group: 'battle', label: 'Guard' },
    { id: 'battle-heal', group: 'battle', label: 'Heal' },
    { id: 'battle-crit', group: 'battle', label: 'Critical hit' },
    { id: 'battle-miss', group: 'battle', label: 'Miss' },
    { id: 'battle-spell', group: 'battle', label: 'Spell' },
    { id: 'battle-down', group: 'battle', label: 'Fighter down' },
    { id: 'stinger-victory', group: 'battle', label: 'Victory' },
    { id: 'stinger-defeat', group: 'battle', label: 'Defeat' },
    { id: 'stinger-level-up', group: 'story', label: 'Level up', fallback: 'stinger-victory' },
].map(Object.freeze));

export const SFX_CUE_MAP = Object.freeze(Object.fromEntries(SFX_CUES.map(cue => [cue.id, cue])));

/** Small interface clicks that 'Fewer sounds' leaves out. */
export const QUIET_CUES = Object.freeze(new Set(['ui-tap', 'ui-open', 'ui-close', 'ui-back', 'page-next', 'page-prev', 'choice-tap', 'choice-deal', 'dice-land', 'save-done']));

const OUTCOME_CUES = Object.freeze({
    'CRITICAL SUCCESS': 'crit-success',
    SUCCESS: 'success',
    'PARTIAL SUCCESS': 'partial',
    FAILURE: 'failure',
    'CRITICAL FAILURE': 'crit-fail',
});

const BATTLE_CUES = Object.freeze(Object.fromEntries(['hit', 'crit', 'guard', 'heal', 'miss', 'spell', 'down'].map(id => [id, `battle-${id}`])));

/** Table events that each play one cue. */
const EVENT_CUES = Object.freeze({
    __proto__: null,
    'roll-shake': 'dice-shake',
    'roll-land': 'dice-land',
    'item-use': 'item-equip',
    'item-combine': 'card-place',
    'item-refuse': 'door-close',
    choose: 'choice-confirm',
    choices: 'choice-deal',
    tap: 'ui-tap',
    open: 'ui-open',
    close: 'ui-close',
    back: 'ui-back',
    aside: 'aside-chime',
    callout: 'callout',
    'act-break': 'act-break',
    contradiction: 'contradiction',
    bond: 'heart-event',
    'level-up': 'stinger-level-up',
    save: 'save-done',
    error: 'error-soft',
    'battle-start': 'battle-start',
});

const HAPPY_ENDINGS = new Set(['triumph', 'victory']);

/** The cue after following fallbacks until one has a track, or '' when nothing can play. */
export function resolveCue(cue, available) {
    const has = typeof available === 'function' ? available : id => Boolean(available?.has?.(id));
    let current = cue;
    for (let hops = 0; current && hops < 4; hops += 1) {
        if (has(current)) return current;
        current = SFX_CUE_MAP[current]?.fallback || '';
    }
    return '';
}

/** Groups sound-effect tracks by cue, variants in a fixed order. */
export function indexSfx(tracks) {
    const byCue = new Map();
    for (const track of Array.isArray(tracks) ? tracks : []) {
        if (track?.kind !== 'sfx' || !track.cue || !track.url) continue;
        if (!byCue.has(track.cue)) byCue.set(track.cue, []);
        byCue.get(track.cue).push(track);
    }
    for (const list of byCue.values()) {
        list.sort((a, b) => (Number(a.variant) || 0) - (Number(b.variant) || 0) || String(a.id).localeCompare(String(b.id)));
    }
    return byCue;
}

/** Picks the track for a cue; `turn` rotates through variants without randomness. */
export function pickSfx(index, cue, turn = 0) {
    const resolved = resolveCue(cue, index);
    if (!resolved) return null;
    const list = index.get(resolved);
    const n = ((Math.trunc(Number(turn)) || 0) % list.length + list.length) % list.length;
    return list[n];
}

/**
 * The sound cues for a Table event. Each entry is { cue, delayMs }.
 * `fewer` drops the small interface clicks.
 */
export function cuesForEvent(type, data = {}, { fewer = false } = {}) {
    const out = [];
    const add = (cue, delayMs = 0) => {
        if (cue && !(fewer && QUIET_CUES.has(cue))) out.push({ cue, delayMs });
    };
    switch (type) {
        case 'roll':
            add('dice-roll');
            add(OUTCOME_CUES[String(data.outcome || '').toUpperCase()], 650);
            break;
        case 'roll-stamp': add(OUTCOME_CUES[String(data.outcome || '').toUpperCase()]); break;
        case 'page': add(data.direction < 0 ? 'page-prev' : 'page-next'); break;
        case 'battle': add(BATTLE_CUES[data.kind]); break;
        case 'battle-end': {
            const result = String(data.result || '');
            if (result === 'victory' || result === 'yielded') add('stinger-victory');
            else if (result === 'defeat' || result === 'captured') add('stinger-defeat');
            break;
        }
        case 'ending': add(data.class === 'quiet' ? 'page-next' : HAPPY_ENDINGS.has(data.class) ? 'ending-triumph' : 'ending-sorrow'); break;
        default: add(EVENT_CUES[type]); break;
    }
    return out;
}

const battleOf = view => (view?.state?.mode === 'battle' && view.state.battle) || null;

const SPELL_WORDS = /\b(?:spell|cast|casts|hex|curse|arcane|magic|ritual|incant|conjur|bolt|blast)\w*/i;

function battleKind(was, now) {
    const report = now.report;
    const fresh = report && (report.round !== was.report?.round || now.round !== was.round);
    const before = new Map((was.actors || []).map(actor => [actor.id, actor]));
    let lost = false, gained = false, down = false;
    for (const actor of now.actors || []) {
        const old = before.get(actor.id);
        if (!old) continue;
        const from = Number(old.hp) || 0, to = Number(actor.hp) || 0;
        if ((actor.downed && !old.downed) || (to <= 0 && from > 0)) down = true;
        else if (to < from) lost = true;
        else if (to > from) gained = true;
    }
    if (down) return 'down';
    const actions = fresh ? report.actions || [] : [];
    const outcome = action => String(action.outcome || '').toLowerCase().replace(/_/g, ' ');
    if (actions.some(action => outcome(action) === 'critical success')) return 'crit';
    if (actions.some(action => SPELL_WORDS.test(`${action.verb || ''} ${action.detail || ''}`))) return 'spell';
    if (lost) return 'hit';
    if (gained) return 'heal';
    const cues = Object.values(now.cues || {});
    if (fresh && cues.includes('guard')) return 'guard';
    if (actions.length && actions.every(action => /fail/.test(outcome(action)))) return 'miss';
    return '';
}

/** Sound events implied by moving between table views. Rolls, choices and page turns come from the table itself. */
export function viewEvents(prev, next) {
    if (!prev?.state || !next?.state || prev.id !== next.id) return [];
    const out = [];
    const was = battleOf(prev), now = battleOf(next);
    if (!was && now) out.push({ type: 'battle-start', data: {} });
    if (was && now) {
        const kind = battleKind(was, now);
        if (kind) out.push({ type: 'battle', data: { kind } });
    }
    // An act end that gives a level plays the table's level-up stinger instead of its own cue.
    const up = next.state.levels?.latest;
    const levelled = up?.atActEnd && up.key !== prev.state.levels?.latest?.key;
    if (!levelled && prev.state.phase !== 'awaiting-advance' && next.state.phase === 'awaiting-advance') out.push({ type: 'act-break', data: {} });
    if (prev.state.status !== 'ending' && next.state.status === 'ending') {
        const ending = next.state.ending;
        out.push({ type: 'ending', data: { class: ending?.quiet ? 'quiet' : ending?.class || '' } });
    }
    return out;
}
