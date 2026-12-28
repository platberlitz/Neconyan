import fs from 'node:fs';
import { isDoomFull } from '../rules/arc.js';
import { ASSET_MAP, uprightUrlFor, versionedAssetUrl } from './manifest.js';

/**
 * Pictures drawn for one bundled story: its places and its story pictures
 * (CGs). The save alone decides what may be shown. Nothing here reads what a
 * model wrote, and nothing needs a field of its own in the save.
 */
const storiesFrom = name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8')).stories;
const STORIES = { ...storiesFrom('./story-pictures.json'), ...storiesFrom('./workroom-pictures.json') };

const storyOf = storyId => (typeof storyId === 'string' && Object.hasOwn(STORIES, storyId) ? STORIES[storyId] : null);
const list = value => (Array.isArray(value) ? value : []);

export const storyIds = () => Object.keys(STORIES);
export const storyChapterId = storyId => `story-${storyId}`;
/** A player's edited copy has an id of its own, so it never borrows these pictures. */
export const storyIdOf = campaign => campaign?.frozen?.scenario?.id ?? null;

/** True once the save proves that this moment has happened. */
export function proofSeen(state, proof, storyId) {
    const [kind, id] = String(proof).split(/:(.*)/s);
    const kamige = state?.kamige;
    switch (kind) {
        case 'battle': return state?.battle?.encounterId === id || list(state?.battles).some(battle => battle?.encounterId === id);
        case 'flag': return state?.flags?.[id] === true;
        case 'finale': return state?.choices?.finale === true;
        // Most defeat pictures show a lost finale, not an early end from Doom.
        // Eleven Carriers shows the same evacuation on either path.
        case 'ending': return state?.ending?.id === id
            && (Boolean(kamige) || !isDoomFull(state)
                || (id === 'end-defeat' && (state.noFights || storyId === 'the-pale-blue-envelope')));
        case 'scene': return kamige?.scene?.id === id || list(kamige?.past).includes(id);
        case 'heart': return Object.values(kamige?.bonds ?? {}).some(bond => list(bond?.events).some(event => event?.id === id));
        case 'deduction':
        case 'testimony': return kamige?.solved?.[id] === 'solved';
        default: return false;
    }
}

/** What the save proves about this very moment, newest first. Older moments never pop up again. */
function currentProofs(state) {
    if (!state || state.ending || (state.status && state.status !== 'active')) return [];
    // Only before the first move, so no other device opens it in the middle of the fight.
    if (state.mode === 'battle') return state.battle?.encounterId && (state.battle.round ?? 1) <= 1 ? [`battle:${state.battle.encounterId}`] : [];
    const proofs = [];
    if (state.choices?.finale === true) proofs.push('finale');
    // A lead may also be solved between two turns, in a talk or with an item.
    const latest = state.turns?.at?.(-1);
    const solved = Object.values(state.adventure?.puzzles ?? {})
        .filter(puzzle => puzzle?.status === 'solved' && [state.turn, latest?.n].includes(puzzle.solvedTurn));
    for (const effect of [...list(latest?.effects), ...solved.flatMap(puzzle => list(puzzle.def?.rewards))]) {
        if (effect?.type === 'flag.set' && effect.id) proofs.push(`flag:${effect.id}`);
    }
    const kamige = state.kamige;
    if (kamige?.scene?.id) {
        if (kamige.verdict?.reason === 'solved') proofs.push(`${kamige.verdict.kind}:${kamige.verdict.id}`);
        for (const bond of Object.values(kamige.bonds ?? {})) {
            for (const event of list(bond?.events)) {
                if (event?.scene === kamige.scene.id) proofs.push(`heart:${event.id}`);
            }
        }
        if (!kamige.scene.closed && !kamige.scene.done?.length) proofs.push(`scene:${kamige.scene.id}`);
    }
    return proofs.filter(proof => proofSeen(state, proof));
}

/** A moment keeps its own id; only the drawing comes from the telling's frozen cast. */
function drawingOf(cg, genders) {
    const assetId = cg.variants?.[genders?.[cg.person]] ?? cg.id;
    if (!ASSET_MAP.has(assetId)) return null;
    return assetId === cg.id ? cg : { ...cg, assetId };
}

function cgFor(storyId, proof, genders) {
    for (const cg of storyOf(storyId)?.cgs ?? []) {
        if (!cg.proof.includes(proof)) continue;
        const drawing = drawingOf(cg, genders);
        if (drawing) return drawing;
    }
    return null;
}

export function currentStoryCg(state, storyId, genders) {
    for (const proof of storyOf(storyId) ? currentProofs(state) : []) {
        const cg = cgFor(storyId, proof, genders);
        if (cg) return cg;
    }
    return null;
}

export function endingStoryCg(state, storyId, genders) {
    const proof = `ending:${state?.ending?.id}`;
    return proofSeen(state, proof, storyId) ? cgFor(storyId, proof, genders) : null;
}

export const storyCgAlt = (storyId, id) => storyOf(storyId)?.cgs
    .find(cg => cg.id === id || Object.values(cg.variants ?? {}).includes(id))?.alt ?? null;

/** Every story picture this save has reached, in story order. */
export function seenStoryCgs(state, storyId, genders) {
    return (storyOf(storyId)?.cgs ?? [])
        .filter(cg => cg.proof.some(proof => proofSeen(state, proof, storyId)))
        .map(cg => drawingOf(cg, genders)).filter(Boolean);
}

/** The place as this story draws it, in the state the save proves. */
export function storyBackground({ state, storyId, installedChapters }) {
    const story = storyOf(storyId);
    if (!story || !installedChapters?.has(storyChapterId(storyId))) return null;
    const rows = story.backgrounds.filter(row => row.place === state?.scene?.location && ASSET_MAP.has(row.id));
    const sceneId = state?.kamige?.scene?.id;
    const row = rows.find(entry => entry.puzzle && state?.adventure?.puzzles?.[entry.puzzle]?.status === 'solved')
        ?? rows.find(entry => sceneId && entry.scenes?.includes(sceneId))
        ?? rows.find(entry => !entry.puzzle && !entry.scenes)
        ?? rows.find(entry => !entry.puzzle);
    if (!row) return null;
    const { focus } = ASSET_MAP.get(row.id);
    return {
        assetId: row.id,
        url: versionedAssetUrl(row.id),
        uprightUrl: uprightUrlFor(row.id),
        source: 'pack',
        focus: { x: Math.round((focus?.x ?? 0.5) * 100), y: Math.round((focus?.y ?? 0.5) * 100) },
        installed: true,
        matched: true,
    };
}
