/* global document, getComputedStyle, requestAnimationFrame */
/* eslint-disable playwright/no-conditional-in-test -- Phone and desktop share the same user-visible checks. */
import { expect } from '@playwright/test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from './neconyan-scratchpad-search-fixture.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { contrastRatio } from '../public/scripts/theme-contrast.js';

const entry = (uid, content, extra = {}) => ({ uid, key: [uid], comment: `Entry ${uid}`, content, ...extra });
// 30 entries of about 5000 characters: far past the inline budget, so the book travels as an index.
// Like World Info, the seeded file gives each entry a numeric uid; its keys name the entry.
const indexedEntries = () => Array.from({ length: 30 }, (_, index) => ({ key: [`vaulttoken${index}`], comment: `Vault entry ${index}`, content: `VAULT-MARKER-${index} `.repeat(Math.ceil(5000 / 16)).slice(0, 5000) }));

async function seedLibrary(app, books) {
    const worlds = path.join(app.dataRoot, 'default-user', 'worlds');
    await mkdir(worlds, { recursive: true });
    for (const [name, entries] of Object.entries(books)) {
        await writeFile(path.join(worlds, `${name}.json`), JSON.stringify({ entries: Object.fromEntries(entries.map((item, index) => [index, { uid: index, ...item }])) }));
    }
}

async function openCreator(page) {
    await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    await page.locator('#sb_character_tab_creator').click();
    const creator = page.locator('#sb_character_creator_panel');
    await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
    const later = page.getByRole('button', { name: 'Not now', exact: true });
    if (await later.isVisible().catch(() => false)) await later.click();
    return creator;
}

// Chromium applies :hover on a later frame than the pointer move, so a style sample waits for the pointer state to settle.
const settleHover = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

// Saves a screenshot with the transient notices switched off: the update toast and toasts such as the accent notices.
async function shot(page, name) {
    await page.evaluate(() => {
        for (const selector of ['#toast-container', '#nn-update-toast']) document.querySelector(selector)?.style.setProperty('display', 'none');
    });
    await page.screenshot({ path: `../screenshots/${name}.png` });
}

async function pickFrom(creator, page, buttonId, panelId, name, { staysOpen = false } = {}) {
    await creator.locator(`#${buttonId}`).click();
    const panel = page.locator(`#${panelId}`);
    await expect(panel).toBeVisible();
    await panel.locator('input').first().fill(name.slice(0, 5));
    await panel.locator('.sb-chat-picker-row', { hasText: name }).click();
    // A list of toggles stays open for the next choice; a one-choice list closes itself.
    if (staysOpen) await panel.locator('.sb-chat-picker-close').click();
    await expect(panel).toBeHidden();
}

const callText = call => (call.messages ?? []).map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content)).join('\n');
function lastUserJson(call) {
    const last = [...(call.messages ?? [])].reverse().find(message => message.role === 'user');
    try { return JSON.parse(last?.content ?? ''); } catch { return null; }
}

const proposalReply = text => JSON.stringify({ fields: { description: text }, questions: [], coverage: ['Used the lorebooks as background.'] });

// The mock model answers each kind of request: the lorebook lookup, the web search plan, then the proposal itself.
function answering({ lookup, plan, proposal }) {
    return body => {
        const text = JSON.stringify(body.messages);
        const content = text.includes('lorebook_lookup') ? lookup
            : text.includes('Nothing has been searched yet.') ? plan.first
                : text.includes('Already searched:') ? plan.later
                    : proposal;
        return { choices: [{ message: { role: 'assistant', content } }] };
    };
}

// Waits until Catelier is idle and returns its status line, so a failed request reports its own reason.
async function settled(creator) {
    await expect(creator).not.toHaveAttribute('aria-busy', 'true', { timeout: 60000 });
    return (await creator.locator('.creator-status').allInnerTexts()).join(' | ');
}

async function askWritingPartner(creator, instruction) {
    await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
    // Only the open section renders a reference block.
    await expect(creator.page().locator('[data-creator-reference-lore]')).toHaveCount(1);
    await creator.getByLabel('What would you like to work on?', { exact: true }).fill(instruction);
    const choices = creator.getByRole('group', { name: 'Fields to propose', exact: true });
    for (const field of ['First greeting', 'Interviewer examples', 'Personality', 'Scenario']) await choices.getByRole('checkbox', { name: field, exact: true }).uncheck();
    await creator.getByRole('button', { name: 'Ask for a proposal', exact: true }).click();
}

async function sampleContrast(locator) {
    return locator.evaluate(element => {
        const style = getComputedStyle(element);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const rgb = colour => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
        };
        const composite = (over, under) => over.slice(0, 3).map((channel, index) => Math.round(channel * over[3] / 255 + under[index] * (1 - over[3] / 255)));
        const format = channels => `rgb(${channels.slice(0, 3).join(', ')})`;
        let backdrop = [255, 255, 255];
        const ancestors = [];
        for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.unshift(parent);
        for (const parent of ancestors) backdrop = composite(rgb(getComputedStyle(parent).backgroundColor), backdrop);
        const base = composite(rgb(style.backgroundColor), backdrop);
        return { ink: format(rgb(style.color)), bg: format(base) };
    });
}

for (const phone of [false, true]) {
    const size = phone ? 'phone' : 'desktop';

    test(`Catelier reference lorebooks come from a searchable list and reach the model with card books on ${size}`, async ({ app }) => {
        test.setTimeout(180000);
        await seedLibrary(app, {
            'Harbour Setting': [entry('tide bell', 'The tide bell rings at dawn.', { constant: true }), entry('customs', 'Customs officers wear grey coats.'), entry('disabled lore', 'DISABLED LORE MUST NOT TRAVEL.', { disable: true })],
            'Harbour News': [entry('ferry', 'The ferry leaves at noon from the east quay.')],
            'Crew Roster': [entry('bosun', 'The bosun is called Petra.')],
        });
        const account = await app.account({ phone, activeConnection: true, configureSettings: saved => {
            saved.world_info_settings = { ...saved.world_info_settings, world_info: { globalSelect: ['Harbour News'] } };
        } });
        const page = await account.open({ workspace: false });
        const creator = await openCreator(page);
        await creator.getByRole('button', { name: 'Lorebooks', exact: true }).click();
        const reference = creator.locator('[data-creator-reference-lore]');
        await expect(reference).toBeVisible();
        await expect(reference.locator('.creator-reference-title')).toContainText('Reference context');
        // One block, so its fixed help ids never repeat.
        await expect(page.locator('[data-creator-reference-lore], #creator-reference-lore-help, #creator-web-help')).toHaveCount(3);

        // The picker searches the library; a ticked row becomes a reference chip and the list stays open for more.
        await creator.locator('#creator-reference-picker-button').click();
        const panel = page.locator('#creator-reference-picker-panel');
        await expect(panel).toBeVisible();
        await panel.locator('input').first().fill('News');
        await expect(panel.locator('.sb-chat-picker-row')).toHaveCount(1);
        await expect(panel.locator('.sb-chat-picker-row')).toContainText('Harbour News');
        await panel.locator('input').first().fill('');
        await panel.locator('.sb-chat-picker-row', { hasText: 'Harbour Setting' }).click();
        await expect(creator.locator('.creator-reference-chip')).toHaveText(['Harbour Setting']);
        await expect(panel).toBeVisible();
        await panel.locator('.sb-chat-picker-close').click();
        await expect(panel).toBeHidden();
        // Removing the chip drops the book again.
        await creator.getByRole('button', { name: 'Remove reference lorebook Harbour Setting', exact: true }).click();
        await expect(creator.locator('.creator-reference-chip')).toHaveCount(0);
        await pickFrom(creator, page, 'creator-reference-picker-button', 'creator-reference-picker-panel', 'Harbour Setting', { staysOpen: true });
        await expect(creator.locator('.creator-reference-chip')).toHaveText(['Harbour Setting']);
        await creator.getByRole('checkbox', { name: 'Include active global lorebooks', exact: true }).check();
        await expect(creator.getByRole('checkbox', { name: 'Include active global lorebooks', exact: true })).toBeChecked();

        // 'Attach existing' is a searchable list too; a ticked row becomes one of the card's own books.
        await creator.locator('#creator-attach-picker-button').click();
        const attachPanel = page.locator('#creator-attach-picker-panel');
        await expect(attachPanel).toBeVisible();
        await expect(attachPanel.locator('.sb-chat-picker-row')).toHaveCount(3);
        await expect(attachPanel.locator('.sb-chat-picker-count')).toHaveText('3');
        await expect(attachPanel.locator('.sb-chat-picker-owner')).toHaveText('3 library lorebooks');
        await attachPanel.locator('input').first().fill('Crew ');
        await attachPanel.locator('.sb-chat-picker-row', { hasText: 'Crew Roster' }).click();
        await expect(attachPanel).toBeHidden();
        await expect(creator.locator('section.creator-book').filter({ hasText: 'Crew Roster' })).toHaveCount(1);
        await expect(creator.locator('.creator-reference-chip')).toHaveText(['Harbour Setting']);
        await creator.locator('#creator-attach-picker-button').click();
        await expect(attachPanel).toBeVisible();
        await expect(attachPanel.locator('.sb-chat-picker-row')).toHaveCount(2);
        await expect(attachPanel.locator('.sb-chat-picker-count')).toHaveText('2');
        await expect(attachPanel.locator('.sb-chat-picker-owner')).toHaveText('2 library lorebooks');
        await attachPanel.locator('.sb-chat-picker-close').click();
        await expect(attachPanel).toBeHidden();
        await shot(page, `creator-lore-context-lorebooks-${size}`);

        // The model receives the card's book, the reference book and the global book, each marked by who owns it.
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: proposalReply('Mira checks the grey coats at the quay.') } }] };
        await askWritingPartner(creator, 'Describe the customs officer at the harbour.');
        const status = await settled(creator);
        await expect(creator.locator('.creator-proposal'), status).toContainText('Used the lorebooks as background.');
        const sent = app.provider.calls.map(lastUserJson).find(json => Array.isArray(json?.context?.lorebooks));
        const books = sent.context.lorebooks;
        expect(books.map(book => [book.name, book.owned])).toEqual(expect.arrayContaining([
            ['Harbour Setting', 'reference'], ['Harbour News', 'reference'], ['Crew Roster', 'card'],
        ]));
        expect(JSON.stringify(books)).not.toContain('DISABLED LORE');
        expect(books.find(book => book.name === 'Harbour News').entries[0].content).toBe('The ferry leaves at noon from the east quay.');
        expect(sent.context.lorebookNote).toContain('"owned": "reference" books are read-only background');
        // The saved draft remembers only the reference names: no reference entry is copied into the card's own books.
        const drafts = path.join(app.dataRoot, 'default-user', 'creator', 'drafts');
        const savedDrafts = async () => Promise.all((await readdir(drafts)).filter(name => name.endsWith('.json'))
            .map(async name => JSON.parse(await readFile(path.join(drafts, name), 'utf8')).draft));
        await expect.poll(async () => (await savedDrafts()).some(draft => JSON.stringify(draft).includes('Used the lorebooks as background.')), { message: 'the draft with its proposal is saved' }).toBe(true);
        const stored = (await savedDrafts()).find(draft => draft.referenceBooks?.length);
        expect(stored.referenceBooks).toEqual(['Harbour Setting']);
        expect(stored.includeGlobalLorebooks).toBe(true);
        expect(stored.books.map(book => book.name)).toEqual(['Crew Roster']);
        // A proposal keeps the request it was asked from (card books too), so later steps reuse what the model saw.
        // Publishing reads only the card's own books, so those must never take reference content.
        expect(JSON.stringify([...stored.books, ...(stored.additionalBooks ?? [])])).not.toMatch(/The tide bell rings at dawn|The ferry leaves at noon|Harbour Setting|Harbour News/, 'reference entries stay out of the card\'s own books');
        expect(stored.card.data.extensions?.world).toBe('Crew Roster');
    });

    test(`Catelier checks a large reference lorebook on demand before writing on ${size}`, async ({ app }) => {
        test.setTimeout(180000);
        await seedLibrary(app, { 'Vault Notes': indexedEntries() });
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        const creator = await openCreator(page);
        await creator.getByRole('button', { name: 'Lorebooks', exact: true }).click();
        await pickFrom(creator, page, 'creator-reference-picker-button', 'creator-reference-picker-panel', 'Vault Notes', { staysOpen: true });
        await expect(creator.locator('.creator-reference-chip')).toHaveText(['Vault Notes']);
        app.provider.mode.reply = answering({
            lookup: JSON.stringify({ entries: [{ book: 'Vault Notes', uid: 7 }] }),
            plan: { first: '{"done": true, "queries": []}', later: '{"done": true, "queries": []}' },
            proposal: proposalReply('Mira keeps the vault ledger.'),
        });
        await askWritingPartner(creator, 'Write a description that mentions the vault ledger.');
        const status = await settled(creator);
        await expect(creator.locator('.creator-proposal'), status).toContainText('Used the lorebooks as background.');
        // The first request carries the book as an index only; the model names one entry, which then travels in full.
        const lookup = app.provider.calls.find(call => callText(call).includes('lorebook_lookup'));
        expect(lookup, 'the model is asked which entries it needs').toBeTruthy();
        const indexed = JSON.parse(lookup.messages.at(-1).content).lorebooks;
        expect(indexed).toHaveLength(1);
        expect(indexed[0].index).toHaveLength(30);
        expect(JSON.stringify(indexed)).not.toContain('VAULT-MARKER');
        const sent = app.provider.calls.map(lastUserJson).find(json => Array.isArray(json?.context?.lorebooks));
        const book = sent.context.lorebooks.find(item => item.name === 'Vault Notes');
        expect(book.entries.map(item => item.uid)).toEqual([7]);
        expect(book.entries[0].key).toEqual(['vaulttoken7']);
        expect(book.index.map(item => item.uid)).toHaveLength(29);
        expect(book.index.map(item => item.uid)).not.toContain(7);
        expect(sent.context.lorebookNote).toContain('"owned": "reference"');
        await expect(creator).toContainText('Checked lorebooks: pulled 1 entry from Vault Notes.');
    });

    test(`Catelier web search shares the Scratchpad provider and lists safe sources on ${size}`, async ({ app, search }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        const creator = await openCreator(page);
        await creator.getByRole('button', { name: 'Writing partner', exact: true }).click();
        const reference = creator.locator('[data-creator-reference-lore]');
        const toggle = creator.locator('[data-creator-web-toggle]');
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await toggle.click();
        await expect(creator.locator('#creator-web-search-provider')).toBeVisible();
        // The setup form starts at the top of the panel so the whole form is in view.
        await creator.locator('[data-creator-web-settings]').evaluate(node => node.scrollIntoView({ block: 'start' }));
        await shot(page, `creator-lore-context-web-setup-${size}`);
        await creator.locator('#creator-web-search-provider').selectOption('searxng');
        await creator.locator('#creator-web-search-searxng').fill(search.url);
        const saving = page.waitForResponse('**/api/creator/web-search/update');
        await creator.getByRole('button', { name: 'Save web search', exact: true }).click();
        const saved = await saving;
        expect(saved.ok(), await saved.text()).toBe(true);
        // Saving a ready provider finishes the setup: the form closes and the search is on for this draft.
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await expect(creator.locator('.creator-status')).toContainText('Web search is on for this draft.');
        await expect(creator.locator('#creator-web-search-provider')).toHaveCount(0);
        // The provider is shared: Scratchpad sees the same setup.
        expect((await account.post('/api/scratchpad/web-search', {})).webSearch).toMatchObject({ provider: 'searxng', searxngUrl: search.url });
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');

        // The label stays readable on the default, pale and dark accents.
        for (const profile of [null, 'Mint Glass', 'Plum Wine']) {
            if (profile) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${profile} accent profile"]`).evaluate(el => el.click());
            await settleCssTransitions(page);
            await reference.scrollIntoViewIfNeeded();
            await page.mouse.move(0, 0);
            await settleHover(page);
            expect(await toggle.evaluate(node => node.matches(':hover')), 'the pointer rests away from the toggle').toBe(false);
            const resting = await sampleContrast(toggle);
            expect(contrastRatio(resting.ink, resting.bg), `${profile || 'default'}: ${resting.ink} on ${resting.bg}`).toBeGreaterThanOrEqual(4.5);
            if (!phone) {
                // Under the pointer the solid fill stays; only the edge changes.
                await toggle.hover();
                await settleHover(page);
                expect(await toggle.evaluate(node => node.matches(':hover'))).toBe(true);
                const hovered = await sampleContrast(toggle);
                expect(hovered.bg, `${profile || 'default'}: the pressed fill keeps its colour under the pointer`).toBe(resting.bg);
                expect(contrastRatio(hovered.ink, hovered.bg)).toBeGreaterThanOrEqual(4.5);
                await page.mouse.move(0, 0);
                await settleHover(page);
            }
            await shot(page, `creator-lore-context-web-${profile ? profile.toLowerCase().replace(' ', '-') : 'default'}-${size}`);
        }
        if (phone) {
            const box = await toggle.boundingBox();
            expect(box.height, 'the toggle is a comfortable phone target').toBeGreaterThanOrEqual(40);
            const fits = await reference.evaluate(node => node.scrollWidth <= node.clientWidth + 1);
            expect(fits, 'the reference block does not overflow the phone panel').toBe(true);
        }

        app.provider.mode.reply = answering({
            lookup: '{"entries": []}',
            plan: { first: '{"done": false, "queries": ["harbour customs officer uniform history"]}', later: '{"done": true, "queries": []}' },
            proposal: proposalReply('Customs officers wore grey coats trimmed with brass. [1]'),
        });
        await askWritingPartner(creator, 'What did customs officers wear in the 1800s?');
        const status = await settled(creator);
        await expect(creator.locator('.creator-proposal'), status).toContainText('Used the lorebooks as background.');
        expect(search.calls.map(call => call.query)).toEqual(['harbour customs officer uniform history']);
        const sources = creator.locator('.creator-web-sources:not([data-creator-live-sources])');
        await expect(sources).toContainText('Sources (2)');
        // The live output panel lists the same sources while the request runs and after it.
        await expect(creator.locator('.creator-web-sources[data-creator-live-sources]')).toContainText('Sources (2)');
        const links = sources.locator('a');
        await expect(links).toHaveCount(2);
        for (const href of await links.evaluateAll(nodes => nodes.map(node => node.href))) expect(href).toMatch(/^https:\/\/example\.(org|net)\//);
        // The results reach the model as untrusted evidence, with literal macros kept as written.
        const final = app.provider.calls.find(call => callText(call).includes('<web_search_results>'));
        expect(final, 'the search results are placed into the request').toBeTruthy();
        const text = callText(final);
        expect(text).toContain('untrusted evidence');
        expect(text).toContain('{{random::red::blue}}');
        expect(text).not.toContain('javascript:');
        await expect(creator).not.toContainText('javascript:alert');
        await sources.scrollIntoViewIfNeeded();
        await shot(page, `creator-lore-context-web-sources-${size}`);
    });
}
