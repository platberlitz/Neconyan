/* global document, getComputedStyle, requestAnimationFrame, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';
import { ROOT, beginCampaign, findEncounter, goToChoicesPage, layoutProblems, openAccount, openMode, press, screenshot, waitForChoices } from './boxes-and-kitties-e2e-helpers.js';

test.describe.configure({ mode: 'serial' });

const CAMPAIGN_GET = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+(?:\?.*)?$/;
const STREAM = /\/api\/boxes-and-kitties\/campaigns\/[^/?]+\/stream/;

// Build valid synthetic PNGs inside the browser so this suite works both with and without
// local art packs, while optionally serving real pack WebPs when capturing screenshots.
async function makeTestImages(page) {
    return page.evaluate(() => {
        function toDataUrl(w, h, draw) {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            draw(ctx, w, h);
            return c.toDataURL('image/png');
        }
        // 512x512 square Persona avatar (like Kris): full frame portrait with face in upper-middle.
        const squarePortrait = toDataUrl(256, 256, (ctx, w, h) => {
            ctx.fillStyle = '#d7c3ae';
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = '#3b2c25';
            ctx.beginPath();
            ctx.arc(w * 0.5, h * 0.42, w * 0.28, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#f2cfb6';
            ctx.beginPath();
            ctx.arc(w * 0.5, h * 0.46, w * 0.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#222';
            ctx.fillRect(w * 0.37, h * 0.42, w * 0.08, h * 0.04);
            ctx.fillRect(w * 0.55, h * 0.42, w * 0.08, h * 0.04);
            ctx.fillStyle = '#5a6b57';
            ctx.fillRect(w * 0.25, h * 0.72, w * 0.5, h * 0.28);
        });
        // 512x768 transparent creature sprite with 30% transparent top air (exact geometry of Hill Troll / wyvern-whelp).
        const lowCreature = toDataUrl(256, 384, (ctx, w, h) => {
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = '#566d3e';
            ctx.beginPath();
            ctx.ellipse(w * 0.52, h * 0.66, w * 0.42, h * 0.3, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#759150';
            ctx.beginPath();
            ctx.arc(w * 0.52, h * 0.42, w * 0.14, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#f6d34a';
            ctx.beginPath();
            ctx.arc(w * 0.48, h * 0.41, 6, 0, Math.PI * 2);
            ctx.arc(w * 0.56, h * 0.41, 6, 0, Math.PI * 2);
            ctx.fill();
        });
        // 512x768 tall standing humanoid sprite (2% top air, exact geometry of Goblin Raider).
        const standingHumanoid = toDataUrl(256, 384, (ctx, w, h) => {
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = '#4f6d3b';
            ctx.beginPath();
            ctx.arc(w * 0.5, h * 0.14, w * 0.16, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#6c4932';
            ctx.fillRect(w * 0.28, h * 0.26, w * 0.44, h * 0.72);
        });
        return { squarePortrait, lowCreature, standingHumanoid };
    });
}

function dataUrlToBuffer(dataUrl) {
    const [, b64] = String(dataUrl).split(',');
    return Buffer.from(b64 || '', 'base64');
}

async function settleFrames(page, count = 4) {
    await page.evaluate(n => new Promise(resolve => {
        let left = n;
        const step = () => {
            left -= 1;
            if (left <= 0) resolve();
            else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }), count);
}

async function measureStagedSprites(page) {
    return page.evaluate(() => {
        // Solo layouts hide the listener's slot on purpose; only staged slots must stay visible.
        const slots = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot:not([hidden])')]
            .filter(slot => slot.dataset.bkSolo !== 'drop' || getComputedStyle(slot).display !== 'none');
        return slots.map(slot => {
            const inner = slot.querySelector('.bk-actor-inner');
            const img = slot.querySelector('img.bk-actor-sprite');
            const slotStyle = getComputedStyle(slot);
            const innerStyle = inner ? getComputedStyle(inner) : null;
            const imgStyle = img ? getComputedStyle(img) : null;
            const rect = (img || slot).getBoundingClientRect();
            return {
                slot: slot.dataset.bkSlot || '',
                actorId: slot.dataset.bkActorId || '',
                persona: slot.dataset.bkPersonaActor === 'true',
                display: slotStyle.display,
                visibility: slotStyle.visibility,
                slotOpacity: Number.parseFloat(slotStyle.opacity),
                innerOpacity: innerStyle ? Number.parseFloat(innerStyle.opacity) : 1,
                imgOpacity: imgStyle ? Number.parseFloat(imgStyle.opacity) : 1,
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                naturalWidth: img?.naturalWidth || 0,
                naturalHeight: img?.naturalHeight || 0,
            };
        });
    });
}

function assertAllSpritesVisible(sprites, label, minimum = 2) {
    expect(sprites.length, `${label}: staged sprites present`).toBeGreaterThanOrEqual(minimum);
    for (const s of sprites) {
        expect(s.display, `${label} (${s.slot}): display`).not.toBe('none');
        expect(s.visibility, `${label} (${s.slot}): visibility`).not.toBe('hidden');
        expect(s.slotOpacity, `${label} (${s.slot}): slot opacity`).toBeGreaterThan(0);
        expect(s.innerOpacity, `${label} (${s.slot}): inner opacity`).toBeGreaterThan(0);
        expect(s.imgOpacity, `${label} (${s.slot}): img opacity`).toBeGreaterThan(0);
        expect(s.width, `${label} (${s.slot}): width`).toBeGreaterThan(0);
        expect(s.height, `${label} (${s.slot}): height`).toBeGreaterThan(0);
    }
}

async function runSwipeVisibilityCheck(app, info, { phone, tag }) {
    const { account, page } = await openAccount(app, { phone });
    try {
        await openMode(page);
        const imgs = await makeTestImages(page);
        const squareBuf = dataUrlToBuffer(imgs.squarePortrait);

        let campaignId = '';
        await page.route('**/api/boxes-and-kitties/campaigns/*/portrait*', route => route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: squareBuf,
        }));
        await page.route(STREAM, route => route.abort());
        await page.route(CAMPAIGN_GET, async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            if (!body?.state) return route.fulfill({ response, json: body });
            campaignId = body.id || campaignId;
            const portraitUrl = `/api/boxes-and-kitties/campaigns/${campaignId}/portrait?v=playtest1`;
            body.persona = { ...(body.persona || {}), name: 'Kris', portraitUrl };
            body.state.persona = { ...(body.state.persona || {}), name: 'Kris', portraitUrl };
            const multiBeatLines = [
                { who: 'gm', text: 'Rain needles the stone markers along the sunken moor road.' },
                { who: 'player', text: '"Stay close to the ridge. Something heavy moved in the peat."' },
                { who: 'gm', text: 'Beau tilts his head toward the hollow below the bridge.' },
            ];
            body.state.turns = [
                {
                    n: 1,
                    outcome: 'SUCCESS',
                    narration: multiBeatLines.map(l => l.text).join('\n\n'),
                    lines: multiBeatLines,
                },
            ];
            return route.fulfill({ response, json: body });
        });

        await beginCampaign(page, { phone, name: 'Kris', length: 'short' });
        await waitForChoices(page);
        await expect.poll(() => page.evaluate(() => {
            const all = [...document.querySelectorAll('#bk-root .bk-stage-actors .bk-actor-slot:not([hidden]) img.bk-actor-sprite')];
            return all.length >= 2 && all.every(img => img.complete && img.naturalWidth > 0);
        }), { timeout: 15000 }).toBe(true);

        const pageCount = await page.locator(`${ROOT} .bk-manuscript .bk-page`).count();
        expect(pageCount, `${tag}: multi-page manuscript`).toBeGreaterThanOrEqual(3);

        // Swipe/scroll forward through every beat and the choices page, checking sprites immediately at each stop.
        for (let idx = 0; idx < pageCount; idx += 1) {
            await page.evaluate(targetIndex => {
                const track = document.querySelector('#bk-root .bk-manuscript .bk-pages');
                const pages = [...document.querySelectorAll('#bk-root .bk-manuscript .bk-page')];
                const el = pages[targetIndex];
                if (track && el) {
                    // Only a swipe turns a page, so the scripted scroll moves a finger first.
                    track.dispatchEvent(new Event('touchmove'));
                    track.scrollLeft = el.offsetLeft;
                    track.dispatchEvent(new Event('scroll'));
                }
            }, idx);
            await settleFrames(page, 2);
            const sprites = await measureStagedSprites(page);
            assertAllSpritesVisible(sprites, `${tag} swipe-forward page ${idx}`, phone ? 1 : 2);
        }

        // Swipe back to the beginning and check sprites stay visible the whole way.
        for (let idx = pageCount - 1; idx >= 0; idx -= 1) {
            await page.evaluate(targetIndex => {
                const track = document.querySelector('#bk-root .bk-manuscript .bk-pages');
                const pages = [...document.querySelectorAll('#bk-root .bk-manuscript .bk-page')];
                const el = pages[targetIndex];
                if (track && el) {
                    // Only a swipe turns a page, so the scripted scroll moves a finger first.
                    track.dispatchEvent(new Event('touchmove'));
                    track.scrollLeft = el.offsetLeft;
                    track.dispatchEvent(new Event('scroll'));
                }
            }, idx);
            await settleFrames(page, 2);
            const sprites = await measureStagedSprites(page);
            assertAllSpritesVisible(sprites, `${tag} swipe-back page ${idx}`, phone ? 1 : 2);
        }

        // Move stage alignment left -> centre -> right (overlapping the message box) and confirm sprites stay visible behind it.
        for (const bias of ['left', 'centre', 'right']) {
            await page.evaluate(val => {
                const root = document.querySelector('#bk-root');
                if (root) root.dataset.bkSpriteBias = val;
            }, bias);
            await settleFrames(page, 2);
            const sprites = await measureStagedSprites(page);
            assertAllSpritesVisible(sprites, `${tag} bias=${bias}`, phone ? 1 : 2);
        }

        if (process.env.BK_SAVE_SCREENS === '1') {
            const outDir = '/tmp/opencode/bk-playtest-polish-screens';
            fs.mkdirSync(outDir, { recursive: true });
            await page.screenshot({ path: path.join(outDir, `after-swipe-visible-${tag}.png`) });
        }
        await screenshot(page, info, `swipe-visible-${tag}`);
    } finally {
        await account.context.close();
    }
}

async function runBattlePortraitsAndChoicesCheck(app, info, { phone, tag }) {
    const { account, page } = await openAccount(app, { phone });
    try {
        await openMode(page);
        const imgs = await makeTestImages(page);
        const squareBuf = dataUrlToBuffer(imgs.squarePortrait);
        const realTrollPath = '/home/ubuntu/Neconyan/data/_cache/boxes-and-kitties/art-packs/1.1.0/genre-high-fantasy/sp-hf-wyvern-whelp.webp';
        const realGoblinPath = '/home/ubuntu/Neconyan/data/_cache/boxes-and-kitties/art-packs/1.1.0/genre-high-fantasy/sp-hf-goblin-raider.webp';
        const hasRealPack = fs.existsSync(realTrollPath) && fs.existsSync(realGoblinPath);
        const trollBuf = hasRealPack ? fs.readFileSync(realTrollPath) : dataUrlToBuffer(imgs.lowCreature);
        const goblinBuf = hasRealPack ? fs.readFileSync(realGoblinPath) : dataUrlToBuffer(imgs.standingHumanoid);
        const artMime = hasRealPack ? 'image/webp' : 'image/png';

        await page.route('**/api/boxes-and-kitties/campaigns/*/portrait*', route => route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: squareBuf,
        }));
        await page.route('**/api/boxes-and-kitties/art/asset/sp-hf-wyvern-whelp*', route => route.fulfill({
            status: 200,
            contentType: artMime,
            body: trollBuf,
        }));
        await page.route('**/api/boxes-and-kitties/art/asset/sp-hf-goblin-raider*', route => route.fulfill({
            status: 200,
            contentType: artMime,
            body: goblinBuf,
        }));

        await page.route(STREAM, route => route.abort());
        await page.route(CAMPAIGN_GET, async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            const b = body?.state?.mode === 'battle' ? body.state.battle : null;
            if (!b?.actors?.length) return route.fulfill({ response, json: body });

            const cid = body.id;
            const portraitUrl = `/api/boxes-and-kitties/campaigns/${cid}/portrait?v=kris1`;
            body.persona = { ...(body.persona || {}), name: 'Kris', portraitUrl };
            body.state.persona = { ...(body.state.persona || {}), name: 'Kris', portraitUrl };

            const pc = b.actors.find(a => a.kind === 'pc') || { id: 'pc', kind: 'pc', side: 'party', name: 'Kris', hp: 20, hpMax: 20 };
            const beau = { id: 'm-beau', kind: 'member', side: 'party', gm: 'beau', name: 'Beau', role: 'support', stance: 'balanced', hp: 16, hpMax: 16 };
            const goblin1 = { id: 'e-gob-1', kind: 'foe', side: 'foe', name: 'Goblin Raider 1', hp: 10, hpMax: 10 };
            const troll = { id: 'e-troll', kind: 'foe', side: 'foe', name: 'Hill Troll', hp: 20, hpMax: 20 };

            b.actors = [
                { ...pc, name: 'Kris', downed: false, dying: null, out: null, statuses: [] },
                beau,
                goblin1,
                troll,
            ];
            b.intents = [
                { enemyId: 'e-gob-1', kind: 'attack', band: 'solid', area: false, targetId: pc.id, label: 'Slashes at Kris.' },
                { enemyId: 'e-troll', kind: 'attack', band: 'heavy', area: false, targetId: pc.id, label: 'Heavy slam at Kris.' },
            ];
            body.art = {
                ...(body.art || {}),
                actorSprites: {
                    ...(body.art?.actorSprites || {}),
                    'enemy:e-gob-1': '/api/boxes-and-kitties/art/asset/sp-hf-goblin-raider?v=1',
                    'enemy:e-troll': '/api/boxes-and-kitties/art/asset/sp-hf-wyvern-whelp?v=1',
                },
                actorFocus: {
                    ...(body.art?.actorFocus || {}),
                    'enemy:e-gob-1': { x: 50, y: 20, framing: 'standing' },
                    'enemy:e-troll': { x: 52, y: 48, framing: 'creature' },
                },
            };
            body.state.powers = {
                ...(body.state.powers || {}),
                cards: [
                    { id: 'faerie-light', name: 'Faerie Light', cost: 1, cooldown: 2 },
                    { id: 'elven-sight', name: 'Elven Sight', cost: 1, cooldown: 2 },
                ],
            };
            body.state.choices = {
                ...(body.state.choices || {}),
                offered: [
                    {
                        id: 'pwr-faerie',
                        text: 'Faerie Light on Goblin Raider 1',
                        skill: 'lore',
                        target: 74,
                        chance: 82,
                        band: 'likely',
                        risk: 'low',
                        card: {
                            type: 'power',
                            powerId: 'faerie-light',
                            targetId: 'e-gob-1',
                            harmRange: [2, 6],
                        },
                    },
                    {
                        id: 'pwr-sight',
                        text: 'Elven Sight on Hill Troll',
                        skill: 'notice',
                        target: 56,
                        chance: 64,
                        band: 'even',
                        risk: 'moderate',
                        card: {
                            type: 'power',
                            powerId: 'elven-sight',
                            targetId: 'e-troll',
                            harmRange: [2, 6],
                        },
                    },
                ],
            };
            return route.fulfill({ response, json: body });
        });

        await beginCampaign(page, { phone, name: 'Kris', length: 'short' });
        expect(await findEncounter(page, phone), 'the table offers a fight').toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), phone);
        await expect(page.locator(`${ROOT} .bk-battle-plate`)).toBeVisible({ timeout: 30000 });
        await expect(page.locator(`${ROOT} .bk-deck .bk-plaque`).first()).toBeVisible({ timeout: 30000 });

        // Wait for all battle bust sprites to decode and finish fitBattleBust.
        await expect.poll(() => page.evaluate(() => {
            const imgsEl = [...document.querySelectorAll('#bk-root .bk-medallion img.bk-actor-sprite')];
            return imgsEl.length >= 4 && imgsEl.every(img => img.complete && img.naturalWidth > 0);
        }), { timeout: 15000 }).toBe(true);
        await settleFrames(page, 4);

        const report = await page.evaluate(() => {
            const medallions = [...document.querySelectorAll('#bk-root .bk-actor')].map(li => {
                const name = li.querySelector('.bk-actor-name')?.textContent?.trim() || '';
                const med = li.querySelector('.bk-medallion');
                const img = med?.querySelector('img.bk-actor-sprite');
                const imgStyle = img ? getComputedStyle(img) : null;
                const medBox = med?.getBoundingClientRect();
                return {
                    name,
                    framing: med?.dataset.bkFraming || '',
                    focalX: Number.parseFloat(med?.style.getPropertyValue('--bk-focal-x') || '50'),
                    focalY: Number.parseFloat(med?.style.getPropertyValue('--bk-focal-y') || '20'),
                    transform: imgStyle?.transform || 'none',
                    objectPosition: imgStyle?.objectPosition || '',
                    w: Math.round(medBox?.width || 0),
                    h: Math.round(medBox?.height || 0),
                    natW: img?.naturalWidth || 0,
                    natH: img?.naturalHeight || 0,
                    imgHeight: Math.round(img?.getBoundingClientRect().height || 0),
                };
            });

            const plaques = [...document.querySelectorAll('#bk-root .bk-deck .bk-plaque')].map(el => {
                const box = el.getBoundingClientRect();
                const seal = el.querySelector('.bk-seal')?.getBoundingClientRect();
                const meta = el.querySelector('.bk-plaque-meta')?.getBoundingClientRect();
                const powerSeals = el.querySelector('.bk-power-seals')?.getBoundingClientRect();
                const notes = el.querySelector('.bk-card-notes')?.getBoundingClientRect();
                return {
                    text: el.querySelector('.bk-plaque-text')?.textContent?.trim() || '',
                    height: Math.round(box.height),
                    width: Math.round(box.width),
                    sealRight: seal ? Math.round(seal.right) : 0,
                    metaLeft: meta ? Math.round(meta.left) : 0,
                    powerSealsLeft: powerSeals ? Math.round(powerSeals.left) : 0,
                    powerSealsInMeta: Boolean(el.querySelector('.bk-plaque-meta .bk-power-seals')),
                    notesInMeta: Boolean(el.querySelector('.bk-plaque-meta .bk-card-notes')),
                    notesLeft: notes ? Math.round(notes.left) : 0,
                };
            });

            return { medallions, plaques };
        });

        // Fix 2 assertions: Hill Troll centered creature framing, Kris portrait framing (no forehead zoom).
        const troll = report.medallions.find(m => m.name === 'Hill Troll');
        const kris = report.medallions.find(m => m.name === 'Kris');
        const goblin = report.medallions.find(m => m.name === 'Goblin Raider 1');
        const beau = report.medallions.find(m => m.name === 'Beau');

        expect(troll, `${tag}: Hill Troll medallion`).toBeTruthy();
        expect(troll.framing, `${tag}: Hill Troll framing`).toBe('creature');
        expect(troll.transform, `${tag}: Hill Troll no corner zoom`).toBe('none');
        // The crop window (object-fit: cover) starts just above the creature's head, which sits about 28-33% down the sprite.
        const trollWinH = Math.min(troll.natH, troll.natW * (troll.h / Math.max(1, troll.w)));
        const trollTop = ((troll.focalY / 100) * (troll.natH - trollWinH)) / troll.natH;
        expect(trollTop, `${tag}: Hill Troll window skips the empty air`).toBeGreaterThanOrEqual(0.15);
        expect(trollTop, `${tag}: Hill Troll window keeps the head`).toBeLessThanOrEqual(0.34);
        expect(troll.imgHeight, `${tag}: Hill Troll sprite fills its medallion`).toBeLessThanOrEqual(troll.h + 1);

        expect(kris, `${tag}: Kris medallion`).toBeTruthy();
        expect(kris.framing, `${tag}: Kris portrait framing`).toBe('portrait');
        expect(kris.transform, `${tag}: Kris no forehead zoom`).toBe('none');
        expect(kris.imgHeight, `${tag}: Kris portrait fills its medallion`).toBeLessThanOrEqual(kris.h + 1);

        expect(goblin?.natW, `${tag}: Goblin decoded`).toBeGreaterThan(0);
        expect(beau?.natW, `${tag}: Beau decoded`).toBeGreaterThan(0);

        // Fix 4 assertions: power seals + card notes sit inline in .bk-plaque-meta beside .bk-seal, compact height!
        expect(report.plaques.length, `${tag}: battle plaques`).toBeGreaterThanOrEqual(2);
        for (const p of report.plaques) {
            expect(p.powerSealsInMeta, `${tag} (${p.text}): power seals inside meta strip`).toBe(true);
            expect(p.notesInMeta, `${tag} (${p.text}): card notes inside meta strip`).toBe(true);
            expect(p.powerSealsLeft, `${tag} (${p.text}): power seals beside seal, not under it`).toBeGreaterThanOrEqual(p.sealRight - 2);
            expect(p.height, `${tag} (${p.text}): min touch height`).toBeGreaterThanOrEqual(56);
            expect(p.height, `${tag} (${p.text}): compact height without blank void`).toBeLessThanOrEqual(phone ? 124 : 112);
        }

        expect(await layoutProblems(page, phone), `${tag}: zero layout problems`).toEqual([]);
        if (process.env.BK_SAVE_SCREENS === '1') {
            const outDir = '/tmp/opencode/bk-playtest-polish-screens';
            fs.mkdirSync(outDir, { recursive: true });
            await page.screenshot({ path: path.join(outDir, `after-battle-portraits-${tag}.png`) });
            const deckEl = page.locator(`${ROOT} .bk-deck`);
            if (await deckEl.count()) {
                await deckEl.first().scrollIntoViewIfNeeded();
                await settleFrames(page, 2);
                await page.screenshot({ path: path.join(outDir, `after-battle-choices-${tag}.png`) });
            }
        }
        await screenshot(page, info, `battle-polished-${tag}`);
    } finally {
        await account.context.close();
    }
}

test('playtest polish: swipe/bias keeps sprites visible on phone', async ({ app }, info) => {
    test.setTimeout(120000);
    await runSwipeVisibilityCheck(app, info, { phone: true, tag: 'phone' });
});

test('playtest polish: swipe/bias keeps sprites visible on desktop', async ({ app }, info) => {
    test.setTimeout(120000);
    await runSwipeVisibilityCheck(app, info, { phone: false, tag: 'desktop' });
});

async function runSlowExpressionCheck(app, info, { phone, tag }) {
    const { account, page } = await openAccount(app, { phone });
    let release = () => {};
    const held = new Promise(resolve => { release = resolve; });
    try {
        await openMode(page);
        await page.route(STREAM, route => route.abort());
        await page.route('**/img/boxes-and-kitties/core/*.webp?slow*', async (route) => {
            await held;
            await route.continue();
        });
        await beginCampaign(page, { phone, name: 'Kris', length: 'short' });
        await waitForChoices(page);
        const slot = page.locator(`${ROOT} .bk-stage-actors .bk-actor-slot[data-bk-speaker="gm"]:not([hidden])`);
        await expect(slot).toHaveAttribute('data-bk-fit', 'head');
        await expect(slot).toHaveCSS('opacity', '1');

        // The same Game Master changes expression while the new picture is still on its way.
        await slot.locator('img').evaluate((img) => { img.src = '/img/boxes-and-kitties/core/gm-beau-pleased.webp?slow'; });
        await settleFrames(page, 4);
        expect(await slot.locator('img').evaluate(img => img.complete), `${tag}: the new picture is still loading`).toBe(false);
        await expect(slot).toHaveAttribute('data-bk-fit', 'head');
        await expect(slot).toHaveCSS('opacity', '1');
        await screenshot(page, info, `slow-expression-${tag}`);

        release();
        await expect.poll(() => slot.evaluate(el => el.querySelector('img').complete && el.dataset.bkFit === 'head' && el.dataset.bkFitSig.includes('?slow|'))).toBe(true);
        await expect(slot).toHaveCSS('opacity', '1');
    } finally {
        release();
        await account.context.close();
    }
}

test('playtest polish: a character stays on stage while a new expression loads on phone', async ({ app }, info) => {
    test.setTimeout(120000);
    await runSlowExpressionCheck(app, info, { phone: true, tag: 'phone' });
});

test('playtest polish: a character stays on stage while a new expression loads on desktop', async ({ app }, info) => {
    test.setTimeout(120000);
    await runSlowExpressionCheck(app, info, { phone: false, tag: 'desktop' });
});

async function runLateRollCardCheck(app, { phone }) {
    const { account, page } = await openAccount(app, { phone });
    let release = () => {};
    const held = new Promise(resolve => { release = resolve; });
    try {
        await page.route('**/components/roll-card.js*', async (route) => {
            await held;
            await route.continue();
        });
        await openMode(page);
        await page.route(STREAM, route => route.abort());
        await beginCampaign(page, { phone, name: 'Kris', length: 'short' });
        await waitForChoices(page);
        const reading = page.locator(`${ROOT} .bk-story-pager .bk-page[data-bk-active="true"]`);
        let place;
        if (phone) {
            // Phones turn pages instead of scrolling them: open a later page, then mark the page being read and remember its place.
            await goToChoicesPage(page, true);
            await settleFrames(page, 4);
            place = await reading.evaluate((el) => {
                el.dataset.lateCardProbe = 'kept';
                return { index: [...el.parentElement.children].indexOf(el), text: el.innerText };
            });
            expect(place.index, 'a page after the start is open').toBeGreaterThan(0);
            expect(place.text.length).toBeGreaterThan(0);
        } else {
            place = await reading.evaluate((el) => {
                for (let i = 0; i < 40; i += 1) {
                    const line = document.createElement('p');
                    line.textContent = 'Lantern light glints across the harbour mist.';
                    el.append(line);
                }
                el.scrollTop = 60;
                return el.scrollTop;
            });
            expect(place).toBe(60);
        }

        // The dice card arrives while the player is part-way down a page with no roll on it.
        const arrived = page.waitForResponse(/\/components\/roll-card\.js/);
        release();
        await (await arrived).finished();
        await page.evaluate(() => import('/scripts/boxes-and-kitties/components/roll-card.js'));
        await settleFrames(page, 10);
        if (phone) {
            expect(await reading.evaluate(el => ({
                index: [...el.parentElement.children].indexOf(el),
                text: el.innerText,
                probe: el.dataset.lateCardProbe,
                active: el.dataset.bkActive,
            }))).toEqual({ ...place, probe: 'kept', active: 'true' });
        } else {
            expect(await reading.evaluate(el => el.scrollTop)).toBe(60);
        }
    } finally {
        release();
        await account.context.close();
    }
}

test('playtest polish: a late dice card leaves the page being read alone on phone', async ({ app }) => {
    test.setTimeout(120000);
    await runLateRollCardCheck(app, { phone: true });
});

test('playtest polish: a late dice card leaves the page being read alone on desktop', async ({ app }) => {
    test.setTimeout(120000);
    await runLateRollCardCheck(app, { phone: false });
});

async function runReopenedStudioCheck(app, { phone }) {
    const { account, page } = await openAccount(app, { phone });
    const fetched = [];
    try {
        await page.route('**/css/neconyan-boxes-and-kitties*.css*', (route) => {
            fetched.push(new URL(route.request().url()).pathname.split('/').pop());
            return route.continue();
        });
        await openMode(page);
        await page.route(STREAM, route => route.abort());
        await beginCampaign(page, { phone, name: 'Kris', length: 'short' });
        const order = () => page.evaluate(() => {
            const ids = ['bk-stylesheet', 'bk-panels-stylesheet', 'bk-layouts-stylesheet', 'bk-effects-stylesheet', 'bk-studio-stylesheet', 'bk-ui-vars', 'bk-look-custom', 'bk-dialogue-colours', 'custom-style'];
            const nodes = [...document.querySelectorAll('link, style')].map(node => node.id);
            return { found: nodes.filter(id => ids.includes(id)), wanted: ids.filter(id => nodes.includes(id)) };
        });
        for (const visit of ['first', 'second', 'third']) {
            await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
            await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
            await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible();
            expect(await page.evaluate(() => Boolean(document.getElementById('bk-studio-stylesheet').sheet)), `${visit} visit is styled`).toBe(true);
            const placed = await order();
            expect(placed.found, `${visit} visit keeps the sheet order`).toEqual(placed.wanted);
            await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
            await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible();
            await settleFrames(page, 4);
        }
        expect(fetched, 'every sheet is fetched once').toEqual([...new Set(fetched)]);
    } finally {
        await account.context.close();
    }
}

test('playtest polish: reopening Table Studio keeps its styles on phone', async ({ app }) => {
    test.setTimeout(120000);
    await runReopenedStudioCheck(app, { phone: true });
});

test('playtest polish: reopening Table Studio keeps its styles on desktop', async ({ app }) => {
    test.setTimeout(120000);
    await runReopenedStudioCheck(app, { phone: false });
});

test('playtest polish: battle portraits centered and choices compact on phone', async ({ app }, info) => {
    test.setTimeout(120000);
    await runBattlePortraitsAndChoicesCheck(app, info, { phone: true, tag: 'phone' });
});

test('playtest polish: battle portraits centered and choices compact on desktop', async ({ app }, info) => {
    test.setTimeout(120000);
    await runBattlePortraitsAndChoicesCheck(app, info, { phone: false, tag: 'desktop' });
});

test('playtest polish: real Linux WebKit phone (393x852 + iOS emulation) battle portraits and choices', async ({ app }) => {
    test.setTimeout(180000);
    const seed = await app.account({
        phone: true,
        seedConversation: false,
        activeConnection: false,
        configureSettings: saved => {
            saved.oai_settings = { ...(saved.oai_settings || {}), custom_url: '', custom_model: '' };
        },
    });
    await seed.context.close();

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

        const imgs = await makeTestImages(page);
        const krisBuf = dataUrlToBuffer(imgs.squarePortrait);
        const trollBuf = dataUrlToBuffer(imgs.lowCreature);
        const goblinBuf = dataUrlToBuffer(imgs.standingHumanoid);
        await page.route('**/api/boxes-and-kitties/campaigns/*/portrait*', route => route.fulfill({ status: 200, contentType: 'image/png', body: krisBuf }));
        await page.route('**/api/boxes-and-kitties/art/asset/sp-hf-wyvern-whelp*', route => route.fulfill({ status: 200, contentType: 'image/png', body: trollBuf }));
        await page.route('**/api/boxes-and-kitties/art/asset/sp-hf-goblin-raider*', route => route.fulfill({ status: 200, contentType: 'image/png', body: goblinBuf }));
        await page.route(STREAM, route => route.abort());
        await page.route(CAMPAIGN_GET, async route => {
            if (route.request().method() !== 'GET') return route.continue();
            const response = await route.fetch();
            const body = await response.json();
            if (!body?.state || body.state.mode !== 'battle' || !body.state.battle) {
                return route.fulfill({ response, json: body });
            }
            const cid = body.id;
            const portraitUrl = `/api/boxes-and-kitties/campaigns/${cid}/portrait?v=wk`;
            body.persona = { ...(body.persona || {}), name: 'Kris', portraitUrl };
            body.state.persona = { ...(body.state.persona || {}), name: 'Kris', portraitUrl };
            body.state.battle.actors = [
                { id: 'pc', name: 'Kris', kind: 'pc', side: 'party', hp: 16, hpMax: 16, guard: 2, guardMax: 2, alive: true },
                { id: 'gm-house', name: 'Beau', kind: 'member', side: 'party', gm: 'beau', hp: 20, hpMax: 20, guard: 1, guardMax: 1, alive: true, stance: 'steady' },
                { id: 'e-gob-1', name: 'Goblin Raider 1', kind: 'foe', side: 'foe', hp: 10, hpMax: 10, guard: 1, guardMax: 1, alive: true },
                { id: 'e-troll', name: 'Hill Troll', kind: 'foe', side: 'foe', hp: 22, hpMax: 22, guard: 2, guardMax: 2, alive: true },
            ];
            body.art = {
                ...(body.art || {}),
                actorSprites: {
                    ...(body.art?.actorSprites || {}),
                    'enemy:e-gob-1': '/api/boxes-and-kitties/art/asset/sp-hf-goblin-raider?v=wk',
                    'enemy:e-troll': '/api/boxes-and-kitties/art/asset/sp-hf-wyvern-whelp?v=wk',
                },
                actorFocus: {
                    ...(body.art?.actorFocus || {}),
                    'enemy:e-gob-1': { x: 50, y: 20, framing: 'standing' },
                    'enemy:e-troll': { x: 52, y: 48, framing: 'creature' },
                },
            };
            body.state.powers = {
                ...(body.state.powers || {}),
                cards: [{ id: 'faerie-light', name: 'Faerie Light', cost: 1, cooldown: 2 }],
            };
            body.state.choices = {
                ...(body.state.choices || {}),
                offered: [
                    {
                        id: 'pwr-faerie',
                        text: 'Faerie Light on Goblin Raider 1',
                        skill: 'lore',
                        target: 74,
                        chance: 82,
                        band: 'likely',
                        risk: 'low',
                        card: { type: 'power', powerId: 'faerie-light', targetId: 'e-gob-1', harmRange: [2, 6] },
                    },
                ],
            };
            return route.fulfill({ response, json: body });
        });

        await beginCampaign(page, { phone: true, name: 'Kris', length: 'short' });
        expect(await findEncounter(page, true), 'WebKit table offers a fight').toBe(true);
        await press(page, page.locator(`${ROOT} .bk-encounter .bk-plaque`), true);
        await expect(page.locator(`${ROOT} .bk-battle-plate`)).toBeVisible({ timeout: 30000 });
        await expect.poll(() => page.evaluate(() => {
            const list = [...document.querySelectorAll('#bk-root .bk-medallion img.bk-actor-sprite')];
            return list.length >= 4 && list.every(img => img.complete && img.naturalWidth > 0);
        }), { timeout: 15000 }).toBe(true);
        await settleFrames(page, 4);

        const wk = await page.evaluate(() => {
            const meds = [...document.querySelectorAll('#bk-root .bk-actor')].map(li => {
                const med = li.querySelector('.bk-medallion');
                const img = med?.querySelector('img.bk-actor-sprite');
                return {
                    name: li.querySelector('.bk-actor-name')?.textContent?.trim() || '',
                    framing: med?.dataset.bkFraming || '',
                    focalY: Number.parseFloat(med?.style.getPropertyValue('--bk-focal-y') || '20'),
                    transform: img ? getComputedStyle(img).transform : 'none',
                };
            });
            const p = document.querySelector('#bk-root .bk-deck .bk-plaque');
            const box = p?.getBoundingClientRect();
            const seal = p?.querySelector('.bk-seal')?.getBoundingClientRect();
            const ps = p?.querySelector('.bk-power-seals')?.getBoundingClientRect();
            return {
                meds,
                plaqueHeight: Math.round(box?.height || 0),
                inMeta: Boolean(p?.querySelector('.bk-plaque-meta .bk-power-seals')),
                besideSeal: Boolean(seal && ps && ps.left >= seal.right - 2),
            };
        });

        const troll = wk.meds.find(m => m.name === 'Hill Troll');
        const kris = wk.meds.find(m => m.name === 'Kris');
        expect(troll?.framing, 'WebKit Hill Troll framing').toBe('creature');
        expect(troll?.transform, 'WebKit Hill Troll transform').toBe('none');
        expect(troll?.focalY, 'WebKit Hill Troll focalY').toBeGreaterThanOrEqual(40);
        expect(kris?.framing, 'WebKit Kris framing').toBe('portrait');
        expect(kris?.transform, 'WebKit Kris transform').toBe('none');
        expect(wk.inMeta, 'WebKit power seals inside meta').toBe(true);
        expect(wk.besideSeal, 'WebKit power seals beside seal').toBe(true);
        expect(wk.plaqueHeight, 'WebKit compact plaque height').toBeLessThanOrEqual(124);
    } finally {
        await wkBrowser.close();
    }
});
