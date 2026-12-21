import { plainNarration } from '../prompts/narration-format.js';

// The Story so far: every turn that leaves the kept window is folded in here
// whole, written by code so a replay rebuilds the same text and no turn waits
// on an extra model call (Purrsist 8eb4fb1b). The prompt compiler leaves the
// oldest turns out only when the real context window cannot hold them.

/** Speaker names the reducer can resolve on its own: cast ids and the hero. */
export function storyNames(state) {
    const names = {};
    for (const [id, npc] of Object.entries(state?.npcs ?? {})) {
        if (typeof npc?.name === 'string' && npc.name) names[id] = npc.name;
    }
    const hero = state?.sheet?.name || state?.avatar?.name;
    if (typeof hero === 'string' && hero) names.pc = hero;
    return names;
}

/** One paragraph for one turn: where it happened, what was told, what the hero did and said. */
export function storyTurnText(turn, names = {}) {
    const told = Array.isArray(turn?.lines) && turn.lines.length
        ? plainNarration(turn.lines, names)
        : String(turn?.narration ?? '');
    const body = told.replace(/\s*\n+\s*/g, ' ').trim();
    const place = String(turn?.sceneTitle ?? '').trim();
    const hero = names.pc ?? 'The hero';
    const parts = [`Turn ${turn?.n ?? '?'}${place ? ` (${place})` : ''}: ${body}`];
    const tried = turn?.freeAction?.rawText ?? turn?.freeAction?.text;
    if (typeof tried === 'string' && tried.trim()) parts.push(`${hero} tried: ${tried.trim()}`);
    if (typeof turn?.spoken === 'string' && turn.spoken.trim()) parts.push(`${hero} said: "${turn.spoken.trim()}"`);
    return parts.join(' ');
}

/**
 * The summary with these turns appended, oldest first. Turns it already
 * covers (an accepted AI summary reaches past the kept window) are skipped,
 * and its source stays with the text it describes.
 */
export function foldTurns(summary, turns, names = {}) {
    const covered = Number(summary?.throughTurn) || 0;
    const list = (Array.isArray(turns) ? turns : []).filter(turn => turn && (Number(turn.n) || 0) > covered);
    if (!list.length) return summary ?? { text: '', throughTurn: 0 };
    const text = [String(summary?.text ?? '').trim(), ...list.map(turn => storyTurnText(turn, names))]
        .filter(Boolean)
        .join('\n\n');
    const through = Math.max(covered, ...list.map(turn => Number(turn?.n) || 0));
    return { ...summary, text, throughTurn: through };
}

/**
 * True when a saved state lost turns from the kept window before the Story
 * so far was written, so a replay of the log can fill it in.
 */
export function needsStoryBackfill(state, events) {
    if (String(state?.summary?.text ?? '').trim()) return false;
    const kept = Array.isArray(state?.turns) ? state.turns.length : 0;
    const narrated = (Array.isArray(events) ? events : []).reduce((count, record) => count + (record?.type === 'turn.narrated' ? 1 : 0), 0);
    return narrated > kept;
}
