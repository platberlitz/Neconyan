/* global document, window, getComputedStyle */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    findEncounter,
    openAccount,
    openMode,
    press,
} from './boxes-and-kitties-e2e-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';
import { PRESET_CAST } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';

const SCREEN_DIR = process.env.BK_PERSONA_SCREENS_DIR || '/tmp/opencode/bk-persona-visibility-screens';
const CAPTURE_BEFORE = process.env.BK_CAPTURE_BEFORE === '1';
const BEFORE_EFFECTS_CSS_PATH = '/tmp/opencode/bk-before-head/public/css/neconyan-boxes-and-kitties-effects.css';
const BEFORE_EFFECTS_CSS = CAPTURE_BEFORE && fs.existsSync(BEFORE_EFFECTS_CSS_PATH)
    ? fs.readFileSync(BEFORE_EFFECTS_CSS_PATH, 'utf8')
    : '';
fs.mkdirSync(SCREEN_DIR, { recursive: true });

const LAYOUTS_TO_CHECK = [
    'pantheon-plaque',
    'phantom-stage',
    'standing-stage',
    'classic-adv',
    'cinema-dock',
    'casebook-column',
    'tactical-minimal',
    'storybook-folio',
    'nvl-overlay',
];

// Share of the image height taken by the head: the bundled GMs, and the test Persona (hair 135 to chin 214 of 480).
const GM_HEAD_SHARE = { 'gm-beau': 0.141, 'gm-bella': 0.143, 'gm-mecha-kris': 0.323 };
// The drawn head is 79px tall; the server trims the padding but keeps the pixel scale.
const PERSONA_HEAD_PX = 79;

async function uploadPaddedPersonaSprite(page, campaignId) {
    return page.evaluate(async ({ id }) => {
        // 320x480 (2:3) canvas with realistic 30% transparent top headroom + 10% bottom padding
        // so we also verify server-side excess-padding trim makes Persona match Beau/Bella scale!
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 480;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            // Slimmer 2:3 torso/shoulders from y=224..432, x=98..222
            ctx.fillStyle = '#2d4659';
            ctx.beginPath();
            ctx.roundRect?.(98, 224, 124, 208, 34);
            ctx.fill();
            // Shirt/collar
            ctx.fillStyle = '#f1e7d8';
            ctx.fillRect(142, 224, 36, 56);
            // Scarf / accent
            ctx.fillStyle = '#d97736';
            ctx.fillRect(118, 218, 84, 20);
            // Neck
            ctx.fillStyle = '#e8ba90';
            ctx.fillRect(148, 204, 24, 20);
            // Head from y=144..214
            ctx.fillStyle = '#f2c9a0';
            ctx.beginPath();
            ctx.arc(160, 180, 34, 0, Math.PI * 2);
            ctx.fill();
            // Hair cap
            ctx.fillStyle = '#241a2e';
            ctx.beginPath();
            ctx.arc(160, 171, 36, Math.PI, Math.PI * 2);
            ctx.fill();
            // Eyes & smile
            ctx.fillStyle = '#1b1d26';
            ctx.beginPath();
            ctx.arc(148, 182, 3.8, 0, Math.PI * 2);
            ctx.arc(172, 182, 3.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#6b3e2e';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(160, 191, 8, 0.15 * Math.PI, 0.85 * Math.PI);
            ctx.stroke();
        }
        const dataUrl = canvas.toDataURL('image/png');
        const csrfRes = await fetch('/csrf-token');
        const { token } = await csrfRes.json();
        const res = await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/assets/upload`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': token,
            },
            body: JSON.stringify({
                kind: 'sprite',
                slot: 'pc:neutral',
                label: 'Rowan Bell (neutral)',
                mime: 'image/png',
                data: dataUrl,
                cutout: false,
            }),
        });
        return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
    }, { id: campaignId });
}

async function applyPresetViaApi(page, campaignId, presetId) {
    await page.evaluate(async ({ id, preset }) => {
        const { applyLook } = await import('/scripts/boxes-and-kitties/look-css.js');
        const { presetValues } = await import('/scripts/boxes-and-kitties/shared/ui-schema.js');
        const root = document.querySelector('#bk-root');
        const values = presetValues(preset);
        applyLook(root, values, preset);
        const tv = root?.querySelector('.bk-table-view');
        if (tv) tv.dataset.bkLayout = preset;
        const csrfRes = await fetch('/csrf-token');
        const { token } = await csrfRes.json();
        await fetch(`/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/look`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': token,
            },
            body: JSON.stringify({ scope: 'campaign', ui: { preset, presets: { desktop: preset, phone: preset }, overrides: {}, deviceOverrides: {} } }),
        }).catch(() => null);
    }, { id: campaignId, preset: presetId });
    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
}

async function measureStageGeometry(page) {
    return page.evaluate(() => {
        const root = document.querySelector('#bk-root');
        const stageActors = root?.querySelector('.bk-stage-actors');
        const primarySlot = root?.querySelector('.bk-actor-primary');
        const secondarySlot = root?.querySelector('.bk-actor-secondary');
        const primaryImg = primarySlot?.querySelector('img.bk-actor-sprite');
        const secondaryImg = secondarySlot?.querySelector('img.bk-actor-sprite');
        const manuscript = root?.querySelector('.bk-manuscript');
        const bubble = root?.querySelector('.bk-page[data-bk-active="true"] .bk-bubble, .bk-bubble');

        const paintedContainBox = (img) => {
            if (!img) return null;
            const r = img.getBoundingClientRect();
            const nw = img.naturalWidth || 0;
            const nh = img.naturalHeight || 0;
            if (!nw || !nh || !r.width || !r.height) {
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, nw, nh, figure: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height } };
            }
            const scale = Math.min(r.width / nw, r.height / nh);
            const w = nw * scale;
            const h = nh * scale;
            const left = r.left + (r.width - w) / 2;
            const top = r.bottom - h;
            // The stage scales each sprite by its opaque figure, so measure the figure, not the transparent margin.
            let o = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
            try {
                const cw = 64;
                const ch = 96;
                const canvas = document.createElement('canvas');
                canvas.width = cw;
                canvas.height = ch;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0, cw, ch);
                const data = ctx.getImageData(0, 0, cw, ch).data;
                let minX = cw; let minY = ch; let maxX = -1; let maxY = -1;
                for (let y = 0; y < ch; y++) {
                    for (let x = 0; x < cw; x++) {
                        if (data[(y * cw + x) * 4 + 3] > 20) {
                            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
                            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
                        }
                    }
                }
                if (maxX >= 0) o = { minX: minX / cw, minY: minY / ch, maxX: (maxX + 1) / cw, maxY: (maxY + 1) / ch };
            } catch {
                /* cross-origin art keeps the whole box */
            }
            const figure = { left: left + o.minX * w, right: left + o.maxX * w, top: top + o.minY * h, bottom: top + o.maxY * h };
            figure.height = figure.bottom - figure.top;
            return { left, top, right: left + w, bottom: r.bottom, width: w, height: h, cx: left + w / 2, cy: top + h / 2, nw, nh, figure };
        };

        const slotInfo = (slot, img) => {
            if (!slot || slot.hidden || !img) return null;
            const cs = getComputedStyle(slot);
            const box = paintedContainBox(img);
            return {
                role: slot.dataset.bkRole || '',
                kind: slot.dataset.bkKind || '',
                persona: slot.dataset.bkPersonaActor === 'true',
                focus: slot.dataset.bkFocus || '',
                spriteFilter: getComputedStyle(img).filter || '',
                fit: [slot.dataset.bkFit, slot.dataset.bkCutout, ...['x', 'y', 'w'].map(k => slot.style.getPropertyValue(`--bk-${k}`))].join(' '),
                src: img.getAttribute('src') || '',
                opacity: Number.parseFloat(cs.opacity || '1'),
                filter: cs.filter || '',
                visible: slot.getClientRects().length > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
                box,
            };
        };

        const pInfo = slotInfo(primarySlot, primaryImg);
        const sInfo = slotInfo(secondarySlot, secondaryImg);
        const pc = pInfo?.persona ? pInfo : (sInfo?.persona ? sInfo : null);
        const gm = pInfo && !pInfo.persona ? pInfo : (sInfo && !sInfo.persona ? sInfo : null);
        const mRect = manuscript?.getBoundingClientRect();
        const stageRect = root?.querySelector('.bk-stage')?.getBoundingClientRect();
        const bRect = bubble?.getBoundingClientRect();
        return {
            layout: root?.dataset.bkLayout || '',
            duo: stageActors?.dataset.bkDuo || '',
            personaVisibleAttr: root?.querySelector('.bk-stage')?.dataset.bkPersonaVisible || '',
            gm,
            pc,
            manuscriptTop: mRect?.top ?? null,
            stageTop: stageRect?.top ?? null,
            manuscriptLeft: mRect?.left ?? null,
            bubbleTop: bRect?.top ?? null,
            rootScrollH: root?.scrollHeight || 0,
            rootClientH: root?.clientHeight || 0,
            docScrollW: document.documentElement.scrollWidth,
            docClientW: document.documentElement.clientWidth,
            viewportW: window.innerWidth,
            viewportH: window.innerHeight,
        };
    });
}

async function verifyAllLayouts(page, { phone, tag, captureLayouts = [] }) {
    let activeCampaignId = '';
    await page.route('**/api/boxes-and-kitties/campaigns/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const match = /^\/api\/boxes-and-kitties\/campaigns\/([^/]+)$/.exec(url.pathname);
        if (req.method() === 'GET' && match) {
            activeCampaignId = decodeURIComponent(match[1]);
        }
        await route.continue();
    });

    await beginCampaign(page, { phone, name: 'Rowan Bell', length: 'short' });
    await expect.poll(() => activeCampaignId, { timeout: 15000 }).not.toBe('');

    // Upload a Persona sprite with excess top/bottom transparent padding.
    const uploaded = await uploadPaddedPersonaSprite(page, activeCampaignId);
    expect(uploaded.ok, `persona sprite upload (${uploaded.status})`).toBe(true);

    // Reload table by opening Menu -> Asset Studio -> Back so the uploaded Persona sprite loads into the live view.
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu-persona-sprite`), phone);
    await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 15000 });
    await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });

    // Wait for both GM and Persona sprites to decode.
    await expect.poll(() => page.evaluate(() => {
        const pcImg = document.querySelector('#bk-root .bk-actor-slot[data-bk-persona-actor="true"] img.bk-actor-sprite');
        const gmImg = document.querySelector('#bk-root .bk-actor-slot:not([data-bk-persona-actor="true"]) img.bk-actor-sprite');
        return Boolean(pcImg && pcImg.complete && pcImg.naturalWidth > 0 && gmImg && gmImg.complete && gmImg.naturalWidth > 0);
    }), { timeout: 15000 }).toBe(true);

    for (const preset of LAYOUTS_TO_CHECK) {
        await applyPresetViaApi(page, activeCampaignId, preset);
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset, { timeout: 5000 });
        await page.evaluate(() => document.fonts?.ready);
        // Let the stage refit and the speaker focus transition settle before measuring.
        await page.waitForTimeout(400);

        const g = await measureStageGeometry(page);
        const cast = PRESET_CAST[preset][phone ? 'phone' : 'desktop'];
        const shown = [g.pc, g.gm].filter(actor => actor?.visible);
        expect(g.pc, `${tag} ${preset}: Persona slot present`).toBeTruthy();
        expect(g.gm, `${tag} ${preset}: GM slot present`).toBeTruthy();
        expect(g.pc.box.nw, `${tag} ${preset}: Persona naturalWidth > 0`).toBeGreaterThan(0);
        if (cast === 'duo') {
            // Duo layouts keep both figures on stage with matching head sizes.
            expect(g.duo, `${tag} ${preset}: duo active`).toBe('true');
            expect(g.pc.visible, `${tag} ${preset}: Persona visible`).toBe(true);
            expect(g.gm.visible, `${tag} ${preset}: GM visible`).toBe(true);
            const gmShare = Object.entries(GM_HEAD_SHARE).find(([key]) => g.gm.src.includes(key))?.[1];
            if (gmShare) {
                const parity = (g.pc.box.height / g.pc.box.nh * PERSONA_HEAD_PX) / (g.gm.box.height * gmShare);
                expect(parity, `${tag} ${preset}: Persona/GM head parity fit [${g.pc.fit}] [${g.gm.fit}]`).toBeGreaterThanOrEqual(0.85);
                expect(parity, `${tag} ${preset}: Persona/GM head parity fit [${g.pc.fit}] [${g.gm.fit}]`).toBeLessThanOrEqual(1.2);
            }
            const minSep = Math.min(g.gm.box.figure.right - g.gm.box.figure.left, g.pc.box.figure.right - g.pc.box.figure.left) * 0.45;
            const actualSep = Math.abs((g.pc.box.figure.left + g.pc.box.figure.right) / 2 - (g.gm.box.figure.left + g.gm.box.figure.right) / 2);
            expect(actualSep, `${tag} ${preset}: figures stand apart (${Math.round(actualSep)}px vs ${Math.round(minSep)}px)`).toBeGreaterThanOrEqual(minSep);
        } else {
            // Solo and rail layouts show one figure: during ordinary narration, a pictured Persona takes the solo spot.
            expect(shown.length, `${tag} ${preset}: one figure on a ${cast} stage`).toBe(1);
            expect(g.pc.visible, `${tag} ${preset}: Persona visible on solo narration`).toBe(true);
            expect(g.gm.visible, `${tag} ${preset}: GM hidden on solo narration`).toBe(false);
        }

        for (const actor of shown) {
            const who = actor.persona ? 'Persona' : 'GM';
            expect(actor.opacity, `${tag} ${preset}: ${who} stays solid (${actor.focus})`).toBe(1);
            if (actor.focus === 'speaking') expect(actor.spriteFilter, `${tag} ${preset}: speaker in full colour`).not.toContain('grayscale');
            if (actor.focus === 'listening') expect(actor.spriteFilter, `${tag} ${preset}: listener greyed out`).toContain('grayscale');
            expect(actor.fit, `${tag} ${preset}: ${who} placed by head`).toMatch(/^head /);
            if (g.stageTop !== null && !(phone && preset === 'nvl-overlay')) {
                expect(actor.box.figure.top, `${tag} ${preset}: ${who} head inside the stage`).toBeGreaterThanOrEqual(g.stageTop - 2);
            }
        }

        // The face of every visible figure sits clear of the dialogue box or beside the column.
        const dockTop = g.bubbleTop ?? g.manuscriptTop ?? g.viewportH;
        const sideBySideManuscript = !phone && ['casebook-column', 'pantheon-plaque', 'phantom-stage'].includes(preset) && g.manuscriptLeft !== null;
        for (const actor of shown) {
            const headBottom = actor.box.figure.top + (actor.persona ? actor.box.height / actor.box.nh * PERSONA_HEAD_PX : actor.box.height * 0.33);
            if (sideBySideManuscript) {
                expect(g.manuscriptLeft, `${tag} ${preset}: column clear of the figure fit [${actor.fit}]`).toBeGreaterThanOrEqual(actor.box.figure.left);
            } else if (preset !== 'nvl-overlay' && actor.persona) {
                expect(headBottom, `${tag} ${preset}: Persona face above the dialogue (${Math.round(headBottom)} vs ${Math.round(dockTop)}) fit [${actor.fit}]`).toBeLessThanOrEqual(dockTop + 4);
            }
        }

        // Zero horizontal overflow everywhere, and zero vertical scroll on phone presets.
        expect(g.docScrollW, `${tag} ${preset}: no horizontal overflow`).toBeLessThanOrEqual(g.docClientW + 2);
        if (phone) {
            expect(g.rootScrollH, `${tag} ${preset}: phone one-screen fit`).toBeLessThanOrEqual(g.rootClientH + 4);
        }

        if (captureLayouts.includes(preset)) {
            if (BEFORE_EFFECTS_CSS) {
                await page.evaluate((oldCss) => {
                    const liveLink = document.querySelector('link[href*="neconyan-boxes-and-kitties-effects.css"]');
                    if (liveLink) liveLink.disabled = true;
                    const s = document.createElement('style');
                    s.id = 'bk-before-effects-snapshot';
                    s.textContent = oldCss;
                    document.head.append(s);
                }, BEFORE_EFFECTS_CSS);
                await page.evaluate(() => new Promise(r => window.requestAnimationFrame(() => window.requestAnimationFrame(r))));
                await page.screenshot({ path: path.join(SCREEN_DIR, `before-${tag}-${preset}.png`) });
                await page.evaluate(() => {
                    document.getElementById('bk-before-effects-snapshot')?.remove();
                    const liveLink = document.querySelector('link[href*="neconyan-boxes-and-kitties-effects.css"]');
                    if (liveLink) liveLink.disabled = false;
                });
                await page.evaluate(() => new Promise(r => window.requestAnimationFrame(() => window.requestAnimationFrame(r))));
            }
            await page.screenshot({ path: path.join(SCREEN_DIR, `after-${tag}-${preset}.png`) });
        }
    }

    // Also verify Battle view keeps Persona sprite visible without clipping.
    if (captureLayouts.includes('battle')) {
        await applyPresetViaApi(page, activeCampaignId, 'pantheon-plaque');
        const found = await findEncounter(page, phone);
        expect(found, `${tag} battle: found an encounter`).toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`).first(), phone);
        await expect(page.locator(`${ROOT} .bk-battle-plate`)).toBeVisible({ timeout: 20000 });
        await page.waitForTimeout(250);
        const battlePc = await page.evaluate(() => {
            const chip = document.querySelector('#bk-root .bk-party-strip .bk-actor-chip[data-bk-kind="pc"]');
            const img = chip?.querySelector('img.bk-actor-sprite');
            const r = img?.getBoundingClientRect();
            const cs = img ? getComputedStyle(img) : null;
            return {
                present: Boolean(chip && img),
                visible: Boolean(img && img.getClientRects().length > 0 && cs?.visibility !== 'hidden'),
                nw: img?.naturalWidth || 0,
                nh: img?.naturalHeight || 0,
                width: r?.width || 0,
                height: r?.height || 0,
                top: r?.top ?? -1,
                bottom: r?.bottom ?? 9999,
                viewportH: window.innerHeight,
            };
        });
        expect(battlePc.present, `${tag} battle: PC sprite present`).toBe(true);
        expect(battlePc.visible, `${tag} battle: PC sprite visible`).toBe(true);
        expect(battlePc.nw, `${tag} battle: PC naturalWidth > 0`).toBeGreaterThan(0);
        expect(battlePc.width, `${tag} battle: PC medallion width`).toBeGreaterThanOrEqual(phone ? 28 : 52);
        expect(battlePc.top, `${tag} battle: PC sprite inside viewport top`).toBeGreaterThanOrEqual(0);
        expect(battlePc.bottom, `${tag} battle: PC sprite inside viewport bottom`).toBeLessThanOrEqual(battlePc.viewportH);
        if (BEFORE_EFFECTS_CSS) {
            await page.evaluate((oldCss) => {
                const liveLink = document.querySelector('link[href*="neconyan-boxes-and-kitties-effects.css"]');
                if (liveLink) liveLink.disabled = true;
                const s = document.createElement('style');
                s.id = 'bk-before-effects-snapshot';
                s.textContent = oldCss;
                document.head.append(s);
            }, BEFORE_EFFECTS_CSS);
            await page.evaluate(() => new Promise(r => window.requestAnimationFrame(() => window.requestAnimationFrame(r))));
            await page.screenshot({ path: path.join(SCREEN_DIR, `before-${tag}-battle.png`) });
            await page.evaluate(() => {
                document.getElementById('bk-before-effects-snapshot')?.remove();
                const liveLink = document.querySelector('link[href*="neconyan-boxes-and-kitties-effects.css"]');
                if (liveLink) liveLink.disabled = false;
            });
            await page.evaluate(() => new Promise(r => window.requestAnimationFrame(() => window.requestAnimationFrame(r))));
        }
        await page.screenshot({ path: path.join(SCREEN_DIR, `after-${tag}-battle.png`) });
    }
}

test.describe('Boxes & Kitties Persona Sprite Visibility across all 9 UI layouts + Battle', () => {
    test('phone Chromium (393x852): Persona sprite clearly visible across all 9 layouts and Battle', async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: true });
        await openMode(page);
        await verifyAllLayouts(page, {
            phone: true,
            tag: 'phone-393x852',
            captureLayouts: ['pantheon-plaque', 'phantom-stage', 'standing-stage', 'cinema-dock', 'casebook-column', 'battle'],
        });
    });

    test('desktop Chromium (1280x900): Persona sprite clearly visible across all 9 layouts', async ({ app }) => {
        test.setTimeout(240000);
        const { page } = await openAccount(app, { phone: false });
        await openMode(page);
        await verifyAllLayouts(page, {
            phone: false,
            tag: 'desktop-1280x900',
            captureLayouts: ['pantheon-plaque', 'phantom-stage'],
        });
    });

    test('phone real Linux WebKit (393x852 + iOS emulation): Persona sprite clearly visible across all 9 layouts', async ({ app }) => {
        test.setTimeout(240000);
        await app.account({
            phone: true,
            seedConversation: false,
            activeConnection: false,
            configureSettings: saved => {
                saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
            },
        });
        const wkBrowser = await webkit.launch({ headless: true });
        try {
            const context = await wkBrowser.newContext({
                ...IPHONE_SAFARI_CONTEXT,
                baseURL: app.url,
                viewport: { width: 393, height: 852 },
                serviceWorkers: 'block',
                reducedMotion: 'reduce',
            });
            const csrf = await (await context.request.get('/csrf-token', { headers: { Connection: 'close' } })).json();
            await context.request.post('/api/users/login', {
                headers: { 'X-CSRF-Token': csrf.token, Connection: 'close' },
                data: { handle: 'default-user', password: '' },
            });
            await installIPhoneSafari(context, { standalone: false });
            const page = await context.newPage();
            await page.route('**/api/server-admin/status', route => route.fulfill({ json: { repository: { isRepo: false } } }));
            await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.durableFixtureAppReady = true; }, { once: true }));
            await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
            await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
            const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
            if (await skip.isVisible().catch(() => false)) {
                await skip.click();
                await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
            }
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; } * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
            await applyIOSOnlyCss(page);
            await openMode(page);
            await verifyAllLayouts(page, {
                phone: true,
                tag: 'phone-webkit',
                captureLayouts: ['pantheon-plaque'],
            });
        } finally {
            await wkBrowser.close();
        }
    });
});
