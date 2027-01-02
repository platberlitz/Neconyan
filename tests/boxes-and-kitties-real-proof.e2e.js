/* global document, getComputedStyle, MutationObserver, requestAnimationFrame */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToSetupStep, openAccount, openMode, press, screenshot } from './boxes-and-kitties-e2e-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { readSourceAtCommit } from './git-history-source.js';

const LAYOUTS = [
    'phantom-stage',
    'cinema-dock',
    'standing-stage',
    'casebook-column',
    'pantheon-plaque',
    'classic-vn',
    'nvl-overlay',
    'storybook-folio',
    'tactical-minimal',
];

const ACCENTS = [
    { name: 'default', value: null },
    { name: 'mint-pale', value: 'rgba(110, 231, 183, 1)' },
    { name: 'plum-dark', value: 'rgba(126, 34, 206, 1)' },
];

async function measureRealSpeakerName(page) {
    return page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const toRgba = css => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = 'rgba(0,0,0,0)';
            ctx.fillStyle = css;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
        };
        const lum = ([r, g, b]) => {
            const c = x => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
        };
        const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

        const el = document.querySelector('#bk-root .bk-bubble[data-bk-speaker-key] .bk-bubble-name');
        if (!el) return null;
        const fg = toRgba(getComputedStyle(el).color);
        const layers = [];
        let cur = el;
        let bgImage = '';
        while (cur && cur.nodeType === 1) {
            const st = getComputedStyle(cur);
            if (!bgImage && st.backgroundImage && st.backgroundImage !== 'none') bgImage = st.backgroundImage;
            const bg = toRgba(st.backgroundColor);
            if (bg[3] > 0.004) { layers.push(bg); if (bg[3] >= 0.995) break; }
            cur = cur.parentElement;
        }
        const bodyTone = document.documentElement.dataset.sbSurfaceTone;
        let [r, g, b] = bodyTone === 'light' ? [255, 255, 255] : [24, 22, 29];
        for (let i = layers.length - 1; i >= 0; i -= 1) {
            const [lr, lg, lb, la] = layers[i];
            r = lr * la + r * (1 - la);
            g = lg * la + g * (1 - la);
            b = lb * la + b * (1 - la);
        }
        const bubble = el.closest('.bk-bubble');
        return {
            text: el.textContent.trim(),
            speakerKey: bubble?.dataset.bkSpeakerKey || '',
            speakerVar: bubble ? getComputedStyle(bubble).getPropertyValue('--bk-speaker-colour').trim().toLowerCase() : '',
            layout: document.querySelector('#bk-root')?.dataset.bkLayout || '',
            fg: getComputedStyle(el).color,
            bg: `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`,
            bgImage: bgImage ? bgImage.slice(0, 120) : '',
            ratio: Number(ratio(fg, [r, g, b]).toFixed(2)),
        };
    });
}

async function setAccent(page, rgba) {
    if (!rgba) return;
    await page.evaluate(val => {
        const picker = document.querySelector('#sb-accent-primary-picker');
        if (picker) {
            picker.dispatchEvent(new CustomEvent('change', { detail: { rgba: val } }));
        } else {
            throw new Error('Missing #sb-accent-primary-picker');
        }
    }, rgba);
    await settleCssTransitions(page);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function startBlackwaterManor(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-new-game`), phone);
    await expect(page.locator(`${ROOT} .bk-setup`)).toBeVisible();
    await goToSetupStep(page, 'story', phone);
    const pick = page.locator(`${ROOT} .bk-scn-pick[data-bk-scenario='blackwater-manor']`);
    await expect(pick).toBeVisible({ timeout: 15000 });
    await press(page, pick, phone);
    await expect(pick).toHaveAttribute('aria-checked', 'true');
    await goToSetupStep(page, 'character', phone);
    await page.locator('#bk-setup-name').fill('Wren Ashdown');
    await goToSetupStep(page, 'rules', phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='tier'][data-bk-option='alley-cat']`), phone);
    await press(page, page.locator(`${ROOT} .bk-option[data-bk-group='length'][data-bk-option='short']`), phone);
    await goToSetupStep(page, 'terms', phone);
    await press(page, page.locator('#bk-setup-accept'), phone);
    const begin = page.locator(`${ROOT} .bk-begin`);
    await expect(begin).toBeEnabled();
    await press(page, begin, phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await expect(page.locator(`${ROOT} .bk-bubble[data-bk-speaker-key] .bk-bubble-name`).first()).toBeVisible({ timeout: 30000 });
}

async function saveSpeakerColourAndMode(page) {
    await page.evaluate(async () => {
        const api = (await import('/scripts/boxes-and-kitties/api.js')).createApi();
        const overview = await api.overview();
        const cid = overview?.active?.[0]?.id || overview?.campaigns?.[0]?.id || document.querySelector('#bk-root')?.dataset?.bkCampaignId;
        if (!cid) throw new Error('No active campaign found');
        const lookSnap = await api.settings();
        const curUi = lookSnap?.values?.ui || {};
        await api.putUi(lookSnap?.revision ?? 0, {
            ...curUi,
            overrides: {
                ...(curUi.overrides || {}),
                dialogue: { ...(curUi.overrides?.dialogue || {}), mode: 'names' },
            },
        });
        const cSnap = await api.call('GET', `/campaigns/${cid}/colours`);
        await api.putCampaignColours(cid, {
            revision: cSnap?.revision ?? 0,
            changes: [{ key: 'gm:beau', baseColour: '#8ecae6', locked: true }],
        });
    });
}

for (const device of ['phone', 'desktop']) {
    test(`real campaign speaker names compare true pre-fix vs current across all 9 layouts and accents on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const oldLookRuntime = readSourceAtCommit('d18e4190994243b9b98b6b5dd1beb392e0075cf1', 'public/scripts/boxes-and-kitties/look-runtime.js');
        const oldEffectsCss = readSourceAtCommit('d18e4190994243b9b98b6b5dd1beb392e0075cf1', 'public/css/neconyan-boxes-and-kitties-effects.css');
        const previousReply = app.provider.mode.reply;
        // Narration intentionally carries no speaker header; open with a real Game Master aside so
        // the active page renders Beau's saved speaker name in both pre-fix and current builds.
        app.provider.mode.reply = body => ({
            id: 'bk-real-proof-opening',
            object: 'chat.completion',
            model: body?.model,
            choices: [{
                index: 0,
                message: {
                    role: 'assistant',
                    content: '@aside: Welcome home, cousin. The house has been expecting you.\n@narrate: Rain runs down the mullioned windows of Blackwater Manor.',
                },
                finish_reason: 'stop',
            }],
        });
        let beforeAcct = null;
        let afterAcct = null;
        try {
            // BEFORE: real pre-fix code (no syncRenderedSpeakerContrast), real campaign opening, Beau saved light blue #8ecae6.
            beforeAcct = await openAccount(app, { phone, activeConnection: true, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
            await beforeAcct.page.route('**/scripts/boxes-and-kitties/look-runtime.js*', r => r.fulfill({ contentType: 'application/javascript', body: oldLookRuntime }));
            await beforeAcct.page.route('**/css/neconyan-boxes-and-kitties-effects.css*', r => r.fulfill({ contentType: 'text/css', body: oldEffectsCss }));
            await openMode(beforeAcct.page);
            await startBlackwaterManor(beforeAcct.page, phone);
            await saveSpeakerColourAndMode(beforeAcct.page);
            await beforeAcct.page.reload();
            await beforeAcct.page.waitForSelector('body.neconyan-rail-ready', { timeout: 30000 });
            await openMode(beforeAcct.page);
            const beforeContinue = beforeAcct.page.locator(`${ROOT} .bk-continue-card, ${ROOT} .bk-card, ${ROOT} button`, { hasText: 'Blackwater Manor' }).first();
            if (await beforeContinue.isVisible().catch(() => false)) await beforeContinue.click();
            await expect(beforeAcct.page.locator(`${ROOT} .bk-bubble[data-bk-speaker-key="gm:beau"] .bk-bubble-name`).first()).toBeVisible({ timeout: 25000 });
            await beforeAcct.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
            const beforeSample = await measureRealSpeakerName(beforeAcct.page);
            expect(beforeSample?.speakerKey, 'before sample is Beau (saved speaker)').toBe('gm:beau');
            expect(beforeSample?.speakerVar, 'before sample received the saved light blue').toBe('#8ecae6');
            console.log(`REAL_BEFORE_${device.toUpperCase()}`, JSON.stringify(beforeSample));
            await screenshot(beforeAcct.page, info, `real-before-${device}-speaker-contrast`);
            await beforeAcct.page.context().close();
            beforeAcct = null;

            // AFTER: current HEAD, zero manual sync calls, zero injected markup.
            afterAcct = await openAccount(app, { phone, activeConnection: true, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
            await openMode(afterAcct.page);
            await startBlackwaterManor(afterAcct.page, phone);
            await saveSpeakerColourAndMode(afterAcct.page);
            await afterAcct.page.reload();
            await afterAcct.page.waitForSelector('body.neconyan-rail-ready', { timeout: 30000 });
            await openMode(afterAcct.page);
            const afterContinue = afterAcct.page.locator(`${ROOT} .bk-continue-card, ${ROOT} .bk-card, ${ROOT} button`, { hasText: 'Blackwater Manor' }).first();
            if (await afterContinue.isVisible().catch(() => false)) await afterContinue.click();
            await expect(afterAcct.page.locator(`${ROOT} .bk-bubble[data-bk-speaker-key="gm:beau"] .bk-bubble-name`).first()).toBeVisible({ timeout: 25000 });
            await afterAcct.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
            await screenshot(afterAcct.page, info, `real-after-${device}-speaker-contrast`);

            const matrix = [];
            for (const accent of ACCENTS) {
                await setAccent(afterAcct.page, accent.value);
                for (const layout of LAYOUTS) {
                    await afterAcct.page.evaluate(l => {
                        document.querySelector('#bk-root').dataset.bkLayout = l;
                        return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                    }, layout);
                    const sample = await measureRealSpeakerName(afterAcct.page);
                    expect(sample?.speakerKey, `${accent.name} ${layout}: measured speaker is Beau`).toBe('gm:beau');
                    expect(sample?.speakerVar, `${accent.name} ${layout}: measured speaker received the saved light blue`).toBe('#8ecae6');
                    matrix.push({ accent: accent.name, layout, ratio: sample?.ratio ?? 0, fg: sample?.fg, bg: sample?.bg });
                }
            }
            console.log(`REAL_AFTER_MATRIX_${device.toUpperCase()}`, JSON.stringify(matrix));
            const worst = Math.min(...matrix.map(r => r.ratio));
            console.log(`REAL_AFTER_WORST_${device.toUpperCase()}`, worst);

            // Verify zero observer loops: watch .bk-bubble-name style mutations for 400 ms after settle.
            const loopCount = await afterAcct.page.evaluate(() => new Promise(resolve => {
                let count = 0;
                const node = document.querySelector('#bk-root .bk-bubble[data-bk-speaker-key] .bk-bubble-name');
                const obs = new MutationObserver(() => { count += 1; });
                obs.observe(node, { attributes: true });
                setTimeout(() => { obs.disconnect(); resolve(count); }, 400);
            }));
            console.log(`OBSERVER_LOOP_COUNT_${device.toUpperCase()}`, loopCount);
            expect(loopCount).toBe(0);
            expect(worst).toBeGreaterThanOrEqual(4.5);
        } finally {
            app.provider.mode.reply = previousReply;
            await beforeAcct?.page?.context().close().catch(() => {});
            await afterAcct?.page?.context().close().catch(() => {});
        }
    });
}
