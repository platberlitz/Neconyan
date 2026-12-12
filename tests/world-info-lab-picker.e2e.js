/* global document, getComputedStyle, window */
/* eslint-disable playwright/no-standalone-expect -- Shared helper assertions run inside test blocks. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { selectSampleCharacter } from './chat-scroll-regression-helpers.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(300000);

const SHELL_STYLES = [
    'calico',
    'windows-aero',
    'macos-minimal',
    'clean-minimal',
    'cozy-warm',
    'hypr-glow',
    'slate-flat',
    'kittyless',
    'windows-98',
    'windows-xp',
    'starlight-conservatory',
    'sunken-reef',
];

const GARDEN_BOOK = {
    entries: {
        3: { uid: 3, key: ['earth'], comment: 'Earth', content: 'Earth is blue.' },
    },
};

const FOREST_BOOK = {
    entries: {
        5: { uid: 5, key: ['pine'], comment: 'Pine', content: 'Pine needles scent the trail.' },
    },
};

const HOME_BOOK = {
    entries: {
        7: { uid: 7, key: ['hearth'], comment: 'Hearth', content: 'The hearth glows warm.' },
    },
};

async function openWorldInfoLabFromMenu(page) {
    await page.evaluate(async () => {
        const { mountRuntimeUi } = await import('/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/ui/runtime.js');
        mountRuntimeUi();
        document.getElementById('sbwil-menu-item').click();
    });
    const dialog = page.locator('#sbwil-page');
    await expect(dialog).toBeVisible();
    return dialog;
}

async function waitForScanSubmit(page, action) {
    const pending = page.waitForResponse(response => (
        response.url().endsWith('/api/labs/submit')
        && response.request().method() === 'POST'
        && response.request().postDataJSON()?.kind === 'world-info.scan'
    ));
    await action();
    const response = await pending;
    expect(response.status(), await response.text()).toBe(202);
    return response.json();
}

async function measureCompositedContrast(locator) {
    return locator.evaluate(async (element) => {
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d');
        const isDark = getComputedStyle(document.documentElement).colorScheme === 'dark';
        ctx.fillStyle = isDark ? 'rgb(32, 38, 40)' : 'rgb(245, 245, 245)';
        ctx.fillRect(0, 0, 1, 1);

        const chain = [];
        for (let node = element; node; node = node.parentElement) {
            chain.unshift(node);
        }
        for (const node of chain) {
            const bg = getComputedStyle(node).backgroundColor;
            if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
                ctx.fillStyle = bg;
                ctx.fillRect(0, 0, 1, 1);
            }
        }
        const bgChannels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
        const fg = getComputedStyle(element).color;
        ctx.fillStyle = fg;
        ctx.fillRect(0, 0, 1, 1);
        const fgChannels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
        return contrastRatio(fgChannels, bgChannels);
    });
}

for (const phone of [false, true]) {
    const device = phone ? 'phone' : 'desktop';

    test(`${device} zero-binding scan, persistence, Current chat mode, and picker controls`, async ({ app }) => {
        const account = await app.account({
            phone,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
            configureSettings: (saved) => {
                saved.firstRun = false;
                saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
                saved.world_info = { globalSelect: [] };
            },
        });
        if (phone) await installIPhoneSafari(account.context);
        await account.post('/api/worldinfo/edit', { name: 'Forest', data: FOREST_BOOK });
        await account.post('/api/worldinfo/edit', { name: 'Garden', data: GARDEN_BOOK });
        await account.post('/api/worldinfo/edit', { name: 'Home', data: HOME_BOOK });

        const page = await account.open({ workspace: false, timeout: 60000 });
        if (phone) await applyIOSOnlyCss(page);

        const lab = await openWorldInfoLabFromMenu(page);
        const picker = lab.locator('#sbwil-book-picker');
        const attachButton = lab.getByRole('button', { name: 'Attach', exact: true });
        const clearButton = lab.getByRole('button', { name: 'Clear attached', exact: true });
        const includeActive = lab.getByRole('checkbox', { name: 'Also include Neconyan\'s active lorebooks', exact: true });

        await expect(clearButton).toBeHidden();
        await expect(includeActive).toBeHidden();
        await expect(picker.locator('option')).toHaveCount(3);
        for (const option of await picker.locator('option').all()) {
            await expect(option).toHaveAttribute('data-i18n-ignore', '');
        }

        // Attach Garden and scan pasted text with zero Neconyan active bindings.
        await picker.selectOption('Garden');
        await attachButton.click();
        await expect(clearButton).toBeVisible();
        await expect(includeActive).toBeVisible();
        await expect(includeActive).not.toBeChecked();
        await expect(lab.locator('.sbwil-attached-chip')).toHaveCount(1);
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Garden']);
        await expect(lab.locator('.sbwil-attached-name')).toHaveAttribute('data-i18n-ignore', '');

        await lab.getByRole('radio', { name: 'Pasted text', exact: true }).check();
        await lab.locator('#sbwil-pasted-text').fill('Earth');
        const firstScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(firstScan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete: 1 entry activated.');
        await expect(lab.locator('.sbwil-scanned-books')).toContainText('Lorebooks scanned: Garden');
        await expect(lab.locator('.sbwil-scanned-books [data-i18n-ignore]')).toHaveText('Garden');

        // Active global settings remain untouched.
        const savedAfterScan = JSON.parse((await account.post('/api/settings/get')).settings);
        expect(savedAfterScan.world_info?.globalSelect ?? []).toEqual([]);

        // Close and reopen: Garden persists. Attach Forest and scan both.
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();
        await expect(lab).toBeHidden();
        await openWorldInfoLabFromMenu(page);
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Garden']);

        await picker.selectOption('Forest');
        const debouncedAttachSave = page.waitForResponse(response => (
            response.url().endsWith('/api/settings/save') && response.ok()
        ));
        await attachButton.click();
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Garden', 'Forest']);
        await lab.locator('#sbwil-pasted-text').fill('Earth and pine');
        const bothScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(bothScan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete: 2 entries activated.');
        await debouncedAttachSave;
        await expect(lab.locator('.sbwil-stale-notice')).toHaveCount(0);

        // Remove Garden chip -> only Forest scans.
        await lab.getByRole('button', { name: 'Remove Garden', exact: true }).click();
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Forest']);
        const forestOnlyScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(forestOnlyScan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete: 1 entry activated.');
        await expect(lab.locator('.sbwil-scanned-books')).toContainText('Forest');

        // Enable a global lorebook, verify override vs includeActiveBooks, then Clear attached.
        await page.evaluate(async () => {
            const wi = await import('/scripts/world-info.js');
            wi.selected_world_info.splice(0, wi.selected_world_info.length, 'Garden');
            Object.assign(wi.world_info, { globalSelect: ['Garden'] });
            const { eventSource, event_types } = await import('/scripts/events.js');
            await eventSource.emit(event_types.WORLDINFO_SETTINGS_UPDATED);
            const core = await import('/script.js');
            if (!await core.saveSettings(0, { returnResult: true })) {
                throw new Error('Failed to save global lorebook selection.');
            }
        });
        await includeActive.check();
        await page.evaluate(async () => {
            const core = await import('/script.js');
            if (!await core.saveSettings(0, { returnResult: true })) {
                throw new Error('Failed to save includeActiveBooks.');
            }
        });
        const combinedScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(combinedScan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete: 2 entries activated.');

        await clearButton.click();
        await expect(lab.locator('.sbwil-attached-chip')).toHaveCount(0);
        await expect(clearButton).toBeHidden();
        await expect(includeActive).toBeHidden();
        await expect(lab.locator('.sbwil-books-hint [data-i18n-ignore]')).toHaveText('Garden');

        // Clear global selection and verify Current chat mode works with attached Garden only.
        await page.evaluate(async () => {
            const wi = await import('/scripts/world-info.js');
            wi.selected_world_info.splice(0, wi.selected_world_info.length);
            Object.assign(wi.world_info, { globalSelect: [] });
            const { eventSource, event_types } = await import('/scripts/events.js');
            await eventSource.emit(event_types.WORLDINFO_SETTINGS_UPDATED);
            const core = await import('/script.js');
            if (!await core.saveSettings(0, { returnResult: true })) {
                throw new Error('Failed to clear global lorebook selection.');
            }
        });
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();
        await account.post('/api/worldinfo/edit', { name: 'LateBook', data: GARDEN_BOOK });
        await page.evaluate(() => window.NeconyanNativeTools.activate('third-party/Neconyan-WorldInfo-Lab'));
        await expect(lab).toBeVisible();
        await picker.selectOption({ label: 'LateBook' });
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();
        await selectSampleCharacter(page);
        await page.evaluate(async () => {
            const core = await import('/script.js');
            core.chat.push({ name: 'User', is_user: true, mes: 'Tell me about the earth.' });
            await core.saveChat();
        });
        await openWorldInfoLabFromMenu(page);
        await picker.selectOption('Garden');
        await attachButton.click();
        await lab.getByRole('radio', { name: 'Current chat', exact: true }).check();
        const chatScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(chatScan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete: 1 entry activated.');
        await expect(lab.locator('.sbwil-scanned-books')).toContainText('Garden');
    });

    test(`${device} open-book pre-selection gating, live events, missing badge, drawer, and contrast across 12 Shell Styles`, async ({ app }) => {
        const account = await app.account({
            phone,
            contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {},
            configureSettings: (saved) => {
                saved.firstRun = false;
                saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
                saved.world_info = { globalSelect: [] };
            },
        });
        if (phone) await installIPhoneSafari(account.context);
        await account.post('/api/worldinfo/edit', { name: 'Alpha', data: GARDEN_BOOK });
        await account.post('/api/worldinfo/edit', { name: 'Forest', data: FOREST_BOOK });
        await account.post('/api/worldinfo/edit', { name: 'Garden', data: GARDEN_BOOK });

        const page = await account.open({ workspace: false, timeout: 60000 });
        if (phone) await applyIOSOnlyCss(page);

        // Open Lorebooks library.
        if (phone) await page.locator('#sb-hamburger').click();
        await page.locator('#neconyan-workspace-rail [data-neconyan-route="lorebooks"]').click();
        const library = page.locator('#neconyan-lorebook-library');
        await expect(library).toHaveAttribute('data-view', 'library');
        const notNow = library.getByRole('button', { name: 'Not now', exact: true });
        if (await notNow.isVisible()) await notNow.click();

        // Library view -> no book pre-selected (defaults to first: Alpha).
        const lorebooksBtn = library.getByRole('button', { name: 'World Info Lab', exact: true });
        await lorebooksBtn.click();
        const lab = page.locator('#sbwil-page');
        const picker = lab.locator('#sbwil-book-picker');
        await expect(lab).toBeVisible();
        await expect(picker).toHaveValue('Alpha');
        await expect(lab.locator('.sbwil-attached-chip')).toHaveCount(0);
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();

        // Open Garden in Lorebooks -> pre-selects Garden (not auto-attached).
        await page.getByRole('button', { name: 'Open Garden', exact: true }).click();
        await expect(library).toHaveAttribute('data-view', 'book');
        await expect(library.locator('.neconyan-lorebook-selected')).toContainText('Garden');
        await lorebooksBtn.click();
        await expect(picker).toHaveValue('Garden');
        await expect(lab.locator('.sbwil-attached-chip')).toHaveCount(0);
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();

        // Switch to Forest -> pre-selects Forest.
        await library.getByRole('button', { name: 'Back to library', exact: true }).click();
        await expect(library).toHaveAttribute('data-view', 'library');
        await page.getByRole('button', { name: 'Open Forest', exact: true }).click();
        await expect(library).toHaveAttribute('data-view', 'book');
        await expect(library.locator('.neconyan-lorebook-selected')).toContainText('Forest');
        await lorebooksBtn.click();
        await expect(picker).toHaveValue('Forest');
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();

        // Close right drawer WITHOUT returning to library -> opening from menu does NOT leak Forest.
        await page.evaluate(() => window.NeconyanShell.closeWorkspace());
        await openWorldInfoLabFromMenu(page);
        await expect(picker).toHaveValue('Alpha');
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();

        // Return to library from Forest -> clicking Lorebooks Lab button does NOT pre-select Forest.
        if (phone) await page.locator('#sb-hamburger').click();
        await page.locator('#neconyan-workspace-rail [data-neconyan-route="lorebooks"]').click();
        await library.getByRole('button', { name: 'Back to library', exact: true }).click();
        await expect(library).toHaveAttribute('data-view', 'library');
        await lorebooksBtn.click();
        await expect(picker).toHaveValue('Alpha');

        // Stability on neconyan:lorebooks-updated (same DOM option, keeps user value, no stale notice, preserves Batch preview).
        await lab.locator('#sbwil-tab-batch').click();
        await expect(lab.locator('#sbwil-panel-batch')).toBeVisible();
        await lab.locator('#sbwil-panel-batch').getByLabel('Lorebook', { exact: true }).selectOption('Garden');
        await expect(lab.locator('#sbwil-panel-batch .sbwil-status')).toContainText('Loaded "Garden"');
        await lab.locator('#sbwil-panel-batch').getByLabel('Exact text to find', { exact: true }).fill('blue');
        await lab.locator('#sbwil-panel-batch').getByRole('button', { name: 'Preview changes', exact: true }).click();
        await expect(lab.locator('#sbwil-panel-batch .sbwil-preview-count')).toContainText('1 entry would change.');

        await lab.locator('#sbwil-tab-scan').click();
        await picker.selectOption('Garden');
        await lab.getByRole('button', { name: 'Attach', exact: true }).click();
        await lab.getByRole('radio', { name: 'Pasted text', exact: true }).check();
        await lab.locator('#sbwil-pasted-text').fill('Earth');
        const scan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(scan.job.id);
        await expect(lab.locator('#sbwil-panel-scan')).toContainText('Scan complete');

        await picker.selectOption('Forest');
        const preserved = await page.evaluate(() => {
            const select = document.getElementById('sbwil-book-picker');
            const firstOption = select.options[0];
            window.dispatchEvent(new CustomEvent('neconyan:lorebooks-updated'));
            return {
                sameOption: select.options[0] === firstOption,
                value: select.value,
            };
        });
        expect(preserved).toEqual({ sameOption: true, value: 'Forest' });
        await expect(lab.locator('#sbwil-panel-scan .sbwil-stale-notice')).toHaveCount(0);
        await lab.locator('#sbwil-tab-batch').click();
        await expect(lab.locator('#sbwil-panel-batch .sbwil-preview-count')).toContainText('1 entry would change.');

        // Live WORLDINFO_RENAMED and WORLDINFO_DELETED updates.
        await lab.locator('#sbwil-tab-scan').click();
        await page.evaluate(async () => {
            const { eventSource, event_types } = await import('/scripts/events.js');
            await eventSource.emit(event_types.WORLDINFO_RENAMED, 'Garden', 'Meadow');
        });
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Meadow']);
        await page.evaluate(async () => {
            const { eventSource, event_types } = await import('/scripts/events.js');
            await eventSource.emit(event_types.WORLDINFO_DELETED, 'Meadow');
        });
        await expect(lab.locator('.sbwil-attached-chip')).toHaveCount(0);

        // Save test from Lab-attached scan and replay with globalSelect: [].
        await picker.selectOption('Garden');
        await lab.getByRole('button', { name: 'Attach', exact: true }).click();
        const savedBaseScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(savedBaseScan.job.id);

        // Seed GhostBook alongside Garden to verify (missing) chip + Saved Tests filtering + 12 Shell Styles contrast.
        await page.evaluate(async () => {
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings.NeconyanWorldInfoLab.attachedBooks = ['Garden', 'GhostBook'];
            const { mountRuntimeUi } = await import('/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/ui/runtime.js');
            mountRuntimeUi().refresh('settings-updated');
        });
        await expect(lab.locator('.sbwil-attached-name')).toHaveText(['Garden', 'GhostBook']);
        await expect(lab.locator('.sbwil-attached-missing')).toHaveText(['(missing)']);

        // Assert data-i18n-ignore on Saved Tests, Batch Edit, Health, and check GhostBook exclusion in Saved Tests.
        await lab.locator('#sbwil-tab-tests').click();
        const testsPanel = lab.locator('#sbwil-panel-tests');
        const storeSelect = testsPanel.getByLabel('Lorebook for saved test');
        await expect(storeSelect.locator('option', { hasText: 'Garden' })).toHaveAttribute('data-i18n-ignore', '');
        await expect(storeSelect.locator('option', { hasText: 'GhostBook' })).toHaveCount(0);

        await lab.locator('#sbwil-tab-batch').click();
        const batchSelect = lab.locator('#sbwil-panel-batch').getByLabel('Lorebook', { exact: true });
        await expect(batchSelect.locator('option', { hasText: 'Garden' })).toHaveAttribute('data-i18n-ignore', '');

        await lab.locator('#sbwil-tab-health').click();
        const healthSelect = lab.locator('#sbwil-panel-health').getByLabel('Lorebook to check');
        await expect(healthSelect.locator('option', { hasText: 'Garden' })).toHaveAttribute('data-i18n-ignore', '');

        // Save and replay the Lab-attached scan test.
        await lab.locator('#sbwil-tab-scan').click();
        await lab.getByRole('button', { name: 'Remove GhostBook', exact: true }).click();
        const replayBaseScan = await waitForScanSubmit(page, () => lab.getByRole('button', { name: 'Run scan', exact: true }).click());
        await account.settled(replayBaseScan.job.id);
        await lab.locator('#sbwil-tab-tests').click();
        await testsPanel.locator('.sbwil-test-name input').fill('Direct picker test');
        await storeSelect.selectOption('Garden');
        await testsPanel.locator('.sbwil-test-consent input').check();
        const savePending = page.waitForResponse(response => response.url().endsWith('/api/labs/submit')
            && response.request().postDataJSON()?.kind === 'world-info.case');
        await testsPanel.getByRole('button', { name: 'Preview saving displayed scan as test', exact: true }).click();
        const saveJob = await (await savePending).json();
        await account.settled(saveJob.job.id);
        const applyPending = page.waitForResponse(response => response.url().endsWith('/api/labs/submit')
            && response.request().postDataJSON()?.kind === 'apply');
        await testsPanel.getByRole('button', { name: 'Apply reviewed test change', exact: true }).click();
        const applyJob = await (await applyPending).json();
        await account.settled(applyJob.job.id);
        const runPending = page.waitForResponse(response => response.url().endsWith('/api/labs/submit')
            && response.request().postDataJSON()?.kind === 'world-info.tests');
        await testsPanel.getByRole('button', { name: 'Run selected test', exact: true }).click();
        const runJob = await (await runPending).json();
        await account.settled(runJob.job.id);
        await expect(testsPanel.locator('.sbwil-status')).toContainText('matched');

        // Re-seed GhostBook alongside Garden for geometry, phone tap targets, and 12-Shell-Style contrast check.
        await lab.locator('#sbwil-tab-scan').click();
        await page.evaluate(async () => {
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings.NeconyanWorldInfoLab.attachedBooks = ['Garden', 'GhostBook'];
            const { mountRuntimeUi } = await import('/scripts/extensions/third-party/Neconyan-WorldInfo-Lab/src/ui/runtime.js');
            mountRuntimeUi().refresh('settings-updated');
        });
        await expect(lab.locator('.sbwil-attached-missing')).toHaveText(['(missing)']);

        const overflow = await page.evaluate(() => ({
            doc: document.documentElement.scrollWidth - window.innerWidth,
            page: document.getElementById('sbwil-page').scrollWidth - document.getElementById('sbwil-page').clientWidth,
        }));
        expect(overflow.doc).toBeLessThanOrEqual(1);
        expect(overflow.page).toBeLessThanOrEqual(1);

        if (phone) {
            for (const target of [
                picker,
                lab.getByRole('button', { name: 'Attach', exact: true }),
                lab.getByRole('button', { name: 'Clear attached', exact: true }),
                lab.locator('.sbwil-attached-remove').first(),
            ]) {
                const box = await target.boundingBox();
                expect(box.height).toBeGreaterThanOrEqual(44);
            }
            const cbBox = await lab.locator('.sbwil-include-active input[type=checkbox]').boundingBox();
            expect(Math.abs(cbBox.width - cbBox.height)).toBeLessThanOrEqual(4);
        }

        try {
            for (const style of SHELL_STYLES) {
                await page.evaluate(async (nextStyle) => {
                    document.documentElement.dataset.sbTheme = nextStyle;
                    document.querySelectorAll('link[data-sb-shell-style], #wil-picker-style-fixture').forEach(link => link.remove());
                    if (nextStyle !== 'calico') {
                        const link = document.createElement('link');
                        link.id = 'wil-picker-style-fixture';
                        link.rel = 'stylesheet';
                        link.href = `/css/shell-styles/${nextStyle}.css`;
                        await new Promise((resolve, reject) => {
                            link.onload = resolve;
                            link.onerror = reject;
                            document.head.append(link);
                        });
                    }
                }, style);
                if (phone) await applyIOSOnlyCss(page, { inPlace: true });

                for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                    await page.locator('#themes').selectOption({ label: theme }, { force: true });
                    for (const accent of [null, 'Mint Glass', 'Plum Wine']) {
                        if (accent) {
                            await page.locator(`.sb-accent-profile-apply[title="Apply ${accent}"]`).evaluate(node => node.click());
                        }
                        for (const [label, locator] of [
                            ['Attach', lab.getByRole('button', { name: 'Attach', exact: true })],
                            ['Clear attached', lab.getByRole('button', { name: 'Clear attached', exact: true })],
                            ['chip name', lab.locator('.sbwil-attached-name').first()],
                            ['missing badge', lab.locator('.sbwil-attached-missing').first()],
                            ['remove button', lab.locator('.sbwil-attached-remove').first()],
                        ]) {
                            await expect.poll(() => measureCompositedContrast(locator), {
                                message: `${style} / ${theme} / ${accent || 'default'} / ${label}`,
                            }).toBeGreaterThanOrEqual(4.5);
                        }
                    }
                }
            }
        } finally {
            await page.evaluate(() => {
                document.documentElement.dataset.sbTheme = 'calico';
                document.querySelectorAll('#wil-picker-style-fixture').forEach(link => link.remove());
            });
            await page.locator('#themes').selectOption({ label: 'Neconyan Calico Dark' }, { force: true });
        }

        // Verify drawer layout inside Included Tool / Extensions (#sbwil-settings).
        await lab.getByRole('button', { name: 'Close workspace', exact: true }).click();
        await page.evaluate(() => window.NeconyanShell.openIncludedTool('third-party/Neconyan-WorldInfo-Lab'));
        const drawer = page.locator('#sbwil-settings');
        await expect(drawer).toBeVisible();
        await expect(drawer.locator('#sbwil-settings-content')).toBeVisible();
        const drawerPicker = drawer.locator('#sbwil-book-picker');
        await expect(drawerPicker).toBeVisible();
        const drawerRect = await drawer.evaluate(node => ({
            overflow: node.scrollWidth - node.clientWidth,
            pickerWidth: node.querySelector('#sbwil-book-picker').getBoundingClientRect().width,
            pickerHeight: node.querySelector('#sbwil-book-picker').getBoundingClientRect().height,
        }));
        expect(drawerRect.overflow).toBeLessThanOrEqual(1);
        expect(drawerRect.pickerWidth).toBeGreaterThan(150);
        if (phone) {
            expect(drawerRect.pickerHeight).toBeGreaterThanOrEqual(44);
        }
    });
}
