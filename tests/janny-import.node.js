import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const {
    JANNY_CLOUDFLARE_ERROR_CODE,
    isJannyCloudflareBlock,
    isJannyImportHost,
} = await import('../src/endpoints/content-manager.js');
const {
    JANNY_BRIDGE_URL,
    canonicalJannyCharacterUrl,
    fetchJannyCardThroughBrowser,
    jannyBridgeGuidance,
} = await import('../public/scripts/janny-import.js');

const ID = 'd9e73da5-e776-4a89-8863-fb1a4b4bbf4d';

test('server recognises JannyAI and JanitorAI import hosts', () => {
    assert.equal(isJannyImportHost('jannyai.com'), true);
    assert.equal(isJannyImportHost('www.jannyai.com'), true);
    assert.equal(isJannyImportHost('janitorai.com'), true);
    assert.equal(isJannyImportHost('jani.com'), true);
    assert.equal(isJannyImportHost('jani.com.example.org'), false);
    assert.equal(isJannyImportHost('notjannyai.com'), false);
    assert.equal(isJannyImportHost('chub.ai'), false);
    assert.equal(JANNY_CLOUDFLARE_ERROR_CODE, 'janny_cloudflare_blocked');
});

test('server tells a Cloudflare challenge apart from other Janny failures', () => {
    const challenge = '<!DOCTYPE html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate"></script>';
    assert.equal(isJannyCloudflareBlock(403, challenge), true);
    assert.equal(isJannyCloudflareBlock(503, 'Attention Required! | Cloudflare'), true);
    assert.equal(isJannyCloudflareBlock(404, challenge), false);
    assert.equal(isJannyCloudflareBlock(403, '{"error":"forbidden"}'), false);
});

test('client canonicalises Janny links and UUIDs for the browser import', () => {
    const canonical = `https://jannyai.com/characters/${ID}`;
    assert.equal(canonicalJannyCharacterUrl(`https://jannyai.com/characters/${ID}_character-miguel-o-hara`), canonical);
    assert.equal(canonicalJannyCharacterUrl(`https://www.janitorai.com/characters/${ID.toUpperCase()}?ref=x#top`), canonical);
    assert.equal(canonicalJannyCharacterUrl(`https://jani.com/characters/${ID}_character-miguel?ref=x`), `https://jani.com/characters/${ID}`);
    assert.equal(canonicalJannyCharacterUrl(`https://jani.com.example.org/characters/${ID}`), null);
    assert.equal(canonicalJannyCharacterUrl(`  ${ID}_character-miguel  `), canonical);
    assert.equal(canonicalJannyCharacterUrl(ID), null);
    assert.equal(canonicalJannyCharacterUrl(`https://chub.ai/characters/${ID}`), null);
    assert.equal(canonicalJannyCharacterUrl(`https://jannyai.com/creators/${ID}`), null);
    assert.equal(canonicalJannyCharacterUrl(''), null);
});

test('the browser accepts the backup character domain but not lookalike hosts', async () => {
    const { parseJannyUrl } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    assert.deepEqual(parseJannyUrl(`https://jani.com/characters/${ID}_character-miguel`), { id: ID, url: `https://jani.com/characters/${ID}` });
    for (const host of ['jani.com.example.org', 'notjani.com', 'jani.com:444', 'jani.com@example.org']) {
        assert.equal(parseJannyUrl(`https://${host}/characters/${ID}`), null);
    }
});

test('public imports use the backup when the primary card response is unusable', async () => {
    const { createJannyBrowser } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const requests = [];
    let currentUrl = 'about:blank';
    const page = {
        url: () => currentUrl,
        goto: async (url) => { currentUrl = url; },
        evaluate: async (_fn, args) => {
            assert.equal(args.origin, new URL(currentUrl).origin);
            requests.push(args.target);
            const body = args.origin === 'https://janitorai.com' ? {} : { id: ID, name: 'Mira', showdefinition: true, personality: 'Friendly' };
            return { status: 200, body: JSON.stringify(body) };
        },
    };
    const browser = createJannyBrowser({
        profileDir: '/tmp/opencode/janny-test-profile',
        launchContext: async () => ({ pages: () => [page], close: async () => {} }),
    });
    try {
        const result = await browser.fetchCard(`https://janitorai.com/characters/${ID}`);
        assert.equal(result.card.data.name, 'Mira');
        assert.deepEqual(requests, [`https://janitorai.com/hampter/characters/${ID}`, `https://jani.com/hampter/characters/${ID}`]);
    } finally {
        await browser.close();
    }
});

test('client guidance points at the server browser login for a logged-out bridge', () => {
    const blocked = jannyBridgeGuidance('janny_login_required');
    assert.equal(blocked.title, 'JannyAI login needed on the server');
    assert.match(blocked.message, /Open JannyAI login window/);
    assert.match(blocked.message, /your own browser does not count/);
    assert.match(jannyBridgeGuidance('janny_admin_required').message, /administrator/);
    assert.match(jannyBridgeGuidance('janny_browser_unavailable').message, /download the card PNG/i);
});

test('client guidance names the real failure instead of always blaming Cloudflare', () => {
    const failed = jannyBridgeGuidance('janny_browser_request_failed');
    assert.equal(failed.title, 'JannyAI browser did not answer');
    assert.match(failed.message, /Refresh status/);

    assert.equal(jannyBridgeGuidance('janny_private_card_unsupported').title, 'JannyAI card definition is hidden');
    assert.equal(jannyBridgeGuidance('janny_private_capture_failed').title, 'JannyAI hidden card not captured');
    assert.equal(jannyBridgeGuidance('source_down').title, 'JannyAI is not responding');
    assert.equal(jannyBridgeGuidance('bad_import_url').title, 'JannyAI link not recognised');
    assert.equal(jannyBridgeGuidance('bad_import_url').message, 'Use a character link like https://jannyai.com/characters/<id> or https://janitorai.com/characters/<id>, without anything after a ? or #.');
    assert.equal(jannyBridgeGuidance('janny_bridge_unreachable').title, 'JannyAI import could not reach the server');

    const limited = jannyBridgeGuidance('rate_limited', 42);
    assert.equal(limited.title, 'JannyAI import rate limited');
    assert.match(limited.message, /in 42 seconds/);
    assert.match(jannyBridgeGuidance('source_busy', 1).message, /in 1 second\./);
    assert.match(jannyBridgeGuidance('source_busy').message, /in a moment/);

    const unknown = jannyBridgeGuidance('http_500');
    assert.equal(unknown.title, 'JannyAI import failed');
    assert.match(unknown.message, /\(http_500\)/);
    assert.match(unknown.message, /Extensions > BotSearcher/);
    for (const code of ['janny_browser_request_failed', 'rate_limited', 'source_busy', 'http_500']) {
        assert.notEqual(jannyBridgeGuidance(code).title, 'JannyAI import needs a Cloudflare check', code);
    }
});

test('client guidance is whole in the language of the page', () => {
    // Every caption is wrapped, so a sentence that skipped the translation would show without brackets.
    const i18n = {
        getCurrentLocale: () => 'de-de',
        translate: (text, key) => ({
            'scoped.janny.retry_moment': 'gleich',
            'scoped.count.janny_retry_one': 'in ${0} Sekunde',
            'scoped.count.janny_retry_other': 'in ${0} Sekunden',
        })[key] ?? (text ? `[${text}]` : ''),
    };
    assert.equal(jannyBridgeGuidance('rate_limited', 1, i18n).message, '[Too many JannyAI imports in a short time. Try again in 1 Sekunde.]');
    assert.equal(jannyBridgeGuidance('rate_limited', 4.2, i18n).message, '[Too many JannyAI imports in a short time. Try again in 5 Sekunden.]');
    assert.equal(jannyBridgeGuidance('source_busy', undefined, i18n).message, '[The JannyAI browser is still working on another request. Try again gleich.]');
    const login = jannyBridgeGuidance('janny_login_required', undefined, i18n);
    assert.equal(login.title, '[JannyAI login needed on the server]');
    assert.match(login.message, /^\[The Neconyan server's JannyAI browser is logged out .*\. \[Logging in .* server\.\] \[JannyAI sits behind .* import the file\.\]\]$/);
    assert.match(jannyBridgeGuidance('', undefined, i18n).message, /failed \(\[unknown error\]\)\. \[Open BotSearcher /);
    assert.match(jannyBridgeGuidance('http_500', undefined, i18n).message, /failed \(http_500\)\. /);
    // The addresses stay as they are, and a translation may put them in another order.
    assert.equal(jannyBridgeGuidance('bad_import_url', undefined, { translate: text => text.startsWith('Use a character link') ? '${1} / ${0}' : text }).message,
        'https://janitorai.com/characters/<id> / https://jannyai.com/characters/<id>');
    for (const code of ['janny_browser_request_failed', 'janny_private_card_unsupported', 'janny_private_capture_failed', 'janny_proxy_disabled',
        'source_down', 'bad_import_url', 'janny_bridge_unreachable', 'janny_admin_required', 'janny_browser_unavailable', 'janny_restore_failed', 'janny_card_unavailable']) {
        const { title, message } = jannyBridgeGuidance(code, undefined, i18n);
        assert.match(title, /^\[.+\]$/, code);
        assert.match(message, /^\[.+\]$/, code);
    }
});

test('BotSearcher explains card-specific bridge failures instead of blaming Cloudflare', async () => {
    const { JANNY_CARD_ERRORS, intakeErrorMessage } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/client/copy.js');
    assert.ok(JANNY_CARD_ERRORS.includes('janny_private_capture_failed'));
    for (const code of JANNY_CARD_ERRORS) {
        const message = intakeErrorMessage(Object.assign(new Error(code), { code }), 'jannyai');
        assert.doesNotMatch(message, /Cloudflare/, code);
        assert.notEqual(message, 'The card could not be inspected.', code);
    }
    assert.match(intakeErrorMessage(new Error('janny_private_capture_failed'), 'jannyai'), /hides its definition/);
    assert.match(intakeErrorMessage(new Error('native_download_failed'), 'jannyai'), /Cloudflare/);
});

test('server refuses a No Proxy hidden card before changing JanitorAI settings', async () => {
    const { assertCardCapturable, JannyBrowserError } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    assert.throws(() => assertCardCapturable({ showdefinition: false, allow_proxy: false }), (error) => {
        assert.ok(error instanceof JannyBrowserError);
        assert.equal(error.code, 'janny_proxy_disabled');
        assert.equal(error.status, 422);
        return true;
    });
    assert.doesNotThrow(() => assertCardCapturable({ showdefinition: false, allow_proxy: true }));
    assert.doesNotThrow(() => assertCardCapturable({ showdefinition: false }));
    assert.doesNotThrow(() => assertCardCapturable(null));

    const { createJannyBrowser } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    async function importWith(meta) {
        const requests = [];
        const page = {
            url: () => 'https://janitorai.com/',
            goto: async () => {},
            setDefaultTimeout: () => {},
            close: async () => {},
            context: () => ({ on: () => {}, off: () => {} }),
            evaluate: async (_fn, arg) => {
                if (typeof arg?.target !== 'string') {
                    return null;
                }
                requests.push(`${arg.request?.method ?? 'GET'} ${new URL(arg.target).pathname}`);
                const body = arg.target.includes('/hampter/characters/') ? { character: meta } : {};
                return { status: 200, body: JSON.stringify(body) };
            },
        };
        const browser = createJannyBrowser({
            profileDir: '/tmp/opencode/janny-test-profile',
            launchContext: async () => ({ pages: () => [page], newPage: async () => page, on: () => {}, close: async () => {} }),
        });
        const error = await browser.fetchCard(`https://jannyai.com/characters/${ID}`).catch((caught) => caught);
        return { error, requests };
    }

    const blocked = await importWith({ id: ID, name: 'Nick', showdefinition: false, allow_proxy: false });
    assert.equal(blocked.error?.code, 'janny_proxy_disabled');
    assert.deepEqual(blocked.requests, [`GET /hampter/characters/${ID}`]);

    const allowed = await importWith({ id: ID, name: 'Nick', showdefinition: false, allow_proxy: true });
    assert.notEqual(allowed.error?.code, 'janny_proxy_disabled');
    assert.ok(allowed.requests.length > 1, 'a proxy-friendly hidden card still attempts the capture');

    const guidance = jannyBridgeGuidance('janny_proxy_disabled');
    assert.equal(guidance.title, 'JannyAI card blocks proxies');
    assert.doesNotMatch(guidance.message, /Cloudflare/);
});

test('client fetches the card through the BotSearcher browser import', async () => {
    const calls = [];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const ok = await fetchJannyCardThroughBrowser(`https://jannyai.com/characters/${ID}`, { 'X-CSRF-Token': 't' }, async (url, init) => {
        calls.push({ url, init });
        return new Response(png, { status: 200, headers: { 'X-SBBS-Card-Kind': 'png' } });
    });
    assert.equal(calls[0].url, JANNY_BRIDGE_URL);
    assert.deepEqual(JSON.parse(calls[0].init.body), { source: 'jannyai', url: `https://jannyai.com/characters/${ID}` });
    assert.equal(calls[0].init.headers['X-CSRF-Token'], 't');
    assert.equal(ok.file.name, `${ID}.png`);
    assert.equal(ok.file.type, 'image/png');

    const blocked = await fetchJannyCardThroughBrowser(`https://jannyai.com/characters/${ID}`, {}, async () => Response.json({ error: 'janny_login_required' }, { status: 401 }));
    assert.deepEqual(blocked, { error: 'janny_login_required' });

    const limited = await fetchJannyCardThroughBrowser(`https://jannyai.com/characters/${ID}`, {}, async () => Response.json({ error: 'rate_limited', retryAfter: 30 }, { status: 429 }));
    assert.deepEqual(limited, { error: 'rate_limited', retryAfter: 30 });

    const missing = await fetchJannyCardThroughBrowser(`https://jannyai.com/characters/${ID}`, {}, async () => new Response('Not Found', { status: 404 }));
    assert.deepEqual(missing, { error: 'http_404' });

    const offline = await fetchJannyCardThroughBrowser(`https://jannyai.com/characters/${ID}`, {}, async () => { throw new TypeError('offline'); });
    assert.deepEqual(offline, { error: 'janny_bridge_unreachable' });
});

test('server logs why a JannyAI link import failed', async () => {
    const { logJannyUrlCardFailure } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/router.js');
    const { JannyBrowserError } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const lines = [];
    const original = console.warn;
    console.warn = (...args) => lines.push(args.join(' '));
    try {
        const error = new JannyBrowserError('janny_browser_request_failed', 502, 'page.evaluate: Target page,\n  context or browser has been closed');
        logJannyUrlCardFailure(error.code, error.detail, ID);
        logJannyUrlCardFailure('bad_import_url');
        logJannyUrlCardFailure('janny_login_required', 'x'.repeat(500), ID);
    } finally {
        console.warn = original;
    }
    assert.equal(lines[0], `[BotSearcher] JannyAI link import failed for ${ID}: janny_browser_request_failed (page.evaluate: Target page, context or browser has been closed)`);
    assert.equal(lines[1], '[BotSearcher] JannyAI link import failed: bad_import_url');
    assert.equal(lines[2], `[BotSearcher] JannyAI link import failed for ${ID}: janny_login_required (${'x'.repeat(300)})`);
});

test('server puts {{user}} back where JanitorAI wrote the importer persona name', async () => {
    const { buildPrivateCard, restoreUserMacro } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const payload = {
        messages: [
            {
                role: 'system',
                content: [
                    '<Mira\'s Persona>Mira is Kris\'s childhood friend. She calls Kris \'Krissy\'. Not Kristopher, not Kris_2.</Mira\'s Persona>',
                    '<UserPersona>Kris is a tall librarian.</UserPersona>',
                    '<Scenario>Kris returns home.<UserPersona>Kris is a tall librarian.</UserPersona></Scenario>',
                    '<Example>Kris: Hello\nMira: Welcome back, Kris.</Example>',
                ].join('\n'),
            },
            { role: 'assistant', content: 'Oh, Kris! You came.' },
            { role: 'user', content: 'Kris: .' },
        ],
    };

    const card = buildPrivateCard(payload, { name: 'Mira', showdefinition: false });
    assert.equal(card.data.description, 'Mira is {{user}}\'s childhood friend. She calls {{user}} \'Krissy\'. Not Kristopher, not Kris_2.');
    assert.equal(card.data.scenario, '{{user}} returns home.');
    assert.equal(card.data.mes_example, '{{user}}: Hello\nMira: Welcome back, {{user}}.');
    assert.equal(card.data.first_mes, 'Oh, {{user}}! You came.');

    const publicFields = buildPrivateCard(payload, {
        name: 'Mira',
        scenario: 'Kris is the name of a ship in this story.',
        example_dialogs: '{{user}}: Hi',
        first_message: 'Hello, {{user}}. Kris the ship is here.',
    });
    assert.equal(publicFields.data.scenario, 'Kris is the name of a ship in this story.');
    assert.equal(publicFields.data.mes_example, '{{user}}: Hi');
    assert.equal(publicFields.data.first_mes, 'Hello, {{user}}. Kris the ship is here.');

    const fromChat = buildPrivateCard({
        messages: [{ role: 'system', content: '<Mira\'s Persona>Mira adores Élodie and Élodie\'s cat.</Mira\'s Persona>' }],
    }, { name: 'Mira' }, { personaNames: ['Élodie'] });
    assert.equal(fromChat.data.description, 'Mira adores {{user}} and {{user}}\'s cat.');

    assert.equal(restoreUserMacro('Mira meets Mira.', ['Mira'], 'Mira'), 'Mira meets Mira.');
    assert.equal(restoreUserMacro('You see You.', ['You'], 'Mira'), 'You see You.');
    assert.equal(restoreUserMacro('A met B.', ['A'], 'Mira'), 'A met B.');
    assert.equal(restoreUserMacro('Kris and Kris Lee.', ['Kris', 'Kris Lee'], 'Mira'), '{{user}} and {{user}}.');
    assert.equal(restoreUserMacro('Price is $5 (a.b).', ['$5 (a.b)'], 'Mira'), 'Price is {{user}}.');
    assert.equal(restoreUserMacro('Nobody here.', [], 'Mira'), 'Nobody here.');
});

test('extractGreetings keeps JanitorAI greeting slots in place and never repeats the first one', async () => {
    const { extractGreetings } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');

    // A hidden definition empties the first slot. The later intros stay where they were.
    assert.deepEqual(extractGreetings({ first_messages: [null, 'Second intro.', 'Third intro.'] }), {
        first: '',
        alternates: ['Second intro.', 'Third intro.'],
        missingFirstSlot: true,
    });
    assert.deepEqual(extractGreetings({ first_messages: [null] }), { first: '', alternates: [], missingFirstSlot: true });
    assert.deepEqual(extractGreetings({ alternate_greetings: ['Second intro.'] }), {
        first: '',
        alternates: ['Second intro.'],
        missingFirstSlot: true,
    });

    // The legacy first_message repeats the first slot, so it only fills an empty slot and never joins the alternates.
    assert.deepEqual(extractGreetings({ first_message: 'First intro.', first_messages: [null, 'Second intro.'] }), {
        first: 'First intro.',
        alternates: ['Second intro.'],
        missingFirstSlot: false,
    });
    assert.deepEqual(extractGreetings({
        first_message: 'First intro.  \r\n',
        first_messages: ['First intro.', 'Second intro.'],
        alternate_greetings: ['Third intro.'],
    }), {
        first: 'First intro.',
        alternates: ['Second intro.', 'Third intro.'],
        missingFirstSlot: false,
    });

    // A card without greeting slots keeps its legacy greeting, and one without any greeting stays empty.
    assert.deepEqual(extractGreetings({ first_message: '  First intro.  ' }), { first: 'First intro.', alternates: [], missingFirstSlot: false });
    assert.deepEqual(extractGreetings({ first_messages: [] }), { first: '', alternates: [], missingFirstSlot: false });
    assert.deepEqual(extractGreetings(null), { first: '', alternates: [], missingFirstSlot: false });

    // Empty and non-text entries are dropped. A repeat with other line endings or trailing spaces is not a new greeting.
    assert.deepEqual(extractGreetings({
        first_messages: ['First intro.', '', null, 7, { text: 'not text' }, 'Second intro.'],
        alternate_greetings: ['Second intro.\r\n  ', 'First line.  \nSecond line.', '   ', 'First line.\r\nSecond line.  '],
    }), {
        first: 'First intro.',
        alternates: ['Second intro.', 'First line.  \nSecond line.'],
        missingFirstSlot: false,
    });
});

test('server keeps the first greeting of a JanitorAI card that hides its definition', async () => {
    const { buildPrivateCard } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const captureWith = (...history) => ({
        messages: [
            { role: 'system', content: '<Mira\'s Persona>Mira is Kris\'s childhood friend.</Mira\'s Persona>' },
            ...history,
            { role: 'user', content: 'Kris: .' },
        ],
    });
    const hidden = {
        id: ID,
        name: 'Mira',
        showdefinition: false,
        first_messages: [null, 'Second intro for {{user}}.', 'Third intro.'],
    };

    // JanitorAI opens the capture chat with the first greeting, which the hidden card's own listing leaves out.
    const fromChat = buildPrivateCard(captureWith(), hidden, { personaNames: ['Kris'], chatGreeting: '  First intro for Kris.  ' });
    assert.equal(fromChat.data.first_mes, 'First intro for {{user}}.');
    assert.deepEqual(fromChat.data.alternate_greetings, ['Second intro for {{user}}.', 'Third intro.']);
    assert.equal(fromChat.data.description, 'Mira is {{user}}\'s childhood friend.');

    // Without it, the greeting in the captured prompt is used, whatever shape its content has.
    assert.equal(buildPrivateCard(captureWith({ role: 'assistant', content: 'First intro for Kris.' }), hidden).data.first_mes, 'First intro for {{user}}.');
    assert.equal(buildPrivateCard(captureWith({
        role: 'assistant',
        content: [{ type: 'text', text: 'First intro ' }, { type: 'text', text: 'for Kris.' }],
    }), hidden).data.first_mes, 'First intro for {{user}}.');
    assert.equal(buildPrivateCard(captureWith(
        { role: 'assistant', content: '  ' },
        { role: 'assistant', content: 'First intro for Kris.' },
    ), hidden).data.first_mes, 'First intro for {{user}}.');

    // The greeting from the chat comes before the one from the prompt.
    assert.equal(buildPrivateCard(captureWith({ role: 'assistant', content: 'From the prompt.' }), hidden, { chatGreeting: 'From the chat.' }).data.first_mes, 'From the chat.');

    // A greeting JanitorAI did list is kept as written, macros included.
    const listed = buildPrivateCard(captureWith(), { ...hidden, first_messages: ['First intro for {{user}}.', 'Second intro.'] }, { chatGreeting: 'First intro for Kris.' });
    assert.equal(listed.data.first_mes, 'First intro for {{user}}.');
    assert.deepEqual(listed.data.alternate_greetings, ['Second intro.']);
});

test('server refuses a hidden JanitorAI card whose first greeting is missing everywhere', async () => {
    const { buildPrivateCard, JannyBrowserError } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const payload = {
        messages: [
            { role: 'system', content: '<Mira\'s Persona>Mira is Kris\'s childhood friend.</Mira\'s Persona>' },
            { role: 'user', content: 'Kris: .' },
        ],
    };
    const refused = (meta, options) => {
        assert.throws(() => buildPrivateCard(payload, meta, options), (error) => {
            assert.ok(error instanceof JannyBrowserError);
            assert.equal(error.code, 'janny_private_capture_failed');
            assert.equal(error.status, 502);
            return true;
        });
    };

    // Shipping these would quietly open the card on the second intro.
    refused({ name: 'Mira', showdefinition: false, first_messages: [null, 'Second intro.'] });
    refused({ name: 'Mira', showdefinition: false, first_messages: [null] });
    refused({ name: 'Mira', showdefinition: false, alternate_greetings: ['Second intro.'] });
    refused({ name: 'Mira', showdefinition: false, first_messages: [null, 'Second intro.'] }, { chatGreeting: '   ' });
    refused({ name: 'Mira', showdefinition: false, first_messages: [null, 'Second intro.'] }, { chatGreeting: null });

    // A card that lists no greeting at all is not a hidden one, and a listed first greeting needs nothing recovered.
    assert.equal(buildPrivateCard(payload, { name: 'Mira' }).data.first_mes, '');
    const legacy = buildPrivateCard(payload, { name: 'Mira', first_message: 'First intro.', first_messages: [null, 'Second intro.'] });
    assert.equal(legacy.data.first_mes, 'First intro.');
    assert.deepEqual(legacy.data.alternate_greetings, ['Second intro.']);
});

test('a recovered first greeting never comes back as an alternate', async () => {
    const { buildPrivateCard } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const payload = {
        messages: [
            { role: 'system', content: '<Mira\'s Persona>Mira is Kris\'s childhood friend.</Mira\'s Persona>' },
            { role: 'assistant', content: 'First intro for Kris.' },
            { role: 'user', content: 'Kris: .' },
        ],
    };

    // The legacy first_message repeats the first slot with other trailing formatting.
    const twice = buildPrivateCard(payload, {
        name: 'Mira',
        showdefinition: false,
        first_message: 'First intro.\n\n',
        first_messages: ['First intro.', 'Second intro.'],
    });
    assert.equal(twice.data.first_mes, 'First intro.');
    assert.deepEqual(twice.data.alternate_greetings, ['Second intro.']);

    // The empty first slot is recovered from the prompt. Alternates that repeat the recovered greeting are left out.
    const recovered = buildPrivateCard(payload, {
        name: 'Mira',
        showdefinition: false,
        first_messages: [null, 'Second intro for {{user}}.', 'First intro for {{user}}.\r\n'],
        alternate_greetings: ['Second intro for {{user}}.  '],
    });
    assert.equal(recovered.data.first_mes, 'First intro for {{user}}.');
    assert.deepEqual(recovered.data.alternate_greetings, ['Second intro for {{user}}.']);
});

test('public JanitorAI cards keep their greeting slots and skip the repeated first one', async () => {
    const { buildPublicCard } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const publicCard = { name: 'Mira', showdefinition: true, personality: 'Friendly' };

    // An empty first slot is not filled with the second intro.
    const empty = buildPublicCard({ ...publicCard, first_messages: [null, 'Second intro.'] });
    assert.equal(empty.data.first_mes, '');
    assert.deepEqual(empty.data.alternate_greetings, ['Second intro.']);

    // The legacy first_message fills it.
    const rescued = buildPublicCard({ ...publicCard, first_message: 'First intro.', first_messages: [null, 'Second intro.'] });
    assert.equal(rescued.data.first_mes, 'First intro.');
    assert.deepEqual(rescued.data.alternate_greetings, ['Second intro.']);

    // and never repeats a first slot that is already there.
    const listed = buildPublicCard({
        ...publicCard,
        first_message: 'First intro.\n',
        first_messages: ['First intro.', 'Second intro.'],
        alternate_greetings: ['Third intro.'],
    });
    assert.equal(listed.data.first_mes, 'First intro.');
    assert.deepEqual(listed.data.alternate_greetings, ['Second intro.', 'Third intro.']);
});

test('server reads the opening greeting out of a newest-first JanitorAI chat', async () => {
    const { chatFirstMessage } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const at = (second) => new Date(Date.UTC(2026, 11, 10, 10, 0, second)).toISOString();

    // The probe and the reply to it are newer than the greeting the chat opened with.
    assert.equal(chatFirstMessage({
        personas: [{ name: 'Kris' }],
        chatMessages: [
            { id: 3, is_bot: false, is_main: false, message: '.', created_at: at(3) },
            { id: 2, is_bot: true, is_main: false, message: 'Mira looks up.', created_at: at(2) },
            { id: 1, is_bot: true, is_main: true, message: '  First intro for Kris.  ', created_at: at(1) },
        ],
    }), 'First intro for Kris.');

    // The message marked as the chat's main one wins, wherever it is listed and whatever its number.
    assert.equal(chatFirstMessage({
        chatMessages: [
            { id: 1, is_bot: true, message: 'An older reply.' },
            { id: 5, is_bot: true, is_main: true, message: 'The greeting.' },
        ],
    }), 'The greeting.');

    // Without that marker the smallest number is the oldest message, numbers as text included.
    assert.equal(chatFirstMessage({
        chatMessages: [
            { id: '10', is_bot: true, message: 'Listed first but newer.' },
            { id: 2, is_bot: true, message: 'The greeting.' },
            { id: 'abc', is_bot: true, message: 'No usable number.' },
        ],
    }), 'The greeting.');

    // Between equal numbers the entry listed last counts as the older one.
    assert.equal(chatFirstMessage({
        chatMessages: [
            { id: 7, is_bot: true, message: 'Listed first.' },
            { id: 7, is_bot: true, message: 'The greeting.' },
        ],
    }), 'The greeting.');

    // Without numbers the earliest time wins, and a time that does not parse never does.
    assert.equal(chatFirstMessage({
        chatMessages: [
            { is_bot: true, message: 'Later.', created_at: at(9) },
            { is_bot: true, message: 'No usable time.', created_at: 'yesterday' },
            { is_bot: true, message: 'The greeting.', createdAt: at(1) },
        ],
    }), 'The greeting.');

    // Without either, the entry listed last is the oldest.
    assert.equal(chatFirstMessage({
        chatMessages: [{ is_bot: true, message: 'Later.' }, { is_bot: true, message: 'The greeting.' }],
    }), 'The greeting.');

    // A chat without a bot greeting has none to give.
    assert.equal(chatFirstMessage(null), '');
    assert.equal(chatFirstMessage({}), '');
    assert.equal(chatFirstMessage({ chatMessages: [] }), '');
    assert.equal(chatFirstMessage({
        chatMessages: [
            { id: 1, is_bot: false, is_main: true, message: 'Kris wrote this.' },
            { id: 2, is_bot: true, message: '   ' },
        ],
    }), '');
});

test('server imports a hidden JanitorAI card with the greeting its chat opened with', async () => {
    const { createJannyBrowser, JannyBrowserError } = await import('../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js');
    const meta = {
        id: ID,
        name: 'Mira',
        showdefinition: false,
        allow_proxy: true,
        first_messages: [null, 'Second intro for {{user}}.'],
    };
    // JanitorAI lists chat messages newest first, so the greeting it opened the chat with is the oldest.
    const chat = {
        personas: [{ name: 'Kris' }],
        chatMessages: [
            { id: 3, is_bot: false, is_main: false, message: '.', created_at: '2026-12-10T10:00:03.000Z' },
            { id: 1, is_bot: true, is_main: true, message: 'First intro for Kris.', created_at: '2026-12-10T10:00:01.000Z' },
        ],
    };
    // The captured prompt carries the definition but no greeting.
    const prompt = {
        messages: [
            { role: 'system', content: '<Mira\'s Persona>Mira is Kris\'s childhood friend.</Mira\'s Persona>' },
            { role: 'user', content: 'Kris: .' },
        ],
    };

    // A stand-in for the signed-in JanitorAI page. Every request the bridge makes is answered from memory.
    async function importThroughBridge({ chat: chatReply = chat, chatStatus = 200, prompt: promptReply = prompt } = {}) {
        const requests = [];
        const settings = { selected_proxy_config_id: null };
        let proxyConfigs = [];
        const locator = {
            last: () => locator,
            count: async () => 1,
            isVisible: async () => true,
            isEnabled: async () => true,
            getAttribute: async () => null,
            click: async () => {},
            fill: async () => {},
            press: async () => {},
        };
        const page = {
            url: () => 'https://janitorai.com/',
            goto: async () => ({ status: () => 200 }),
            setDefaultTimeout: () => {},
            close: async () => {},
            context: () => ({ on: () => {}, off: () => {} }),
            locator: () => locator,
            keyboard: { insertText: async () => {} },
            waitForResponse: async () => ({
                url: () => 'https://janitorai.com/api/trpc/chat.generateAlpha',
                request: () => ({ method: () => 'POST' }),
                json: async () => promptReply,
            }),
            evaluate: async (_fn, arg) => {
                if (typeof arg?.target !== 'string') {
                    return null;
                }
                const url = new URL(arg.target);
                const route = `${arg.request?.method ?? 'GET'} ${url.pathname}`;
                requests.push(route);
                const reply = (body) => ({ status: 200, body: JSON.stringify(body) });
                switch (route) {
                    case `GET /hampter/characters/${ID}`: return reply({ character: meta });
                    case 'GET /hampter/profiles/mine': return reply({ id: 'profile-1' });
                    case 'GET /hampter/api-settings': return reply({ settings, proxy_configs: proxyConfigs });
                    case 'PATCH /hampter/api-settings':
                        Object.assign(settings, JSON.parse(arg.request.body));
                        return reply({});
                    case 'POST /hampter/api-settings/proxy-configs':
                        proxyConfigs = [{ id: 'proxy-9', client_id: JSON.parse(arg.request.body).client_id }];
                        return reply({});
                    case 'DELETE /hampter/api-settings/proxy-configs/proxy-9':
                        proxyConfigs = [];
                        return reply({});
                    case 'POST /hampter/chats': return reply({ id: 'chat-1' });
                    case 'GET /hampter/chats/chat-1': return { status: chatStatus, body: JSON.stringify(chatReply) };
                    case 'DELETE /hampter/chats/chat-1': return reply({});
                    default: return reply({});
                }
            },
        };
        const browser = createJannyBrowser({
            profileDir: '/tmp/opencode/janny-test-profile',
            launchContext: async () => ({ pages: () => [page], newPage: async () => page, on: () => {}, close: async () => {} }),
        });
        try {
            const result = await browser.fetchCard(`https://janitorai.com/characters/${ID}`).catch((error) => error);
            return { result, requests };
        } finally {
            await browser.close();
        }
    }

    const imported = await importThroughBridge();
    assert.ok(!(imported.result instanceof Error), imported.result?.message);
    assert.equal(imported.result.card.data.first_mes, 'First intro for {{user}}.');
    assert.deepEqual(imported.result.card.data.alternate_greetings, ['Second intro for {{user}}.']);
    assert.equal(imported.requests.filter((route) => route === 'GET /hampter/chats/chat-1').length, 1);
    assert.ok(imported.requests.includes('DELETE /hampter/api-settings/proxy-configs/proxy-9'), 'the proxy preset is removed again');
    assert.ok(imported.requests.includes('DELETE /hampter/chats/chat-1'), 'the capture chat is removed again');

    // A chat and a prompt that both lack the greeting refuse the card, after the same cleanup.
    const refused = await importThroughBridge({
        chat: { personas: [{ name: 'Kris' }], chatMessages: [{ id: 3, is_bot: false, is_main: false, message: '.' }] },
    });
    assert.ok(refused.result instanceof JannyBrowserError);
    assert.equal(refused.result.code, 'janny_private_capture_failed');
    assert.match(refused.result.detail, /first greeting/);
    assert.ok(refused.requests.includes('DELETE /hampter/api-settings/proxy-configs/proxy-9'));
    assert.ok(refused.requests.includes('DELETE /hampter/chats/chat-1'));

    // A chat that cannot be read is not fatal. The greeting in the prompt is used instead.
    const fromPrompt = await importThroughBridge({
        chatStatus: 404,
        prompt: {
            ...prompt,
            messages: [prompt.messages[0], { role: 'assistant', content: 'First intro for Kris.' }, prompt.messages[1]],
        },
    });
    assert.ok(!(fromPrompt.result instanceof Error), fromPrompt.result?.message);
    assert.equal(fromPrompt.result.card.data.first_mes, 'First intro for {{user}}.');
    assert.deepEqual(fromPrompt.result.card.data.alternate_greetings, ['Second intro for {{user}}.']);
});
