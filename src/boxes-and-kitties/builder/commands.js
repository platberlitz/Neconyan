// What the build routes do (plan 3.2, 3.6): list, create, read, save,
// duplicate, delete, versions, export and import. Every write goes through
// store/builds.js, so it runs under the build's lock and carries the revision
// it was made against. `root` is the feature root. Writing parts with a model
// is in run.js and jobs.js, playing a build in begin.js; 'Keep this surprise'
// and 'Keep as a build' read their world through keep.js.

import { readCard } from '../gms.js';
import { listAvailableLorebooks } from '../lore.js';
import { clone } from '../rules/canonical.js';
import { bundledEntry } from '../scenarios.js';
import * as store from '../store/builds.js';
import { createCastSelection, deleteCastSelection, getCastSelection } from '../store/cast.js';
import { StoreError, isCampaignId } from '../store/paths.js';
import { readUserScenario } from '../store/user-scenarios.js';
import {
    BUILD_LIMITS,
    PART_IDS,
    acceptProposal,
    buildProgress,
    discardProposal,
    sanitiseBuild,
    sanitisePartValue,
    setLock,
    setPart,
    valueHash,
} from './model.js';
import { keptBuild, keptPremise } from './keep.js';
import { basisFor, markStale, stepOrder } from './plan.js';
import { buildFileName, exportBuildFile, readBuildFile } from './transfer.js';

export const COPY_SUFFIX = ' (copy)';
export const SEALED_BUILD_MESSAGE = 'This build keeps its secrets sealed. Only the brief, the answers and the setup choices can change.';
const PUBLIC_PREMISE = ['title', 'pitch', 'genre', 'length'];

function nowIso() {
    return new Date().toISOString();
}

function sealedError() {
    return new StoreError(409, 'sealed_scenario', SEALED_BUILD_MESSAGE);
}

/**
 * What a screen may see of a build. A sealed build shows its title, pitch,
 * genre and length, the brief, the answers and the setup choices, and each
 * part's status, never a part's words.
 */
export function buildView(build) {
    if (!build.sealed) return clone(build);
    const premise = build.parts.premise.value;
    return {
        schema: build.schema,
        id: build.id,
        revision: build.revision,
        createdAt: build.createdAt,
        updatedAt: build.updatedAt,
        title: build.title,
        origin: { kind: build.origin.kind },
        sealed: true,
        brief: clone(build.brief),
        interview: clone(build.interview),
        parts: Object.fromEntries(PART_IDS.map(part => {
            const record = build.parts[part];
            const shown = { status: record.status, locked: record.locked };
            if (part === 'premise') shown.value = Object.fromEntries(PUBLIC_PREMISE.map(key => [key, premise[key]]));
            return [part, shown];
        })),
        proposals: [],
        setup: clone(build.setup),
        plays: clone(build.plays),
    };
}

function answerOf(build) {
    return { build: buildView(build), progress: buildProgress(build), readOnly: false };
}

/** A build from a newer version: listed and shown read-only, its words only when it is not sealed. */
function newerAnswer(found) {
    const raw = found.build && typeof found.build === 'object' ? found.build : {};
    const build = raw.sealed === true
        ? { id: raw.id, schema: raw.schema, title: typeof raw.title === 'string' ? raw.title.slice(0, 80) : '', sealed: true }
        : raw;
    return { build, progress: null, readOnly: true, notice: found.notice };
}

function requireWritableBuild(root, id) {
    const found = store.requireBuild(root, id);
    if (found.readOnly) throw new StoreError(409, 'build_newer', `${found.notice}. Update Neconyan to change it.`);
    return found.build;
}

export function listBuilds(root) {
    return { builds: store.listBuilds(root), limits: { ...BUILD_LIMITS } };
}

export function getBuild(root, id) {
    const found = store.requireBuild(root, id);
    return found.readOnly ? newerAnswer(found) : answerOf(found.build);
}

/** A premise part from one of the player's scenarios or a bundled one ('Build out'). */
function premiseFromScenario(root, scenarioId) {
    const entry = isCampaignId(scenarioId) ? readUserScenario(root, scenarioId) : bundledEntry(scenarioId)?.scenario ?? null;
    if (!entry) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    if (entry.spoilerSealed) throw new StoreError(409, 'sealed_scenario', 'This scenario keeps its secrets until the campaign ends.');
    return {
        title: entry.title,
        value: {
            title: entry.title,
            pitch: entry.pitch,
            genre: entry.genre,
            secondaryGenre: entry.secondaryGenre ?? null,
            length: entry.length,
            recommendedTier: entry.recommendedTier,
            intensity: entry.content?.intensity ?? null,
            setting: entry.premise?.setting ?? '',
            playerRole: entry.premise?.playerRole ?? '',
            objective: entry.premise?.objective ?? '',
            threat: entry.premise?.threat ?? '',
            notes: entry.notes ?? '',
        },
    };
}

/**
 * Makes a build: empty, from the Surprise Me inputs (a brief, genres,
 * lorebooks and a cast selection; sealed when the player chose 'Keep the
 * secrets sealed') or from a scenario's premise.
 * @param {{title?: string, brief?: object, setup?: object, origin?: 'mine'|'surprise', scenarioId?: string, sealed?: boolean}} body
 */
export async function createBuild(root, body = {}, { at = nowIso() } = {}) {
    const init = { title: body.title ?? '', brief: body.brief ?? {}, setup: { ...body.setup }, origin: { kind: body.origin ?? 'mine' } };
    if (body.scenarioId !== undefined) {
        const premise = premiseFromScenario(root, body.scenarioId);
        init.title ||= premise.title;
        init.origin = { kind: 'scenario', scenarioId: body.scenarioId };
        init.parts = { premise: { value: premise.value, status: 'drafted', by: { kind: 'scenario', label: '' }, at } };
    }
    if (init.origin.kind === 'surprise') {
        init.sealed = body.sealed === true;
        // The build keeps its own copy of the main characters, so starting the drawn surprise never takes them away.
        init.setup.castSelection = copiedSelection(root, body.setup?.castSelection);
    }
    return { status: 201, body: answerOf(await createOwned(root, init, { at })) };
}

/** Makes the build; a cast copy made for it goes again if the build cannot be kept. */
async function createOwned(root, init, options) {
    try {
        return await store.createBuild(root, init, options);
    } catch (error) {
        if (init.setup?.castSelection?.id) deleteCastSelection(root, init.setup.castSelection.id);
        throw error;
    }
}

const SURPRISE_BY = Object.freeze({ kind: 'model', label: '' });

/**
 * 'Keep this surprise' (plan 2.2): the drawn surprise becomes a sealed build,
 * listed under 'Kept surprises' and in Mine. Its brief, lorebooks and main
 * characters come along; its world comes along word for word when it is
 * written, laid out as the draw laid it, and otherwise is written at Play.
 * @param {{draft: object, world: object|null, input: object}} source the draft, its world and its worldgen input
 */
export async function keepSurprise(root, { draft, world, input }, { at = nowIso() } = {}) {
    const surprise = draft.surprise ?? {};
    const options = surprise.options ?? {};
    const draws = surprise.draws ?? {};
    const scenario = draft.scenario ?? {};
    const tier = options.tier && typeof draws.tier === 'string' ? draws.tier : null;
    const kept = keptBuild({
        world,
        input,
        premise: keptPremise(world, input, { title: scenario.title, pitch: scenario.pitch, length: scenario.length ?? null, recommendedTier: tier ?? scenario.recommendedTier ?? null, notes: scenario.notes ?? '' }),
        by: SURPRISE_BY,
        at,
    });
    const setup = options.setup ?? {};
    const init = {
        title: scenario.title ?? '',
        origin: { kind: 'surprise', ...(kept.layout ? { layout: kept.layout } : {}) },
        sealed: true,
        brief: { text: options.instructions ?? '', genres: options.genres ?? [], mode: options.random ? 'pack' : 'auto' },
        setup: {
            gm: options.gm && typeof draws.gm === 'string' ? draws.gm : null,
            gmInStory: setup.gmInStory === true,
            persona: setup.persona ? { id: setup.persona.id, noteIds: setup.persona.noteIds ?? [] } : undefined,
            lore: setup.lore,
            tier,
            castSelection: copiedSelection(root, setup.castSelection),
        },
        parts: kept.parts,
    };
    return { status: 201, body: answerOf(await createOwned(root, init, { at })) };
}

/** Lays the screen's changes over a sealed build: the brief, the answers and the setup choices only. */
function sealedPatch(current, body) {
    if (body.title !== undefined || body.parts !== undefined) throw sealedError();
    const next = clone(current);
    if (body.brief !== undefined) next.brief = body.brief;
    if (body.setup !== undefined) next.setup = body.setup;
    if (body.interview !== undefined) {
        const rounds = Array.isArray(body.interview?.rounds) ? body.interview.rounds : [];
        for (const round of next.interview.rounds) {
            const sent = rounds.find(item => item?.id === round.id);
            if (!sent) continue;
            for (const question of round.questions) {
                const answer = Array.isArray(sent.questions) ? sent.questions.find(item => item?.id === question.id) : null;
                if (!answer) continue;
                if (typeof answer.answer === 'string') question.answer = answer.answer;
                if (typeof answer.skipped === 'boolean') question.skipped = answer.skipped;
            }
        }
    }
    return next;
}

/**
 * The player's own changes, part by part in the order parts depend on each
 * other: unlocks first, then words (each recorded against the parts upstream
 * of it), then locks. A part left as it was keeps its status.
 */
function openPatch(current, body, at) {
    let next = clone(current);
    if (body.title !== undefined) next.title = body.title;
    if (body.brief !== undefined) next.brief = body.brief;
    if (body.interview !== undefined) next.interview = body.interview;
    if (body.setup !== undefined) next.setup = body.setup;
    const changes = body.parts ?? {};
    for (const part of PART_IDS) if (changes[part]?.locked === false) next = setLock(next, part, false);
    for (const part of stepOrder(Object.keys(changes)).flat()) {
        const change = changes[part];
        if (change.value === undefined) continue;
        if (valueHash(sanitisePartValue(part, change.value)) === valueHash(next.parts[part].value)) continue;
        next = setPart(next, part, change.value, { by: { kind: 'player', label: '' }, at, basis: basisFor(next, part) });
    }
    for (const part of PART_IDS) if (changes[part]?.locked === true) next = setLock(next, part, true);
    return markStale(next);
}

/**
 * Saves the builder screen's changes. Needs the revision they were made
 * against; a different one is refused with 409 build_changed.
 * @param {{revision: number, saveId?: string, title?: string, brief?: object, interview?: object, setup?: object,
 *   parts?: Record<string, {value?: unknown, locked?: boolean}>}} body
 */
export async function putBuild(root, id, body, { at = nowIso() } = {}) {
    if (!Number.isInteger(body?.revision)) throw new StoreError(400, 'bad_revision', 'A save needs the revision it was made against.');
    let advisories = [];
    const saved = await store.updateBuild(root, id, { revision: body.revision, at, saveId: body.saveId ?? null }, current => {
        const next = current.sealed ? sealedPatch(current, body) : openPatch(current, body, at);
        advisories = sanitiseBuild(next).advisories;
        return next;
    });
    return { ...answerOf(saved), advisories };
}

/** 'Duplicate': '<title> (copy)', a new id, the same seed and parts, no versions and no play history. */
export async function duplicateBuild(root, id, { at = nowIso() } = {}) {
    const source = requireWritableBuild(root, id);
    const title = source.title || source.parts.premise.value.title || 'Campaign build';
    const setup = clone(source.setup);
    // The copy gets its own cast selection, so changing one build's cast never changes the other's.
    setup.castSelection = copiedSelection(root, source.setup.castSelection);
    try {
        const build = await store.createBuild(root, {
            title: `${title.slice(0, 80 - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`,
            origin: { ...clone(source.origin), buildId: source.id },
            sealed: source.sealed,
            brief: clone(source.brief),
            interview: clone(source.interview),
            setup,
            parts: clone(source.parts),
        }, { at, seed: source.seed });
        return { status: 201, body: answerOf(build) };
    } catch (error) {
        if (setup.castSelection) deleteCastSelection(root, setup.castSelection.id);
        throw error;
    }
}

function copiedSelection(root, ref) {
    if (!ref) return null;
    let selection;
    try {
        selection = getCastSelection(root, ref.id);
    } catch {
        return null;
    }
    const copy = createCastSelection(root, { items: selection.items });
    return { id: copy.id, revision: copy.revision, manifestHash: copy.manifestHash };
}

/** Deletes a build and its versions. Campaigns started from it keep their own copy of the world. */
export async function deleteBuild(root, id) {
    return store.removeBuild(root, id);
}

export function listVersions(root, id) {
    return { versions: store.listBuildVersions(root, id), limit: BUILD_LIMITS.versions };
}

export async function saveVersion(root, id, { name = '' } = {}, { at = nowIso() } = {}) {
    const version = await store.saveBuildVersion(root, id, { name, at });
    return { status: 201, body: { version, versions: store.listBuildVersions(root, id), limit: BUILD_LIMITS.versions } };
}

/** Restore saves the current state as a version first, so it can be undone. */
export async function restoreVersion(root, id, n, { revision } = {}, { at = nowIso() } = {}) {
    const { build, snapshot } = await store.restoreBuildVersion(root, id, n, { revision, at });
    return { ...answerOf(build), snapshot };
}

export async function deleteVersion(root, id, n) {
    return store.deleteBuildVersion(root, id, n);
}

/**
 * 'Use suggestion': the part takes the suggestion's words, recorded against
 * the parts upstream of it as they are now, so a part that needed another look
 * is settled; the parts written against it then need another look in turn. A
 * locked part refuses ('Unlock this part before accepting changes'), and a
 * suggestion written while the player changed the part needs confirmStale.
 * @param {{revision?: number, confirmStale?: boolean}} body
 */
export async function acceptSuggestion(root, id, proposalId, { revision, confirmStale = false } = {}, { at = nowIso() } = {}) {
    const saved = await store.updateBuild(root, id, { revision, at }, current => {
        if (current.sealed) throw sealedError();
        const proposal = current.proposals.find(item => item.id === proposalId);
        const basis = proposal && PART_IDS.includes(proposal.part) ? basisFor(current, proposal.part) : null;
        return markStale(acceptProposal(current, proposalId, { at, confirmStale, basis }));
    });
    return answerOf(saved);
}

/** 'Discard': the suggestion goes; the part is left as it is. */
export async function discardSuggestion(root, id, proposalId, { at = nowIso() } = {}) {
    const saved = await store.updateBuild(root, id, { at }, current => {
        if (!current.proposals.some(item => item.id === proposalId)) throw new StoreError(404, 'unknown_proposal', 'That suggestion is no longer waiting.');
        return discardProposal(current, proposalId);
    });
    return answerOf(saved);
}

async function fingerprintOf(directories, key) {
    try {
        return (await readCard(directories, key)).cardHash;
    } catch {
        return null;
    }
}

/** The build's invited characters as names, roles and fingerprints, the only card data a file carries. */
async function fileCards(root, build, directories) {
    const cards = [];
    if (build.setup.castSelection) {
        let selection = null;
        try {
            selection = getCastSelection(root, build.setup.castSelection.id);
        } catch {
            selection = null;
        }
        for (const item of selection?.items ?? []) {
            cards.push({
                name: item.name,
                role: item.role === 'starter' ? 'main' : 'guest',
                fingerprint: await fingerprintOf(directories, item.key),
                fit: build.setup.castFit[item.key] ?? '',
            });
        }
    }
    for (const card of build.setup.chatroom.extraCards) cards.push({ name: card.name || card.key.replace(/\.png$/i, ''), role: 'chatroom', fingerprint: card.cardHash });
    // Names an earlier import brought in that are still waiting for a card.
    cards.push(...build.setup.invited);
    return cards;
}

/** The export file. A sealed build's file can be read in a text editor; the export dialog says so. */
export async function exportBuild(root, id, { directories = null } = {}) {
    const build = requireWritableBuild(root, id);
    return { file: exportBuildFile(build, { cards: await fileCards(root, build, directories) }), fileName: buildFileName(build) };
}

/**
 * Imports a build file as a new build. Unknown fields are left out and
 * reported, every text is cleaned, and a part the world checks refuse comes in
 * as 'Needs another look'. Lorebooks this account does not have are listed.
 */
export async function importBuild(root, raw, { directories = null, at = nowIso() } = {}) {
    if (Buffer.byteLength(JSON.stringify(raw ?? null), 'utf8') > BUILD_LIMITS.bytes) {
        throw new StoreError(413, 'build_file_too_large', 'That file is larger than 2 MiB, the most one campaign build can hold.');
    }
    const read = readBuildFile(raw);
    const build = await store.createBuild(root, read.init, { at, ...(read.seed ? { seed: read.seed } : {}) });
    const available = directories ? new Set((await listAvailableLorebooks(directories)).books.map(book => book.name)) : new Set();
    return {
        status: 201,
        body: {
            ...answerOf(build),
            notices: read.notices,
            advisories: read.advisories,
            invalid: read.invalid,
            cards: read.cards,
            missingBooks: read.books.filter(book => !available.has(book)),
        },
    };
}
