/* global document, getComputedStyle, innerHeight, innerWidth, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { beginCampaign, openAccount, openMode, ROOT, screenshot, SCREENS, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

// Mood marks on the real table: the table loads the lazy module by itself, and a mark drawn by that
// module lands beside the speaking figure, inside the stage, without catching taps.
const VIDEOS = process.env.NECONYAN_BK_EMOTE_VIDEOS || '';

async function fire(page, expression, clock) {
    return page.evaluate(async ({ expression, clock }) => {
        const mod = await import('/scripts/boxes-and-kitties/components/emote.js');
        const root = document.getElementById('bk-root');
        const slot = [...root.querySelectorAll('.bk-stage .bk-actor-slot')].find(node => !node.hidden && node.getClientRects().length);
        if (!slot) return null;
        window.__bkEmoteClock = clock;
        window.__bkEmotes ??= mod.createStageEmotes(root, { now: () => window.__bkEmoteClock });
        const actor = { actorId: 'probe', expression: 'neutral', portraitUrl: 'probe.png' };
        const snap = cue => ({ campaignId: 'probe', cueKey: cue, primarySlot: slot, primaryActor: actor });
        slot.dataset.bkFocus = 'speaking';
        window.__bkEmotes.update({ ...snap(`calm-${clock}`) });
        window.__bkEmotes.update({ ...snap(`mood-${clock}`), primaryActor: { ...actor, expression } });
        const mark = root.querySelector('.bk-emote');
        if (!mark) return { shown: false };
        const box = mark.getBoundingClientRect();
        const stage = root.querySelector('.bk-stage').getBoundingClientRect();
        const figure = slot.getBoundingClientRect();
        const style = getComputedStyle(mark);
        return {
            shown: true,
            mood: mark.dataset.bkMood,
            hidden: mark.getAttribute('aria-hidden'),
            pointer: style.pointerEvents,
            animation: style.animationName,
            box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: mark.offsetWidth },
            stage: { left: stage.left, top: stage.top, right: stage.right, bottom: stage.bottom },
            figure: { left: figure.left, top: figure.top, right: figure.right, bottom: figure.bottom },
            viewport: { width: innerWidth, height: innerHeight },
        };
    }, { expression, clock });
}

for (const phone of [true, false]) {
    const label = phone ? 'phone' : 'desktop';
    test(`${label}: mood marks pop up beside the speaker and stay out of the way`, async ({ app }, info) => {
        test.setTimeout(180000);
        const size = phone ? { width: 393, height: 852 } : { width: 1280, height: 900 };
        const { page } = await openAccount(app, {
            phone,
            contextOptions: { reducedMotion: 'no-preference', ...(VIDEOS ? { recordVideo: { dir: VIDEOS, size } } : {}) },
        });
        const errors = [];
        const loaded = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => loaded.push(request.url()));
        await openMode(page);
        await beginCampaign(page, { phone });
        await waitForChoices(page);
        await expect.poll(() => loaded.some(url => url.includes('/components/emote.js')),
            { message: 'the table loads the mood marks module lazily' }).toBe(true);
        await expect(page.locator(`${ROOT} .bk-emote`)).toHaveCount(0);
        await screenshot(page, info, `bk-emote-${label}-before`);

        const marks = [['pleased', 'bloom'], ['mourning', 'rain'], ['shocked', 'burst'], ['worried', 'sweat']];
        let clock = 100000;
        for (const [expression, mood] of marks) {
            const at = await fire(page, expression, clock);
            expect(at, 'a visible figure is on the stage').not.toBeNull();
            expect(at.shown, `${expression} shows a mark`).toBe(true);
            expect(at.mood).toBe(mood);
            expect(at.hidden).toBe('true');
            expect(at.pointer).toBe('none');
            expect(at.animation).not.toBe('none');
            expect(at.box.width).toBeGreaterThanOrEqual(24);
            expect(at.box.left).toBeGreaterThanOrEqual(at.stage.left - 1);
            expect(at.box.right).toBeLessThanOrEqual(Math.min(at.stage.right, at.viewport.width) + 1);
            expect(at.box.top).toBeGreaterThanOrEqual(at.stage.top - 1);
            expect(at.box.bottom).toBeLessThanOrEqual(at.stage.bottom + 1);
            expect(at.box.right, 'beside the figure, not across the stage').toBeGreaterThan(at.figure.left - 8);
            expect(at.box.left).toBeLessThan(at.figure.right + 8);
            await page.waitForTimeout(500);
            await screenshot(page, info, `bk-emote-${label}-${mood}`);
            await page.waitForTimeout(2300);
            await expect(page.locator(`${ROOT} .bk-emote`), 'the mark clears itself').toHaveCount(0);
            clock += 10000;
        }

        // Within the cooldown a second mood change stays quiet.
        await fire(page, 'pleased', clock);
        const quiet = await fire(page, 'mourning', clock + 2000);
        expect(quiet.shown, 'a second mark inside the cooldown stays hidden').toBe(false);

        await page.emulateMedia({ reducedMotion: 'reduce' });
        const still = await fire(page, 'shocked', clock + 20000);
        expect(still.shown).toBe(true);
        expect(still.animation, 'reduced motion shows the mark without moving it').toBe('none');
        expect(errors).toEqual([]);

        if (VIDEOS) {
            const video = page.video();
            await page.context().close();
            fs.mkdirSync(VIDEOS, { recursive: true });
            await video.saveAs(path.join(VIDEOS, `bk-emote-${label}.webm`));
        }
        expect(SCREENS || info.outputDir).toBeTruthy();
    });
}
