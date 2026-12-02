import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { expectFieldSuggestionsKeepPlace, expectReasoningOnlyWithText, openStreamingCatelier } from './neconyan-creator-live-output-helpers.js';

// Safari reports 'The string did not match the expected pattern.' when an HTML error page is read as JSON.
test.use({ browserName: 'webkit' });
const TOO_LARGE = { message: 'This request is too large for the server. Make it smaller and try again.', code: 'PAYLOAD_TOO_LARGE', status: 413 };

test('Catelier turns oversized and HTML server answers into plain errors in WebKit', async ({ app }) => {
    test.setTimeout(300000);
    const account = await app.account({ activeConnection: true });
    const page = await account.open({ workspace: false });
    const request = body => page.evaluate(async payload => {
        const { CreatorSession } = await import('/scripts/creator/session.js');
        try {
            await new CreatorSession().request(payload.path, payload.body ?? { text: 'x'.repeat(payload.size) });
            return null;
        } catch (error) {
            return { message: error.message, code: error.code, status: error.status };
        }
    }, body);

    const raw = await page.evaluate(() => new Response('<html><body>413</body></html>').json().then(() => null, error => error.message));
    expect(raw).toBe('The string did not match the expected pattern.');

    const saves = '**/api/creator/save';
    await page.route(saves, route => route.fulfill({ status: 413, contentType: 'text/html', body: '<html><body><h1>413 Request Entity Too Large</h1></body></html>' }));
    expect(await request({ path: 'save', body: { draft: null } })).toEqual(TOO_LARGE);
    await page.unroute(saves);

    await page.route(saves, route => route.fulfill({ status: 502, contentType: 'text/html', body: '<html><body>Bad gateway</body></html>' }));
    expect(await request({ path: 'save', body: { draft: null } })).toEqual({ message: 'Catelier could not finish this request. The server answered with HTTP 502.', code: undefined, status: 502 });
    await page.unroute(saves);

    expect(await request({ path: 'macro-preview', size: 25 * 1024 * 1024 })).toEqual(TOO_LARGE);
});

// iPhones before Safari 27 have no scroll anchoring, so live output opening above the reader moved the page.
// eslint-disable-next-line playwright/expect-expect -- The shared live-output helper holds the assertions.
test('Catelier keeps an iPhone reader in place while live output streams in WebKit', async ({ app }) => {
    test.setTimeout(300000);
    const { creator } = await openStreamingCatelier(app, { phone: true, anchoring: false });
    await expectFieldSuggestionsKeepPlace(app, creator);
});

// eslint-disable-next-line playwright/expect-expect -- The shared live-output helper holds the assertions.
test('Catelier shows Model reasoning on an iPhone only once the model sends reasoning in WebKit', async ({ app }) => {
    test.setTimeout(300000);
    const { creator } = await openStreamingCatelier(app, { phone: true, anchoring: false });
    await expectReasoningOnlyWithText(app, creator, 'interview');
    await expectReasoningOnlyWithText(app, creator, 'suggestion');
});

// eslint-disable-next-line playwright/expect-expect -- The shared live-output helper holds the assertions.
test('Catelier shows Model reasoning on desktop only once the model sends reasoning in WebKit', async ({ app }) => {
    test.setTimeout(300000);
    const { creator } = await openStreamingCatelier(app);
    await expectReasoningOnlyWithText(app, creator, 'interview');
    await expectReasoningOnlyWithText(app, creator, 'suggestion');
});
