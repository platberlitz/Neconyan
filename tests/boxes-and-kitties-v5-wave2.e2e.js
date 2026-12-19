/* global document, window */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

import { expect, webkit } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import {
    ROOT,
    goToSetupStep,
    layoutProblems,
    openAccount,
    openMode,
    press,
    screenshot,
    waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Wave 2 browser verification:
// - Part A: One-Time Save warning dialog ("Save once" -> "Save used"), Load from live and
//   archived Chronicle, "Ironcat · Continued from save" badge, and full-Hall
//   "Choose one active adventure to park" ("Which adventure should wait?") + Waiting/Resume.
// - Part B: Unlimited Library Character Cards picker (Chatroom + Meower style) with 22 cards,
//   search/tags/Add all/Clear/Undo, 44px phone targets, read-only RP library guarantee,
//   and Campaign Cast "Prioritise next" rotation.

test.describe.configure({ mode: 'serial' });

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) {
        crc ^= buffer[i];
        for (let b = 0; b < 8; b += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([typeBuf, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
}

function makeCardPng(cardJson, [r, g, b]) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const w = 16;
    const h = 16;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const raw = Buffer.alloc((1 + w * 3) * h);
    for (let y = 0; y < h; y += 1) {
        const row = y * (1 + w * 3);
        raw[row] = 0;
        for (let x = 0; x < w; x += 1) {
            raw[row + 1 + x * 3] = r;
            raw[row + 2 + x * 3] = g;
            raw[row + 3 + x * 3] = b;
        }
    }
    const idat = zlib.deflateSync(raw);
    const b64 = Buffer.from(JSON.stringify(cardJson), 'utf8').toString('base64');
    const text = Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(b64, 'latin1')]);
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('tEXt', text),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

async function seedLibraryCharacters(app, account, count = 22) {
    const handle = account?.handle || 'default-user';
    const charsDir = path.join(app.dataRoot, handle, 'characters');
    await fs.mkdir(charsDir, { recursive: true });
    const palette = [
        [210, 120, 75], [90, 145, 195], [130, 175, 110], [185, 115, 165],
        [205, 160, 80], [105, 165, 160],
    ];
    const names = [
        'İrem the Lanternsmith', 'Saffron Bell', 'Kestrel Rook', 'Mallow Pine',
        'Thistle Finch', 'Bramble Quay', 'Cinder Lark', 'Clover Finch',
        'Juniper Moss', 'Vesper Wren', 'Rowan Flint', 'Pippin Hale',
        'Opal Sterling', 'Harbor Reed', 'Alder Vale', 'Tansy Brook',
        'Sorrel Heath', 'Dahlia Marsh', 'Linden Cove', 'Fennel Frost',
        'Tamarind Gale', 'Wisteria Ash',
    ];
    const tagGroups = [
        ['mystery', 'lantern'], ['ally', 'baker'], ['scout', 'roofs'], ['healer', 'herbs'],
    ];
    const hashes = new Map();
    for (let i = 0; i < count; i += 1) {
        const name = names[i % names.length];
        const file = `wave2-card-${String(i + 1).padStart(2, '0')}.png`;
        const tags = tagGroups[i % tagGroups.length];
        const card = {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name,
                description: `${name} watches the rainy square with bright curiosity.`,
                personality: 'Observant, generous, quick with dry wit.',
                mes_example: '<START>\n{{char}}: "Tea first, riddles second."',
                tags,
            },
        };
        const png = makeCardPng(card, palette[i % palette.length]);
        const target = path.join(charsDir, file);
        await fs.writeFile(target, png);
        hashes.set(target, crypto.createHash('sha256').update(png).digest('hex'));
    }
    return { charsDir, hashes };
}

async function assertLibraryUntouched(hashes) {
    for (const [filePath, expectedHash] of hashes.entries()) {
        const bytes = await fs.readFile(filePath);
        const actual = crypto.createHash('sha256').update(bytes).digest('hex');
        expect(actual).toBe(expectedHash);
    }
}

async function openTableMenu(page, phone) {
    const menuBtn = page.locator(`${ROOT} .bk-menu-button`);
    await expect(menuBtn).toBeVisible({ timeout: 10000 });
    await press(page, menuBtn, phone);
    await expect(page.locator(`${ROOT} .bk-menu`)).toBeVisible({ timeout: 5000 });
}

async function openCastSheet(page, phone) {
    if (phone) {
        const journalTab = page.locator(`${ROOT} .bk-tab[data-bk-tab="journal"]`);
        if (await journalTab.isVisible().catch(() => false)) {
            await press(page, journalTab, true);
        }
    }
    const castTab = page.locator(`${ROOT} .bk-log-tab[data-bk-log-tab="cast"]`);
    await expect(castTab).toBeVisible({ timeout: 10000 });
    await press(page, castTab, phone);
    await expect(page.locator(`${ROOT} .bk-invited-cast-list`)).toBeVisible({ timeout: 10000 });
}

async function beginCampaignWithCastAndTier(page, { phone, tier = 'ironcat', selectLibrary = false, info, shotPrefix = '' }) {
    const newBtn = page.locator(`${ROOT} .bk-new-game`);
    await expect(newBtn).toBeVisible({ timeout: 15000 });
    await press(page, newBtn, phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible({ timeout: 20000 });

    const scenarioCards = page.locator(`${ROOT} .bk-scn-pick`);
    await expect(scenarioCards.first()).toBeVisible({ timeout: 15000 });
    await press(page, scenarioCards.first(), phone);
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-root .bk-scn-pick[aria-checked="true"]')));

    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill(tier === 'ironcat' ? 'Pip Ironpaw' : 'Clover Moss');

    if (selectLibrary) {
        const castDetails = page.locator(`${ROOT} details.bk-setup-cast-drawer`);
        await expect(castDetails).toBeVisible({ timeout: 10000 });
        await press(page, castDetails.locator('summary'), phone);
        await expect(castDetails).toHaveJSProperty('open', true);

        const picker = castDetails.locator('.bk-cast-picker');
        await expect(picker).toBeVisible({ timeout: 15000 });
        await expect(picker.locator('.bk-cast-picker-row').first()).toBeVisible({ timeout: 15000 });

        // Regression check: tag chips render cleanly with zero feedback error text.
        const tagRail = picker.locator('.bk-cast-picker-tags');
        await expect(tagRail).toBeVisible({ timeout: 10000 });
        const tagChips = tagRail.locator('.bk-cast-tag-chip');
        await expect.poll(() => tagChips.count(), { timeout: 10000 }).toBeGreaterThanOrEqual(5);
        await expect(tagChips.filter({ hasText: 'mystery' })).toHaveCount(1);
        const feedback = picker.locator('.bk-cast-picker-feedback');
        await expect(feedback).toBeHidden();
        await expect(feedback).toHaveText('');

        // Tapping a tag chip filters cleanly and All tags restores the list with zero errors.
        await press(page, tagChips.filter({ hasText: 'mystery' }).first(), phone);
        await expect.poll(() => picker.locator('.bk-cast-picker-row').count(), { timeout: 10000 }).toBeLessThan(20);
        await expect(feedback).toBeHidden();
        await expect(feedback).toHaveText('');
        await press(page, tagChips.filter({ hasText: 'All tags' }).first(), phone);
        await expect.poll(() => picker.locator('.bk-cast-picker-row').count(), { timeout: 10000 }).toBeGreaterThanOrEqual(20);
        await expect(feedback).toBeHidden();

        // Verify 44px phone/desktop tap target on option rows.
        const rowHeight = await picker.locator('.bk-cast-picker-option').first().evaluate(node => node.getBoundingClientRect().height);
        expect(rowHeight).toBeGreaterThanOrEqual(43.5);

        // Search Turkish I / folded text.
        const searchInput = picker.locator('.bk-cast-picker-search');
        await searchInput.fill('irem');
        await expect(picker.locator('.bk-cast-picker-row')).toHaveCount(1, { timeout: 10000 });
        await press(page, picker.locator('.bk-cast-picker-option').first(), phone);
        await expect(picker.locator('.bk-cast-picker-count')).toContainText('1 selected', { timeout: 10000 });

        // Clear search and test Add all -> Undo -> select 3 more cards + set 1 Starter.
        await searchInput.fill('');
        await expect.poll(() => picker.locator('.bk-cast-picker-row').count(), { timeout: 10000 }).toBeGreaterThanOrEqual(20);

        await press(page, picker.locator('.bk-cast-picker-tool', { hasText: 'Add all' }), phone);
        await expect.poll(async () => {
            const text = await picker.locator('.bk-cast-picker-count').textContent();
            const match = /(\d+)\s+selected/.exec(text || '');
            return match ? Number(match[1]) : 0;
        }, { timeout: 15000 }).toBeGreaterThanOrEqual(22);
        const totalSelectedText = (await picker.locator('.bk-cast-picker-count').textContent()).trim();
        const totalSelected = Number(/(\d+)/.exec(totalSelectedText)[1]);

        // Toggle role on the first selected card to Starter (outside <label>).
        const firstRoleBtn = picker.locator('.bk-cast-role-toggle').first();
        await expect(firstRoleBtn).toBeVisible();
        await press(page, firstRoleBtn, phone);
        await expect(firstRoleBtn).toContainText('Main character', { timeout: 10000 });

        if (shotPrefix) {
            await picker.scrollIntoViewIfNeeded();
            await screenshot(page, info, `${shotPrefix}-cast-picker`);
        }

        // Verify Clear + Undo restore all selected cards cleanly.
        await press(page, picker.locator('.bk-cast-picker-tool', { hasText: 'Clear' }), phone);
        await expect(picker.locator('.bk-cast-picker-count')).toContainText('None selected', { timeout: 10000 });
        await press(page, picker.locator('.bk-cast-picker-tool', { hasText: 'Undo' }), phone);
        await expect(picker.locator('.bk-cast-picker-count')).toContainText(`${totalSelected} selected`, { timeout: 10000 });
    }

    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='${tier}']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);

    await goToSetupStep(page, 'terms', phone);
    await expect(page.locator(`${ROOT} .bk-terms`)).toContainText('You can save once.');
    if (selectLibrary) {
        await expect(page.locator(`${ROOT} .bk-terms`)).toContainText(/invited/i);
    }
    const begin = page.locator(`${ROOT} .bk-begin`);
    await press(page, page.locator('#bk-setup-accept'), phone);
    await expect(begin).toBeEnabled();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
}

async function runWave2Flow(page, { app, account, phone, info, takeShots = false }) {
    const { hashes } = await seedLibraryCharacters(app, account, 22);
    await openMode(page);
    await page.waitForFunction(() => Boolean(document.querySelector('#bk-effects-stylesheet')?.sheet));

    const prefix = takeShots ? (phone ? '06-phone' : '01-desktop') : '';

    // 1. Begin an Ironcat campaign with 22 invited library characters.
    await beginCampaignWithCastAndTier(page, {
        phone,
        tier: 'ironcat',
        selectLibrary: true,
        info,
        shotPrefix: prefix,
    });

    // Verify zero layout problems on Table with 22 invited library characters.
    expect(await layoutProblems(page)).toEqual([]);

    // 2. Open Cast panel, verify invited cast list & Prioritise next button.
    await openCastSheet(page, phone);
    const invitedList = page.locator(`${ROOT} .bk-invited-cast-list`);
    await expect(invitedList).toBeVisible({ timeout: 10000 });
    const firstPrioBtn = invitedList.locator('.bk-priority-btn').first();
    await expect(firstPrioBtn).toBeVisible();
    await press(page, firstPrioBtn, phone);
    await expect(firstPrioBtn).toHaveAttribute('aria-pressed', 'true', { timeout: 10000 });
    await expect(firstPrioBtn).toContainText('Prioritised');

    if (takeShots) {
        await screenshot(page, info, phone ? '08-phone-table-invited-cast' : '02-desktop-table-invited-cast');
    }

    // Close phone sheet if open before using Table menu.
    if (phone) {
        const sheetClose = page.locator(`${ROOT} .bk-drawer-close`);
        if (await sheetClose.isVisible().catch(() => false)) {
            await press(page, sheetClose, true);
        }
    }

    // 3. Open Table menu -> click "Save once" -> inspect warning dialog -> confirm "Save once".
    await openTableMenu(page, phone);
    const saveItem = page.locator(`${ROOT} .bk-menu-save-once`);
    await expect(saveItem).toBeVisible();
    await expect(saveItem).toContainText('Save once');
    await press(page, saveItem, phone);

    const saveDialog = page.locator('#bk-save-confirm');
    await expect(saveDialog).toBeVisible({ timeout: 10000 });
    await expect(saveDialog).toContainText('Use your only save?');
    if (takeShots) {
        await screenshot(page, info, phone ? '07-phone-save-once-dialog' : '03-desktop-save-once-dialog');
    }

    const confirmSaveBtn = page.locator('dialog.popup .popup-button-ok').last();
    await press(page, confirmSaveBtn, phone);
    await expect(saveDialog).toHaveCount(0, { timeout: 15000 });

    // Re-open Table menu: "Save once" is permanently locked to "Save used" and "Load save" is available.
    await openTableMenu(page, phone);
    await expect(page.locator(`${ROOT} .bk-menu-save-once`)).toContainText('Save used');
    await expect(page.locator(`${ROOT} .bk-menu-save-once`)).toBeDisabled();
    await expect(page.locator(`${ROOT} .bk-menu-load-save`)).toBeVisible();

    // 4. Forfeit the Ironcat run so it seals into an archived Chronicle, then load from archive!
    const forfeitBtn = page.locator(`${ROOT} .bk-menu-item.bk-forfeit`);
    await press(page, forfeitBtn, phone);
    const forfeitConfirm = page.locator('dialog.popup .popup-button-ok').last();
    await expect(forfeitConfirm).toBeVisible({ timeout: 10000 });
    await press(page, forfeitConfirm, phone);
    await expect(page.locator(`${ROOT} .bk-ending, ${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 30000 });

    // Open Chronicle from Ending if we landed on Ending.
    const readChronicle = page.locator(`${ROOT} .bk-ending-actions button`).filter({ hasText: /Open the Chronicle|Read Chronicle/i });
    if (await readChronicle.isVisible().catch(() => false)) {
        await press(page, readChronicle, phone);
        await expect(page.locator(`${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 15000 });
    }

    // Load save directly from the archived Chronicle!
    const chronicleLoadBtn = page.locator(`${ROOT} .bk-chronicle-load-save, ${ROOT} .bk-load-save-btn`).first();
    await expect(chronicleLoadBtn).toBeVisible({ timeout: 15000 });
    await press(page, chronicleLoadBtn, phone);

    const loadDialog = page.locator('#bk-load-confirm');
    await expect(loadDialog).toBeVisible({ timeout: 10000 });
    await expect(loadDialog).toContainText('Ironcat · Continued from save');
    if (takeShots) {
        await screenshot(page, info, phone ? '08b-phone-chronicle-load-dialog' : '03b-desktop-chronicle-load-dialog');
    }
    await press(page, page.locator('dialog.popup .popup-button-ok').last(), phone);
    await expect(loadDialog).toHaveCount(0, { timeout: 15000 });

    // New continuation Table opens with "Ironcat · Continued from save" badge!
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await expect(page.locator(`${ROOT} .bk-tier-badge`)).toContainText('Ironcat · Continued from save');
    expect(await layoutProblems(page)).toEqual([]);

    if (takeShots) {
        await screenshot(page, info, phone ? '09-phone-chronicle-ironcat-load' : '04-desktop-chronicle-ironcat-load');
    }

    // 5. Desktop-only full-Hall parking test: start more active campaigns until every Hall seat is taken,
    //    then load the archived Ironcat save -> verify "Which adventure should wait?" dialog & Waiting section.
    if (!phone) {
        for (let slot = 0; slot < 2; slot += 1) {
            await press(page, page.locator(`${ROOT} .bk-back`), false);
            await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });
            await beginCampaignWithCastAndTier(page, { phone: false, tier: 'housecat', selectLibrary: false, info });
        }
        await press(page, page.locator(`${ROOT} .bk-back`), false);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });

        // Archive the Ironcat continuation, then fill every active seat with OTHER families
        // and click Load save on the Ironcat archive spine.
        await press(page, page.locator(`${ROOT} .bk-card`).filter({ hasText: /Ironcat · Continued from save/i }).first(), false);
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 20000 });
        await openTableMenu(page, false);
        await press(page, page.locator(`${ROOT} .bk-menu-item.bk-forfeit`), false);
        await press(page, page.locator('dialog.popup .popup-button-ok').last(), false);
        await expect(page.locator(`${ROOT} .bk-ending, ${ROOT} .bk-chronicle`)).toBeVisible({ timeout: 30000 });
        await press(page, page.locator(`${ROOT} .bk-back, ${ROOT} button`).filter({ hasText: /Hall|Back/i }).first(), false);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });

        await beginCampaignWithCastAndTier(page, { phone: false, tier: 'housecat', selectLibrary: false, info });

        // The Hall holds more than three adventures, so fill the remaining seats through the API.
        const filled = await page.evaluate(async () => {
            const csrf = await fetch('/csrf-token').then(r => r.json());
            const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf.token };
            const overview = await fetch('/api/boxes-and-kitties/overview').then(r => r.json());
            const limit = overview.limits.maxActiveCampaigns;
            const statuses = [];
            for (let count = overview.active.length; count < limit; count += 1) {
                const res = await fetch('/api/boxes-and-kitties/begin', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        scenarioId: 'the-lantern-below',
                        tier: 'housecat',
                        length: 'short',
                        character: { name: `Filler ${count + 1}`, archetype: 'scout' },
                        accept: true,
                    }),
                });
                statuses.push(res.status);
            }
            const after = await fetch('/api/boxes-and-kitties/overview').then(r => r.json());
            return { limit, active: after.active.length, statuses };
        });
        expect(filled.statuses.every(status => status === 201)).toBe(true);
        expect(filled.active).toBe(filled.limit);
        await press(page, page.locator(`${ROOT} .bk-back`), false);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });

        // Click the sibling Load save button on the archived Ironcat spine in Hall of Records!
        const spineLoad = page.locator(`${ROOT} .bk-spine-load-save`).first();
        await expect(spineLoad).toBeVisible({ timeout: 15000 });
        await press(page, spineLoad, false);

        const parkDialog = page.locator('#bk-load-confirm');
        await expect(parkDialog).toBeVisible({ timeout: 10000 });
        await expect(parkDialog).toContainText('Which adventure should wait?');
        if (takeShots) {
            await screenshot(page, info, '05-desktop-full-hall-park-dialog');
        }
        await press(page, page.locator('dialog.popup .popup-button-ok').last(), false);
        await expect(parkDialog).toHaveCount(0, { timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });

        // Return to Hall and verify the Waiting section holds the parked adventure!
        await press(page, page.locator(`${ROOT} .bk-back`), false);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible({ timeout: 15000 });
        await expect(page.locator(`${ROOT} .bk-cards-parked`)).toBeVisible({ timeout: 10000 });
    }

    // 6. Verify normal RP character library files were NEVER modified.
    await assertLibraryUntouched(hashes);
}

test('Wave 2 verified in Chromium on desktop (1280x900)', async ({ app }, info) => {
    test.setTimeout(240000);
    const { account, page } = await openAccount(app, { phone: false });
    await runWave2Flow(page, { app, account, phone: false, info, takeShots: true });
});

test('Wave 2 verified in Chromium on phone (393x852)', async ({ app }, info) => {
    test.setTimeout(240000);
    const { account, page } = await openAccount(app, { phone: true });
    await runWave2Flow(page, { app, account, phone: true, info, takeShots: true });
});

test('Wave 2 verified in Linux WebKit on phone (393x852, iOS Safari emulation)', async ({ app }, info) => {
    test.setTimeout(300000);
    const account = await app.account({
        phone: true,
        seedConversation: false,
        configureSettings: saved => {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        },
    });
    const storageState = await account.context.storageState();
    const browser = await webkit.launch();
    try {
        const context = await browser.newContext({
            ...IPHONE_SAFARI_CONTEXT,
            baseURL: app.url,
            storageState,
            serviceWorkers: 'block',
        });
        await installIPhoneSafari(context, { standalone: false });
        const page = await context.newPage();
        await page.addInitScript(() => {
            window.addEventListener('neconyan:ready', () => {
                window.__bkWebkitReady = true;
            }, { once: true });
        });
        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 90000 });
        await page.waitForFunction(() => Boolean(window.__bkWebkitReady && window.NeconyanShell?.activateMode), undefined, { timeout: 90000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; } *, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
        const tourSkip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await tourSkip.isVisible({ timeout: 5000 }).catch(() => false)) {
            await tourSkip.click();
            await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0, { timeout: 15000 });
        }
        await applyIOSOnlyCss(page);
        await runWave2Flow(page, { app, account, phone: true, info, takeShots: false });
        await context.close();
    } finally {
        await browser.close();
    }
});
