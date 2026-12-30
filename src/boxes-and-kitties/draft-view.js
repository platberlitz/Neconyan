import { clone } from './rules/canonical.js';
import { storyHouseFaces } from './rules/house-face.js';

// What the browser may see of a setup draft. A sealed scenario (Surprise Me)
// shows only what the player may know before Begin: the title, the pitch, the
// genre, the length, the cover and the rules it suggests. Never the draw, the
// premise, the seeds, the twist or anything from the sealed world.

/**
 * @param {object} scenario bk.scenario/1
 */
export function scenarioView(scenario) {
    if (scenario.spoilerSealed) {
        const { id, source, title, pitch, genre, length, cover, recommendedTier, description } = scenario;
        return {
            id, source, title, pitch, genre, length, cover, recommendedTier,
            content: { intensity: scenario.content?.intensity ?? null },
            // A story's content warnings are never a secret.
            ...(description ? { description } : {}),
            spoilerSealed: true,
        };
    }
    return clone(scenario);
}

/**
 * @param {object} world bk.world/1
 */
export function sealedWorldView(world) {
    const { title, pitch, cover, genreLabel } = world.public ?? {};
    return { title, pitch, cover, genreLabel };
}

/**
 * A surprise draft says only how often it was drawn, the player's options and
 * the picks they asked the game to make for them.
 * @param {{roll: number, ready: boolean, options: object, draws: object}} surprise
 */
export function surpriseView(surprise) {
    const { roll, ready, options, draws, notice, failed, connection } = surprise;
    // The typed brief and the setup snapshot stay on the server.
    const shown = { ...options };
    const brief = Boolean(shown.instructions);
    delete shown.instructions;
    delete shown.setup;
    return {
        roll,
        ready,
        options: clone(shown),
        picks: { gm: draws.gm ?? null, tier: draws.tier ?? null },
        ...(brief ? { brief: true } : {}),
        ...(notice?.reason ? { notice: clone(notice) } : {}),
        ...(failed?.reason ? { failed: clone(failed) } : {}),
        ...(connection === 'missing' ? { connection } : {}),
    };
}

function publicDraftArt(art) {
    if (!art || typeof art !== 'object') return null;
    return {
        coverUrl: art.coverUrl ?? null,
        coverPhoneUrl: art.coverPhoneUrl ?? null,
        bgUrl: art.bgUrl ?? null,
        focus: art.focus && typeof art.focus === 'object' ? { x: Number(art.focus.x) || 50, y: Number(art.focus.y) || 50 } : { x: 50, y: 50 },
        chapter: art.chapter ?? null,
        installed: Boolean(art.installed),
        chapterInstalled: Boolean(art.chapterInstalled),
        coversInstalled: Boolean(art.coversInstalled),
        useArtPacks: art.useArtPacks !== false,
    };
}

/**
 * @param {object} draft bk.draft/1 as stored
 * @param {object|null} world the draft's world, when it is ready
 * @param {{id: string, status: string, progress?: object}|null} job
 * @param {object|null} art optional sanitised preview art
 * @param {object|null} chatroom a build's Chatroom choices, for the terms
 */
export function publicDraftView(draft, world, job, art = null, chatroom = null) {
    const sealed = draft.scenario.spoilerSealed === true;
    const scenario = { ...scenarioView(draft.scenario), ...(sealed ? {} : storyHouseFaces(world)) };
    if (draft.surprise && !draft.surprise.ready) {
        scenario.title = null;
        scenario.pitch = null;
    }
    const view = {
        draft: {
            id: draft.id,
            revision: draft.revision,
            scenarioId: draft.scenarioId,
            scenario,
            prebuilt: draft.prebuilt === true,
            worldReady: Boolean(world),
            stockUsed: draft.stockUsed ?? [],
            ...(draft.worldNotice?.reason ? { notice: clone(draft.worldNotice) } : {}),
            ...(draft.worldFailed?.reason ? { worldFailed: clone(draft.worldFailed) } : {}),
            updatedAt: draft.updatedAt,
            ...(art ? { art: publicDraftArt(art) } : {}),
        },
        world: world ? (sealed ? sealedWorldView(world) : clone(world.public)) : null,
        job: job ? { id: job.id, status: job.status, progress: job.progress ?? null } : null,
    };
    if (draft.surprise) view.draft.surprise = surpriseView(draft.surprise);
    // A setup from a campaign build says which build and how many parts are still to write, never the words.
    if (draft.build) view.draft.build = { id: draft.build.id, missing: draft.build.missing.length, opening: Boolean(draft.build.opening), cast: draft.build.cast ? clone(draft.build.cast) : null, ...(chatroom ? { chatroom } : {}) };
    return view;
}
