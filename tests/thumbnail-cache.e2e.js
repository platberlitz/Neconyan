/* global document, window */
// Replacing a picture shows the new one at once, after a reload and in a second browser,
// while pictures that did not change come from the browser's own copy.
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import { test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';

const PERSONA = 'cache-persona.png';
const BACKGROUND = 'cache-background.png';

function picture([red, green, blue], width = 400, height = 600) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([red, green, blue]))]);
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

const file = (name, colour) => ({ name, mimeType: 'image/png', buffer: picture(colour) });
const BLUE = [20, 40, 220];
const RED = [220, 30, 30];

// The colours of every drawn picture of this file inside the given part of the page.
const drawn = (page, name, within = 'body') => page.evaluate(async ({ name, within }) => {
    const colours = new Set();
    for (const image of document.querySelectorAll(`${within} img`)) {
        if (!decodeURIComponent(image.src).includes(name) || !image.getClientRects().length) continue;
        try { await image.decode(); } catch { colours.add('unreadable'); continue; }
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, 1, 1);
        const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
        colours.add(red > 120 && blue < 120 ? 'red' : blue > 120 && red < 120 ? 'blue' : 'other');
    }
    return [...colours].sort().join(' and ') || 'nothing drawn';
}, { name, within });

const shows = (page, name, colour, message, within) =>
    expect.poll(() => drawn(page, name, within), { timeout: 20000, message }).toBe(colour);

// The gallery paints its pictures as CSS backgrounds, so load the address it uses.
const backgroundColour = page => page.evaluate(async name => {
    const tile = [...document.querySelectorAll('#bg_menu_content .bg_example')].find(element => element.getAttribute('bgfile') === name);
    // Tiles load their picture only once they are near the screen.
    tile?.scrollIntoView({ block: 'center' });
    const painted = tile && [tile, ...tile.querySelectorAll('*')]
        .map(element => element.tagName === 'IMG' ? element.src : /url\("([^"]+)"\)/.exec(window.getComputedStyle(element).backgroundImage)?.[1])
        .find(address => address?.includes('/thumbnail?'));
    if (!painted) return 'nothing drawn';
    const image = new window.Image();
    image.src = painted;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
    return red > 120 && blue < 120 ? 'red' : blue > 120 && red < 120 ? 'blue' : 'other';
}, BACKGROUND);

async function ready(page) {
    await page.waitForFunction(() => window.thumbnailCacheReady === true, undefined, { timeout: 60000 });
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible()) {
        await skip.click();
        await expect(page.locator('#neconyan-tour-coachmark')).toHaveCount(0);
    }
}

async function reload(page) {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page);
}

const tab = (page, side, name) => page.evaluate(([side, name]) => { window.NeconyanShell.openTab(side, name); }, [side, name]);

async function openChat(page, avatar) {
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar));
        window.NeconyanShell.closeCharacters();
    }, avatar);
}

async function confirmCrop(page) {
    const popup = page.locator('dialog.popup[open]').filter({ has: page.locator('.cropper-container') });
    await expect(popup.locator('.cropper-crop-box')).toBeVisible();
    await popup.locator('.popup-button-ok').click();
    await expect(popup).toHaveCount(0);
}

for (const phone of [true, false]) {
    test(`replaced pictures show at once, after a reload and in a second browser on ${phone ? 'phone' : 'desktop'}`, async ({ app, browser }) => {
        test.setTimeout(240000);
        const account = await app.account({ phone, seedConversation: false });
        const upload = async (route, multipart) => {
            const response = await account.context.request.post(route, { headers: account.headers, multipart });
            expect(response.ok(), `${route}: ${await response.text()}`).toBe(true);
        };
        await upload('/api/characters/edit-avatar', { avatar_url: account.avatar, avatar: file('card.png', BLUE) });
        await upload('/api/avatars/upload', { overwrite_name: PERSONA, avatar: file('persona.png', BLUE) });
        await upload('/api/backgrounds/upload', { avatar: file(BACKGROUND, BLUE) });

        // These pages carry no request interception, which would switch the browser's cache off.
        const errors = [];
        const visit = async context => {
            const page = await context.newPage();
            page.setDefaultTimeout(20000);
            page.on('pageerror', error => errors.push(error.message));
            // Two open browsers both save settings, so the app rightly asks; keep working as a person would.
            await page.addLocatorHandler(page.locator('dialog.popup[open]').filter({ hasText: 'Settings changed on another device' }),
                question => question.getByText('Keep editing', { exact: true }).click());
            await page.addInitScript(() => {
                window.addEventListener('neconyan:ready', () => { window.thumbnailCacheReady = true; }, { once: true });
                window.performance.setResourceTimingBufferSize(5000);
            });
            await page.goto(app.url, { waitUntil: 'domcontentloaded' });
            await ready(page);
            return page;
        };
        const first = await visit(account.context);
        await waitForAgentsFirstStart(first);
        const other = await browser.newContext({ baseURL: app.url, serviceWorkers: 'block', reducedMotion: 'reduce',
            viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, hasTouch: phone, isMobile: phone });
        try {
            const { token } = await (await other.request.get('/csrf-token')).json();
            const login = await other.request.post('/api/users/login', { headers: { 'X-CSRF-Token': token }, data: { handle: 'default-user', password: '' } });
            expect(login.ok()).toBe(true);
            const second = await visit(other);

            await test.step('character card', async () => {
                for (const page of [first, second]) {
                    await openChat(page, account.avatar);
                    await shows(page, account.avatar, 'blue', 'The chat starts with the old picture', '#chat');
                }
                await tab(first, 'characters', 'editor');
                await shows(first, account.avatar, 'blue', 'The editor starts with the old picture');
                await first.locator('#add_avatar_button').setInputFiles(file('new-card.png', RED));
                await confirmCrop(first);
                await shows(first, account.avatar, 'red', 'The editor shows the new picture at once');
                await first.evaluate(() => window.NeconyanShell.closeCharacters());
                await shows(first, account.avatar, 'red', 'The chat shows the new picture at once', '#chat');

                // Coming back to a page that stayed open asks for the current versions; the next drawing uses them.
                // An open page asks for new labels at most every 30 seconds, so the person comes back a little later than that.
                await second.evaluate(() => {
                    const now = Date.now.bind(Date);
                    Date.now = () => now() + 31000;
                });
                const versions = second.waitForResponse(response => response.url().endsWith('/thumbnail/versions'));
                await second.evaluate(() => window.dispatchEvent(new window.Event('focus')));
                expect((await versions).ok()).toBe(true);
                await expect.poll(async () => {
                    await second.evaluate(() => window.SillyTavern.getContext().reloadCurrentChat());
                    return drawn(second, account.avatar, '#chat');
                }, { timeout: 20000, message: 'The open second browser draws the new picture' }).toBe('red');

                for (const page of [second, first]) {
                    await reload(page);
                    await openChat(page, account.avatar);
                    await shows(page, account.avatar, 'red', 'The new picture is there after a reload', '#chat');
                }
            });

            await test.step('unchanged pictures come from the browser after a reload', async () => {
                await reload(first);
                await openChat(first, account.avatar);
                await shows(first, account.avatar, 'red', 'The picture is drawn again', '#chat');
                const sizes = await first.evaluate(avatar => window.performance.getEntriesByType('resource')
                    .filter(({ name }) => name.includes('/thumbnail?') && name.includes('&v=') && decodeURIComponent(name).includes(avatar))
                    .map(entry => ({ sent: entry.transferSize, picture: entry.decodedBodySize })), account.avatar);
                expect(sizes.length).toBeGreaterThan(0);
                for (const size of sizes) {
                    expect(size.sent, 'Nothing was asked of the server').toBe(0);
                    expect(size.picture).toBeGreaterThan(0);
                }
            });

            await test.step('persona', async () => {
                await tab(first, 'characters', 'persona');
                await shows(first, PERSONA, 'blue', 'The persona starts with the old picture');
                await first.locator(`#user_avatar_block .avatar-container[data-avatar-id="${PERSONA}"]`).click();
                const chooser = first.waitForEvent('filechooser');
                await first.locator('#persona_set_image_button').click();
                await (await chooser).setFiles(file('new-persona.png', RED));
                await confirmCrop(first);
                await shows(first, PERSONA, 'red', 'The persona shows the new picture at once');
                for (const page of [second, first]) {
                    await reload(page);
                    await tab(page, 'characters', 'persona');
                    await shows(page, PERSONA, 'red', 'The new persona picture is there after a reload');
                }
            });

            await test.step('background', async () => {
                await tab(first, 'right', 'background');
                await expect.poll(() => backgroundColour(first), { timeout: 20000 }).toBe('blue');
                await first.locator('#add_bg_button').setInputFiles(file(BACKGROUND, RED));
                await expect.poll(() => backgroundColour(first), { timeout: 20000, message: 'The gallery shows the new background at once' }).toBe('red');
                for (const page of [second, first]) {
                    await reload(page);
                    await tab(page, 'right', 'background');
                    await expect.poll(() => backgroundColour(page), { timeout: 20000, message: 'The new background is there after a reload' }).toBe('red');
                }
            });
            expect(errors).toEqual([]);
        } finally {
            await other.close();
        }
    });
}
