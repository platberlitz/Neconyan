import { clone } from './rules/canonical.js';

// What the browser may see of a setup draft. A sealed scenario (Surprise Me)
// shows only what the player may know before Begin: the title, the pitch, the
// genre, the length, the cover and the rules it suggests. Never the draw, the
// premise, the seeds, the twist or anything from the sealed world.

/**
 * @param {object} scenario bk.scenario/1
 */
export function scenarioView(scenario) {
    if (scenario.spoilerSealed) {
        const { id, source, title, pitch, genre, length, cover, recommendedTier } = scenario;
        return {
            id, source, title, pitch, genre, length, cover, recommendedTier,
            content: { intensity: scenario.content?.intensity ?? null },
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
    const { roll, ready, options, draws } = surprise;
    return {
        roll,
        ready,
        options: clone(options),
        picks: { gm: draws.gm ?? null, tier: draws.tier ?? null },
    };
}

/**
 * @param {object} draft bk.draft/1 as stored
 * @param {object|null} world the draft's world, when it is ready
 * @param {{id: string, status: string, progress?: object}|null} job
 */
export function publicDraftView(draft, world, job) {
    const sealed = draft.scenario.spoilerSealed === true;
    const scenario = scenarioView(draft.scenario);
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
            updatedAt: draft.updatedAt,
        },
        world: world ? (sealed ? sealedWorldView(world) : clone(world.public)) : null,
        job: job ? { id: job.id, status: job.status, progress: job.progress ?? null } : null,
    };
    if (draft.surprise) view.draft.surprise = surpriseView(draft.surprise);
    return view;
}
