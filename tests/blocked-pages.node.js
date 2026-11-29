import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import Handlebars from 'handlebars';
import { load } from 'cheerio';

import { setConfigFilePath } from '../src/util.js';

// This file is also run on the code before the change (tests/ cases B1, B2, B4, B5, B6 a to c), so it imports none of
// the modules the change adds at the top: the tests that need one import it inside their own body, after the
// assertions the old code can answer. Express reads NODE_ENV when an app is created, which happens inside the tests.
process.env.NODE_ENV = 'production';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shippedFolder = path.join(root, 'default', 'content', 'errors');
const fixtureFolder = path.join(root, 'tests', 'fixtures', 'shipped-error-pages');
const fixtureLocales = path.join(root, 'tests', 'fixtures', 'page-locales');
const realLocales = path.join(root, 'public', 'locales');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-blocked-pages-'));
const dataRoot = path.join(base, 'data');
const errorsFolder = path.join(dataRoot, '_errors');
fs.mkdirSync(dataRoot, { recursive: true });
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(base, { recursive: true, force: true }));
const config = path.join(base, 'config.yaml');
fs.writeFileSync(config, [
    'whitelist:',
    '  - 10.9.8.7',
    'enableForwardedWhitelist: true',
    'whitelistDockerHosts: false',
    'hostWhitelist:',
    '  enabled: true',
    '  hosts:',
    '    - allowed.test',
    'requireHttps: true',
    '',
].join('\n'));
setConfigFilePath(config);

const HTTPS_SENTENCE = 'This connection is not secure, so Neconyan cannot be opened from another computer yet. Ask the person running Neconyan to turn on HTTPS (the secure, padlock address) in config.yaml, then reload.';
const CHROMIUM_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7';
const JQUERY_ACCEPT = 'application/json, text/javascript, */*; q=0.01';
const MARKER = '<!-- customised by the administrator for the C5 reproduction -->';

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fixture = (page, blob) => fs.readFileSync(path.join(fixtureFolder, `${page}.${blob}.html`));
const collapse = text => text.replace(/\s+/g, ' ').trim();
const fill = (text, ...holes) => text.replace(/\$\{(\d+)\}/g, (_match, index) => holes[Number(index)]);

function resetErrors(names) {
    fs.rmSync(errorsFolder, { recursive: true, force: true });
    fs.mkdirSync(errorsFolder, { recursive: true });
    for (const name of names ?? fs.readdirSync(shippedFolder)) {
        const source = path.join(shippedFolder, name);
        if (fs.existsSync(source)) fs.copyFileSync(source, path.join(errorsFolder, name));
    }
}

function realDictionary(locale) {
    const read = file => JSON.parse(fs.readFileSync(path.join(realLocales, file), 'utf8'));
    return { ...read(`${locale}.json`), ...read(`neconyan/${locale}.json`) };
}

async function serve(t, ...handlers) {
    const app = express();
    for (const handler of handlers) app.use(handler);
    app.use((_req, res) => res.status(200).send('passed'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
    return server;
}

function send(server, { method = 'GET', path: requestPath = '/', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const request = http.request({ host: '127.0.0.1', port: server.address().port, method, path: requestPath, headers }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
        });
        request.on('error', reject);
        request.end();
    });
}

const customise = bytes => Buffer.from(bytes.toString('utf8').replace('<h1>', `${MARKER}\n    <h1>Custom: `));
const varies = (response, name) => String(response.headers.vary ?? '').toLowerCase().split(',').map(item => item.trim()).includes(name.toLowerCase());

test('B1 the first request after a fresh start gets the page, not an empty body', async t => {
    resetErrors([]);
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const middleware = await getWhitelistMiddleware();
    // What the content seeding does later in the same start.
    fs.copyFileSync(path.join(shippedFolder, 'forbidden-by-whitelist.html'), path.join(errorsFolder, 'forbidden-by-whitelist.html'));
    const server = await serve(t, middleware);
    t.mock.method(console, 'warn', () => {});
    const response = await send(server, { headers: { accept: CHROMIUM_ACCEPT } });
    assert.equal(response.status, 403);
    assert.notEqual(response.body.length, 0, 'the 403 body is not empty');
    assert.match(response.body.toString('utf8'), /<title>[^<]*Forbidden[^<]*<\/title>/);
});

test('B2 the whitelist page follows Accept-Language and reads like the real dictionary', async t => {
    resetErrors();
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const server = await serve(t, await getWhitelistMiddleware());
    t.mock.method(console, 'warn', () => {});
    const response = await send(server, { headers: { 'accept': CHROMIUM_ACCEPT, 'accept-language': 'de-DE,de;q=0.9' } });
    assert.equal(response.status, 403);
    const $ = load(response.body.toString('utf8'));
    assert.equal($('html').attr('lang'), 'de-de');
    assert.equal(response.headers['content-language'], 'de-de');
    assert.ok(varies(response, 'Accept-Language'));
    assert.match(response.headers['content-type'], /^text\/html; charset=utf-8$/);
    assert.equal(response.headers['cache-control'], 'no-store');

    const { translationFor } = await import('../public/scripts/page-locale.js');
    const german = realDictionary('de-de');
    const pick = key => translationFor(german, key) ?? key;
    assert.notEqual(pick('Forbidden'), 'Forbidden', 'Forbidden is translated in every language today');
    assert.equal($('title').text(), pick('Forbidden'));
    assert.equal($('h1').text(), pick('Forbidden'));
    assert.equal(collapse($('p').eq(0).text()), fill(pick('If you run this Neconyan, add your IP address (the number that identifies your internet connection) to the allowed list, or turn the allowed list off, by editing ${0} in the main Neconyan folder. The allowed list is called the whitelist in that file.'), 'config.yaml'));
    assert.equal(collapse($('em').text()), fill(pick('This connection from ${0} was blocked. The attempt was logged.'), '127.0.0.1'));
    assert.equal($('p code').text(), 'config.yaml');
});

test('B3 a forwarded address that is a tag is shown as text and the refusal is logged', async t => {
    resetErrors();
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const server = await serve(t, await getWhitelistMiddleware());
    const warn = t.mock.method(console, 'warn', () => {});
    const hostile = '<img src=x onerror=1>';
    for (const language of ['en-GB', 'de-DE']) {
        const response = await send(server, { headers: { 'accept-language': language, 'x-forwarded-for': hostile } });
        assert.equal(response.status, 403);
        const body = response.body.toString('utf8');
        assert.equal(body.includes(hostile), false);
        const $ = load(body);
        assert.deepEqual($('img').toArray().map(image => $(image).attr('class')), ['cat']);
        assert.equal($('[onerror]').length, 0);
        assert.match(body, /&lt;img src&#x3D;x onerror&#x3D;1&gt;/);
    }
    assert.ok(warn.mock.calls.some(call => String(call.arguments[0]).includes('Blocked connection from')), 'the refusal is logged');
});

test('B3 the forwarded sentence is used when a forwarded address is present', async t => {
    resetErrors();
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const server = await serve(t, await getWhitelistMiddleware());
    t.mock.method(console, 'warn', () => {});
    const response = await send(server, { headers: { 'accept-language': 'en-GB', 'x-real-ip': '198.51.100.7' } });
    assert.equal(collapse(load(response.body.toString('utf8'))('em').text()), 'This connection from 127.0.0.1 (forwarded from 198.51.100.7) was blocked. The attempt was logged.');
});

test('B4 an administrator\'s whitelist page is rendered as before, with no new headers', async t => {
    resetErrors();
    const page = customise(fixture('forbidden-by-whitelist', '70ff71852b'));
    fs.writeFileSync(path.join(errorsFolder, 'forbidden-by-whitelist.html'), page);
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const server = await serve(t, await getWhitelistMiddleware());
    t.mock.method(console, 'warn', () => {});
    const response = await send(server, { headers: { 'accept': CHROMIUM_ACCEPT, 'accept-language': 'de-DE' } });
    assert.equal(response.status, 403);
    assert.equal(response.body.toString('utf8'), Handlebars.compile(page.toString('utf8'))({ ipDetails: '127.0.0.1' }));
    assert.equal(varies(response, 'Accept-Language'), false);
    assert.equal(response.headers['content-language'], undefined);
    assert.match(response.headers['content-type'], /^text\/html/);
});

test('B5(a) the host page follows Accept-Language', async t => {
    resetErrors();
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const server = await serve(t, hostWhitelistMiddleware);
    const response = await send(server, { headers: { 'host': 'blocked.test', 'accept': CHROMIUM_ACCEPT, 'accept-language': 'pt-PT' } });
    assert.equal(response.status, 403);
    const $ = load(response.body.toString('utf8'));
    assert.equal($('html').attr('lang'), 'pt-br');
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['content-language'], 'pt-br');
    assert.ok(varies(response, 'Accept-Language'));
    const { translationFor } = await import('../public/scripts/page-locale.js');
    const portuguese = realDictionary('pt-br');
    const pick = key => translationFor(portuguese, key) ?? key;
    assert.notEqual(pick('Forbidden'), 'Forbidden');
    assert.equal($('title').text(), pick('Forbidden'));
    assert.equal($('h1').text(), pick('Forbidden'));
    assert.equal(collapse($('em').text()), pick('This address is not allowed to open Neconyan. The attempt was logged.'));
});

test('B5(b) an administrator\'s host page is sent byte for byte with its old header', async t => {
    resetErrors();
    const page = Buffer.from(customise(fixture('host-not-allowed', '19ec5e990b')).toString('utf8').replace(/\n/g, '\r\n'));
    fs.writeFileSync(path.join(errorsFolder, 'host-not-allowed.html'), page);
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const server = await serve(t, hostWhitelistMiddleware);
    const response = await send(server, { headers: { 'host': 'blocked.test', 'accept-language': 'de-DE' } });
    assert.equal(response.status, 403);
    assert.equal(response.headers['content-type'], 'text/html');
    assert.deepEqual(response.body, page);
});

test('B5(c) an allowed host passes through', async t => {
    resetErrors();
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const server = await serve(t, hostWhitelistMiddleware);
    for (const host of ['allowed.test', 'allowed.test:8000', '127.0.0.1', 'localhost', 'app.localhost']) {
        const response = await send(server, { headers: { host } });
        assert.equal(response.status, 200, host);
        assert.equal(response.body.toString('utf8'), 'passed');
    }
    assert.equal((await send(server, { headers: { host: 'blocked.test' } })).status, 403);
});

test('B5(d) the host page names the refused host without its port and shows the lines to add', async t => {
    resetErrors();
    const { default: hostWhitelistMiddleware, displayableHostname } = await import('../src/middleware/hostWhitelist.js');
    const server = await serve(t, hostWhitelistMiddleware);
    const named = await send(server, { headers: { host: 'St.Example.TEST:8443', 'accept-language': 'en-GB' } });
    assert.equal(named.status, 403);
    const $ = load(named.body.toString('utf8'));
    const text = collapse($('body').text());
    assert.ok(text.includes('Neconyan only opens at addresses on its allowed host list, and st.example.test is not on it.'), text);
    assert.equal($('pre code').text(), 'hostWhitelist:\n  hosts:\n    - st.example.test');
    assert.ok(text.includes('add the name under hostWhitelist in config.yaml, then restart Neconyan'), text);
    assert.ok(text.includes('the Using config path line'), text);

    // Anything that is not a plain DNS name is not echoed back.
    const odd = await send(server, { headers: { host: 'evil"name<b>.test' } });
    assert.equal(odd.status, 403);
    const oddPage = odd.body.toString('utf8');
    assert.ok(!oddPage.includes('evil'), oddPage);
    assert.ok(oddPage.includes('Neconyan did not recognise the address this request was sent to'), oddPage);
    assert.equal(load(oddPage)('pre').length, 0);

    assert.equal(displayableHostname('example.test:'), 'example.test');
    assert.equal(displayableHostname('a'.repeat(254)), undefined);
    assert.equal(displayableHostname(undefined), undefined);
});

test('B5(e) the host page sentences are translated where the other pages before the app are', async t => {
    resetErrors();
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const { translationFor } = await import('../public/scripts/page-locale.js');
    const server = await serve(t, hostWhitelistMiddleware);
    const fill = (text, holes) => holes.reduce((result, hole, index) => result.replace(`\${${index}}`, hole), text);
    const sentences = [
        ['Neconyan only opens at addresses on its allowed host list, and ${0} is not on it.', ['st.example.test']],
        ['If you run this Neconyan and meant to open it at this address, add the name under ${0} in ${1}, then restart Neconyan:', ['hostWhitelist', 'config.yaml']],
        ['The file is the one named on the ${0} line Neconyan prints when it starts. To turn host checking off instead, set ${1} to ${2} there.', ['Using config path', 'enabled', 'false']],
    ];
    const unnamed = 'Neconyan did not recognise the address this request was sent to, so it turned it away.';
    for (const [acceptLanguage, locale] of [['de-DE', 'de-de'], ['it-IT', 'it-it'], ['pt-PT', 'pt-br']]) {
        const dictionary = realDictionary(locale);
        const named = await send(server, { headers: { host: 'st.example.test:8443', 'accept': CHROMIUM_ACCEPT, 'accept-language': acceptLanguage } });
        const paragraphs = load(named.body.toString('utf8'))('p').toArray().map(element => collapse(load(element).text()));
        for (const [key, holes] of sentences) {
            const translated = translationFor(dictionary, key);
            assert.ok(translated, `${locale} translates '${key}'`);
            assert.ok(paragraphs.includes(collapse(fill(translated, holes))), `${locale}: ${paragraphs.join(' | ')}`);
        }
        const odd = await send(server, { headers: { host: 'odd"name.test', 'accept': CHROMIUM_ACCEPT, 'accept-language': acceptLanguage } });
        const oddText = collapse(load(odd.body.toString('utf8'))('body').text());
        assert.ok(translationFor(dictionary, unnamed), `${locale} translates the unnamed-host sentence`);
        assert.ok(oddText.includes(collapse(translationFor(dictionary, unnamed))), oddText);
    }
});

test('B6(a) a browser page load gets the HTTPS page in the language of Accept-Language', async t => {
    resetErrors();
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const server = await serve(t, requireHttpsMiddleware);
    const load403 = acceptLanguage => send(server, { headers: { 'host': 'neconyan.test', 'accept': CHROMIUM_ACCEPT, ...(acceptLanguage ? { 'accept-language': acceptLanguage } : {}) } });
    const german = await load403('de-DE');
    assert.equal(german.status, 403);
    assert.equal(german.headers['content-type'], 'text/html; charset=utf-8');
    const $ = load(german.body.toString('utf8'));
    assert.equal($('html').attr('lang'), 'de-de');
    assert.equal(german.headers['content-language'], 'de-de');
    assert.ok(varies(german, 'Accept') && varies(german, 'Accept-Language'));
    assert.equal(german.headers['cache-control'], 'no-store');
    const { translationFor } = await import('../public/scripts/page-locale.js');
    const dictionary = realDictionary('de-de');
    const pick = key => translationFor(dictionary, key) ?? key;
    assert.equal($('title').text(), pick('Connection not secure'));
    assert.equal($('h1').text(), pick('Connection not secure'));
    assert.equal(collapse($('p').text()), pick(HTTPS_SENTENCE));
    for (const english of [await load403('nb-NO'), await load403(undefined)]) {
        assert.equal(english.status, 403);
        const page = load(english.body.toString('utf8'));
        assert.equal(page('html').attr('lang'), 'en');
        assert.equal(page('title').text(), 'Connection not secure');
        assert.equal(collapse(page('p').text()), HTTPS_SENTENCE);
    }
});

test('B6(a2) the HTTPS page shows translated text from a dictionary (fixture values)', async t => {
    resetErrors();
    const { sendHttpsRequired } = await import('../src/error-pages.js');
    const server = await serve(t, (req, res) => sendHttpsRequired(req, res, { localesRoot: fixtureLocales }));
    const response = await send(server, { headers: { 'accept': CHROMIUM_ACCEPT, 'accept-language': 'de-DE' } });
    const $ = load(response.body.toString('utf8'));
    assert.equal(response.status, 403);
    assert.equal($('html').attr('lang'), 'de-de');
    assert.equal($('title').text(), '«de» Verbindung nicht sicher');
    assert.equal($('h1').text(), '«de» Verbindung nicht sicher');
    assert.equal(collapse($('p').text()), '«de» Diese Verbindung ist nicht sicher. Bitte HTTPS in config.yaml einschalten, dann neu laden.');
});

test('B6(b) an API request gets today\'s JSON, whatever the language', async t => {
    resetErrors();
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const server = await serve(t, requireHttpsMiddleware);
    const expected = Buffer.from(JSON.stringify({ error: HTTPS_SENTENCE }));
    const requests = [
        { method: 'GET', path: '/api/ping', headers: { 'accept': CHROMIUM_ACCEPT, 'accept-language': 'de-DE' } },
        { method: 'GET', path: '/', headers: { 'accept': '*/*', 'accept-language': 'de-DE' } },
        { method: 'GET', path: '/', headers: { 'accept': JQUERY_ACCEPT, 'accept-language': 'pt-PT' } },
        { method: 'GET', path: '/', headers: { 'accept-language': 'it-IT' } },
        { method: 'POST', path: '/api/ping', headers: { 'accept-language': 'de-DE' } },
    ];
    const responses = [];
    for (const request of requests) {
        request.headers.host = 'neconyan.test';
        responses.push(await send(server, request));
    }
    for (const [index, response] of responses.entries()) {
        assert.equal(response.status, 403, JSON.stringify(requests[index]));
        assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
        assert.deepEqual(response.body, expected);
    }
    // The one intended difference: the answer now depends on Accept, so caches are told.
    for (const response of responses) assert.ok(varies(response, 'Accept'));
});

test('B6(c) local addresses and a secure proxy pass through', async t => {
    resetErrors();
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const server = await serve(t, requireHttpsMiddleware);
    for (const headers of [{ host: '127.0.0.1' }, { host: 'localhost' }, { host: 'neconyan.test', 'x-forwarded-proto': 'https' }]) {
        const response = await send(server, { headers });
        assert.equal(response.status, 200, JSON.stringify(headers));
        assert.equal(response.body.toString('utf8'), 'passed');
    }
});

test('B6(d) a HEAD page load gets the HTML headers and no body', async t => {
    resetErrors();
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const server = await serve(t, requireHttpsMiddleware);
    const response = await send(server, { method: 'HEAD', headers: { 'host': 'neconyan.test', 'accept': CHROMIUM_ACCEPT, 'accept-language': 'de-DE' } });
    assert.equal(response.status, 403);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['content-language'], 'de-de');
    assert.equal(response.body.length, 0);
});

test('B6(e) the HTTPS page falls back to the shipped page, then to the JSON, and always refuses', async t => {
    resetErrors();
    fs.rmSync(path.join(errorsFolder, 'https-required.html'), { force: true });
    fs.mkdirSync(path.join(errorsFolder, 'https-required.html'));
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const { sendHttpsRequired } = await import('../src/error-pages.js');
    const headers = { 'host': 'neconyan.test', 'accept': CHROMIUM_ACCEPT };
    const server = await serve(t, requireHttpsMiddleware);
    const shipped = await send(server, { headers });
    assert.equal(shipped.status, 403);
    assert.match(shipped.body.toString('utf8'), /<h1>Connection not secure<\/h1>/);

    t.mock.method(console, 'error', () => {});
    const noCopy = await serve(t, (req, res) => sendHttpsRequired(req, res, { shippedRoot: path.join(base, 'no-such-folder') }));
    for (let attempt = 0; attempt < 2; attempt++) {
        const json = await send(noCopy, { headers });
        assert.equal(json.status, 403);
        assert.equal(json.headers['content-type'], 'application/json; charset=utf-8');
        assert.deepEqual(json.body, Buffer.from(JSON.stringify({ error: HTTPS_SENTENCE })));
    }
});

test('B6(f) an administrator\'s HTTPS page is rendered and left as it is', async t => {
    resetErrors();
    const page = fs.readFileSync(path.join(shippedFolder, 'https-required.html'), 'utf8').replace('<h1>', '<h1 class="mine">My own: ');
    fs.writeFileSync(path.join(errorsFolder, 'https-required.html'), page);
    const before = sha256(fs.readFileSync(path.join(errorsFolder, 'https-required.html')));
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const server = await serve(t, requireHttpsMiddleware);
    const response = await send(server, { headers: { 'host': 'neconyan.test', 'accept': CHROMIUM_ACCEPT } });
    assert.equal(response.status, 403);
    assert.match(response.body.toString('utf8'), /<h1 class="mine">My own: Connection not secure<\/h1>/);
    assert.equal(sha256(fs.readFileSync(path.join(errorsFolder, 'https-required.html'))), before);
});

test('B7 a blocked page is one self-contained response', async t => {
    resetErrors();
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    t.mock.method(console, 'warn', () => {});
    const whitelist = await serve(t, await getWhitelistMiddleware());
    const host = await serve(t, hostWhitelistMiddleware);
    const https = await serve(t, requireHttpsMiddleware);
    const pages = [];
    for (const language of ['en-GB', 'de-DE']) {
        const accept = { 'accept': CHROMIUM_ACCEPT, 'accept-language': language };
        pages.push(await send(whitelist, { headers: accept }));
        pages.push(await send(whitelist, { headers: { ...accept, 'x-real-ip': '198.51.100.7' } }));
        pages.push(await send(host, { headers: { ...accept, host: 'blocked.test' } }));
        pages.push(await send(https, { headers: { ...accept, host: 'neconyan.test' } }));
    }
    assert.equal(pages.length, 8);
    const restingCat = fs.readFileSync(path.join(root, 'public', 'img', 'neconyan-pixel-cat-rest.webp'));
    for (const [index, response] of pages.entries()) {
        assert.equal(response.status, 403);
        const body = response.body.toString('utf8');
        for (const forbidden of ['<script', 'url(', '@import', '<iframe', '<object', '<embed']) assert.equal(body.includes(forbidden), false, forbidden);
        assert.deepEqual(body.match(/<link\b[^>]*>/g), ['<link rel="icon" href="data:,">']);
        assert.match(body, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
        const $ = load(body);
        const addresses = $('[src], [href], [srcset]').toArray().flatMap(element => ['src', 'href', 'srcset'].map(name => $(element).attr(name)).filter(Boolean));
        for (const address of addresses) assert.match(address, /^data:/, 'every picture and link is part of the page');
        // Every blocked page carries its own style and picture, because nothing else loads for a refused visitor.
        assert.equal($('style').length, 1);
        assert.equal($('main').length, 1);
        assert.equal(collapse($('main > footer').text()), 'Neconyan');
        if (index % 4 === 3) {
            // The HTTPS page flips the still cat with CSS alone, so reduced motion stops it completely.
            assert.equal($('img.flip').length, 1);
            const match = /^data:image\/webp;base64,([A-Za-z0-9+/]+=*)$/.exec($('img.flip').attr('src'));
            assert.ok(match);
            assert.ok(Buffer.from(match[1], 'base64').equals(restingCat), 'the embedded cat is the still one, byte for byte');
            assert.ok(response.body.length < 30 * 1024, `the HTTPS page stays small (${response.body.length} bytes)`);
            assert.match($('style').text(), /@media \(prefers-reduced-motion: reduce\) \{\s*\.flip \{ animation: none; \}/);
        } else {
            assert.equal($('img.cat').length, 1);
            assert.match($('img.cat').attr('src'), /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/);
        }
    }
});

test('B7(b) the 404, session-expired and unauthorized pages show the still cat under reduced motion and the backflipping one otherwise', () => {
    for (const name of ['url-not-found.html', 'invalid-csrf.html', 'unauthorized.html']) {
        const $ = load(fs.readFileSync(path.join(shippedFolder, name), 'utf8'));
        const picture = $('main > .stage > picture');
        assert.equal(picture.length, 1, name);
        assert.deepEqual(picture.children().toArray().map(element => element.tagName), ['source', 'img'], name);
        assert.equal(picture.children('source').attr('media'), '(prefers-reduced-motion: reduce)', name);
        assert.equal(picture.children('source').attr('srcset'), '/img/neconyan-pixel-cat-rest.webp', name);
        assert.equal(picture.children('img.flip').attr('src'), '/img/neconyan-pixel-cat.webp', name);
        assert.match($('style').text(), /\.stage source \{ display: none; \}/, `${name}: the empty source takes no grid row`);
    }
    assert.ok(fs.existsSync(path.join(root, 'public', 'img', 'neconyan-pixel-cat-rest.webp')));
});

test('B7(c) an install still holding the 1.3.3 session-expired page is moved to the still-cat page and serves it', async t => {
    const { syncErrorPages, readErrorPage } = await import('../src/error-pages.js');
    const install = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-blocked-pages-csrf-'));
    t.after(() => fs.rmSync(install, { recursive: true, force: true }));
    const errors = path.join(install, '_errors');
    fs.mkdirSync(errors, { recursive: true });
    fs.writeFileSync(path.join(errors, 'invalid-csrf.html'), fixture('invalid-csrf', '56ea4ecd4c'));
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    syncErrorPages({ dataRoot: install, shippedRoot: shippedFolder, publicErrorRoot: path.join(install, 'public', 'error'), log });
    const served = readErrorPage('invalid-csrf.html', { dataRoot: install, shippedRoot: shippedFolder });
    assert.equal(served, fs.readFileSync(path.join(shippedFolder, 'invalid-csrf.html'), 'utf8'));
    assert.equal(load(served)('main > .stage > picture > source').attr('srcset'), '/img/neconyan-pixel-cat-rest.webp');
});

test('B7(d) an install holding the staging 404 page, whose empty source pushed the cat down, is moved to the current page', async t => {
    const { syncErrorPages, readNotFoundPage } = await import('../src/error-pages.js');
    const install = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-blocked-pages-404-'));
    t.after(() => fs.rmSync(install, { recursive: true, force: true }));
    const errors = path.join(install, '_errors');
    fs.mkdirSync(errors, { recursive: true });
    fs.writeFileSync(path.join(errors, 'url-not-found.html'), fixture('url-not-found', '01c707cdf4'));
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    const publicErrorRoot = path.join(install, 'public', 'error');
    syncErrorPages({ dataRoot: install, shippedRoot: shippedFolder, publicErrorRoot, log });
    const served = readNotFoundPage({ dataRoot: install, shippedRoot: shippedFolder, publicErrorRoot });
    assert.equal(served, fs.readFileSync(path.join(shippedFolder, 'url-not-found.html'), 'utf8'));
    assert.match(served, /\.stage source \{ display: none; \}/);
});

test('B8 when no copy of a page can be read the answer is a plain 403', async t => {
    const { sendBlockedPage } = await import('../src/error-pages.js');
    const emptyData = path.join(base, 'data-without-errors');
    fs.mkdirSync(emptyData, { recursive: true });
    const error = t.mock.method(console, 'error', () => {});
    const options = { dataRoot: emptyData, shippedRoot: path.join(base, 'no-such-shipped-folder') };
    const server = await serve(t, (req, res) => sendBlockedPage(req, res, req.path === '/host' ? 'host-not-allowed.html' : 'forbidden-by-whitelist.html', {}, options));
    for (const requestPath of ['/', '/', '/host', '/host']) {
        const response = await send(server, { path: requestPath, headers: { accept: CHROMIUM_ACCEPT } });
        assert.equal(response.status, 403);
        assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8');
        assert.equal(response.body.toString('utf8'), 'Forbidden');
    }
    const reports = error.mock.calls.map(call => String(call.arguments[0])).filter(line => line.startsWith('No copy of the error page'));
    assert.equal(reports.length, 2, 'one line for each page, however many requests');
});

test('C8-B9 the whitelist, host and HTTPS pages choose their language from Accept-Language as browsers send it', async t => {
    resetErrors();
    const { default: getWhitelistMiddleware } = await import('../src/middleware/whitelist.js');
    const { default: hostWhitelistMiddleware } = await import('../src/middleware/hostWhitelist.js');
    const { default: requireHttpsMiddleware } = await import('../src/middleware/requireHttps.js');
    const { translationFor } = await import('../public/scripts/page-locale.js');
    t.mock.method(console, 'warn', () => {});
    const pages = [
        ['whitelist page', await serve(t, await getWhitelistMiddleware()), {}, 'Forbidden'],
        ['host page', await serve(t, hostWhitelistMiddleware), { host: 'blocked.test' }, 'Forbidden'],
        ['HTTPS page', await serve(t, requireHttpsMiddleware), { host: 'neconyan.test' }, 'Connection not secure'],
    ];
    const rows = [
        // The measured header of Chromium and Edge with plain German at the top of the Languages settings.
        ['de,en-US;q=0.9,en;q=0.8', 'de-de'],
        ['it', 'it-it'],
        ['pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7', 'pt-br'],
        ['pt-PT', 'pt-br'],
        ['fr-CH', 'fr-fr'],
        ['en-US,en;q=0.9,de;q=0.8', 'en'],
        ['nb-NO,nb;q=0.9,en;q=0.8', 'en'],
    ];
    for (const [name, server, extraHeaders, key] of pages) {
        for (const [acceptLanguage, locale] of rows) {
            const response = await send(server, { headers: { 'accept': CHROMIUM_ACCEPT, 'accept-language': acceptLanguage, ...extraHeaders } });
            const message = `${name} with Accept-Language ${acceptLanguage}`;
            assert.equal(response.status, 403, message);
            const $ = load(response.body.toString('utf8'));
            assert.equal($('html').attr('lang'), locale, message);
            assert.equal(response.headers['content-language'], locale, message);
            const expectedTitle = locale === 'en' ? key : translationFor(realDictionary(locale), key) ?? key;
            if (locale === 'pt-br') assert.notEqual(expectedTitle, key, message);
            assert.equal($('title').text(), expectedTitle, message);
            assert.equal($('h1').text(), expectedTitle, message);
        }
    }
});

/* global globalThis */
