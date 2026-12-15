/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, settleCssTransitions } from './chat-scroll-regression-helpers.js';

const LOREBOOK_NAME = 'Mecha-Kris\u2019 World';

test.use({ serviceWorkers: 'block' });
test.describe.configure({ mode: 'serial' });
test.setTimeout(180000);

async function installUiDismissHandlers(page) {
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
        await page.evaluate(() => {
            const wizard = document.getElementById('qig-setup-wizard');
            const dismissables = wizard?.querySelectorAll('.qig-wizard-skip, .qig-wizard-close, button');
            dismissables?.[dismissables.length - 1]?.click();
        });
    });
}

async function dismissTransientOverlays(page) {
    await page.evaluate(() => {
        document.querySelector('#neconyan-tour-coachmark [data-tour-coach-skip]')?.click();
        window.toastr?.remove?.();
        const toastIds = ['nn-update-toast', 'toast-container'];
        for (const id of toastIds) {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        }
    });
}

async function waitForHomeReady(page) {
    await page.waitForFunction(
        () => Boolean(window.SillyTavern?.getContext),
        undefined,
        { timeout: 45000 },
    );
    await expect(page.locator('body')).not.toHaveClass(/neconyan-home-booting/, { timeout: 45000 });
    await dismissTransientOverlays(page);
    await expect(page.locator('article[data-home-character-id="mecha-kris"]')).toBeVisible({ timeout: 30000 });
}

async function openHomeFromWorkspace(page) {
    const homeButton = page.getByRole('button', { name: 'Home', exact: true }).first();
    if (await homeButton.isVisible().catch(() => false)) {
        await homeButton.click();
    } else {
        await page.evaluate(() => window.NeconyanShell?.openHome?.());
    }
    await expect(page.locator('article[data-home-character-id="mecha-kris"]')).toBeVisible({ timeout: 30000 });
    await dismissTransientOverlays(page);
}

async function measureButtonContrast(locator) {
    return locator.evaluate(el => {
        const style = getComputedStyle(el);
        const labelStyle = getComputedStyle(el.querySelector('[data-home-character-action-label]') || el);
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const sample = colour => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = colour;
            ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const luminance = rgb => rgb.slice(0, 3).reduce((sum, channel, idx) => {
            const s = channel / 255;
            const linear = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            return sum + linear * [0.2126, 0.7152, 0.0722][idx];
        }, 0);
        // The primary Home action paints a gradient over a transparent colour, so check the label against every stop.
        // Accent-mixed stops compute to color(srgb ...), which the canvas also accepts.
        const fills = [style.backgroundColor, ...(style.backgroundImage.match(/(?:rgba?|color)\([^)]+\)/g) || [])]
            .map(sample)
            .filter(rgba => rgba[3] > 0);
        const fg = sample(labelStyle.color);
        const contrasts = fills.map(bg => {
            const blendedFg = fg.map((v, i) => (i < 3 ? v * (fg[3] / 255) + bg[i] * (1 - fg[3] / 255) : 255));
            const l1 = luminance(blendedFg);
            const l2 = luminance(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        });
        return {
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            color: labelStyle.color,
            fillCount: fills.length,
            contrast: contrasts.length ? Number(Math.min(...contrasts).toFixed(2)) : 0,
        };
    });
}

const SHELL_STYLES = ['calico', 'clean-minimal', 'cozy-warm', 'hypr-glow', 'kittyless', 'macos-minimal', 'slate-flat',
    'starlight-conservatory', 'sunken-reef', 'windows-98', 'windows-aero', 'windows-xp'];

const BUTTON_STYLE_PROPS = ['display', 'min-height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-top-style', 'border-top-color', 'border-top-left-radius', 'background-color', 'background-image',
    'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'justify-content', 'align-items', 'gap',
    'box-shadow', 'text-transform', 'letter-spacing', 'opacity', 'cursor'];

async function switchShellStyle(page, id) {
    await page.evaluate(themeId => {
        const option = document.querySelector(`[data-sb-theme-option="${themeId}"]`);
        if (!option) throw new Error(`Missing shell style option ${themeId}`);
        option.click();
    }, id);
    await expect.poll(() => page.evaluate(themeId => document.documentElement.dataset.sbTheme === themeId
        && [...document.querySelectorAll('link[rel="stylesheet"]')].every(link => link.sheet), id), { timeout: 20_000 }).toBe(true);
    await settleCssTransitions(page);
}

async function compareOpenWithChooseButton(page) {
    return page.evaluate(props => {
        const pick = el => {
            const style = getComputedStyle(el);
            const label = el.querySelector('span');
            const arrow = el.querySelector('.fa-arrow-right');
            return {
                ...Object.fromEntries(props.map(prop => [prop, style.getPropertyValue(prop)])),
                labelColor: label ? getComputedStyle(label).color : '',
                arrowOpacity: arrow ? getComputedStyle(arrow).opacity : '',
                classes: [...el.classList].sort().join(' '),
            };
        };
        const choose = document.querySelector('.neconyan-home-intro .neconyan-home-actions > [data-action="open-characters-menu"]');
        const open = document.querySelector('article[data-home-character-id="mecha-kris"] .neconyan-home-actions > [data-home-character-open]');
        if (!choose || !open) return { missing: { choose: Boolean(choose), open: Boolean(open) } };
        const a = pick(choose);
        const b = pick(open);
        return Object.fromEntries(Object.keys(a).filter(key => a[key] !== b[key]).map(key => [key, { choose: a[key], open: b[key] }]));
    }, BUTTON_STYLE_PROPS);
}

async function getCsrfToken(page) {
    const res = await page.request.get('/csrf-token');
    expect(res.ok()).toBe(true);
    const data = await res.json();
    return data.token;
}

/**
 * An attempt that fails partway leaves Mecha-Kris and its lorebook installed, and a serial
 * retry reruns the first test from the top, so every attempt starts by removing both.
 */
async function removeLeftoverMechaKris(page) {
    const csrfToken = await getCsrfToken(page);
    const characterRes = await page.request.post('/api/characters/delete', {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { avatar_url: 'Mecha-Kris.png', delete_chats: true },
    });
    // 400 answers a character file that is already gone.
    expect([200, 400], 'remove leftover Mecha-Kris').toContain(characterRes.status());
    const worldRes = await page.request.post('/api/worldinfo/delete', {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { name: LOREBOOK_NAME },
    });
    // 404 answers a lorebook that is already gone.
    expect([200, 404], 'remove leftover lorebook').toContain(worldRes.status());
}

async function readAccent(page) {
    return page.evaluate(() => import('/scripts/power-user.js').then(({ power_user }) => ({
        theme: power_user.theme,
        quote: power_user.quote_text_color,
        underline: power_user.underline_text_color,
        accent: document.documentElement.dataset.neconyanAccent,
    })));
}

async function selectColorTheme(page, themeName) {
    await page.evaluate(name => {
        const select = document.getElementById('themes');
        if (!select) throw new Error('Missing #themes');
        select.value = name;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, themeName);
    // Picking a theme also applies the theme's own accent.
    await expect.poll(() => readAccent(page), { timeout: 15_000 }).toMatchObject({ theme: themeName, accent: 'theme' });
}

async function applyAccentProfile(page, name) {
    const profile = await page.evaluate(profileName => import('/scripts/power-user.js').then(({ power_user }) => {
        const index = power_user.sb_accent_profiles.findIndex(entry => entry.name === profileName);
        if (index < 0) throw new Error(`Missing Accent Profile ${profileName}`);
        return { index, quote: power_user.sb_accent_profiles[index].quote_text_color, underline: power_user.sb_accent_profiles[index].underline_text_color };
    }), name);
    // The pick saves through a one-second debounce. Wait for that save so a reload reads the picked colours back.
    const saved = page.waitForRequest(request => request.url().endsWith('/api/settings/save')
        && request.method() === 'POST'
        && request.postDataJSON()?.power_user?.quote_text_color === profile.quote, { timeout: 15_000 });
    await page.evaluate(index => {
        document.querySelector(`[data-accent-profile-index="${index}"]`)?.click();
    }, profile.index);
    await saved;
    await expect.poll(() => readAccent(page), { timeout: 15_000 }).toMatchObject({ quote: profile.quote, underline: profile.underline });
    return profile;
}

test('fresh account lazy-installs Mecha-Kris, links lorebook and sprites, stays deleted on reload, and recreates cleanly', async ({ page }) => {
    const pageErrors = [];
    const failedMechaResponses = [];
    let reloading = false;
    page.on('pageerror', err => {
        // WebKit logs 'Fetch API cannot load <url> due to access control checks.' for every request
        // the test's own reload cancels (such as Time Machine's first preset snapshots on a fresh account).
        if (reloading && /due to access control checks\.$/.test(err.message)) return;
        pageErrors.push(err.message);
    });
    page.on('response', response => {
        const url = response.url();
        if ((url.includes('/api/characters/home') || url.includes('Neconyan%20Characters') || url.includes('mecha-kris')) && response.status() >= 400) {
            failedMechaResponses.push(`${response.status()} ${url}`);
        }
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await installUiDismissHandlers(page);
    await removeLeftoverMechaKris(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForHomeReady(page);

    // 1. Fresh account MUST NOT have Mecha-Kris or Mecha-Kris' World before deliberate Open.
    const initialState = await page.evaluate(async lorebookName => {
        const ctx = window.SillyTavern.getContext();
        const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
        const mechaChars = chars.filter(c => c?.data?.extensions?.neconyan_home_character?.id === 'mecha-kris' || c?.name === 'Mecha-Kris');
        const worldModule = await import('/scripts/world-info.js');
        const worlds = Array.isArray(worldModule.world_names) ? [...worldModule.world_names] : [];
        return {
            mechaCount: mechaChars.length,
            hasWorld: worlds.includes(lorebookName),
        };
    }, LOREBOOK_NAME);
    expect(initialState.mechaCount).toBe(0);
    expect(initialState.hasWorld).toBe(false);

    // 2. Home card is clearly distinct from Assistants, with no overflow or clipped Open button.
    const card = page.locator('article[data-home-character-id="mecha-kris"]');
    await expect(card).toContainText('Mecha-Kris');
    await expect(card).toContainText('Roleplay character');
    const openBtn = card.locator('[data-home-character-open]');
    // The portrait is lazy-loaded, so it only fetches once the card is near the viewport; retry if
    // the post-pageshow foreground refresh replaces the panel mid-scroll.
    await expect(async () => {
        await card.scrollIntoViewIfNeeded();
    }).toPass({ timeout: 10_000 });
    await expect.poll(async () => page.evaluate(() => {
        const img = document.querySelector('article[data-home-character-id="mecha-kris"] .neconyan-home-character-portrait');
        return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
    }), { timeout: 10_000 }).toBe(true);
    const desktopGeometry = await page.evaluate(() => {
        const cardEl = document.querySelector('[data-home-character-id="mecha-kris"]');
        const btnEl = cardEl?.querySelector('[data-home-character-open]');
        const labelEl = btnEl?.querySelector('[data-home-character-action-label]');
        const imgEl = cardEl?.querySelector('.neconyan-home-character-portrait');
        const cardRect = cardEl.getBoundingClientRect();
        const btnRect = btnEl.getBoundingClientRect();
        const labelRect = labelEl.getBoundingClientRect();
        return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            cardRight: cardRect.right,
            btnLeft: btnRect.left,
            btnRight: btnRect.right,
            labelLeft: labelRect.left,
            labelRight: labelRect.right,
            labelScrollWidth: labelEl.scrollWidth,
            labelClientWidth: labelEl.clientWidth,
            portraitLoaded: Boolean(imgEl && imgEl.complete && imgEl.naturalWidth > 0),
        };
    });
    expect(desktopGeometry.scrollWidth).toBeLessThanOrEqual(desktopGeometry.innerWidth + 1);
    expect(desktopGeometry.cardRight).toBeLessThanOrEqual(desktopGeometry.innerWidth + 1);
    expect(desktopGeometry.btnRight).toBeLessThanOrEqual(desktopGeometry.innerWidth + 1);
    // Calico's cat whiskers hang past the button edges on purpose, so check the label itself is not clipped.
    expect(desktopGeometry.labelScrollWidth).toBeLessThanOrEqual(desktopGeometry.labelClientWidth + 1);
    expect(desktopGeometry.labelLeft).toBeGreaterThanOrEqual(desktopGeometry.btnLeft);
    expect(desktopGeometry.labelRight).toBeLessThanOrEqual(desktopGeometry.btnRight);
    expect(desktopGeometry.portraitLoaded).toBe(true);

    // 3. Clicking Open creates Mecha-Kris (non-assistant), enters Roleplay mode, creates lorebook + 28 sprites, renders neutral sprite.
    const installPromise = page.waitForResponse(
        response => response.url().endsWith('/api/characters/home/install') && response.request().method() === 'POST',
    );
    await openBtn.click();
    const installResponse = await installPromise;
    expect(installResponse.ok()).toBe(true);
    const installBody = await installResponse.json();
    expect(installBody.created).toBe(true);
    expect(installBody.lorebookCreated).toBe(true);
    expect(installBody.lorebookName).toBe(LOREBOOK_NAME);
    expect(installBody.spriteFolder).toBe('Neconyan Characters/mecha-kris');
    expect(installBody.spriteCount).toBe(28);

    await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/, { timeout: 30000 });
    await expect.poll(async () => page.evaluate(() => {
        const ctx = window.SillyTavern.getContext();
        const ch = ctx.characters?.[ctx.characterId];
        return ch?.data?.extensions?.neconyan_home_character?.id || '';
    }), { timeout: 20000 }).toBe('mecha-kris');

    // Wait for neutral sprite to load cleanly in chat without 404 or broken image.
    await expect.poll(async () => page.evaluate(() => {
        const img = document.getElementById('expression-image');
        if (!img) return { ready: false, src: '', complete: false, naturalWidth: 0, naturalHeight: 0 };
        const src = img.getAttribute('src') || '';
        return {
            ready: src.includes('neutral.webp') && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
            src,
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
        };
    }), { timeout: 20000 }).toEqual(expect.objectContaining({
        ready: true,
    }));

    const activeState = await page.evaluate(async lorebookName => {
        const ctx = window.SillyTavern.getContext();
        const ch = ctx.characters[ctx.characterId];
        const stem = String(ch?.avatar || '').replace(/\.[^.]+$/, '');
        const override = (ctx.extensionSettings?.expressionOverrides || []).find(item => item?.name === stem) || null;
        const worldModule = await import('/scripts/world-info.js');
        const img = document.getElementById('expression-image');
        return {
            name: ch?.name,
            avatar: ch?.avatar,
            homeMarker: ch?.data?.extensions?.neconyan_home_character || null,
            hasAssistantMarker: Boolean(ch?.data?.extensions?.neconyan_assistant),
            linkedWorld: ch?.data?.extensions?.world || '',
            activeMode: window.NeconyanShell?.getActiveMode?.() || '',
            override,
            worldCount: (worldModule.world_names || []).filter(n => n === lorebookName).length,
            exprSrc: img?.getAttribute('src') || '',
            exprWidth: img?.naturalWidth || 0,
            exprHeight: img?.naturalHeight || 0,
            chatLength: Array.isArray(ctx.chat) ? ctx.chat.length : 0,
        };
    }, LOREBOOK_NAME);

    expect(activeState.name).toBe('Mecha-Kris');
    expect(activeState.homeMarker?.id).toBe('mecha-kris');
    expect(activeState.hasAssistantMarker).toBe(false);
    expect(activeState.linkedWorld).toBe(LOREBOOK_NAME);
    expect(activeState.activeMode).toBe('roleplay');
    expect(activeState.override?.path).toBe('Neconyan Characters/mecha-kris');
    expect(activeState.worldCount).toBe(1);
    expect(activeState.exprSrc).toContain('neutral.webp');
    expect(activeState.exprWidth).toBeGreaterThan(0);
    expect(activeState.exprHeight).toBeGreaterThan(0);
    expect(activeState.chatLength).toBeGreaterThan(0);

    // Verify all 28 sprites via sprites API and all 49 entries in Mecha-Kris' World via worldinfo API.
    const spritesRes = await page.request.get(`/api/sprites/get?name=${encodeURIComponent(activeState.override.path)}`);
    expect(spritesRes.ok()).toBe(true);
    const spritesList = await spritesRes.json();
    expect(spritesList).toHaveLength(28);

    const csrfToken = await getCsrfToken(page);
    const worldRes = await page.request.post('/api/worldinfo/get', {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { name: LOREBOOK_NAME },
    });
    expect(worldRes.ok()).toBe(true);
    const worldData = await worldRes.json();
    expect(Object.keys(worldData.entries || {})).toHaveLength(49);

    // 4. Returning to Home and clicking Open again reuses the existing character without duplicating it or the lorebook.
    await openHomeFromWorkspace(page);
    const reopenPromise = page.waitForResponse(
        response => response.url().endsWith('/api/characters/home/install') && response.request().method() === 'POST',
    );
    await page.locator('article[data-home-character-id="mecha-kris"] [data-home-character-open]').click();
    const reopenRes = await reopenPromise;
    expect(reopenRes.ok()).toBe(true);
    const reopenBody = await reopenRes.json();
    expect(reopenBody.created).toBe(false);
    expect(reopenBody.lorebookCreated).toBe(false);
    expect(reopenBody.avatar).toBe(activeState.avatar);

    await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/, { timeout: 30000 });
    const afterReopenCounts = await page.evaluate(async lorebookName => {
        const ctx = window.SillyTavern.getContext();
        const worldModule = await import('/scripts/world-info.js');
        return {
            mechaCount: ctx.characters.filter(c => c?.data?.extensions?.neconyan_home_character?.id === 'mecha-kris').length,
            worldCount: (worldModule.world_names || []).filter(n => n === lorebookName).length,
        };
    }, LOREBOOK_NAME);
    expect(afterReopenCounts.mechaCount).toBe(1);
    expect(afterReopenCounts.worldCount).toBe(1);

    // 5. Deleting Mecha-Kris and reloading keeps Mecha-Kris deleted (no boot-time auto-recreation).
    const deleteRes = await page.request.post('/api/characters/delete', {
        headers: { 'X-CSRF-Token': csrfToken },
        data: { avatar_url: activeState.avatar, delete_chats: true },
    });
    expect(deleteRes.ok()).toBe(true);

    reloading = true;
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    reloading = false;
    await waitForHomeReady(page);
    const afterDeleteReload = await page.evaluate(() => {
        const ctx = window.SillyTavern.getContext();
        return ctx.characters.filter(c => c?.data?.extensions?.neconyan_home_character?.id === 'mecha-kris' || c?.name === 'Mecha-Kris').length;
    });
    expect(afterDeleteReload).toBe(0);

    // 6. Deliberately clicking Open on Home again recreates Mecha-Kris without duplicating Mecha-Kris' World.
    const recreatePromise = page.waitForResponse(
        response => response.url().endsWith('/api/characters/home/install') && response.request().method() === 'POST',
    );
    await page.locator('article[data-home-character-id="mecha-kris"] [data-home-character-open]').click();
    const recreateRes = await recreatePromise;
    expect(recreateRes.ok()).toBe(true);
    const recreateBody = await recreateRes.json();
    expect(recreateBody.created).toBe(true);
    expect(recreateBody.lorebookCreated).toBe(false);
    expect(recreateBody.spriteCount).toBe(28);

    await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/, { timeout: 30000 });
    const afterRecreateCounts = await page.evaluate(async lorebookName => {
        const ctx = window.SillyTavern.getContext();
        const worldModule = await import('/scripts/world-info.js');
        return {
            mechaCount: ctx.characters.filter(c => c?.data?.extensions?.neconyan_home_character?.id === 'mecha-kris').length,
            worldCount: (worldModule.world_names || []).filter(n => n === lorebookName).length,
        };
    }, LOREBOOK_NAME);
    expect(afterRecreateCounts.mechaCount).toBe(1);
    expect(afterRecreateCounts.worldCount).toBe(1);

    expect(failedMechaResponses).toEqual([]);
    expect(pageErrors).toEqual([]);
});

test('phone layout (393x852) keeps Mecha-Kris Home card and Open button unclipped with 44px tap targets', async ({ browser }) => {
    const context = await browser.newContext({
        viewport: { width: 393, height: 852 },
        isMobile: true,
        hasTouch: true,
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
        await isolateSettingsSaves(page);
        await installUiDismissHandlers(page);
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await waitForHomeReady(page);

        const card = page.locator('article[data-home-character-id="mecha-kris"]');
        // Retry if the post-pageshow foreground refresh replaces the panel mid-scroll.
        await expect(async () => {
            await card.scrollIntoViewIfNeeded();
        }).toPass({ timeout: 10_000 });
        await expect.poll(async () => page.evaluate(() => {
            const img = document.querySelector('article[data-home-character-id="mecha-kris"] .neconyan-home-character-portrait');
            return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
        }), { timeout: 10_000 }).toBe(true);

        const metrics = await page.evaluate(() => {
            const cardEl = document.querySelector('[data-home-character-id="mecha-kris"]');
            const btnEl = cardEl?.querySelector('[data-home-character-open]');
            const toggleEl = document.querySelector('[data-action="collapse-home-characters"]');
            const labelEl = btnEl?.querySelector('[data-home-character-action-label]');
            const imgEl = cardEl?.querySelector('.neconyan-home-character-portrait');
            const cardRect = cardEl.getBoundingClientRect();
            const btnRect = btnEl.getBoundingClientRect();
            const labelRect = labelEl.getBoundingClientRect();
            const toggleRect = toggleEl.getBoundingClientRect();
            return {
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
                cardLeft: cardRect.left,
                cardRight: cardRect.right,
                btnWidth: btnRect.width,
                btnHeight: btnRect.height,
                btnLeft: btnRect.left,
                btnRight: btnRect.right,
                labelLeft: labelRect.left,
                labelRight: labelRect.right,
                labelScrollWidth: labelEl.scrollWidth,
                labelClientWidth: labelEl.clientWidth,
                toggleHeight: toggleRect.height,
                portraitLoaded: Boolean(imgEl && imgEl.complete && imgEl.naturalWidth > 0),
            };
        });

        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
        expect(metrics.cardLeft).toBeGreaterThanOrEqual(0);
        expect(metrics.cardRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
        expect(metrics.btnWidth).toBeGreaterThanOrEqual(44);
        expect(metrics.btnHeight).toBeGreaterThanOrEqual(44);
        expect(metrics.btnRight).toBeLessThanOrEqual(metrics.innerWidth + 1);
        expect(metrics.labelScrollWidth).toBeLessThanOrEqual(metrics.labelClientWidth + 1);
        expect(metrics.labelLeft).toBeGreaterThanOrEqual(metrics.btnLeft);
        expect(metrics.labelRight).toBeLessThanOrEqual(metrics.btnRight);
        expect(metrics.toggleHeight).toBeGreaterThanOrEqual(44);
        expect(metrics.portraitLoaded).toBe(true);
        expect(pageErrors).toEqual([]);
    } finally {
        await context.close();
    }
});

// Accent Profiles that cover a pale pair, a dark primary and a dark secondary accent.
const CONTRAST_PROFILES = [
    { name: 'Mint Glass' },
    { name: 'Plum Wine', reloadOn: ['light'] },
    { name: 'Warning Tape', reloadOn: ['dark', 'light'] },
];
const CALICO_THEMES = [['dark', 'Neconyan Calico Dark'], ['light', 'Neconyan Calico']];

test('Mecha-Kris Home Open button keeps its label readable on both Calico tones with the theme accent and real Accent Profiles, before and after a reload', async ({ page }) => {
    const pageErrors = [];
    let reloading = false;
    page.on('pageerror', err => {
        // See the first test: WebKit logs an access-control error for every request a reload cancels.
        if (reloading && /due to access control checks\.$/.test(err.message)) return;
        pageErrors.push(err.message);
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await isolateSettingsSaves(page);
    await installUiDismissHandlers(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForHomeReady(page);

    const openBtn = page.locator('article[data-home-character-id="mecha-kris"] [data-home-character-open]');
    const results = {};
    const measure = async label => {
        await settleCssTransitions(page);
        results[label] = await measureButtonContrast(openBtn);
        expect(results[label].contrast, label).toBeGreaterThanOrEqual(4.5);
    };
    const reload = async () => {
        reloading = true;
        try {
            await page.reload({ waitUntil: 'domcontentloaded' });
        } finally {
            reloading = false;
        }
        await waitForHomeReady(page);
    };

    // A reload used to repaint a picked accent on Calico Light, because the contrast pass treats the two
    // accent colours as text, and a dark secondary accent used to make the label unreadable on the fill.
    for (const [tone, themeName] of CALICO_THEMES) {
        await selectColorTheme(page, themeName);
        await measure(`${tone} Calico, theme accent`);

        for (const { name, reloadOn = [] } of CONTRAST_PROFILES) {
            const profile = await applyAccentProfile(page, name);
            await measure(`${tone} Calico, ${name}`);
            if (!reloadOn.includes(tone)) continue;

            await reload();
            expect(await readAccent(page), `${tone} Calico, ${name} after reload`).toMatchObject({
                theme: themeName,
                quote: profile.quote,
                underline: profile.underline,
            });
            await measure(`${tone} Calico, ${name} after reload`);
        }
    }

    expect(pageErrors).toEqual([]);
});

for (const device of ['desktop', 'phone']) {
    test(`Open Mecha-Kris uses the Choose a character button in every shell style on ${device}`, async ({ browser }) => {
        const context = await browser.newContext(device === 'phone'
            ? { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }
            : { viewport: { width: 1280, height: 900 } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));
        const differences = {};

        try {
            await isolateSettingsSaves(page);
            await installUiDismissHandlers(page);
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await waitForHomeReady(page);

            for (const shellStyle of SHELL_STYLES) {
                await switchShellStyle(page, shellStyle);
                await dismissTransientOverlays(page);
                differences[shellStyle] = await compareOpenWithChooseButton(page);
            }
        } finally {
            await switchShellStyle(page, 'calico').catch(() => {});
            await context.close();
        }

        expect(differences).toEqual(Object.fromEntries(SHELL_STYLES.map(shellStyle => [shellStyle, {}])));
        expect(pageErrors).toEqual([]);
    });
}
