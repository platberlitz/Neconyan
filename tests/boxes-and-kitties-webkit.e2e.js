/* global document, window */
import { expect, webkit } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import {
    ROOT,
    contrastProblems,
    findEncounter,
    goToChoice,
    goToChoicesPage,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    playToEnd,
    press,
    settle,
    useAccent,
    useStyle,
    useTheme,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// M5.4: Real Playwright WebKit verification (phone 393x852 + desktop 1280x900)
// and accessibility / contrast / Kittyless / Shell Style sweep across views.
// Note: Playwright runs desktop WebKit on Linux (not a physical iPhone), so
// iOS Safari mobile viewport results are inferred via IPHONE_SAFARI_CONTEXT
// and applyIOSOnlyCss.

const MINT = 'rgba(110, 231, 183, 1)';
const PLUM = 'rgba(126, 34, 206, 1)';

test.describe.configure({ mode: 'serial' });

async function a11yAudit(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        if (!root) return ['missing #bk-root'];
        const issues = [];
        if (root.getAttribute('role') !== 'region') {
            issues.push(`#bk-root role expected region, got ${root.getAttribute('role')}`);
        }
        if (!root.getAttribute('aria-label')) {
            issues.push('#bk-root missing aria-label');
        }
        const rawH3 = [...root.querySelectorAll('h3, h4, h5, h6')];
        if (rawH3.length) {
            issues.push(`raw heading inside #bk-root: ${rawH3.map(n => `${n.tagName}.${n.className}`).join(', ')}`);
        }
        for (const list of root.querySelectorAll('[role="list"]')) {
            const badChild = [...list.children].find(child => child.getAttribute('role') !== 'listitem' && child.tagName !== 'LI');
            if (badChild) issues.push(`invalid role=list child: ${badChild.tagName}.${badChild.className}`);
        }
        for (const button of root.querySelectorAll('button')) {
            if (button.getClientRects().length === 0) continue;
            const label = (button.getAttribute('aria-label') || button.textContent || '').trim();
            if (!label) issues.push(`unlabelled button: ${button.className}`);
        }
        return issues;
    });
}

async function openMenuAction(page, selector, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
    await press(page, page.locator(`${ROOT} .bk-menu ${selector}`), phone);
}

async function setKittyless(page, enabled) {
    await page.evaluate(flag => {
        if (flag) document.documentElement.dataset.sbKittyless = 'true';
        else delete document.documentElement.dataset.sbKittyless;
    }, enabled);
    await settle(page);
}

async function openWebKitPage(app, { phone }) {
    const browser = await webkit.launch();
    const contextOptions = phone
        ? { ...IPHONE_SAFARI_CONTEXT, baseURL: app.url, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 393, height: 852 } }
        : { baseURL: app.url, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } };
    const context = await browser.newContext(contextOptions);
    if (phone) await installIPhoneSafari(context, { standalone: false });

    const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
    const headers = { 'X-CSRF-Token': csrf.token, Connection: 'close' };
    const login = await context.request.post('/api/users/login', { headers, data: { handle: 'default-user', password: '' } });
    expect(login.ok()).toBe(true);

    const pageErrors = [];
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    page.on('pageerror', error => pageErrors.push(error?.message || String(error)));
    await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
    await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.bkWebKitReady = true; }, { once: true }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.waitForFunction(() => window.bkWebKitReady === true, undefined, { timeout: 60000 });
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible()) {
        await skip.click();
        await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
    }
    await page.addStyleTag({
        content: [
            '#nn-update-toast, #toast-container { display: none; }',
            // Strip host-chrome backdrop-filter in Linux WebKit (#bk-root itself
            // has zero backdrop-filter) so Linux WebKit does not stall at ~2 fps.
            'body > :not(#bk-root), body > :not(#bk-root) * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }',
        ].join('\n'),
    });
    if (phone) await applyIOSOnlyCss(page);
    return { browser, context, page, pageErrors };
}

async function runWebKitWalkthrough(app, { phone }) {
    const { browser, context, page, pageErrors } = await openWebKitPage(app, { phone });
    try {
        // 1. Hall
        await openMode(page);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);

        // 2. Setup + radiogroup keyboard navigation
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 20000 });
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);
        if (!phone) {
            await goToSetupStep(page, 'rules', phone);
            const firstTier = page.locator(`${ROOT} [data-bk-group="tier"] [role="radio"]`).first();
            await firstTier.focus();
            await page.keyboard.press('ArrowRight');
            await expect(page.locator(`${ROOT} [data-bk-group="tier"] [role="radio"]`).nth(1)).toHaveAttribute('aria-checked', 'true');
            await page.keyboard.press('ArrowLeft');
        }

        // 3. Begin campaign -> Table (Bella + GM story so fights appear cleanly)
        await goToSetupStep(page, 'gm', phone);
        const bellaCard = page.locator(`${ROOT} .bk-gm-card[data-bk-gm='bella']`);
        await press(page, bellaCard, phone);
        await press(page, page.locator(`${ROOT} .bk-gm-story label`), phone);
        await goToSetupStep(page, 'character', phone);
        await page.locator('#bk-setup-name').fill('Wren Ashdown');
        await goToSetupStep(page, 'rules', phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='housecat']`), phone);
        await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
        await goToSetupStep(page, 'terms', phone);
        await press(page, page.locator('#bk-setup-accept'), phone);
        await press(page, page.locator(`${ROOT} .bk-begin`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 45000 });
        await waitForChoices(page);
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);

        // Verify horizontal book pager turns cleanly to the Choices page in WebKit
        await goToChoicesPage(page, phone);
        await expect(page.locator(`${ROOT} .bk-page[data-bk-page-kind='choices'][data-bk-active='true']`)).toHaveCount(1);
        const motionTarget = page.locator(`${ROOT} .bk-page--choices .bk-plaque`).first();
        await goToChoice(page, motionTarget, phone);

        // Wave 2 motion: fresh choices rise in Balanced and Rich, while Lite and Reduce Motion zero every animation.
        const readMotion = () => page.evaluate(() => {
            const root = document.querySelector('#bk-root');
            const choices = root?.querySelector('.bk-page[data-bk-active="true"] .bk-choices');
            const plaque = choices?.querySelector('.bk-plaque');
            if (!plaque) return null;
            const before = { perf: root.dataset.bkPerf, motion: root.dataset.bkMotion, reduced: document.body.classList.contains('reduced-motion') };
            const read = (perf, reduced) => {
                root.dataset.bkPerf = perf;
                root.dataset.bkMotion = 'follow';
                document.body.classList.toggle('reduced-motion', reduced);
                delete choices.dataset.bkFresh;
                plaque.getAnimations();
                choices.dataset.bkFresh = 'true';
                return plaque.getAnimations().filter(animation => animation.animationName === 'bk-plaque-in').length;
            };
            const result = { balanced: read('balanced', false), rich: read('rich', false), lite: read('lite', false), reduced: read('balanced', true) };
            root.dataset.bkPerf = before.perf;
            root.dataset.bkMotion = before.motion;
            document.body.classList.toggle('reduced-motion', before.reduced);
            delete choices.dataset.bkFresh;
            return result;
        });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        expect(await readMotion()).toEqual({ balanced: 1, rich: 1, lite: 0, reduced: 0 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(await readMotion(), 'the system Reduce Motion setting zeroes the rise too').toEqual({ balanced: 0, rich: 0, lite: 0, reduced: 0 });

        // 4. Spoken Dialogue (phone unified 'Act or speak' modal <dialog> / desktop inline bar)
        const sayPill = page.locator(`${ROOT} .bk-say-pill`).first();
        await goToChoice(page, sayPill, phone);
        await press(page, sayPill, phone);
        if (phone) {
            const sayTab = page.locator('#bk-action-tab-say');
            await expect(sayTab).toBeVisible({ timeout: 10000 });
            await press(page, sayTab, true);
        }
        const input = page.locator('#bk-say-input');
        await expect(input).toBeVisible({ timeout: 10000 });
        await input.fill('Careful with that lantern.');
        await expect(page.locator('.bk-say-count')).toContainText('254 left');
        await settle(page);
        expect(await layoutProblems(page, { phone })).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(input).toBeHidden({ timeout: 10000 });

        // 5. Table Studio
        await openMenuAction(page, '.bk-studio-open', phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 20000 });
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);
        await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 20000 });
        await waitForChoices(page);

        // 6. Battle view (real encounter)
        expect(await findEncounter(page, phone), 'the table offers a fight').toBe(true);
        const fight = page.locator(`${ROOT} .bk-encounter .bk-plaque`).first();
        await goToChoice(page, fight, phone);
        await press(page, fight, phone);
        await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);

        // Verify vertical scroll container works in WebKit
        const scrollOk = await page.evaluate(() => {
            const scroller = document.querySelector('#bk-root .bk-scroll');
            if (!scroller) return false;
            scroller.scrollTop = 40;
            const moved = scroller.scrollHeight <= scroller.clientHeight + 2 || scroller.scrollTop > 0;
            scroller.scrollTop = 0;
            return moved;
        });
        expect(scrollOk).toBe(true);

        // 7. Finish campaign -> Ending Ceremony -> Chronicle
        await playToEnd(page, { phone });
        await expect(page.locator(`${ROOT} .bk-ending`)).toBeVisible({ timeout: 45000 });
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);

        await press(page, page.locator(`${ROOT} .bk-open-chronicle`), phone);
        await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 20000 });
        await settle(page);
        expect(await a11yAudit(page)).toEqual([]);
        expect(await layoutProblems(page, { phone })).toEqual([]);
        expect(pageErrors).toEqual([]);
        return { finished: true };
    } finally {
        await context.close();
        await browser.close();
    }
}

test('real Playwright WebKit phone (393x852, inferred iOS Safari) walkthrough across views', async ({ app }) => {
    test.setTimeout(300_000);
    const result = await runWebKitWalkthrough(app, { phone: true });
    expect(result.finished).toBe(true);
});

test('real Playwright WebKit desktop (1280x900) walkthrough across views', async ({ app }) => {
    test.setTimeout(300_000);
    const result = await runWebKitWalkthrough(app, { phone: false });
    expect(result.finished).toBe(true);
});

test('accessibility, keyboard navigation, contrast, Windows 98 and Kittyless sweep across views', async ({ app }) => {
    test.setTimeout(300_000);
    const { page } = await openAccount(app, { phone: false });
    await page.setViewportSize({ width: 1280, height: 900 });

    await openMode(page);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
    expect(await a11yAudit(page)).toEqual([]);

    // Begin a Short Housecat campaign and test keyboard nav in Setup
    await press(page, page.locator(`${ROOT} .bk-new-game`), false);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 20000 });
    expect(await a11yAudit(page)).toEqual([]);

    // Radiogroup ArrowRight / End / Home keyboard navigation
    await goToSetupStep(page, 'rules', false);
    const tierRadios = page.locator(`${ROOT} [data-bk-group="tier"] [role="radio"]`);
    await tierRadios.first().focus();
    await page.keyboard.press('End');
    await expect(tierRadios.last()).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Home');
    await expect(tierRadios.first()).toHaveAttribute('aria-checked', 'true');
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), false);

    await goToSetupStep(page, 'character', false);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'terms', false);
    await press(page, page.locator('#bk-setup-accept'), false);
    await press(page, page.locator(`${ROOT} .bk-begin`), false);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 45000 });
    await waitForChoices(page);

    // Table menu focus & keyboard ArrowDown / Escape
    await page.locator(`${ROOT} .bk-menu-button`).click();
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible();
    const focusedRole = await page.evaluate(() => document.activeElement?.getAttribute('role'));
    expect(focusedRole).toBe('menuitem');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeHidden();

    // Tablist keyboard navigation on Table tabs
    const firstTab = page.locator(`${ROOT} .bk-log-tabs [role="tab"]`).first();
    await firstTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(`${ROOT} .bk-log-tabs [role="tab"]`).nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowLeft');

    // Contrast & layout sweep across Calico Default, Calico Dark, Mint Glass, Plum Wine, Windows 98, and Kittyless
    const looks = [
        { name: 'Calico Default', setup: async () => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); } },
        { name: 'Calico Dark', setup: async () => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico Dark'); } },
        { name: 'Calico Mint Glass', setup: async () => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); await useAccent(page, MINT); } },
        { name: 'Calico Plum Wine', setup: async () => { await setKittyless(page, false); await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico Dark'); await useAccent(page, PLUM); } },
        { name: 'Windows 98', setup: async () => { await setKittyless(page, false); await useStyle(page, 'windows-98'); await useTheme(page, 'Neconyan Calico'); } },
        { name: 'Kittyless', setup: async () => { await useStyle(page, 'calico'); await useTheme(page, 'Neconyan Calico'); await setKittyless(page, true); } },
    ];

    for (const look of looks) {
        await look.setup();
        await settle(page);
        expect(await layoutProblems(page, { phone: false }), `${look.name} layout`).toEqual([]);
        expect(await contrastProblems(page), `${look.name} contrast`).toEqual([]);
    }
    await setKittyless(page, false);
    await useStyle(page, 'calico');
    await useTheme(page, 'Neconyan Calico');

    // Workshop accessibility & layout: people list, person workspace, Backgrounds tab
    await openMenuAction(page, '.bk-asset-studio-open', false);
    await expect(page.locator(`${ROOT} .bk-workshop .bk-ws-row`).first()).toBeVisible({ timeout: 20000 });
    await settle(page);
    expect(await a11yAudit(page)).toEqual([]);
    expect(await layoutProblems(page, { phone: false })).toEqual([]);
    await press(page, page.locator(`${ROOT} .bk-ws-row[data-bk-key='pc']`), false);
    await expect(page.locator(`${ROOT} .bk-ws-face`)).toHaveCount(14, { timeout: 20000 });
    await settle(page);
    expect(await a11yAudit(page)).toEqual([]);
    expect(await layoutProblems(page, { phone: false })).toEqual([]);
    await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`), false);
    await expect(page.locator(`${ROOT} .bk-as-source-tabs`)).toBeVisible({ timeout: 20000 });
    const firstSourceTab = page.locator(`${ROOT} .bk-as-source-tabs [role="tab"]`).first();
    await firstSourceTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(`${ROOT} .bk-as-source-tabs [role="tab"]`).nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(page.locator(`${ROOT} .bk-as-source-tabs [role="tab"]`).nth(2)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`${ROOT} .bk-as-file-input`)).toHaveAttribute('tabindex', '-1');

    // Art Packs accessibility & layout
    await press(page, page.locator(`${ROOT} .bk-art-open`), false);
    await expect(page.locator(`${ROOT} .bk-art-packs`)).toBeVisible({ timeout: 20000 });
    await settle(page);
    expect(await a11yAudit(page)).toEqual([]);
    expect(await layoutProblems(page, { phone: false })).toEqual([]);
});
