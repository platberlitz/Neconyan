/* eslint-disable playwright/expect-expect -- The shared live-output helpers hold the assertions. */
import { test } from './neconyan-conversation-durable-fixture.js';
import { expectFieldSuggestionsKeepPlace, expectInterviewKeepsPlace, expectReasoningOnlyWithText, openStreamingCatelier } from './neconyan-creator-live-output-helpers.js';

// Live model output opens at the top of the section, above the control that started the request.
// The reader stays where they were while it opens, streams, finishes and makes way for the next request.

test('Catelier keeps an iPhone reader in place while a field suggestion streams without scroll anchoring', async ({ app }) => {
    test.setTimeout(240000);
    const { creator } = await openStreamingCatelier(app, { phone: true, anchoring: false });
    await expectFieldSuggestionsKeepPlace(app, creator);
});

test('Catelier keeps a desktop reader in place when the view starts above the section', async ({ app }) => {
    test.setTimeout(240000);
    // Native scroll anchoring picks the header here, so it cannot hold the section still.
    const { creator } = await openStreamingCatelier(app);
    await expectInterviewKeepsPlace(app, creator);
});

// An empty Model reasoning box used to sit in the live output for every reply, including models that never send reasoning.
test('Catelier shows Model reasoning on an iPhone only once the model sends reasoning', async ({ app }) => {
    test.setTimeout(240000);
    const { creator } = await openStreamingCatelier(app, { phone: true, anchoring: false });
    await expectReasoningOnlyWithText(app, creator, 'interview');
    await expectReasoningOnlyWithText(app, creator, 'suggestion');
});

test('Catelier shows Model reasoning on desktop only once the model sends reasoning', async ({ app }) => {
    test.setTimeout(240000);
    const { creator } = await openStreamingCatelier(app);
    await expectReasoningOnlyWithText(app, creator, 'interview');
    await expectReasoningOnlyWithText(app, creator, 'suggestion');
});
