import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

// Catelier's browser-mode web search: the provider is the Scratchpad configuration, the planner messages are
// built on the server, and the queries run on the server behind the same outbound rules as Scratchpad.
const { router } = await import('../src/endpoints/creator.js');
const { creatorWebState } = await import('../src/creator/web-search.js');

function handle(routePath, body, { admin = false, owner = 'fixture', directories, header = owner } = {}) {
    const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods.post);
    const request = {
        body,
        user: { profile: { handle: owner, admin }, directories },
        get: name => (name === 'X-Neconyan-Account' ? header : undefined),
    };
    const response = {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
    return Promise.resolve(layer.route.stack[0].handle(request, response)).then(() => response);
}

function setup(t) {
    const f = fixture(t);
    const directories = f.scope.directories;
    const calls = [];
    const server = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        calls.push(url.searchParams.get('q'));
        response.setHeader('content-type', 'application/json');
        if (url.searchParams.get('q') === 'broken') { response.statusCode = 500; response.end('{}'); return; }
        response.end(JSON.stringify({ results: [{ title: 'Harbour history', url: 'https://example.com/harbour', content: 'The harbour master kept the tide bell.' }] }));
    });
    const call = (routePath, body, options = {}) => handle(routePath, body, { directories, ...options });
    return { ...f, directories, server, calls, call };
}

async function listen(t, server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => {
        server.closeAllConnections?.();
        server.close(() => resolve());
    }));
    return `http://127.0.0.1:${server.address().port}`;
}

test('Catelier web search: the account starts unconfigured and a round is refused with a plain message', async t => {
    const { call, server } = setup(t);
    const state = await call('/web-search', {});
    assert.equal(state.statusCode, 200);
    assert.equal(state.body.owner, 'fixture');
    assert.equal(state.body.webSearch.provider, 'off');
    assert.deepEqual(state.body.readiness, { provider: 'off', configured: false, missing: 'off' });

    const round = await call('/web-search/round', { text: 'harbour history' });
    assert.equal(round.statusCode, 409);
    assert.equal(round.body.code, 'SCRATCHPAD_WEB_SEARCH_UNCONFIGURED');
    assert.equal(round.body.message, 'Set up web search first. The provider is shared with Scratchpad.');
    assert.equal(server.listening, false);
});

test('Catelier web search: saving the shared provider needs an administrator for a private address', async t => {
    const { call, server } = setup(t);
    const address = await listen(t, server);
    const webSearch = { provider: 'searxng', searxngUrl: address, results: 5 };

    const refused = await call('/web-search/update', { webSearch, expectedRevision: 0 }, { admin: false });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'SCRATCHPAD_WEB_SEARCH_PRIVATE');

    const saved = await call('/web-search/update', { webSearch, expectedRevision: 0 }, { admin: true });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.webSearch.provider, 'searxng');
    assert.equal(saved.body.webSearch.revision, 1);
    assert.equal(saved.body.readiness.configured, true);
    assert.equal(saved.body.readiness.missing, '');

    const stale = await call('/web-search/update', { webSearch, expectedRevision: 0 }, { admin: true });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, 'SCRATCHPAD_WEB_SEARCH_CHANGED');

    const again = await call('/web-search', {});
    assert.equal(again.body.readiness.configured, true, 'Scratchpad and Catelier read the same saved provider');
});

test('Catelier web search: a round plans from the instruction and brief, then searches only the planned queries', async t => {
    const { call, server, calls } = setup(t);
    const address = await listen(t, server);
    await call('/web-search/update', { webSearch: { provider: 'searxng', searxngUrl: address }, expectedRevision: 0 }, { admin: true });
    const text = 'Research real-world background for the character described in the attached notes.';
    const brief = [{ role: 'user', text: 'The character card is named Mira.\nDescription: A harbour master.' }];

    const plan = await call('/web-search/round', { text, brief, round: 0, searched: [], results: [] });
    assert.equal(plan.statusCode, 200);
    assert.equal(plan.body.stop, false);
    assert.equal(plan.body.messages.length, 2);
    assert.equal(plan.body.messages[0].role, 'system');
    assert.match(plan.body.messages[1].content, /<user_message>\s*Research real-world background/);
    assert.match(plan.body.messages[1].content, /<recent_conversation>[\s\S]*A harbour master/);
    assert.doesNotMatch(plan.body.messages[1].content, /lorebook|privateNotes|dossier/i);
    assert.deepEqual(calls, [], 'planning searches nothing');

    const first = await call('/web-search/round', { text, brief, round: 0, searched: [], results: [], reply: '{"done": false, "queries": ["harbour master history"]}' }, { admin: true });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.owner, 'fixture');
    assert.equal(first.body.ok, true);
    assert.equal(first.body.stop, false, 'one result of five keeps the research going');
    assert.deepEqual(first.body.searched, ['harbour master history']);
    assert.deepEqual(calls, ['harbour master history'], 'only the planned query reached the search service');
    assert.equal(first.body.results.length, 1);
    assert.equal(first.body.results[0].title, 'Harbour history');
    assert.equal(first.body.metadata.provider, 'searxng');
    assert.deepEqual(first.body.metadata.queries, ['harbour master history']);
    assert.deepEqual(first.body.metadata.sources, [{ title: 'Harbour history', url: 'https://example.com/harbour' }]);
    assert.match(first.body.prompt, /<web_search_results>[\s\S]*untrusted[\s\S]*\[1\] Harbour history/);
    assert.equal(typeof first.body.acknowledgement, 'string');
    assert.ok(first.body.acknowledgement.length > 0);
    assert.equal(Object.keys(first.body).includes('keyId'), false, 'no key material reaches the browser');

    const second = await call('/web-search/round', { text, brief, round: 1, searched: first.body.searched, results: first.body.results, reply: '{"done": true, "queries": []}' }, { admin: true });
    assert.equal(second.body.stop, true);
    assert.deepEqual(calls, ['harbour master history'], 'a finished plan searches nothing more');
    const nonAdmin = await call('/web-search/round', { text, brief, round: 1, searched: first.body.searched, results: first.body.results, reply: '{"done": false, "queries": ["harbour tides"]}' });
    assert.equal(nonAdmin.body.stop, true, 'a refused private address ends the round');
    assert.equal(nonAdmin.body.ok, true, 'the result gathered as an administrator is kept');
    assert.equal(nonAdmin.body.metadata.error, undefined);
    assert.deepEqual(calls, ['harbour master history'], 'a non-administrator sends nothing to a private search address');
    const refusedFresh = await call('/web-search/round', { text, brief, round: 0, searched: [], results: [], reply: '{"done": false, "queries": ["harbour tides"]}' });
    assert.equal(refusedFresh.body.ok, false, 'a private search address stays an administrator-only destination');
    assert.match(refusedFresh.body.metadata.error, /administrator/i);
});

test('Catelier web search: an unreadable plan falls back to the instruction query and a failing service is reported', async t => {
    const { call, server, calls } = setup(t);
    const address = await listen(t, server);
    await call('/web-search/update', { webSearch: { provider: 'searxng', searxngUrl: address }, expectedRevision: 0 }, { admin: true });

    const fallback = await call('/web-search/round', { text: 'broken', round: 0, searched: [], results: [], reply: 'I cannot search for that.' }, { admin: true });
    assert.equal(fallback.statusCode, 200);
    assert.equal(fallback.body.ok, false);
    assert.equal(fallback.body.stop, true);
    assert.deepEqual(calls, ['broken'], 'the instruction itself becomes the only query');
    assert.match(fallback.body.metadata.error, /search service/i);
    assert.match(fallback.body.prompt, /search failed/i);
    assert.match(fallback.body.acknowledgement, /search failed/i, 'a failed search is acknowledged as failed, as in Scratchpad');
});

test('Catelier web search: nothing to search for stops before any provider is read', async t => {
    const { call, server } = setup(t);
    const stopped = await call('/web-search/round', { text: '   ', round: 0, searched: [], results: [], reply: '{"done": false, "queries": ["x"]}' });
    assert.equal(stopped.statusCode, 200);
    assert.equal(stopped.body.stop, true);
    assert.equal(stopped.body.error, 'Nothing to search for.');
    assert.equal(server.listening, false);
    assert.deepEqual(creatorWebState({ round: 99, searched: ['a', 'b'], results: 'nope' }), { round: 4, searched: ['a', 'b'], results: [] });
});

test('Catelier web search: another account is refused on every route', async t => {
    const { directories } = setup(t);
    for (const routePath of ['/web-search', '/web-search/update', '/web-search/round']) {
        const response = await handle(routePath, { text: 'harbour' }, { directories, header: 'someone-else' });
        assert.equal(response.statusCode, 409, routePath);
        assert.equal(response.body.code, 'CREATOR_ACCOUNT', routePath);
    }
    const unknown = await handle('/web-search', {}, { directories: undefined });
    assert.equal(unknown.statusCode, 409);
});
