/* global document, getComputedStyle, window */
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, chooseBest, contrastProblems, currentTurnNumber, goToChoicesPage, layoutProblems, openAccount, openMode, screenshot,
    useAccent, useStyle, useTheme, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// Every Shell Style draws the table in its own craft: system styles bevel, plain styles drop
// the ornaments and the rest keep the Storybook Folio. Windows 98 light keeps quiet ink readable.

const source = readFileSync(new URL('../public/scripts/neconyan-tabs.js', import.meta.url), 'utf8');
const styles = [...source.match(/const NN_THEMES = Object.freeze\(\[([\s\S]*?)\]\);/)[1].matchAll(/id:\s*'([^']+)'/g)].map(match => match[1]);

const SYSTEM = new Set(['windows-98', 'windows-xp', 'windows-aero']);
const PLAIN = new Set(['kittyless', 'clean-minimal', 'slate-flat', 'macos-minimal']);
const craftOf = id => SYSTEM.has(id) ? 'system' : PLAIN.has(id) ? 'plain' : 'folio';

async function tableWithRuling(page, phone) {
    await openMode(page);
    await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });
    const before = await currentTurnNumber(page);
    await chooseBest(page, phone);
    await expect.poll(() => currentTurnNumber(page), { timeout: 30000 }).toBeGreaterThan(before);
    expect((await waitForChoices(page)).view).toBe('table');
    await goToChoicesPage(page, phone);
}

async function checkStyle(page, id, device, info, failures) {
    await useStyle(page, id);
    await settleCssTransitions(page);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-craft', craftOf(id));
    const problems = [...await layoutProblems(page), ...await contrastProblems(page)];
    if (problems.length) failures.push(`${id}: ${problems.join(', ')}`);
    await screenshot(page, info, `${device}-style-${id}`);
}

test('every Shell Style draws the table in its craft on desktop', async ({ app }, info) => {
    test.setTimeout(420000);
    expect(styles.length).toBeGreaterThanOrEqual(12);
    const { page } = await openAccount(app);
    await tableWithRuling(page, false);
    await useTheme(page, 'Neconyan Calico');

    const failures = [];
    try {
        for (const id of styles) await checkStyle(page, id, 'desktop', info, failures);

        await useStyle(page, 'windows-98');
        await settleCssTransitions(page);
        const quiet = await page.evaluate(() => getComputedStyle(document.getElementById('bk-root')).getPropertyValue('--bk-ink-quiet').trim());
        expect(quiet).not.toBe('');
        expect(await page.locator(`${ROOT} .bk-plaque`).first().evaluate(node => getComputedStyle(node).borderRadius)).toBe('0px');

        await useStyle(page, 'calico');
        await page.evaluate(() => window.NeconyanShell.setCompactMode(true));
        await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', 'true');
        await settleCssTransitions(page);
        expect(await page.locator(`${ROOT} .bk-topbar`).evaluate(node => Math.round(node.getBoundingClientRect().height))).toBe(48);
        const compact = await layoutProblems(page);
        if (compact.length) failures.push(`compact: ${compact.join(', ')}`);
        await screenshot(page, info, 'desktop-compact');
    } finally {
        await page.evaluate(() => window.NeconyanShell.setCompactMode(false));
        await useStyle(page, 'calico');
    }
    expect(failures).toEqual([]);
});

test('scores and item bonuses on the character sheet stay readable with every accent', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app);
    await openMode(page);
    await beginCampaign(page, { phone: false });
    await waitForChoices(page);
    const names = ['.bk-vt-stats strong', '.bk-vt-item-bonus'];
    // Nobody starts with a bonus on an item, and the bag may be folded: a visible row of the same kind gets the label.
    await page.locator(`${ROOT} .bk-right .bk-vt-inv:visible > li > span`).first().evaluate(node => {
        const bonus = document.createElement('span');
        bonus.className = 'bk-quiet bk-vt-item-bonus';
        bonus.textContent = ' +1 Notice';
        node.after(bonus);
    });
    for (const name of names) await expect(page.locator(`${ROOT} ${name}`).first(), name).toBeVisible();
    const failures = [];
    for (const tone of ['Neconyan Calico', 'Neconyan Calico Dark']) {
        for (const [accent, rgba] of [['default', null], ['mint', 'rgba(110,231,183,1)'], ['plum', 'rgba(126,34,206,1)']]) {
            await useTheme(page, tone);
            if (rgba) await useAccent(page, rgba);
            for (const id of ['calico', 'windows-98', 'kittyless']) {
                await useStyle(page, id);
                await settleCssTransitions(page);
                const problems = await contrastProblems(page, { text: names });
                if (problems.length) failures.push(`${tone}, ${accent}, ${id}: ${problems.join(', ')}`);
                if (id === 'calico') await screenshot(page, info, `sheet-scores-${tone.endsWith('Dark') ? 'dark' : 'light'}-${accent}`);
            }
        }
    }
    expect(failures).toEqual([]);
});

test('the dot of the page being read has a colour of its own, and no dot moves or grows', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app);
    await openKamige(page);
    await beginStory(page, 'Kneading You', false);
    await closeStageCard(page, false);
    const bar = page.locator(`${ROOT} .bk-story-pager .bk-pager-bar`);
    const dots = () => bar.locator('.bk-pager-dot').evaluateAll(nodes => nodes.map(node => {
        const { left, width, height } = node.getBoundingClientRect();
        return { place: [left, width, height].map(Math.round).join(), size: `${width} x ${height}`, colour: getComputedStyle(node).backgroundColor };
    }));
    await expect(bar.locator('.bk-pager-dot').first()).toBeVisible();
    const failures = [];
    const places = new Set();
    for (const [index, turn] of [[0, null], [1, '.bk-pager-next']]) {
        if (turn) await bar.locator(turn).click();
        await expect(bar.locator('.bk-pager-counter')).toContainText(`${index + 1} /`);
        for (const tone of ['Neconyan Calico', 'Neconyan Calico Dark']) {
            for (const [accent, rgba] of [['default', null], ['mint', 'rgba(110,231,183,1)'], ['plum', 'rgba(126,34,206,1)']]) {
                await useTheme(page, tone);
                if (rgba) await useAccent(page, rgba);
                for (const id of ['calico', 'windows-98', 'kittyless']) {
                    await useStyle(page, id);
                    await settleCssTransitions(page);
                    const seen = await dots();
                    const name = `page ${index + 1}, ${tone}, ${accent}, ${id}`;
                    const others = new Set(seen.filter((_, i) => i !== index).map(dot => dot.colour));
                    if (others.size !== 1 || others.has(seen[index].colour)) failures.push(`${name}: the page being read is ${seen[index].colour}, the others ${[...others].join(' and ')}`);
                    if (new Set(seen.map(dot => dot.size)).size !== 1) failures.push(`${name}: the dots differ in size`);
                    if (id === 'calico') places.add(seen.map(dot => dot.place).join(' '));
                }
            }
        }
    }
    expect(failures).toEqual([]);
    expect([...places], 'the dots stay where they are').toHaveLength(1);
});

test('Windows 98 and a plain style fit the phone table', async ({ app }, info) => {
    test.setTimeout(300000);
    const { page } = await openAccount(app, { phone: true });
    await tableWithRuling(page, true);
    await useTheme(page, 'Neconyan Calico');

    const failures = [];
    try {
        for (const id of ['windows-98', 'clean-minimal']) await checkStyle(page, id, 'phone', info, failures);
        await useStyle(page, 'windows-98');
        await page.locator(`${ROOT} .bk-tab[data-bk-tab='sheet']`).tap();
        await settleCssTransitions(page);
        const sheet = [...await layoutProblems(page), ...await contrastProblems(page)];
        if (sheet.length) failures.push(`windows-98 sheet: ${sheet.join(', ')}`);
        await screenshot(page, info, 'phone-style-windows-98-sheet');
        await page.locator(`${ROOT} .bk-tab[data-bk-tab='story']`).tap();
    } finally {
        await useStyle(page, 'calico');
    }
    expect(failures).toEqual([]);
});
