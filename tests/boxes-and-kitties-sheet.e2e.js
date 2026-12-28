/* global document, getComputedStyle, innerWidth, window */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, contrastProblems, goToSetupStep, layoutProblems, openAccount, openMode, openSetupExtra, press, screenshot, useStyle, useTheme, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';
import { LONG_JOURNAL, SEEDED, seedTrackerCampaign } from './boxes-and-kitties-tracker-seed.js';

// Plan M3.2: the Sheet, Clocks, Journal, Cast, Relationships and Map views on a phone with
// touch and on a desktop, filled by a seeded campaign: five people met across the
// disposition steps (one here now, one fallen), five journal lines (one long), clues,
// loot and five places visited. Every view fits without sideways scrolling, every phone
// target is at least 44px, and the Cast and the Map show nothing the campaign keeps sealed.

const WORDS = Object.freeze({ hostile: 'Hostile', wary: 'Wary', neutral: 'Neutral', friendly: 'Friendly', devoted: 'Devoted' });
const STEPS = Object.freeze({ hostile: 1, wary: 2, neutral: 3, friendly: 4, devoted: 5 });

function campaign(page, id) {
    return page.evaluate(async campaignId => (await fetch(`/api/boxes-and-kitties/campaigns/${campaignId}`)).json(), id);
}

// Long names, the meter and long journal lines stay inside their card.
function fitProblems(page) {
    return page.evaluate(() => {
        const out = [];
        const inside = (node, box) => {
            const rect = node.getBoundingClientRect();
            const outer = box.getBoundingClientRect();
            return rect.left >= outer.left - 1 && rect.right <= outer.right + 1;
        };
        for (const person of document.querySelectorAll('#bk-root .bk-person')) {
            for (const part of person.querySelectorAll('.bk-person-name, .bk-person-role, .bk-bond, .bk-bond-steps, .bk-badge')) {
                if (!part.getClientRects().length) continue;
                if (!inside(part, person) || part.scrollWidth > part.clientWidth + 1) out.push(`${part.className} spills out of ${person.textContent.slice(0, 30)}`);
            }
        }
        // Short words beside a long name stay on one line.
        for (const word of document.querySelectorAll('#bk-root :is(.bk-people-here-list .bk-quiet, .bk-inventory .bk-quiet, .bk-bond-word, .bk-person .bk-badge, .bk-map-here)')) {
            if (!word.getClientRects().length) continue;
            const range = document.createRange();
            range.selectNodeContents(word);
            const lines = new Set([...range.getClientRects()].filter(rect => rect.width).map(rect => Math.round(rect.top)));
            if (lines.size > 1) out.push(`word breaks: ${word.textContent}`);
        }
        for (const line of document.querySelectorAll('#bk-root .bk-journal-list li, #bk-root .bk-map-places li')) {
            const list = line.closest('ul');
            if (line.getClientRects().length && (!inside(line, list) || line.scrollWidth > line.clientWidth + 1)) out.push(`line spills: ${line.textContent.slice(0, 30)}`);
        }
        return out;
    });
}

// The highest score, 10/10, fits inside its box in every one of the seven places, all on one row.
function fullScoreProblems(sheet) {
    return sheet.evaluate(node => {
        const out = [];
        const list = node.querySelector('.bk-vt-attrs');
        const cells = [...list.children];
        const edge = list.parentElement.getBoundingClientRect();
        for (const full of cells) {
            const score = full.querySelector('strong');
            const before = score.textContent;
            score.textContent = '10/10';
            for (const cell of cells) {
                const box = cell.getBoundingClientRect();
                for (const words of cell.children) {
                    const range = document.createRange();
                    range.selectNodeContents(words);
                    const text = range.getBoundingClientRect();
                    const past = Math.max(box.left + cell.clientLeft - text.left, text.right - box.right + cell.clientLeft);
                    if (past > 0.5) out.push(`${words.textContent} is ${past.toFixed(1)}px past its box`);
                }
                if (box.left < edge.left - 0.5 || box.right > edge.right + 0.5) out.push(`${cell.textContent} leaves the sheet`);
            }
            if (new Set(cells.map(cell => Math.round(cell.getBoundingClientRect().top))).size > 1) out.push('the scores break into two rows');
            score.textContent = before;
        }
        return cells.length === 7 ? out : [`${cells.length} attributes`];
    });
}

function overflow(page) {
    return page.evaluate(() => {
        const out = [];
        for (const node of [document.documentElement, document.querySelector('#bk-root'), document.querySelector('#bk-root .bk-scroll')]) {
            if (node && node.scrollWidth > node.clientWidth + 1) out.push(`${node.id || node.className} ${node.scrollWidth}>${node.clientWidth}`);
        }
        for (const node of document.querySelectorAll('#bk-root :is(.bk-sheet, .bk-journal, .bk-map-figure, .bk-person, .bk-log-tabs) *')) {
            const rect = node.getBoundingClientRect();
            if (rect.width && rect.right > innerWidth + 1) out.push(`offscreen ${node.className?.baseVal ?? node.className}`);
        }
        return [...new Set(out)];
    });
}

async function problems(page) {
    await settleCssTransitions(page);
    return [...await layoutProblems(page), ...await overflow(page), ...await fitProblems(page), ...await contrastProblems(page)];
}

async function showTab(page, phone, id) {
    if (phone) {
        await press(page, page.locator(`${ROOT} .bk-tab[data-bk-tab='${id}']`), phone);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toHaveAttribute('data-bk-tab', id);
    }
}

async function showPage(page, phone, id) {
    await showTab(page, phone, 'journal');
    const tab = page.locator(`${ROOT} .bk-log-tab[data-bk-log-tab='${id}']`);
    await tab.scrollIntoViewIfNeeded();
    await press(page, tab, phone);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`${ROOT} .bk-log-page[data-bk-log-page='${id}']`)).toBeVisible();
}

// Phones show the bottom tabs, each at least 44px tall above the safe area; desktops have none.
// An adventure adds the Items tab beside Story, Sheet and Journal.
async function checkTabHeights(page, phone, adventure) {
    const tabs = await page.locator(`${ROOT} .bk-tab`).evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => ({
        name: node.textContent.trim(),
        height: Math.round(node.getBoundingClientRect().height),
    })));
    expect(tabs.map(tab => tab.name)).toEqual(phone ? ['Story', 'Sheet', 'Journal', ...(adventure ? ['Items'] : [])] : []);
    if (tabs.length) expect(Math.min(...tabs.map(tab => tab.height))).toBeGreaterThanOrEqual(44);
}

async function checkViews(page, phone, device, info, { id, world }) {
    const view = await campaign(page, id);
    const failures = [];
    const note = async name => {
        const found = await problems(page);
        if (found.length) failures.push(`${name}: ${found.join(', ')}`);
    };

    // The seeded campaign is as full as the views need.
    const people = view.state.cast;
    expect(people.length).toBeGreaterThanOrEqual(5);
    expect(new Set(people.filter(person => person.alive).map(person => person.disposition))).toEqual(new Set(['hostile', 'wary', 'friendly', 'devoted']));
    expect(people.filter(person => person.present && person.alive)).toHaveLength(1);
    expect(people.filter(person => !person.alive)).toHaveLength(1);
    expect(view.state.journal.length).toBeGreaterThanOrEqual(3);
    expect(view.state.journal).toContain(LONG_JOURNAL);
    expect(LONG_JOURNAL.length).toBeGreaterThanOrEqual(150);
    expect(view.state.revealedFacts.length).toBeGreaterThanOrEqual(2);
    expect(new Set(view.state.sheet.inventory.map(item => item.name)).size).toBeGreaterThanOrEqual(2);
    const visited = view.state.map.nodes.filter(node => node.visited);
    expect(visited.length).toBeGreaterThanOrEqual(3);

    // Sheet: name, vitals as bars, Second Winds, both clocks, the in-world clock, conditions, skills, pack, people here.
    await showTab(page, phone, 'sheet');
    const sheet = page.locator(`${ROOT} .bk-sheet`);
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.bk-name')).toContainText('Wren Ashdown');
    await expect(sheet.locator('.bk-vital')).toHaveCount(2);
    // Every skill shows, in today's list or, for a campaign begun with a persona sheet, its grouped rows.
    await expect(sheet.locator('[data-bk-skill]')).toHaveCount(12);
    await expect(sheet.locator('.bk-clock')).toHaveCount(2);
    await expect(sheet.locator('.bk-clock[data-bk-clock="doom"] .bk-clock-label')).toHaveText(`Doom ${view.state.clocks.doom.now} of ${view.state.clocks.doom.max}`);
    await expect(sheet.locator('.bk-world-clock')).toHaveText(`Day ${view.state.time.day} · Dawn`);
    expect(view.state.time.day).toBe(2);
    // An adventure carries the pack in the item bag; other tables list it.
    if (view.state.adventure) {
        const gear = sheet.locator('.bk-bag-grid:not(.bk-bag-pockets) .bk-bag-slot:not(.bk-bag-empty)');
        await expect(gear).toHaveCount(view.state.sheet.inventory.filter(item => item.key).length);
        await expect(gear.locator('.bk-bag-name').first()).toHaveText(view.state.sheet.inventory.find(item => item.key).name);
        // One named slot for every item in the pack, then every key item in the pockets.
        expect(view.state.adventure.pockets.length).toBeGreaterThanOrEqual(1);
        await expect(sheet.locator('.bk-bag .bk-bag-name')).toHaveText([...view.state.sheet.inventory, ...view.state.adventure.pockets].map(item => item.name));
        await expect(sheet.locator('.bk-bag-pockets .bk-bag-name')).toHaveText(view.state.adventure.pockets.map(item => item.name));
    } else {
        await expect(sheet.locator('.bk-inventory li')).toHaveCount(view.state.sheet.inventory.length);
        await expect(sheet.locator('.bk-inventory')).toContainText(view.state.sheet.inventory[0].name);
    }
    const here = people.find(person => person.present && person.alive);
    await expect(sheet.locator('.bk-people-here li')).toHaveText([`${here.name}${WORDS[here.disposition]}`]);
    await note('sheet');
    await screenshot(page, info, `${device}-sheet`);
    expect(await fullScoreProblems(sheet)).toEqual([]);
    if (phone) {
        await page.setViewportSize({ width: 320, height: 852 });
        await settleCssTransitions(page);
        expect(await fullScoreProblems(sheet)).toEqual([]);
        await page.setViewportSize({ width: 393, height: 852 });
        await settleCssTransitions(page);
    }
    await sheet.locator('.bk-clocks').evaluate(node => node.scrollIntoView({ block: 'start' }));
    await screenshot(page, info, `${device}-clocks`);

    // Journal: every line, the long one wrapping inside the page, and the clues.
    await showPage(page, phone, 'notes');
    const notes = page.locator(`${ROOT} .bk-notes`);
    await expect(notes.locator('.bk-section-title')).toHaveText(['Journal', 'Clues']);
    const lists = notes.locator('.bk-journal-list');
    await expect(lists.first().locator('li')).toHaveText(view.state.journal);
    await expect(lists.last().locator('li')).toHaveText(view.state.revealedFacts.map(fact => fact.text));
    const long = lists.first().locator('li', { hasText: LONG_JOURNAL });
    expect(await long.evaluate(node => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))).toBeGreaterThan(1.5);
    await note('journal');
    await page.locator(`${ROOT} .bk-journal`).evaluate(node => node.scrollIntoView({ block: 'start' }));
    await screenshot(page, info, `${device}-journal`);

    // Cast and relationships: everyone met, the word and the filled steps, here now and fallen.
    await showPage(page, phone, 'cast');
    await expect(page.locator(`${ROOT} .bk-person`)).toHaveCount(people.length);
    for (const person of people) {
        const row = page.locator(`${ROOT} .bk-person[data-bk-npc='${person.id}']`);
        await expect(row.locator('.bk-person-name')).toHaveText(person.name);
        if (person.alive) {
            await expect(row.locator('.bk-bond-word')).toHaveText(WORDS[person.disposition]);
            await expect(row.locator('.bk-bond-step[data-bk-on="true"]')).toHaveCount(STEPS[person.disposition]);
            await expect(row.locator('.bk-person-fallen')).toHaveCount(0);
        } else {
            await expect(row.locator('.bk-person-fallen')).toHaveText('Fallen');
            await expect(row.locator('.bk-bond')).toHaveCount(0);
        }
        await expect(row.locator('.bk-person-here')).toHaveCount(person.present && person.alive ? 1 : 0);
    }
    await expect(page.locator(`${ROOT} .bk-person`).first()).toHaveAttribute('data-bk-present', 'true');
    const longest = [...people].sort((a, b) => b.name.length - a.name.length)[0];
    expect(longest.name.length).toBeGreaterThanOrEqual(30);
    await note('cast');
    await page.locator(`${ROOT} .bk-journal`).evaluate(node => node.scrollIntoView({ block: 'start' }));
    await screenshot(page, info, `${device}-cast`);

    // Map: visited places lit, the current one ringed.
    await showPage(page, phone, 'map');
    await expect(page.locator(`${ROOT} .bk-map-node[data-bk-place='current']`)).toHaveCount(1);
    await expect(page.locator(`${ROOT} .bk-map-node:is([data-bk-place='current'], [data-bk-place='visited'])`)).toHaveCount(visited.length);
    await expect(page.locator(`${ROOT} .bk-map-places li[data-bk-place='current']`)).toContainText(view.state.scene.locationName);
    await expect(page.locator(`${ROOT} .bk-map-places li`)).toHaveText(visited.map(node => node.current ? `${node.name}You are here` : node.name));
    await expect(page.locator(`${ROOT} .bk-map-node[data-bk-place='current'] .bk-map-ring`)).toHaveCount(1);
    await note('map');
    await page.locator(`${ROOT} .bk-map`).evaluate(node => node.scrollIntoView({ block: 'end' }));
    await screenshot(page, info, `${device}-map`);

    // Nothing sealed: unvisited places and unmet people are never named, secrets never shown or sent.
    const names = new Set(visited.map(node => node.name));
    const met = new Set(people.map(person => person.id));
    const unseen = [
        ...world.sealed.locations.filter(place => !names.has(place.name)).map(place => place.name),
        ...world.sealed.cast.filter(member => !met.has(member.id)).map(member => member.name),
    ];
    expect(unseen.length).toBeGreaterThan(0);
    const sent = JSON.stringify({ map: view.state.map, cast: view.state.cast, npcs: view.state.npcs });
    const drawn = await page.locator(`${ROOT} :is(.bk-map, .bk-cast, .bk-people-here)`).allTextContents();
    for (const name of unseen) {
        expect(sent).not.toContain(name);
        for (const text of drawn) expect(text).not.toContain(name);
    }
    const everything = await page.locator(ROOT).textContent();
    for (const secret of world.sealed.cast.map(member => member.secret)) {
        expect(sent).not.toContain(secret);
        expect(everything).not.toContain(secret);
    }
    expect(failures).toEqual([]);
}

// A Table Studio placement of Hidden takes the widget out of the sheet.
async function checkHiddenWidget(page, phone) {
    await showTab(page, phone, 'sheet');
    const people = page.locator(`${ROOT} .bk-people-here`);
    await expect(people).toBeVisible();
    await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkWPeople = 'hidden'; });
    await expect(people).toBeHidden();
    await page.evaluate(() => { document.querySelector('#bk-root').dataset.bkWPeople = 'sheet'; });
    await expect(people).toBeVisible();
}

// Every verdict stamp keeps a 3:1 edge in this Shell Style, whatever the dice gave this run.
async function stampProblems(page) {
    const found = [];
    const outcomes = await page.locator(`${ROOT} .bk-stamp`).evaluateAll(nodes => nodes.map(node => node.dataset.bkOutcome));
    for (const outcome of ['critical-success', 'success', 'partial', 'failure', 'critical-failure']) {
        await page.locator(`${ROOT} .bk-stamp`).evaluateAll((nodes, value) => { for (const node of nodes) node.dataset.bkOutcome = value; }, outcome);
        await settleCssTransitions(page);
        found.push(...(await contrastProblems(page)).filter(line => line.includes('.bk-stamp')).map(line => `${outcome} ${line}`));
    }
    await page.locator(`${ROOT} .bk-stamp`).evaluateAll((nodes, values) => nodes.forEach((node, index) => { node.dataset.bkOutcome = values[index]; }), outcomes);
    return found;
}

async function checkLooks(page, phone, device, info) {
    const failures = [];
    try {
        for (const style of ['windows-98', 'kittyless']) {
            await useStyle(page, style);
            if (!phone) failures.push(...(await stampProblems(page)).map(line => `${style} ${line}`));
            for (const id of ['cast', 'map']) {
                await showPage(page, phone, id);
                const found = await problems(page);
                if (found.length) failures.push(`${style} ${id}: ${found.join(', ')}`);
            }
            await page.locator(`${ROOT} .bk-map`).evaluate(node => node.scrollIntoView({ block: 'end' }));
            await screenshot(page, info, `${device}-${style}-map`);
            await showTab(page, phone, 'sheet');
            const found = await problems(page);
            if (found.length) failures.push(`${style} sheet: ${found.join(', ')}`);
            await screenshot(page, info, `${device}-${style}-sheet`);
        }
        await useStyle(page, 'calico');
        await page.evaluate(() => window.NeconyanShell.setCompactMode(true));
        await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', 'true');
        for (const id of ['notes', 'cast', 'map']) {
            await showPage(page, phone, id);
            const found = await problems(page);
            if (found.length) failures.push(`compact ${id}: ${found.join(', ')}`);
            await screenshot(page, info, `${device}-compact-${id}`);
        }
    } finally {
        await page.evaluate(() => window.NeconyanShell.setCompactMode(false));
        await useStyle(page, 'calico');
    }
    expect(failures).toEqual([]);
}

for (const device of ['phone', 'desktop']) {
    test(`the tracker views fit and keep sealed things sealed on ${device}`, async ({ app }, info) => {
        test.setTimeout(420000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        const seeded = await seedTrackerCampaign(page, app);
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-card`, { hasText: SEEDED.title }), phone);
        await expect(page.locator(`${ROOT} .bk-topbar-title`)).toHaveText(SEEDED.title, { timeout: 30000 });
        expect((await waitForChoices(page)).view).toBe('table');
        await useTheme(page, 'Neconyan Calico');
        await checkTabHeights(page, phone, Boolean((await campaign(page, seeded.id)).state.adventure));
        await checkViews(page, phone, device, info, seeded);
        await checkHiddenWidget(page, phone);
        await checkLooks(page, phone, device, info);
    });
}

test('views switched off at setup stay off at the table', async ({ app }) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await beginCampaign(page, {
        phone: true,
        tier: 'housecat',
        length: 'short',
        beforeBegin: async () => {
            await goToSetupStep(page, 'rules', true);
            await openSetupExtra(page, 'views', true);
            for (const id of ['map', 'cast', 'clock']) {
                const box = page.locator(`#bk-setup-view-${id}`);
                await box.scrollIntoViewIfNeeded();
                await box.tap();
                await expect(box).not.toBeChecked();
            }
            await goToSetupStep(page, 'terms', true);
        },
    });
    await showTab(page, true, 'journal');
    await expect(page.locator(`${ROOT} .bk-log-tabs`)).toBeHidden();
    await expect(page.locator(`${ROOT} .bk-notes`)).toBeVisible();
    await expect(page.locator(`${ROOT} :is(.bk-map, .bk-cast)`)).toHaveCount(0);
    await showTab(page, true, 'sheet');
    await expect(page.locator(`${ROOT} .bk-world-clock`)).toHaveCount(0);
    expect(await layoutProblems(page)).toEqual([]);
});
