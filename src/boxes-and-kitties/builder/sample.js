// 'Write a sample opening' (plan 1.6, 3.10): how the first scene of a campaign
// from this build would read. The build is begun in memory with Begin's own
// steps (its Game Master, its persona or a stand-in for the player's
// character, its invited cast, Bible and keepsakes), and the opening is
// written by the same opening step and checks every campaign's first scene
// goes through. The scene comes back as a suggestion on the Opening part, so
// 'Use suggestion' keeps it for every campaign from the build. No campaign
// folder, Campaign Register row or cast list is written or used up.
//
// Only a complete build gets a sample: writing the missing parts for a
// preview would pay for words that are then thrown away, and the real Play
// would write them again differently, so the sample would not be honest.

import { formatLocaleSlots } from '../../../public/scripts/localization-format.js';
import { uiText } from '../../../public/scripts/ui-text.js';
import { runParallelSteps } from '../concurrency.js';
import { openingContext } from '../prompts/context.js';
import { StoreError } from '../store/paths.js';
import { narrateJobEvents } from '../turn-job.js';
import { resolveAsker } from './ask.js';
import { PART_LABELS, PREMISE_FIRST_MESSAGE, namesList, openingLeavesOut, playPlan } from './begin.js';
import { compileBuild } from './compile.js';
import { kamigeSettings } from './kamige-parts.js';
import { LOCKED_PART_MESSAGE } from './model.js';

/** Who stands in for the player's character when the build names no persona: 'you', as the story calls them. */
export const SAMPLE_STAND_IN = Object.freeze({ name: 'You', archetype: 'scout' });
export const SAMPLE_SEALED_MESSAGE = 'This build keeps its secrets sealed, so it has no sample opening.';
export const SAMPLE_COVERAGE = 'A sample of how the first scene reads. Use it to start every campaign from this build on this scene.';
export const SAMPLE_STAND_IN_COVERAGE = `${SAMPLE_COVERAGE} No persona is chosen, so your character is written as 'you'.`;

/**
 * What the sample is written from. A kamige's sample is always narrated, so one
 * written ahead can have it before its script exists. Pure.
 */
export function sampleSource(build) {
    return build.kind === 'kamige' ? { ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, script: 'live' } } } : build;
}

/** What the suggestion says about itself. Pure. */
export function sampleCoverage(build, standIn) {
    if (build.kind !== 'kamige') return standIn ? SAMPLE_STAND_IN_COVERAGE : SAMPLE_COVERAGE;
    // Each is one whole text, because the page translates it whole.
    if (kamigeSettings(build).script === 'ahead') {
        return standIn
            ? uiText('A sample of how the first scene reads. Use it as the style guide for the script. The game itself keeps to the script. No persona is chosen, so your character is written as \'you\'.')
            : uiText('A sample of how the first scene reads. Use it as the style guide for the script. The game itself keeps to the script.');
    }
    return standIn
        ? uiText('A sample of how the first scene reads. Use it to start every game from this build on this scene, and as the style guide for the script. No persona is chosen, so your character is written as \'you\'.')
        : uiText('A sample of how the first scene reads. Use it to start every game from this build on this scene, and as the style guide for the script.');
}

/**
 * Refuses, in plain words, a build that cannot have a sample opening yet:
 * sealed, its Opening part locked, or any part still empty or needing
 * another look before it can be played. Pure.
 */
export function checkSampleOpening(given, { gm = null } = {}) {
    const build = sampleSource(given);
    const kamige = build.kind === 'kamige';
    if (build.sealed) throw new StoreError(409, 'sealed_scenario', kamige ? uiText('This build keeps its secrets sealed, so it has no sample scene.') : SAMPLE_SEALED_MESSAGE);
    if (build.parts.opening.locked) throw new StoreError(409, 'part_locked', LOCKED_PART_MESSAGE);
    const compiled = compileBuild(build, { gm });
    if (!kamige && compiled.missing.includes('premise')) throw new StoreError(409, 'needs_premise', PREMISE_FIRST_MESSAGE);
    // Words Play would refuse are refused the way Play refuses them.
    if (!(kamige && compiled.missing.length) && (!compiled.scenario || compiled.errors.length)) playPlan(build, { gm });
    if (!compiled.ok) {
        const names = [...new Set(compiled.missing.map(part => PART_LABELS[part] ?? part))];
        throw new StoreError(409, 'build_incomplete', kamige
            ? formatLocaleSlots(uiText('Write the rest of the kamige first, starting with ${0}.'), names[0])
            : `Write the rest of the campaign first: ${namesList(names)} ${names.length === 1 ? 'is' : 'are'} still empty.`, { missing: compiled.missing });
    }
}

/**
 * The Begin choices the sample uses: the build's own table, persona and
 * invited cast, as 'Play' fills Setup in, and the account's own prose and
 * story settings. Without a persona a stand-in plays the player's part. Pure.
 */
export function sampleBeginBody(build) {
    const setup = build.setup ?? {};
    const books = setup.lore?.books ?? [];
    return {
        character: { ...SAMPLE_STAND_IN },
        ...(setup.tier ? { tier: setup.tier } : {}),
        ...(setup.length ? { length: setup.length } : {}),
        ...(setup.gm ? { gm: setup.gm } : {}),
        ...(setup.gmInStory === true ? { gmInStory: true } : {}),
        ...(setup.persona?.id ? { persona: { id: setup.persona.id, noteIds: [...(setup.persona.noteIds ?? [])] } } : {}),
        // Read only: the build keeps its own list, and nothing is used up.
        ...(setup.castSelection?.id ? { castSelection: { id: setup.castSelection.id } } : {}),
        ...(books.length ? { lore: { books: [...books], pathfinder: setup.lore.pathfinder !== false } } : {}),
    };
}

/**
 * Writes the sample opening.
 * @param {object} build
 * @param {object} options
 * @param {(body: object, at: string) => Promise<{loaded: object, world: object, game: object, input: object, gm: object, resolveEvidence: Function|null}>} options.begin
 *   the build begun in memory, with what the opening step reads (service.js)
 * @param {(events: object[]) => ({reason: string, detail?: string}|null)} options.notice why narration fell back to the stock words
 * @param {{binding: object, generate: Function, orchestration?: string, storyCalls?: string}} options.narrator
 * @param {object} options.jobContext the step's own context (timeouts, limits, Decision role)
 * @returns {Promise<{text: string, standIn: boolean} | {failure: {reason: string, detail?: string}}>}
 */
export async function writeSampleOpening(build, { begin, notice, narrator, jobContext, at, jobId = null }) {
    const body = sampleBeginBody(build);
    const begun = await begin(body, at);
    const { loaded } = begun;
    // The stock opening Begin lays down, which the Game Master's replaces, as in every campaign.
    const events = [{ type: 'opening.narrated', turn: loaded.state.turn, data: { narration: loaded.state.opening?.text ?? '', source: 'template' } }];
    const batch = await runParallelSteps(jobContext, [{
        key: 'opening',
        stepNamespace: `bk:${loaded.campaign.id}:opening`,
        run: stepCtx => narrateJobEvents({
            loaded: begun.input,
            events,
            gm: begun.gm,
            binding: narrator.binding,
            generate: narrator.generate,
            orchestration: narrator.orchestration,
            jobContext: stepCtx,
            at,
            game: begun.game,
            resolveEvidence: begun.resolveEvidence,
            streamStory: false,
            storyCalls: narrator.storyCalls,
            jobId,
        }),
    }], { scope: 'turn' });
    const step = batch.byKey.opening;
    if (!step?.ok) {
        const detail = String(step?.error?.message ?? '').slice(0, 300);
        return { failure: { reason: step?.timedOut ? 'timeout' : 'model_error', ...(detail ? { detail } : {}) } };
    }
    // A stock or part-stock scene is no sample of the Game Master's writing.
    const fell = notice(step.value.events);
    if (fell) return { failure: { reason: fell.reason, ...(fell.detail ? { detail: fell.detail } : {}) } };
    const text = String(step.value.events.find(item => item.type === 'opening.narrated')?.data?.narration ?? '').trim();
    if (!text) return { failure: { reason: 'empty_reply' } };
    // Begin keeps a scene word for word only when every main character is in it; a sample it would not keep is no sample.
    const missing = openingLeavesOut(text, openingContext(begun.input, { text }).openingCast);
    if (missing.length) return { failure: { reason: 'checks_failed', detail: `left out ${namesList(missing)}, so it could not be kept` } };
    return { text, standIn: !body.persona };
}
