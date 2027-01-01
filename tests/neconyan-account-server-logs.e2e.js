/* global document, window, getComputedStyle */
import { mkdirSync, readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

const screenshotDir = fileURLToPath(new URL('../output/playwright/neconyan-audit/account-server-reviewed', import.meta.url));
mkdirSync(screenshotDir, { recursive: true });
const lightTheme = JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico.json', import.meta.url), 'utf8'));
const serverPanelRequested = new WeakSet();

test.use({ viewport: { width: 320, height: 900 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
test.setTimeout(120000);
let pageErrors;
test.beforeEach(({ page }) => {
    pageErrors = [];
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => pageErrors.push(error.message));
});
test.afterEach(() => expect(pageErrors).toEqual([]));

const accountFixture = {
    handle: 'default-user',
    name: 'Neco User',
    admin: true,
    created: '2026-09-12T00:00:00.000Z',
    password: true,
    avatar: 'img/neconyan-persona.png',
};

const serverStatusFixture = {
    runtime: 'Node.js 22',
    configPath: '/isolated/config.yaml',
    installPath: '/isolated/neconyan',
    dataPath: '/isolated/data/default-user',
    version: { pkgVersion: '1.0.0', gitBranch: 'staging', gitRevision: 'abc1234' },
    repository: {
        supported: true,
        isRepo: true,
        branch: 'staging',
        displayBranch: 'staging',
        trackingBranch: 'origin/staging',
        currentCommit: 'abc1234',
        ahead: 0,
        behind: 2,
        canUpdate: false,
        hasLocalChanges: true,
        autoStash: false,
        changedFilesCount: 1,
        changedFiles: [{ path: 'working-tree.txt' }],
        message: 'This checkout has local changes.',
    },
    release: null,
};

const logEntries = [
    { id: 1, timestamp: 1726100000000, stream: 'stdout', message: 'Started Neconyan.' },
    { id: 2, timestamp: 1726100001000, stream: 'stderr', message: 'A'.repeat(320) },
];

async function installFailClosedRoutes(page, { light = false, delayLogs = false, logsMode = 'entries', serverMode = 'dirty', password = true, folderPaths = {}, memorySupported = true } = {}) {
    let envelopePromise;
    let storedSettings;
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const envelope = await (envelopePromise ??= route.fetch().then(response => response.json()));
        if (!storedSettings) {
            storedSettings = JSON.parse(envelope.settings);
            storedSettings.accountStorage = { ...storedSettings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
            if (light) {
                const { name, ...theme } = lightTheme;
                Object.assign(storedSettings.power_user, theme, { theme: name });
            }
        }
        await route.fulfill({ json: { ...envelope, settings: JSON.stringify(storedSettings) } });
    });
    await page.route('**/api/settings/save', async route => {
        const request = route.request();
        let body = request.postDataBuffer();
        if (request.headers()['content-encoding'] === 'gzip') body = gunzipSync(body);
        const payload = JSON.parse(body.toString());
        const version = Math.max(Date.now(), Number(payload._version || 0) + 1);
        const settingsRevision = Number(payload._settingsRevision || 0) + 1;
        storedSettings = { ...payload, _version: version, _settingsRevision: settingsRevision };
        await route.fulfill({ json: { result: 'ok', version, settingsRevision } });
    });
    await page.route('**/api/users/me', route => route.fulfill({ json: { ...accountFixture, password } }));
    await page.route('**/api/operations/records?*', route => route.fulfill({ json: [] }));
    await page.route('**/api/operations/recovery', route => route.fulfill({ json: [] }));
    for (const pattern of [
        '**/api/users/reset*',
        '**/api/users/backup*',
        '**/api/users/change-password*',
        '**/api/users/change-avatar*',
        '**/api/cookies/clear',
    ]) {
        await page.route(pattern, () => { throw new Error(`Unexpected account mutation: ${pattern}`); });
    }
    await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, () => {
        throw new Error('Unexpected model request during account/server/log UI test');
    });

    let logsRequests = 0;
    let failNextStatus = false;
    let configMtime = 1;
    let configContent = 'logging:\n  minLogLevel: 1\n';
    let memoryConfiguredMb = null;
    let thumbnailSettings = { enabled: true, format: 'png', quality: 100, dimensions: { bg: [240, 135], avatar: [864, 1280], persona: [864, 1280] } };
    let thumbnailMobileSettings = { enabled: true, format: 'jpg', quality: 82, dimensions: { bg: [240, 135], avatar: [320, 480], persona: [320, 480] } };
    await page.route('**/api/server-admin/**', async route => {
        const endpoint = new URL(route.request().url()).pathname;
        if (endpoint === '/api/server-admin/crash-reports/status') {
            await route.fulfill({ json: { latest: null } });
            return;
        }
        if (endpoint === '/api/server-admin/status') {
            // The startup update notice must not consume a panel's planned failure.
            if (!serverPanelRequested.has(page)) {
                await route.fulfill({ status: 403, json: { error: 'Automatic update checks are disabled in this fixture.' } });
                return;
            }
            // Keep the initial failure until the explicit retry, even if a background check arrives late.
            const initialFailure = serverMode === 'initial-503' && route.request().postDataJSON()?.forceRefresh !== true;
            if ((serverMode === 'retry' && failNextStatus) || initialFailure) {
                failNextStatus = false;
                await route.fulfill({ status: 503, json: { error: 'Server status is temporarily unavailable.' } });
                return;
            }
            const status = structuredClone(serverStatusFixture);
            Object.assign(status, folderPaths);
            if (serverMode === 'retry') {
                Object.assign(status.repository, { canUpdate: true, hasLocalChanges: false, changedFilesCount: 0, changedFiles: [], message: 'An update is available.' });
            } else {
                status.repository.changedFilesCount = 12;
                status.repository.changedFiles = Array.from({ length: 12 }, (_, index) => ({ path: `public/scripts/long-nested-directory/changed-workspace-file-${index}.js` }));
            }
            await route.fulfill({ json: status });
            return;
        }
        if (endpoint === '/api/server-admin/branches') {
            await route.fulfill({ json: { branches: ['staging'] } });
            return;
        }
        if (endpoint === '/api/server-admin/config/get') {
            if (serverMode === 'initial-503') await new Promise(resolve => setTimeout(resolve, 300));
            await route.fulfill({ json: { path: '/isolated/config.yaml', content: configContent, lastModifiedMs: configMtime } });
            return;
        }
        if (endpoint === '/api/server-admin/config/save') {
            const payload = route.request().postDataJSON();
            if (Number.isFinite(Number(payload?.expectedLastModifiedMs)) && Number(payload.expectedLastModifiedMs) !== configMtime) {
                await route.fulfill({ status: 409, json: { error: 'config.yaml changed on disk. Reload it before saving again.' } });
                return;
            }
            configContent = String(payload?.content ?? configContent);
            configMtime += 1;
            await route.fulfill({ json: { ok: true, restarting: false, path: '/isolated/config.yaml', lastModifiedMs: configMtime, message: 'Config saved. Restart the server to apply changes.' } });
            return;
        }
        if (endpoint === '/api/server-admin/config/chat-completions/get') {
            await route.fulfill({ json: { settings: {}, lastModifiedMs: configMtime } });
            return;
        }
        if (endpoint === '/api/server-admin/config/thumbnail-settings/get') {
            await route.fulfill({ json: {
                settings: thumbnailSettings,
                mobileSettings: thumbnailMobileSettings,
                lastModifiedMs: configMtime,
            } });
            return;
        }
        if (endpoint === '/api/server-admin/config/thumbnail-settings/save') {
            const payload = route.request().postDataJSON();
            if (Number.isFinite(Number(payload?.expectedLastModifiedMs)) && Number(payload.expectedLastModifiedMs) !== configMtime) {
                await route.fulfill({ status: 409, json: { error: 'config.yaml changed on disk. Reload it before saving again.' } });
                return;
            }
            thumbnailSettings = payload?.settings ?? thumbnailSettings;
            thumbnailMobileSettings = payload?.mobileSettings ?? thumbnailMobileSettings;
            configMtime += 1;
            await route.fulfill({ json: {
                ok: true,
                path: '/isolated/config.yaml',
                lastModifiedMs: configMtime,
                settings: thumbnailSettings,
                mobileSettings: thumbnailMobileSettings,
                cleared: null,
                message: 'Thumbnail settings saved. New thumbnails will use these values.',
            } });
            return;
        }
        if (endpoint === '/api/server-admin/config/memory/get') {
            await route.fulfill({ json: {
                path: '/isolated/config.yaml',
                supported: memorySupported,
                configuredMb: memoryConfiguredMb,
                heapLimitMb: memorySupported ? 4096 : null,
                totalMemoryMb: 16384,
                presetsMb: [1536, 2048, 3072, 4096, 6144, 8192],
                supervised: true,
                externalOverride: false,
                canRestart: true,
                host: memorySupported ? '' : 'android',
                lastModifiedMs: configMtime,
            } });
            return;
        }
        if (endpoint === '/api/server-admin/config/memory/save') {
            const payload = route.request().postDataJSON();
            if (Number.isFinite(Number(payload?.expectedLastModifiedMs)) && Number(payload.expectedLastModifiedMs) !== configMtime) {
                await route.fulfill({ status: 409, json: { error: 'config.yaml changed on disk. Reload it before saving again.' } });
                return;
            }
            memoryConfiguredMb = payload?.maxOldSpaceSizeMb ?? null;
            configMtime += 1;
            await route.fulfill({ json: {
                ok: true,
                restarting: false,
                path: '/isolated/config.yaml',
                lastModifiedMs: configMtime,
                maxOldSpaceSizeMb: memoryConfiguredMb,
                supported: memorySupported,
                configuredMb: memoryConfiguredMb,
                heapLimitMb: 4096,
                totalMemoryMb: 16384,
                presetsMb: [1536, 2048, 3072, 4096, 6144, 8192],
                supervised: true,
                externalOverride: false,
                canRestart: true,
                host: '',
                message: 'Server memory limit saved. Restart the server to apply changes.',
            } });
            return;
        }
        if (endpoint === '/api/server-admin/logs') {
            logsRequests++;
            if (delayLogs) await delayLogs;
            if (logsMode === 'initial-503' && logsRequests === 1) {
                await route.fulfill({ status: 503, json: { error: 'Logs are temporarily unavailable.' } });
                return;
            }
            if (logsMode === 'empty') {
                await route.fulfill({ json: { entries: [], latestId: 0, totalBuffered: 0 } });
                return;
            }
            if (logsMode === 'retained-error' && logsRequests === 2) {
                await route.fulfill({ status: 503, json: { error: 'The next log refresh failed.' } });
                return;
            }
            await route.fulfill({ json: { entries: logEntries, latestId: 2, totalBuffered: 2, captureStartedAt: 1726100000000 } });
            return;
        }
        throw new Error(`Unexpected server-admin request: ${endpoint}`);
    });

    // The background update check can also ask for status, so the retry test marks the one request that fails.
    return Object.assign(() => logsRequests, {
        failNextStatus: () => { failNextStatus = true; },
        getConfigState: () => ({ configContent, configMtime, memoryConfiguredMb, thumbnailSettings }),
    });
}

// Cache & Storage Utilities starts closed, so open it before using or measuring its buttons.
async function openCacheDrawer(page) {
    const drawer = page.locator('#sb-cache-settings-drawer');
    if (!await drawer.locator('#clear_all_cache_button').isVisible()) await drawer.locator('.inline-drawer-toggle').first().click();
    await expect(drawer.locator('#clear_all_cache_button')).toBeVisible();
}

async function assertSurfaceGeometry(page, surface, coarse) {
    const selectors = {
        settings: '#UI-language-block :is(label, select), #account_controls button, #user-settings-utility-actions :is(.sb-settings-utility-action, .checkbox_label)',
        account: 'dialog.popup[open] button',
        server: '#sb-shell-panel-right-server .sb-server-actions button, #sb-shell-panel-right-server .sb-server-source-details summary, #sb-shell-panel-right-server .sb-server-card .checkbox_label, #sb-shell-panel-right-server .sb-server-folder-list button',
        logs: '#sb-shell-panel-right-console-logs .sb-console-log-actions button',
    };
    const result = await page.evaluate(selector => {
        const visible = nodes => nodes.filter(node => {
            const rect = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        });
        const nodes = visible([...document.querySelectorAll(selector)]);
        return {
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 || document.body.scrollWidth > window.innerWidth + 1,
            clipped: nodes.filter(node => node.scrollWidth > node.clientWidth + 1 || node.getBoundingClientRect().left < -1 || node.getBoundingClientRect().right > window.innerWidth + 1)
                .map(node => node.id || node.getAttribute('aria-label') || node.textContent.trim()),
            short: nodes.filter(node => node.getBoundingClientRect().height < 43.5).map(node => node.id || node.getAttribute('aria-label') || node.textContent.trim()),
        };
    }, selectors[surface]);
    expect(result.horizontalOverflow).toBe(false);
    expect(result.clipped).toEqual([]);
    if (coarse) expect(result.short).toEqual([]);
}

async function dismissOptionalQigDialog(page) {
    const dialog = page.locator('dialog.popup[open]').filter({ hasText: 'Quick Image Gen found legacy browser-only settings' });
    if (await dialog.count()) {
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
}

async function openSettings(page) {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-neconyan-cat]')).toBeVisible({ timeout: 60000 });
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'settings'));
    await expect(page.locator('.sb-settings-layout')).toBeVisible();
    await dismissOptionalQigDialog(page);
}

async function openServer(page) {
    serverPanelRequested.add(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'server'));
}

test('account profile keeps identity facts, hooks, current avatar, and touch targets', async ({ page }) => {
    await installFailClosedRoutes(page);
    await openSettings(page);
    await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
    await page.locator('#account_button').click();

    const popup = page.locator('dialog.popup:visible');
    await expect(popup).toContainText('Account Info');
    await expect(popup.locator('h2')).toHaveText('Hi, Neco User');
    await expect(popup.locator('.hasPassword')).toHaveText('Protected');
    await expect(popup.locator('.noPassword')).toBeHidden();
    await expect(popup).toContainText('Chat personas are separate identities');
    await expect(popup.locator('.userHandle')).toHaveText(accountFixture.handle);
    await expect(popup.locator('.userRole')).toHaveText('Admin');
    await expect(popup.locator('.userAvatarChange')).toContainText('Change avatar');
    await expect(popup.locator('.userAvatarRemove')).toContainText('Remove avatar');
    await expect(popup.locator('.avatar img')).toHaveAttribute('src', /neconyan-persona\.png/);
    await expect(popup.locator('.userChangeNameButton')).toHaveAttribute('type', 'button');
    await expect(popup.locator('.avatarUpload')).toHaveCount(1);

    const shortControls = await popup.locator('button').evaluateAll(buttons => buttons
        .filter(button => button.getClientRects().length)
        .filter(button => button.getBoundingClientRect().height < 43.5)
        .map(button => button.textContent.trim()));
    expect(shortControls).toEqual([]);
    await popup.getByRole('button', { name: 'Close', exact: true }).click();

    const cancelledMutations = [];
    page.on('request', request => {
        if (/\/api\/cookies\/clear/.test(new URL(request.url()).pathname)) {
            cancelledMutations.push(new URL(request.url()).pathname);
        }
    });
    await openCacheDrawer(page);
    for (const buttonId of ['clear_all_cache_button', 'clear_cookies_cache_button']) {
        await page.locator(`#${buttonId}`).click();
        const confirmation = page.locator('dialog.popup:visible');
        await expect(confirmation).toContainText(buttonId === 'clear_all_cache_button' ? 'Clear all cache' : 'Clear cookies & cache');
        await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(confirmation).toHaveCount(0);
    }
    expect(cancelledMutations).toEqual([]);
});

test('Server keeps dirty update state visible and source details collapsed', async ({ page }) => {
    await installFailClosedRoutes(page);
    await openSettings(page);
    await openServer(page);

    const panel = page.locator('#sb-shell-panel-right-server');
    await expect(panel.locator('.sb-server-summary-grid')).toContainText('Runtime');
    await expect(panel.getByRole('combobox', { name: 'Git branch' })).toBeVisible();
    await expect(panel.locator('.sb-server-summary-grid')).toContainText('Commit');
    const folders = panel.locator('.sb-server-folder-list');
    await expect(folders).toBeVisible();
    await expect(folders.locator('.sb-server-folder')).toHaveCount(2);
    await expect(folders.locator('.sb-server-folder').nth(0)).toContainText('Neconyan folder');
    await expect(folders.locator('.sb-server-folder-path').nth(0)).toHaveText('/isolated/neconyan');
    await expect(folders.locator('.sb-server-folder').nth(1)).toContainText('Your data folder');
    await expect(folders.locator('.sb-server-folder-path').nth(1)).toHaveText('/isolated/data/default-user');
    await expect(folders.getByRole('button', { name: 'Copy Neconyan folder path' })).toBeVisible();
    await expect(folders.getByRole('button', { name: 'Copy your data folder path' })).toBeVisible();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Update Blocked');
    await expect(panel.locator('.sb-server-note[data-tone="danger"]')).toContainText('local changes');
    await expect(panel.locator('.sb-server-source-details')).not.toHaveAttribute('open', '');
    await expect(panel.locator('.sb-server-source-details')).toContainText('Tracking');
    const changedFiles = panel.locator('.sb-server-note').filter({ has: page.getByText('Changed files: 12', { exact: true }) });
    await expect(changedFiles).toBeVisible();
    for (let index = 0; index < 12; index++) {
        await expect(changedFiles.getByText(`public/scripts/long-nested-directory/changed-workspace-file-${index}.js`, { exact: true })).toBeVisible();
    }
    await expect(panel.locator('.sb-server-action', { hasText: 'Update & Restart' })).toBeDisabled();
    const restart = panel.getByRole('button', { name: 'Restart server', exact: true });
    await restart.scrollIntoViewIfNeeded();
    await expect(restart).toBeInViewport();
    const restartBounds = await restart.boundingBox();
    expect(restartBounds.y + restartBounds.height).toBeLessThanOrEqual(900);
});

test('Server Memory card hides when supported is false', async ({ page }) => {
    await installFailClosedRoutes(page, { memorySupported: false });
    await openSettings(page);
    await openServer(page);

    const panel = page.locator('#sb-shell-panel-right-server');
    await expect(panel.locator('.sb-server-summary-grid')).toContainText('Runtime');
    await expect(panel.locator('#sb-server-memory-card')).toBeHidden();
});

test('Server Memory and Thumbnails allow cross-card saves while preserving Thumbnails 409 after raw edit', async ({ page }) => {
    const routes = await installFailClosedRoutes(page);
    await openSettings(page);
    await openServer(page);

    const panel = page.locator('#sb-shell-panel-right-server');
    const memoryCard = panel.locator('#sb-server-memory-card');
    const memorySelect = panel.locator('#sb-server-memory-select');
    const memorySave = panel.locator('#sb-server-memory-save');
    const thumbSave = panel.getByRole('button', { name: 'Save thumbnail settings', exact: true });
    const configEditor = panel.locator('textarea.sb-server-config-editor');
    const configSave = panel.getByRole('button', { name: 'Save config', exact: true });

    await expect(memoryCard).toBeVisible();

    // Memory Save -> Thumbnails Save succeeds without false 409
    await memorySelect.selectOption('2048');
    await memorySave.click();
    await expect.poll(() => routes.getConfigState().configMtime).toBe(2);
    await expect(page.locator('#toast-container')).toContainText('Server memory limit saved.');
    expect(routes.getConfigState().memoryConfiguredMb).toBe(2048);
    await expect(thumbSave).toBeEnabled();

    await thumbSave.click();
    await expect.poll(() => routes.getConfigState().configMtime).toBe(3);
    await expect(page.locator('#toast-container')).toContainText('Thumbnail settings saved.');
    await expect(memorySave).toBeEnabled();

    // Reverse: Thumbnails Save -> Memory Save succeeds without false 409
    await memorySelect.selectOption('4096');
    await memorySave.click();
    await expect.poll(() => routes.getConfigState().configMtime).toBe(4);
    await expect(page.locator('#toast-container')).toContainText('Server memory limit saved.');
    expect(routes.getConfigState().memoryConfiguredMb).toBe(4096);
    await expect(configSave).toBeEnabled();

    // Raw edit to thumbnail size -> Thumbnails Save refused with 409, preserving raw edit
    const rawThumbnailEdit = 'logging:\n  minLogLevel: 1\nthumbnails:\n  dimensions:\n    avatar:\n      - 512\n      - 768\n';
    await configEditor.fill(rawThumbnailEdit);
    await configSave.click();
    await expect.poll(() => routes.getConfigState().configMtime).toBe(5);
    await expect(page.locator('#toast-container')).toContainText('Config saved.');
    expect(routes.getConfigState().configContent).toBe(rawThumbnailEdit);
    await expect(thumbSave).toBeEnabled();

    await thumbSave.click();
    await expect(panel.locator('.sb-thumbnail-card .sb-server-note')).toContainText('config.yaml changed on disk.');
    expect(routes.getConfigState().configMtime).toBe(5);
    expect(routes.getConfigState().configContent).toBe(rawThumbnailEdit);
});

for (const phone of [true, false]) {
    test.describe(`Server folder alignment on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

        test('copy buttons stay centred beside single-line and wrapped paths', async ({ page, context }) => {
            if (phone) await installIPhoneSafari(context);
            const folderPaths = {
                installPath: serverStatusFixture.installPath,
                dataPath: `/isolated/${'long-folder-name/'.repeat(6)}default-user`,
            };
            await installFailClosedRoutes(page, { folderPaths });
            await openSettings(page);
            await openServer(page);
            if (phone) await applyIOSOnlyCss(page);

            const folders = page.locator('.sb-server-folder-list');
            await expect(folders).toBeVisible();
            await folders.scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${screenshotDir}/folder-alignment-${phone ? 'phone' : 'desktop'}.png` });
            const geometry = await folders.locator('.sb-server-folder').evaluateAll(rows => rows.map(row => {
                const path = row.querySelector('.sb-server-folder-path');
                const pathRect = path.getBoundingClientRect();
                const button = row.querySelector('button').getBoundingClientRect();
                return {
                    offset: Math.abs(button.y + button.height / 2 - pathRect.y - pathRect.height / 2),
                    right: button.right,
                    width: button.width,
                    height: button.height,
                    lines: pathRect.height / parseFloat(getComputedStyle(path).lineHeight),
                    overlap: pathRect.right > button.left,
                };
            }));
            expect(geometry[0].lines).toBeLessThan(2);
            expect(geometry[1].lines).toBeGreaterThan(2);
            expect(Math.abs(geometry[0].right - geometry[1].right)).toBeLessThan(1);
            for (const row of geometry) {
                expect(row.offset).toBeLessThan(1);
                expect(row.width).toBe(44);
                expect(row.height).toBe(44);
                expect(row.overlap).toBe(false);
            }
            await page.evaluate(() => {
                window.__neconyanCopied = [];
                Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: {
                    writeText: async text => window.__neconyanCopied.push(text),
                } });
            });
            await folders.getByRole('button', { name: 'Copy Neconyan folder path' }).click();
            await folders.getByRole('button', { name: 'Copy your data folder path' }).click();
            expect(await page.evaluate(() => window.__neconyanCopied)).toEqual([
                folderPaths.installPath, folderPaths.dataPath,
            ]);
        });
    });
}

for (const width of [393, 1280, 320]) {
    test.describe(`Theme action alignment at ${width}px`, () => {
        const phone = width < 768;
        test.use(phone ? { ...IPHONE_SAFARI_CONTEXT, viewport: { width, height: 852 } } : { viewport: { width, height: 900 }, isMobile: false, hasTouch: false });

        test('theme selector and all five actions fit without wrapping', async ({ page, context }) => {
            if (phone) await installIPhoneSafari(context);
            await installFailClosedRoutes(page);
            await openSettings(page);
            await page.locator('.sb-settings-tab-btn[data-tab="appearance"]').click();
            const block = page.locator('#UI-presets-block');
            if (!await block.isVisible()) await page.locator('#AppearanceSection > .inline-drawer-toggle').click();
            if (phone) await applyIOSOnlyCss(page);
            await expect(page.locator('#AppearanceSection hr')).toHaveCount(0);
            await block.scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${screenshotDir}/theme-alignment-${width}.png` });
            const geometry = await block.evaluate(element => {
                const rect = element.getBoundingClientRect();
                const select = element.querySelector('#nn-ui-theme-gallery').getBoundingClientRect();
                const buttons = [...element.querySelectorAll('.menu_button')].map(button => {
                    const box = button.getBoundingClientRect();
                    return { x: box.x, y: box.y, right: box.right, width: box.width, height: box.height };
                });
                return { left: rect.left, right: rect.right, select: { left: select.left, right: select.right, bottom: select.bottom }, buttons };
            });
            expect(geometry.buttons).toHaveLength(5);
            expect(Math.abs(geometry.select.left - geometry.left)).toBeLessThan(1);
            expect(Math.abs(geometry.select.right - geometry.right)).toBeLessThan(1);
            const gaps = geometry.buttons.slice(1).map((button, index) => button.x - geometry.buttons[index].right);
            expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1);
            expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
            for (const button of geometry.buttons) {
                expect(button.y).toBeGreaterThan(geometry.select.bottom);
                expect(Math.abs(button.y - geometry.buttons[0].y)).toBeLessThan(1);
                expect(button.width).toBe(44);
                expect(button.height).toBe(44);
                expect(button.x).toBeGreaterThanOrEqual(geometry.left - 1);
                expect(button.right).toBeLessThanOrEqual(geometry.right + 1);
            }
            await page.locator('#ui-preset-save-button').click();
            const popup = page.locator('dialog.popup:visible');
            await expect(popup).toContainText('Save');
            await popup.getByRole('button', { name: 'Cancel', exact: true }).click();
        });
    });
}

test('Logs expose selectable output, preserve it on identical polling, and copy only entries', async ({ page }) => {
    const logsRequestCount = await installFailClosedRoutes(page);
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));

    const panel = page.locator('#sb-shell-panel-right-console-logs');
    const output = panel.locator('[role="log"]');
    const copyButton = panel.getByRole('button', { name: 'Copy logs' });
    await expect(output).toContainText('Started Neconyan.');
    await expect(output).toContainText('A'.repeat(320));
    await expect(output).toHaveAttribute('tabindex', '0');
    await expect(copyButton).toBeEnabled();

    await output.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    });
    const selectedBeforePolling = await page.evaluate(() => window.getSelection().toString());
    const requestsBeforePolling = logsRequestCount();
    await expect.poll(logsRequestCount, { timeout: 10000 }).toBeGreaterThan(requestsBeforePolling);
    await expect(output).toHaveAttribute('aria-busy', 'false');
    expect(await page.evaluate(() => window.getSelection().toString())).toBe(selectedBeforePolling);

    const pauseButton = panel.locator('.sb-console-log-actions button').nth(1);
    await pauseButton.click();
    await expect(pauseButton).toHaveAttribute('aria-pressed', 'true');
    const requestsWhilePaused = logsRequestCount();
    await page.waitForTimeout(2800);
    expect(logsRequestCount()).toBe(requestsWhilePaused);

    await page.evaluate(() => {
        window.__neconyanCopied = [];
        Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: {
            writeText: async text => window.__neconyanCopied.push(text),
        } });
    });
    await copyButton.click();
    await expect(panel.locator('.sb-console-log-copy-status')).toHaveText('Logs copied.');
    expect(await page.evaluate(() => window.__neconyanCopied)).toEqual([await output.textContent()]);
    await expect(copyButton).toBeFocused();
});





test('Logs show initial unavailable state and recover on the next refresh', async ({ page }) => {
    await installFailClosedRoutes(page, { logsMode: 'initial-503' });
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));
    const panel = page.locator('#sb-shell-panel-right-console-logs');
    const output = panel.locator('[role="log"]');
    const refresh = panel.locator('.sb-console-log-actions button').first();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Unavailable');
    await expect(output).toContainText('No console output has been captured yet');
    await expect(panel.getByRole('button', { name: 'Copy logs' })).toBeDisabled();
    await refresh.click();
    await expect(output).toContainText('Started Neconyan.');
    await expect(panel.locator('.sb-server-pill')).toHaveText('Live');
});

test('Logs distinguish empty output and disable Copy', async ({ page }) => {
    await installFailClosedRoutes(page, { logsMode: 'empty' });
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));
    const emptyPanel = page.locator('#sb-shell-panel-right-console-logs');
    await expect(emptyPanel.locator('.sb-server-pill')).toHaveText('Empty');
    await expect(emptyPanel.getByRole('button', { name: 'Copy logs' })).toBeDisabled();

});

test('Logs retain previous output after a failed refresh and recover', async ({ page }) => {
    await installFailClosedRoutes(page, { logsMode: 'retained-error' });
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));
    const panel = page.locator('#sb-shell-panel-right-console-logs');
    const output = panel.locator('[role="log"]');
    const refresh = panel.locator('.sb-console-log-actions button').first();
    await expect(output).toContainText('Started Neconyan.');
    await refresh.click();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Refresh failed');
    await expect(output).toContainText('Started Neconyan.');
    await expect(panel.getByRole('button', { name: 'Copy logs' })).toBeEnabled();
    await refresh.click();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Live');
});

test('Pause Live keeps an in-flight response from rewriting selected output', async ({ page }) => {
    let releaseLogs;
    const delayLogs = new Promise(resolve => { releaseLogs = resolve; });
    await installFailClosedRoutes(page, { delayLogs });
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));

    const panel = page.locator('#sb-shell-panel-right-console-logs');
    const output = panel.locator('[role="log"]');
    const pauseButton = panel.locator('.sb-console-log-actions button').nth(1);
    const before = await output.textContent();
    try {
        await expect(output).toHaveAttribute('aria-busy', 'true');
        await pauseButton.click();
        await expect(pauseButton).toHaveAttribute('aria-pressed', 'true');
    } finally {
        releaseLogs();
    }
    await expect(output).toHaveAttribute('aria-busy', 'false');
    await expect.poll(() => output.textContent()).toBe(before);
    await expect(output).not.toContainText('Started Neconyan.');

    await pauseButton.click();
    await expect(pauseButton).toHaveAttribute('aria-pressed', 'false');
    await expect(output).toContainText('Started Neconyan.');
});

test('Server disables stale Update authority after a failed status refresh and recovers', async ({ page }) => {
    const routes = await installFailClosedRoutes(page, { serverMode: 'retry' });
    await openSettings(page);
    await openServer(page);
    const panel = page.locator('#sb-shell-panel-right-server');
    const update = panel.getByRole('button', { name: 'Update & Restart', exact: true });
    const refresh = panel.getByRole('button', { name: 'Check for updates', exact: true });
    await expect(update).toBeEnabled();
    routes.failNextStatus();
    await refresh.click();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Unavailable');
    await expect(update).toBeDisabled();
    await update.dispatchEvent('click');
    await refresh.click();
    await expect(update).toBeEnabled();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Update Ready');
});

test('Server handles initial status failure while configuration is still loading and retries', async ({ page }) => {
    await installFailClosedRoutes(page, { serverMode: 'initial-503' });
    await openSettings(page);
    await openServer(page);
    const panel = page.locator('#sb-shell-panel-right-server');
    await expect(panel.locator('.sb-server-pill')).toHaveText('Unavailable');
    await expect(panel.getByRole('button', { name: 'Update & Restart', exact: true })).toBeDisabled();
    await panel.getByRole('button', { name: 'Check for updates', exact: true }).click();
    await expect(panel.locator('.sb-server-pill')).toHaveText('Update Blocked');
    await expect(panel.getByRole('combobox', { name: 'Git branch' })).toBeVisible();
});

test('Logs report legacy clipboard failure, clean up, and allow retry', async ({ page }) => {
    await installFailClosedRoutes(page);
    await openSettings(page);
    await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));
    const panel = page.locator('#sb-shell-panel-right-console-logs');
    await expect(panel.locator('[role="log"]')).toContainText('Started Neconyan.');
    await page.evaluate(() => {
        Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
        document.execCommand = () => false;
    });
    const textareas = await page.locator('textarea').count();
    const copy = panel.getByRole('button', { name: 'Copy logs', exact: true });
    await copy.click();
    await expect(panel.locator('.sb-console-log-copy-status')).toHaveText('Could not copy text to the clipboard.');
    await expect(copy).toBeFocused();
    expect(await page.locator('textarea').count()).toBe(textareas);
    await page.evaluate(() => { document.execCommand = () => true; });
    await copy.click();
    await expect(panel.locator('.sb-console-log-copy-status')).toHaveText('Logs copied.');
    expect(await page.locator('textarea').count()).toBe(textareas);
});

test('Account shows no-password state and guards Backup re-entry and failed-download retry', async ({ page }) => {
    await installFailClosedRoutes(page, { password: false });
    let backupRequests = 0;
    await page.route('**/api/operations/submit', async route => {
        backupRequests++;
        expect(route.request().postDataJSON()).toMatchObject({ kind: 'account-backup', handle: accountFixture.handle });
        await new Promise(resolve => setTimeout(resolve, 400));
        await route.fulfill({ status: 503, json: { error: 'Backup temporarily unavailable.', notAccepted: true } });
    });
    await openSettings(page);
    await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
    await page.locator('#account_button').click();
    const popup = page.locator('dialog.popup:visible');
    await expect(popup.locator('.noPassword')).toHaveText('Not set');
    await expect(popup.locator('.hasPassword')).toBeHidden();
    const backup = popup.getByRole('button', { name: 'Download Backup', exact: true });
    await backup.click();
    await expect(backup).toBeDisabled();
    await expect(backup).toHaveAttribute('aria-busy', 'true');
    await backup.dispatchEvent('click');
    await expect(backup).toBeEnabled();
    expect(backupRequests).toBe(1);
    await expect(page.locator('#toast-container')).toContainText('Backup temporarily unavailable.');
    await backup.click();
    await expect(backup).toBeDisabled();
    await expect(backup).toBeEnabled();
    expect(backupRequests).toBe(2);
});

async function assertPillContrast(panel) {
    const contrast = await panel.locator('.sb-server-pill').evaluate(element => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const luminance = bytes => [...bytes].slice(0, 3).map(channel => channel / 255)
            .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
            .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
        const ancestors = [];
        for (let node = element; node; node = node.parentElement) ancestors.unshift(node);
        context.fillStyle = '#fff';
        context.fillRect(0, 0, 1, 1);
        for (const node of ancestors) {
            context.fillStyle = getComputedStyle(node).backgroundColor;
            context.fillRect(0, 0, 1, 1);
        }
        const background = luminance(context.getImageData(0, 0, 1, 1).data);
        context.fillStyle = getComputedStyle(element).color;
        context.fillRect(0, 0, 1, 1);
        const foreground = luminance(context.getImageData(0, 0, 1, 1).data);
        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
}

for (const width of [1280, 390, 320]) {
    for (const tone of ['dark', 'light']) {
        test.describe(`visual matrix ${tone} ${width}px`, () => {
            test.use({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768 });
            test('captures Account, Settings, Server, and Logs', async ({ page }) => {
                await installFailClosedRoutes(page, { light: tone === 'light' });
                await openSettings(page);
                const capture = async surface => {
                    await expect(page.locator('#toast-container .toast')).toHaveCount(0);
                    await page.screenshot({ path: `${screenshotDir}/${tone}-${width}-${surface}.png`, fullPage: false });
                };

                await page.locator('.sb-settings-tab-btn[data-tab="account-data"]').click();
                await openCacheDrawer(page);
                await capture('settings');
                await assertSurfaceGeometry(page, 'settings', width < 768);
                await page.locator('#account_button').click();
                await expect(page.locator('dialog.popup:visible')).toContainText('Account Info');
                const earClearance = await page.locator('.neconyan-account-panel').evaluate(panel => {
                    const content = panel.closest('.popup-content').getBoundingClientRect();
                    const earHeight = parseFloat(getComputedStyle(panel, '::before').height);
                    return panel.getBoundingClientRect().top - earHeight - content.top;
                });
                expect(earClearance).toBeGreaterThanOrEqual(0);
                await capture('account');
                await assertSurfaceGeometry(page, 'account', width < 768);
                await page.locator('dialog.popup:visible').getByRole('button', { name: 'Close', exact: true }).click();

                await openServer(page);
                await expect(page.locator('#sb-shell-panel-right-server .sb-server-summary-grid')).toContainText('Runtime');
                await assertPillContrast(page.locator('#sb-shell-panel-right-server'));
                await capture('server');
                await assertSurfaceGeometry(page, 'server', width < 768);

                await page.evaluate(() => window.NeconyanShell.openTab('right', 'console-logs'));
                await expect(page.locator('#sb-shell-panel-right-console-logs [role="log"]')).toContainText('Started Neconyan.');
                await assertPillContrast(page.locator('#sb-shell-panel-right-console-logs'));
                await capture('logs');
                await assertSurfaceGeometry(page, 'logs', width < 768);
            });
        });
    }
}
