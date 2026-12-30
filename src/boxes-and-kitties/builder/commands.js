// What the build routes do (plan 3.2, 3.6): list, create, read, save,
// duplicate, delete, versions, export and import. Every write goes through
// store/builds.js, so it runs under the build's lock and carries the revision
// it was made against. `root` is the feature root. Writing parts with a model
// is in run.js and jobs.js, playing a build in begin.js; 'Keep this surprise'
// and 'Keep as a build' read their world through keep.js.

import { uiText } from '../../../public/scripts/ui-text.js';
import { listAllMatchingKeys, readSafeCastCard } from '../cast-library.js';
import { hasCampaignGenre } from '../genres.js';
import { cleanField, readCard, readGmSource } from '../gms.js';
import { listAvailableLorebooks } from '../lore.js';
import { clone } from '../rules/canonical.js';
import { bundledEntry, bundledWorldInput, readKamigeFile, worldShape } from '../scenarios.js';
import * as store from '../store/builds.js';
import { playPlanFor } from './begin.js';
import { forgetTellings, syncCarry } from '../store/carry.js';
import { createCastSelection, deleteCastSelection, getCastSelection } from '../store/cast.js';
import { readRoom } from '../store/chatroom.js';
import { readStyles, resolveStyle } from '../store/chatroom-styles.js';
import { StoreError, archiveDir, campaignDir, isCampaignId, newId } from '../store/paths.js';
import { readUserScenario } from '../store/user-scenarios.js';
import { kamigeSurprise } from '../surprise.js';
import { syncMeterNamesFromInterview } from '../../../public/scripts/boxes-and-kitties/shared/meter-names.js';
import { worldgenInput } from '../worldgen/run.js';
import { slotSkill } from '../worldgen/stock.js';
import { readCardSource, readLibraryCard } from './card-source.js';
import { assertSourceReadable, sourceView } from './source-material.js';
import { buildSkeleton, compileBuild } from './compile.js';
import { buildFromKamige } from './kamige-compile.js';
import { castForFile, castMissingError, castMissingMessage, kamigeCast, lostInvitesError, publicMissing, verifyInvitedCast, withCardsMovedSince, withInvitedCast } from './kamige-cast.js';
import { conditionsOf } from './kamige-conditions.js';
import { framedBrief, kamigeFrame } from './kamige-frame.js';
import { withMeters, withPrices } from './kamige-meters.js';
import { namesOf, renamedSince, withKeys, withRenames } from './kamige-names.js';
import { checkSignature } from './kamige-parts.js';
import { planKamigeWrite } from './kamige-run.js';
import { hasSealedSecret, isSealedKamige, mergeSealedSetup, patchSealedInterview, publicInterview, publicSealedReport, publicSetup, sealedSecrets } from './sealed.js';
import {
    emptyPartValue,
    BUILD_LIMITS,
    LOCKED_PART_MESSAGE,
    acceptProposal,
    buildCard,
    buildProgress,
    discardProposal,
    isLooseSurprise,
    newBuild,
    PART_IDS,
    partIdsOf,
    partMoved,
    sanitiseBuild,
    sanitisePartValue,
    setLock,
    setPart,
    valueHash,
} from './model.js';
import { keptBuild, keptPremise } from './keep.js';
import { basisFor, markStale, staleScenes, stepOrder, withSceneBasis } from './plan.js';
import { assertShallow, buildFileName, exportBuildFile, readBuildFile } from './transfer.js';

export const CARRIED_PARTS = ['premise', 'core', 'places', 'cast', 'bible'];
const COPY_SUFFIX = ' (copy)';
export const SEALED_BUILD_MESSAGE = 'This build keeps its secrets sealed. Only the brief, the answers and the setup choices can change.';
const PUBLIC_PREMISE = ['title', 'pitch', 'genre', 'length', 'description'];

function nowIso() {
    return new Date().toISOString();
}

function sealedError() {
    return new StoreError(409, 'sealed_scenario', SEALED_BUILD_MESSAGE);
}

/**
 * Refuses an automatic adjustment (renames, meter shifts or price changes) when
 * it would alter any locked part. The whole save or acceptance is rejected.
 */
function assertLockedUnchanged(before, after) {
    for (const part of partIdsOf(after.kind)) {
        if (!after.parts[part]?.locked) continue;
        if (valueHash(before.parts[part].value) !== valueHash(after.parts[part].value)) {
            throw new StoreError(409, 'part_locked', LOCKED_PART_MESSAGE, { part });
        }
    }
}

/**
 * What a screen may see of a build. A sealed build shows its title, pitch,
 * genre and length, the brief, the answers and the setup choices, and each
 * part's status, never a part's words. A sealed kamige also leaves out hidden
 * cast details, character checks and secret-bearing interview text.
 */
function syncSealedExtra(root, build) {
    let selection = null;
    const selectionId = build?.setup?.castSelection?.id;
    if (selectionId) {
        try {
            selection = getCastSelection(root, selectionId);
        } catch (error) {
            if (!(error instanceof StoreError) || error.status !== 404) throw error;
        }
    }
    let gm = null;
    const gmId = build?.setup?.gm;
    if (gmId) {
        let source = null;
        try {
            source = readGmSource(root, gmId);
        } catch {
            source = null;
        }
        if (source) gm = { source };
    }
    return { selection, gm };
}

async function loadSealedExtra(root, build, directories = null) {
    const extra = syncSealedExtra(root, build);
    if (!directories || !isSealedKamige(build)) return extra;
    const keys = new Set([
        ...(extra.selection?.items ?? []).map(item => item?.key || item?.avatar),
        ...(build.setup?.castSelection?.people ?? []).map(person => person?.key || person?.avatar),
        ...Object.keys(build.setup?.castFit ?? {}),
        ...(build.setup?.chatroom?.extraCards ?? []).map(card => card?.key),
        build.setup?.source?.card,
    ].filter(Boolean));
    const invitedPrints = new Set((build.setup?.invited ?? []).map(item => item?.fingerprint).filter(Boolean));
    if (invitedPrints.size) {
        const library = (await listAllMatchingKeys(directories).catch(() => ({ items: [] }))).items ?? [];
        for (const item of library) {
            if (item?.key && item?.fingerprint && invitedPrints.has(item.fingerprint)) keys.add(item.key);
        }
    }
    const cards = [];
    for (const key of keys) {
        const card = await readSafeCastCard(directories, key).catch(() => null);
        if (card) cards.push(card);
    }
    return { ...extra, cards };
}

/** Single explicit sealed public view for any build response, including extras, notices, advisories and cards. */
function sealedPublicResponse(root, build, extra = {}, extras = {}, verified = null) {
    const base = answerOf(root, build, extra, verified);
    if (!isSealedKamige(build)) return { ...base, ...extras };
    const secrets = sealedSecrets(build, extra);
    const safeNotices = Array.isArray(extras.notices)
        ? extras.notices.filter(notice => typeof notice === 'string' && !hasSealedSecret(notice, secrets))
        : undefined;
    const safeAdvisories = Array.isArray(extras.advisories)
        ? extras.advisories.filter(item => typeof item === 'string'
            && !/^(?:setup\.(?:castFit|invited|source|castSelection|chatroom\.extraCards)|parts\.(?!premise\.(?:genre|length|pitch|title)\b)|interview\.characterChecks)/.test(item)
            && !hasSealedSecret(item, secrets))
        : undefined;
    const safeRenamed = extras.renamed && !hasSealedSecret(JSON.stringify(extras.renamed), secrets) ? extras.renamed : undefined;
    return {
        ...base,
        ...(extras.snapshot !== undefined ? { snapshot: extras.snapshot } : {}),
        ...(safeNotices !== undefined ? { notices: safeNotices } : {}),
        ...(safeAdvisories !== undefined ? { advisories: safeAdvisories } : {}),
        ...(extras.invalid !== undefined ? { invalid: extras.invalid } : {}),
        ...(extras.cards !== undefined ? { cards: [] } : {}),
        ...(extras.missingBooks !== undefined ? { missingBooks: extras.missingBooks } : {}),
        ...(safeRenamed ? { renamed: safeRenamed } : {}),
    };
}

export async function resolveAnswer(root, build, { directories = null, extras = {} } = {}) {
    const extra = isSealedKamige(build) ? await loadSealedExtra(root, build, directories) : {};
    return sealedPublicResponse(root, build, extra, extras, build.kind === 'kamige' ? await verifyInvitedCast(root, build, directories) : null);
}

/** Scrub a job object for a sealed kamige so job reads never expose secret details or errors. */
export async function publicJobView(root, id, job, { directories = null } = {}) {
    if (!job || typeof job !== 'object') return job;
    const found = store.readBuild(root, id);
    if (!found || found.readOnly || !isSealedKamige(found.build)) return job;
    const extra = await loadSealedExtra(root, found.build, directories);
    const secrets = sealedSecrets(found.build, extra);
    return {
        ...job,
        ...(job.report ? { report: publicSealedReport(job.report, secrets) } : {}),
        ...(job.error && hasSealedSecret(String(job.error), secrets) ? { error: 'This sealed build could not finish that step.' } : {}),
    };
}

// A kamige waits to be written, laid out or played until everybody it invited is there on their own card.
async function assertCastPresent(root, build, directories) {
    const { problems } = await verifyInvitedCast(root, build, directories);
    if (problems.length) throw castMissingError(problems, { sealed: build.sealed });
}

/** The card a build was made from, as the library has it now. */
export async function readBuildSource(root, id, { directories = null } = {}) {
    const { build } = store.requireBuild(root, id);
    return sourceView(build, build.kind === 'kamige' ? (await verifyInvitedCast(root, build, directories)).people : [], directories);
}

export function buildView(build, extra = {}) {
    if (!build.sealed) return clone(build);
    const premise = build.parts.premise.value;
    const brief = clone(build.brief);
    // Who can be bonded with names people of the sealed cast.
    delete brief.kamige?.bonded;
    const hides = isSealedKamige(build);
    const secrets = hides && build.interview?.rounds?.length ? sealedSecrets(build, extra) : null;
    return {
        schema: build.schema,
        id: build.id,
        revision: build.revision,
        createdAt: build.createdAt,
        updatedAt: build.updatedAt,
        title: build.title,
        origin: { kind: build.origin.kind },
        sealed: true,
        ...(build.kind === 'kamige' ? { kind: 'kamige' } : {}),
        brief,
        // A check names who was invited and quotes their card, and a sealed kamige's
        // round may never leak hidden identities, filenames, fit notes or spoilers.
        interview: hides ? publicInterview(build.interview, secrets) : clone(build.interview),
        parts: Object.fromEntries(partIdsOf(build.kind).map(part => {
            const record = build.parts[part];
            const shown = { status: record.status, locked: record.locked };
            if (part === 'premise') shown.value = Object.fromEntries(PUBLIC_PREMISE.filter(key => key in premise).map(key => [key, premise[key]]));
            return [part, shown];
        })),
        proposals: [],
        setup: hides ? publicSetup(build.setup) : clone(build.setup),
        plays: clone(build.plays),
    };
}

/** How many actions each place takes and how many items there are: the genre and the length decide. */
function slotsOf(build) {
    const skeleton = buildSkeleton(build);
    return skeleton && { places: skeleton.places.map(place => place.actions.length), loot: skeleton.loot.length };
}

/** Says which outdated suggestions are so because something they were written from changed, not their own part. */
const withMoved = (build, view) => ({
    ...view,
    proposals: view.proposals.map(proposal => (proposal.stale && !partMoved(build, proposal) ? { ...proposal, moved: true } : proposal)),
});

function answerOf(root, build, extra = null, verified = null) {
    const cast = build.kind === 'kamige' ? { ...kamigeCast(root, build, build.sealed ? { gm: null } : {}), ...verified } : { gm: null, invited: [], missing: [], problems: [] };
    const castMissing = publicMissing(build, cast);
    const viewExtra = isSealedKamige(build) ? (extra ?? syncSealedExtra(root, build)) : null;
    return {
        build: withMoved(build, buildView(build.sealed ? build : withKeys(build), viewExtra ?? {})),
        progress: buildProgress(build),
        readOnly: false,
        ...(!build.sealed && staleScenes(build).length ? { staleScenes: staleScenes(build) } : {}),
        // The ids the scenes, bonds and routes name people and places by.
        ...(!build.sealed && build.kind === 'kamige' ? { names: namesOf(build, cast), slots: slotsOf(build), conditions: conditionsOf(build, cast), toWrite: planKamigeWrite(build, null, cast.gm, cast.invited).parts } : {}),
        // Who was invited and can no longer be found, and the words the maker shows for it.
        // A sealed build says that somebody is missing, never who.
        ...(build.kind === 'kamige' ? { castMissing, ...(castMissing.length ? { castMissingNote: castMissingMessage(cast.problems, { sealed: build.sealed }) } : {}) } : {}),
        // The build keeps the id of a Chatroom style this account no longer has, and runs on In-World until another is picked.
        ...(resolveStyle(readStyles(root), build.setup.chatroom.style).missing ? { chatroomStyleMissing: true } : {}),
    };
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

export function listBuilds(root, { kind = 'campaign' } = {}) {
    return { builds: store.listBuilds(root, { kind }), limits: { ...BUILD_LIMITS } };
}

export function getBuild(root, id) {
    const found = store.requireBuild(root, id);
    return found.readOnly ? newerAnswer(found) : answerOf(root, found.build);
}

/** Async read for HTTP routes so sealed builds check original card text on disk through one public view. */
export async function getBuildForView(root, id, { directories = null } = {}) {
    const found = store.requireBuild(root, id);
    if (found.readOnly) return newerAnswer(found);
    return resolveAnswer(root, found.build, { directories });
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
 * @param {{kind?: 'campaign'|'kamige', title?: string, brief?: object, setup?: object, origin?: 'mine'|'surprise', scenarioId?: string, sealed?: boolean}} body
 */
export async function createBuild(root, body = {}, { at = nowIso(), directories = null, replace = id => deleteBuild(root, id, { only: isLooseSurprise }) } = {}) {
    if (body.kind === 'kamige') return createKamige(root, body, at, directories, replace);
    const init = { title: body.title ?? '', brief: body.brief ?? {}, setup: withoutSource(body.setup), origin: { kind: body.origin ?? 'mine' } };
    let notices = [];
    if (body.scenarioId !== undefined) {
        const premise = premiseFromScenario(root, body.scenarioId);
        init.title ||= premise.title;
        init.origin = { kind: 'scenario', scenarioId: body.scenarioId };
        init.parts = { premise: { value: premise.value, status: 'drafted', by: SCENARIO_BY, at } };
        // A scenario that comes with its world (a bundled adventure, or a copy still using its world) is built
        // out whole, laid out as that world is, and sealed unless the player asked to see its secrets.
        const shipped = shippedWorld(root, body.scenarioId);
        if (shipped) {
            const { world, input } = shipped;
            const kept = compiledOrPremise(keptBuild({ world, input, premise: keptPremise(world, input, premise.value), by: SCENARIO_BY, at }), init.origin);
            init.parts = kept.parts;
            if (kept.layout) init.origin.layout = kept.layout;
            init.sealed = Boolean(kept.layout) && body.sealed !== false;
            notices = kept.notices;
        }
    }
    if (init.origin.kind === 'surprise') {
        init.sealed = body.sealed === true;
        // The build keeps its own copy of the main characters, so starting the drawn surprise never takes them away.
        init.setup.castSelection = invitedSelection(root, body.setup?.castSelection);
    }
    const created = await createOwned(root, init, { at });
    return { status: 201, body: await resolveAnswer(root, created, { directories, extras: notices.length ? { notices } : {} }) };
}

/** An empty kamige build, or one of the bundled stories built out whole, sealed unless the player asked to see its secrets. */
async function createKamige(root, body, at, directories, replace) {
    if (body.origin === 'surprise') return createSurprise(root, body, at, directories, replace);
    let init = { kind: 'kamige', brief: {}, origin: { kind: 'mine' } };
    if (body.scenarioId !== undefined) {
        const story = readKamigeFile(body.scenarioId);
        if (!story) throw new StoreError(404, 'unknown_scenario', 'No kamige has that id.');
        init = buildFromKamige(story);
        for (const part of Object.values(init.parts)) part.at = at;
        init.sealed = body.sealed !== false;
    }
    const brief = { ...init.brief, ...body.brief };
    // Off until somebody asks for it. A build saved without a choice still counts as on.
    brief.kamige = { decisive: false, ...brief.kamige };
    const made = { ...init, title: body.title || init.title || '', brief, setup: withoutSource(body.setup) };
    const whole = await withInvitedCast(root, made, null, directories);
    return { status: 201, body: await resolveAnswer(root, await store.createBuild(root, whole, { at }), { directories }) };
}

/**
 * 'Surprise Me' for a kamige: a sealed build with a drawn genre and focus, still empty. Play's own run
 * writes it. The surprise it replaces, never kept and never played, goes once the new one is there.
 */
async function createSurprise(root, body, at, directories, replace) {
    const seed = newId();
    const asked = body.brief ?? {};
    const drawn = kamigeSurprise(seed, asked.genres);
    const init = {
        kind: 'kamige',
        sealed: true,
        origin: { kind: 'surprise' },
        brief: {
            ...asked,
            genres: asked.genres?.length || asked.text?.trim() ? asked.genres ?? [] : [drawn.genre],
            kamige: { decisive: false, ...asked.kamige, focus: asked.kamige?.focus ?? drawn.focus },
        },
        setup: { length: 'short', ...withoutSource(body.setup) },
    };
    init.setup.castSelection = invitedSelection(root, body.setup?.castSelection);
    try {
        const whole = await withInvitedCast(root, init, null, directories);
        const replaced = looseSurprises(root);
        const build = await store.createBuild(root, whole, { at, seed, replacing: replaced.length });
        for (const id of replaced) {
            try {
                await replace(id);
            } catch (error) {
                console.warn('[Boxes & Kitties] The surprise before this one could not be cleared away. The next draw tries again.', error);
            }
        }
        return { status: 201, body: await resolveAnswer(root, build, { directories }) };
    } catch (error) {
        if (init.setup.castSelection) deleteCastSelection(root, init.setup.castSelection.id);
        throw error;
    }
}

/** The surprise kamige the next draw replaces. */
export function looseSurprises(root) {
    return store.listBuilds(root, { kind: 'kamige' }).filter(card => card.loose).map(card => card.id);
}

/** 'Keep this surprise' on a kamige, which is a sealed build from the start. */
export async function keepKamigeSurprise(root, id, { at = nowIso() } = {}) {
    const found = requireWritableBuild(root, id);
    if (!isSealedKamige(found) || found.origin.kind !== 'surprise') throw new StoreError(409, 'not_a_surprise', 'That is not a surprise that can be kept.');
    const build = found.origin.kept ? found : await store.updateBuild(root, id, { at }, current => ({ ...current, origin: { ...current.origin, kept: true } }));
    return { build: buildCard(build) };
}

/** Only 'Make from a character' says which card a build was made from. */
function withoutSource(setup) {
    const kept = { ...setup };
    delete kept.source;
    return kept;
}

/**
 * A save cannot change which card the build was made from, or lose it by leaving it out. It can choose
 * another opening on that card, and null lets go of the card.
 */
function withSourceKept(next, current, sent) {
    if (sent === undefined) return next;
    const setup = withoutSource(next.setup);
    const source = sent?.source === null ? null : current.setup?.source;
    const chosen = source?.card && typeof sent?.source?.opening === 'string'
        ? { opening: sent.source.opening, openingHash: sent.source.openingHash ?? null }
        : {};
    return { ...next, setup: source ? { ...setup, source: { ...clone(source), ...chosen } } : setup };
}

// The only words a conversion writes into the brief. The card's own words are read as data when something is written.
const CARD_BRIEFS = Object.freeze({
    character: 'Make a story with the character I chose, starting from the situation, the opening and the lore on their card.',
    several: 'Make a story with the characters I chose, starting from the situation, the opening and the lore on the first one\'s card.',
    world: 'Make a story set in the world described by the character card I chose, starting from its situation, its opening and its lore.',
});

/**
 * 'Make from a character': an ordinary build from one card in the player's library. The card is only read.
 * The build keeps which card it was and what to take from it, invites the character as they are written,
 * and attaches the card's lorebooks. Nothing here asks a model.
 * @param {{card: string, kind: 'campaign'|'kamige', opening?: string, openingHash?: string|null, role?: 'character'|'world', embedded?: boolean, books?: string[], others?: string[], text?: string, length?: string, bond?: boolean}} body
 */
export async function createFromCard(root, body, { at = nowIso(), directories } = {}) {
    const from = await readCardSource(directories, body.card, { opening: body.opening, hash: body.openingHash ?? null, embedded: body.embedded ?? true, books: body.books ?? null });
    const role = body.role ?? from.roles[0];
    if (!from.roles.includes(role)) throw new StoreError(400, 'world_only', 'This card has nobody written on it. It can be the world of the story only.');
    const invited = role === 'character';
    const kamige = body.kind === 'kamige';
    // The world of a story brings nobody along, whoever was chosen before.
    const others = invited ? [...new Set(body.others ?? [])].filter(card => card !== from.card) : [];
    if (from.opening.startsWith('group-') && !others.length) throw new StoreError(400, 'unknown_opening', 'Choose an opening from the list.');
    const along = [];
    for (const card of others) {
        const { fields } = await readLibraryCard(directories, card, { guest: true });
        along.push({ key: card, avatar: card, name: cleanField(fields.name, 100) || 'Invited Guest', role: 'starter', tags: fields.tags });
    }
    if (body.bond && !(kamige && invited && from.bondable)) throw new StoreError(400, 'cannot_bond', 'Nobody on this card can be someone to bond with here.');
    const books = from.books.filter(book => book.used).map(book => book.name);
    const text = [CARD_BRIEFS[along.length ? 'several' : role], (body.text ?? '').trim()].filter(Boolean).join('\n\n');
    if (text.length > BUILD_LIMITS.brief) throw new StoreError(400, 'brief_too_long', 'That is too long. Shorten what you wrote and try again.');
    const selection = invited ? createCastSelection(root, { items: [{ key: from.card, avatar: from.card, name: from.name, role: 'starter', tags: from.tags }, ...along] }) : null;
    const init = {
        kind: body.kind,
        origin: { kind: 'mine' },
        brief: {
            text,
            genres: from.genre && hasCampaignGenre(from.genre) ? [from.genre] : [],
            ...(kamige ? { kamige: { decisive: false, ...(body.bond ? { bonded: [from.id] } : {}) } } : {}),
        },
        setup: {
            ...(body.length ? { length: body.length } : {}),
            castSelection: selection ? { id: selection.id, revision: selection.revision, manifestHash: selection.manifestHash } : null,
            lore: { books },
            source: { card: from.card, name: from.name, fingerprint: from.fingerprint, opening: from.opening, openingHash: from.openingHash, role, embedded: from.embedded?.used === true, books },
        },
    };
    try {
        let whole = kamige ? await withInvitedCast(root, init, null, directories) : init;
        if (body.bond) {
            // The relationship check is raised at once, as it is when somebody is made bondable on the Brief tab.
            const { reconcileRelationshipChecks } = await import('./run.js');
            const { build } = newBuild({ id: newId(), seed: 'check', at, ...whole });
            const checked = await reconcileRelationshipChecks(root, build, directories, { at });
            if (checked.added) whole = { ...whole, interview: checked.build.interview };
        }
        return { status: 201, body: await resolveAnswer(root, await store.createBuild(root, whole, { at }), { directories }) };
    } catch (error) {
        if (selection) deleteCastSelection(root, selection.id);
        throw error;
    }
}

/** What a run is going to do, for its answer. A sealed kamige tells how much work it is, not which steps. */
export function publicPlan(root, id, plan) {
    if (!plan || !isSealedKamige(store.requireBuild(root, id).build)) return plan;
    const { action, parts, voice, requests, thinking } = plan;
    return { action, parts, voice, requests, thinking };
}

/** The world a scenario comes with, and the input it was laid out over; null for a world written at Begin. */
function shippedWorld(root, scenarioId) {
    const bundled = bundledEntry(scenarioId);
    if (bundled) return { world: bundled.world, input: bundledWorldInput(bundled.scenario) };
    const own = isCampaignId(scenarioId) ? readUserScenario(root, scenarioId) : null;
    const base = own?.prebuiltWorld ? bundledEntry(own.prebuiltWorld) : null;
    if (!base || worldShape(base.scenario) !== worldShape(own)) return null;
    return { world: base.world, input: bundledWorldInput(base.scenario) };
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
const CAMPAIGN_BY = Object.freeze({ kind: 'campaign', label: '' });
const SCENARIO_BY = Object.freeze({ kind: 'scenario', label: '' });
export const WORLD_UNKEPT_NOTICE = 'Its world could not be kept word for word, so the rest is written when you play it.';

/**
 * Kept words that the world checks refuse (a world laid out by an older
 * version of the rules) keep the premise only, and the rest is written at
 * Play; the kept build is never stored broken.
 */
function compiledOrPremise(kept, origin) {
    const { build } = newBuild({ id: 'aaaaaaaaaaaaaaaaaaaa', seed: 'check', at: null, origin: { ...origin, ...(kept.layout ? { layout: kept.layout } : {}) }, parts: kept.parts });
    if (!compileBuild(build).errors.length) return { ...kept, notices: [] };
    return { parts: { premise: kept.parts.premise }, layout: null, notices: [WORLD_UNKEPT_NOTICE] };
}

/**
 * The worldgen input a campaign's world was laid out over: recorded at
 * Begin, or for a campaign begun before that, the bundled scenario its
 * bundled world came from. Null when it cannot be known.
 */
function campaignInput(root, campaign, world) {
    if (campaign.worldInput?.seed) return worldgenInput(campaign.worldInput);
    if (world?.madeBy?.kind !== 'bundled') return null;
    const ref = campaign.frozen?.scenario ?? {};
    const own = ref.source === 'user' && isCampaignId(ref.id) ? readUserScenario(root, ref.id) : null;
    const entry = bundledEntry(own?.prebuiltWorld ?? ref.id);
    return entry ? bundledWorldInput(entry.scenario) : null;
}

/**
 * 'Keep as a build' (plan 2.7): a campaign's beginning (the scenario, the
 * world and the opening) becomes a build. An ended campaign is kept open; a
 * running one only sealed, so its secrets stay sealed until it ends. Its
 * progress and its saved checkpoint are never read, and the Campaign Register
 * is not written. Its Chatroom's switch, style and extra characters come along,
 * never what was said there.
 * @param {{campaign: object, world: object, opening: string|null, ended: boolean, campaignId?: string}} beginning from
 *   store/restart.js readBeginning, with the id of the campaign that was asked for
 */
export async function keepCampaign(root, { campaign, world, opening, ended, campaignId = campaign.id }, { at = nowIso(), directories = null } = {}) {
    if (world?.sealed?.kamige) throw new StoreError(409, 'kamige_not_kept', 'A kamige cannot be kept as a build yet. Start a new telling of it instead.');
    const frozen = campaign.frozen ?? {};
    const input = campaignInput(root, campaign, world);
    const base = input ?? { genreId: frozen.genre, secondaryId: frozen.secondaryGenre ?? null, intensity: frozen.content?.intensity ?? null, premise: {} };
    const premise = keptPremise(world, base, { title: campaign.title, length: frozen.length ?? null, recommendedTier: frozen.tier ?? null });
    // Without the layout the words cannot be laid out again: the premise is kept and the rest written at Play.
    const kept = input
        ? compiledOrPremise(keptBuild({ world, input, premise, opening, by: CAMPAIGN_BY, at }), { kind: 'campaign' })
        : { ...keptBuild({ input: null, premise, by: CAMPAIGN_BY, at }), notices: [WORLD_UNKEPT_NOTICE] };
    // Its Bible and keepsakes as frozen at Begin; an invited character's keepsake travels by name.
    const ally = (world?.sealed?.allies ?? []).find(entry => Number(entry.joinsAct) === 1)?.name ?? null;
    const owner = item => (item.mine ? 'player' : item.owner === ally ? 'ally' : `named:${item.owner}`);
    if (campaign.bible?.length) kept.parts.bible = { value: clone(campaign.bible), status: 'drafted', by: CAMPAIGN_BY, at };
    // Its opening direction comes along beside a kept first scene.
    if (campaign.openingDirection) kept.parts.opening = { value: { direction: campaign.openingDirection, pinned: kept.parts.opening?.value.pinned ?? null }, status: 'drafted', by: CAMPAIGN_BY, at };
    if (campaign.keepsakes?.length) kept.parts.keepsakes = { value: campaign.keepsakes.map(item => ({ owner: owner(item), name: item.name, about: item.about })), status: 'drafted', by: CAMPAIGN_BY, at };
    const room = readRoom((ended ? archiveDir : campaignDir)(root, campaignId));
    const init = {
        title: campaign.title ?? '',
        origin: { kind: 'campaign', campaignId: campaign.id, ...(kept.layout ? { layout: kept.layout } : {}) },
        sealed: !ended,
        setup: {
            gm: frozen.gm?.id ?? null,
            gmInStory: frozen.gm?.asNpc === true,
            tier: frozen.tier ?? null,
            length: frozen.length ?? null,
            lore: frozen.lore ?? undefined,
            chatroom: room?.extraCards?.length ? { enabled: false, style: 'in-world', extraCards: room.extraCards.map(key => ({ key })) } : undefined,
        },
        parts: kept.parts,
    };
    return { status: 201, body: await resolveAnswer(root, await store.createBuild(root, init, { at }), { directories, extras: { notices: kept.notices } }) };
}

/**
 * 'Keep this surprise' (plan 2.2): the drawn surprise becomes a sealed build,
 * listed under 'Kept surprises' and in Mine. Its brief, lorebooks and main
 * characters come along; its world comes along word for word when it is
 * written, laid out as the draw laid it, and otherwise is written at Play.
 * @param {{draft: object, world: object|null, input: object}} source the draft, its world and its worldgen input
 */
export async function keepSurprise(root, { draft, world, input }, { at = nowIso(), directories = null } = {}) {
    const surprise = draft.surprise ?? {};
    const options = surprise.options ?? {};
    const draws = surprise.draws ?? {};
    const scenario = draft.scenario ?? {};
    const tier = options.tier && typeof draws.tier === 'string' ? draws.tier : null;
    const kept = compiledOrPremise(keptBuild({
        world,
        input,
        premise: keptPremise(world, input, { title: scenario.title, pitch: scenario.pitch, length: scenario.length ?? null, recommendedTier: tier ?? scenario.recommendedTier ?? null, notes: scenario.notes ?? '' }),
        by: SURPRISE_BY,
        at,
    }), { kind: 'surprise' });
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
    return { status: 201, body: await resolveAnswer(root, await createOwned(root, init, { at }), { directories, extras: { notices: kept.notices } }) };
}

/** A sealed campaign takes its setup as sent, and an answer for any question by its round and id. */
function sealedCampaignPatch(next, body) {
    if (body.setup !== undefined) next.setup = body.setup;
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
    return next;
}

function withSyncedMeterNames(build, previousInterview) {
    if (build?.kind !== 'kamige' || !build.brief?.kamige?.meters?.length || !build.interview) return build;
    const synced = syncMeterNamesFromInterview(build.brief.kamige.meters, build.interview, previousInterview, { onlyChanged: true });
    if (!synced.changed) return build;
    return { ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, meters: synced.meters } } };
}

/** Lays the screen's changes over a sealed build: the brief, the answers and the setup choices only. */
function sealedPatch(current, body, extra = {}) {
    if (body.title !== undefined || body.parts !== undefined) throw sealedError();
    let next = clone(current);
    if (body.brief !== undefined) {
        const settings = current.brief.kamige;
        next.brief = settings ? { ...body.brief, kamige: { ...body.brief.kamige, ...(settings.bonded ? { bonded: settings.bonded } : {}) } } : body.brief;
    }
    if (!isSealedKamige(current)) return sealedCampaignPatch(next, body);
    if (body.setup !== undefined) next.setup = mergeSealedSetup(current.setup, body.setup);
    if (body.interview !== undefined) {
        const secrets = sealedSecrets(current, extra);
        next.interview = patchSealedInterview(current.interview, body.interview, secrets);
    }
    return withSyncedMeterNames(next, current.interview);
}

/** A pending decision only applies when the saved check still names the same subject, card version, trait and words. */
function sameCheckIdentity(a, b) {
    if (!a || !b || a.id !== b.id) return false;
    return a.trait === b.trait
        && a.asWritten === b.asWritten
        && a.proposed === b.proposed
        && a.subject?.kind === b.subject?.kind
        && a.subject?.key === b.subject?.key
        && (a.subject?.cardHash ?? null) === (b.subject?.cardHash ?? null);
}

/**
 * Applies player answers from a save onto the server's interview: rounds come
 * from the save, while character checks keep their server-authored subject,
 * card hash and wording, taking a player decision only for the exact same check.
 */
function patchInterview(current, incoming) {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return incoming;
    const savedChecks = Array.isArray(current.interview?.characterChecks) ? current.interview.characterChecks : [];
    const sentChecks = Array.isArray(incoming.characterChecks) ? incoming.characterChecks : [];
    const characterChecks = savedChecks.map((check) => {
        const match = sentChecks.find(item => item?.id === check.id);
        if (!sameCheckIdentity(check, match)) return check;
        if (match.decision !== 'keep' && match.decision !== 'allow') return check;
        return { ...check, decision: match.decision };
    });
    return {
        ...incoming,
        rounds: incoming.rounds === undefined ? current.interview?.rounds ?? [] : incoming.rounds,
        characterChecks,
    };
}

/**
 * The player's own changes, part by part in the order parts depend on each
 * other: unlocks first, then words (each recorded against the parts upstream
 * of it), then locks. A part left as it was keeps its status.
 */
function openPatch(saved, body, at, notices = [], castOf = undefined) {
    const current = withKeys(withSceneBasis(saved));
    let next = clone(current);
    if (body.title !== undefined) next.title = body.title;
    if (body.brief !== undefined) next.brief = body.brief;
    if (body.interview !== undefined) next.interview = current.kind === 'kamige' ? patchInterview(current, body.interview) : body.interview;
    if (body.setup !== undefined) next.setup = body.setup;
    const changes = body.parts ?? {};
    const partIds = partIdsOf(current.kind);
    if (!Object.keys(changes).every(part => partIds.includes(part))) throw new StoreError(400, 'bad_part', '\'parts\' is not valid.');
    for (const part of partIds) if (changes[part]?.locked === false) next = setLock(next, part, false);
    for (const part of stepOrder(Object.keys(changes), current.kind).flat()) {
        const change = changes[part];
        if (change.value === undefined) continue;
        if (valueHash(sanitisePartValue(part, change.value, undefined, part, current.kind)) === valueHash(next.parts[part].value)) continue;
        next = setPart(next, part, change.value, { by: { kind: 'player', label: '' }, at, basis: basisFor(next, part) });
    }
    for (const part of partIds) if (changes[part]?.locked === true) next = setLock(next, part, true);
    if (current.kind === 'kamige') next = withSyncedMeterNames(next, current.interview);
    const adjusted = current.kind === 'kamige' ? withMeters(withRenames(withKeys(next, current), current), current, notices, castOf) : next;
    assertLockedUnchanged(next, adjusted);
    return markStale(withSceneBasis(adjusted, current));
}

/**
 * Saves the builder screen's changes. Needs the revision they were made
 * against; a different one is refused with 409 build_changed.
 * @param {{revision: number, saveId?: string, title?: string, brief?: object, interview?: object, setup?: object,
 *   parts?: Record<string, {value?: unknown, locked?: boolean}>}} body
 */
/** Lays out the chapters of a kamige with every word left blank. No model is asked. */
const CLEARED = ['scenes', 'talks', 'script', 'routes', 'endings'];

/** Empties the chapters. What stood there is kept as a version first. */
async function clearFrame(root, id, revision, at, directories) {
    const parts = Object.fromEntries(CLEARED.map(part => [part, { value: emptyPartValue(part, 'kamige') }]));
    const cleared = current => {
        if (current.kind !== 'kamige' || current.sealed) throw new StoreError(409, 'no_frame', 'Only an open kamige has chapters to clear.');
        return openPatch(current, { parts }, at);
    };
    // A refusal, such as a locked part, comes before the version is written.
    const current = requireWritableBuild(root, id);
    cleared(current);
    if (current.revision === revision) await saveVersion(root, id, { name: 'Before clearing the chapters' }, { at });
    return resolveAnswer(root, await store.updateBuild(root, id, { revision, at }, cleared), { directories });
}

export async function layFrame(root, id, body, { at = nowIso(), directories = null } = {}) {
    if (!Number.isInteger(body?.revision)) throw new StoreError(400, 'bad_revision', 'A save needs the revision it was made against.');
    if (body.clear) return clearFrame(root, id, body.revision, at, directories);
    let notices = [];
    const saved = await store.updateBuild(root, id, { revision: body.revision, at }, async current => {
        notices = [];
        if (current.kind !== 'kamige' || current.sealed) throw new StoreError(409, 'no_frame', 'Only an open kamige has chapters to lay out.');
        await assertCastPresent(root, current, directories);
        const cast = kamigeCast(root, current);
        const { parts, brief } = kamigeFrame(current, cast);
        let next = clone(current);
        next.brief.kamige = framedBrief(current, brief);
        for (const part of ['scenes', 'endings', 'routes'].filter(name => parts[name])) {
            next = setPart(next, part, parts[part], { by: { kind: 'player', label: '' }, at, basis: basisFor(next, part) });
        }
        const priced = withPrices(next, notices, () => cast);
        assertLockedUnchanged(next, priced);
        return markStale(withSceneBasis(priced, current));
    });
    return resolveAnswer(root, saved, { directories, extras: notices.length ? { notices } : {} });
}

export async function putBuild(root, id, body, { at = nowIso(), directories = null } = {}) {
    if (!Number.isInteger(body?.revision)) throw new StoreError(400, 'bad_revision', 'A save needs the revision it was made against.');
    let advisories = [];
    let renamed = null;
    let notices = [];
    const existing = store.readBuild(root, id);
    const sealedExtra = existing && !existing.readOnly && isSealedKamige(existing.build)
        ? await loadSealedExtra(root, existing.build, directories)
        : null;
    const saved = await store.updateBuild(root, id, { revision: body.revision, at, saveId: body.saveId ?? null }, async current => {
        notices = [];
        let next = current.sealed
            ? sealedPatch(current, body, isSealedKamige(current) ? sealedExtra ?? syncSealedExtra(root, current) : {})
            : openPatch(current, body, at, notices, () => {
                const now = kamigeCast(root, { ...current, setup: { ...current.setup, ...body.setup } });
                // Somebody taken out by this very save can still be named by it: the build remembers who was invited.
                return { gm: now.gm ?? kamigeCast(root, current).gm, invited: [...now.invited, ...(current.setup?.castSelection?.people ?? [])] };
            });
        next = withSourceKept(next, current, body.setup);
        if (next.kind === 'kamige') next = await withInvitedCast(root, next, current, directories);
        // A card that was edited, came back or moved is asked about again.
        const castChanged = JSON.stringify(next.setup?.castSelection ?? null) !== JSON.stringify(current.setup?.castSelection ?? null);
        // Making somebody bondable raises the plan's relationship check at
        // once, whenever that choice is made, and turning the Game Master out
        // of the story takes theirs away. Any save newly allowing a check also
        // revalidates against the current cards on disk before consent lands.
        const allowedChanged = body.interview !== undefined && (next.interview?.characterChecks ?? []).some((check) => {
            const before = (current.interview?.characterChecks ?? []).find(item => item.id === check.id);
            return check.decision === 'allow' && before?.decision !== 'allow';
        });
        if (directories && next.kind === 'kamige' && (castChanged || checkSignature(next) !== checkSignature(current) || allowedChanged)) {
            // Loaded here rather than beside the other imports: the job
            // runner's own imports read the server config as they load, which
            // a test of these commands has not set.
            // Read from the checked build: a save may hold only the setup
            // fields it changed, and the checks need the whole setup.
            const { reconcileRelationshipChecks } = await import('./run.js');
            const checked = await reconcileRelationshipChecks(root, sanitiseBuild(next).build, directories, { at });
            if (checked.added) next = { ...next, interview: checked.build.interview };
        }
        renamed = current.sealed ? null : renamedSince(next, withKeys(current));
        advisories = sanitiseBuild(next).advisories;
        return next;
    });
    return resolveAnswer(root, saved, {
        directories,
        extras: { advisories, ...(renamed ? { renamed } : {}), ...(notices.length ? { notices } : {}) },
    });
}

/** 'Duplicate': '<title> (copy)', a new id, the same seed and parts, no versions and no play history. */
export async function duplicateBuild(root, id, { at = nowIso(), directories = null, as = null, open = false } = {}) {
    const found = requireWritableBuild(root, id);
    if (as === 'kamige') return convertBuild(root, found, { at, directories });
    if (open && !isSealedKamige(found)) throw new StoreError(409, 'not_sealed', 'This kamige is open already. Duplicate it to change a copy.');
    // 'Build it with me': the copy is open and the sealed one stays as it is.
    const source = open ? { ...found, sealed: false, origin: { kind: 'mine' }, interview: openInterview(found) } : found;
    const title = source.title || source.parts.premise.value.title || (source.kind === 'kamige' ? 'Kamige build' : 'Campaign build');
    const setup = clone(source.setup);
    // The copy gets its own cast selection, so changing one build's cast never changes the other's.
    const copied = copiedSelection(root, source.setup.castSelection);
    // A kamige whose invitation is gone still points at it, so its copy says who is missing too.
    if (copied || source.kind !== 'kamige') setup.castSelection = copied;
    try {
        const whole = source.kind === 'kamige' ? await withInvitedCast(root, { ...source, setup }, source, directories, { copy: true }) : { ...source, setup };
        const build = await store.createBuild(root, {
            kind: source.kind,
            title: `${title.slice(0, 80 - COPY_SUFFIX.length).trimEnd()}${COPY_SUFFIX}`,
            origin: { ...clone(source.origin), buildId: source.id },
            sealed: source.sealed,
            brief: clone(source.brief),
            interview: clone(whole.interview),
            setup: whole.setup,
            parts: clone(whole.parts),
        }, { at, seed: source.seed });
        return { status: 201, body: await resolveAnswer(root, build, { directories }) };
    } catch (error) {
        if (copied) deleteCastSelection(root, copied.id);
        throw error;
    }
}

/** The question rounds a sealed kamige showed, for its open copy. The ones it never showed stay behind. */
function openInterview(build) {
    const { rounds } = publicInterview(build.interview, sealedSecrets(build));
    return {
        rounds: rounds.map(round => ({ ...round, questions: round.questions.map(question => ({ ...question, ...(question.answer ? { answerBy: 'player' } : {}) })) })),
        characterChecks: [],
    };
}

/** A campaign knows by its position which skill an action tests; a kamige action names it. The sentences stay as written. */
function withSkills(places) {
    return places.map((place, index) => ({ ...place, actions: place.actions.map((text, at) => ({ skill: slotSkill(index, at) ?? 'notice', text })) }));
}

/**
 * 'Make a kamige from this' on a campaign build: a new kamige with its premise, goals, places, people, Bible
 * and invited characters. Everything a kamige tells in its own way starts empty. The campaign build is only read.
 */
async function convertBuild(root, source, { at, directories }) {
    if (source.kind === 'kamige') throw new StoreError(409, 'already_kamige', 'This is a kamige already. Duplicate it to change a copy.');
    const { gm, gmInStory, persona, lore, length, castSelection, source: card } = clone(source.setup);
    const copied = copiedSelection(root, castSelection);
    const parts = Object.fromEntries(CARRIED_PARTS.filter(part => source.parts[part].status !== 'empty').map(part => {
        const { value, status, locked, by, at: when } = clone(source.parts[part]);
        return [part, { value: part === 'places' ? withSkills(value) : value, status, locked, by, at: when }];
    }));
    try {
        const whole = await withInvitedCast(root, {
            kind: 'kamige',
            title: source.title,
            origin: { kind: 'mine', buildId: source.id },
            sealed: source.sealed,
            brief: { mode: source.brief.mode, genres: source.brief.genres, kamige: { decisive: false } },
            setup: { gm, gmInStory, persona, lore, length: length ?? source.parts.premise.value.length, castSelection: copied, ...(card ? { source: card } : {}) },
            parts,
        }, null, directories);
        const build = await store.createBuild(root, whole, { at });
        const notices = parts.places && !source.sealed ? [uiText('Each action on the World tab now names the skill your campaign tests for it, and you can change it there.')] : [];
        return { status: 201, body: await resolveAnswer(root, build, { directories, extras: notices.length ? { notices } : {} }) };
    } catch (error) {
        if (copied) deleteCastSelection(root, copied.id);
        throw error;
    }
}

/** A copy of the characters the player invited in Setup, who are never left out without a word. */
function invitedSelection(root, ref) {
    const copy = copiedSelection(root, ref);
    if (ref && !copy) throw lostInvitesError();
    return copy;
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
export async function deleteBuild(root, id, { album = null, only = null, onRemoved = null } = {}) {
    const carry = isKamige(root, id) ? syncCarry(root).get(id) : null;
    const holds = Boolean(carry) && Object.keys(carry.runs).length + Object.keys(carry.pictures).length > 0;
    if (holds && !album) {
        throw new StoreError(409, 'album_choice', 'Forget its Album too? If you keep it, the endings you found stay in your Album. If you forget it, they go with the kamige.');
    }
    // Forgetting comes first: it can refuse, and then nothing has changed.
    if (album === 'forget' && (holds || carry?.damaged)) forgetTellings(root, id);
    return store.removeBuild(root, id, { only, onRemoved });
}

/** Whether a build is a kamige. A damaged file is neither, and can still be deleted. */
function isKamige(root, id) {
    try {
        return store.readBuild(root, id)?.build.kind === 'kamige';
    } catch {
        return false;
    }
}

/**
 * Refuses work a model cannot do for this kind of build, and parts the build does not have. Play's own run
 * is refused like Play itself when writing the rest would not make the kamige playable.
 */
export async function assertModelWork(root, id, { action, parts = null, finish = false }, { directories = null, writing = false } = {}) {
    const kamige = isKamige(root, id);
    if (!kamige && parts?.some(part => !PART_IDS.includes(part))) throw new StoreError(400, 'bad_part', uiText('A campaign does not have that part.'));
    const { build } = store.requireBuild(root, id);
    if (kamige) await assertCastPresent(root, build, directories);
    if (build.setup?.source?.card) await assertSourceReadable(build, kamige ? (await verifyInvitedCast(root, build, directories)).people : [], directories);
    if (kamige && finish && !writing) {
        try {
            await playPlanFor(root, id, directories);
        } catch (error) {
            if (!error?.unfinished) throw error;
        }
    }
    return kamige ? 'kamige' : 'campaign';
}

export function listVersions(root, id) {
    return { versions: store.listBuildVersions(root, id), limit: BUILD_LIMITS.versions };
}

export async function saveVersion(root, id, { name = '' } = {}, { at = nowIso() } = {}) {
    const version = await store.saveBuildVersion(root, id, { name, at });
    return { status: 201, body: { version, versions: store.listBuildVersions(root, id), limit: BUILD_LIMITS.versions } };
}

/** Restore saves the current state as a version first, so it can be undone. */
export async function restoreVersion(root, id, n, { revision } = {}, { at = nowIso(), directories = null } = {}) {
    // A version remembers the cards as they were then, so its people are looked for again as on a save.
    const settle = async (version, current) => {
        if (version.kind !== 'kamige' || !directories) return version;
        const restored = await withCardsMovedSince(version, current, directories);
        const next = await withInvitedCast(root, restored, restored, directories);
        const { reconcileRelationshipChecks } = await import('./run.js');
        const checked = await reconcileRelationshipChecks(root, sanitiseBuild(next).build, directories, { at });
        return checked.added ? { ...next, interview: checked.build.interview } : next;
    };
    const { build, snapshot } = await store.restoreBuildVersion(root, id, n, { revision, at, settle });
    return resolveAnswer(root, build, { directories, extras: { snapshot } });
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
export async function acceptSuggestion(root, id, proposalId, { revision, confirmStale = false } = {}, { at = nowIso(), directories = null } = {}) {
    const saved = await store.updateBuild(root, id, { revision, at }, current => {
        if (current.sealed) throw sealedError();
        const proposal = current.proposals.find(item => item.id === proposalId);
        const basis = proposal && partIdsOf(current.kind).includes(proposal.part) ? basisFor(current, proposal.part) : null;
        const from = withSceneBasis(current);
        const next = acceptProposal(from, proposalId, { at, confirmStale, basis });
        if (current.kind !== 'kamige') return markStale(withSceneBasis(next, from));
        // New names in a suggestion are followed everywhere, as names typed by hand are.
        const fromKeyed = withKeys(from);
        const keyed = withKeys(next, fromKeyed);
        const adjusted = withRenames(keyed, fromKeyed);
        assertLockedUnchanged(keyed, adjusted);
        return markStale(withSceneBasis(adjusted, from));
    });
    return resolveAnswer(root, saved, { directories });
}

/** 'Discard': the suggestion goes; the part is left as it is. */
export async function discardSuggestion(root, id, proposalId, { at = nowIso(), directories = null } = {}) {
    const saved = await store.updateBuild(root, id, { at }, current => {
        if (!current.proposals.some(item => item.id === proposalId)) throw new StoreError(404, 'unknown_proposal', 'That suggestion is no longer waiting.');
        return discardProposal(current, proposalId);
    });
    return resolveAnswer(root, saved, { directories });
}

async function fingerprintOf(directories, key) {
    try {
        return (await readCard(directories, key)).cardHash;
    } catch {
        return null;
    }
}

/**
 * The build's invited characters as names, roles and fingerprints, the only card data a file carries,
 * and each card's key and name for the keepsakes they carry.
 */
async function fileCards(root, build, directories) {
    const cards = [];
    const names = new Map();
    const owners = new Map();
    let waiting = build.setup.invited;
    if (build.kind === 'kamige') {
        const cast = await castForFile(root, build, directories);
        for (const { id, key, name, role, fingerprint, owner } of cast.people) {
            names.set(key, name);
            if (owner) owners.set(key, owner);
            const listed = build.setup.invited.find(card => (card.id ? card.id === id : card.name === name));
            cards.push({ id, name, role, fingerprint, fit: build.setup.castFit[key] ?? listed?.fit ?? '' });
        }
        waiting = [...cast.waiting, ...waiting.filter(card => card.role === 'chatroom')];
    } else if (build.setup.castSelection) {
        let selection = null;
        try {
            selection = getCastSelection(root, build.setup.castSelection.id);
        } catch {
            selection = null;
        }
        for (const item of selection?.items ?? []) {
            names.set(item.key, item.name);
            cards.push({
                name: item.name,
                role: item.role === 'starter' ? 'main' : 'guest',
                fingerprint: await fingerprintOf(directories, item.key),
                fit: build.setup.castFit[item.key] ?? '',
            });
        }
    }
    for (const card of build.setup.chatroom.extraCards) cards.push({ name: card.name || card.key.replace(/\.png$/i, ''), role: 'chatroom', fingerprint: await fingerprintOf(directories, card.key) ?? card.cardHash });
    // Names an earlier import brought in that are still waiting for a card.
    cards.push(...waiting);
    return { cards, names, owners };
}

/** The export file. A sealed build's file can be read in a text editor; the export dialog says so. */
export async function exportBuild(root, id, { directories = null } = {}) {
    const build = requireWritableBuild(root, id);
    const promptChanged = Object.hasOwn(readStyles(root).prompts, build.setup.chatroom.style);
    return { file: exportBuildFile(build, { ...await fileCards(root, build, directories), promptChanged }), fileName: buildFileName(build) };
}

/**
 * The Chatroom's extra characters a file names, matched to this account's own
 * cards when one has the same name and is the very same card. The others stay
 * as names until the player picks somebody.
 */
async function matchedRoom(setup, directories) {
    const wanted = setup.invited.filter(card => card.role === 'chatroom' && card.fingerprint);
    if (!directories || !wanted.length) return setup;
    const library = (await listAllMatchingKeys(directories).catch(() => ({ items: [] }))).items;
    const found = new Map();
    for (const card of wanted) {
        for (const item of library.filter(entry => entry.name === card.name)) {
            if (await fingerprintOf(directories, item.key) !== card.fingerprint) continue;
            found.set(card, { key: item.key, name: item.name, cardHash: card.fingerprint });
            break;
        }
    }
    return { ...setup, chatroom: { ...setup.chatroom, extraCards: [...found.values()] }, invited: setup.invited.filter(card => !found.has(card)) };
}

/**
 * Imports a build file as a new build. Unknown fields are left out and
 * reported, every text is cleaned, and a part the world checks refuse comes in
 * as 'Needs another look'. Lorebooks this account does not have are listed.
 */
export async function importBuild(root, raw, { directories = null, at = nowIso() } = {}) {
    // First of all: writing a file out to weigh it would itself fail on one nested without end.
    assertShallow(raw);
    if (Buffer.byteLength(JSON.stringify(raw ?? null), 'utf8') > BUILD_LIMITS.bytes) {
        throw new StoreError(413, 'build_file_too_large', `That file is larger than 2 MiB, the most one ${raw?.kind === 'kamige' ? 'kamige' : 'campaign'} build can hold.`);
    }
    const read = readBuildFile(raw);
    const setup = await matchedRoom(read.init.setup, directories);
    const build = await store.createBuild(root, { ...read.init, setup }, { at, ...(read.seed ? { seed: read.seed } : {}) });
    const available = directories ? new Set((await listAvailableLorebooks(directories)).books.map(book => book.name)) : new Set();
    return {
        status: 201,
        body: await resolveAnswer(root, build, {
            directories,
            extras: {
                notices: read.notices,
                advisories: read.advisories,
                invalid: read.invalid,
                cards: setup.invited,
                missingBooks: read.books.filter(book => !available.has(book)),
            },
        }),
    };
}
