/* eslint-env node, browser */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const WRITER = 'openrouter · mock-writer';
const PREVIEW = {
    faces: [{ expression: 'neutral', prompt: 'Crisp sprite of Beau in a buttoned wool coat. Art cues from the player (follow these exactly): completely sfw.', negative: 'nude, QIG-NEGATIVE', fit: { trimmed: true }, reference: false }],
    limits: { prompt: 4096, negative: 4096 },
    provider: 'pixai',
    model: 'haruka',
    textOnly: true,
    promptHelper: 'enable',
    draft: { label: WRITER, requests: 1 },
};
const LONG_NOTES = { appearanceChars: 16000, appearanceSourceChars: 18500, appearanceLimit: 16000, appearanceTruncated: true, appearanceNoteChars: 420, appearanceNoteTruncated: false };
const NOTE = 'Picture prompts could not answer (provider down), so the standard prompt was used.';

// The server side (the writer, its limits, one request per batch) is covered by the Node tests; here
// the browser talks to fixed answers so no Text AI or image provider is ever called.
async function fakeProviders(page, calls, reply) {
    await page.route(/\/api\/boxes-and-kitties\/workshop(\?.*)?$/, async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.qig = { ...json.qig, available: true, edit: false, reason: '', provider: 'pixai' };
        await route.fulfill({ response, json });
    });
    await page.route('**/api/boxes-and-kitties/workshop/preview', async route => {
        calls.preview.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, json: reply() });
    });
    await page.route('**/api/boxes-and-kitties/workshop/generate', async route => {
        calls.generate.push(route.request().postDataJSON());
        await route.fulfill({ status: 202, json: { background: true, accepted: true, groupId: 'bklib_mock', jobs: [] } });
    });
}

const savedMode = page => page.evaluate(async () => (await (await fetch('/api/boxes-and-kitties/settings')).json()).values?.workshopPromptMode);

for (const device of ['phone', 'desktop']) {
    test(`Workshop draws at once in Automatic and only approved prompts in Review first on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const calls = { preview: [], generate: [] };
        let answer = PREVIEW;
        await fakeProviders(page, calls, () => answer);
        await openMode(page);

        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Beau' }).first(), phone);
        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person).toBeVisible();
        const mode = person.locator('.bk-ws-prompt-mode');
        await expect(mode).toHaveValue('auto');
        await expect(mode.locator('option')).toHaveText(['Automatic', 'Review first']);
        await expect(person).toContainText('The Picture prompts model reads the appearance notes and your cues and writes each prompt, one request per batch. Choose it in Models & profiles.');
        await expect(person).not.toContainText('Share appearance notes');
        await person.locator('.bk-ws-details').fill('completely sfw');
        await mode.scrollIntoViewIfNeeded();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-prompt-mode`);

        const announce = page.locator(`${ROOT} .bk-workshop .bk-announce`);
        const generateFace = person.locator('.bk-ws-face-gen');
        const dialog = page.locator('#bk-prompt-review');

        // Automatic queues at once: the server writes the prompt, so the browser sends none.
        await press(page, generateFace, phone);
        await expect.poll(() => calls.generate.length).toBe(1);
        expect(calls.generate[0].prompts).toBeUndefined();
        expect(calls.preview).toHaveLength(0);

        // Review first: Cancel sends nothing to the image provider.
        await mode.selectOption('review');
        await press(page, generateFace, phone);
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(`Written by ${WRITER}.`);
        await expect(dialog).toContainText('Approving sends 1 image request to pixai. Cancel sends nothing.');
        await expect(dialog).toContainText('PixAI is text-only here: it gets these words and no reference picture.');
        await expect(dialog).toContainText('PixAI may reword this text before drawing.');
        await expect(dialog.locator('.bk-prompt-text')).toHaveValue(PREVIEW.faces[0].prompt);
        await expect(dialog.locator('.bk-prompt-negative')).toHaveValue(PREVIEW.faces[0].negative);
        await expect(dialog).toContainText(`${PREVIEW.faces[0].prompt.length} of 4096 characters`);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-prompt-review`);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(announce).toHaveText('Cancelled. Nothing was drawn.');
        expect(calls.generate).toHaveLength(1);

        // The edited text is what gets sent, once, after approval.
        await press(page, generateFace, phone);
        await expect(dialog).toBeVisible();
        const edited = `${PREVIEW.faces[0].prompt} Edited by hand.`;
        await dialog.locator('.bk-prompt-text').fill(edited);
        await dialog.locator('.bk-prompt-negative').fill('nude, cleavage');
        await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-ok'), phone);
        await expect(announce).toHaveText('Queued with your approved prompts.');
        expect(calls.generate).toHaveLength(2);
        expect(calls.generate[1].prompts).toEqual({ neutral: { prompt: edited, negative: 'nude, cleavage' } });
        expect(calls.generate[1].requestId).toBeTruthy();
        expect(calls.preview.every(body => body.mode === 'draft' && body.requestId && body.details === 'completely sfw' && body.context === undefined)).toBe(true);

        // Long notes and a shortened prompt both say so.
        answer = { ...PREVIEW, faces: [{ ...PREVIEW.faces[0], fit: { trimmed: true, drafted: true } }], draft: { ...PREVIEW.draft, ...LONG_NOTES } };
        await press(page, generateFace, phone);
        await expect(dialog).toContainText('Notes shortened: 18500 to 16000 chars (limit 16000). Scenario Note kept.');
        await expect(dialog).toContainText('Written prompt shortened to fit the image limit.');
        await screenshot(page, info, `${device}-workshop-prompt-truncated`);
        await page.keyboard.press('Escape');

        // When no model answers, the standard prompt opens with the reason.
        answer = { ...PREVIEW, draft: null, note: NOTE };
        await press(page, generateFace, phone);
        await expect(dialog).toContainText(NOTE);
        await expect(dialog).not.toContainText('Written by');
        await page.keyboard.press('Escape');
        expect(calls.generate).toHaveLength(2);

        // The choice is kept for the account and other people, without the cues.
        await expect.poll(() => savedMode(page)).toBe('review');
        await press(page, person.locator('.bk-ws-back'), phone);
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Bella' }).first(), phone);
        await expect(mode).toHaveValue('review');
        await expect(person.locator('.bk-ws-details')).toHaveValue('');
        await mode.selectOption('auto');
        await expect.poll(() => savedMode(page)).toBe('auto');
        expect(errors).toEqual([]);
    });
}
