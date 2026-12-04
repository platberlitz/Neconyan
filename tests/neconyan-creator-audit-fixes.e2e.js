/* global document, window */
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { createCreatorDraft } from '../public/scripts/creator/model.js';

const KIT = { name: 'Model design', pattern: '/\\[S: ([^\\]]+)\\]/g', replacement: '<b>$1</b>', sample: '[S: ready]', instructions: 'Append [S: a short status].' };

async function openCreator(app) {
    const account = await app.account({ activeConnection: true });
    const page = await account.open({ workspace: false });
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    return { page, creator };
}

async function release(app, page) {
    await page.request.post(`${app.provider.url.replace(/\/v1$/, '')}/fixture/release`, { data: {} });
}

test('Catelier Undo keeps the open tab and the keyboard on Undo', async ({ app }) => {
    test.setTimeout(180000);
    const { page, creator } = await openCreator(app);
    await creator.getByRole('button', { name: 'Identity', exact: true }).click();
    await creator.getByLabel('Description', { exact: true }).fill('A shipwright.');
    await creator.getByLabel('Personality', { exact: true }).fill('Patient.');
    await creator.getByRole('button', { name: 'Prompts', exact: true }).click();
    await creator.locator('[data-creator-undo]').focus();
    await page.keyboard.press('Enter');
    await expect(creator.getByRole('button', { name: 'Prompts', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(creator.getByLabel('Main prompt', { exact: true })).toBeVisible();
    await expect(creator.locator('[data-creator-undo]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(creator.locator('[data-creator-undo]')).toBeDisabled();
    await creator.getByRole('button', { name: 'Identity', exact: true }).click();
    await expect(creator.getByLabel('Personality', { exact: true })).toHaveValue('');
    await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('');
    await creator.locator('[data-creator-redo]').focus();
    await page.keyboard.press('Enter');
    await expect(creator.locator('[data-creator-redo]')).toBeFocused();
    await expect(creator.getByLabel('Description', { exact: true })).toHaveValue('A shipwright.');
    await expect(creator.getByRole('button', { name: 'Identity', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('Catelier says it is busy instead of ignoring a click during a request', async ({ app }) => {
    test.setTimeout(180000);
    const { page, creator } = await openCreator(app);
    await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
    await creator.getByLabel('Character dossier', { exact: true }).fill('A shipwright who repairs old boats.');
    app.provider.mode.hold = MODEL;
    await creator.getByRole('button', { name: 'Convert dossier to card', exact: true }).click();
    await expect.poll(() => app.provider.calls.length).toBeGreaterThan(0);
    await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
    await expect(creator.locator('.creator-status')).toContainText('Catelier is still finishing the previous action. Try again when it is done.');
    await expect(creator.getByLabel('Character dossier', { exact: true })).toBeVisible();
    await creator.getByRole('button', { name: 'Cancel active request', exact: true }).click();
    await expect(creator).not.toHaveAttribute('aria-busy', 'true');
    await release(app, page);
});

test('Catelier keeps display edits made while it designs a display', async ({ app }) => {
    test.setTimeout(180000);
    const { page, creator } = await openCreator(app);
    await creator.getByRole('button', { name: 'Pretty HTML', exact: true }).click();
    await creator.getByLabel('Describe the display you want', { exact: true }).fill('A small status card.');
    app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: JSON.stringify(KIT) } }] };
    app.provider.mode.hold = MODEL;
    await creator.getByRole('button', { name: 'Design a display', exact: true }).click();
    await expect.poll(() => app.provider.calls.length).toBeGreaterThan(0);
    await creator.getByLabel('Display title', { exact: true }).fill('My own title');
    await release(app, page);
    await expect(creator).not.toHaveAttribute('aria-busy', 'true', { timeout: 30000 });
    await expect(creator.locator('.creator-status')).toContainText('changed');
    await expect(creator.getByLabel('Display title', { exact: true })).toHaveValue('My own title');
    await creator.getByRole('button', { name: 'Identity', exact: true }).click();
    await creator.getByRole('button', { name: 'Pretty HTML', exact: true }).click();
    await expect(creator.getByLabel('Display title', { exact: true })).toHaveValue('My own title');
    await expect(creator.getByLabel('Find pattern', { exact: true })).not.toHaveValue(KIT.pattern);
});

test('Catelier shows an action error once, beside the action, with Dismiss', async ({ app }) => {
    test.setTimeout(240000);
    const account = await app.account({ activeConnection: true, configureSettings(saved) { saved.power_user.reply_generation_location = 'server'; } });
    const page = await account.open({ workspace: false });
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
    await creator.getByLabel('Character dossier', { exact: true }).fill('A shipwright who repairs old boats.');
    app.provider.mode.fail = true;
    await creator.getByRole('button', { name: 'Convert dossier to card', exact: true }).click();
    const status = creator.locator('.creator-status');
    const conversion = creator.locator('.creator-conversion-status');
    await expect(conversion.locator('.creator-status')).toBeVisible({ timeout: 60000 });
    await expect(creator).not.toHaveAttribute('aria-busy', 'true');
    await expect(status).toHaveCount(1);
    await expect(status).toHaveAttribute('data-error', 'true');
    await expect(conversion.locator(':scope > p')).toBeHidden();
    const message = (await status.locator(':scope > span').textContent()).trim();
    expect(message.length).toBeGreaterThan(0);
    await status.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(status).toBeHidden();
    await expect(conversion).toBeHidden();

    await creator.getByRole('button', { name: 'Server requests', exact: true }).click();
    const row = creator.locator('[data-creator-server-requests] section.creator-review-item').first();
    await row.getByRole('button', { name: 'Check result', exact: true }).click();
    await expect(row.locator('.creator-status')).toBeVisible();
    await expect(row.locator('.creator-status')).toHaveAttribute('data-error', 'true');
    await expect(row.locator('.creator-status').locator(':scope > span')).not.toHaveText('');
    await expect(status).toHaveCount(1);
    await row.locator('.creator-status').getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(status).toBeHidden();
    app.provider.mode.fail = false;
});

test('Catelier closes the format note when the keyboard leaves it', async ({ app }) => {
    test.setTimeout(180000);
    const { page, creator } = await openCreator(app);
    await creator.getByRole('button', { name: 'Dossier', exact: true }).click();
    // Other help buttons share these classes, so the format note is found by the note it controls.
    const toggle = creator.locator('[aria-controls="creator-recommended-help"]');
    const tip = creator.locator('#creator-recommended-help');
    await toggle.click();
    await expect(tip).toBeVisible();
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(tip).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(tip).toBeVisible();
    // Focus that stays inside the note's own choice keeps it open.
    await creator.locator('.creator-format-info:has(#creator-recommended-help) input[type="radio"]').focus();
    await expect(tip).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(tip).toBeHidden();
});

test('Catelier fields, scroll restore and server errors behave in the page', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openCreator(app);
    const refused = await page.evaluate(async () => {
        const { textField } = await import('/scripts/creator/fields.js');
        const host = document.createElement('div');
        host.id = 'creator-refused-probe';
        let allow = false;
        const seen = [];
        host.append(textField('Refused probe', 'Saved text', value => { seen.push(value); return allow; }));
        document.body.append(host);
        window.creatorProbeAllow = value => { allow = value; };
        return seen.length;
    });
    expect(refused).toBe(0);
    const probe = page.locator('#creator-refused-probe').getByLabel('Refused probe', { exact: true });
    await probe.focus();
    await probe.press('End');
    await page.keyboard.type('!');
    await expect(probe).toHaveValue('Saved text');
    await page.evaluate(() => window.creatorProbeAllow(true));
    await page.keyboard.type('?');
    await expect(probe).toHaveValue('Saved text?');

    const scroll = await page.evaluate(async () => {
        const { rememberCreatorViewport } = await import('/scripts/creator/viewport.js');
        const tall = '<div style="height:2000px"></div>';
        const scenario = async reader => {
            const scroller = document.createElement('div');
            scroller.style.cssText = 'position:fixed;inset:0 auto auto 0;width:200px;height:100px;overflow:auto';
            const host = document.createElement('div');
            host.innerHTML = tall;
            scroller.append(host);
            document.body.append(scroller);
            scroller.scrollTop = 500;
            const restore = rememberCreatorViewport(host);
            host.innerHTML = '<div style="height:300px"></div>';
            restore();
            const clamped = scroller.scrollTop;
            if (reader) scroller.scrollTop = 40;
            host.innerHTML = tall;
            const settled = restore.settle();
            const result = { clamped, settled, top: scroller.scrollTop };
            scroller.remove();
            return result;
        };
        return { idle: await scenario(false), reading: await scenario(true) };
    });
    expect(scroll.idle).toEqual({ clamped: 200, settled: true, top: 500 });
    expect(scroll.reading).toEqual({ clamped: 200, settled: false, top: 40 });

    const request = body => page.evaluate(async payload => {
        const { CreatorSession } = await import('/scripts/creator/session.js');
        try {
            await new CreatorSession().request(payload.path, payload.body ?? { text: 'x'.repeat(payload.size) });
            return null;
        } catch (error) {
            return { message: error.message, code: error.code, status: error.status };
        }
    }, body);
    const saves = '**/api/creator/save';
    await page.route(saves, route => route.fulfill({ status: 413, contentType: 'text/html', body: '<html><body><h1>413 Request Entity Too Large</h1></body></html>' }));
    expect(await request({ path: 'save', body: { draft: null } })).toEqual({ message: 'This request is too large for the server. Make it smaller and try again.', code: 'PAYLOAD_TOO_LARGE', status: 413 });
    await page.unroute(saves);
    expect(await request({ path: 'macro-preview', size: 25 * 1024 * 1024 })).toEqual({ message: 'This request is too large for the server. Make it smaller and try again.', code: 'PAYLOAD_TOO_LARGE', status: 413 });
});

test('Catelier Undo keeps a Creator name typed after the step it undoes', async ({ app }) => {
    test.setTimeout(180000);
    const account = await app.account();
    const headers = { ...account.headers, 'X-Neconyan-Account': 'default-user' };
    const draft = createCreatorDraft({ id: 'undo-author', avatar: account.avatar, revision: 'library-revision', card: {
        spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Undo Mira', creator: 'Alice', description: 'Old description.' },
    } });
    const saved = await account.context.request.post('/api/creator/save', { headers, data: { draft, expectedRevision: null } });
    expect(saved.ok(), await saved.text()).toBe(true);
    const stored = async () => (await (await account.context.request.post('/api/creator/get', { headers, data: { id: draft.id } })).json()).draft;

    const page = await account.open({ workspace: false });
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.locator('.creator-draft-list').getByRole('button', { name: 'Undo Mira', exact: true }).click();
    await creator.getByRole('button', { name: 'Identity', exact: true }).click();
    const description = creator.getByLabel('Description', { exact: true });
    await description.fill('New description.');
    await description.blur();
    await creator.getByRole('button', { name: 'Details', exact: true }).click();
    const author = creator.getByLabel('Creator', { exact: true });
    await expect(author).toHaveValue('Alice');
    await author.fill('Bob');
    await author.blur();
    await expect.poll(async () => (await stored()).card.data.creator, { timeout: 20000 }).toBe('Bob');

    await creator.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(author).toHaveValue('Bob');
    await expect.poll(async () => (await stored()).card.data.description, { timeout: 20000 }).toBe('Old description.');
    expect((await stored()).card.data.creator).toBe('Bob');
    await creator.getByRole('button', { name: 'Identity', exact: true }).click();
    await expect(description).toHaveValue('Old description.');

    await creator.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect(description).toHaveValue('New description.');
    await creator.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(author).toHaveValue('Bob');
    await expect.poll(async () => (await stored()).card.data.description, { timeout: 20000 }).toBe('New description.');
    expect((await stored()).card.data.creator).toBe('Bob');
});
