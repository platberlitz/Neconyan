/* global window */
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openMacros } from './macro-enhanced-native-helpers.js';
import { PLUGIN_ID, PROTOCOL_VERSION } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/shared/schema.js';

async function injectLocale(page, captions) {
    await page.evaluate(async data => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), data);
    }, captions);
}

test('M125 passkey captions keep user names raw and resolve both timestamp frames', async ({ app }) => {
    const account = await app.account();
    const page = await account.open({ workspace: false });
    await injectLocale(page, {
        Home: 'INJECTED WRONG NAME',
        'scoped.passkeys.remove_named': 'Fixture remove [${0}]',
        'scoped.passkeys.remove_unnamed': 'Fixture remove unnamed',
        'scoped.passkeys.added_and_used': 'Fixture first [${0}] latest [${1}]',
        'scoped.passkeys.added_unused': 'Fixture first [${0}] unused',
    });
    await page.route('**/api/auth/status', route => route.fulfill({ json: {
        basicAuthMode: true, browserSession: true, passkeysEnabled: true,
    } }));
    await page.route('**/api/auth/passkeys', route => route.fulfill({ json: {
        passkeys: [
            { id: 'named', label: 'Home', createdAt: '2026-04-03T15:42:00Z', lastUsedAt: '2026-04-05T15:42:00Z' },
            { id: 'unnamed', label: '', createdAt: '2026-04-03T15:42:00Z' },
        ],
    } }));
    await page.evaluate(async () => {
        const { setUserControls } = await import('/scripts/user.js');
        await setUserControls(false);
        window.NeconyanShell.openTab('right', 'settings');
    });
    await page.locator('.sb-settings-tab-btn[data-tab="cache-account"]').click();
    const named = page.locator('.passkey-row').filter({ has: page.locator('[data-passkey-id="named"]') });
    const unnamed = page.locator('.passkey-row').filter({ has: page.locator('[data-passkey-id="unnamed"]') });
    await expect(named.locator('strong')).toHaveText('Home');
    await expect(named.getByRole('button', { name: 'Fixture remove [Home]' })).toBeVisible();
    await expect(unnamed.getByRole('button', { name: 'Fixture remove unnamed' })).toBeVisible();
    const dates = await page.evaluate(() => ['2026-04-03T15:42:00Z', '2026-04-05T15:42:00Z'].map(value => new Date(value).toLocaleDateString()));
    await expect(named.locator('small')).toHaveText(`Fixture first [${dates[0]}] latest [${dates[1]}]`);
    await expect(unnamed.locator('small')).toHaveText(`Fixture first [${dates[0]}] unused`);
});

test('M125 Quick Reply macro insertion keeps the literal token', async ({ app }) => {
    const account = await app.account();
    const page = await account.open({ workspace: false });
    await injectLocale(page, { 'scoped.quick_reply.insert_macro': 'Fixture insert [${0}]' });
    await page.evaluate(async () => {
        const { showQuickReplyBuilder } = await import('/scripts/extensions/quick-reply/src/ui/quick-reply-helpers.js');
        void showQuickReplyBuilder({ setNames: [], onSubmit: () => false });
    });
    const control = page.locator('.qr--builder [data-macro="{{user}}"]');
    await expect(control).toHaveAttribute('title', 'Fixture insert [{{user}}]');
    await control.click();
    await expect(page.locator('.qr--builder-text')).toHaveValue('{{user}}');
});

test('M125 MacroEnhanced localises both return captions and preserves the catalogued descriptions', async ({ app }) => {
    const { page, workbench } = await openMacros(app);
    await injectLocale(page, { 'scoped.macro_enhanced.returns_type': 'Fixture returns [${0}]' });
    await workbench.getByRole('tab', { name: 'Reference', exact: true }).click();
    const search = workbench.getByRole('searchbox');
    for (const [query, labelSelector, label, result] of [
        ['upper', '.me-ref-item-label', '{{upper', 'the uppercased text'],
        ['me-eval', '.me-ref-item-title', '/me-eval', 'the text with all macros resolved'],
    ]) {
        await search.fill(query);
        const item = workbench.locator('.me-ref-item').filter({ has: page.locator(labelSelector, { hasText: label }) }).first();
        const caption = item.locator('.me-ref-returns');
        if (!await caption.isVisible()) await item.locator('.me-ref-item-head').click();
        await expect(caption).toHaveText(`Fixture returns [${result}]`);
        await expect(caption).toHaveAttribute('data-i18n-ignore', '');
    }
});

test('M125 Context Media localises the actual upload and direct-link counts', async ({ app }) => {
    const account = await app.account({ configureSettings(saved) {
        saved.extension_settings['quick-image-gen'] = {
            _syncCacheId: randomUUID(),
            setupWizardSeen: true,
            _backupContextMedia: {
                profiles: [{ id: 'profile', label: 'Fixture profile', folders: [{ id: 'folder', label: 'Fixture folder', media: [], subfolders: [] }] }],
                chatMap: {},
            },
        };
    } });
    const files = await Promise.all([16, 32].map(async size => {
        const name = `icon-${size}x${size}.png`;
        return { name, mimeType: 'image/png', buffer: await readFile(new URL(`../public/img/${name}`, import.meta.url)) };
    }));
    const remoteUrl = 'https://media.example.com/third.png';
    const remoteRequests = [];
    await account.context.route(remoteUrl, route => {
        remoteRequests.push(route.request().url());
        return route.fulfill({ body: files[0].buffer, contentType: 'image/png' });
    });
    const page = await account.open({ workspace: false });
    await injectLocale(page, {
        'scoped.context_media.add_items': 'Fixture uploaded [${0}]',
        'scoped.context_media.add_link_one': 'Fixture remote link [${0}]',
    });
    await page.evaluate(() => window.NeconyanShell.openIncludedTool('quick-image-gen'));
    await page.locator('#qig-tab-context').click();
    await page.locator('#qig-context-media-manage').click();
    const manager = page.locator('#qig-context-media-manager');
    await expect(manager.getByText('Fixture folder', { exact: true })).toBeVisible();
    const uploads = [];
    page.on('response', response => {
        if (new URL(response.url()).pathname === '/api/images/upload') uploads.push(response);
    });
    const fileChooser = page.waitForEvent('filechooser');
    await manager.getByRole('button', { name: 'Upload', exact: true }).click();
    await (await fileChooser).setFiles(files);
    await expect.poll(() => uploads.length).toBe(files.length);
    await expect(page.locator('.toast-message').filter({ hasText: 'Fixture uploaded [2]' })).toBeVisible();
    const savedPaths = await Promise.all(uploads.map(async upload => {
        expect(upload.status()).toBe(200);
        const request = upload.request().postDataJSON();
        expect(request).toMatchObject({ format: 'png', ch_name: 'qig-context-media' });
        const { path } = await upload.json();
        expect(path).toMatch(/^\/user\/images\/qig-context-media\/qig_media_[^/]+\.png$/);
        const savedImage = await account.context.request.get(path);
        expect(savedImage.ok()).toBe(true);
        expect(await savedImage.body()).toEqual(Buffer.from(request.image, 'base64'));
        return path;
    }));
    expect(new Set(savedPaths).size).toBe(files.length);
    const itemNames = manager.locator('.qig-context-media-item > span[title]:not(.qig-context-media-remote)');
    await expect(itemNames).toHaveText(['icon-16x16', 'icon-32x32']);
    await manager.getByRole('button', { name: 'Add links', exact: true }).click();
    await page.locator('#qig-context-media-url-input').fill(remoteUrl);
    await page.locator('#qig-context-media-url-consent').check();
    await page.locator('#qig-context-media-url-add').click();
    await expect(page.locator('.toast-message').filter({ hasText: 'Fixture remote link [1]' })).toBeVisible();
    expect(remoteRequests).toEqual([remoteUrl]);
    await expect(itemNames).toHaveText(['icon-16x16', 'icon-32x32', 'third']);
});

test('M125 Accent Profile apply exposes the same raw name in visible and accessible text', async ({ app }) => {
    const name = 'Dark Fantasy';
    const account = await app.account({ configureSettings(saved) {
        saved.power_user.sb_accent_profiles = [...(saved.power_user.sb_accent_profiles ?? []),
            { name, quote_text_color: 'rgba(12, 34, 56, 1)', underline_text_color: 'rgba(65, 43, 21, 1)' }];
    } });
    const page = await account.open({ workspace: false });
    await injectLocale(page, {
        [name]: 'INJECTED WRONG NAME',
        'scoped.accent_profiles.apply_title': 'Fixture apply title [${0}]',
        'scoped.accent_profiles.apply': 'Fixture accessible apply [${0}]',
    });
    const control = page.locator('.sb-accent-profile-apply').filter({ hasText: name });
    // The account load rendered the row before injection. Use its normal apply action to
    // rerender through the current locale on the next settings update.
    await control.evaluate(button => button.click());
    await expect(control).toHaveText(name);
    await expect(control).toHaveAttribute('aria-label', 'Fixture accessible apply [Dark Fantasy]');
    await expect(control).toHaveAttribute('title', 'Fixture apply title [Dark Fantasy]');
});

test('M125 BotSearcher renders a whole batch heading and the undoable count after import', async ({ app }) => {
    const account = await app.account();
    const plugin = `**/api/plugins/${PLUGIN_ID}`;
    const source = 'chub';
    const items = ['First fixture card', 'Second fixture card'].map((name, index) => ({ id: `fixture-${index}`, name, source }));
    await account.context.route(`${plugin}/healthz`, route => route.fulfill({ json: {
        protocol: PROTOCOL_VERSION,
        sources: [{ id: source, label: 'Chub', tier: 1, state: 'up', clientHosts: ['chub.ai'],
            capabilities: { search: true, query: true, sorts: ['latest'], filters: [], paging: 'cursor' } }],
    } }));
    await account.context.route(`${plugin}/search`, route => route.fulfill({ json: { items, nextCursor: null, total: items.length } }));
    const page = await account.open({ workspace: false });
    await injectLocale(page, {
        'scoped.botsearcher.import_cards': 'Fixture import [${0}]',
        'scoped.botsearcher.undo_imports': 'Fixture undo [${0}]',
    });
    await page.route(`${plugin}/card`, route => {
        const { id } = route.request().postDataJSON();
        const name = items.find(item => item.id === id).name;
        return route.fulfill({ headers: { 'X-SBBS-Card-Kind': 'json' }, json: {
            spec: 'chara_card_v2', spec_version: '2.0',
            data: { name, description: 'Fixture description', first_mes: 'Hello', personality: '', scenario: '', mes_example: '' },
        } });
    });
    await page.route(`${plugin}/inspect`, route => {
        const { data } = JSON.parse(route.request().postData());
        return route.fulfill({ json: { inside: { name: data.name, scan: { complete: true } } } });
    });
    await page.evaluate(async source => {
        const { openBrowser } = await import('/scripts/extensions/third-party/Neconyan-BotSearcher/client/browser.js');
        void openBrowser({ source, query: 'fixture' });
    }, source);
    await expect(page.locator('#sbbs_grid .sbbs-card')).toHaveCount(items.length);
    await page.locator('#sbbs_select_toggle').click();
    await page.locator('#sbbs_select_all').click();
    await page.locator('#sbbs_import_selected').click();
    const batch = page.locator('#sbbs_intake');
    await expect(batch.getByRole('heading', { name: 'Fixture import [2]' })).toBeVisible();
    await batch.getByRole('button', { name: 'Start import', exact: true }).click();
    await expect(batch.getByRole('button', { name: 'Fixture undo [2]', exact: true })).toBeVisible();
});

test('M125 Conversation schedule renders the complete updated timestamp', async ({ app }) => {
    const account = await app.account();
    const page = await account.open();
    await injectLocale(page, { 'scoped.conversation.schedule_updated': 'Fixture schedule updated [${0}]' });
    const timestamp = await page.evaluate(async avatar => {
        const { saveEditedCharacterSchedule } = await import('/scripts/neconyan-conversation/schedule.js');
        const { getSettings } = await import('/scripts/neconyan-conversation/settings-store.js');
        const { formatScheduleTimestamp, renderScheduleDisplay } = await import('/scripts/neconyan-conversation/settings-panel.js');
        await saveEditedCharacterSchedule(avatar, {
            generatedAt: Date.parse('2026-04-03T15:42:00Z'),
            days: Array.from({ length: 7 }, () => [{ time: '00:00-23:59', status: 'busy', activity: 'Fixture activity' }]),
        });
        renderScheduleDisplay();
        return formatScheduleTimestamp(getSettings(avatar).schedule_generated_at);
    }, account.avatar);
    expect(timestamp).toBeTruthy();
    await expect(page.locator('#sb_conv_schedule_display .sb-conversation-schedule-meta')).toContainText(`Fixture schedule updated [${timestamp}]`);
});
