/* global document, fetch */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, openAccount, openMode, press } from './boxes-and-kitties-e2e-helpers.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = path.join(REPO_ROOT, 'screenshots');

function loadBeforeWorkshopPersonJs() {
    return execFileSync(
        'git',
        ['-c', `safe.directory=${REPO_ROOT}`, 'show', '7a90981dd:public/scripts/boxes-and-kitties/views/workshop-person.js'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
    );
}

function shotPath(name) {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    return path.join(SHOT_DIR, name);
}

async function openWorkshopFromHall(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-workshop-open`).first(), phone);
    const ws = page.locator(`${ROOT} .bk-workshop`);
    await expect(ws).toBeVisible({ timeout: 20000 });
    return ws;
}

async function reloadToWorkshop(page, phone) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.evaluate(() => {
        const skip = document.querySelector('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (skip) skip.click();
        for (const id of ['nn-update-toast', 'toast-container']) {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        }
    });
    await openMode(page);
    return openWorkshopFromHall(page, phone);
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`Workshop Global extra art cues (${device}): BEFORE/AFTER UI, separate scopes, reload, >400 error & preview/review payloads`, async ({ app }) => {
        test.setTimeout(180000);
        const beforeJs = loadBeforeWorkshopPersonJs();

        // Seed QIG enabled (Nano Banana fake key) so Workshop shows cue + prompt controls with zero paid calls.
        const configureSettings = settings => {
            settings.extension_settings = settings.extension_settings || {};
            settings.extension_settings.quickImageGen = {
                ...(settings.extension_settings.quickImageGen || {}),
                enabled: true,
                provider: 'nanobanana',
                nanobananaKey: 'fake-key-for-proof-only',
                nanobananaModel: 'gemini-nano-banana-3',
                negativePrompt: 'blurry',
            };
            return settings;
        };

        // 1. BEFORE screenshot using 7a90981dd workshop-person.js
        const { page: beforePage } = await openAccount(app, { phone, configureSettings });
        await beforePage.route('**/scripts/boxes-and-kitties/views/workshop-person.js*', route => route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: beforeJs,
        }));
        await openMode(beforePage);
        const beforeWs = await openWorkshopFromHall(beforePage, phone);
        await press(beforePage, beforeWs.locator('.bk-ws-row, .bk-ws-card, button, a', { hasText: /Beau/i }).first(), phone);
        const beforeDetails = beforeWs.locator('.bk-ws-details');
        await expect(beforeDetails).toBeVisible({ timeout: 15000 });
        await expect(beforeWs.locator('.bk-ws-global-cues-card')).toHaveCount(0);
        await beforeDetails.scrollIntoViewIfNeeded();
        await settleCssTransitions(beforePage);
        await beforePage.screenshot({ path: shotPath(`proof-workshop-global-cues-before-${device}.png`) });
        await beforePage.context().close();

        // 2. AFTER real UI, persistence, isolation, >400 validation & preview payloads
        const { page } = await openAccount(app, { phone, configureSettings });
        await openMode(page);
        const ws = await openWorkshopFromHall(page, phone);
        await press(page, ws.locator('.bk-ws-row, .bk-ws-card, button, a', { hasText: /Beau/i }).first(), phone);
        const details = ws.locator('.bk-ws-details');
        const globalCard = ws.locator('.bk-ws-global-cues-card');
        const globalInput = ws.locator('.bk-ws-global-cues');
        const saveBtn = ws.locator('.bk-ws-global-cues-save');
        const clearBtn = ws.locator('.bk-ws-global-cues-clear');
        const status = ws.locator('.bk-ws-global-cues-status');

        await expect(details).toBeVisible({ timeout: 15000 });
        await expect(globalCard).toBeVisible({ timeout: 15000 });

        // Reject >400 chars explicitly without silent clipping!
        await globalInput.fill('z'.repeat(405));
        await expect(globalInput).toHaveValue('z'.repeat(405));
        await expect(saveBtn).toBeDisabled();
        await expect(status).toContainText('400 characters or fewer');

        // Save valid global extra art cues + enter Beau-specific extra art cue
        const globalCue = 'fully clothed, painterly gouache, warm brass rim light';
        const beauCue = 'monocle and pressed black waistcoat';
        await globalInput.fill(globalCue);
        await expect(saveBtn).toBeEnabled();
        await press(page, saveBtn, phone);
        await expect(status).toContainText(/Saved global extra art cues/i);
        await details.fill(beauCue);
        await globalCard.scrollIntoViewIfNeeded();
        await settleCssTransitions(page);
        await page.screenshot({ path: shotPath(`proof-workshop-global-cues-after-${device}.png`) });

        // Verify Direct preview for Beau includes BOTH cues once!
        const directBeau = await page.evaluate(async localCue => {
            const { token } = await (await fetch('/csrf-token')).json();
            const res = await fetch('/api/boxes-and-kitties/workshop/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
                body: JSON.stringify({
                    campaignId: null,
                    target: { kind: 'gm', owner: 'beau', name: 'Beau' },
                    expressions: ['neutral'],
                    details: localCue,
                    mode: 'direct',
                    chromaKey: 'magenta',
                }),
            });
            return { status: res.status, json: await res.json() };
        }, beauCue);
        expect(directBeau.status).toBe(200);
        const beauPrompt = directBeau.json.faces[0].prompt;
        expect(beauPrompt).toContain(beauCue);
        expect(beauPrompt).toContain(globalCue);
        expect(beauPrompt.split(globalCue).length - 1).toBe(1);
        expect(directBeau.json.faces[0].negative).toContain('nsfw');

        // Switch to Bella -> per-character Extra art cues is EMPTY, Global extra art cues stays persisted!
        await press(page, ws.locator('.bk-ws-back'), phone);
        await press(page, ws.locator('.bk-ws-row, .bk-ws-card, button, a', { hasText: /Bella/i }).first(), phone);
        await expect(ws.locator('.bk-ws-details')).toHaveValue('');
        await expect(ws.locator('.bk-ws-global-cues')).toHaveValue(globalCue);

        // Full reload -> Global extra art cues persists!
        const wsReload = await reloadToWorkshop(page, phone);
        await press(page, wsReload.locator('.bk-ws-row, .bk-ws-card, button, a', { hasText: /Bella/i }).first(), phone);
        await expect(wsReload.locator('.bk-ws-global-cues')).toHaveValue(globalCue);

        // Clearing Global extra art cues leaves per-character cue intact on next draw.
        await press(page, wsReload.locator('.bk-ws-global-cues-clear'), phone);
        await expect(wsReload.locator('.bk-ws-global-cues')).toHaveValue('');
        await expect(wsReload.locator('.bk-ws-global-cues-status')).toContainText(/Cleared global extra art cues/i);

        const afterClear = await page.evaluate(async () => {
            const { token } = await (await fetch('/csrf-token')).json();
            const res = await fetch('/api/boxes-and-kitties/workshop/preview', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
                body: JSON.stringify({
                    campaignId: null,
                    target: { kind: 'gm', owner: 'bella', name: 'Bella' },
                    expressions: ['neutral'],
                    details: 'crimson silk cravat',
                    mode: 'direct',
                    chromaKey: 'magenta',
                }),
            });
            return { status: res.status, json: await res.json() };
        });
        expect(afterClear.status).toBe(200);
        expect(afterClear.json.faces[0].prompt).toContain('crimson silk cravat');
        expect(afterClear.json.faces[0].prompt).not.toContain(globalCue);

        await page.context().close();
    });
}
