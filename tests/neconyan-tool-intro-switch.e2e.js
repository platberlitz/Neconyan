/* global document, window */
import { expect as baseExpect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const expect = baseExpect.configure({ timeout: 20000 });

function switchToChatArchiveAndSnapshot(page) {
    return page.evaluate(() => {
        const opened = window.NeconyanShell.openIncludedTool('neconyan-chats-archive');
        const root = document.getElementById('user-settings-block');
        const heading = root?.querySelector('.neconyan-included-tool-heading');
        const host = root?.querySelector('.neconyan-included-tool-page');
        const headerIntro = root?.querySelector('.neconyan-shell-page-intro');
        return {
            opened,
            title: root?.querySelector('.sb-shell-title')?.textContent?.trim() ?? '',
            introCount: heading?.querySelectorAll('.neconyan-tool-page-intro').length ?? -1,
            inviteCount: heading?.querySelectorAll('.neconyan-tool-tour-invite').length ?? -1,
            hostKey: host?.dataset.toolPage ?? null,
            rootKey: root?.dataset.toolPage ?? null,
            headerIntroEmpty: headerIntro ? headerIntro.childElementCount === 0 : false,
            headerIntroKey: headerIntro?.dataset.toolPage ?? null,
            tourCount: document.querySelectorAll('#neconyan-tool-tour').length,
            unavailableCount: root?.querySelectorAll('.neconyan-included-tool-unavailable').length ?? -1,
        };
    });
}

test('switching included tools clears the previous tool intro and invite immediately', async ({ app }) => {
    test.setTimeout(300000);
    const account = await app.account({
        contextOptions: { viewport: { width: 1280, height: 900 } },
        configureSettings(saved) {
            saved.power_user.experimental_macro_engine = true;
        },
    });
    try {
        const page = await account.open({ workspace: false, readyTimeout: 120000 });
        await page.locator('#me-settings-drawer').waitFor({ state: 'attached', timeout: 60000 });

        await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/MacroEnhanced'));
        const macroIntro = page.locator('#user-settings-block .neconyan-included-tool-page[data-tool-page="macro-enhanced"] .neconyan-tool-page-intro');
        await expect(macroIntro).toBeVisible();
        await macroIntro.locator('.neconyan-tool-tour-button').click();
        await expect(page.locator('#neconyan-tool-tour')).toBeVisible();

        const afterMacro = await switchToChatArchiveAndSnapshot(page);
        expect(afterMacro).toEqual({
            opened: true,
            title: 'Chat Archive',
            introCount: 0,
            inviteCount: 0,
            hostKey: '',
            rootKey: '',
            headerIntroEmpty: true,
            headerIntroKey: '',
            tourCount: 0,
            unavailableCount: 0,
        });

        await page.evaluate(() => window.NeconyanShell.openIncludedTool('quick-image-gen'));
        await expect(page.locator('#user-settings-block .neconyan-shell-page-intro')).toHaveAttribute('data-tool-page', 'quick-image-gen');
        await expect(page.locator('#user-settings-block .neconyan-included-tool-heading .neconyan-tool-tour-invite')).toBeVisible();

        const afterQig = await switchToChatArchiveAndSnapshot(page);
        expect(afterQig).toEqual({
            opened: true,
            title: 'Chat Archive',
            introCount: 0,
            inviteCount: 0,
            hostKey: '',
            rootKey: '',
            headerIntroEmpty: true,
            headerIntroKey: '',
            tourCount: 0,
            unavailableCount: 0,
        });

        await page.evaluate(() => window.NeconyanShell.openIncludedTool('regex'));
        await expect(page.locator('#user-settings-block .neconyan-shell-page-intro')).toHaveAttribute('data-tool-page', 'regex');
        await expect(page.locator('#user-settings-block .sb-shell-header .neconyan-tool-page-description')).toBeVisible();
    } finally {
        await account.context.close().catch(() => {});
    }
});
