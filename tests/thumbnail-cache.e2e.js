/* global document, window */
// Replacing a picture shows the new one at once, after a reload and in a second browser,
// while pictures that did not change come from the browser's own copy.
import zlib from 'node:zlib';
import { devices, expect } from '@playwright/test';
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
const GREEN = [20, 200, 40];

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
        const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
        colours.add(green > 120 && red < 120 && blue < 120 ? 'green' : red > 120 && blue < 120 ? 'red' : blue > 120 && red < 120 ? 'blue' : 'other');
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
    const settings = settingsQuestion(page);
    // The settings question can open above or below the crop window. Press whichever is on top, as a person would.
    await page.removeLocatorHandler(settings);
    await expect(popup.locator('.cropper-crop-box')).toBeVisible();
    await expect(async () => {
        for (const button of [popup.locator('.popup-button-ok'), settings.getByText('Keep editing', { exact: true })]) {
            if (await button.isVisible()) await button.click({ timeout: 1000 }).catch(() => {});
        }
        await expect(popup).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 20000 });
    await keepEditing(page);
}

const settingsQuestion = page => page.locator('dialog.popup[open]').filter({ hasText: 'Settings changed on another device' });

// Two open browsers both save settings, so the app rightly asks; keep working as a person would.
const keepEditing = page => page.addLocatorHandler(settingsQuestion(page),
    question => question.getByText('Keep editing', { exact: true }).click());

// What the chat draws: its address, the label in it and whether the server was asked.
const chatPicture = (page, avatar) => page.evaluate(avatar => {
    const image = [...document.querySelectorAll('#chat .mes .avatar img')]
        .find(({ src }) => decodeURIComponent(src).includes(avatar));
    const entry = image && window.performance.getEntriesByName(image.src).at(-1);
    return { address: image?.src ?? null, label: image ? new window.URL(image.src).searchParams.get('v') : null,
        from: !entry ? 'the open page' : entry.transferSize ? 'the server' : 'the browser cache' };
}, avatar);

// Opens the large picture from the chat, checks it and closes it again.
async function zoomShows(page, avatar, colour, message, row = page.locator('#chat .mes[is_user="false"]').last()) {
    const shown = row.locator('.avatar');
    await shown.scrollIntoViewIfNeeded();
    // A cat can sleep across part of the avatar, so tap where the avatar itself is on top, as a person would.
    let position = null;
    await expect.poll(async () => position = await shown.evaluate(avatar => {
        const box = avatar.getBoundingClientRect();
        const free = [];
        for (let y = 4; y < box.height - 3; y += 4) {
            for (let x = 4; x < box.width - 3; x += 4) {
                const top = document.elementFromPoint(box.left + x, box.top + y);
                if (top && avatar.contains(top)) free.push({ x, y });
            }
        }
        // The middle of what is free, not a sliver at its edge.
        const points = Math.floor(box.width / 4) * Math.floor(box.height / 4);
        return free.length > points / 5 ? free[Math.floor(free.length / 2)] : null;
    }), { message: 'Enough of the avatar is free to tap' }).not.toBeNull();
    await shown.click({ position });
    // The page also keeps a closed copy of this window as a template, so look only at the opened one.
    const opened = page.locator('body > .zoomed_avatar');
    await shows(page, avatar, colour, message, 'body > .zoomed_avatar');
    const address = await opened.locator('img').first().getAttribute('src');
    await opened.locator('.dragClose').click();
    await expect(opened).toHaveCount(0);
    return address;
}

for (const phone of [true, false]) {
    test(`replaced pictures show at once, after a reload and in a second browser on ${phone ? 'phone' : 'desktop'}`, async ({ app, browser }) => {
        test.setTimeout(240000);
        const userAgent = devices[phone ? 'Pixel 7' : 'Desktop Chrome'].userAgent;
        const account = await app.account({ phone, seedConversation: false, contextOptions: { userAgent } });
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
            await keepEditing(page);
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
            viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, hasTouch: phone, isMobile: phone, userAgent });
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
                await zoomShows(second, account.avatar, 'blue', 'The large picture starts as the old one');
                await tab(first, 'characters', 'editor');
                await shows(first, account.avatar, 'blue', 'The editor starts with the old picture');
                await first.locator('#add_avatar_button').setInputFiles(file('new-card.png', RED));
                await confirmCrop(first);
                await shows(first, account.avatar, 'red', 'The editor shows the new picture at once');
                await first.evaluate(() => window.NeconyanShell.closeCharacters());
                await shows(first, account.avatar, 'red', 'The chat shows the new picture at once', '#chat');
                await first.evaluate(() => window.SillyTavern.getContext().reloadCurrentChat());
                await shows(first, account.avatar, 'red', 'The chat keeps the new picture when it is drawn again', '#chat');

                // Coming back to a page that stayed open asks for the current versions; the next drawing uses them.
                // An open page asks for new labels at most every 30 seconds, so the person comes back a little later than that.
                await second.evaluate(() => {
                    const now = Date.now.bind(Date);
                    Date.now = () => now() + 31000;
                });
                const versions = second.waitForResponse(response => response.url().endsWith('/thumbnail/versions'));
                await second.evaluate(() => window.dispatchEvent(new window.Event('focus')));
                const answer = await versions;
                expect(answer.ok()).toBe(true);
                const label = (await answer.json()).avatar[account.avatar];
                expect(label).toBeTruthy();
                await expect.poll(async () => {
                    await second.evaluate(() => window.SillyTavern.getContext().reloadCurrentChat());
                    return { colour: await drawn(second, account.avatar, '#chat'), ...await chatPicture(second, account.avatar) };
                }, { timeout: 20000, message: `The open second browser draws the new picture, labelled ${label}` }).toMatchObject({ colour: 'red', label });
                console.log('second browser', JSON.stringify({ label, ...await chatPicture(second, account.avatar) }));
                await zoomShows(second, account.avatar, 'red', 'The large picture is the new one too');
                await expect.poll(() => second.locator('#chat .mes[is_user="false"]').last()
                    .evaluate(row => row.style.getPropertyValue('--mes-avatar-original-url')), { message: 'Chat styles that paint the full picture get the new address' })
                    .toContain(`v=${label}`);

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

            await test.step('a regenerated thumbnail is still there after a reload', async () => {
                const settings = async (action, data = {}) => {
                    const response = await account.context.request.post(`/api/server-admin/config/thumbnail-settings/${action}`, { headers: account.headers, data });
                    expect(response.ok(), await response.text()).toBe(true);
                    return await response.json();
                };
                const listedWidth = () => first.evaluate(async avatar => {
                    const image = [...document.querySelectorAll('#rm_print_characters_block img')]
                        .find(({ src }) => src.includes('/thumbnail?') && decodeURIComponent(src).includes(avatar));
                    await image?.decode().catch(() => {});
                    return image?.naturalWidth ?? 0;
                }, account.avatar);
                const showsWidth = async (width, message) => {
                    await reload(first);
                    await tab(first, 'characters', 'characters');
                    await expect.poll(listedWidth, { timeout: 20000, message }).toBe(width);
                };
                await tab(first, 'characters', 'characters');
                await expect.poll(listedWidth, { timeout: 20000 }).toBeGreaterThan(0);
                const before = await listedWidth();
                const after = before === 120 ? 140 : 120;

                // Saved without clearing, so the existing thumbnails stay until one is made again.
                const current = await settings('get');
                const resized = ({ dimensions, ...rest }) => ({ ...rest, dimensions: { ...dimensions, avatar: [after, after * 1.5] } });
                await settings('save', { settings: resized(current.settings), mobileSettings: resized(current.mobileSettings),
                    expectedLastModifiedMs: current.lastModifiedMs, clearCache: false });
                for (let i = 0; i < 2; i++) await showsWidth(before, 'Saving the settings keeps the thumbnail');

                await openChat(first, account.avatar);
                await tab(first, 'characters', 'editor');
                const regenerated = first.waitForResponse(response => response.url().endsWith('/api/characters/regenerate-thumbnail'));
                await first.locator('#char-management-dropdown').selectOption({ label: 'Regenerate Thumbnail' });
                expect((await regenerated).ok()).toBe(true);
                for (let i = 0; i < 2; i++) await showsWidth(after, 'The regenerated thumbnail is there after a reload');
            });

            await test.step('a message zooms the picture it shows', async () => {
                // Only drawn in this page, never saved: one message with the persona's picture, one with a Scenario Note's own.
                const scenario = `data:image/png;base64,${picture(GREEN, 40, 60).toString('base64')}`;
                await second.evaluate(([persona, scenario]) => {
                    const context = window.SillyTavern.getContext();
                    context.powerUserSettings.personas[persona] = 'Cache';
                    for (const force_avatar of [`/thumbnail?type=persona&file=${persona}`, scenario]) {
                        const message = { name: 'Cache', is_user: true, is_system: false, send_date: new Date().toISOString(), mes: 'Zoom this', extra: {}, force_avatar };
                        context.chat.push(message);
                        context.addOneMessage(message);
                    }
                }, [PERSONA, scenario]);
                const rows = second.locator('#chat .mes[is_user="true"]');
                const address = new URL(await zoomShows(second, PERSONA, 'blue', 'A persona message opens the persona', rows.nth(-2)), second.url());
                expect(address.origin).toBe(new URL(second.url()).origin);
                expect(address.pathname + address.search).toMatch(/^\/User%20Avatars\/cache-persona\.png\?v=/);
                expect(await zoomShows(second, 'data:image/png', 'green', 'A Scenario Note message opens its own picture', rows.last())).toBe(scenario);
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
