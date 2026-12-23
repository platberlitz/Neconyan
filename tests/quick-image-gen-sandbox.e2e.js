/* global document, window */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);

const SHOTS = process.env.NECONYAN_SANDBOX_SHOTS;
const PICTURES = await Promise.all(['ai4.png', 'default-expressions/joy.png'].map(name =>
    readFile(new URL(`../public/img/${name}`, import.meta.url)).then(data => data.toString('base64'))));

async function start(app, { phone = false, provider = 'local' } = {}) {
    const account = await app.account({ phone, configureSettings(saved) {
        saved.extension_settings['quick-image-gen'] = {
            _syncCacheId: randomUUID(), provider, setupWizardSeen: true, useLastMessage: false, useLLMPrompt: false,
            appendQuality: false, autoInsert: true, style: 'none', batchCount: 1, width: 512, height: 512, seed: 5,
            localType: 'a1111', localUrl: 'http://127.0.0.1:7860', a1111Model: 'fake.safetensors', a1111InterruptServer: true,
            prompt: 'live prompt',
        };
    } });
    const server = { requests: [], interrupts: 0, hold: false, release: [] };
    await account.context.route('**/sdapi/v1/**', async route => {
        const url = route.request().url();
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        // The app checks with HEAD that the service is reachable before it posts anything.
        if (['OPTIONS', 'HEAD'].includes(route.request().method())) return route.fulfill({ status: 204, headers });
        if (url.includes('/interrupt')) {
            server.interrupts += 1;
            return route.fulfill({ headers, json: {} });
        }
        if (/\/(txt2img|img2img)/.test(url)) {
            const body = route.request().postDataJSON();
            server.requests.push(body);
            if (server.hold) await new Promise(resolve => server.release.push(resolve));
            return route.fulfill({ headers, json: { images: [PICTURES[server.requests.length % PICTURES.length]], info: '{}' } }).catch(() => {});
        }
        if (url.includes('/progress')) return route.fulfill({ headers, json: { progress: 0.4, eta_relative: 3, state: {} } });
        if (url.includes('/options')) return route.fulfill({ headers, json: {} });
        return route.fulfill({ headers, json: [] });
    });
    const page = await account.open({ workspace: false });
    const sandbox = page.locator('.qig-sandbox');
    const open = async () => {
        await page.evaluate(() => window.NeconyanShell.openIncludedTool('image-sandbox'));
        await expect(sandbox).toBeVisible();
    };
    await open();
    const invite = page.locator('.neconyan-tool-tour-invite .menu_button').last();
    if (await invite.isVisible()) await invite.click();
    return { page, sandbox, server, open };
}

const action = (sandbox, name) => sandbox.locator(`[data-action="${name}"]`);
const tab = (sandbox, name) => sandbox.locator(`#qig-sandbox-tab-${name}`);
const thumbs = sandbox => sandbox.locator('.qig-sandbox-filmstrip .qig-sandbox-thumb');
const live = page => page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().extensionSettings['quick-image-gen']));
const chat = page => page.evaluate(() => {
    const context = window.SillyTavern.getContext();
    return JSON.stringify([context.chatId ?? null, context.chat]);
});
const gallerySize = page => page.evaluate(async () => {
    const { getExtensionCapability } = await import('/scripts/neconyan-conversation/extension-capabilities.js');
    await getExtensionCapability('quick-image-gen').openGallery();
    await new Promise(resolve => setTimeout(resolve, 300));
    const size = document.querySelectorAll('.qig-gallery-card').length;
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return size;
});

async function shoot(page, name) {
    if (!SHOTS) return;
    await mkdir(SHOTS, { recursive: true });
    await page.addStyleTag({ content: '#toast-container, #nn-update-toast { display: none !important; }' });
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

// Everything must fit sideways and the action bar must stay in view, uncovered.
async function expectLayout(page) {
    const layout = await page.evaluate(() => {
        const root = document.querySelector('.qig-sandbox');
        const bounds = root.getBoundingClientRect();
        const wide = [...root.querySelectorAll('*')].filter(element => element.getClientRects().length
            && !element.closest('.qig-sandbox-tabs, .qig-sandbox-filmstrip, .qig-sandbox-live')
            && (element.getBoundingClientRect().right > bounds.right + 1 || element.getBoundingClientRect().left < bounds.left - 1));
        const clipped = [...root.querySelectorAll('.menu_button')].filter(element => element.getClientRects().length && element.scrollWidth > element.clientWidth + 1);
        const bar = document.querySelector('.qig-sandbox-bar .qig-sandbox-pair > .menu_button').getBoundingClientRect();
        const scroller = root.closest('.sb-shell-panel-scroller');
        const hit = document.elementFromPoint(bar.x + bar.width / 2, bar.y + bar.height / 2);
        return { wide: wide.map(element => element.className), clipped: clipped.map(element => element.textContent.trim()),
            below: Boolean(document.elementFromPoint(bar.x + 20, scroller.getBoundingClientRect().bottom - 4)?.closest('.qig-sandbox-bar')),
            reachable: Boolean(hit?.closest('.qig-sandbox-bar')), small: [...root.querySelectorAll('.menu_button')]
                .filter(element => element.getClientRects().length && element.getBoundingClientRect().height < 43.5).map(element => element.textContent.trim()) };
    });
    expect(layout.wide).toEqual([]);
    expect(layout.clipped).toEqual([]);
    expect(layout.reachable).toBe(true);
    return layout;
}

for (const phone of [false, true]) {
    const name = phone ? 'phone' : 'desktop';

    test(`${name} Sandbox draws, varies and leaves settings and chat alone`, async ({ app }) => {
        const { page, sandbox, server, open } = await start(app, { phone });
        const settingsBefore = await live(page);
        const chatBefore = await chat(page);
        const { small } = await expectLayout(page);
        if (phone) expect(small).toEqual([]);
        await shoot(page, `${name}-empty`);

        await sandbox.locator('#qig-sandbox-prompt').fill('a [red|blue] cat');
        await action(sandbox, 'count').last().click();
        await action(sandbox, 'count').last().click();
        await action(sandbox, 'generate').click();
        await expect(thumbs(sandbox)).toHaveCount(3, { timeout: 30000 });
        await expect(action(sandbox, 'generate')).toBeVisible();
        expect(server.requests.map(request => request.prompt)).toEqual(Array(3).fill('a [red|blue] cat'));
        await expect(page.locator('#qig-popup')).toHaveCount(0);
        if (phone) expect((await expectLayout(page)).below).toBe(true);
        await expect(sandbox.locator('.qig-sandbox-picture')).toBeInViewport({ ratio: 0.95 });
        await shoot(page, `${name}-result`);

        for (const id of ['images', 'queue', 'recent', 'variations']) {
            await tab(sandbox, id).click();
            await expect(tab(sandbox, id)).toHaveAttribute('aria-selected', 'true');
            await expectLayout(page);
            if (!phone) await shoot(page, `${name}-${id}`);
        }
        await action(sandbox, 'variations').click();
        await expect(thumbs(sandbox)).toHaveCount(5, { timeout: 30000 });
        expect(server.requests.slice(3).map(request => request.prompt)).toEqual(['a red cat', 'a blue cat']);
        expect(server.requests[3].seed).toBe(server.requests[4].seed);

        // More than four pictures asks first.
        await sandbox.locator('#qig-sandbox-prompt').fill('a [red|blue|green|pink|grey] cat');
        await action(sandbox, 'variations').click();
        const confirm = page.locator('dialog.popup[open]');
        await expect(confirm).toContainText('5');
        await confirm.locator('.popup-button-cancel').click();
        await expect(confirm).toHaveCount(0);
        expect(server.requests).toHaveLength(5);
        await action(sandbox, 'variations').click();
        await confirm.locator('.popup-button-ok').click();
        await expect(thumbs(sandbox)).toHaveCount(10, { timeout: 30000 });

        expect(await live(page)).toBe(settingsBefore);
        expect(await chat(page)).toBe(chatBefore);

        // The draft survives closing the page and an immediate reload.
        await sandbox.locator('#qig-sandbox-prompt').fill('kept draft');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        await open();
        await expect(sandbox.locator('#qig-sandbox-prompt')).toHaveValue('kept draft');
    });
}

test('phone Sandbox tabs show their content above the action bar when tapped, and only then', async ({ app }) => {
    const { page, sandbox, server, open } = await start(app, { phone: true });
    const place = () => page.evaluate(() => {
        const control = [...document.querySelectorAll('.qig-sandbox-panel :is(input, select, textarea, button)')].find(element => element.getClientRects().length);
        const scroller = document.querySelector('.qig-sandbox').closest('.sb-shell-panel-scroller');
        const box = control.getBoundingClientRect();
        return { top: Math.round(box.top - scroller.getBoundingClientRect().top), bottom: Math.round(box.bottom),
            bar: Math.round(document.querySelector('.qig-sandbox-bar').getBoundingClientRect().top), scroll: Math.round(scroller.scrollTop),
            tabs: Math.round(document.querySelector('.qig-sandbox-tabs').getBoundingClientRect().top - scroller.getBoundingClientRect().top) };
    });
    const settled = async () => {
        let last = NaN;
        await expect.poll(async () => {
            const { scroll } = await place();
            const still = scroll === last;
            last = scroll;
            return still;
        }, { intervals: [150] }).toBe(true);
        return place();
    };
    const picture = sandbox.locator('.qig-sandbox-picture img');
    expect((await place()).scroll).toBe(0);
    await sandbox.locator('#qig-sandbox-prompt').fill('a cat');
    await action(sandbox, 'generate').tap();
    await expect(picture).toBeVisible();
    // The arriving picture stays in view: the page did not jump to the tabs.
    await expect(picture).toBeInViewport({ ratio: 0.95 });
    const toPicture = () => sandbox.locator('.qig-sandbox-stage').evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));

    for (const id of ['settings', 'images', 'variations', 'queue', 'recent']) {
        await toPicture();
        await tab(sandbox, id).tap();
        const seen = await settled();
        expect(seen.top, id).toBeGreaterThanOrEqual(0);
        expect(seen.bottom, id).toBeLessThanOrEqual(seen.bar);
        await shoot(page, `phone-${id}`);
    }

    // The app's own reduced motion setting moves the page at once.
    await page.evaluate(() => document.body.classList.add('reduced-motion'));
    await toPicture();
    const jumped = await page.evaluate(() => {
        const scroller = document.querySelector('.qig-sandbox').closest('.sb-shell-panel-scroller');
        const before = scroller.scrollTop;
        document.querySelector('#qig-sandbox-tab-variations').click();
        return scroller.scrollTop - before;
    });
    expect(jumped).toBeGreaterThan(100);

    // A picture that finishes while a tab is being read leaves that tab where it is.
    server.hold = true;
    await action(sandbox, 'generate').tap();
    await expect.poll(() => server.release.length).toBe(1);
    await tab(sandbox, 'variations').tap();
    const reading = await settled();
    server.release.splice(0).forEach(release => release());
    await expect(action(sandbox, 'generate')).toBeVisible();
    await expect(thumbs(sandbox)).toHaveCount(2);
    expect(Math.abs((await settled()).tabs - reading.tabs)).toBeLessThanOrEqual(2);

    // Coming back to the page restores the tab without scrolling to it.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
    await open();
    await expect(tab(sandbox, 'variations')).toHaveAttribute('aria-selected', 'true');
    expect((await settled()).scroll).toBe(0);
});

test('phone Sandbox keeps the prompt clear of the action bar on a short screen', async ({ app }) => {
    const { page, sandbox } = await start(app, { phone: true });
    await page.setViewportSize({ width: 393, height: 480 });
    const prompt = sandbox.locator('#qig-sandbox-prompt');
    await prompt.click();
    await page.keyboard.type('typed');
    const covered = await prompt.evaluate(element => {
        const box = element.getBoundingClientRect();
        const bar = document.querySelector('.qig-sandbox-bar').getBoundingClientRect();
        return { firstLine: box.top + 24, bar: bar.top, bottom: bar.bottom, height: window.innerHeight };
    });
    expect(covered.firstLine).toBeLessThan(covered.bar);
    expect(covered.bottom).toBeLessThanOrEqual(covered.height + 1);
    await shoot(page, 'phone-short');
});

test('Sandbox queue, stop and the Gallery switch', async ({ app }) => {
    const { page, sandbox, server } = await start(app);
    await sandbox.locator('#qig-sandbox-prompt').fill('first');
    server.hold = true;
    await action(sandbox, 'generate').click();
    await expect.poll(() => server.requests.length).toBe(1);
    await sandbox.locator('#qig-sandbox-prompt').fill('second');
    await action(sandbox, 'queue').click();
    await tab(sandbox, 'queue').click();
    await expect(sandbox.locator('.qig-sandbox-jobs > li')).toHaveCount(2);
    await shoot(page, 'desktop-running');
    await action(sandbox, 'stop').click();
    await expect(sandbox.locator('.qig-sandbox-paused')).toBeVisible();
    await expect.poll(() => server.interrupts).toBe(1);
    expect(server.requests).toHaveLength(1);
    server.hold = false;
    server.release.splice(0).forEach(release => release());
    await sandbox.locator('.qig-sandbox-paused [data-action="resume"]').click();
    await expect(sandbox.locator('.qig-sandbox-picture img')).toBeVisible();
    expect(server.requests.map(request => request.prompt)).toEqual(['first', 'second']);

    await expect.poll(() => gallerySize(page)).toBe(1);
    await tab(sandbox, 'settings').click();
    await sandbox.getByText('Add to Gallery').click();
    await action(sandbox, 'generate').click();
    await expect(thumbs(sandbox)).toHaveCount(2);
    expect(await gallerySize(page)).toBe(1);
});
