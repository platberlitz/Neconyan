import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { router, ROUTE_TABLE, SCHEMAS } from '../src/endpoints/boxes-and-kitties.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

const FORBIDDEN_ROUTE_WORDS = /edit|delete|rewind|regenerate|undo|branch|message|prompt|free-text/;
const FORBIDDEN_BODY_FIELDS = ['text', 'message', 'action', 'prompt', 'edit', 'undo', 'turn', 'roll'];

async function startServer(t, { withAccount = true } = {}) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-api-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    app.use((request, _response, next) => {
        if (withAccount) {
            request.user = { profile: { handle: 'default-user' }, directories: { root: accountRoot } };
        }
        next();
    });
    app.use('/api/boxes-and-kitties', router);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const url = `http://127.0.0.1:${server.address().port}/api/boxes-and-kitties`;
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return { base, accountRoot, url };
}

async function call(url, method, pathname, body) {
    const response = await fetch(url + pathname, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data, headers: response.headers };
}

async function begin(server, tier = 'alley-cat') {
    const result = await call(server.url, 'POST', '/begin', {
        scenarioId: 'the-lantern-below',
        tier,
        length: 'standard',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data;
}

async function current(server, id) {
    await testing.idle();
    const result = await call(server.url, 'GET', `/campaigns/${id}`);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
}

function routeTableFromRouter() {
    return router.stack
        .filter(layer => layer.route)
        .flatMap(layer => Object.keys(layer.route.methods).map(method => `${method.toUpperCase()} ${layer.route.path}`))
        .sort();
}

test('the router exposes exactly the reviewed route table', () => {
    const expected = [...ROUTE_TABLE].sort();
    assert.deepEqual(routeTableFromRouter(), expected);
    assert.deepEqual(expected, [
        'DELETE /art/packs/:chapter',
        'DELETE /audio/library/:audioId',
        'DELETE /audio/packs/:chapter',
        'DELETE /campaigns/:id',
        'DELETE /campaigns/:id/assets/:assetId',
        'DELETE /campaigns/:id/saves/:slot',
        'DELETE /cast-selections/:id',
        'DELETE /chatroom-styles/:styleId',
        'DELETE /drafts/:id',
        'DELETE /notes/:id',
        'DELETE /scenarios/:id',
        'DELETE /ui-profiles/:id',
        'DELETE /voice/cache',
        'GET /archive',
        'GET /archive/:id',
        'GET /archive/:id/export',
        'GET /art/asset/:id',
        'GET /art/packs',
        'GET /art/qig/status',
        'GET /assets/download-all',
        'GET /assets/optional',
        'GET /audio/assignments',
        'GET /audio/catalogue',
        'GET /audio/core/:kind/:file',
        'GET /audio/credits',
        'GET /audio/jobs',
        'GET /audio/jobs/:jobId/preview',
        'GET /audio/library',
        'GET /audio/library/:audioId',
        'GET /audio/pack/:chapter/:kind/:file',
        'GET /audio/providers',
        'GET /avatar-thumbnail/:avatar',
        'GET /campaigns/:id',
        'GET /campaigns/:id/assets',
        'GET /campaigns/:id/assets/:assetId',
        'GET /campaigns/:id/assets/jobs',
        'GET /campaigns/:id/audio',
        'GET /campaigns/:id/battle',
        'GET /campaigns/:id/cast',
        'GET /campaigns/:id/cast/:guestId/portrait',
        'GET /campaigns/:id/chatroom',
        'GET /campaigns/:id/colours',
        'GET /campaigns/:id/look',
        'GET /campaigns/:id/portrait',
        'GET /campaigns/:id/save',
        'GET /campaigns/:id/saves',
        'GET /campaigns/:id/story/:picture',
        'GET /campaigns/:id/stream',
        'GET /campaigns/:id/turns',
        'GET /campaigns/:id/voices',
        'GET /cast-library',
        'GET /cast-selections/:id',
        'GET /chatroom-styles',
        'GET /chatroom-styles/library',
        'GET /drafts/:id',
        'GET /drafts/:id/powers',
        'GET /drafts/:id/sheet',
        'GET /generations',
        'GET /generations/:id',
        'GET /genres',
        'GET /gms',
        'GET /gms/:gmId',
        'GET /gms/:gmId/:file',
        'GET /kamige/:id/album/:picture',
        'GET /kamige/album',
        'GET /library/assets/:assetId',
        'GET /lorebooks',
        'GET /notes',
        'GET /overview',
        'GET /persona-note-portrait/:persona/:note',
        'GET /persona-thumbnail/:persona',
        'GET /personas',
        'GET /personas/:persona',
        'GET /rules',
        'GET /scenarios',
        'GET /scenarios/:id',
        'GET /scenarios/:id/export',
        'GET /settings',
        'GET /spotify/callback',
        'GET /spotify/devices',
        'GET /spotify/status',
        'GET /ui-profiles',
        'GET /ui-profiles/:id/export',
        'GET /voices',
        'GET /voices/:providerId/list',
        'GET /web-search',
        'GET /workshop',
        'GET /workshop/export',
        'GET /workshop/jobs',
        'PATCH /audio/library/:audioId',
        'PATCH /campaigns/:id/assets/assign',
        'POST /archive/:id/remove',
        'POST /archive/:id/restart',
        'POST /art/packs/:chapter/download',
        'POST /assets/download-all',
        'POST /assets/download-all/cancel',
        'POST /assets/download-all/dismiss',
        'POST /assets/download-all/pause',
        'POST /assets/download-all/resume',
        'POST /assets/download-all/retry-failed',
        'POST /audio/generate',
        'POST /audio/jobs/:jobId/cancel',
        'POST /audio/jobs/:jobId/discard',
        'POST /audio/jobs/:jobId/keep',
        'POST /audio/packs/:chapter/download',
        'POST /begin',
        'POST /campaigns/:id/activate',
        'POST /campaigns/:id/advance',
        'POST /campaigns/:id/adventure',
        'POST /campaigns/:id/assets/:assetId/cutout',
        'POST /campaigns/:id/assets/generate',
        'POST /campaigns/:id/assets/jobs/:jobId/cancel',
        'POST /campaigns/:id/assets/upload',
        'POST /campaigns/:id/battle/retry-narration',
        'POST /campaigns/:id/chatroom/reply',
        'POST /campaigns/:id/chatroom/retry',
        'POST /campaigns/:id/choose',
        'POST /campaigns/:id/forfeit',
        'POST /campaigns/:id/hint',
        'POST /campaigns/:id/item',
        'POST /campaigns/:id/load',
        'POST /campaigns/:id/opt-in',
        'POST /campaigns/:id/party',
        'POST /campaigns/:id/party-chat',
        'POST /campaigns/:id/party-chat/answer',
        'POST /campaigns/:id/power-upgrade',
        'POST /campaigns/:id/present',
        'POST /campaigns/:id/remove',
        'POST /campaigns/:id/reroll',
        'POST /campaigns/:id/resume',
        'POST /campaigns/:id/retry-choices',
        'POST /campaigns/:id/retry-opening',
        'POST /campaigns/:id/save',
        'POST /campaigns/:id/say-check',
        'POST /campaigns/:id/skip',
        'POST /campaigns/:id/skip-narration',
        'POST /campaigns/:id/story-summary',
        'POST /campaigns/:id/story-summary/draft',
        'POST /campaigns/:id/trade',
        'POST /campaigns/:id/trading',
        'POST /cast-selections',
        'POST /cast-selections/:id/freeze',
        'POST /chatroom-styles',
        'POST /chatroom-styles/platforms/reset',
        'POST /drafts',
        'POST /drafts/:id/begin',
        'POST /drafts/:id/powers/compile',
        'POST /drafts/:id/sheet/draft',
        'POST /drafts/:id/surprise',
        'POST /drafts/:id/world',
        'POST /generations/:id/retry',
        'POST /generations/:id/stop',
        'POST /generations/stop-by-submission',
        'POST /gms',
        'POST /kamige/:id/forget',
        'POST /kamige/:id/rebuild',
        'POST /notes',
        'POST /personas/suggest',
        'POST /scenarios',
        'POST /scenarios/:id/copy',
        'POST /scenarios/import',
        'POST /setup/generate-field',
        'POST /spotify/auth/finish',
        'POST /spotify/auth/start',
        'POST /spotify/disconnect',
        'POST /spotify/pause',
        'POST /spotify/play',
        'POST /spotify/volume',
        'POST /ui-profiles',
        'POST /ui-profiles/:id/copy',
        'POST /ui-profiles/import',
        'POST /ui/reset',
        'POST /voice/speak',
        'POST /workshop/clear',
        'POST /workshop/generate',
        'POST /workshop/jobs/control',
        'POST /workshop/library',
        'POST /workshop/preview',
        'POST /workshop/upload',
        'PUT /audio/assignments',
        'PUT /audio/library',
        'PUT /audio/providers/:providerId/key',
        'PUT /campaigns/:id/audio',
        'PUT /campaigns/:id/cast/priority',
        'PUT /campaigns/:id/chatroom',
        'PUT /campaigns/:id/colours',
        'PUT /campaigns/:id/look',
        'PUT /campaigns/:id/table',
        'PUT /campaigns/:id/voices',
        'PUT /cast-selections/:id',
        'PUT /chatroom-styles/:styleId',
        'PUT /chatroom-styles/platforms',
        'PUT /drafts/:id',
        'PUT /drafts/:id/powers',
        'PUT /drafts/:id/sheet',
        'PUT /scenarios/:id',
        'PUT /settings',
        'PUT /ui',
        'PUT /ui-profiles/:id',
        'PUT /voices',
    ]);
    // 'credits' only reads track attribution; the letters 'edit' sit inside the word.
    const readOnlyExceptions = new Set(['GET /audio/credits']);
    for (const route of routeTableFromRouter()) {
        if (readOnlyExceptions.has(route)) continue;
        assert.doesNotMatch(route, FORBIDDEN_ROUTE_WORDS, route);
    }
    const mutatingCampaignRoutes = routeTableFromRouter()
        .filter(route => /^(POST|PUT|PATCH|DELETE) \/campaigns\/:id/.test(route))
        .map(route => route.split('/').pop());
    assert.deepEqual(mutatingCampaignRoutes.sort(), [':assetId', ':id', ':slot', 'activate', 'advance', 'adventure', 'answer', 'assign', 'audio', 'cancel', 'chatroom', 'choose', 'colours', 'cutout', 'draft', 'forfeit', 'generate', 'hint', 'item', 'load', 'look', 'opt-in', 'party', 'party-chat', 'power-upgrade', 'present', 'priority', 'remove', 'reply', 'reroll', 'resume', 'retry', 'retry-choices', 'retry-narration', 'retry-opening', 'save', 'say-check', 'skip', 'skip-narration', 'story-summary', 'table', 'trade', 'trading', 'upload', 'voices']);
});

test('play schemas are closed and carry no free-text or rewrite fields', () => {
    for (const name of ['choose', 'sayCheck', 'reroll', 'advance', 'forfeit', 'resume', 'table', 'party', 'adventure', 'item', 'hint', 'present', 'save', 'load', 'activate', 'castPriority', 'powerUpgrade', 'optIn']) {
        const fields = SCHEMAS[name].fields;
        for (const field of FORBIDDEN_BODY_FIELDS) {
            assert.equal(fields.includes(field), false, `${name} accepts ${field}`);
        }
    }
    assert.deepEqual([...SCHEMAS.choose.fields].sort(), ['choiceId', 'freeAction', 'say', 'seq', 'stances']);
    assert.deepEqual([...SCHEMAS.reroll.fields], ['seq']);
    assert.deepEqual([...SCHEMAS.adventure.fields].sort(), ['requestId', 'seq']);
    assert.deepEqual([...SCHEMAS.item.fields].sort(), ['itemKey', 'npc', 'object', 'requestId', 'seq', 'verb', 'withKey']);
    assert.throws(() => SCHEMAS.item({ seq: 1, requestId: 'r1', verb: 'eat', itemKey: 'i1' }), error => error.code === 'bad_verb');
    assert.deepEqual([...SCHEMAS.hint.fields].sort(), ['puzzleId', 'requestId', 'seq']);
    // The Chatroom takes free text, but carries the room's own revision and nothing of the campaign's.
    assert.deepEqual([...SCHEMAS.chatroom.fields].sort(), ['enabled', 'extraCards', 'revision', 'style']);
    assert.deepEqual([...SCHEMAS.chatroomReply.fields].sort(), ['revision', 'text']);
    assert.deepEqual([...SCHEMAS.chatroomRetry.fields], ['revision']);
    // The account's style library is the one place a style's instructions are taken, and it names no campaign.
    assert.deepEqual([...SCHEMAS.chatroomStyle.fields].sort(), ['look', 'name', 'prompt', 'revision']);
    assert.deepEqual([...SCHEMAS.chatroomStyleUpdate.fields].sort(), ['look', 'name', 'prompt', 'revision']);
    assert.deepEqual([...SCHEMAS.chatroomStyleRemove.fields], ['revision']);
    assert.deepEqual([...SCHEMAS.chatroomPlatform.fields].sort(), ['platform', 'prompt', 'revision']);
    assert.deepEqual([...SCHEMAS.chatroomPlatformReset.fields].sort(), ['platform', 'revision']);
});

test('P0-05: the Generate genre outfit body passes the real route validator with empty and written cues', () => {
    // The exact body workshop-person.js sends for 'Generate genre outfit'.
    const outfit = subject => ({
        purpose: 'gm-outfit', slot: 'gm:neutral', expression: 'neutral', genre: 'cyberpunk', referenceSource: 'gm',
        subject, cutout: true, autoAssign: false, applyOutfit: true, backgroundJob: true,
    });
    assert.ok(SCHEMAS.artGenerate(outfit('')));
    assert.ok(SCHEMAS.artGenerate(outfit('A long rain coat with brass buttons')));
    assert.throws(() => SCHEMAS.artGenerate({ ...outfit(''), details: '' }), error => error.code === 'unknown_field');
    const source = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/views/workshop-person.js', import.meta.url), 'utf8');
    const call = source.slice(source.indexOf('purpose: \'gm-outfit\''), source.indexOf('\'Queued genre outfit generation'));
    assert.match(call, /subject: details\.value\.trim\(\)/);
    assert.doesNotMatch(call, /\bdetails:/);
    assert.ok(SCHEMAS.workshop({ person: 'gm', action: 'retry', campaignId: null }), 'person-wide queue controls are accepted');
});

test('character thumbnails redirect to the host thumbnail route', async t => {
    const server = await startServer(t);
    const thumb = (pathname) => fetch(server.url + pathname, { redirect: 'manual' });
    const plain = await thumb(`/avatar-thumbnail/${encodeURIComponent('Marlowe Finch.png')}`);
    assert.equal(plain.status, 302);
    assert.equal(plain.headers.get('location'), '/thumbnail?type=avatar&file=Marlowe+Finch.png');
    const phone = await thumb('/avatar-thumbnail/pip.png?preset=mobile');
    assert.equal(phone.headers.get('location'), '/thumbnail?type=avatar&file=pip.png&preset=mobile');
    assert.equal((await thumb('/avatar-thumbnail/pip.png?preset=huge')).status, 400);
    assert.equal((await thumb('/avatar-thumbnail/pip.png?size=1')).status, 400);
    assert.equal((await thumb('/avatar-thumbnail/.hidden.png')).status, 404);
    assert.equal((await thumb('/avatar-thumbnail/pip.webp')).status, 404);
    assert.equal((await thumb(`/avatar-thumbnail/${encodeURIComponent('../pip.png')}`)).status, 404);
});

test('requests without an account are refused', async t => {
    const server = await startServer(t, { withAccount: false });
    const result = await call(server.url, 'GET', '/overview');
    assert.equal(result.status, 401);
    assert.equal(result.data.error, 'no_account');
});

test('unknown fields, bad ids and unknown query keys are refused before any work', async t => {
    const server = await startServer(t);
    const created = await begin(server);
    const id = created.campaignId;
    const seq = created.state.seq;
    const cases = [
        ['POST', '/begin', { scenarioId: 'the-lantern-below', character: { name: 'Pip', archetype: 'scout' }, accept: true, prompt: 'x' }],
        ['POST', '/begin', { scenarioId: 'the-lantern-below', character: { name: 'Pip', archetype: 'scout', backstory: 'x' }, accept: true }],
        ['POST', `/campaigns/${id}/choose`, { seq, choiceId: 't1s0c0', text: 'I win' }],
        ['POST', `/campaigns/${id}/choose`, { seq, choiceId: 't1s0c0', roll: 1 }],
        ['POST', `/campaigns/${id}/say-check`, { seq, say: 'hi', message: 'x' }],
        ['POST', `/campaigns/${id}/reroll`, { seq, turn: 1 }],
        ['POST', `/campaigns/${id}/advance`, { seq, advanceId: 'hardy', undo: true }],
        ['POST', `/campaigns/${id}/forfeit`, { seq, confirm: 'forfeit', action: 'x' }],
        ['POST', `/campaigns/${id}/resume`, { seq, edit: true }],
        ['PUT', `/campaigns/${id}/table`, { seq, voice: null, prompt: 'x' }],
        ['PUT', '/settings', { revision: 0, patch: { showOdds: true, rewind: true } }],
        ['POST', `/archive/${id}/remove`, { confirm: 'x', force: true }],
        ['POST', `/campaigns/${id}/reroll`, { seq, say: 'Again!' }],
        ['POST', `/campaigns/${id}/advance`, { seq, advanceId: 'hardy', say: 'Stronger!' }],
        ['POST', `/campaigns/${id}/forfeit`, { seq, confirm: 'forfeit', say: 'Farewell.' }],
        ['POST', `/campaigns/${id}/resume`, { seq, say: 'Back again.' }],
        ['PUT', `/campaigns/${id}/table`, { seq, voice: null, say: 'Hello.' }],
        ['POST', `/campaigns/${id}/adventure`, { seq, requestId: 'r1', source: 'begin' }],
        ['POST', `/campaigns/${id}/item`, { seq, requestId: 'r2', verb: 'use', itemKey: 'i1', effects: [] }],
        ['POST', `/campaigns/${id}/hint`, { seq, requestId: 'r3', puzzleId: 'pz-1', level: 'answer' }],
    ];
    for (const [method, pathname, body] of cases) {
        const result = await call(server.url, method, pathname, body);
        assert.equal(result.status, 400, `${method} ${pathname} ${JSON.stringify(result.data)}`);
        assert.equal(result.data.error, 'unknown_field', `${method} ${pathname}`);
    }
    for (const [method, pathname, body] of [
        ['POST', `/campaigns/${id}/choose`, []],
        ['POST', `/campaigns/${id}/reroll`, 'seq'],
    ]) {
        const result = await call(server.url, method, pathname, body);
        assert.equal(result.status, 400, pathname);
    }
    const badId = await call(server.url, 'GET', '/campaigns/..%2F..%2Fsecrets');
    assert.equal(badId.status, 400);
    assert.equal(badId.data.error, 'bad_id');
    const upper = await call(server.url, 'POST', '/campaigns/ABCDEFGHIJKLMNOPQRST/choose', { seq, choiceId: 't1s0c0' });
    assert.equal(upper.data.error, 'bad_id');
    const query = await call(server.url, 'GET', `/campaigns/${id}?debug=1`);
    assert.equal(query.status, 400);
    assert.equal(query.data.error, 'unknown_field');
    const after = await current(server, id);
    assert.equal(after.state.seq, seq, 'refused requests changed nothing');
});

test('tracker views kept at setup are frozen into the campaign and nothing else is accepted', async t => {
    const server = await startServer(t);
    const body = { scenarioId: 'the-lantern-below', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true };
    const views = { map: false, cast: true, clues: false, journal: true, clock: false };
    const made = await call(server.url, 'POST', '/begin', { ...body, views });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const view = await current(server, made.data.campaignId);
    assert.deepEqual(view.frozen.views, views);
    assert.equal(view.state.time.day, 1);
    assert.deepEqual(view.state.map.nodes.filter(node => node.current).map(node => node.name), ['Saltmere Quay']);
    assert.ok(view.state.map.nodes.filter(node => !node.visited).every(node => node.name === null && /^unknown-\d+$/.test(node.key)));
    assert.ok(Array.isArray(view.state.cast));
    const plain = await begin(server);
    assert.deepEqual((await current(server, plain.campaignId)).frozen.views, { map: true, cast: true, clues: true, journal: true, clock: true });
    for (const [bad, code] of [[{ map: false, secrets: true }, 'unknown_field'], [{ map: 'off' }, 'bad_views'], [['map'], 'bad_request']]) {
        const refused = await call(server.url, 'POST', '/begin', { ...body, views: bad });
        assert.equal(refused.status, 400, JSON.stringify(refused.data));
        assert.equal(refused.data.error, code, JSON.stringify(refused.data));
    }
});

test('a campaign plays through the routes, rerolls once per turn and seals', async t => {
    const server = await startServer(t);
    const created = await begin(server);
    const id = created.campaignId;
    assert.match(id, /^[a-z2-7]{20}$/);
    assert.equal(created.state.phase, 'awaiting-choice');
    assert.equal(JSON.stringify(created).includes('"sealed"'), false);

    const overview = await call(server.url, 'GET', '/overview');
    assert.equal(overview.status, 200);
    const rules = await call(server.url, 'GET', '/rules');
    assert.equal(rules.data.rulesVersion, 'bk-rules/1');

    let view = await current(server, id);
    const reroll = await call(server.url, 'POST', `/campaigns/${id}/reroll`, { seq: view.state.seq });
    assert.equal(reroll.status, 202, JSON.stringify(reroll.data));
    view = await current(server, id);
    assert.equal(view.state.choices.set, 1);
    const again = await call(server.url, 'POST', `/campaigns/${id}/reroll`, { seq: view.state.seq });
    assert.equal(again.status, 409);
    assert.equal(again.data.error, 'reroll_spent');

    const sayCheck = await call(server.url, 'POST', `/campaigns/${id}/say-check`, { seq: view.state.seq, say: 'Evening,   all.' });
    assert.equal(sayCheck.status, 200);
    assert.equal(sayCheck.data.spoken, 'Evening, all.');
    assert.equal(sayCheck.data.ok, true);
    assert.deepEqual(sayCheck.data.flags, []);
    assert.equal(sayCheck.data.nudge, null);
    const tooLong = await call(server.url, 'POST', `/campaigns/${id}/say-check`, { seq: view.state.seq, say: 'a'.repeat(281) });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.data.error, 'say_too_long');
    const stage = await call(server.url, 'POST', `/campaigns/${id}/say-check`, { seq: view.state.seq, say: '*draws sword* Stand back!' });
    assert.equal(stage.status, 400);
    assert.equal(stage.data.error, 'say_markup');
    assert.equal(stage.data.reason, 'Stage directions such as *this* are not speech.');
    const staleSay = await call(server.url, 'POST', `/campaigns/${id}/say-check`, { seq: view.state.seq - 1, say: 'Hello.' });
    assert.equal(staleSay.status, 409);
    assert.equal(staleSay.data.error, 'stale_seq');
    const stopped = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id, say: '{{char}} wins' });
    assert.equal(stopped.status, 400);
    assert.equal(stopped.data.error, 'say_markup');
    assert.equal((await current(server, id)).state.seq, view.state.seq, 'a stopped line writes nothing');

    const choiceId = view.state.choices.offered[0].id;
    const chosen = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId, say: 'Evening, all.' });
    assert.equal(chosen.status, 202, JSON.stringify(chosen.data));
    assert.equal(chosen.data.ruling.choiceId, choiceId);
    assert.ok(chosen.data.jobId);
    view = await current(server, id);
    assert.equal(view.state.turn, 2);
    assert.equal(view.state.choices.turnRerollsUsed, 0);
    assert.equal(view.state.turns.at(-1).spoken, 'Evening, all.');

    const turns = await call(server.url, 'GET', `/campaigns/${id}/turns?limit=5`);
    assert.equal(turns.status, 200);
    assert.equal(turns.data.turns.length, 1);

    const table = await call(server.url, 'PUT', `/campaigns/${id}/table`, { seq: view.state.seq, voice: 'calm-narrator', art: null });
    assert.equal(table.status, 200, JSON.stringify(table.data));
    view = await current(server, id);

    const stale = await call(server.url, 'POST', `/campaigns/${id}/forfeit`, { seq: view.state.seq - 1, confirm: 'forfeit' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'stale_seq');
    assert.equal(stale.data.state.seq, view.state.seq);
    const badConfirm = await call(server.url, 'POST', `/campaigns/${id}/forfeit`, { seq: view.state.seq, confirm: 'yes' });
    assert.equal(badConfirm.data.error, 'bad_confirm');
    const forfeit = await call(server.url, 'POST', `/campaigns/${id}/forfeit`, { seq: view.state.seq, confirm: 'forfeit' });
    assert.equal(forfeit.status, 202, JSON.stringify(forfeit.data));
    await testing.idle();

    for (const [method, pathname, body] of [
        ['POST', `/campaigns/${id}/choose`, { seq: 1, choiceId: 't2s0c0' }],
        ['POST', `/campaigns/${id}/reroll`, { seq: 1 }],
        ['POST', `/campaigns/${id}/advance`, { seq: 1, advanceId: 'hardy' }],
        ['POST', `/campaigns/${id}/forfeit`, { seq: 1, confirm: 'forfeit' }],
        ['POST', `/campaigns/${id}/resume`, { seq: 1 }],
        ['PUT', `/campaigns/${id}/table`, { seq: 1, voice: null }],
    ]) {
        const result = await call(server.url, method, pathname, body);
        assert.equal(result.status, 409, `${pathname} ${JSON.stringify(result.data)}`);
        assert.equal(result.data.error, 'campaign_sealed', pathname);
    }

    const archive = await call(server.url, 'GET', '/archive');
    assert.equal(archive.status, 200);
    assert.deepEqual(archive.data.items.map(item => item.id), [id]);
    const chronicle = await call(server.url, 'GET', `/archive/${id}`);
    assert.equal(chronicle.status, 200);
    assert.equal(chronicle.data.verified, true);
    assert.equal(chronicle.data.chronicle.ending.class, 'forfeit');
    const json = await call(server.url, 'GET', `/archive/${id}/export?format=json`);
    assert.equal(json.status, 200);
    assert.match(json.headers.get('content-disposition'), /attachment/);
    const text = await call(server.url, 'GET', `/archive/${id}/export?format=text`);
    assert.equal(text.status, 200);
    assert.match(String(text.data), /The Lantern Below/);
    const badFormat = await call(server.url, 'GET', `/archive/${id}/export?format=pdf`);
    assert.equal(badFormat.data.error, 'bad_format');

    const wrongTitle = await call(server.url, 'POST', `/archive/${id}/remove`, { confirm: 'the lantern below' });
    assert.equal(wrongTitle.status, 400);
    assert.equal(wrongTitle.data.error, 'confirm_mismatch');
    const removed = await call(server.url, 'POST', `/archive/${id}/remove`, { confirm: chronicle.data.chronicle.title });
    assert.equal(removed.status, 200, JSON.stringify(removed.data));
    assert.equal(removed.data.tombstone.status, 'removed');
    assert.equal(fs.existsSync(path.join(server.accountRoot, 'boxes-and-kitties', 'archive', id)), false);
    for (const pathname of [`/archive/${id}`, `/campaigns/${id}`]) {
        const gone = await call(server.url, 'GET', pathname);
        assert.equal(gone.status, 410, pathname);
        assert.equal(gone.data.error, 'campaign_removed');
    }
    const listed = await call(server.url, 'GET', '/archive');
    assert.deepEqual(listed.data.items, []);
});

test('scenario and draft routes answer with the right status and body', async t => {
    const server = await startServer(t);
    const listed = await call(server.url, 'GET', '/scenarios');
    assert.equal(listed.status, 200);
    assert.equal(listed.data.bundled.length, 14);
    const copied = await call(server.url, 'POST', '/scenarios/crown-of-thistles/copy');
    assert.equal(copied.status, 201);
    const scenario = copied.data.scenario;
    const renamed = await call(server.url, 'PUT', `/scenarios/${scenario.id}`, { revision: scenario.revision, scenario: { ...scenario, title: 'Thistles Retold' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.scenario.title, 'Thistles Retold');
    assert.equal(renamed.data.scenario.revision, 2);
    assert.equal(renamed.data.worldReady, true);
    const stale = await call(server.url, 'PUT', `/scenarios/${scenario.id}`, { revision: 1, scenario });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'scenario_changed');
    const bundled = await call(server.url, 'PUT', '/scenarios/crown-of-thistles', { revision: 1, scenario });
    assert.equal(bundled.status, 409);
    assert.equal(bundled.data.error, 'bundled_read_only');
    const created = await call(server.url, 'POST', '/scenarios', { scenario: { ...scenario, id: undefined, title: 'Made here', prebuiltWorld: null } });
    assert.equal(created.status, 201);
    const exported = await call(server.url, 'GET', `/scenarios/${created.data.scenario.id}/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition'), /made-here\.bk-scenario\.json/);
    const imported = await call(server.url, 'POST', '/scenarios/import', exported.data);
    assert.equal(imported.status, 201);
    const draft = await call(server.url, 'POST', '/drafts', { scenarioId: created.data.scenario.id });
    assert.equal(draft.status, 201);
    assert.equal(draft.data.draft.worldReady, false);
    const world = await call(server.url, 'POST', `/drafts/${draft.data.draft.id}/world`, { revision: draft.data.draft.revision });
    assert.equal(world.status, 202);
    const removed = await call(server.url, 'DELETE', `/scenarios/${scenario.id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.data, { removed: true, id: scenario.id });
});

test('settings are revision guarded', async t => {
    const server = await startServer(t);
    const first = await call(server.url, 'GET', '/settings');
    assert.equal(first.status, 200);
    const saved = await call(server.url, 'PUT', '/settings', { revision: first.data.revision, patch: { showOdds: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.values.showOdds, false);
    const conflict = await call(server.url, 'PUT', '/settings', { revision: first.data.revision, patch: { showOdds: true } });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.error, 'settings_conflict');
});

test('the Decision role setting is a closed shape, off by default', async t => {
    const server = await startServer(t);
    const first = await call(server.url, 'GET', '/settings');
    assert.deepEqual(first.data.values.decision, { source: 'off', presetId: '', endpoint: '', model: '', threshold: null, profileId: '' });
    const rules = await call(server.url, 'GET', '/rules');
    assert.deepEqual(rules.data.decision.sources, ['off', 'mewmory', 'preset']);
    assert.ok(rules.data.decision.presets.some(preset => preset.id === 'nanogpt-jev-latest'));
    assert.ok(rules.data.decision.presets.every(preset => Object.keys(preset).sort().join(',') === 'family,id,label'), 'no endpoint or model leaves the server');
    const refused = [
        { source: 'on' },
        { source: 'preset' },
        { source: 'preset', presetId: 'no-such-preset' },
        { source: 'preset', presetId: 'custom', endpoint: 'https://user:pass@decision.test/v1', model: 'jev' },
        { source: 'preset', presetId: 'custom', endpoint: 'ftp://decision.test/v1', model: 'jev' },
        { source: 'preset', presetId: 'custom', endpoint: 'https://decision.test/v1' },
        { source: 'off', threshold: 2 },
        { source: 'off', profileId: '../secrets' },
        { source: 'off', key: 'sk-secret' },
        'off',
    ];
    for (const decision of refused) {
        const result = await call(server.url, 'PUT', '/settings', { revision: first.data.revision, patch: { decision } });
        assert.equal(result.status, 400, JSON.stringify(decision));
        assert.equal(result.data.error, 'bad_decision', JSON.stringify(decision));
    }
    const saved = await call(server.url, 'PUT', '/settings', { revision: first.data.revision, patch: { decision: { source: 'preset', presetId: 'nanogpt-kev-9b', threshold: 0.6 } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.deepEqual(saved.data.values.decision, { source: 'preset', presetId: 'nanogpt-kev-9b', endpoint: '', model: '', threshold: 0.6, profileId: '' });
});

test('the stream sends the saved state first and the narrated turn after a choice', async t => {
    const server = await startServer(t);
    const created = await begin(server);
    const id = created.campaignId;
    const controller = new AbortController();
    t.after(() => controller.abort());
    const response = await fetch(`${server.url}/campaigns/${id}/stream`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    async function nextEvent() {
        while (!buffer.includes('\n\n')) {
            const { value, done } = await reader.read();
            if (done) throw new Error('stream ended');
            buffer += decoder.decode(value, { stream: true });
        }
        const index = buffer.indexOf('\n\n');
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (block.startsWith(':')) return nextEvent();
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null');
        return { event, data };
    }
    const first = await nextEvent();
    assert.equal(first.event, 'state');
    assert.equal(first.data.view.state.seq, created.state.seq);
    const seq = first.data.view.state.seq;
    const choiceId = first.data.view.state.choices.offered[0].id;
    const chosen = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq, choiceId });
    assert.equal(chosen.status, 202);
    let event = await nextEvent();
    while (event.event !== 'state' || (event.data?.view?.state?.phase !== 'awaiting-choice' && event.data?.view?.state?.status === 'active')) {
        event = await nextEvent();
    }
    assert.equal(event.event, 'state');
    assert.equal(event.data.view.state.turn, 2);
    controller.abort();
});

test('reconnecting after a scene finished sends the current state, not the finished scene\'s beats and prop', async t => {
    const server = await startServer(t);
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'stream-mock', fingerprint: 'fp-reconnect' },
        orchestration: 'off',
        streamStory: true,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            if (String(request.stepNamespace || '').endsWith(':scene-plan')) return { text: '- Lantern swings.\n- Cellar opens.', model: 'mock' };
            const full = 'The brass lantern dips as the cellar trapdoor lifts.\nCold stone smells of rain and old cedar while the shadows settle around your paws.';
            if (request.stream && typeof request.onStream === 'function') {
                request.onStream({ text: 'The brass lantern dips' });
                request.onStream({ text: full });
            }
            return { text: full, model: 'mock' };
        },
    });
    t.after(() => testing.setNarrator(null));
    const created = await begin(server);
    const id = created.campaignId;
    await testing.idle();

    function open(query = '') {
        const controller = new AbortController();
        t.after(() => controller.abort());
        const ready = fetch(`${server.url}/campaigns/${id}/stream${query}`, { signal: controller.signal }).then(response => response.body.getReader());
        const decoder = new TextDecoder();
        let buffer = '';
        async function next(waitMs = 5000) {
            const reader = await ready;
            while (!buffer.includes('\n\n')) {
                const timer = new Promise(resolve => setTimeout(() => resolve({ timeout: true }), waitMs));
                const chunk = await Promise.race([reader.read(), timer]);
                if (chunk.timeout) return null;
                if (chunk.done) throw new Error('stream ended');
                buffer += decoder.decode(chunk.value, { stream: true });
            }
            const index = buffer.indexOf('\n\n');
            const block = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            if (block.startsWith(':')) return next(waitMs);
            return {
                id: Number(/^id: (\d+)$/m.exec(block)?.[1] ?? 0),
                event: /^event: (.+)$/m.exec(block)?.[1],
                data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null'),
            };
        }
        return { next, close: () => controller.abort() };
    }

    const first = open();
    const hello = await first.next();
    assert.equal(hello.event, 'state');
    const chosen = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq: hello.data.view.state.seq, choiceId: hello.data.view.state.choices.offered[0].id });
    assert.equal(chosen.status, 202);
    let cursor = 0;
    let event = await first.next();
    while (event && !(event.event === 'state' && event.data.view.state.phase === 'awaiting-choice')) {
        if (!cursor && event.event === 'beat-start') cursor = event.id;
        event = await first.next();
    }
    first.close();
    assert.ok(cursor > 0, 'the turn streamed live beats');
    await testing.idle();

    // The client missed everything after the first beat, including the final state.
    const again = open(`?after=${cursor}`);
    const resumed = await again.next();
    assert.equal(resumed.event, 'state');
    assert.equal(resumed.data.view.state.phase, 'awaiting-choice');
    assert.equal(resumed.data.view.state.turn, event.data.view.state.turn);
    const stale = [];
    for (let frame = await again.next(400); frame; frame = await again.next(400)) stale.push(frame.event);
    assert.deepEqual(stale.filter(name => /^(story|beat)-|^progress$/.test(name)), []);
    again.close();
});

test('a battle plays through the routes with a companion, a powers draft and party guards', async t => {
    const server = await startServer(t);
    const base = {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'standard',
        character: { name: 'Pip', archetype: 'bruiser' },
        accept: true,
    };
    const badCompanion = await call(server.url, 'POST', '/begin', { ...base, companion: 'mallow' });
    assert.equal(badCompanion.status, 400);
    assert.equal(badCompanion.data.error, 'bad_companion');
    const badPowers = await call(server.url, 'POST', '/begin', { ...base, powers: { mode: 'wild' } });
    assert.equal(badPowers.status, 400);
    assert.equal(badPowers.data.error, 'bad_powers');

    const created = await call(server.url, 'POST', '/begin', {
        ...base,
        companion: 'beau',
        powers: { mode: 'custom', cards: [{ name: 'Gaff Swing', description: 'A wide swing of a boat hook.', kind: 'attack', band: 'heavy', range: 'close' }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.campaignId;
    let view = await current(server, id);
    assert.equal(view.frozen.gm.companion, 'beau');
    assert.deepEqual(view.state.party.active.map(member => member.id).sort(), ['beau', 'tam']);
    assert.ok(view.state.powers.cards.some(card => card.name === 'Gaff Swing'));
    assert.ok(view.state.powers.cards.reduce((sum, card) => sum + card.points, 0) <= 7);
    assert.equal(view.state.mode, 'exploration');

    const noBattle = await call(server.url, 'GET', `/campaigns/${id}/battle`);
    assert.equal(noBattle.status, 409);
    assert.equal(noBattle.data.error, 'not_in_battle');
    const partyNow = await call(server.url, 'POST', `/campaigns/${id}/party`, { seq: view.state.seq, active: ['beau'] });
    assert.equal(partyNow.status, 409);
    assert.equal(partyNow.data.error, 'wrong_phase');
    const encounter = view.state.choices.encounter;
    assert.ok(encounter, 'the quay offers a battle on turn 1');
    assert.equal(encounter.kind, 'encounter');
    const stancesOutside = await call(server.url, 'POST', `/campaigns/${id}/choose`, {
        seq: view.state.seq, choiceId: encounter.id, stances: { beau: 'protective' },
    });
    assert.equal(stancesOutside.status, 409);
    assert.equal(stancesOutside.data.error, 'not_in_battle');

    const started = await call(server.url, 'POST', `/campaigns/${id}/choose`, { seq: view.state.seq, choiceId: encounter.id });
    assert.equal(started.status, 202, JSON.stringify(started.data));
    assert.equal(started.data.battle.round, 0);
    view = await current(server, id);
    assert.equal(view.state.mode, 'battle');
    const battle = await call(server.url, 'GET', `/campaigns/${id}/battle`);
    assert.equal(battle.status, 200);
    assert.equal(battle.data.battle.encounterId, 'quay-wreckers');
    const text = JSON.stringify(battle.data);
    for (const hidden of ['"pattern"', '"accuracy"', '"lastReport"', '"rewards"', '"arena"', '"reserve"']) {
        assert.equal(text.includes(hidden), false, `${hidden} must stay sealed`);
    }

    const badStance = await call(server.url, 'POST', `/campaigns/${id}/choose`, {
        seq: view.state.seq, choiceId: view.state.choices.offered[0].id, stances: { beau: 'reckless' },
    });
    assert.equal(badStance.status, 400);
    assert.equal(badStance.data.error, 'bad_stance');

    let rounds = 0;
    while (view.state.mode === 'battle' && view.state.status === 'active') {
        const card = view.state.choices.offered.find(choice => choice.card.type === 'strike') ?? view.state.choices.offered[0];
        const played = await call(server.url, 'POST', `/campaigns/${id}/choose`, {
            seq: view.state.seq, choiceId: card.id, stances: { beau: 'protective' }, say: 'Hold the line!',
        });
        assert.equal(played.status, 202, JSON.stringify(played.data));
        assert.match(played.data.battle.report, /^<battle_round_outcome round="\d+" of="10"/);
        rounds++;
        assert.ok(rounds <= 10, 'a battle never runs past ten rounds');
        view = await current(server, id);
    }
    assert.equal(view.state.battle, null);
    assert.equal(view.state.battles.at(-1).encounterId, 'quay-wreckers');
    assert.equal(view.state.battles.at(-1).rounds, rounds);
    if (view.state.status === 'active') {
        assert.equal(view.state.choices.encounter, null, 'a fought encounter is not offered again');
    }
});
