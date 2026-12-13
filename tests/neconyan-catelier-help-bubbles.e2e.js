/* global window, document */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const SCENARIOS = [
    { name: 'desktop', phone: false, narrowWidth: 900, height: 900, restoreWidth: 1280 },
    { name: 'phone', phone: true, narrowWidth: 320, height: 852, restoreWidth: 393 },
];

const DOSSIER_TIPS = [
    { id: 'creator-web-help', text: 'Web search reads the public web', dismiss: 'toggle' },
    { id: 'creator-reference-lore-help', text: 'Reference lorebooks are read-only', dismiss: 'escape' },
    { id: 'creator-reference-global-help', text: 'Also read the lorebooks switched on globally', dismiss: 'outside' },
];

const DISMISS_ACTIONS = {
    toggle: async ({ toggle }) => {
        await toggle.click();
    },
    escape: async ({ page }) => {
        await page.keyboard.press('Escape');
    },
    outside: async ({ reference }) => {
        await reference.locator('.creator-reference-heading').click({ position: { x: 4, y: 4 } });
    },
};

async function measureReferenceBaseline(reference) {
    const heading = await reference.locator('.creator-reference-heading').boundingBox();
    const webToggle = await reference.locator('[data-creator-web-toggle]').boundingBox();
    const webHelp = await reference.locator('[aria-controls="creator-web-help"]').boundingBox();
    const picker = await reference.locator('#creator-reference-picker-button').boundingBox();
    return { heading, webToggle, webHelp, picker };
}

async function measureTipGeometry(creator, containerSelector, tipId) {
    return creator.evaluate((root, { containerSelector: sel, id }) => {
        const container = root.querySelector(sel);
        const tip = root.querySelector(`#${id}`);
        const toggle = root.querySelector(`[aria-controls="${id}"]`);
        const tipRect = tip.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const toggleRect = toggle.getBoundingClientRect();
        const arrow = Number.parseFloat(window.getComputedStyle(tip).getPropertyValue('--creator-tip-arrow'));
        return {
            tipBox: { x: tipRect.left, y: tipRect.top, width: tipRect.width, height: tipRect.height },
            containerBox: { x: containerRect.left, y: containerRect.top, width: containerRect.width, height: containerRect.height },
            toggleBox: { x: toggleRect.left, y: toggleRect.top, width: toggleRect.width, height: toggleRect.height },
            containerScrollWidth: container.scrollWidth,
            containerClientWidth: container.clientWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            docClientWidth: document.documentElement.clientWidth,
            arrow,
            maxInlineSize: tip.style.maxInlineSize,
        };
    }, { containerSelector, id: tipId });
}

for (const scenario of SCENARIOS) {
    test(`Catelier help bubbles stay inside card and viewport on ${scenario.name}`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone: scenario.phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
        await page.locator('#sb_character_tab_creator').click();
        const creator = page.locator('#sb_character_creator_panel');
        await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
        await creator.locator('[data-creator-section="dossier"]').click();

        const reference = creator.locator('[data-creator-reference-lore]');
        await expect(reference).toBeVisible();
        await reference.locator('.creator-reference-heading').evaluate(node => node.scrollIntoView({ block: 'center' }));
        const closedBaseline = await measureReferenceBaseline(reference);

        for (const item of DOSSIER_TIPS) {
            const toggle = reference.locator(`[aria-controls="${item.id}"]`);
            const tip = reference.locator(`#${item.id}`);
            const picker = reference.locator('#creator-reference-picker-button');
            await toggle.evaluate(node => node.scrollIntoView({ block: 'center' }));
            const pickerBefore = await picker.boundingBox();
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            await expect(tip).toBeVisible();
            await expect(tip).toContainText(item.text);

            const pickerWhileOpen = await picker.boundingBox();
            expect(Math.abs(pickerWhileOpen.y - pickerBefore.y)).toBeLessThanOrEqual(1);

            const geom = await measureTipGeometry(creator, '[data-creator-reference-lore]', item.id);
            expect(geom.tipBox.x).toBeGreaterThanOrEqual(0);
            expect(geom.tipBox.x + geom.tipBox.width).toBeLessThanOrEqual(geom.docClientWidth);
            expect(geom.tipBox.x).toBeGreaterThanOrEqual(geom.containerBox.x);
            expect(geom.tipBox.x + geom.tipBox.width).toBeLessThanOrEqual(geom.containerBox.x + geom.containerBox.width + 1);
            expect(geom.tipBox.y).toBeGreaterThan(geom.toggleBox.y + geom.toggleBox.height);
            expect(geom.containerScrollWidth).toBeLessThanOrEqual(geom.containerClientWidth + 1);
            expect(geom.docScrollWidth).toBeLessThanOrEqual(geom.docClientWidth + 1);
            expect(geom.arrow).toBeGreaterThanOrEqual(12);
            expect(geom.arrow).toBeLessThanOrEqual(geom.tipBox.width - 12);

            await DISMISS_ACTIONS[item.dismiss]({ page, reference, toggle });
            await expect(tip).toBeHidden();
            await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        }

        await reference.locator('.creator-reference-heading').evaluate(node => node.scrollIntoView({ block: 'center' }));
        const closedAfter = await measureReferenceBaseline(reference);
        expect(Math.abs(closedAfter.heading.width - closedBaseline.heading.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(closedAfter.heading.height - closedBaseline.heading.height)).toBeLessThanOrEqual(1);
        expect(Math.abs(closedAfter.webToggle.width - closedBaseline.webToggle.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(closedAfter.webToggle.height - closedBaseline.webToggle.height)).toBeLessThanOrEqual(1);
        expect(Math.abs(closedAfter.webHelp.width - closedBaseline.webHelp.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(closedAfter.picker.width - closedBaseline.picker.width)).toBeLessThanOrEqual(1);
        expect(Math.abs((closedAfter.picker.y - closedAfter.heading.y) - (closedBaseline.picker.y - closedBaseline.heading.y))).toBeLessThanOrEqual(1);
        expect(Math.abs((closedAfter.webToggle.y - closedAfter.heading.y) - (closedBaseline.webToggle.y - closedBaseline.heading.y))).toBeLessThanOrEqual(1);

        for (const section of ['lore', 'helper']) {
            await creator.locator(`[data-creator-section="${section}"]`).click();
            const sectionRef = creator.locator('[data-creator-reference-lore]');
            await expect(sectionRef).toBeVisible();
            await sectionRef.locator('.creator-reference-heading').evaluate(node => node.scrollIntoView({ block: 'center' }));
            const toggle = sectionRef.locator('[aria-controls="creator-web-help"]');
            const tip = sectionRef.locator('#creator-web-help');
            await toggle.click();
            await expect(tip).toBeVisible();

            const geom = await measureTipGeometry(creator, '[data-creator-reference-lore]', 'creator-web-help');
            expect(geom.tipBox.x).toBeGreaterThanOrEqual(0);
            expect(geom.tipBox.x + geom.tipBox.width).toBeLessThanOrEqual(geom.docClientWidth);
            expect(geom.tipBox.x).toBeGreaterThanOrEqual(geom.containerBox.x);
            expect(geom.tipBox.x + geom.tipBox.width).toBeLessThanOrEqual(geom.containerBox.x + geom.containerBox.width + 1);
            expect(geom.containerScrollWidth).toBeLessThanOrEqual(geom.containerClientWidth + 1);
            expect(geom.docScrollWidth).toBeLessThanOrEqual(geom.docClientWidth + 1);
            expect(geom.arrow).toBeGreaterThanOrEqual(12);
            expect(geom.arrow).toBeLessThanOrEqual(geom.tipBox.width - 12);

            await toggle.click();
            await expect(tip).toBeHidden();
        }

        await creator.locator('[data-creator-section="dossier"]').click();
        const formatToggle = creator.locator('[aria-controls="creator-recommended-help"]');
        const formatTip = creator.locator('#creator-recommended-help');
        await formatToggle.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await formatToggle.click();
        await expect(formatTip).toBeVisible();
        const formatGeom = await measureTipGeometry(creator, '.creator-format-box', 'creator-recommended-help');
        expect(formatGeom.tipBox.x).toBeGreaterThanOrEqual(0);
        expect(formatGeom.tipBox.x + formatGeom.tipBox.width).toBeLessThanOrEqual(formatGeom.docClientWidth);
        expect(formatGeom.tipBox.x).toBeGreaterThanOrEqual(formatGeom.containerBox.x);
        expect(formatGeom.tipBox.x + formatGeom.tipBox.width).toBeLessThanOrEqual(formatGeom.containerBox.x + formatGeom.containerBox.width + 1);
        expect(formatGeom.arrow).toBeGreaterThanOrEqual(12);
        expect(formatGeom.arrow).toBeLessThanOrEqual(formatGeom.tipBox.width - 12);
        await formatToggle.click();
        await expect(formatTip).toBeHidden();

        const webToggle = reference.locator('[aria-controls="creator-web-help"]');
        const webTip = reference.locator('#creator-web-help');
        await reference.locator('.creator-reference-heading').evaluate(node => node.scrollIntoView({ block: 'center' }));
        await webToggle.click();
        await expect(webTip).toBeVisible();

        await page.setViewportSize({ width: scenario.narrowWidth, height: scenario.height });
        await expect.poll(async () => {
            const geom = await measureTipGeometry(creator, '[data-creator-reference-lore]', 'creator-web-help');
            return geom.docClientWidth === scenario.narrowWidth
                && geom.tipBox.x >= 0
                && geom.tipBox.x + geom.tipBox.width <= geom.docClientWidth
                && geom.tipBox.x >= geom.containerBox.x
                && geom.tipBox.x + geom.tipBox.width <= geom.containerBox.x + geom.containerBox.width + 1
                && geom.arrow >= 12
                && geom.arrow <= geom.tipBox.width - 12;
        }, { timeout: 10000 }).toBe(true);

        await page.setViewportSize({ width: scenario.restoreWidth, height: scenario.height });
        await expect.poll(async () => {
            const geom = await measureTipGeometry(creator, '[data-creator-reference-lore]', 'creator-web-help');
            return geom.docClientWidth === scenario.restoreWidth
                && geom.maxInlineSize === ''
                && geom.tipBox.x >= 0
                && geom.tipBox.x + geom.tipBox.width <= geom.docClientWidth
                && geom.tipBox.x >= geom.containerBox.x
                && geom.tipBox.x + geom.tipBox.width <= geom.containerBox.x + geom.containerBox.width + 1;
        }, { timeout: 10000 }).toBe(true);

        await webToggle.click();
        await expect(webTip).toBeHidden();
    });
}
