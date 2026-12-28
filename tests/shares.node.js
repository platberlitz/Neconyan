/* global globalThis */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';

import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const store = await import('../src/shares/store.js');
const { createShareReader, router } = await import('../src/endpoints/shares.js');

const DAY = 86_400_000;
const page = '<!doctype html><title>Harbour</title><p>Hello from the harbour</p>';
const details = { title: 'Harbour', html: page, days: 7, messages: 3, card: false };

const NOTICE = ['Not found', 'This page isn\'t here', 'The link may have expired, been cancelled or been copied wrongly. Ask the person who sent it for a new one.', 'Too many requests. Wait a minute, then try again.'];
const GERMAN = ['Nicht gefunden', 'Hier ist <nichts>', 'Der Link ist abgelaufen & weg.', 'Zu viele Anfragen.'];
const JAPANESE = ['見つかりません', 'このページはありません', 'リンクの期限が切れています。', 'しばらくお待ちください。'];
const dictionary = values => Object.fromEntries(NOTICE.map((text, index) => [text, values[index]]));
const noticePage = (language, [title, heading, advice]) => `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 16px"><h1 style="font-size:1.4rem">${heading}</h1><p>${advice}</p>`;
const unescape = html => html.replaceAll('&#x27;', '\'').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
const wanting = language => ({ headers: { 'Accept-Language': language } });
const noLimit = { consume: async () => {} };
const alwaysLimited = { consume: async () => { throw new Error('limit'); } };

/** A folder of dictionaries of its own for each test, because the server keeps what it has read. */
function locales(t, { german = dictionary(GERMAN), japanese = dictionary(JAPANESE) } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-share-locales-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const write = (name, value) => fs.writeFileSync(path.join(root, name), typeof value === 'string' ? value : JSON.stringify(value));
    fs.mkdirSync(path.join(root, 'neconyan'));
    write('lang.json', [{ lang: 'de-de', display: 'Deutsch' }, { lang: 'ja-jp', display: '日本語' }]);
    // One text in each file, to prove that both are read.
    const { [NOTICE[0]]: title, ...others } = german;
    write('de-de.json', title ? { [NOTICE[0]]: title } : {});
    write('neconyan/de-de.json', typeof german === 'string' ? german : others);
    write('ja-jp.json', {});
    write('neconyan/ja-jp.json', japanese);
    return root;
}

function dataRoot(t) {
    const previous = globalThis.DATA_ROOT;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-shares-'));
    globalThis.DATA_ROOT = root;
    t.after(() => {
        globalThis.DATA_ROOT = previous;
        fs.rmSync(root, { recursive: true, force: true });
    });
    return path.join(root, '_shares');
}

async function serve(t, { user = 'alice', ...options } = {}) {
    const app = express();
    app.use('/share', createShareReader({ userEnabled: async () => true, ...options }));
    app.use('/api/shares', express.json({ limit: '40mb' }), (request, response, next) => {
        if (!user) return response.sendStatus(403);
        request.user = { profile: { handle: user } };
        return next();
    }, router);
    app.use((_request, response) => response.sendStatus(401));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        base,
        open: (token, init) => fetch(`${base}/share/${token}`, init),
        post: (route, body) => fetch(`${base}/api/shares/${route}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
        }),
    };
}

test('a link opens only its own page, without naming the account', async t => {
    const folder = dataRoot(t);
    const { open } = await serve(t);
    const share = store.createShare('alice', details);
    assert.match(share.token, /^[A-Za-z0-9_-]{43}$/);

    const response = await open(share.token);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), page);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const policy = response.headers.get('content-security-policy');
    for (const rule of ['default-src \'none\'', 'form-action \'none\'', 'frame-ancestors \'none\'', 'sandbox']) assert.ok(policy.includes(rule), rule);
    assert.doesNotMatch(policy, /allow-scripts|allow-same-origin|script-src/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.doesNotMatch(JSON.stringify([...response.headers]), /alice/);

    for (const name of fs.readdirSync(folder)) {
        assert.ok(!name.includes(share.token), 'the address is not a file name');
        assert.equal(fs.statSync(path.join(folder, name)).mode & 0o777, 0o600);
    }
});

test('wrong, expired, cancelled and disabled links all get the same answer', async t => {
    const folder = dataRoot(t);
    const { open } = await serve(t, { userEnabled: async owner => owner !== 'gone' });
    const expired = store.createShare('alice', { ...details, days: 1 }, Date.now() - 2 * DAY);
    const cancelled = store.createShare('alice', details);
    assert.equal(store.cancelShare('alice', cancelled.id), true);
    const disabled = store.createShare('gone', details);
    const damaged = store.createShare('alice', details);
    fs.rmSync(path.join(folder, fs.readdirSync(folder).find(name => name.startsWith(damaged.id) && name.endsWith('.html'))));

    const answers = [];
    for (const token of ['A'.repeat(43), 'short', '..%2f..%2fconfig.yaml', damaged.id, expired.token, cancelled.token, disabled.token, damaged.token]) {
        const response = await open(token);
        answers.push([response.status, await response.text(), response.headers.get('content-security-policy')]);
    }
    for (const answer of answers) assert.deepEqual(answer, answers[0]);
    assert.equal(answers[0][0], 404);
});

test('opening links is rate limited and only reads', async t => {
    dataRoot(t);
    const share = store.createShare('alice', details);
    let left = 1;
    const limited = await serve(t, { limiter: { consume: async () => { if (left-- <= 0) throw new Error('limit'); } } });
    assert.equal((await limited.open(share.token)).status, 200);
    assert.equal((await limited.open(share.token)).status, 429);
    const { open } = await serve(t);
    assert.equal((await open(share.token, { method: 'POST' })).status, 401);
    assert.equal((await open(share.token, { method: 'DELETE' })).status, 401);
    assert.equal((await open(share.token)).status, 200);
});

test('the notice speaks the language of the browser', async t => {
    dataRoot(t);
    const { base, open } = await serve(t, { limiter: noLimit, localesRoot: locales(t) });
    for (const [wanted, language, texts] of [
        ['de-AT,de;q=0.9,en;q=0.5', 'de-de', GERMAN], ['ja', 'ja-jp', JAPANESE],
        ['*', 'en', NOTICE], ['sv-SE', 'en', NOTICE], ['../../de-de', 'en', NOTICE], ['en-GB,de;q=0.9', 'en', NOTICE],
    ]) {
        const response = await open('A'.repeat(43), wanting(wanted));
        const html = await response.text();
        assert.equal(response.status, 404, wanted);
        assert.equal(unescape(html), noticePage(language, texts), wanted);
        assert.doesNotMatch(html, /<nichts>/, 'a translation cannot add markup');
        assert.equal(response.headers.get('content-language'), language, wanted);
        assert.equal(response.headers.get('vary'), 'Accept-Language', wanted);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
        assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.match(response.headers.get('x-robots-tag'), /noindex/);
        assert.match(response.headers.get('content-type'), /^text\/html/);
    }

    // fetch always sends Accept-Language, so this one goes without it.
    const [silent] = await once(http.get(`${base}/share/short`), 'response');
    silent.resume();
    assert.equal(silent.statusCode, 404);
    assert.equal(silent.headers['content-language'], 'en');
});

test('the notice is all in one language or all in English', async t => {
    dataRoot(t);
    t.mock.method(console, 'warn', () => {});
    const without = index => Object.fromEntries(Object.entries(dictionary(GERMAN)).filter((_, position) => position !== index));
    for (const [name, german] of [...NOTICE.map((text, index) => [`without "${text}"`, without(index)]), ['damaged', '{ "Not found": "Nicht']]) {
        const localesRoot = locales(t, { german });
        const response = await (await serve(t, { limiter: noLimit, localesRoot })).open('short', wanting('de'));
        assert.equal(response.status, 404, name);
        assert.equal(unescape(await response.text()), noticePage('en', NOTICE), name);
        assert.equal(response.headers.get('content-language'), 'en', name);
        const limited = await (await serve(t, { limiter: alwaysLimited, localesRoot })).open('short', wanting('de'));
        assert.equal(await limited.text(), NOTICE[3], name);
        assert.equal(limited.headers.get('content-language'), 'en', name);
    }
});

test('every kind of bad link gets the same bytes and headers, in German and in English', async t => {
    const folder = dataRoot(t);
    const { open } = await serve(t, { userEnabled: async owner => owner !== 'gone', limiter: noLimit, localesRoot: locales(t) });
    const expired = store.createShare('alice', { ...details, days: 1 }, Date.now() - 2 * DAY);
    const cancelled = store.createShare('alice', details);
    assert.equal(store.cancelShare('alice', cancelled.id), true);
    const disabled = store.createShare('gone', details);
    const damaged = store.createShare('alice', details);
    fs.rmSync(path.join(folder, fs.readdirSync(folder).find(name => name.startsWith(damaged.id) && name.endsWith('.html'))));

    for (const [wanted, language] of [['de', 'de-de'], ['en', 'en']]) {
        const answers = [];
        for (const token of ['A'.repeat(43), 'short', '..%2f..%2fconfig.yaml', damaged.id, expired.token, cancelled.token, disabled.token, damaged.token]) {
            const response = await open(token, wanting(wanted));
            const headers = [...response.headers].filter(([name]) => name !== 'date');
            answers.push({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()).toString('hex') });
        }
        for (const answer of answers) assert.deepEqual(answer, answers[0]);
        assert.equal(answers[0].status, 404);
        assert.equal(new Map(answers[0].headers).get('content-language'), language);
    }
});

test('too many requests are answered in the language of the browser', async t => {
    dataRoot(t);
    const { open } = await serve(t, { limiter: alwaysLimited, localesRoot: locales(t) });
    for (const [wanted, language, text] of [['de', 'de-de', GERMAN[3]], ['en', 'en', NOTICE[3]]]) {
        const response = await open('short', wanting(wanted));
        assert.equal(response.status, 429);
        assert.equal(await response.text(), text);
        assert.match(response.headers.get('content-type'), /^text\/plain/);
        assert.equal(response.headers.get('content-language'), language);
        assert.equal(response.headers.get('vary'), 'Accept-Language');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    }
});

test('the shared page itself is the same for every browser', async t => {
    dataRoot(t);
    const { open } = await serve(t, { localesRoot: locales(t) });
    const share = store.createShare('alice', details);
    const response = await open(share.token, wanting('de'));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), page);
    assert.equal(response.headers.get('content-language'), null);
    assert.equal(response.headers.get('vary'), null);
});

test('people only see and cancel their own links', async t => {
    dataRoot(t);
    const alice = await serve(t);
    const bob = await serve(t, { user: 'bob' });
    const visitor = await serve(t, { user: null });

    const created = await alice.post('create', details);
    assert.equal(created.status, 200);
    const { share } = await created.json();
    assert.equal('owner' in share, false);
    assert.deepEqual((await (await bob.post('list')).json()).shares, []);
    assert.equal((await (await bob.post('cancel', { id: share.id })).json()).cancelled, false);
    for (const route of ['list', 'create', 'cancel']) assert.equal((await visitor.post(route, details)).status, 403);
    assert.equal((await alice.open(share.token)).status, 200);

    const answer = await (await alice.post('cancel', { id: share.id })).json();
    assert.deepEqual(answer, { cancelled: true, shares: [] });
    assert.equal((await alice.open(share.token)).status, 404);
});

test('bad, oversized and excess pages are refused', async t => {
    dataRoot(t);
    const { post } = await serve(t);
    for (const bad of [{ html: '' }, { html: 5 }, { days: 3650 }, { days: 'forever' }]) {
        assert.equal((await post('create', { ...details, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await post('create', { ...details, html: 'x'.repeat(store.MAX_SHARE_BYTES + 1) })).status, 413);
    for (let index = 0; index < store.MAX_SHARES; index++) store.createShare('alice', details);
    const full = await post('create', details);
    assert.equal(full.status, 409);
    assert.equal((await full.json()).code, 'too_many');
    assert.ok(store.createShare('bob', details));
});

test('expired pages and a removed account leave no files behind', t => {
    const folder = dataRoot(t);
    store.createShare('alice', { ...details, days: 1 }, Date.now() - 2 * DAY);
    const kept = store.createShare('bob', details);
    store.createShare('alice', details);
    assert.equal(store.listShares('alice').length, 1);
    assert.equal(fs.readdirSync(folder).length, 4);
    store.cancelAllShares('alice');
    assert.equal(fs.readdirSync(folder).length, 2);
    assert.equal(store.listShares('bob')[0].id, kept.id);
});
