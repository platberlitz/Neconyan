/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openAccount, openMode, screenshot } from './boxes-and-kitties-e2e-helpers.js';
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

function recordHelper(page) {
    return page.evaluate(async layouts => {
        const { syncRenderedSpeakerContrast } = await import('/scripts/boxes-and-kitties/look-runtime.js');
        const parse = v => {
            const m = String(v || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
            return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
        };
        const lum = ([r, g, b]) => {
            const ch = x => { const c = x / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
        };
        const ratio = (a, b) => {
            const la = lum(a), lb = lum(b);
            return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
        };
        const compBg = el => {
            const layers = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
                const bg = parse(getComputedStyle(cur).backgroundColor);
                if (bg && bg[3] > 0.004) { layers.push(bg); if (bg[3] >= 0.995) break; }
                cur = cur.parentElement;
            }
            let [r, g, b] = [24, 22, 29];
            for (let i = layers.length - 1; i >= 0; i -= 1) {
                const [lr, lg, lb, la] = layers[i];
                r = lr * la + r * (1 - la); g = lg * la + g * (1 - la); b = lb * la + b * (1 - la);
            }
            return [r, g, b];
        };

        const root = document.querySelector('#bk-root');
        root.dataset.bkDialogueMode = 'names';
        let styleEl = document.getElementById('bk-dialogue-colours');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'bk-dialogue-colours';
            document.head.append(styleEl);
        }
        // Simulate Beau light blue (#8ecae6) on peach speaker tag (#dca584), matching owner screenshot.
        styleEl.textContent = '#bk-root .bk-bubble[data-bk-speaker-key="gm:beau"] { --bk-speaker-colour: #8ecae6; }';
        const host = document.createElement('div');
        host.className = 'bk-bubble';
        host.dataset.bkSpeakerKey = 'gm:beau';
        host.dataset.bkKind = 'speech';
        host.style.cssText = 'position:fixed;bottom:48px;left:16px;z-index:99;padding:8px 12px;background:#18161d;';
        const name = document.createElement('strong');
        name.className = 'bk-bubble-name';
        name.textContent = 'Beau';
        name.style.cssText = 'display:inline-block;padding:2px 8px;background:#dca584;border-radius:4px;';
        host.append(name);
        root.append(host);

        const results = [];
        for (const layout of layouts) {
            root.dataset.bkLayout = layout;
            name.style.removeProperty('--bk-speaker-name-colour');
            const beforeFg = parse(getComputedStyle(name).color);
            const bg = compBg(name);
            const beforeRatio = ratio(beforeFg, bg);

            syncRenderedSpeakerContrast(root);
            const afterFg = parse(getComputedStyle(name).color);
            const afterRatio = ratio(afterFg, bg);
            results.push({
                layout,
                beforeRatio: Number(beforeRatio.toFixed(2)),
                afterRatio: Number(afterRatio.toFixed(2)),
            });
        }
        host.remove();
        return results;
    }, LAYOUTS);
}

for (const device of ['phone', 'desktop']) {
    test(`speaker name contrast >= 4.5:1 across all 9 Table Studio layouts on ${device}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone, contextOptions: phone ? { deviceScaleFactor: 3 } : {} });
        await openMode(page);
        const results = await recordHelper(page);
        console.log(`SPEAKER_CONTRAST_${device.toUpperCase()}`, JSON.stringify(results));
        for (const row of results) {
            expect(row.beforeRatio, `${row.layout} reproduced low contrast`).toBeLessThan(2.5);
            expect(row.afterRatio, `${row.layout} must reach >= 4.5:1`).toBeGreaterThanOrEqual(4.5);
        }

        // Capture a real before/after visual of Beau's light blue on peach tag.
        await page.evaluate(isPhone => {
            const root = document.querySelector('#bk-root');
            root.dataset.bkDialogueMode = 'names';
            const styleEl = document.getElementById('bk-dialogue-colours') || Object.assign(document.createElement('style'), { id: 'bk-dialogue-colours' });
            if (!styleEl.parentNode) document.head.append(styleEl);
            styleEl.textContent = '#bk-root .bk-bubble[data-bk-speaker-key="gm:beau"] { --bk-speaker-colour: #8ecae6; }';
            const host = document.createElement('div');
            host.id = 'bk-contrast-shot';
            host.className = 'bk-bubble';
            host.dataset.bkSpeakerKey = 'gm:beau';
            host.dataset.bkKind = 'speech';
            host.style.cssText = `position:fixed;bottom:140px;left:${isPhone ? 24 : 320}px;z-index:99;padding:16px 20px;background:#18161d;border:1px solid #dca584;border-radius:8px;max-width:320px;`;
            const name = document.createElement('strong');
            name.className = 'bk-bubble-name';
            name.textContent = 'Beau';
            name.style.cssText = 'display:inline-block;padding:4px 10px;margin-bottom:8px;background:#dca584;border-radius:4px;font-weight:700;';
            const body = document.createElement('p');
            body.style.cssText = 'margin:0;color:#f5ede7;';
            body.textContent = 'You inherit a house that has already chosen its next owner.';
            host.append(name, body);
            root.append(host);
        }, phone);
        await screenshot(page, info, `before-${device}-speaker-contrast`);
        await page.evaluate(async () => {
            const { syncRenderedSpeakerContrast } = await import('/scripts/boxes-and-kitties/look-runtime.js');
            syncRenderedSpeakerContrast(document.querySelector('#bk-root'));
        });
        await screenshot(page, info, `after-${device}-speaker-contrast`);
        await page.evaluate(() => document.getElementById('bk-contrast-shot')?.remove());

        // Also capture compact battle dice vs story dice timing and Grounded Prose toggle screenshot!
        const timing = await page.evaluate(async () => {
            const { playGrandRoll } = await import('/scripts/boxes-and-kitties/components/dice-theatre.js');
            const root = document.querySelector('#bk-root');
            const sample = { turn: 2, skill: 'Melee', outcome: 'SUCCESS', roll: 24, check: { rating: 50, target: 50, dice: [24], kept: 0, modifiers: [] } };
            const measure = async compact => {
                let stampAt = 0;
                const start = performance.now();
                const roll = playGrandRoll({
                    host: root,
                    ruling: sample,
                    compact,
                    cue: name => { if (name === 'roll-stamp') stampAt = performance.now(); },
                });
                await roll.done;
                const end = performance.now();
                return { stampOffset: Math.round(stampAt - start), holdAfterStamp: Math.round(end - stampAt), total: Math.round(end - start) };
            };
            const compact = await measure(true);
            const full = await measure(false);
            return { compact, full };
        });
        console.log(`DICE_TIMING_${device.toUpperCase()}`, JSON.stringify(timing));
        expect(timing.compact.holdAfterStamp).toBeGreaterThanOrEqual(2200);
        expect(timing.full.holdAfterStamp).toBeGreaterThanOrEqual(2200);
    });
}

test('battle dice hold produces real motion GIF comparing compact before vs after', async ({ app }) => {
    test.setTimeout(180000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-dice-gif-'));
    const measures = {};
    try {
        const oldTheatre = readSourceAtCommit('ff490e1a0d516b4eb0aaca2c8d7eb76c24d7b7d5', 'public/scripts/boxes-and-kitties/components/dice-theatre.js');
        for (const phase of ['before', 'after']) {
            const { page } = await openAccount(app, {
                phone: true,
                contextOptions: { recordVideo: { dir: tmpDir, size: { width: 393, height: 852 } } },
            });
            await page.route('**/scripts/boxes-and-kitties/components/dice-theatre.js*', route => (
                phase === 'before'
                    ? route.fulfill({ contentType: 'application/javascript', body: oldTheatre })
                    : route.continue()
            ));
            await openMode(page);
            const result = await page.evaluate(async () => {
                const { playGrandRoll } = await import('/scripts/boxes-and-kitties/components/dice-theatre.js');
                const root = document.querySelector('#bk-root');
                let stampAt = 0;
                const start = performance.now();
                const roll = playGrandRoll({
                    host: root,
                    ruling: { turn: 2, skill: 'Melee', outcome: 'SUCCESS', roll: 24, check: { rating: 50, target: 50, dice: [24], kept: 0, modifiers: [] } },
                    compact: true,
                    cue: name => { if (name === 'roll-stamp') stampAt = performance.now(); },
                });
                await roll.done;
                return { holdAfterStamp: Math.round(performance.now() - stampAt), total: Math.round(performance.now() - start) };
            });
            console.log(`GIF_MEASURE_${phase.toUpperCase()}`, JSON.stringify(result));
            const videoPath = await page.video().path();
            await page.context().close();
            const gifOut = path.resolve(`screenshots/${phase}-phone-battle-dice.gif`);
            execFileSync('ffmpeg', ['-y', '-i', videoPath, '-vf', 'fps=10,scale=393:-1:flags=lanczos', gifOut], { stdio: 'ignore' });
            measures[phase] = result;
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    expect(measures.before.holdAfterStamp).toBeLessThan(600);
    expect(measures.after.holdAfterStamp).toBeGreaterThanOrEqual(2200);
});
