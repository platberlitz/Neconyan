import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const DRAFTER = 'openrouter · mock-drafter';
const PREVIEW = {
    faces: [{ expression: 'neutral', prompt: 'Crisp sprite of Beau. Art cues from the player (follow these exactly): completely sfw. Art direction drafted from those cues: a buttoned wool coat.', negative: 'nude, QIG-NEGATIVE', fit: { trimmed: true }, reference: false }],
    limits: { prompt: 4096, negative: 4096 },
    provider: 'pixai',
    model: 'haruka',
    textOnly: true,
    promptHelper: 'enable',
    draft: { label: DRAFTER, requests: 1, maxTokens: 16384 },
};

// The server side (drafting, limits, one request per batch) is covered by the Node tests; here the
// browser talks to fixed answers so no Text AI or image provider is ever called.
async function fakeProviders(page, calls, previewReply = () => ({ status: 200, json: PREVIEW })) {
    await page.route(/\/api\/boxes-and-kitties\/workshop(\?.*)?$/, async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.qig = { ...json.qig, available: true, edit: false, reason: '', provider: 'pixai', draft: DRAFTER };
        await route.fulfill({ response, json });
    });
    await page.route('**/api/boxes-and-kitties/workshop/preview', async route => {
        calls.preview.push(route.request().postDataJSON());
        await route.fulfill(previewReply());
    });
    await page.route('**/api/boxes-and-kitties/workshop/generate', async route => {
        calls.generate.push(route.request().postDataJSON());
        await route.fulfill({ status: 202, json: { background: true, accepted: true, groupId: 'bklib_mock', jobs: [] } });
    });
}

for (const device of ['phone', 'desktop']) {
    test(`Workshop drafts, reviews and only draws approved prompts on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const calls = { preview: [], generate: [] };
        let failNext = false;
        let withContext = false;
        await fakeProviders(page, calls, () => (failNext
            ? { status: 502, json: { error: 'draft_failed', message: 'The Text AI draft failed, so nothing was drawn: provider down' } }
            : { status: 200, json: withContext ? { ...PREVIEW, draft: { ...PREVIEW.draft, appearanceChars: 1234 } } : PREVIEW }));
        await openMode(page);

        await press(page, page.locator(`${ROOT} .bk-workshop-open`), phone);
        const workshop = page.locator(`${ROOT} .bk-workshop`);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Beau' }).first(), phone);
        const person = page.locator(`${ROOT} .bk-ws-person`);
        await expect(person).toBeVisible();
        const mode = person.locator('.bk-ws-prompt-mode');
        await expect(mode).toHaveValue('direct');
        await expect(person).toContainText(`All sprites · Drafts use ${DRAFTER}, one Text AI request per batch.`);
        await person.locator('.bk-ws-details').fill('completely sfw');
        const share = person.locator('.bk-ws-draft-context');
        await expect(share).not.toBeChecked();
        await expect(person).toContainText('Share appearance notes');
        await expect(person).toContainText(`All sprites · Ticked, ${DRAFTER} also gets the appearance notes and chosen Scenario Note this sprite uses. Off: only your cues, the role and the expressions go.`);
        await mode.scrollIntoViewIfNeeded();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-workshop-prompt-mode`);

        const announce = page.locator(`${ROOT} .bk-workshop .bk-announce`);
        const generateFace = person.locator('.bk-ws-face-gen');

        // Review: Cancel sends nothing to the image provider.
        await mode.selectOption('review');
        await press(page, generateFace, phone);
        const dialog = page.locator('#bk-prompt-review');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(`Drafted by ${DRAFTER} in one Text AI request.`);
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
        expect(calls.generate).toHaveLength(0);

        // Review: the edited text is what gets sent, once, after approval.
        await press(page, generateFace, phone);
        await expect(dialog).toBeVisible();
        const edited = `${PREVIEW.faces[0].prompt} Edited by hand.`;
        await dialog.locator('.bk-prompt-text').fill(edited);
        await dialog.locator('.bk-prompt-negative').fill('nude, cleavage');
        await press(page, page.locator('.popup:has(#bk-prompt-review) .popup-button-ok'), phone);
        await expect(announce).toHaveText(`Queued with a draft by ${DRAFTER}.`);
        expect(calls.generate).toHaveLength(1);
        expect(calls.generate[0].prompts).toEqual({ neutral: { prompt: edited, negative: 'nude, cleavage' } });
        expect(calls.generate[0].requestId).toBeTruthy();
        expect(calls.preview.every(body => body.mode === 'draft' && body.requestId && body.details === 'completely sfw' && body.context === false)).toBe(true);

        // Automatic draws the drafted text without a dialog.
        await mode.selectOption('auto');
        await press(page, generateFace, phone);
        await expect.poll(() => calls.generate.length).toBe(2);
        await expect(dialog).toBeHidden();
        expect(calls.generate[1].prompts.neutral.prompt).toBe(PREVIEW.faces[0].prompt);

        // Ticked: the preview asks for the appearance notes and Review says how much went.
        await mode.selectOption('review');
        await share.check();
        withContext = true;
        await press(page, generateFace, phone);
        await expect(dialog).toBeVisible();
        expect(calls.preview.at(-1).context).toBe(true);
        await expect(dialog).toContainText('It also received 1234 characters of appearance notes.');
        await screenshot(page, info, `${device}-workshop-prompt-context`);
        await page.keyboard.press('Escape');
        await expect(announce).toHaveText('Cancelled. Nothing was drawn.');
        expect(calls.generate).toHaveLength(2);

        // Long appearance notes + drafted trim: both Review and Automatic surface explicit limits.
        const basePreviewReply = PREVIEW;
        await page.route('**/api/boxes-and-kitties/workshop/preview', async route => {
            calls.preview.push(route.request().postDataJSON());
            if (failNext) {
                await route.fulfill({ status: 502, json: { error: 'draft_failed', message: 'The Text AI draft failed, so nothing was drawn: provider down' } });
                return;
            }
            await route.fulfill({
                status: 200,
                json: {
                    ...basePreviewReply,
                    faces: [{ ...basePreviewReply.faces[0], fit: { trimmed: true, drafted: true } }],
                    draft: {
                        ...basePreviewReply.draft,
                        appearanceChars: 16000,
                        appearanceSourceChars: 18500,
                        appearanceLimit: 16000,
                        appearanceTruncated: true,
                        appearanceNoteChars: 420,
                        appearanceNoteTruncated: false,
                    },
                },
            });
        });
        await press(page, generateFace, phone);
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Notes shortened: 18500 to 16000 chars (limit 16000). Scenario Note kept.');
        await expect(dialog).toContainText('Drafted prompt shortened to fit the image limit.');
        await screenshot(page, info, `${device}-workshop-prompt-truncated`);
        await page.keyboard.press('Escape');
        await mode.selectOption('auto');
        await press(page, generateFace, phone);
        await expect(announce).toContainText('Notes shortened: 18500 to 16000 chars (limit 16000). Scenario Note kept.');
        expect(calls.generate).toHaveLength(3);
        withContext = false;
        await share.uncheck();

        // A failed draft draws nothing.
        failNext = true;
        await press(page, generateFace, phone);
        await expect(announce).toContainText('nothing was drawn');
        expect(calls.generate).toHaveLength(3);

        // Direct is unchanged: no preview, no prompts.
        const previews = calls.preview.length;
        await mode.selectOption('direct');
        await press(page, generateFace, phone);
        await expect.poll(() => calls.generate.length).toBe(4);
        expect(calls.generate[3].prompts).toBeUndefined();
        expect(calls.preview).toHaveLength(previews);

        // Account-wide persistence: change once on Beau, see it on Bella and after reload, without leaking cues.
        await mode.selectOption('review');
        await share.check();
        await expect.poll(() => page.evaluate(async () => {
            const res = await fetch('/api/boxes-and-kitties/settings');
            const data = await res.json();
            return { m: data.values?.workshopPromptMode, s: data.values?.workshopShareAppearance };
        })).toEqual({ m: 'review', s: true });
        await screenshot(page, info, phone ? 'phone-workshop-global-prefs' : 'desktop-workshop-global-prefs');
        await press(page, person.locator('.bk-ws-back'), phone);
        await expect(workshop).toBeVisible();
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Bella' }).first(), phone);
        await expect(person.locator('.bk-ws-prompt-mode')).toHaveValue('review');
        await expect(person.locator('.bk-ws-draft-context')).toBeChecked();
        await expect(person.locator('.bk-ws-details')).toHaveValue('');
        await page.reload();
        await expect(page.locator('body.neconyan-rail-ready')).toBeVisible({ timeout: 30000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page);
        const openWorkshopAgain = page.locator(`${ROOT} .bk-workshop-open`);
        await expect(openWorkshopAgain).toBeVisible({ timeout: 30000 });
        await press(page, openWorkshopAgain, phone);
        await expect(workshop).toBeVisible({ timeout: 30000 });
        await press(page, workshop.locator('.bk-ws-row', { hasText: 'Bella' }).first(), phone);
        await expect(person.locator('.bk-ws-prompt-mode')).toHaveValue('review');
        await expect(person.locator('.bk-ws-draft-context')).toBeChecked();
        // Reset back to safe defaults for the next run.
        await person.locator('.bk-ws-prompt-mode').selectOption('direct');
        await person.locator('.bk-ws-draft-context').uncheck();
        await expect.poll(() => page.evaluate(async () => {
            const res = await fetch('/api/boxes-and-kitties/settings');
            const data = await res.json();
            return { m: data.values?.workshopPromptMode, s: data.values?.workshopShareAppearance };
        })).toEqual({ m: 'direct', s: false });
        expect(calls.preview).toHaveLength(previews);
        expect(errors).toEqual([]);
    });
}
