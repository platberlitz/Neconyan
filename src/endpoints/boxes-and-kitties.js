// Boxes & Kitties routes. Every request body has a closed shape: unknown fields
// are refused, and there is no route that edits, deletes, rewinds or regenerates
// a turn. The play service does the work; these handlers only check and reply.

import express from 'express';

import * as bk from '../boxes-and-kitties/service.js';
import { ARCHETYPES, LENGTHS, TIERS } from '../boxes-and-kitties/rules/tables/v1.js';

export const router = express.Router();

const BUNDLED_ID = /^[a-z0-9-]{3,48}$/;
const ASSET_ID = /^[a-z0-9-]{1,48}$/;
const SERVER_FAULT = 'Something went wrong. Your campaign is safe; try again.';
const HEARTBEAT_MS = 25_000;

class RequestError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = 'RequestError';
        this.status = status;
        this.code = code;
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isSeq = value => Number.isInteger(value) && value >= 0;
const isString = max => value => typeof value === 'string' && value.length <= max;
const isAssetChoice = value => value === null || (typeof value === 'string' && ASSET_ID.test(value));

// Builds a validator for one closed body shape.
function closed(shape) {
    const validate = (body, where = 'body') => {
        if (!isPlainObject(body)) throw new RequestError(400, 'bad_request', `The ${where} must be an object.`);
        for (const key of Object.keys(body)) {
            if (!Object.hasOwn(shape, key)) throw new RequestError(400, 'unknown_field', `'${key}' is not a field this route accepts.`);
        }
        for (const [key, rule] of Object.entries(shape)) {
            const value = body[key];
            if (value === undefined) {
                if (rule.required) throw new RequestError(400, rule.code ?? 'missing_field', `'${key}' is required.`);
                continue;
            }
            if (!rule.check(value, key)) throw new RequestError(400, rule.code ?? 'bad_field', `'${key}' is not valid.`);
        }
        return body;
    };
    validate.fields = Object.freeze(Object.keys(shape));
    return validate;
}

const SEQ = { required: true, check: isSeq, code: 'bad_seq' };

const characterShape = closed({
    name: { required: true, check: isString(200), code: 'bad_character' },
    archetype: { required: true, check: value => typeof value === 'string' && Object.hasOwn(ARCHETYPES, value), code: 'bad_character' },
    look: { check: isString(2000), code: 'bad_character' },
});

const settingsPatch = closed({
    defaultTier: { check: value => typeof value === 'string' && Object.hasOwn(TIERS, value), code: 'bad_tier' },
    defaultLength: { check: value => typeof value === 'string' && Object.hasOwn(LENGTHS, value), code: 'bad_length' },
    showOdds: { check: value => typeof value === 'boolean' },
});

function nested(validator) {
    return (value, key) => {
        validator(value, key);
        return true;
    };
}

export const SCHEMAS = Object.freeze({
    begin: closed({
        scenarioId: { required: true, check: value => typeof value === 'string' && BUNDLED_ID.test(value), code: 'unknown_scenario' },
        tier: { check: value => typeof value === 'string' && Object.hasOwn(TIERS, value), code: 'bad_tier' },
        length: { check: value => typeof value === 'string' && Object.hasOwn(LENGTHS, value), code: 'bad_length' },
        character: { required: true, check: nested(characterShape), code: 'bad_character' },
        accept: { required: true, check: value => value === true, code: 'not_accepted' },
    }),
    choose: closed({
        seq: SEQ,
        choiceId: { required: true, check: isString(40), code: 'unknown_choice' },
        say: { check: value => value === null || typeof value === 'string', code: 'bad_say' },
    }),
    sayCheck: closed({
        seq: SEQ,
        say: { required: true, check: value => value === null || typeof value === 'string', code: 'bad_say' },
    }),
    reroll: closed({ seq: SEQ }),
    advance: closed({
        seq: SEQ,
        advanceId: { required: true, check: isString(40), code: 'unknown_offer' },
        rest: { check: value => Number.isInteger(value) && value >= 0 && value <= 10, code: 'bad_rest' },
    }),
    forfeit: closed({
        seq: SEQ,
        confirm: { required: true, check: value => value === 'forfeit', code: 'bad_confirm' },
    }),
    resume: closed({ seq: SEQ }),
    table: closed({
        seq: SEQ,
        voice: { check: isAssetChoice },
        art: { check: isAssetChoice },
    }),
    settings: closed({
        revision: { required: true, check: value => Number.isInteger(value) && value >= 0, code: 'bad_revision' },
        patch: { required: true, check: nested(settingsPatch) },
    }),
    remove: closed({
        confirm: { required: true, check: isString(400), code: 'confirm_mismatch' },
    }),
});

const QUERIES = Object.freeze({
    none: [],
    turns: ['before', 'limit'],
    archive: ['cursor', 'limit'],
    export: ['format'],
});

function checkQuery(request, allowed) {
    for (const key of Object.keys(request.query ?? {})) {
        if (!allowed.includes(key)) throw new RequestError(400, 'unknown_field', `'${key}' is not a query this route accepts.`);
    }
}

function intQuery(value, { min, max, fallback, code }) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) throw new RequestError(400, code, 'That number is not valid.');
    const number = Number(value);
    if (number < min || number > max) throw new RequestError(400, code, 'That number is out of range.');
    return number;
}

function accountRoot(request) {
    const root = request.user?.directories?.root;
    if (typeof root !== 'string' || !root) throw new RequestError(401, 'no_account', 'Sign in to play Boxes & Kitties.');
    return root;
}

function sendError(response, error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) {
        console.error('[boxes-and-kitties]', error);
        if (!response.headersSent) response.status(status).json({ error: error?.code ?? 'server_error', message: SERVER_FAULT });
        return;
    }
    const body = { error: error.code ?? 'bad_request', message: error.message };
    if (error.state !== undefined) body.state = error.state;
    if (error.settings !== undefined) body.settings = error.settings;
    if (!response.headersSent) response.status(status).json(body);
}

// Wraps a handler: checks the query allow-list and maps errors to the shared shape.
function route(query, handler) {
    return async (request, response) => {
        try {
            checkQuery(request, query);
            await handler(request, response);
        } catch (error) {
            sendError(response, error);
        }
    };
}

function sendResult(response, { status, body }) {
    response.status(status).json(body);
}

function playRoute(schema, command) {
    return route(QUERIES.none, async (request, response) => {
        const body = schema(request.body);
        sendResult(response, await command(accountRoot(request), request.params.id, body));
    });
}

router.get('/overview', route(QUERIES.none, async (request, response) => {
    response.json(await bk.overview(accountRoot(request)));
}));

router.get('/rules', route(QUERIES.none, async (request, response) => {
    accountRoot(request);
    response.json(bk.rules());
}));

router.get('/settings', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getSettings(accountRoot(request)));
}));

router.put('/settings', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.settings(request.body);
    response.json(await bk.putSettings(accountRoot(request), body));
}));

router.post('/begin', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.begin(request.body);
    sendResult(response, await bk.beginCampaign(accountRoot(request), body));
}));

router.get('/campaigns/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getCampaign(accountRoot(request), request.params.id));
}));

router.get('/campaigns/:id/turns', route(QUERIES.turns, async (request, response) => {
    const before = intQuery(request.query.before, { min: 1, max: 999_999, fallback: null, code: 'bad_cursor' });
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 20, code: 'bad_limit' });
    response.json(await bk.campaignTurns(accountRoot(request), request.params.id, { before, limit }));
}));

// Live updates for one campaign. Sends the current state first, then every saved change.
router.get('/campaigns/:id/stream', route(QUERIES.none, async (request, response) => {
    const root = accountRoot(request);
    const { id } = request.params;
    const view = await bk.getCampaign(root, id);
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();

    let closedStream = false;
    let unsubscribe = () => {};
    let heartbeat = null;
    const close = () => {
        if (closedStream) return;
        closedStream = true;
        clearInterval(heartbeat);
        unsubscribe();
        if (!response.writableEnded) response.end();
    };
    const send = (event, data) => {
        if (closedStream) return;
        response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('state', { type: 'state', view });
    unsubscribe = bk.subscribe(root, id, message => {
        send(message.type, message);
        if (message.type === 'sealed') close();
    });
    heartbeat = setInterval(() => {
        if (!closedStream) response.write(': heartbeat\n\n');
    }, HEARTBEAT_MS);
    heartbeat.unref?.();
    request.on('close', close);
    request.on('aborted', close);
    response.on('close', close);
}));

router.post('/campaigns/:id/choose', playRoute(SCHEMAS.choose, bk.choose));

router.post('/campaigns/:id/say-check', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.sayCheck(request.body);
    await bk.getCampaign(accountRoot(request), request.params.id);
    sendResult(response, bk.sayCheck(body));
}));

router.post('/campaigns/:id/reroll', playRoute(SCHEMAS.reroll, bk.reroll));
router.post('/campaigns/:id/advance', playRoute(SCHEMAS.advance, bk.advance));
router.post('/campaigns/:id/forfeit', playRoute(SCHEMAS.forfeit, bk.forfeit));
router.post('/campaigns/:id/resume', playRoute(SCHEMAS.resume, bk.resume));
router.put('/campaigns/:id/table', playRoute(SCHEMAS.table, bk.setTable));

router.get('/archive', route(QUERIES.archive, async (request, response) => {
    const cursor = intQuery(request.query.cursor, { min: 0, max: 999_999, fallback: 0, code: 'bad_cursor' });
    const limit = intQuery(request.query.limit, { min: 1, max: 100, fallback: 20, code: 'bad_limit' });
    response.json(await bk.listArchive(accountRoot(request), { cursor, limit }));
}));

router.get('/archive/:id', route(QUERIES.none, async (request, response) => {
    response.json(await bk.getArchive(accountRoot(request), request.params.id));
}));

router.get('/archive/:id/export', route(QUERIES.export, async (request, response) => {
    const format = request.query.format ?? 'json';
    if (format !== 'json' && format !== 'text') throw new RequestError(400, 'bad_format', 'Export as json or text.');
    const file = await bk.exportArchive(accountRoot(request), request.params.id, format);
    response.setHeader('Content-Type', file.type);
    response.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    response.status(200).send(file.body);
}));

router.post('/archive/:id/remove', route(QUERIES.none, async (request, response) => {
    const body = SCHEMAS.remove(request.body);
    response.json(await bk.removeArchive(accountRoot(request), request.params.id, body));
}));

// Every route a body can reach. The API test compares this with the router itself.
export const ROUTE_TABLE = Object.freeze([
    'GET /overview',
    'GET /rules',
    'GET /settings',
    'PUT /settings',
    'POST /begin',
    'GET /campaigns/:id',
    'GET /campaigns/:id/turns',
    'GET /campaigns/:id/stream',
    'POST /campaigns/:id/choose',
    'POST /campaigns/:id/say-check',
    'POST /campaigns/:id/reroll',
    'POST /campaigns/:id/advance',
    'POST /campaigns/:id/forfeit',
    'POST /campaigns/:id/resume',
    'PUT /campaigns/:id/table',
    'GET /archive',
    'GET /archive/:id',
    'GET /archive/:id/export',
    'POST /archive/:id/remove',
]);
