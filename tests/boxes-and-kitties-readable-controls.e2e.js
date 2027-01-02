/* global document, window, getComputedStyle, createImageBitmap, innerHeight, OffscreenCanvas */
import path from 'node:path';
import { expect } from '@playwright/test';
import { createBuild } from '../src/boxes-and-kitties/builder/commands.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, beginCampaign, goToChoicesPage, openAccount, openBuilderTab, openMode, press, screenshot, settle, useAccent, useStyle, useTheme, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, closeStageCard, openKamige, settled } from './boxes-and-kitties-kamige-e2e-helpers.js';
import { playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { player } from './boxes-and-kitties-kamige-reader.js';
import { open as openTelling } from './boxes-and-kitties-kamige-tellings.js';

// What the look check found: a button without a fill on top of a picture, and ticks as pale as their box.

const LAYOUTS = ['classic-adv', 'storybook-folio', 'cinema-dock', 'casebook-column', 'phantom-stage', 'standing-stage', 'pantheon-plaque', 'nvl-overlay', 'tactical-minimal'];
/** The layouts with room for a dot per page beside the counter. */
const DOTTED = ['classic-adv', 'storybook-folio', 'cinema-dock', 'standing-stage', 'tactical-minimal'];
const STYLES = ['calico', 'clean-minimal', 'cozy-warm', 'hypr-glow', 'kittyless', 'macos-minimal', 'slate-flat', 'starlight-conservatory', 'sunken-reef', 'windows-98', 'windows-aero', 'windows-xp'];
const TONES = { light: 'Neconyan Calico', dark: 'Neconyan Calico Dark' };
const ACCENTS = { default: null, mint: 'rgba(110,231,183,1)', plum: 'rgba(126,34,206,1)' };

const rootOf = app => featureRoot(path.join(app.dataRoot, 'default-user'));
const layOut = (page, layout) => page.evaluate(id => { document.querySelector('#bk-root').dataset.bkLayout = id; }, layout);

/** The lowest contrast of colours with the pixels of a picture taken where they stand; the brightest and darkest twentieth do not count. */
const contrastWith = (page, colours, picture) => page.evaluate(async ([list, base64]) => {
    const light = ([r, g, b]) => [r, g, b].map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
    canvas.drawImage(bitmap, 0, 0);
    const { data } = canvas.getImageData(0, 0, bitmap.width, bitmap.height);
    const behind = [];
    for (let i = 0; i < data.length; i += 4) behind.push(light(data.subarray(i, i + 3)));
    return list.map(colour => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = colour;
        canvas.fillRect(0, 0, 1, 1);
        const own = light(canvas.getImageData(0, 0, 1, 1).data);
        const all = behind.map(value => (Math.max(own, value) + 0.05) / (Math.min(own, value) + 0.05)).sort((a, b) => a - b);
        return Math.round(all[Math.floor(all.length / 20)] * 100) / 100;
    });
}, [colours, picture.toString('base64')]);

/** How well a button's word stands out from what is really behind it. */
async function wordContrast(page, button) {
    const word = button.locator('span').first();
    await word.scrollIntoViewIfNeeded();
    const box = await word.boundingBox();
    const colour = await word.evaluate(node => getComputedStyle(node).color);
    await button.evaluate(node => { for (const part of node.children) part.style.visibility = 'hidden'; });
    const picture = await page.screenshot({ clip: box, animations: 'disabled' });
    await button.evaluate(node => { for (const part of node.children) part.style.visibility = ''; });
    return (await contrastWith(page, [colour], picture))[0];
}

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    for (const kind of ['kamige', 'campaign']) {
        test(`Log and Choices can be read over the picture in Clean Minimal: ${kind} on ${size}`, async ({ app }, info) => {
            test.setTimeout(270000);
            const { page } = await openAccount(app, { phone });
            if (kind === 'kamige') {
                await openKamige(page);
                await beginStory(page, 'Kneading You', phone);
                await closeStageCard(page, phone);
            } else {
                await openMode(page);
                await beginCampaign(page, { phone });
                await waitForChoices(page);
            }
            await useStyle(page, 'clean-minimal');
            const problems = [];
            const numbers = {};
            for (const [tone, theme] of Object.entries(TONES)) {
                await useTheme(page, theme);
                for (const layout of LAYOUTS) {
                    await layOut(page, layout);
                    await page.mouse.move(2, 2);
                    await settleCssTransitions(page);
                    await settle(page);
                    if (layout === 'classic-adv') await screenshot(page, info, `log-${kind}-${tone}-${size}`);
                    for (const name of ['.bk-relog-btn', '.bk-to-choices-btn']) {
                        const button = page.locator(`${ROOT} .bk-table-view ${name}:visible`).first();
                        if (!await button.count()) continue;
                        for (const way of ['at rest', 'hovered']) {
                            if (way === 'hovered') await button.hover();
                            else await page.mouse.move(2, 2);
                            await settleCssTransitions(page);
                            const ratio = await wordContrast(page, button);
                            numbers[`${tone} ${layout} ${name} ${way}`] = ratio;
                            if (ratio < 4.5) problems.push(`${tone}, ${layout}: ${name} ${way} ${ratio}`);
                        }
                    }
                }
            }
            await info.attach('contrast', { body: JSON.stringify(numbers, null, 1), contentType: 'application/json' });
            expect(Object.keys(numbers).filter(name => name.includes('.bk-relog-btn')).length, 'Log was measured everywhere').toBe(LAYOUTS.length * 4);
            expect(problems).toEqual([]);
        });
    }

    for (const kind of ['kamige', 'campaign']) {
        test(`Previous and Next can be read on every dark bar in Clean Minimal: ${kind} on ${size}`, async ({ app }, info) => {
            test.setTimeout(270000);
            const { page } = await openAccount(app, { phone });
            if (kind === 'kamige') {
                await openKamige(page);
                await beginStory(page, 'Kneading You', phone);
                await closeStageCard(page, phone);
            } else {
                await openMode(page);
                await beginCampaign(page, { phone });
                await waitForChoices(page);
            }
            await useStyle(page, 'clean-minimal');
            const problems = [];
            const numbers = {};
            // Each is measured where it can be pressed: Next on the first page, Previous on the second.
            for (const name of ['next', 'prev']) {
                const button = page.locator(`${ROOT} .bk-story-pager .bk-pager-${name}`);
                if (name === 'prev') await press(page, page.locator(`${ROOT} .bk-story-pager .bk-pager-next`), phone);
                await expect(button).toBeEnabled();
                for (const [tone, theme] of Object.entries(TONES)) {
                    for (const [accent, rgba] of Object.entries(ACCENTS)) {
                        await useTheme(page, theme);
                        if (rgba) await useAccent(page, rgba);
                        for (const layout of ['cinema-dock', 'casebook-column', 'phantom-stage', 'standing-stage']) {
                            await layOut(page, layout);
                            for (const way of ['at rest', 'hovered']) {
                                if (way === 'hovered') await button.hover();
                                else await page.mouse.move(2, 2);
                                await settleCssTransitions(page);
                                const ratio = await wordContrast(page, button);
                                numbers[`${tone} ${accent} ${layout} ${name} ${way}`] = ratio;
                                if (ratio < 4.5) problems.push(`${tone}, ${accent}, ${layout}: ${name} ${way} ${ratio}`);
                            }
                        }
                    }
                }
            }
            await info.attach('contrast', { body: JSON.stringify(numbers, null, 1), contentType: 'application/json' });
            expect(Object.keys(numbers)).toHaveLength(96);
            expect(problems).toEqual([]);
        });
    }

    test(`a chosen row in the Maker can be told from the others with every accent on ${size}`, async ({ app }, info) => {
        test.setTimeout(270000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        const { id } = (await createBuild(rootOf(app), { kind: 'kamige', scenarioId: 'twelve-for-supper', sealed: false, title: 'Supper, open' })).body.build;
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery [data-bk-scn-tab="mine"]`), phone);
        await press(page, page.locator(`${ROOT} .bk-scn-gallery .bk-scn-card[data-build-id="${id}"] [data-bk-build-edit]`), phone);
        await expect(page.locator(`${ROOT} .bk-bld`)).toBeVisible({ timeout: 30000 });
        await openBuilderTab(page, 'scenes', phone);
        await press(page, page.locator(`${ROOT} [data-bk-bld-card]:not([data-bk-bld-card="layout"], [data-bk-bld-card="chapters"], [data-bk-bld-card="talks"], [data-bk-bld-card="script"]) .bk-bld-open`).first(), phone);
        const chosen = page.locator(`${ROOT} .bk-bld .bk-accept-box:checked:visible`).first();
        await chosen.evaluate(node => node.scrollIntoView({ block: 'center' }));
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(2, 2);
        const problems = [];
        const numbers = {};
        for (const [tone, theme] of Object.entries(TONES)) {
            for (const [accent, rgba] of Object.entries(ACCENTS)) {
                await useTheme(page, theme);
                if (rgba) await useAccent(page, rgba);
                for (const style of STYLES) {
                    await useStyle(page, style);
                    await settleCssTransitions(page);
                    await settle(page);
                    const { box, mark, line } = await chosen.evaluate(node => {
                        const { x, y, width, height } = node.getBoundingClientRect();
                        return { box: { x, y, width, height }, mark: getComputedStyle(node, '::before').backgroundColor, line: getComputedStyle(node).borderTopColor };
                    });
                    // The mark against the box beside it, the outline against the card just outside it.
                    const inside = await page.screenshot({ clip: { x: box.x + 3, y: box.y + box.height / 2 - 1, width: 2, height: 2 }, animations: 'disabled' });
                    const outside = await page.screenshot({ clip: { x: box.x - 5, y: box.y + box.height / 2 - 1, width: 2, height: 2 }, animations: 'disabled' });
                    const row = { mark: (await contrastWith(page, [mark], inside))[0], line: (await contrastWith(page, [line], outside))[0] };
                    numbers[`${tone} ${accent} ${style}`] = row;
                    if (Math.min(row.mark, row.line) < 3) problems.push(`${tone}, ${accent}, ${style}: mark ${row.mark}, outline ${row.line}`);
                    if (['calico', 'clean-minimal'].includes(style) && accent !== 'plum') await screenshot(page, info, `ticks-${tone}-${accent}-${style}-${size}`);
                }
            }
        }
        await info.attach('contrast', { body: JSON.stringify(numbers, null, 1), contentType: 'application/json' });
        expect(problems).toEqual([]);
    });
}

test('the dot of the page being read stands out in every layout, and no dot moves or grows', async ({ app }, info) => {
    test.setTimeout(270000);
    const { page } = await openAccount(app);
    await openKamige(page);
    await beginStory(page, 'Kneading You', false);
    await closeStageCard(page, false);
    const bar = page.locator(`${ROOT} .bk-story-pager .bk-pager-bar`);
    const row = bar.locator('.bk-pager-dots');
    const problems = [];
    const numbers = {};
    const places = {};
    const check = async (index, layout, name) => {
        await page.mouse.move(2, 2);
        await row.scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await settle(page);
        const dots = await row.locator('.bk-pager-dot').evaluateAll(nodes => nodes.map(node => {
            const { left, width, height } = node.getBoundingClientRect();
            return { size: `${width} x ${height}`, left: Math.round(left), colour: getComputedStyle(node).backgroundColor };
        }));
        const others = new Set(dots.filter((_, i) => i !== index).map(dot => dot.colour));
        const clip = await row.boundingBox();
        await row.evaluate(node => { node.style.visibility = 'hidden'; });
        const picture = await page.screenshot({ clip, animations: 'disabled' });
        await row.evaluate(node => { node.style.visibility = ''; });
        const [here, other] = await contrastWith(page, [dots[index].colour, [...others][0]], picture);
        numbers[name] = { here, other };
        if (here < 3) problems.push(`${name}: only ${here} to 1 against the bar`);
        if (others.size !== 1 || here / other < 1.25) problems.push(`${name}: ${here} to 1 beside others at ${other} to 1`);
        if (new Set(dots.map(dot => dot.size)).size !== 1 || !dots[index].size.startsWith('8 x')) problems.push(`${name}: the dots are ${dots.map(dot => dot.size).join(', ')}`);
        (places[layout] ??= new Set()).add(dots.map(dot => dot.left).join());
    };
    for (const [index, turn] of [[0, null], [1, '.bk-pager-next']]) {
        if (turn) await bar.locator(turn).click();
        await expect(bar.locator('.bk-pager-counter')).toContainText(`${index + 1} /`);
        for (const [tone, theme] of Object.entries(TONES)) {
            for (const [accent, rgba] of Object.entries(ACCENTS)) {
                await useTheme(page, theme);
                if (rgba) await useAccent(page, rgba);
                await useStyle(page, 'calico');
                for (const layout of LAYOUTS) {
                    await layOut(page, layout);
                    await expect(row, `${layout} shows dots`).toBeVisible({ visible: DOTTED.includes(layout) });
                    if (!DOTTED.includes(layout)) continue;
                    await check(index, layout, `page ${index + 1}, ${tone}, ${accent}, ${layout}`);
                    if (!index && accent === 'default') await bar.screenshot({ path: info.outputPath(`dots-${tone}-${layout}.png`) });
                }
                for (const style of ['windows-98', 'kittyless', 'clean-minimal']) {
                    await useStyle(page, style);
                    for (const layout of ['classic-adv', 'standing-stage']) {
                        await layOut(page, layout);
                        await check(index, `${style} ${layout}`, `page ${index + 1}, ${tone}, ${accent}, ${style}, ${layout}`);
                    }
                }
            }
        }
    }
    await info.attach('contrast', { body: JSON.stringify(numbers, null, 1), contentType: 'application/json' });
    expect(problems).toEqual([]);
    expect(Object.entries(places).filter(([, seen]) => seen.size !== 1).map(([layout]) => layout), 'layouts where the dots moved').toEqual([]);
});

test('no layout shows page dots on a phone', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Kneading You', true);
    await closeStageCard(page, true);
    for (const layout of LAYOUTS) {
        await layOut(page, layout);
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-pager-counter`), layout).toBeVisible();
        await expect(page.locator(`${ROOT} .bk-story-pager .bk-pager-dots`), layout).toBeHidden();
    }
});

test('More below never hides words that fit without it on a phone', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Kneading You', true);
    await closeStageCard(page, true);
    const seen = [];
    // Phones turn pages rather than scroll them, so a page that fits never needs the button at any height.
    for (let height = 480; height <= 800; height += 16) {
        await page.setViewportSize({ width: 393, height });
        await settleCssTransitions(page);
        await settle(page);
        await settle(page);
        seen.push(await page.evaluate(() => {
            const open = document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]');
            const more = document.querySelector('#bk-root .bk-story-pager .bk-more-below');
            const over = () => open.scrollHeight - open.clientHeight > 4;
            const [shown, needed] = [!more.hidden, over()];
            more.style.display = 'none';
            const without = over();
            more.style.display = '';
            const clipped = [...open.querySelectorAll('*')].filter((node) => {
                const style = getComputedStyle(node);
                if (style.display === 'none' || style.visibility === 'hidden') return false;
                const clipsY = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY);
                const clipsX = ['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX);
                return (clipsY && node.scrollHeight > node.clientHeight + 1) || (clipsX && node.scrollWidth > node.clientWidth + 1);
            }).map(node => node.className || node.tagName).slice(0, 4);
            return { height: innerHeight, shown, needed, without, sideways: open.scrollWidth > open.clientWidth + 1, clipped };
        }));
    }
    expect(seen.every(row => !row.needed && !row.without && !row.sideways && !row.clipped.length), 'every page fits without clipping or More below').toBe(true);
    expect(seen.at(-1).shown, 'and the button is hidden on a high screen').toBe(false);
    expect(seen.filter(row => row.shown || row.shown !== row.without || row.needed !== row.shown)).toEqual([]);
});

test('More below keeps the focus of the keyboard while it stays', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openKamige(page);
    await beginStory(page, 'Kneading You', false);
    await closeStageCard(page, false);
    const more = page.locator(`${ROOT} .bk-story-pager .bk-more-below`);
    const open = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
    const rest = async () => {
        await settleCssTransitions(page);
        for (let frame = 0; frame < 3; frame += 1) await settle(page);
    };
    await page.setViewportSize({ width: 1280, height: 260 });
    await rest();
    await expect(more).toBeVisible();
    await page.keyboard.press('Tab');
    const cases = {
        'the window changes': () => page.setViewportSize({ width: 1280, height: 250 }),
        'words are added': () => open.evaluate(node => { node.append(Object.assign(document.createElement('p'), { textContent: 'More words.' })); }),
        'the page is scrolled and brought back': async () => {
            await open.evaluate(node => { node.scrollTop = 40; });
            await rest();
            await open.evaluate(node => { node.scrollTop = 0; });
        },
    };
    const seen = {};
    for (const [name, change] of Object.entries(cases)) {
        await more.evaluate(node => {
            node.focus({ preventScroll: true });
            window.lostFocus = 0;
            node.addEventListener('blur', () => { window.lostFocus += 1; });
        });
        const before = await more.evaluate(node => [getComputedStyle(node).outlineStyle, node.matches(':focus-visible')]);
        await change();
        await rest();
        seen[name] = await more.evaluate((node, was) => ({
            shown: !node.hidden, focused: document.activeElement === node, lost: window.lostFocus,
            ring: JSON.stringify([getComputedStyle(node).outlineStyle, node.matches(':focus-visible')]) === JSON.stringify(was),
            top: document.querySelector('#bk-root .bk-story-pager .bk-page[data-bk-active="true"]').scrollTop,
        }), before);
        expect(before[1], 'the ring was there to begin with').toBe(true);
    }
    const kept = { shown: true, focused: true, lost: 0, ring: true, top: 0 };
    expect(seen).toEqual(Object.fromEntries(Object.keys(cases).map(name => [name, kept])));
});

test('phones turn pages with the keyboard and keep the focus on the pager', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Kneading You', true);
    await closeStageCard(page, true);
    const pager = page.locator(`${ROOT} .bk-story-pager`);
    const track = pager.locator('.bk-pages');
    const prev = pager.locator('.bk-pager-prev');
    const next = pager.locator('.bk-pager-next');
    const activeIndex = () => pager.locator('.bk-page').evaluateAll(nodes => nodes.findIndex(node => node.dataset.bkActive === 'true'));
    const pages = await pager.locator('.bk-page').count();
    expect(pages, 'the story goes on over more than one page').toBeGreaterThan(1);
    expect(await activeIndex(), 'a fresh story opens on its first page').toBe(0);
    await expect(prev).toBeDisabled();
    await next.focus();
    await expect(next).toBeFocused();
    for (let index = 1; index < pages; index += 1) {
        await page.keyboard.press('Enter');
        await settle(page);
        expect(await activeIndex(), `page ${index + 1} of ${pages}`).toBe(index);
        // eslint-disable-next-line playwright/no-conditional-in-test
        if (index < pages - 1) await expect(next, 'Next keeps focus while it can go on').toBeFocused();
    }
    await expect(next).toBeDisabled();
    await expect(track, 'focus stays on the pager when Next disables').toBeFocused();
    await prev.focus();
    await expect(prev).toBeFocused();
    for (let index = pages - 2; index >= 0; index -= 1) {
        await page.keyboard.press(index === pages - 2 ? 'Space' : 'Enter');
        await settle(page);
        expect(await activeIndex(), `back to page ${index + 1}`).toBe(index);
        // eslint-disable-next-line playwright/no-conditional-in-test
        if (index > 0) await expect(prev, 'Previous keeps focus while it can go on').toBeFocused();
    }
    await expect(prev).toBeDisabled();
    await expect(track, 'focus stays on the pager when Previous disables').toBeFocused();
});

test('nothing can push the story out of its frame on a desktop', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app);
    await openKamige(page);
    await beginStory(page, 'Kneading You', false);
    await closeStageCard(page, false);
    const pushed = [];
    for (const layout of LAYOUTS) {
        await layOut(page, layout);
        await settleCssTransitions(page);
        await settle(page);
        const top = await page.locator(`${ROOT} .bk-left`).evaluate(node => {
            node.scrollTop = 999;
            const reached = node.scrollTop;
            node.scrollTop = 0;
            return getComputedStyle(node).overflowY === 'auto' ? 0 : reached;
        });
        if (top) pushed.push(`${layout}: ${top}`);
    }
    expect(pushed).toEqual([]);
});

test('the last choice under a hearing can be brought above the bar and pressed in every layout on a phone', async ({ app }, info) => {
    test.setTimeout(270000);
    const { page } = await openAccount(app, { phone: true });
    await openKamige(page);
    await beginStory(page, 'Twelve for Supper', true);
    const overview = await page.request.get(new URL('/api/boxes-and-kitties/overview?kind=kamige', page.url()).href);
    const { id } = (await overview.json()).active[0];
    const run = openTelling(rootOf(app), id);
    playKamige(run, player(run.world, {}), { solve: true, tell: false, until: state => state.phase === 'awaiting-choice' && Boolean(state.kamige.testimony) });
    await page.goto(new URL(`/?neconyanView=kamige-maker&campaign=${id}`, page.url()).href);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 60000 });
    await settled(page);
    await closeStageCard(page, true);
    const target = page.locator(`${ROOT} .bk-story-pager .bk-page--choices .bk-plaque`, { hasText: 'Press hard, and do not let her change the subject' });
    await expect(target).toHaveCount(1);
    const prev = page.locator(`${ROOT} .bk-story-pager .bk-pager-prev`);
    const next = page.locator(`${ROOT} .bk-story-pager .bk-pager-next`);
    const activeChoices = page.locator(`${ROOT} .bk-story-pager .bk-page--choices[data-bk-active="true"]`);
    const onFirstChoicesPage = () => page.evaluate(() => {
        const first = document.querySelector('#bk-root .bk-story-pager .bk-page--choices');
        return Boolean(first && first.dataset.bkActive === 'true');
    });
    const measured = [];
    for (const layout of LAYOUTS) {
        await layOut(page, layout);
        await settleCssTransitions(page);
        await settle(page);
        await goToChoicesPage(page, true);
        for (let back = 0; back < 40 && !await onFirstChoicesPage(); back += 1) {
            await press(page, prev, true);
            await settle(page);
        }
        expect(await onFirstChoicesPage(), `${layout}: starts on the first choices page`).toBe(true);
        let presses = 0;
        for (; presses < 30; presses += 1) {
            const shown = await target.evaluate(node => node.closest('.bk-page--choices')?.dataset.bkActive === 'true');
            if (shown) break;
            await expect(next, `${layout}: next page before the last choice`).toBeEnabled();
            await press(page, next, true);
            await settle(page);
        }
        await expect(target, `${layout}: the last choice is on the open page`).toBeVisible();
        await expect(activeChoices).toHaveCount(1);
        const seen = await target.evaluate(node => {
            const box = node.getBoundingClientRect();
            const page = node.closest('.bk-page');
            const pager = node.closest('.bk-story-pager');
            const bar = pager.querySelector('.bk-pager-bar').getBoundingClientRect();
            const more = pager.querySelector('.bk-more-below');
            const middle = box.left + box.width / 2;
            return {
                words: node.textContent.trim().slice(0, 40), above: Math.round((bar.top - box.bottom) * 10) / 10,
                reached: [box.top + 4, box.top + box.height / 2, box.bottom - 4].every(y => node.contains(document.elementFromPoint(middle, y))),
                scrolls: page.scrollHeight > page.clientHeight + 1,
                moreHidden: more.hidden,
            };
        });
        measured.push({ layout, presses, ...seen });
        await target.tap({ trial: true, timeout: 5000 });
        if (layout === 'classic-adv') await screenshot(page, info, 'hearing-end-paged-phone');
    }
    await info.attach('last-choice', { body: JSON.stringify(measured, null, 1), contentType: 'application/json' });
    expect(measured.some(row => row.presses > 0), 'the last choice is reached by turning pages').toBe(true);
    expect(measured.filter(row => row.above < 0 || !row.reached || row.scrolls || !row.moreHidden)).toEqual([]);
});
