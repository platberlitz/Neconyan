// Campaign build routes, mounted at /api/boxes-and-kitties/builds (plan 3.6).
// Every body has a closed shape: unknown fields are refused here, and the
// words inside a build are cleaned by the build model. Sign-in, the CSRF
// check and the account come from the same middleware as every other Boxes &
// Kitties route; builder/commands.js does the work.

import express from 'express';

import * as bk from '../boxes-and-kitties/service.js';
import * as builds from '../boxes-and-kitties/builder/commands.js';
import { PART_IDS } from '../boxes-and-kitties/builder/model.js';
import { redactSecrets } from '../boxes-and-kitties/llm-dispatch.js';
import { BUNDLED_ID_PATTERN, ID_PATTERN } from '../boxes-and-kitties/store/paths.js';

export const router = express.Router();

// A build record is at most 2 MiB as saved; the body may carry a little more
// so an over-large build gets the store's own message, not a parser error.
export const BUILD_BODY_LIMIT = '3mb';

const SERVER_FAULT = 'Something went wrong. Your campaign builds are safe; try again.';
const VERSION = /^[1-9]\d{0,5}$/;
const SAVE_ID = /^[A-Za-z0-9_-]{1,64}$/;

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

function isPartChanges(value) {
    if (!isPlainObject(value)) return false;
    return Object.entries(value).every(([part, change]) => PART_IDS.includes(part)
        && isPlainObject(change)
        && Object.keys(change).length > 0
        && Object.keys(change).every(key => key === 'value' || key === 'locked')
        && (change.locked === undefined || typeof change.locked === 'boolean'));
}

export const SCHEMAS = Object.freeze({
    create: closed({
        title: { check: isText(200), code: 'bad_title' },
        brief: { check: isPlainObject, code: 'bad_brief' },
        setup: { check: isPlainObject, code: 'bad_setup' },
        origin: { check: value => value === 'mine' || value === 'surprise', code: 'bad_origin' },
        scenarioId: { check: value => typeof value === 'string' && (ID_PATTERN.test(value) || BUNDLED_ID_PATTERN.test(value)), code: 'bad_scenario' },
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
    version: closed({ name: { check: isText(80), code: 'bad_name' } }),
    restore: closed({ revision: { required: true, check: isRevision, code: 'bad_revision' } }),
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
    if (!response.headersSent) response.status(status).json(body);
}

function route(handler) {
    return async (request, response) => {
        try {
            const [query] = Object.keys(request.query ?? {});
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

router.param('n', (request, response, next, n) => {
    if (typeof n === 'string' && VERSION.test(n)) return next();
    sendError(response, new RequestError(400, 'bad_version', 'That version number is not valid.'));
});

router.get('/', route(async (request, response) => {
    response.json(builds.listBuilds(await featureRoot(request)));
}));

router.post('/', route(async (request, response) => {
    const body = SCHEMAS.create(request.body);
    if (body.scenarioId !== undefined && body.origin !== undefined) {
        throw new RequestError(400, 'bad_request', 'A build from a scenario starts from that scenario alone.');
    }
    sendResult(response, await builds.createBuild(await featureRoot(request), body));
}));

router.post('/import', route(async (request, response) => {
    if (!isPlainObject(request.body)) throw new RequestError(400, 'bad_build_file', 'That file is not a campaign build.');
    const root = await featureRoot(request);
    sendResult(response, await builds.importBuild(root, request.body, { directories: request.user.directories }));
}));

router.get('/:id', route(async (request, response) => {
    response.json(builds.getBuild(await featureRoot(request), request.params.id));
}));

router.put('/:id', route(async (request, response) => {
    const body = SCHEMAS.put(request.body);
    response.json(await builds.putBuild(await featureRoot(request), request.params.id, body));
}));

router.delete('/:id', route(async (request, response) => {
    response.json(await builds.deleteBuild(await featureRoot(request), request.params.id));
}));

router.post('/:id/copy', route(async (request, response) => {
    SCHEMAS.empty(request.body ?? {});
    sendResult(response, await builds.duplicateBuild(await featureRoot(request), request.params.id));
}));

router.get('/:id/export', route(async (request, response) => {
    const root = await featureRoot(request);
    const { file, fileName } = await builds.exportBuild(root, request.params.id, { directories: request.user.directories });
    response.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    response.json(file);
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
    response.json(await builds.restoreVersion(await featureRoot(request), request.params.id, Number(request.params.n), body));
}));

router.delete('/:id/versions/:n', route(async (request, response) => {
    response.json(await builds.deleteVersion(await featureRoot(request), request.params.id, Number(request.params.n)));
}));

// Every route a body can reach. The builds API test compares this with the router itself.
export const BUILD_ROUTE_TABLE = Object.freeze([
    'GET /',
    'POST /',
    'POST /import',
    'GET /:id',
    'PUT /:id',
    'DELETE /:id',
    'POST /:id/copy',
    'GET /:id/export',
    'GET /:id/versions',
    'POST /:id/versions',
    'POST /:id/versions/:n/restore',
    'DELETE /:id/versions/:n',
]);
