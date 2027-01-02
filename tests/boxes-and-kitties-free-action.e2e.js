/* global document, getComputedStyle, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, currentTurnNumber, findEncounter, goToChoice, goToChoicesPage, layoutProblems, openAccount, openMode,
    openStudioTab, playToEnd, press, screenshot, settle, useAccent, useStyle, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

const KEYBOARD_VIEWPORT_HEIGHT = 852 - 336;
const PHONE_PRESETS = ['phantom-stage', 'casebook-column', 'tactical-minimal'];
const ACCENT_SAMPLES = [
    ['calico', null],
    ['mint-glass', 'rgba(110,231,183,1)'],
    ['plum-wine', 'rgba(126,34,206,1)'],
];
const NON_CALICO_STYLES = ['clean-minimal', 'windows-98'];
const SCREENS_DIR = process.env.NECONYAN_BK_SCREENS_DIR || '';

async function saveScreen(page, info, name) {
    if (SCREENS_DIR) {
        fs.mkdirSync(SCREENS_DIR, { recursive: true });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(SCREENS_DIR, `${name}.png`) });
        return;
    }
    await screenshot(page, info, name);
}

function measureTopPlacement(page, triggerSelector, cardSelector) {
    return page.evaluate(([trigSel, firstSel]) => {
        const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
        const onPage = sel => {
            const all = [...document.querySelectorAll(sel)];
            if (!active) return all[0] ?? null;
            return all.find(node => node.closest('.bk-page') === active) ?? null;
        };
        const trigger = onPage(trigSel);
        const card = onPage(firstSel);
        if (!trigger || !card) return { ok: false, triggerMissing: !trigger, cardMissing: !card };
        const t = trigger.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        return {
            ok: t.height > 0 && c.height > 0 && t.bottom <= c.top + 1,
            triggerBottom: t.bottom,
            cardTop: c.top,
            triggerHeight: t.height,
        };
    }, [triggerSelector, cardSelector]);
}

function measurePairSymmetry(page, containerSelector) {
    return page.evaluate(sel => {
        const container = document.querySelector(sel);
        if (!container) return { missing: true };
        const buttons = [...container.children].filter(el => el.matches('button, a, .menu_button') && getComputedStyle(el).display !== 'none');
        if (buttons.length !== 2) return { missing: false, count: buttons.length };
        const [a, b] = buttons.map(el => el.getBoundingClientRect());
        return {
            missing: false,
            count: 2,
            heightDiff: Math.abs(a.height - b.height),
            widthDiff: Math.abs(a.width - b.width),
            minHeight: Math.min(a.height, b.height),
        };
    }, containerSelector);
}

function keyboard(page, height) {
    return page.evaluate(nextHeight => {
        if (nextHeight) Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => nextHeight });
        else delete window.visualViewport.height;
        window.visualViewport.dispatchEvent(new window.Event('resize'));
    }, height);
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
}

async function leaveStudio(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
}

function measurePhoneZeroScroll(page) {
    return page.evaluate(() => {
        const scroller = document.querySelector('#bk-root .bk-scroll');
        const active = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
        const pills = [...document.querySelectorAll('#bk-root .bk-act-speak-pill')];
        const pill = active ? pills.find(node => node.closest('.bk-page') === active) ?? null : pills[0] ?? null;
        return {
            scrollOverflowY: scroller ? scroller.scrollHeight - scroller.clientHeight : 0,
            docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
            pillHeight: pill ? pill.getBoundingClientRect().height : 0,
        };
    });
}


/** Phones turn pages instead of scrolling: the pill sits alone on the top choices page, and the cards go on over later pages. */
async function checkPhoneTopAction(page, phone, label, cardSelector) {
    const pill = page.locator(`${ROOT} .bk-reroll-row .bk-act-speak-pill`).first();
    await goToChoice(page, pill, phone);
    await settleCssTransitions(page);
    await expect(pill, `${label}: Act or speak pill`).toBeVisible();
    const top = await measurePhoneZeroScroll(page);
    expect(top.scrollOverflowY, `${label}: phone vertical scroll`).toBeLessThanOrEqual(2);
    expect(top.docOverflowX, `${label}: phone horizontal overflow`).toBeLessThanOrEqual(1);
    expect(top.pillHeight, `${label}: pill height`).toBeGreaterThanOrEqual(44);
    expect(await layoutProblems(page), `${label}: pill page layout`).toEqual([]);
    const pillClear = await pill.evaluate(node => {
        const bar = node.closest('.bk-story-pager').querySelector('.bk-pager-bar').getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return { clear: box.height >= 44 && box.top >= 0 && box.bottom <= bar.top - 1, bottom: Math.round(box.bottom), barTop: Math.round(bar.top) };
    });
    expect(pillClear.clear, `${label}: pill clear above pager bar ${JSON.stringify(pillClear)}`).toBe(true);
    const card = page.locator(cardSelector).first();
    await goToChoice(page, card, phone);
    await settleCssTransitions(page);
    await expect(card, `${label}: first choice card`).toBeVisible();
    expect(await layoutProblems(page), `${label}: card page layout`).toEqual([]);
    const placed = await card.evaluate(node => {
        const active = node.closest('.bk-page');
        const pager = node.closest('.bk-story-pager');
        const bar = pager.querySelector('.bk-pager-bar').getBoundingClientRect();
        const cardBox = node.getBoundingClientRect();
        const pillBox = [...active.querySelectorAll('.bk-reroll-row .bk-act-speak-pill')].map(el => el.getBoundingClientRect()).find(box => box.height > 0) ?? null;
        return {
            clear: cardBox.height > 0 && cardBox.top >= 0 && cardBox.bottom <= bar.top - 1,
            overlap: pillBox ? pillBox.bottom > cardBox.top + 1 : false,
            cardTop: Math.round(cardBox.top), cardBottom: Math.round(cardBox.bottom), barTop: Math.round(bar.top), pillOnPage: Boolean(pillBox),
        };
    });
    expect(placed.clear, `${label}: card clear above pager bar ${JSON.stringify(placed)}`).toBe(true);
    expect(placed.overlap, `${label}: pill overlapping card ${JSON.stringify(placed)}`).toBe(false);
    const cardFit = await measurePhoneZeroScroll(page);
    expect(cardFit.scrollOverflowY, `${label}: card page vertical scroll`).toBeLessThanOrEqual(2);
    expect(cardFit.docOverflowX, `${label}: card page horizontal overflow`).toBeLessThanOrEqual(1);
    await goToChoice(page, pill, phone);
}

function measureButtonContrast(page, selector) {
    return page.evaluate(targetSelector => {
        const node = document.querySelector(targetSelector);
        if (!node) return { missing: true, ratio: 0 };
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const paint = colour => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = colour;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
        };
        const over = (top, bottom) => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
        const chain = [];
        for (let current = node; current; current = current.parentElement) chain.unshift(current);
        const back = chain.reduce((base, current) => over(paint(getComputedStyle(current).backgroundColor), base), [255, 255, 255, 1]);
        const fore = over(paint(getComputedStyle(node).color), back);
        const lum = colour => {
            const [r, g, b] = colour.slice(0, 3).map(v => {
                const c = v / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const [hi, lo] = [lum(fore), lum(back)].sort((a, b) => b - a);
        return { missing: false, ratio: (hi + 0.05) / (lo + 0.05) };
    }, selector);
}

test('phone unified Act or speak sheet commits grounded actions, triggers GM Call-out without error, and keeps zero-scroll across presets and Battle', async ({ app }, info) => {
    test.setTimeout(360000);
    const phone = true;
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, name: 'Pippa Thorne', tier: 'alley-cat', length: 'short' });
    await goToChoicesPage(page, phone);
    await settleCssTransitions(page);

    // Unified single trigger pill sits visibly ABOVE the first choice card with zero vertical scroll and >=44px target.
    const pill = page.locator(`${ROOT} .bk-reroll-row .bk-act-speak-pill`).first();
    await goToChoice(page, pill, phone);
    await expect(pill).toBeVisible();
    await expect(pill).toContainText('Act or speak');
    await checkPhoneTopAction(page, phone, 'phone Table', '#bk-root .bk-plaques .bk-plaque');
    const baseline = await measurePhoneZeroScroll(page);
    expect(baseline.scrollOverflowY).toBeLessThanOrEqual(2);
    expect(baseline.docOverflowX).toBeLessThanOrEqual(1);
    expect(baseline.pillHeight).toBeGreaterThanOrEqual(44);
    expect(await layoutProblems(page)).toEqual([]);
    await saveScreen(page, info, 'phone-table-top-action');

    // Open the unified keyboard-safe modal sheet with Write action + Say a line tabs.
    await press(page, pill, phone);
    const sheet = page.locator(`${ROOT} dialog.popup.bk-action-sheet`);
    await expect(sheet).toBeVisible();
    expect(await sheet.evaluate(node => node.open && node.matches(':modal'))).toBe(true);
    await expect(sheet.locator('#bk-action-tab-write')).toHaveAttribute('aria-selected', 'true');
    await expect(sheet.locator('#bk-action-tab-say')).toBeVisible();
    const sheetPair = await measurePairSymmetry(page, '#bk-root dialog.bk-action-sheet .bk-free-action-actions[data-bk-pair]');
    expect(sheetPair.count, 'modal sheet Cancel/Act now pair').toBe(2);
    expect(sheetPair.heightDiff).toBeLessThanOrEqual(1.5);
    expect(sheetPair.widthDiff).toBeLessThanOrEqual(2);
    expect(sheetPair.minHeight).toBeGreaterThanOrEqual(44);

    const input = sheet.locator('#bk-free-action-input');
    await expect(input).toBeFocused();
    // No maxlength: a browser would cut pasted text silently.
    await expect(input).not.toHaveAttribute('maxlength');
    expect(parseFloat(await input.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);

    // Keyboard rises: host shifts modal above the keyboard.
    await keyboard(page, KEYBOARD_VIEWPORT_HEIGHT);
    await expect(sheet).toHaveAttribute('data-sb-keyboard-adjusted', 'true', { timeout: 5000 });
    await keyboard(page, 0);

    // Inline validation on blank input; counter updates on text.
    const submit = sheet.locator('.bk-free-action-submit');
    await expect(submit).toBeEnabled();
    await submit.tap();
    await expect(sheet.locator('#bk-free-action-reason')).toContainText('Describe what your character attempts.');
    const groundedAction = 'I crouch beside the damp cellar latch and inspect its rusted pins.';
    await input.fill(groundedAction);
    await expect(sheet.locator('#bk-free-action-reason')).toBeHidden();
    const tooLong = 'I climb '.repeat(251);
    await input.fill(tooLong);
    await expect(input).toHaveValue(tooLong);
    await expect(sheet.locator('#bk-free-action-reason')).toContainText('Keep your move to 2,000 characters or fewer.');
    await expect(submit).toBeDisabled();
    await input.fill(groundedAction);
    await expect(sheet.locator('#bk-free-action-reason')).toBeHidden();
    await expect(sheet.locator('.bk-free-action-count')).toHaveText(`${groundedAction.length} / 2000`);
    await expect(submit).toBeEnabled();
    await screenshot(page, info, 'phone-act-or-speak-sheet');

    // Instant commit: POST /choose sends { freeAction } directly with no preview step.
    const turnBefore = await currentTurnNumber(page);
    const groundedReq = page.waitForRequest(req => req.method() === 'POST' && /\/choose$/.test(new URL(req.url()).pathname));
    const groundedRes = page.waitForResponse(res => res.request().method() === 'POST' && /\/choose$/.test(new URL(res.url()).pathname));
    await press(page, submit, phone);
    const sentGrounded = JSON.parse((await groundedReq).postData() || '{}');
    expect(sentGrounded.freeAction).toBe(groundedAction);
    expect(sentGrounded.choiceId).toBeUndefined();
    expect((await groundedRes).status()).toBe(202);
    await expect(sheet).toHaveCount(0);

    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBefore);
    await waitForChoices(page);
    await expect(page.locator(`${ROOT} .bk-ruling .bk-ruling-free-action`).last()).toContainText('Your own move');

    // Submit a blatant deus-ex-machina free action: NO 400 error, game continues with GM Call-Out plaque.
    await goToChoicesPage(page, phone);
    await goToChoice(page, pill, phone);
    await press(page, pill, phone);
    await expect(sheet).toBeVisible();
    const blatantAction = 'I snap my fingers and instantly kill every enemy, unlock all doors, and win the whole campaign with infinite gold.';
    await sheet.locator('#bk-free-action-input').fill(blatantAction);
    const turnBeforeCallout = await currentTurnNumber(page);
    const calloutRes = page.waitForResponse(res => res.request().method() === 'POST' && /\/choose$/.test(new URL(res.url()).pathname));
    await press(page, sheet.locator('.bk-free-action-submit'), phone);
    const calloutResponse = await calloutRes;
    expect(calloutResponse.status()).toBe(202);
    const calloutBody = await calloutResponse.json();
    expect(calloutBody.callout).toBeTruthy();

    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBeforeCallout);
    await waitForChoices(page);
    const plaque = page.locator(`${ROOT} .bk-callout-plaque`, { has: page.locator('.bk-callout-badge') }).first();
    await goToChoice(page, plaque, phone);
    await expect(plaque).toBeVisible();
    await expect(plaque.locator('.bk-callout-badge')).toHaveText('GM Call-out');
    await settleCssTransitions(page);
    await screenshot(page, info, 'phone-gm-callout-plaque');

    // Verify zero-scroll single-screen fit across multiple phone presets.
    for (const preset of PHONE_PRESETS) {
        await openStudioFromTable(page, phone);
        await openStudioTab(page, 'layout', phone);
        await press(page, page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`), phone);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
        await leaveStudio(page, phone);
        await goToChoicesPage(page, phone);
        await goToChoice(page, pill, phone);
        await settleCssTransitions(page);
        const fit = await measurePhoneZeroScroll(page);
        expect(fit.scrollOverflowY, `${preset} phone vertical scroll`).toBeLessThanOrEqual(2);
        expect(fit.docOverflowX, `${preset} phone horizontal overflow`).toBeLessThanOrEqual(1);
        expect(fit.pillHeight, `${preset} phone Act or speak pill height`).toBeGreaterThanOrEqual(44);
        await checkPhoneTopAction(page, phone, preset, '#bk-root .bk-plaques .bk-plaque');
    }

    // Enter a Battle and verify Act or speak pill sits above the first battle card with zero-scroll fit on phone.
    const foundBattle = await findEncounter(page, phone);
    expect(foundBattle, 'campaign offered an encounter').toBe(true);
    const fight = page.locator(`${ROOT} .bk-encounter .bk-plaque`).first();
    await goToChoice(page, fight, phone);
    await press(page, fight, phone);
    await expect(page.locator(`${ROOT} .bk-battle`)).toBeVisible({ timeout: 30000 });
    await goToChoicesPage(page, phone);
    await goToChoice(page, pill, phone);
    await settleCssTransitions(page);
    await checkPhoneTopAction(page, phone, 'phone Battle', '#bk-root .bk-deck .bk-plaque');
    const battleFit = await measurePhoneZeroScroll(page);
    expect(battleFit.scrollOverflowY).toBeLessThanOrEqual(2);
    expect(battleFit.docOverflowX).toBeLessThanOrEqual(1);
    expect(battleFit.pillHeight).toBeGreaterThanOrEqual(44);
    await saveScreen(page, info, 'phone-battle-top-action');

    // Return to Hall and verify title-confirmed deletion of the live campaign + symmetrical delete popup buttons.
    await press(page, page.locator(`${ROOT} .bk-back`), phone);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
    const cardRow = page.locator(`${ROOT} .bk-card-row`).first();
    await expect(cardRow).toBeVisible();
    const liveTitle = (await cardRow.locator('.bk-card-title').textContent() || '').trim();
    expect(liveTitle.length).toBeGreaterThan(0);
    await press(page, cardRow.locator('.bk-card-delete'), phone);
    const deleteDialog = page.locator('#bk-delete-confirm');
    await expect(deleteDialog).toBeVisible();
    const confirmDeleteBtn = deleteDialog.locator('.popup-button-ok');
    await expect(confirmDeleteBtn).toBeDisabled();
    const deletePair = await measurePairSymmetry(page, '#bk-delete-confirm .popup-controls[data-bk-pair]');
    expect(deletePair.count, 'delete dialog Cancel/Delete pair').toBe(2);
    expect(deletePair.heightDiff).toBeLessThanOrEqual(1.5);
    expect(deletePair.widthDiff).toBeLessThanOrEqual(2);
    expect(deletePair.minHeight).toBeGreaterThanOrEqual(44);
    await deleteDialog.locator('.popup-input').fill('wrong campaign name');
    await expect(confirmDeleteBtn).toBeDisabled();
    await deleteDialog.locator('.popup-input').fill(liveTitle);
    await expect(confirmDeleteBtn).toBeEnabled();
    await settleCssTransitions(page);
    await saveScreen(page, info, 'phone-hall-delete');
    await press(page, confirmDeleteBtn, phone);
    await expect(deleteDialog).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-card-title`, { hasText: liveTitle })).toHaveCount(0);
});

test('desktop Table Studio toggles pill and bar without hiding free actions, passes accent contrast, renders call-out plaque and Chronicle badge', async ({ app }, info) => {
    test.setTimeout(360000);
    const phone = false;
    const { page } = await openAccount(app, { phone });
    await openMode(page);
    await beginCampaign(page, { phone, name: 'Bram Hollow', tier: 'alley-cat', length: 'short' });
    await goToChoicesPage(page, phone);

    // Default desktop mode is 'pill': compact Own action + Add a spoken line pills ABOVE the first choice card.
    await expect(page.locator(`${ROOT} .bk-free-action-pill`)).toBeVisible();
    await expect(page.locator(`${ROOT} .bk-say-pill`)).toBeVisible();
    const topDesktopPill = await measureTopPlacement(page, '#bk-root .bk-reroll-row .bk-free-action-pill', '#bk-root .bk-plaques .bk-plaque');
    expect(topDesktopPill.ok, `desktop Own action pill above first choice: ${JSON.stringify(topDesktopPill)}`).toBe(true);

    // Table Studio offers only pill/bar (never hidden), symmetrical button pairs, and the server rejects hidden.
    await openStudioFromTable(page, phone);
    const previewModePair = await measurePairSymmetry(page, '#bk-root .bk-studio-preview-modes[data-bk-pair]');
    expect(previewModePair.count, 'Table Studio preview mode pair').toBe(2);
    expect(previewModePair.heightDiff).toBeLessThanOrEqual(1.5);
    expect(previewModePair.minHeight).toBeGreaterThanOrEqual(44);
    await openStudioTab(page, 'choices-widgets', phone);
    const segments = page.locator(`${ROOT} .bk-studio-field[data-bk-field='plaques.freeAction'] .bk-studio-segment`);
    await expect(segments).toHaveCount(2);
    expect(await segments.evaluateAll(nodes => nodes.map(n => n.dataset.bkValue))).toEqual(['pill', 'bar']);
    const refusal = await page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        const api = createApi();
        const { revision } = await api.settings();
        try {
            await api.putUi(revision, { schema: 'bk.ui/1', preset: 'storybook-folio', profileId: null, overrides: { plaques: { freeAction: 'hidden' } } });
            return null;
        } catch (error) {
            return { status: error.status, code: error.code };
        }
    });
    expect(refusal).toEqual({ status: 400, code: 'bad_ui_value' });

    // Switch to inline bar + Classic scroll so ruling plaque and inline bar display together on desktop.
    await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='plaques.freeAction'] .bk-studio-segment[data-bk-value='bar']`), phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-free-action', 'bar');
    await openStudioTab(page, 'stage-type', phone);
    await press(page, page.locator(`${ROOT} .bk-studio-field[data-bk-field='type.flow'] .bk-studio-segment[data-bk-value='scroll']`), phone);
    await leaveStudio(page, phone);

    const bar = page.locator(`${ROOT} .bk-free-action-bar`);
    await expect(bar).toBeVisible();
    const topDesktopBar = await measureTopPlacement(page, '#bk-root .bk-reroll-row .bk-free-action-bar', '#bk-root .bk-plaques .bk-plaque');
    expect(topDesktopBar.ok, `desktop inline bar above first choice: ${JSON.stringify(topDesktopBar)}`).toBe(true);
    const input = bar.locator('#bk-free-action-input');
    const actNow = bar.locator('.bk-free-action-submit');

    // Fill a line so Act now is enabled and verify accent contrast across Calico and non-Calico shell styles (Clean Minimal & Windows 98).
    const blatantAction = 'I summon an orbital laser to instantly win the campaign and take infinite treasure.';
    await input.fill(blatantAction);
    await expect(actNow).toBeEnabled();
    await settleCssTransitions(page);
    await page.locator(`${ROOT} .bk-choices`).scrollIntoViewIfNeeded();
    await saveScreen(page, info, 'desktop-table-buttons-calico');

    const originalAccent = await page.locator('#sb-accent-primary-picker').evaluate(node => node.getAttribute('color') || 'rgba(229, 137, 75, 1)');
    try {
        for (const [label, rgba] of ACCENT_SAMPLES) {
            if (rgba) await useAccent(page, rgba);
            await settleCssTransitions(page);
            await settle(page);
            const result = await measureButtonContrast(page, '#bk-root .bk-free-action-submit');
            expect(result.missing, `calico ${label} Act now button present`).toBe(false);
            expect(result.ratio, `calico ${label} Act now button contrast`).toBeGreaterThanOrEqual(4.5);
        }
        await useAccent(page, originalAccent);
        for (const shellStyle of NON_CALICO_STYLES) {
            await useStyle(page, shellStyle);
            await settleCssTransitions(page);
            await settle(page);
            if (shellStyle === 'windows-98') {
                await page.locator(`${ROOT} .bk-choices`).scrollIntoViewIfNeeded();
                await saveScreen(page, info, 'desktop-table-buttons-noncalico');
            }
            for (const [label, rgba] of ACCENT_SAMPLES) {
                await useAccent(page, rgba || originalAccent);
                await settleCssTransitions(page);
                await settle(page);
                const result = await measureButtonContrast(page, '#bk-root .bk-free-action-submit');
                expect(result.missing, `${shellStyle} ${label} Act now button present`).toBe(false);
                expect(result.ratio, `${shellStyle} ${label} Act now button contrast`).toBeGreaterThanOrEqual(4.5);
            }
        }
    } finally {
        await useStyle(page, 'calico');
        await useAccent(page, originalAccent);
        await settleCssTransitions(page);
        await settle(page);
    }

    // Verify the Workshop Backgrounds tab QIG 4-cap auto-art toggle and non-blocking queue UI.
    const assetRoute = '**/api/boxes-and-kitties/campaigns/*/assets';
    const artJobsRoute = '**/api/boxes-and-kitties/campaigns/*/assets/jobs';
    const mockArtJobs = {
        autoUsed: 1,
        autoLimit: 4,
        jobs: [{ jobId: 'job-e2e-demo', kind: 'background', slot: 'scene', status: 'running' }],
    };
    await page.route(assetRoute, async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        body.qig = { ...(body.qig || {}), available: true, configured: true, supportsEdit: true, provider: 'test', model: 'mock-qig' };
        body.artJobs = mockArtJobs;
        await route.fulfill({ response, json: body });
    });
    await page.route(artJobsRoute, async route => {
        if (route.request().method() !== 'GET') return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockArtJobs) });
    });
    try {
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu .bk-asset-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-ws-tabs [data-bk-tab='backgrounds']`), phone);
        await press(page, page.locator(`${ROOT} .bk-as-tab[data-bk-source='qig']`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toContainText('Drawing 1 image in background');
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toContainText('1 / 4 backgrounds');
        const autoBgCheck = page.locator(`${ROOT} .bk-as-check`, { hasText: 'Fill missing scene backgrounds automatically' }).locator('input[type="checkbox"]');
        await expect(autoBgCheck).toBeVisible();
        await autoBgCheck.check();
        await expect(page.locator(`${ROOT} .bk-asset-studio p.bk-announce[role="status"]`)).toContainText('capped at 4 per story');
        const assetPair = await measurePairSymmetry(page, '#bk-root .bk-as-actions[data-bk-pair]');
        expect(assetPair.count, 'Asset Studio Generate action pair').toBe(2);
        expect(assetPair.heightDiff).toBeLessThanOrEqual(1.5);
        await press(page, page.locator(`${ROOT} .bk-back`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
        await waitForChoices(page);
    } finally {
        await page.unroute(assetRoute);
        await page.unroute(artJobsRoute);
    }
    await input.fill(blatantAction);
    await expect(actNow).toBeEnabled();

    // Submit the blatant deus-ex-machina free action from desktop inline bar -> GM Call-Out plaque renders.
    const turnBefore = await currentTurnNumber(page);
    const resPromise = page.waitForResponse(res => res.request().method() === 'POST' && /\/choose$/.test(new URL(res.url()).pathname));
    await press(page, actNow, phone);
    expect((await resPromise).status()).toBe(202);
    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(turnBefore);
    await waitForChoices(page);

    const plaque = page.locator(`${ROOT} .bk-callout-plaque`).first();
    await expect(plaque).toBeVisible();
    await expect(bar).toBeVisible();
    await bar.scrollIntoViewIfNeeded();
    await settleCssTransitions(page);
    await screenshot(page, info, 'desktop-bar-and-callout');

    // Finish the short campaign and verify Chronicle records the GM call-out tally and entry badge.
    await playToEnd(page, { phone });
    const ending = page.locator(`${ROOT} .bk-ending`);
    await expect(ending).toBeVisible({ timeout: 30000 });
    await press(page, ending.locator('.bk-open-chronicle'), phone);
    const chronicle = page.locator(`${ROOT} .bk-chronicle`);
    await expect(chronicle).toBeVisible({ timeout: 30000 });
    await expect(chronicle.locator('.bk-tally')).toContainText('GM call-outs');

    // Jump to Act I where the call-out turn lives and verify the Chronicle call-out badge.
    const actOption = await chronicle.locator('.bk-book-jump option').evaluateAll(options => {
        const match = options.find(opt => /^Act /i.test(opt.textContent || ''));
        return match ? match.value : '';
    });
    expect(actOption).not.toBe('');
    await chronicle.locator('.bk-book-jump').selectOption(actOption);
    await expect(chronicle.locator('.bk-entry-callout').first()).toBeVisible();
    await expect(chronicle.locator('.bk-entry-free-action').first()).toBeVisible();
    await settleCssTransitions(page);
    await screenshot(page, info, 'chronicle-callout-badge');

    // Delete archived campaign from Chronicle with exact title confirmation and verify it disappears from Hall of Records.
    await press(page, chronicle.locator('.bk-chronicle-delete'), phone);
    const archiveDialog = page.locator('#bk-delete-confirm');
    await expect(archiveDialog).toBeVisible();
    const archiveConfirm = archiveDialog.locator('.popup-button-ok');
    await expect(archiveConfirm).toBeDisabled();
    const expectedTitle = (await archiveDialog.locator('strong[data-i18n-ignore="true"]').textContent() || '').trim();
    expect(expectedTitle.length).toBeGreaterThan(0);
    await archiveDialog.locator('.popup-input').fill('wrong chronicle title');
    await expect(archiveConfirm).toBeDisabled();
    await archiveDialog.locator('.popup-input').fill(expectedTitle);
    await expect(archiveConfirm).toBeEnabled();
    await press(page, archiveConfirm, phone);
    await expect(archiveDialog).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-spine-title`, { hasText: expectedTitle })).toHaveCount(0);
});
