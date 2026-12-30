// Campaign build routes, mounted at /api/boxes-and-kitties/builds (plan 3.6).
// Every body has a closed shape: unknown fields are refused here, and the
// words inside a build are cleaned by the build model. Sign-in, the CSRF
// check and the account come from the same middleware as every other Boxes &
// Kitties route; builder/commands.js does the work.

import express from 'express';

import * as bk from '../boxes-and-kitties/service.js';
import * as builds from '../boxes-and-kitties/builder/commands.js';
import { cardSheet, readCardSource } from '../boxes-and-kitties/builder/card-source.js';
import { BUILD_KINDS, BUILD_LIMITS, partIdsOf } from '../boxes-and-kitties/builder/model.js';
import { LENGTHS } from '../boxes-and-kitties/rules/tables/v1.js';
import { BUILD_ACTIONS } from '../boxes-and-kitties/builder/run.js';
import { INSTRUCTION_MAX, REVISE_CHIP_IDS } from '../boxes-and-kitties/modules/build-revise.js';
import * as generations from '../boxes-and-kitties/generation-jobs.js';
import { redactSecrets } from '../boxes-and-kitties/llm-dispatch.js';
import { BUNDLED_ID_PATTERN, ID_PATTERN } from '../boxes-and-kitties/store/paths.js';

export const router = express.Router();

// A build record is at most 2 MiB as saved; the body may carry a little more
// so an over-large build gets the store's own message, not a parser error.
export const BUILD_BODY_LIMIT = '3mb';

const SERVER_FAULT = 'Something went wrong. Your campaign builds are safe; try again.';
const VERSION = /^[1-9]\d{0,5}$/;
const SAVE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SUBMISSION = /^[A-Za-z0-9._:-]{8,200}$/;
const PROPOSAL_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

class RequestError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'RequestError';
        this.status = status;
        this.code = code;
    }
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = max => value => typeof value === 'string' && value.length <= max;
const isRevision = value => Number.isInteger(value) && value >= 1;
const isOpeningHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function closed(shape) {
    const validate = body => {
        if (!isPlainObject(body)) throw new RequestError(400, 'bad_request', 'The body must be an object.');
        for (const key of Object.keys(body)) {
            if (!Object.hasOwn(shape, key)) throw new RequestError(400, 'unknown_field', `'${key}' is not a field this route accepts.`);
        }
        for (const [key, rule] of Object.entries(shape)) {
            if (body[key] === undefined) {
                if (rule.required) throw new RequestError(400, rule.code ?? 'missing_field', `'${key}' is required.`);
                continue;
            }
            if (!rule.check(body[key])) throw new RequestError(400, rule.code ?? 'bad_field', `'${key}' is not valid.`);
        }
        return body;
    };
    validate.fields = Object.freeze(Object.keys(shape));
    return validate;
}

const ALL_PARTS = partIdsOf('kamige');
const isPartList = value => Array.isArray(value) && value.length > 0 && value.length <= ALL_PARTS.length
    && value.every(part => ALL_PARTS.includes(part)) && new Set(value).size === value.length;

function isPartChanges(value) {
    if (!isPlainObject(value)) return false;
    return Object.entries(value).every(([part, change]) => partIdsOf('kamige').includes(part)
        && isPlainObject(change)
        && Object.keys(change).length > 0
        && Object.keys(change).every(key => key === 'value' || key === 'locked')
        && (change.locked === undefined || typeof change.locked === 'boolean'));
}

export const SCHEMAS = Object.freeze({
    create: closed({
        kind: { check: value => BUILD_KINDS.includes(value), code: 'bad_kind' },
        title: { check: isText(200), code: 'bad_title' },
        brief: { check: isPlainObject, code: 'bad_brief' },
        setup: { check: isPlainObject, code: 'bad_setup' },
        origin: { check: value => value === 'mine' || value === 'surprise', code: 'bad_origin' },
        scenarioId: { check: value => typeof value === 'string' && (ID_PATTERN.test(value) || BUNDLED_ID_PATTERN.test(value)), code: 'bad_scenario' },
        // 'Keep the secrets sealed' from Surprise Me, or for 'Build out' of a scenario that comes with its world.
        sealed: { check: value => typeof value === 'boolean', code: 'bad_sealed' },
    }),
    // 'Make from a character'. Which openings and books there are is the card's to say, and is checked against it.
    fromCard: closed({
        card: { required: true, check: isText(200), code: 'bad_avatar' },
        kind: { required: true, check: value => BUILD_KINDS.includes(value), code: 'bad_kind' },
        opening: { check: isText(40), code: 'unknown_opening' },
        openingHash: { check: value => value === null || isOpeningHash(value), code: 'unknown_opening' },
        role: { check: value => value === 'character' || value === 'world', code: 'bad_role' },
        embedded: { check: value => typeof value === 'boolean', code: 'bad_book' },
        books: { check: value => Array.isArray(value) && value.length <= 16 && value.every(isText(200)), code: 'bad_book' },
        others: { check: value => Array.isArray(value) && value.every(isText(200)), code: 'bad_avatar' },
        text: { check: isText(BUILD_LIMITS.brief), code: 'bad_brief' },
        length: { check: value => Object.hasOwn(LENGTHS, value), code: 'bad_length' },
        bond: { check: value => typeof value === 'boolean', code: 'bad_bond' },
    }),
    put: closed({
        revision: { required: true, check: isRevision, code: 'bad_revision' },
        saveId: { check: value => typeof value === 'string' && SAVE_ID.test(value), code: 'bad_save_id' },
        title: { check: isText(200), code: 'bad_title' },
        brief: { check: isPlainObject, code: 'bad_brief' },
        interview: { check: isPlainObject, code: 'bad_interview' },
        setup: { check: isPlainObject, code: 'bad_setup' },
        parts: { check: isPartChanges, code: 'bad_part' },
    }),
    empty: closed({}),
    // 'Make a kamige from this' on a campaign build; 'Build it with me' on a sealed kamige.
    copy: closed({
        as: { check: value => value === 'kamige', code: 'bad_kind' },
        open: { check: value => value === true, code: 'bad_request' },
    }),
    frame: closed({
        revision: { required: true, check: value => Number.isInteger(value) && value >= 1, code: 'bad_revision' },
        clear: { check: value => typeof value === 'boolean', code: 'bad_request' },
    }),
    // What becomes of a kamige's Album when its build is deleted.
    remove: closed({ album: { check: value => value === 'keep' || value === 'forget', code: 'bad_album' } }),
    version: closed({ name: { check: isText(80), code: 'bad_name' } }),
    restore: closed({ revision: { required: true, check: isRevision, code: 'bad_revision' } }),
    // 'instruction' and 'chip' belong to 'revise'; 'sample-opening' writes the first scene as a suggestion.
    run: closed({
        revision: { required: true, check: isRevision, code: 'bad_revision' },
        action: { required: true, check: value => BUILD_ACTIONS.includes(value), code: 'bad_action' },
        parts: { check: isPartList, code: 'bad_part' },
        instruction: { check: isText(INSTRUCTION_MAX), code: 'bad_instruction' },
        chip: { check: value => REVISE_CHIP_IDS.includes(value), code: 'bad_chip' },
        // Play on a kamige with parts missing: keep a version, then write what it still needs.
        finish: { check: value => value === true, code: 'bad_request' },
    }),
    estimate: closed({
        action: { required: true, check: value => BUILD_ACTIONS.includes(value), code: 'bad_action' },
        parts: { check: isPartList, code: 'bad_part' },
        instruction: { check: isText(INSTRUCTION_MAX), code: 'bad_instruction' },
        chip: { check: value => REVISE_CHIP_IDS.includes(value), code: 'bad_chip' },
    }),
    accept: closed({
        revision: { check: isRevision, code: 'bad_revision' },
        confirmStale: { check: value => typeof value === 'boolean', code: 'bad_confirm' },
    }),
});

function accountRoot(request) {
    const root = request.user?.directories?.root;
    if (typeof root !== 'string' || !root) throw new RequestError(401, 'no_account', 'Sign in to play Boxes & Kitties.');
    bk.rememberDirectories(root, request.user.directories);
    return root;
}

/** The feature root, after the same recovery every Boxes & Kitties route waits for. */
async function featureRoot(request) {
    return bk.readyRoot(accountRoot(request));
}

function generationContext(request) {
    const root = accountRoot(request);
    return { root, directories: request.user.directories, owner: generations.generationOwner(root, request.user.profile?.handle) };
}

function sendError(response, error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
        console.error('[boxes-and-kitties]', error);
        if (!response.headersSent) response.status(status).json({ error: error?.code ?? 'server_error', message: SERVER_FAULT });
        return;
    }
    const body = { error: error.code ?? 'bad_request', message: redactSecrets(error.message) };
    if (Number.isInteger(error.revision)) body.revision = error.revision;
    if (Array.isArray(error.errors)) body.errors = error.errors;
    if (error.job !== undefined) body.job = error.job;
    if (error.generation !== undefined) body.generation = error.generation;
    if (!response.headersSent) response.status(status).json(body);
}

function route(handler, queries = []) {
    return async (request, response) => {
        try {
            const query = Object.keys(request.query ?? {}).find(name => !queries.includes(name));
            if (query !== undefined) throw new RequestError(400, 'unknown_field', `'${query}' is not a query this route accepts.`);
            await handler(request, response);
        } catch (error) {
            sendError(response, error);
        }
    };
}

function sendResult(response, { status, body }) {
    response.status(status).json(body);
}

router.param('id', (request, response, next, id) => {
    if (typeof id === 'string' && ID_PATTERN.test(id)) return next();
    sendError(response, new RequestError(400, 'bad_id', 'That build id is not valid.'));
});

router.param('campaignId', (request, response, next, campaignId) => {
    if (typeof campaignId === 'string' && ID_PATTERN.test(campaignId)) return next();
    sendError(response, new RequestError(400, 'bad_id', 'That campaign id is not valid.'));
});

router.param('draftId', (request, response, next, draftId) => {
    if (typeof draftId === 'string' && ID_PATTERN.test(draftId)) return next();
    sendError(response, new RequestError(400, 'bad_id', 'That setup id is not valid.'));
});

router.param('proposalId', (request, response, next, proposalId) => {
    if (typeof proposalId === 'string' && PROPOSAL_ID.test(proposalId)) return next();
    sendError(response, new RequestError(400, 'bad_proposal', 'That suggestion id is not valid.'));
});

router.param('n', (request, response, next, n) => {
    if (typeof n === 'string' && VERSION.test(n)) return next();
    sendError(response, new RequestError(400, 'bad_version', 'That version number is not valid.'));
});

router.get('/', route(async (request, response) => {
    const { kind = 'campaign' } = request.query;
    if (!BUILD_KINDS.includes(kind)) throw new RequestError(400, 'bad_kind', '\'kind\' is not valid.');
    response.json(builds.listBuilds(await featureRoot(request), { kind }));
}, ['kind']));

router.post('/', route(async (request, response) => {
    const body = SCHEMAS.create(request.body);
    if (body.scenarioId !== undefined && body.origin !== undefined) {
        throw new RequestError(400, 'bad_request', 'A build from a scenario starts from that scenario alone.');
    }
    if (body.sealed !== undefined && body.origin !== 'surprise' && body.scenarioId === undefined) {
        throw new RequestError(400, 'bad_sealed', 'Only a build from Surprise Me or from a scenario can start sealed.');
    }
    const root = await featureRoot(request);
    sendResult(response, await builds.createBuild(root, body, {
        directories: request.user.directories,
        replace: id => bk.builds.dropSurprise(accountRoot(request), id),
    }));
}));

// 'Keep this surprise' (plan 2.2): the drawn surprise, kept as a sealed build.
router.post('/from-draft/:draftId', route(async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    sendResult(response, await bk.builds.keepSurprise(accountRoot(request), request.params.draftId));
}));

// 'Keep as a build' (plan 2.7): a campaign's beginning, open once it has ended and sealed while it runs.
router.post('/from-campaign/:campaignId', route(async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    sendResult(response, await bk.builds.keepCampaign(accountRoot(request), request.params.campaignId));
}));

router.post('/import', route(async (request, response) => {
    if (!isPlainObject(request.body)) throw new RequestError(400, 'bad_build_file', 'That file is not a campaign build.');
    const root = await featureRoot(request);
    sendResult(response, await builds.importBuild(root, request.body, { directories: request.user.directories }));
}));

// What a story could take from one character card. It reads the player's library and changes nothing.
router.get('/card-source', route(async (request, response) => {
    await featureRoot(request);
    const { card, opening, hash, embedded } = request.query;
    if (typeof card !== 'string') throw new RequestError(400, 'bad_avatar', 'Choose a character from the list.');
    if ((opening !== undefined && !isText(40)(opening)) || (hash !== undefined && !isOpeningHash(hash))) throw new RequestError(400, 'unknown_opening', 'Choose an opening from the list.');
    // One 'books' for each linked book in use, an empty one for none of them, and nothing for all.
    const books = request.query.books === undefined ? null : [request.query.books].flat().filter(Boolean);
    if (books?.some(name => typeof name !== 'string')) throw new RequestError(400, 'bad_books', 'Choose lorebooks from the list.');
    response.json(cardSheet(await readCardSource(request.user.directories, card, { opening, hash: hash ?? null, embedded: embedded !== 'false', books })));
}, ['card', 'opening', 'hash', 'embedded', 'books']));

router.post('/from-card', route(async (request, response) => {
    const body = SCHEMAS.fromCard(request.body);
    const root = await featureRoot(request);
    sendResult(response, await builds.createFromCard(root, body, { directories: request.user.directories }));
}));

router.get('/:id', route(async (request, response) => {
    response.json(await builds.getBuildForView(await featureRoot(request), request.params.id, { directories: request.user.directories }));
}));

router.put('/:id', route(async (request, response) => {
    const body = SCHEMAS.put(request.body);
    response.json(await builds.putBuild(await featureRoot(request), request.params.id, body, { directories: request.user.directories }));
}));

router.delete('/:id', route(async (request, response) => {
    const root = await featureRoot(request);
    const choice = SCHEMAS.remove(request.body ?? {});
    // A job still writing this build stops first, with the reason 'deleted'.
    await bk.builds.stop(accountRoot(request), request.params.id, 'deleted');
    response.json(await builds.deleteBuild(root, request.params.id, choice));
}));

// The chapters of a kamige laid out for writing by hand.
router.post('/:id/frame', route(async (request, response) => {
    const body = SCHEMAS.frame(request.body ?? {});
    response.json(await builds.layFrame(await featureRoot(request), request.params.id, body, { directories: request.user.directories }));
}));

router.post('/:id/copy', route(async (request, response) => {
    const body = SCHEMAS.copy(request.body ?? {});
    sendResult(response, await builds.duplicateBuild(await featureRoot(request), request.params.id, { ...body, directories: request.user.directories }));
}));

// 'Keep this surprise' on a kamige.
router.post('/:id/keep', route(async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    response.json(await builds.keepKamigeSurprise(await featureRoot(request), request.params.id));
}));

router.get('/:id/export', route(async (request, response) => {
    const root = await featureRoot(request);
    const { file, fileName } = await builds.exportBuild(root, request.params.id, { directories: request.user.directories });
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.json(file);
}));

router.get('/:id/source', route(async (request, response) => {
    response.json(await builds.readBuildSource(await featureRoot(request), request.params.id, { directories: request.user.directories }));
}));

router.get('/:id/versions', route(async (request, response) => {
    response.json(builds.listVersions(await featureRoot(request), request.params.id));
}));

router.post('/:id/versions', route(async (request, response) => {
    const body = SCHEMAS.version(request.body ?? {});
    sendResult(response, await builds.saveVersion(await featureRoot(request), request.params.id, body));
}));

router.post('/:id/versions/:n/restore', route(async (request, response) => {
    const body = SCHEMAS.restore(request.body);
    response.json(await builds.restoreVersion(await featureRoot(request), request.params.id, Number(request.params.n), body, { directories: request.user.directories }));
}));

router.delete('/:id/versions/:n', route(async (request, response) => {
    response.json(await builds.deleteVersion(await featureRoot(request), request.params.id, Number(request.params.n)));
}));

// 'Use suggestion' and 'Discard' (plan 1.7). Using one runs the before-check:
// a suggestion written while the player changed the part needs confirmStale.
router.post('/:id/proposals/:proposalId/accept', route(async (request, response) => {
    const body = SCHEMAS.accept(request.body ?? {});
    response.json(await builds.acceptSuggestion(await featureRoot(request), request.params.id, request.params.proposalId, body, { directories: request.user.directories }));
}));

router.delete('/:id/proposals/:proposalId', route(async (request, response) => {
    response.json(await builds.discardSuggestion(await featureRoot(request), request.params.id, request.params.proposalId, { directories: request.user.directories }));
}));

// Writing with a model (plan 3.6, 3.7). The request returns once the job is
// accepted; a ticket in the host job store follows it, and a repeated
// X-BK-Submission returns that ticket instead of starting the work again.
router.post('/:id/run', route(async (request, response) => {
    const body = SCHEMAS.run(request.body);
    if (body.finish && body.action !== 'write') throw new RequestError(400, 'bad_action', '\'finish\' belongs to \'write\'.');
    const id = request.params.id;
    const submission = request.get('X-BK-Submission') ?? null;
    if (submission !== null && !SUBMISSION.test(submission)) throw new RequestError(400, 'bad_submission', 'That submission key is not valid.');
    const { job } = await bk.builds.view(accountRoot(request), id);
    const kind = await builds.assertModelWork(await featureRoot(request), id, body, { directories: request.user.directories, writing: Boolean(job) });
    const context = generationContext(request);
    const outcome = await generations.runGeneration({
        ...context,
        kind: 'build',
        target: { buildId: id },
        buildRun: {
            action: body.action,
            parts: body.parts ?? null,
            ...(body.finish ? { finish: true } : {}),
            ...(body.action === 'revise' ? { instruction: body.instruction ?? '', chip: body.chip ?? null } : {}),
        },
        submission,
        request: { kind: 'build', id, body },
        label: `Boxes & Kitties: ${kind} build`,
    }, () => bk.builds.start(context.root, id, body));
    if (outcome.replay) {
        response.status(202).json({ replay: true, generation: outcome.ticket });
        return;
    }
    const { status, body: result } = outcome.result;
    const safeJob = result?.job ? await builds.publicJobView(await featureRoot(request), id, result.job, { directories: request.user.directories }) : result?.job;
    response.status(status).json({ ...result, ...(result?.job ? { job: safeJob } : {}), plan: builds.publicPlan(await featureRoot(request), id, result?.plan), generation: outcome.ticket });
}));

router.post('/:id/estimate', route(async (request, response) => {
    const body = SCHEMAS.estimate(request.body);
    await builds.assertModelWork(await featureRoot(request), request.params.id, body, { directories: request.user.directories });
    const { plan } = await bk.builds.estimate(accountRoot(request), request.params.id, body);
    response.json({ plan: builds.publicPlan(await featureRoot(request), request.params.id, plan) });
}));

router.get('/:id/job', route(async (request, response) => {
    const id = request.params.id;
    const { job } = await bk.builds.view(accountRoot(request), id);
    const safeJob = await builds.publicJobView(await featureRoot(request), id, job, { directories: request.user.directories });
    const tickets = generations.listGenerations({ ...generationContext(request), buildId: id }).slice(0, 10);
    response.json({ job: safeJob, generations: tickets });
}));

// Every route a body can reach. The builds API test compares this with the router itself.
export const BUILD_ROUTE_TABLE = Object.freeze([
    'GET /',
    'POST /',
    'POST /from-campaign/:campaignId',
    'POST /from-draft/:draftId',
    'POST /import',
    'GET /card-source',
    'POST /from-card',
    'GET /:id',
    'PUT /:id',
    'DELETE /:id',
    'POST /:id/copy',
    'POST /:id/keep',
    'GET /:id/export',
    'GET /:id/source',
    'GET /:id/versions',
    'POST /:id/versions',
    'POST /:id/versions/:n/restore',
    'DELETE /:id/versions/:n',
    'POST /:id/proposals/:proposalId/accept',
    'DELETE /:id/proposals/:proposalId',
    'POST /:id/run',
    'POST /:id/estimate',
    'POST /:id/frame',
    'GET /:id/job',
]);
