/* global globalThis */
import { expect, test } from '@playwright/test';

const coreAssetPaths = [
    '/script.js',
    '/scripts/neconyan-tabs.js',
    '/style.css',
    '/css/neconyan-mobile-shell.css',
];

async function waitForResourceStability(page) {
    let previousCount = -1;
    let stableSamples = 0;

    await expect.poll(async () => {
        // Retained jobs keep polling after startup; only static assets settle.
        const resourceCount = await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .filter(entry => !new globalThis.URL(entry.name).pathname.startsWith('/api/')).length);
        stableSamples = resourceCount > 0 && resourceCount === previousCount ? stableSamples + 1 : 0;
        previousCount = resourceCount;
        return stableSamples;
    }, {
        timeout: 15000,
        intervals: [250, 250, 500, 500],
    }).toBeGreaterThanOrEqual(3);
}

test.describe('frontend performance smoke', () => {
    test('mobile shell exposes core performance marks and bounded assets', async ({ page }, testInfo) => {
        test.setTimeout(120000);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript(() => globalThis.performance.setResourceTimingBufferSize(2000));
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('load', { timeout: 60000 });
        await page.waitForFunction(() => {
            const browserGlobal = globalThis;
            return browserGlobal.document.readyState === 'complete'
                && browserGlobal.document.getElementById('preloader') === null
                && typeof browserGlobal.SillyTavern?.getContext === 'function'
                && Boolean(browserGlobal.NeconyanShell);
        }, null, { timeout: 60000 });
        await waitForResourceStability(page);

        const snapshot = await page.evaluate((expectedCoreAssetPaths) => {
            const browserGlobal = globalThis;
            const resources = browserGlobal.performance.getEntriesByType('resource');
            const jsBytes = resources
                .filter(entry => /\.m?js(?:\?|$)/i.test(entry.name))
                .reduce((total, entry) => total + (entry.transferSize || entry.encodedBodySize || 0), 0);
            const cssBytes = resources
                .filter(entry => /\.css(?:\?|$)/i.test(entry.name))
                .reduce((total, entry) => total + (entry.transferSize || entry.encodedBodySize || 0), 0);
            const fontRequests = resources.filter(entry => /\.(?:woff2?|ttf)(?:\?|$)/i.test(entry.name)).length;
            const coreAssetBytes = Object.fromEntries(expectedCoreAssetPaths.map(assetPath => [assetPath, 0]));

            for (const resource of resources) {
                const resourcePath = new browserGlobal.URL(resource.name).pathname;
                // Production styles use content-hashed paths; measure the same core assets in both modes.
                const assetPath = resourcePath.startsWith('/frontend-assets/')
                    ? resourcePath.replace(/^\/frontend-assets\//, '/').replace(/-[a-f0-9]{8,}(\.[a-z0-9]+)$/i, '$1')
                    : resourcePath;
                if (Object.prototype.hasOwnProperty.call(coreAssetBytes, assetPath)) {
                    coreAssetBytes[assetPath] = Math.max(
                        coreAssetBytes[assetPath],
                        resource.transferSize || resource.encodedBodySize || resource.decodedBodySize || 0,
                    );
                }
            }

            return {
                title: browserGlobal.document.title,
                hasShell: Boolean(browserGlobal.NeconyanShell),
                assetCount: resources.filter(entry => !new browserGlobal.URL(entry.name).pathname.startsWith('/api/')).length,
                jsBytes,
                cssBytes,
                fontRequests,
                coreAssetBytes,
                optionalSpeechRequests: resources.filter(entry => /\/tts\/(?:kokoro-worker|lib\/kokoro.web)\.js/.test(entry.name)).length,
                extensionPrefetches: browserGlobal.document.querySelectorAll('link[rel="prefetch"][href*="/scripts/extensions/"]').length,
                resources: resources.filter(entry => !new browserGlobal.URL(entry.name).pathname.startsWith('/api/'))
                    .map(({ name, initiatorType, transferSize, encodedBodySize, decodedBodySize }) =>
                        ({ name, initiatorType, transferSize, encodedBodySize, decodedBodySize })),
            };
        }, coreAssetPaths);

        await testInfo.attach('startup-resources', { body: JSON.stringify(snapshot, null, 2), contentType: 'application/json' });
        expect(snapshot.title).toBe('Neconyan');
        expect(snapshot.hasShell).toBe(true);
        // Native tools now include more modules than the old Neconyan fixture.
        // Keep the measured cold start bounded without truncating its timing buffer.
        // 1.5.5 loaded 997 files; 1.5.6 adds the session expiry notice, startup readiness,
        // the first-run stylesheet and the chatroom theme renderer (1001 files).
        // 1.6.0 adds Scratchpad checks, character folders, lorebook links, group 'heard' tools,
        // memory shards and the deferred What's new, slash command and macro warning sheets (1031 files).
        // 1.6.2 moves shared helpers out of the core files into their own small modules: display names,
        // chat open requests, JSON reads, sprite folders, loaded images, lorebook toolbar seats, caption text
        // and localization formatting, each imported statically by a module that already loaded at startup (1058 files).
        // Story Mode now keeps only its entry chrome at startup and loads its writing tools on first use.
        // 1.7.0 splits out small startup helpers for character cast editing, tool reply groups, assistant prefill,
        // quote contrast, chat server writes, agent/companion progress, trope guard controls and cast colour sync
        // (1084 files on an initialised profile; 1090 on a first-run profile with template seeding and tour images).
        // Group chat turns and member cards, natural lorebook activation, card exclusions, the reply recovery route,
        // PixAI editing support, single-prompt Agents and accent gradient contrast add startup modules; the PixAI
        // edit dialog loads only when opened (1108 to 1112 files on an initialised profile; 1115 on a first-run profile,
        // measured against a local preview).
        expect(snapshot.assetCount).toBeLessThan(1120);
        expect(snapshot.optionalSpeechRequests).toBe(0);
        expect(snapshot.extensionPrefetches).toBe(0);
        expect(snapshot.jsBytes).toBeGreaterThan(0);
        expect(snapshot.jsBytes).toBeLessThan(12 * 1024 * 1024);
        expect(snapshot.cssBytes).toBeGreaterThan(0);
        expect(snapshot.cssBytes).toBeLessThan(2 * 1024 * 1024);
        expect(snapshot.fontRequests).toBeLessThan(18);
        for (const assetPath of coreAssetPaths) {
            expect(snapshot.coreAssetBytes[assetPath]).toBeGreaterThan(0);
        }

        const startupResourceNames = snapshot.resources.map(entry => entry.name);
        expect(startupResourceNames.some(name => name.includes('/Neconyan-BotSearcher/client/browser.js'))).toBe(false);
        expect(startupResourceNames.some(name => name.includes('/Neconyan-Prompting-Lab/src/ui/cases-tab.js'))).toBe(false);
        for (const helper of ['neconyan-assistant-review', 'neconyan-character-draft', 'neconyan-character-create']) {
            expect(startupResourceNames.some(name => new URL(name).pathname.includes(`/scripts/${helper}`)), `${helper} loads only when its tool is used`).toBe(false);
        }
        for (const lazy of ['sandbox-controller', 'sandbox-prompt-tools', 'sandbox-state', 'sandbox-plan', 'sandbox-queue', 'sandbox-ui', 'world-info-context']) {
            expect(startupResourceNames.some(name => new URL(name).pathname.includes(`/quick-image-gen/lib/${lazy}`)), `${lazy} loads only when a picture needs it`).toBe(false);
        }
        for (const lazy of ['/neconyan-chats-archive/src/', '/Neconyan-Lorebook-Distiller/src/', '/MacroEnhanced/src/auditor/']) {
            expect(startupResourceNames.some(name => new URL(name).pathname.includes(lazy)), `${lazy} loads only when its tool is opened`).toBe(false);
        }
        // Story Mode's entry (mode button, settings drawer shell, /story) is at startup; the writing tools are not.
        expect(startupResourceNames.some(name => name.includes('/Neconyan-Story-Mode/index.js'))).toBe(true);
        expect(startupResourceNames.some(name => name.includes('/Neconyan-Story-Mode/src/shell.js'))).toBe(true);
        for (const lazy of [
            '/Neconyan-Story-Mode/src/main.js', '/Neconyan-Story-Mode/src/api.js', '/Neconyan-Story-Mode/src/start-panel.js',
            '/Neconyan-Story-Mode/src/standalone.js', '/Neconyan-Story-Mode/src/blank-timelines.js', '/Neconyan-Story-Mode/src/bundle-story.js',
            '/Neconyan-Story-Mode/src/cast-copy.js', '/Neconyan-Story-Mode/src/cast-card.js', '/Neconyan-Story-Mode/src/unsaved.js', '/Neconyan-Story-Mode/src/drafts.js', '/Neconyan-Story-Mode/workshop.css',
            '/Neconyan-Story-Mode/src/cast.js', '/Neconyan-Story-Mode/src/cast-model.js', '/Neconyan-Story-Mode/src/cast-panel.js', '/Neconyan-Story-Mode/src/cast-help.js',
            '/Neconyan-Story-Mode/src/ideas.js', '/Neconyan-Story-Mode/src/ideas-model.js', '/Neconyan-Story-Mode/src/ideas-panel.js', '/Neconyan-Story-Mode/src/ideas-help.js', '/Neconyan-Story-Mode/src/ideas-use.js',
        ]) {
            expect(startupResourceNames.some(name => name.includes(lazy)), `${lazy} loads only when Story Mode is used`).toBe(false);
        }

        const activeTabSelector = [
            '.sbpl-cases-tab', '.sbpl-presets-tab', '.sbpl-prompts-tab', '.sbpl-run-tab',
            '.sbpl-log-tab', '.sbpl-diff-tab', '.sbpl-experiment-tab', '.sbpl-ab-tab',
            '.sbpl-scenes-tab', '.sbpl-settings-tab',
        ].join(', ');

        // First-use Prompting Lab via the Extensions → Built-in settings page, then open/close full-page mode.
        await page.evaluate(() => globalThis.document.querySelector('#neconyan-tour-coachmark [data-tour-coach-skip]')?.click());
        await page.evaluate(() => globalThis.NeconyanShell.openTab('right', 'extensions'));
        await page.locator('[data-extensions-scope="built-in"]').click();
        await page.locator('.sb-extensions-tool').filter({ hasText: 'Prompting Lab' }).click();
        const drawerToggle = page.locator('#sbpl-settings .inline-drawer-toggle');
        await expect(drawerToggle).toBeVisible();
        if (await drawerToggle.getAttribute('aria-expanded') !== 'true') {
            await drawerToggle.click();
        }
        await expect(page.locator('#sbpl-settings #sbpl-workbench')).toBeVisible();
        await expect(page.locator(`#sbpl-settings #sbpl-panel > :is(${activeTabSelector})`)).toBeVisible();
        await expect(page.locator('#sbpl-settings #sbpl-panel')).not.toContainText('still being built');
        expect(await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .some(entry => entry.name.includes('/Neconyan-Prompting-Lab/src/ui/cases-tab.js')))).toBe(true);

        await page.locator('#sbpl-open-page').click();
        await expect(page.locator('#sbpl-page')).toBeVisible();
        await expect(page.locator(`#sbpl-page #sbpl-panel > :is(${activeTabSelector})`)).toBeVisible();
        await expect(page.locator('#sbpl-page #sbpl-panel')).not.toContainText('still being built');
        await page.locator('#sbpl-page .sbpl-page-close').click();
        await expect(page.locator('#sbpl-page')).toBeHidden();
        await expect(page.locator('#sbpl-settings #sbpl-workbench')).toBeInViewport();
        await expect(page.locator(`#sbpl-settings #sbpl-panel > :is(${activeTabSelector})`)).toBeInViewport();

        // First-use BotSearcher via /botsearch slash command and reuse via the import panel button.
        expect(await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .some(entry => entry.name.includes('/Neconyan-BotSearcher/client/browser.js')))).toBe(false);
        await page.evaluate(() => globalThis.SillyTavern.getContext().executeSlashCommandsWithOptions('/botsearch moon'));
        const botSearcherDialog = page.locator('dialog.popup[open] :is(.sbbs-root, .sbbs-install)');
        await expect(botSearcherDialog).toBeVisible();
        if (await page.locator('dialog.popup[open] .sbbs-root').isVisible()) {
            await expect(page.locator('#sbbs_query')).toHaveValue('moon');
        }
        await page.locator('dialog.popup[open] .popup-button-close').click();
        await expect(botSearcherDialog).toBeHidden();

        await page.evaluate(() => globalThis.document.getElementById('sbbs_import_action')?.click());
        await expect(botSearcherDialog).toBeVisible();
        await page.locator('dialog.popup[open] .popup-button-close').click();
        await expect(botSearcherDialog).toBeHidden();
        expect(await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .filter(entry => entry.name.includes('/Neconyan-BotSearcher/client/browser.js')).length)).toBe(1);

        // First-use Story Mode through its settings page: the writing tools load once and fill the drawer.
        await page.evaluate(() => globalThis.NeconyanShell.openTab('right', 'extensions'));
        await page.locator('[data-extensions-scope="built-in"]').click();
        await page.locator('.sb-extensions-tool').filter({ hasText: 'Meownuscript' }).click();
        const storyDrawer = page.locator('.neconyan-included-tool-content #sbstory-settings');
        await expect(storyDrawer).toContainText(/Turn this chat into a story|Stop treating this chat as a story/);
        expect(await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .some(entry => entry.name.includes('/Neconyan-Story-Mode/src/main.js')))).toBe(true);
        await page.evaluate(() => globalThis.NeconyanShell.openTab('right', 'extensions'));
        await page.locator('[data-extensions-scope="built-in"]').click();
        await page.locator('.sb-extensions-tool').filter({ hasText: 'Meownuscript' }).click();
        await expect(storyDrawer).toContainText(/Turn this chat into a story|Stop treating this chat as a story/);
        expect(await page.evaluate(() => globalThis.performance.getEntriesByType('resource')
            .filter(entry => entry.name.includes('/Neconyan-Story-Mode/src/main.js')).length)).toBe(1);
    });
});
