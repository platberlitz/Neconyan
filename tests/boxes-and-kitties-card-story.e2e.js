/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { makeCharacterPng } from './boxes-and-kitties-build-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { ROOT, contrastProblems, layoutProblems, openAccount, openMode, press, screenshot, settle, useAccent } from './boxes-and-kitties-e2e-helpers.js';

// 'Make from a character', by taps on a phone and by clicks on a desktop, with no model connected: the page asks none.

const PAGE = `${ROOT} .bk-card-story`;
const GALLERY = `${ROOT} .bk-scn-gallery`;
const BUILDER = `${ROOT} .bk-bld:not(.bk-card-story)`;

const ACCENTS = [['default', null], ['pale', 'rgba(110,231,183,1)'], ['dark', 'rgba(126,34,206,1)']];
const LABELS = ['h2', 'h3', '.bk-button', 'label', 'li', 'p'].map(part => `.bk-card-story ${part}`);

const CARDS = {
    'oriel.png': {
        name: 'Oriel',
        description: 'Oriel keeps the signal box at Fenmarket station and writes every arrival in a green ledger.',
        personality: 'Patient and dry.',
        scenario: 'The night train to Fenmarket is three hours late and the line has gone quiet.',
        first_mes: 'Oriel sets two cups on the signal desk and says the last train never arrived. *She does not look up from the ledger, and the lamp behind her has been burning since the afternoon before last.*',
        alternate_greetings: ['Oriel waves a lamp from the far platform.'],
        group_only_greetings: ['Everybody is on the platform already.'],
        system_prompt: 'Stay in character.',
        creator_notes: 'Best with a slow story.',
        tags: ['Cyberpunk'],
        extensions: { world: 'A book nobody has' },
        character_book: { name: 'Signals', entries: [{ keys: ['ledger'], content: 'The green ledger has one page cut out.', enabled: true }] },
    },
    'wren.png': { name: 'Wren', description: 'Wren sweeps the platform.' },
    'moss.png': { name: 'Moss', description: 'Moss sells tickets.' },
    'blank.png': { name: 'Blank Page' },
    'archive.png': {
        name: 'The Long Archive',
        description: 'A library that goes on for miles.',
        character_book: { name: 'Shelves', entries: Array.from({ length: 300 }, (_, n) => ({ keys: [`shelf ${n}`], content: `Shelf ${n} holds ${'letters, maps and pressed flowers from a town that moved away, '.repeat(12)}`, enabled: true })) },
    },
};

async function openWithCards(app, phone) {
    const account = path.join(app.dataRoot, 'default-user');
    for (const folder of ['characters', 'groups']) fs.mkdirSync(path.join(account, folder), { recursive: true });
    for (const [file, card] of Object.entries(CARDS)) fs.writeFileSync(path.join(account, 'characters', file), makeCharacterPng(card));
    fs.writeFileSync(path.join(account, 'groups', '1700000000000.json'), JSON.stringify({
        id: '1700000000000', name: 'The night shift', members: ['oriel.png', 'wren.png', 'moss.png'], disabled_members: [], chat_id: 'night-shift', chats: ['night-shift'],
    }));
    const { page } = await openAccount(app, { phone });
    await expect.poll(() => page.evaluate(() => SillyTavern.getContext().characters.some(item => item.avatar === 'oriel.png'))).toBe(true);
    return page;
}

const row = (page, words) => page.locator(`${PAGE} label.bk-accept`).filter({ hasText: words });
const pick = (page, name) => page.locator(`${PAGE} .bk-cast-picker-option`).filter({ hasText: name });

async function check(page, info, name) {
    await settle(page);
    await screenshot(page, info, name);
    expect(await layoutProblems(page)).toEqual([]);
    const small = await page.locator(PAGE).evaluate(node => [...node.querySelectorAll('button, select, input[type=search], label')]
        .filter(item => item.getClientRects().length && item.getBoundingClientRect().height < 43.5).map(item => item.textContent || item.className));
    expect(small, 'every control is as tall as a finger').toEqual([]);
}

/** Presses 'Make the build' and gives back the stored build. */
async function makeBuild(page, phone) {
    const answer = page.waitForResponse(response => response.url().endsWith('/builds/from-card'));
    await press(page, page.locator(`${PAGE} .bk-card-story-make`), phone);
    const response = await answer;
    expect(response.status()).toBe(201);
    await expect(page.locator(`${BUILDER} .bk-bld-source`)).toHaveText('Made from Oriel');
    return (await response.json()).build;
}

for (const [size, phone] of [['phone', true], ['desktop', false]]) {
    test(`a character becomes a campaign build from the Mine tab on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const page = await openWithCards(app, phone);
        await openMode(page);
        await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
        await press(page, page.locator(`${GALLERY} [data-bk-scn-tab='mine']`), phone);
        const entry = page.locator(`${GALLERY} .bk-scn-from-card`);
        await expect(entry).toHaveText('Make from a character');
        await settle(page);
        await screenshot(page, info, `card-story-mine-${size}`);
        // The buttons that were there before keep their place and size.
        const moved = await page.locator(`${GALLERY} .bk-scn-toolbar`).evaluate(bar => {
            const places = () => [...bar.querySelectorAll('.bk-scn-make, .bk-scn-import, .bk-scn-build')].map(node => {
                const { left, top, width, height } = node.getBoundingClientRect();
                return [left, top, width, height].map(Math.round);
            });
            const own = bar.querySelector('.bk-scn-from-card');
            const now = places();
            own.remove();
            const before = places();
            bar.append(own);
            return { now, before };
        });
        expect(moved.now).toHaveLength(3);
        expect(moved.now).toEqual(moved.before);

        await press(page, entry, phone);
        await expect(pick(page, 'Oriel')).toBeVisible();
        await check(page, info, `card-story-list-${size}`);

        await press(page, pick(page, 'Blank Page'), phone);
        await expect(page.locator(`${PAGE} [role=status]`).first()).toHaveText('This card has too little written to build from.');
        await check(page, info, `card-story-refused-${size}`);

        await press(page, pick(page, 'The Long Archive'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('This lorebook is large:');
        await check(page, info, `card-story-large-lorebook-${size}`);
        await press(page, page.locator(`${PAGE} .bk-bld-back`), phone);

        await page.locator(`${PAGE} input[type=search]`).fill('ori');
        await expect(pick(page, 'Wren')).toHaveCount(0);
        await press(page, pick(page, 'Oriel'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-unused li`)).toHaveText(['System prompt', 'Creator notes']);
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('The linked lorebook "A book nobody has" is not in your account');
        await expect(row(page, 'Everybody is on the platform already.')).toHaveCount(0);
        await check(page, info, `card-story-sheet-${size}`);

        // A whole group comes along, which brings the greeting written for several characters into the list.
        await press(page, page.locator(`${PAGE} .bk-card-story-add`), phone);
        await page.locator(`${PAGE} select`).selectOption({ label: 'The night shift' });
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveCount(2);
        await press(page, row(page, 'Everybody is on the platform already.'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-make`)).toBeEnabled();
        await press(page, page.locator(`${PAGE} .bk-card-story-other`).filter({ hasText: 'Moss' }).locator('button'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveCount(1);
        await press(page, row(page, 'Inside the card'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-brings`)).toContainText('left out while writing');
        await check(page, info, `card-story-several-${size}`);

        const build = await makeBuild(page, phone);
        expect(build.setup.source).toMatchObject({ card: 'oriel.png', opening: 'group-1', embedded: false, role: 'character' });
        await settle(page);
        await screenshot(page, info, `card-story-brief-${size}`);
        expect(await layoutProblems(page)).toEqual([]);
    });

    test(`a character becomes a kamige build from the character library on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const page = await openWithCards(app, phone);
        await page.evaluate(async () => {
            const context = SillyTavern.getContext();
            await context.selectCharacterById(context.characters.findIndex(item => item.avatar === 'oriel.png'));
        });
        const menu = page.locator('#char-management-dropdown');
        await expect(menu.locator('#make_campaign_from_character')).toHaveText('Make a campaign from this character');
        await menu.evaluate(select => {
            select.selectedIndex = [...select.options].findIndex(option => option.id === 'make_kamige_from_character');
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });

        // The card is chosen already, so its sheet is the first thing on screen.
        await expect(page.locator(`${PAGE} .bk-card-story-who`)).toContainText('Oriel', { timeout: 30000 });
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-kind', 'kamige');
        await press(page, row(page, 'Someone to bond with'), phone);

        await press(page, page.locator(`${PAGE} .bk-card-story-add`), phone);
        await page.locator(`${PAGE} select`).selectOption({ label: 'The night shift' });
        await expect(page.locator(`${PAGE} [role=status]`).first()).toContainText('A kamige has room for two invited characters');
        await press(page, pick(page, 'Wren'), phone);
        await expect(page.locator(`${PAGE} .bk-card-story-other`)).toHaveText(/Wren/);
        await expect(page.locator(`${PAGE} .bk-card-story-add`)).toHaveCount(0);
        await check(page, info, `card-story-kamige-${size}`);
        for (const [name, rgba] of ACCENTS) {
            if (rgba) await useAccent(page, rgba);
            await settleCssTransitions(page);
            await screenshot(page, info, `card-story-accent-${name}-${size}`);
            expect(await contrastProblems(page, { text: LABELS }), `${name} accent`).toEqual([]);
        }

        const build = await makeBuild(page, phone);
        expect(build.kind).toBe('kamige');
        expect(build.brief.kamige.bonded).toHaveLength(1);
        await settle(page);
        await screenshot(page, info, `card-story-kamige-brief-${size}`);
        expect(await page.evaluate(() => document.querySelectorAll('.bk-card-story').length)).toBe(0);
    });
}
