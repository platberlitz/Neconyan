/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect, webkit } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT,
    beginCampaign,
    openAccount,
    openMode,
    openStudioTab,
    press,
} from './boxes-and-kitties-e2e-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

const SCREEN_DIR = '/tmp/opencode/bk-v5-wave4-screens';
fs.mkdirSync(SCREEN_DIR, { recursive: true });

function relativeLuminance(r, g, b) {
    const channel = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastFromRgb(a, b) {
    const l1 = relativeLuminance(a[0], a[1], a[2]);
    const l2 = relativeLuminance(b[0], b[1], b[2]);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

async function assertNoHorizontalOverflow(page, label) {
    const metrics = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        docClient: document.documentElement.clientWidth,
        rootScroll: document.querySelector('#bk-root')?.scrollWidth || 0,
        rootClient: document.querySelector('#bk-root')?.clientWidth || 0,
    }));
    expect(metrics.docScroll, `${label} document scrollWidth`).toBeLessThanOrEqual(metrics.docClient + 2);
    expect(metrics.rootScroll, `${label} #bk-root scrollWidth`).toBeLessThanOrEqual(metrics.rootClient + 2);
}

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    const studioBtn = page.locator(`${ROOT} .bk-studio-open`);
    await expect(studioBtn).toBeVisible({ timeout: 10000 });
    await press(page, studioBtn, phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 15000 });
}

async function uploadPersonaSprite(page, campaignId) {
    return page.evaluate(async ({ id }) => {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 240;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.fillStyle = '#3b4a6b';
            ctx.beginPath();
            ctx.roundRect?.(40, 90, 80, 140, 24);
            ctx.fill();
            ctx.fillStyle = '#f2c9a0';
            ctx.beginPath();
            ctx.arc(80, 62, 28, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#d97736';
            ctx.fillRect(52, 28, 56, 18);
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

async function runWave4Flow(page, { phone, tag, isWebKit = false }) {
    const shot = async (name) => {
        await page.evaluate(() => document.fonts?.ready);
        await page.screenshot({ path: path.join(SCREEN_DIR, `${tag}-${name}.png`) });
    };

    const hostileRequests = [];
    page.on('request', req => {
        if (req.url().includes('evil.example')) hostileRequests.push(req.url());
    });

    // Inject a stage prop containing safe allowed markup PLUS hostile XSS payloads on campaign view loads
    // so we exercise the live browser isolated DOMPurify boundary and stage/drawer presentation end-to-end.
    const injectedProp = {
        schema: 'bk.prop/1',
        id: 'prop-belltower-wanted',
        kind: 'poster',
        skin: 'paper',
        anchor: 'stage',
        title: 'Wanted: Belltower Moth',
        blocks: [
            { tag: 'p', text: '<strong>Reward:</strong> 40 silver crowns <img src="https://evil.example/track.png" onerror="window.__bkXssFired=1">' },
            { tag: 'p', text: '<em>Last seen</em> above the Brass Arch.<script>window.__bkXssFired=2</script>' },
            { tag: 'p', text: '<code>REPORT TO WATCHHOUSE 4</code><a href="https://evil.example/phish">Click</a>' },
        ],
    };

    let activeCampaignId = '';
    await page.route('**/api/boxes-and-kitties/campaigns/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const match = /^\/api\/boxes-and-kitties\/campaigns\/([^/]+)$/.exec(url.pathname);
        if (req.method() !== 'GET' || !match) {
            await route.continue();
            return;
        }
        activeCampaignId = decodeURIComponent(match[1]);
        const response = await route.fetch();
        const contentType = response.headers()['content-type'] || '';
        if (!response.ok() || !contentType.includes('application/json')) {
            await route.fulfill({ response });
            return;
        }
        const json = await response.json();
        if (json?.state?.opening) {
            json.state.opening.prop = injectedProp;
        }
        if (Array.isArray(json?.state?.turns) && json.state.turns.length) {
            json.state.turns[json.state.turns.length - 1].prop = injectedProp;
        }
        await route.fulfill({ response, json });
    });
    // Live 'state' frames (for example after a Table Studio save) replace the fetched view,
    // so the same prop goes into those frames too.
    await page.evaluate((prop) => {
        const add = window.EventSource.prototype.addEventListener;
        window.EventSource.prototype.addEventListener = function (name, fn, opts) {
            if (name !== 'state' || typeof fn !== 'function') return add.call(this, name, fn, opts);
            return add.call(this, name, (event) => {
                try {
                    const data = JSON.parse(event.data);
                    const state = data?.view?.state;
                    if (state?.opening) state.opening.prop = prop;
                    if (Array.isArray(state?.turns) && state.turns.length) state.turns[state.turns.length - 1].prop = prop;
                    return fn(new window.MessageEvent('state', { data: JSON.stringify(data), lastEventId: event.lastEventId }));
                } catch {
                    return fn(event);
                }
            }, opts);
        };
    }, injectedProp);

    // 1. Start a fresh campaign cleanly.
    await beginCampaign(page, { phone, name: 'Rowan Bell', length: 'short' });
    await expect.poll(() => activeCampaignId, { timeout: 10000 }).not.toBe('');

    // 2. Open Asset Studio via the new V4/V5 menu entry 'Create Persona sprite'.
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    const personaBtn = page.locator(`${ROOT} .bk-menu-persona-sprite`);
    await expect(personaBtn).toBeVisible({ timeout: 10000 });
    await press(page, personaBtn, phone);
    await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 15000 });

    // Confirm the Workshop opens straight on the Persona with all 14 expression tiles and the batch control.
    const personaSlot = page.locator(`${ROOT} .bk-ws-person[data-bk-key="pc"]`);
    await expect(personaSlot).toBeVisible({ timeout: 10000 });
    await expect(page.locator(`${ROOT} .bk-ws-face`)).toHaveCount(14);
    await expect(page.locator(`${ROOT} .bk-ws-batch`)).toBeVisible();

    // Upload a real Persona neutral sprite through the live API and refresh Asset Studio.
    const uploadResult = await uploadPersonaSprite(page, activeCampaignId);
    expect(uploadResult.ok, `upload persona sprite (${uploadResult.status})`).toBe(true);
    expect(uploadResult.body?.asset?.id).toBeTruthy();

    // Re-select pc:neutral or go back to Table and verify Persona sprite + stage prop.
    await press(page, page.locator(`${ROOT} .bk-asset-studio .bk-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });

    // 3. Open Table Studio and verify all three Wave 4 controls (Persona sprite, Stage props, Stage animations).
    await openStudioFromTable(page, phone);
    await openStudioTab(page, 'stage-type', phone);

    const personaAlways = page.locator(`${ROOT} [data-bk-field="stage.persona"] .bk-studio-segment[data-bk-value="always"]`);
    await personaAlways.scrollIntoViewIfNeeded();
    await press(page, personaAlways, phone);
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-persona', 'always');

    const propsShow = page.locator(`${ROOT} [data-bk-field="stage.props"] .bk-studio-segment[data-bk-value="show"]`);
    await propsShow.scrollIntoViewIfNeeded();
    await expect(propsShow).toBeVisible();

    await openStudioTab(page, 'layout', phone);
    const motionOff = page.locator(`${ROOT} [data-bk-field="surface.motion"] .bk-studio-segment[data-bk-value="off"]`);
    await motionOff.scrollIntoViewIfNeeded();
    await press(page, motionOff, phone);
    await expect(motionOff).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-motion', 'off');

    const motionFollow = page.locator(`${ROOT} [data-bk-field="surface.motion"] .bk-studio-segment[data-bk-value="follow"]`);
    await press(page, motionFollow, phone);
    await expect(motionFollow).toHaveAttribute('aria-pressed', 'true');
    const perfTier = await page.locator(ROOT).getAttribute('data-bk-perf');
    if (perfTier === 'lite') {
        // Lite performance mode intentionally caps live motion to 'off' even when saved preference is 'follow'.
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-motion', 'off');
    } else {
        await expect(page.locator(ROOT)).toHaveAttribute('data-bk-motion', 'follow');
    }

    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 15000 });

    // 4. Verify Persona sprite is rendered on stage, plus safe HTML/CSS stage prop preview & 44px Inspect button.
    await expect.poll(() => page.evaluate(() => {
        const imgs = [...document.querySelectorAll('#bk-root .bk-stage-actors img.bk-actor-sprite')];
        return imgs.some(img => img.getAttribute('src')?.includes('/assets/'));
    }), { timeout: 15000 }).toBe(true);

    const inspectBtn = page.locator(`${ROOT} .bk-prop-inspect-btn`);
    await expect(inspectBtn).toBeVisible({ timeout: 15000 });
    await expect(inspectBtn).toHaveText('Inspect poster');

    const propSafety = await page.evaluate(() => {
        const dock = document.querySelector('#bk-root .bk-prop-dock');
        const preview = dock?.querySelector('.bk-prop-preview');
        const btn = dock?.querySelector('.bk-prop-inspect-btn');
        const btnRect = btn?.getBoundingClientRect();
        const forbidden = dock ? dock.querySelectorAll('script, img, a, iframe, style, object, embed, svg').length : -1;
        const insideAriaHidden = Boolean(dock?.closest('[aria-hidden="true"]'));
        return {
            xssFired: Boolean(window.__bkXssFired),
            forbidden,
            insideAriaHidden,
            previewVisible: Boolean(preview && !preview.hidden),
            btnHeight: btnRect?.height || 0,
            text: preview?.textContent || '',
        };
    });
    expect(propSafety.xssFired).toBe(false);
    expect(propSafety.forbidden).toBe(0);
    expect(propSafety.insideAriaHidden).toBe(false);
    expect(propSafety.btnHeight).toBeGreaterThanOrEqual(44);
    expect(hostileRequests).toEqual([]);

    // Measure contrast on the stage prop card when visible.
    if (propSafety.previewVisible) {
        const propContrast = await page.evaluate(() => {
            const toRgb = raw => {
                const c = document.createElement('canvas');
                c.width = 1;
                c.height = 1;
                const ctx = c.getContext('2d');
                if (!ctx) return null;
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = raw;
                ctx.fillRect(0, 0, 1, 1);
                const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
                return { r, g, b, a };
            };
            const card = document.querySelector('#bk-root .bk-prop-preview');
            const title = card?.querySelector('.bk-prop-title');
            if (!card || !title) return null;
            return {
                fg: toRgb(window.getComputedStyle(title).color),
                bg: toRgb(window.getComputedStyle(card).backgroundColor),
            };
        });
        expect(propContrast?.fg).toBeTruthy();
        expect(propContrast?.bg).toBeTruthy();
        expect(propContrast.bg.a).toBeGreaterThanOrEqual(240);
        expect(
            contrastFromRgb(
                [propContrast.fg.r, propContrast.fg.g, propContrast.fg.b],
                [propContrast.bg.r, propContrast.bg.g, propContrast.bg.b],
            ),
        ).toBeGreaterThanOrEqual(4.5);
    }

    await assertNoHorizontalOverflow(page, `${tag} table with persona + prop`);
    if (phone) {
        const fit = await page.evaluate(() => {
            const root = document.querySelector('#bk-root');
            return {
                scrollHeight: root?.scrollHeight || 0,
                clientHeight: root?.clientHeight || 0,
            };
        });
        expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight + 4);
    }
    await shot('01-stage-persona-and-prop');

    // 5. Open the accessible Inspect drawer, verify zero XSS / allowed formatting, and capture screenshot.
    await press(page, inspectBtn, phone);
    const drawer = page.locator(`${ROOT} .bk-prop-drawer`);
    await expect(drawer).toBeVisible({ timeout: 10000 });
    await expect(drawer).toHaveAttribute('role', 'dialog');
    await expect(drawer).toHaveAttribute('aria-modal', 'true');
    const drawerCheck = await page.evaluate(() => {
        const el = document.querySelector('#bk-root .bk-prop-drawer');
        return {
            xssFired: Boolean(window.__bkXssFired),
            forbidden: el ? el.querySelectorAll('script, img, a, iframe, style').length : -1,
            strongCount: el ? el.querySelectorAll('strong').length : 0,
            emCount: el ? el.querySelectorAll('em').length : 0,
            codeCount: el ? el.querySelectorAll('code').length : 0,
            text: el?.textContent || '',
        };
    });
    expect(drawerCheck.xssFired).toBe(false);
    expect(drawerCheck.forbidden).toBe(0);
    expect(drawerCheck.strongCount).toBeGreaterThanOrEqual(1);
    expect(drawerCheck.emCount).toBeGreaterThanOrEqual(1);
    expect(drawerCheck.codeCount).toBeGreaterThanOrEqual(1);
    expect(drawerCheck.text).toContain('Wanted: Belltower Moth');
    expect(drawerCheck.text).toContain('REPORT TO WATCHHOUSE 4');
    await shot('02-prop-drawer');

    // Hide prop on stage from inside the drawer, close drawer, verify 'Reopen poster' button appears.
    await press(page, drawer.locator('.bk-prop-dismiss-btn'), phone);
    await press(page, drawer.locator('.bk-prop-close-btn'), phone);
    await expect(drawer).toHaveCount(0);
    await expect(page.locator(`${ROOT} .bk-prop-inspect-btn`)).toHaveText('Reopen poster');

    // 6. Verify Asset Studio screenshot with uploaded My Persona sprite on non-WebKit runs.
    if (!isWebKit) {
        await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
        await press(page, page.locator(`${ROOT} .bk-menu-persona-sprite`), phone);
        await expect(page.locator(`${ROOT} .bk-asset-studio`)).toBeVisible({ timeout: 15000 });
        await assertNoHorizontalOverflow(page, `${tag} asset studio persona`);
        await shot('03-asset-studio-persona');
    }
}

test.describe('Boxes & Kitties V5 Wave 4 (Persona Sprites, Stage Props, Stage Animations)', () => {
    test('desktop Chromium (1280x900): Persona sprite, safe stage prop drawer, Wave 4 controls', async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone: false });
        await openMode(page);
        await runWave4Flow(page, { phone: false, tag: 'desktop' });
    });

    test('phone Chromium (393x852): zero-scroll fit, Persona sprite, safe stage prop drawer', async ({ app }) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone: true });
        await openMode(page);
        await runWave4Flow(page, { phone: true, tag: 'phone-chromium' });
    });

    test('phone real Linux WebKit (393x852 + iOS emulation): Wave 4 Persona + stage prop + reduced-motion', async ({ app }) => {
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
            // Disable backdrop-filter in Linux WebKit as documented in AGENTS.md so headless rendering runs crisply.
            await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; } * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
            await applyIOSOnlyCss(page);
            await page.addStyleTag({ content: '* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
            await openMode(page);
            await applyIOSOnlyCss(page);
            await runWave4Flow(page, { phone: true, tag: 'phone-webkit', isWebKit: true });
        } finally {
            await wkBrowser.close();
        }
    });
});
