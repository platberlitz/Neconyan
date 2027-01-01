/* global document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, layoutProblems, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';

// Mine Generate: every field of Make your own scenario has a quiet Generate
// button that asks the current connection for one suggestion. The suggestion
// stays separate until Use suggestion; a provider error shows its own words
// with Retry, and Stop cancels the request.

test.describe.configure({ mode: 'serial' });

const FIELDS = ['title', 'pitch', 'genre', 'secondaryGenre', 'length', 'recommendedTier', 'intensity',
    'setting', 'playerRole', 'objective', 'threat', 'notes', 'places', 'people'];
const DENIED = 'Incorrect API key provided (fixture-401)';
const REDACTED = 'Incorrect API key provided [redacted]';
const REPLIES = {
    title: 'The Ferryman\'s Register',
    genre: 'wuxia',
    places: ['Willow Ferry', 'The Ninth Bridge', 'Lotus Tollhouse'],
    threat: 'A river magistrate who sells safe passage twice.',
};

function fieldOf(body) {
    const prompt = (body.messages || []).map(message => String(message?.content || '')).join('\n');
    return prompt.match(/Draft the "([a-zA-Z]+)" field/)?.[1] ?? '';
}

async function openEditor(app, phone) {
    const account = await app.account({
        phone,
        seedConversation: false,
        activeConnection: true,
        configureSettings: saved => {
            saved.active_generation = { api: 'openai', source: 'custom', model: 'mewmory-writer' };
            saved.oai_settings.openai_max_tokens = 300;
        },
    });
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message || error)));
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-scn-gallery .bk-scn-make`), phone);
    const editor = page.locator(`${ROOT} .bk-scn-editor`);
    await expect(editor.locator('.bk-scn-editor-title')).toHaveText('Make your own scenario');
    return { page, editor, errors };
}

for (const device of ['phone', 'desktop']) {
    test(`Mine Generate drafts one field at a time on ${device}`, async ({ app }, info) => {
        test.setTimeout(240000);
        const phone = device === 'phone';
        const seen = [];
        app.provider.mode.reply = body => {
            const field = fieldOf(body);
            if (field) seen.push(body);
            const value = REPLIES[field] ?? 'A lantern-lit suggestion.';
            return { id: `gen-${seen.length}`, object: 'chat.completion', model: body.model,
                choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ value }) }, finish_reason: 'stop' }] };
        };
        const { page, editor, errors } = await openEditor(app, phone);

        // All fourteen fields carry a Generate button named after the field.
        const buttons = editor.locator('[data-bk-generate-field]');
        await expect(buttons).toHaveCount(FIELDS.length);
        expect(await buttons.evaluateAll(list => list.map(button => button.dataset.bkGenerateField))).toEqual(FIELDS);
        await expect(editor.locator('[data-bk-generate-field=\'title\']')).toHaveAttribute('aria-label', 'Generate Title');
        await expect(editor.locator('.bk-scn-gen-note')).toHaveText('Generate uses your current connection.');
        if (phone) {
            const heights = await buttons.evaluateAll(list => list.map(button => button.getBoundingClientRect().height));
            expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
        }

        // The title suggestion uses the other fields and stays apart until it is used.
        await editor.locator('[data-bk-scn-field=\'objective\']').fill('Win back the stolen manual before the river festival ends.');
        await press(page, editor.locator('[data-bk-generate-field=\'title\']'), phone);
        const titleHost = editor.locator('.bk-scn-gen').filter({ has: page.locator('[data-bk-scn-suggestion=\'title\']') });
        await expect(titleHost.locator('[data-bk-scn-suggestion=\'title\']')).toHaveValue(REPLIES.title);
        await expect(editor.locator('[data-bk-scn-field=\'title\']')).toHaveValue('');
        const request = seen.at(-1);
        expect(request.messages.at(-1).role).toBe('user');
        expect(request.max_tokens).toBeGreaterThanOrEqual(16384);
        expect(request.messages.map(message => message.content).join('\n')).toContain('stolen manual');
        await titleHost.scrollIntoViewIfNeeded();
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-mine-generate-suggestion`);
        await press(page, titleHost.getByRole('button', { name: 'Use suggestion' }), phone);
        await expect(editor.locator('[data-bk-scn-field=\'title\']')).toHaveValue(REPLIES.title);
        await expect(titleHost).toBeHidden();

        // A genre suggestion must be one of the listed genres.
        await press(page, editor.locator('[data-bk-generate-field=\'genre\']'), phone);
        const genreHost = editor.locator('.bk-scn-gen').filter({ hasText: 'Wuxia' });
        await expect(genreHost).toBeVisible();
        await press(page, genreHost.getByRole('button', { name: 'Use suggestion' }), phone);
        await expect(editor.locator('[data-bk-scn-field=\'genre\']')).toHaveValue('wuxia');

        // Places come back one per line.
        await press(page, editor.locator('[data-bk-generate-field=\'places\']'), phone);
        await expect(editor.locator('[data-bk-scn-suggestion=\'places\']')).toHaveValue(REPLIES.places.join('\n'));
        await press(page, editor.locator('.bk-scn-gen').filter({ has: page.locator('[data-bk-scn-suggestion=\'places\']') }).getByRole('button', { name: 'Discard' }), phone);
        await expect(editor.locator('[data-bk-scn-field=\'places\']')).toHaveValue('');

        // A failing provider shows its own words, then Retry works once it recovers.
        app.provider.mode.httpError = { status: 401, body: { error: { message: DENIED, type: 'invalid_request_error' } } };
        try {
            await press(page, editor.locator('[data-bk-generate-field=\'threat\']'), phone);
            const alert = editor.locator('.bk-scn-gen [role=\'alert\']');
            await expect(alert).toContainText(REDACTED);
            const threatHost = editor.locator('.bk-scn-gen').filter({ has: page.locator('[role=\'alert\']') });
            await expect(threatHost.getByRole('button', { name: 'Retry' })).toBeVisible();
            await threatHost.scrollIntoViewIfNeeded();
            expect(await layoutProblems(page)).toEqual([]);
            await screenshot(page, info, `${device}-mine-generate-error`);
            app.provider.mode.httpError = null;
            await press(page, threatHost.getByRole('button', { name: 'Retry' }), phone);
            await expect(editor.locator('[data-bk-scn-suggestion=\'threat\']')).toHaveValue(REPLIES.threat);
        } finally {
            app.provider.mode.httpError = null;
        }

        // Stop cancels a request that is still waiting.
        const answer = app.provider.mode.reply;
        let release = () => {};
        app.provider.mode.reply = body => new Promise(resolve => { release = () => resolve(answer(body)); });
        try {
            const go = editor.locator('[data-bk-generate-field=\'setting\']');
            await press(page, go, phone);
            await expect(go).toHaveText('Stop');
            await expect(go).toHaveAttribute('aria-label', 'Stop generating Setting');
            await press(page, go, phone);
            await expect(go).toHaveText('Generate');
            release();
            await page.waitForTimeout(500);
            await expect(editor.locator('[data-bk-scn-suggestion=\'setting\']')).toHaveCount(0);
        } finally {
            release();
            app.provider.mode.reply = answer;
        }
        expect(await page.evaluate(() => document.querySelectorAll('#bk-root .bk-scn-gen:not([hidden]) [role=\'alert\']').length)).toBe(0);
        expect(errors).toEqual([]);
    });
}
