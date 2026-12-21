/* global document, getComputedStyle, innerHeight, innerWidth, requestAnimationFrame */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, contrastProblems, openAccount, openMode, openStudioTab, press, screenshot, useAccent } from './boxes-and-kitties-e2e-helpers.js';
import { applyIOSOnlyCss, installIPhoneApp, IPHONE_APP_CONTEXT } from './ios-safari-emulation.js';

// On phones Table Studio leads with its settings: the live preview stays folded behind a Show preview
// control until the player asks for it, on every visit. Desktop keeps the preview beside the controls.
// The iPhone run emulates the status bar and home indicator insets (inferred for iOS, not measured on one).
const VARIANTS = [
    { name: 'phone-852', phone: true, viewport: { width: 393, height: 852 } },
    { name: 'phone-667', phone: true, viewport: { width: 375, height: 667 } },
    { name: 'iphone-app-852', phone: true, ios: true, viewport: { width: 393, height: 852 }, top: 59, bottom: 34 },
    { name: 'desktop', phone: false, viewport: { width: 1280, height: 900 } },
];
const ACCENTS = [
    ['default', null],
    ['mint-glass', 'rgba(110,231,183,1)'],
    ['plum-wine', 'rgba(126,34,206,1)'],
];
const TOGGLE = `${ROOT} .bk-studio-preview-toggle`;
const PREVIEW = `${ROOT} .bk-studio-preview`;

function errorsOf(page) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    return errors;
}

async function openVariant(app, variant) {
    if (!variant.ios) {
        const { page } = await openAccount(app, { phone: variant.phone, contextOptions: { viewport: variant.viewport } });
        await openMode(page);
        return page;
    }
    const account = await app.account({
        phone: true,
        seedConversation: false,
        configureSettings: saved => { saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' }; },
        contextOptions: { ...IPHONE_APP_CONTEXT, viewport: variant.viewport },
    });
    await installIPhoneApp(account.context);
    const page = await account.open({ workspace: false, timeout: 30000 });
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: variant.top, right: 0, bottom: variant.bottom, left: 0 } });
    await applyIOSOnlyCss(page);
    await openMode(page);
    await applyIOSOnlyCss(page);
    return page;
}

async function openStudio(page, variant) {
    await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`).first(), variant.phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-studio-stylesheet')?.sheet || document.querySelector('link[href*="neconyan-boxes-and-kitties-studio.css"]')?.sheet));
    if (variant.ios) await applyIOSOnlyCss(page);
    await settleCssTransitions(page);
}

async function closeStudio(page, variant) {
    await press(page, page.locator(`${ROOT} .bk-studio-back`), variant.phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
}

// Measures the Studio in one pass after paint: where the settings, tab bar, toggle and preview sit.
function measure(page, top = 0, bottom = 0) {
    return page.evaluate(async ([insetTop, insetBottom]) => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const rect = selector => {
            const node = document.querySelector(selector);
            if (!node || !node.getClientRects().length) return null;
            const box = node.getBoundingClientRect();
            return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
        };
        const toggle = document.querySelector('#bk-root .bk-studio-preview-toggle');
        const preview = document.querySelector('#bk-root .bk-studio-preview');
        const body = document.querySelector('#bk-root .bk-studio-body');
        const tabs = rect('#bk-root .bk-studio-tabs');
        const hit = box => {
            if (!box) return false;
            const node = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return Boolean(node && (node === toggle || toggle?.contains(node)));
        };
        const toggleBox = rect('#bk-root .bk-studio-preview-toggle');
        return {
            viewport: { width: innerWidth, height: innerHeight },
            free: { top: insetTop, bottom: innerHeight - insetBottom },
            toggle: toggleBox,
            toggleHit: hit(toggleBox),
            toggleText: toggle?.textContent.trim() || '',
            expanded: toggle?.getAttribute('aria-expanded') || null,
            controls: toggle?.getAttribute('aria-controls') || null,
            previewId: preview?.id || '',
            previewShown: Boolean(preview && preview.getClientRects().length && getComputedStyle(preview).display !== 'none'),
            preview: rect('#bk-root .bk-studio-preview'),
            frame: rect('#bk-root .bk-studio-preview .bk-studio-stage-frame'),
            settings: rect('#bk-root .bk-studio-controls'),
            tabs,
            columns: body ? getComputedStyle(body).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
            sideways: document.documentElement.scrollWidth > innerWidth + 1,
            focused: document.activeElement === toggle,
        };
    }, [top, bottom]);
}

function expectFolded(at, variant) {
    expect(at.toggle, 'Show preview is on screen').not.toBeNull();
    expect(at.toggleText).toBe('Show preview');
    expect(at.expanded).toBe('false');
    expect(at.controls).toBe(at.previewId);
    expect(at.previewId).toBe('bk-studio-preview');
    expect(at.previewShown, 'the preview starts folded').toBe(false);
    expect(at.toggle.height).toBeGreaterThanOrEqual(44);
    expect(at.toggle.width).toBeGreaterThan(at.viewport.width * 0.8);
    expect(at.toggle.top).toBeGreaterThanOrEqual(at.free.top - 1);
    expect(at.toggleHit, 'nothing covers Show preview').toBe(true);
    expect(at.tabs.top).toBeGreaterThanOrEqual(at.free.top - 1);
    expect(at.tabs.bottom).toBeLessThanOrEqual(at.free.bottom + 1);
    // The settings lead: they start straight under the toggle and take most of the screen.
    expect(at.settings.top - at.toggle.bottom).toBeGreaterThanOrEqual(0);
    expect(at.settings.top - at.toggle.bottom).toBeLessThan(32);
    expect(at.settings.height).toBeGreaterThan(at.viewport.height * 0.55);
    expect(at.sideways, `${variant.name} has no sideways scroll`).toBe(false);
}

async function accentContrast(page, label, info) {
    for (const [name, rgba] of ACCENTS) {
        if (rgba) await useAccent(page, rgba);
        await settleCssTransitions(page);
        expect(await contrastProblems(page, { text: [TOGGLE.replace(`${ROOT} `, '#bk-root ')] }), `${label} ${name}`).toEqual([]);
        await screenshot(page, info, `bk-studio-phone-${label}-accent-${name}`);
    }
    await useAccent(page, 'rgba(217,119,6,1)');
}

for (const variant of VARIANTS) {
    test(`Table Studio on ${variant.name} leads with the settings and shows the preview on request`, async ({ app }, info) => {
        test.setTimeout(240000);
        const page = await openVariant(app, variant);
        const errors = errorsOf(page);
        await openStudio(page, variant);
        // First capture before any assertion, so a run on the older build keeps its 'before' screen.
        await screenshot(page, info, `bk-studio-phone-${variant.name}-open`);

        if (!variant.phone) {
            const at = await measure(page);
            expect(at.toggle, 'desktop has no Show preview control').toBeNull();
            expect(at.previewShown).toBe(true);
            expect(at.frame).not.toBeNull();
            expect(at.columns, 'desktop keeps the preview beside the controls').toBe(2);
            expect(at.preview.right).toBeLessThanOrEqual(at.settings.left + 1);
            expect(at.sideways).toBe(false);
            expect(errors).toEqual([]);
            return;
        }

        const folded = await measure(page, variant.top || 0, variant.bottom || 0);
        expectFolded(folded, variant);

        await press(page, page.locator(TOGGLE), true);
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'true');
        await expect(page.locator(PREVIEW)).toBeVisible();
        await expect(page.locator(`${PREVIEW} .bk-studio-stage-frame`)).toBeVisible();
        const opened = await measure(page, variant.top || 0, variant.bottom || 0);
        expect(opened.toggleText).toBe('Hide preview');
        expect(opened.preview.height).toBeGreaterThan(80);
        expect(opened.preview.height).toBeLessThanOrEqual(opened.viewport.height * 0.31 + 1);
        expect(opened.settings.height, 'the settings keep room while the preview shows').toBeGreaterThan(160);
        expect(opened.toggleHit, 'Hide preview stays reachable').toBe(true);
        expect(opened.sideways).toBe(false);
        await screenshot(page, info, `bk-studio-phone-${variant.name}-preview`);

        // The open preview is live: switching to Choices and widgets redraws it with plaques.
        await openStudioTab(page, 'choices-widgets', true);
        await expect(page.locator(`${PREVIEW} .bk-plaque`).first()).toBeVisible();
        await screenshot(page, info, `bk-studio-phone-${variant.name}-preview-choices`);

        await press(page, page.locator(TOGGLE), true);
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'false');
        await expect(page.locator(PREVIEW)).toBeHidden();
        expect(await page.locator(TOGGLE).textContent()).toContain('Show preview');

        // Keyboard: Enter opens and closes it, and focus stays on the control.
        await page.locator(TOGGLE).focus();
        await page.keyboard.press('Enter');
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'true');
        await page.keyboard.press('Enter');
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'false');
        expect((await measure(page)).focused, 'focus stays on the toggle').toBe(true);

        // A setting tapped while folded, then the preview opened: the next tap must land
        // where the player aimed, not on a control the list scrolled into its place.
        await openStudioTab(page, 'stage-type', true);
        const segment = theme => page.locator(`${ROOT} [data-bk-field="bubble.theme"] .bk-studio-segment[data-bk-value="${theme}"]`);
        await segment('comic-manga').scrollIntoViewIfNeeded();
        await press(page, segment('comic-manga'), true);
        await press(page, page.locator(TOGGLE), true);
        await expect(page.locator(PREVIEW)).toBeVisible();
        await segment('storybook').scrollIntoViewIfNeeded();
        const aimed = await segment('storybook').boundingBox();
        await press(page, segment('storybook'), true);
        const landed = await segment('storybook').boundingBox();
        expect(Math.abs(landed.y - aimed.y), 'the settings stay put after opening the preview').toBeLessThanOrEqual(2);
        await expect(segment('storybook')).toHaveAttribute('aria-pressed', 'true');
        await press(page, page.locator(TOGGLE), true);
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'false');

        if (variant.name === 'phone-852') await accentContrast(page, variant.name, info);

        // Leaving and coming back starts folded again, even after it was left open.
        await press(page, page.locator(TOGGLE), true);
        await expect(page.locator(TOGGLE)).toHaveAttribute('aria-expanded', 'true');
        await closeStudio(page, variant);
        await openStudio(page, variant);
        expectFolded(await measure(page, variant.top || 0, variant.bottom || 0), variant);
        await screenshot(page, info, `bk-studio-phone-${variant.name}-reopened`);
        expect(errors).toEqual([]);
    });
}
