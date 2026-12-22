/* global window, document, getComputedStyle */
import { acknowledgeSettingsSave, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { createMockRoleplayStore } from './roleplay-browser-fixture.js';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const avatar = fileURLToPath(new URL('../public/img/neconyan-character.png', import.meta.url));
const theme = JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico Dark.json', import.meta.url), 'utf8'));
const requestJson = request => JSON.parse((request.headers()['content-encoding'] === 'gzip'
    ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer()).toString());
const first = '/characters/Expression Cat/joy-1.png?t=1';
const second = '/characters/Expression Cat/joy-2.png?t=2';

async function fixture(page, chatStyle = 6, { waifuMode = false, expressions = {}, sprites = [{ label: 'joy', path: first }, { label: 'joy', path: second }] } = {}) {
    let envelope, settings;
    const storage = createMockRoleplayStore(() => envelope.roleplayAccount);
    const state = { saved: null, saves: 0, savedSettings: null, modelCalls: [], errors: [], groups: [], storage };
    const character = { name: 'Expression Cat', avatar: 'expression-cat.png', chat: 'expression-chat', first_mes: 'Legacy greeting',
        mes_example: '', shallow: false, tags: [], data: { name: 'Expression Cat', first_mes: 'Legacy greeting', description: '', extensions: {} } };
    page.on('pageerror', error => state.errors.push(error.message));
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        envelope ??= await (await route.fetch()).json();
        settings ??= JSON.parse(envelope.settings);
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialIndex.v1': '0' };
        Object.assign(settings.power_user, theme, { theme: theme.name, chat_display: chatStyle, waifuMode, chat_truncation: 50 });
        settings.extension_settings.expressions = { ...settings.extension_settings.expressions, api: 99, showDefault: true, ...expressions };
        settings.extension_settings.disabledExtensions = (settings.extension_settings.disabledExtensions ?? []).filter(id => !['regex', 'expressions'].includes(id));
        await route.fulfill({ json: { ...envelope, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', async route => {
        settings = requestJson(route.request());
        await acknowledgeSettingsSave(route);
        settings._settingsRevision = Number(settings._settingsRevision || 0) + 1;
        state.savedSettings = structuredClone(settings);
    });
    await page.route('**/api/characters/all', route => route.fulfill({ json: [character] }));
    await page.route('**/api/characters/chats', route => route.fulfill({ json: [{ file_name: character.chat, message_count: 1 }] }));
    await page.route('**/api/characters/edit-attribute', route => route.fulfill({ json: {} }));
    await page.route('**/api/groups/all', route => storage.readGroups(route, state.groups));
    await page.route('**/api/chats/get', route => storage.read(route));
    await page.route('**/api/chats/save', async route => {
        state.saved = requestJson(route.request()).chat;
        state.saves++;
        await storage.save(route);
    });
    await page.route('**/api/sprites/get?**', route => route.fulfill({ json: sprites }));
    await page.route(url => url.pathname.startsWith('/characters/'), route => route.fulfill({ path: avatar }));
    await page.route('**/thumbnail?**', route => route.fulfill({ path: avatar }));
    await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, async route => {
        state.modelCalls.push(route.request().url());
        await route.fulfill({ status: 503, json: {} });
    });
    await page.goto('/');
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false });
    });
    await expect(page.locator('#send_textarea')).toBeVisible();
    return state;
}

async function runSlashCommand(page, command) {
    await page.evaluate(async command => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        await executeSlashCommandsWithOptions(command);
    }, command);
}

async function selectSprite(page, file) {
    await runSlashCommand(page, `/expression-set type=sprite ${file}`);
}

async function visualNovelGeometry(page) {
    return page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const holder = document.querySelector('#expression-holder');
        const wrapper = document.querySelector('#expression-wrapper');
        return {
            sheldTop: rect('#sheld').top,
            chatTop: rect('#chat').top,
            chatHeight: rect('#chat').height,
            composerBottom: rect('#send_textarea').bottom,
            holderTop: rect('#expression-holder').top,
            holderHeight: rect('#expression-holder').height,
            holderDisplay: getComputedStyle(holder).display,
            stage: getComputedStyle(wrapper).visibility,
            viewport: window.innerHeight,
        };
    });
}

for (const [name, phone] of [['desktop', false], ['phone', true]]) {
    test.describe(`${name}`, () => {
        test.use({ serviceWorkers: 'block', viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
            hasTouch: phone, isMobile: phone,
            ...(phone ? { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36' } : {}) });
        test.setTimeout(120000);
        test('optional phone portraits follow saved expressions in every chat style', async ({ page }) => {
            const state = await fixture(page, 0);
            await selectSprite(page, 'joy-1.png');
            await expect(page.locator('#toast-container .toast')).toHaveCount(0, { timeout: 20000 });
            await page.screenshot({ path: `../screenshots/expressions-display-${name}-before.png`, animations: 'disabled' });
            await page.evaluate(() => window.NeconyanShell.openExtensionSettings('expressions'));
            const toggle = page.locator('#expressions_mobile_portraits');
            await page.locator('#expression_tab_display').click();
            await expect(toggle).toBeVisible();
            // On by itself for a character with sprites; the click saves it as an explicit choice.
            await expect(toggle).toBeChecked();
            await toggle.uncheck();
            await toggle.check();
            await page.screenshot({ path: `../screenshots/expressions-display-${name}-setting.png`, animations: 'disabled' });
            await page.evaluate(() => window.NeconyanShell.closeWorkspace());
            await expect(toggle).toBeHidden();
            await expect(page.locator('[data-ui-closing]')).toHaveCount(0);
            const portrait = page.locator('#chat .mes[mesid="0"] .neconyan-mobile-expression img');
            if (!phone) {
                await expect(portrait).toHaveCount(0);
                await page.screenshot({ path: '../screenshots/expressions-display-desktop-after.png', animations: 'disabled' });
                await page.setViewportSize({ width: 393, height: 852 });
            }
            for (let style = 0; style <= 12; style++) {
                await page.locator('#chat_display').selectOption(String(style), { force: true });
                if (style === 6) {
                    await expect(portrait).toHaveCount(0);
                    await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toBeVisible();
                    continue;
                }
                await expect(portrait).toBeVisible();
                await expect(portrait).toHaveAttribute('src', first);
                const geometry = await portrait.evaluate(image => {
                    const rect = image.getBoundingClientRect();
                    const words = document.createRange();
                    words.selectNodeContents(image.closest('.mes_block').querySelector('.mes_text p'));
                    const text = words.getClientRects()[0];
                    const holder = image.parentElement.getBoundingClientRect();
                    return { holderWidth: holder.width, holderRight: holder.right, textLeft: text.left, fit: getComputedStyle(image).objectFit, left: rect.left, right: rect.right,
                        height: rect.height, bottom: rect.bottom, textTop: text.top,
                        overflow: document.documentElement.scrollWidth > window.innerWidth };
                });
                expect(geometry.fit, `style ${style}`).toBe('contain');
                expect(geometry.height, `style ${style}`).toBeGreaterThan(80);
                expect(geometry.holderWidth, `style ${style}`).toBeGreaterThanOrEqual(80);
                // The text starts beside the picture, not over or under it.
                expect(geometry.textLeft, `style ${style}`).toBeGreaterThanOrEqual(geometry.holderRight);
                expect(geometry.left, `style ${style}`).toBeGreaterThanOrEqual(0);
                expect(geometry.right, `style ${style}`).toBeLessThanOrEqual(393);
                expect(geometry.textTop, `style ${style}`).toBeLessThan(geometry.bottom);
                expect(geometry.overflow, `style ${style}`).toBe(false);
                if (phone && [0, 3, 10].includes(style)) await page.screenshot({ path: `../screenshots/expressions-display-phone-style-${style}-after.png` });
            }
            await page.locator('#chat_display').selectOption('0', { force: true });
            await selectSprite(page, 'joy-2.png');
            await expect(portrait).toHaveAttribute('src', second);
            // Chat-style changes debounce the same settings save as this option.
            // Reload only once the server has acknowledged the actual selection.
            await expect.poll(() => state.savedSettings?.extension_settings?.expressions?.mobilePortraits).toBe(true);
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
            await page.evaluate(async () => window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false }));
            await expect(portrait).toHaveAttribute('src', second);
            await expect(portrait).toBeVisible();
            await page.setViewportSize({ width: 1280, height: 900 });
            await expect(portrait).toHaveCount(0);
            await page.setViewportSize({ width: 393, height: 852 });
            await expect(portrait).toBeVisible();
            await page.route(url => url.pathname.endsWith('/missing.png'), route => route.fulfill({ status: 404, body: '' }));
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.recordMessageExpression(core.captureExpressionTarget(core.chat[0]), '/characters/Expression Cat/missing.png');
            });
            await expect(page.locator('#chat .neconyan-mobile-expression')).toBeHidden();
            await selectSprite(page, 'joy-2.png');
            await expect(portrait).toBeVisible();
            await page.evaluate(() => window.NeconyanShell.openExtensionSettings('expressions'));
            await expect(toggle).toBeChecked();
            await toggle.uncheck();
            await page.evaluate(() => window.NeconyanShell.closeWorkspace());
            await expect(portrait).toHaveCount(0);
            await page.locator('#chat_display').selectOption('6', { force: true });
            await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toBeVisible();
            expect(state.modelCalls).toEqual([]);
            expect(state.errors).toEqual([]);
        });

        test('Visual Novel Mode puts the sprite above a shorter chat in Ripple and Flat', async ({ page }) => {
            const state = await fixture(page, 6);
            await selectSprite(page, 'joy-1.png');
            for (const style of ['6', '0']) {
                await page.locator('#chat_display').selectOption(style, { force: true });
                await expect(page.locator('body')).toHaveClass(style === '6' ? /\bripplestyle\b/ : /\bflatchat\b/);
                const off = await visualNovelGeometry(page);
                if (style === '6') expect(off.stage).toBe('hidden');

                await runSlashCommand(page, '/vn');
                await expect(page.locator('body')).toHaveClass(/\bwaifuMode\b/);
                await expect(page.locator('#waifuMode')).toBeChecked();
                await expect.poll(() => state.savedSettings?.power_user?.waifuMode).toBe(true);
                await expect.poll(async () => (await visualNovelGeometry(page)).chatHeight).toBeLessThan(off.chatHeight * 0.6);
                const on = await visualNovelGeometry(page);
                expect(on.stage, `style ${style}`).toBe('visible');
                expect(on.holderDisplay, `style ${style}`).not.toBe('none');
                expect(on.holderHeight, `style ${style}`).toBeGreaterThan(on.viewport * 0.5);
                // The sprite owns the top of the screen and the chat sits below its face.
                expect(on.holderTop, `style ${style}`).toBeLessThan(on.chatTop - 100);
                expect(on.composerBottom, `style ${style}`).toBeLessThanOrEqual(on.viewport);
                if (!phone) expect(on.sheldTop, `style ${style}`).toBeGreaterThan(on.viewport * 0.5);
                if (style === '6') await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toBeVisible();
                await page.screenshot({ path: `../screenshots/visual-novel-${name}-style-${style}.png`, animations: 'disabled' });

                await runSlashCommand(page, '/vn');
                await expect(page.locator('body')).not.toHaveClass(/\bwaifuMode\b/);
                await expect.poll(() => state.savedSettings?.power_user?.waifuMode).toBe(false);
                await expect.poll(async () => (await visualNovelGeometry(page)).chatHeight).toBeGreaterThan(off.chatHeight - 2);
            }
            expect(state.modelCalls).toEqual([]);
            expect(state.errors).toEqual([]);
        });

        test('Fine-tuning opens existing controls and Ripple preserves exact message/swipe history', async ({ page }, info) => {
            const state = await fixture(page);
            for (const [route, control] of [['regex', '#open_regex_editor'], ['expressions', '#expression_panel_sprites']]) {
                if (phone) await page.locator('#sb-hamburger').tap();
                const button = page.locator(`#neconyan-workspace-rail [data-neconyan-route="${route}"]`);
                await button.click();
                await expect(page.locator(control)).toBeVisible();
                if (phone) await expect(page.locator('body')).not.toHaveClass(/neconyan-rail-drawer-open/);
            }
            await page.evaluate(() => window.NeconyanShell.closeWorkspace());
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const context = window.SillyTavern.getContext();
                core.cancelDebouncedChatSave();
                context.chat.splice(0, context.chat.length, { name: 'Expression Cat', is_user: false, is_system: false,
                    mes: 'First reply.\n\n'.repeat(40), send_date: Date.now(), extra: {} });
                await core.redisplayChat();
            });
            await selectSprite(page, 'joy-1.png');
            await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toHaveAttribute('src', first);
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const context = window.SillyTavern.getContext();
                context.chat.push({ name: 'Expression Cat', is_user: false, is_system: false, mes: 'Second reply.', send_date: Date.now(), extra: {} });
                await core.redisplayChat();
            });
            await selectSprite(page, 'joy-2.png');
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveAttribute('src', second);
            await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toHaveAttribute('src', first);
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const message = core.chat[1];
                message.swipes.push('Alternative reply.');
                message.swipe_info.push({ extra: {} });
                message.swipe_id = 1;
                core.syncSwipeToMes(1);
                await core.redisplayChat();
            });
            // With classification off, a new swipe inherits the previous message's
            // expression. Its sibling swipe must retain its own selected image.
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveAttribute('src', first, { timeout: 10000 });
            await selectSprite(page, 'joy-1.png');
            await page.evaluate(async () => {
                const core = await import('/script.js');
                core.chat[1].swipe_id = 0;
                core.syncSwipeToMes(1);
                await core.redisplayChat();
                await core.saveChatConditional({ throwOnError: true });
            });
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveAttribute('src', second);
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
            await page.evaluate(async () => window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false }));
            await expect(page.locator('#chat .mes[mesid="1"] .avatar')).toHaveClass(/has-expression/);
            const geometry = await page.evaluate(() => {
                const image = document.querySelector('#chat .mes[mesid="1"] .neconyan-expression-avatar');
                const rect = image.getBoundingClientRect();
                const frame = image.parentElement.getBoundingClientRect();
                const style = getComputedStyle(image);
                return { fit: style.objectFit, position: style.objectPosition, left: rect.left, right: rect.right, width: rect.width,
                    top: rect.top, height: rect.height, frameTop: frame.top, frameWidth: frame.width, frameHeight: frame.height,
                    sheldTop: document.querySelector('#sheld').getBoundingClientRect().top,
                    floating: getComputedStyle(document.querySelector('#expression-wrapper')).visibility,
                    sticky: getComputedStyle(document.querySelector('#chat .mesAvatarWrapper')).position };
            });
            // The expression fills the avatar frame like a normal avatar, pinned to the top
            // so square sprites keep the face instead of shrinking to the frame width.
            expect(geometry.fit).toBe('cover');
            expect(geometry.position).toBe('50% 0px');
            expect(Math.abs(geometry.top - geometry.frameTop)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry.width - geometry.frameWidth)).toBeLessThanOrEqual(1);
            expect(Math.abs(geometry.height - geometry.frameHeight)).toBeLessThanOrEqual(1);
            expect(geometry.height).toBeGreaterThan(geometry.width);
            expect(geometry.width).toBeGreaterThan(0);
            expect(geometry.left).toBeGreaterThanOrEqual(0);
            expect(geometry.right).toBeLessThanOrEqual(phone ? 393 : 1280);
            expect(geometry.sheldTop).toBeLessThan(200);
            expect(geometry.floating).toBe('hidden');
            if (phone) expect(geometry.sticky).toBe('sticky');
            await page.screenshot({ path: info.outputPath('ripple-history.png') });
            await page.evaluate(() => { document.body.classList.remove('ripplestyle'); document.dispatchEvent(new Event('sb:chat-style-updated')); });
            await expect(page.locator('#chat .neconyan-expression-avatar')).toHaveCount(0);
            await page.evaluate(() => { document.body.classList.add('ripplestyle'); document.dispatchEvent(new Event('sb:chat-style-updated')); });
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveAttribute('src', second);
            expect(state.saved[2].swipe_info[1].extra.neconyanExpression.src).toBe(first);

            // Missing historical artwork falls back without deleting the saved selection.
            await page.route(url => url.pathname.endsWith('/missing.png'), route => route.fulfill({ status: 404, body: '' }));
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.recordMessageExpression(core.captureExpressionTarget(core.chat[1]), '/characters/Expression Cat/missing.png');
            });
            await expect(page.locator('#chat .mes[mesid="1"] .avatar')).not.toHaveClass(/has-expression/);
            await expect(page.locator('#chat .mes[mesid="1"] .avatar img:not(.neconyan-expression-avatar)')).toBeVisible();
            await selectSprite(page, '#reset');
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveCount(0);

            let classifications = 0;
            await page.route('**/api/extra/classify/labels', route => route.fulfill({ json: { labels: ['joy'] } }));
            await page.route('**/api/extra/classify', async route => {
                classifications++;
                await route.fulfill({ json: { classification: [{ label: 'joy', score: 1 }] } });
            });
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const { extension_settings } = await import('/scripts/extensions.js');
                extension_settings.expressions.api = 0;
                extension_settings.expressions.translate = false;
                core.chat.push({ name: 'Expression Cat', is_user: false, is_system: false, mes: 'New automatic reply.', send_date: Date.now(), extra: {} });
                await core.redisplayChat();
            });
            await expect(page.locator('#chat .mes[mesid="2"] .avatar')).toHaveClass(/has-expression/, { timeout: 15000 });
            expect(classifications).toBe(1);
            // A second identical reply still receives its own saved selection.
            await page.evaluate(async () => {
                const core = await import('/script.js');
                core.chat.push({ name: 'Expression Cat', is_user: false, is_system: false, mes: 'New automatic reply.', send_date: Date.now(), extra: {} });
                await core.redisplayChat();
            });
            await expect(page.locator('#chat .mes[mesid="3"] .avatar')).toHaveClass(/has-expression/, { timeout: 15000 });
            expect(classifications).toBe(2);

            // Same-name group members retain separate avatar identities, including Visual Novel mode.
            const groupMessages = ['expression-cat.png', 'other-cat.png'].map((original_avatar, index) => ({
                name: 'Expression Cat', original_avatar, force_avatar: `/thumbnail?type=avatar&file=${original_avatar}`,
                is_user: false, is_system: false, mes: `Group reply ${index}`, send_date: Date.now(), extra: {},
            }));
            await page.route('**/api/chats/group/info', route => route.fulfill({ json: {} }));
            await page.route('**/api/chats/group/get', route => state.storage.read(route, [{ chat_metadata: { tainted: true } }, ...groupMessages]));
            await page.route('**/api/chats/group/save', route => state.storage.save(route));
            await page.route('**/api/groups/edit', route => state.storage.saveGroup(route));
            state.groups.push({ id: 'expression-group', name: 'Expression group', members: ['expression-cat.png', 'other-cat.png'],
                disabled_members: [], chat_id: 'group-history', chats: ['group-history'], chat_metadata: {}, past_metadata: {} });
            await runSlashCommand(page, '/vn');
            await expect(page.locator('body')).toHaveClass(/\bwaifuMode\b/);
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const { getGroups, openGroupById } = await import('/scripts/group-chats.js');
                const { extension_settings } = await import('/scripts/extensions.js');
                extension_settings.expressions.api = 99;
                core.characters.push({ ...structuredClone(core.characters[0]), avatar: 'other-cat.png' });
                await getGroups();
                await openGroupById('expression-group', { switchMenu: false });
                await core.recordMessageExpression(core.captureExpressionTarget(core.chat[0]), '/characters/Expression Cat/joy-1.png?t=1');
            });
            await selectSprite(page, 'joy-2.png');
            await expect(page.locator('#chat .mes[mesid="0"] .neconyan-expression-avatar')).toHaveAttribute('src', first);
            await expect(page.locator('#chat .mes[mesid="1"] .neconyan-expression-avatar')).toHaveAttribute('src', second);
            expect(await page.evaluate(() => window.SillyTavern.getContext().chat.map(message => message.extra.neconyanExpression.avatar)))
                .toEqual(['expression-cat.png', 'other-cat.png']);
            // Visual Novel Mode keeps its stage in Ripple instead of being silently ignored.
            expect(await page.locator('#visual-novel-wrapper').evaluate(element => getComputedStyle(element).visibility)).toBe('visible');
            expect(state.modelCalls).toEqual([]);
            expect(state.errors).toEqual([]);
        });
    });
}

test.describe('phone sprite controls', () => {
    test.use({ serviceWorkers: 'block', viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
    test.setTimeout(120000);

    const phoneChoice = page => page.evaluate(() => {
        const { mobilePortraitSize, mobilePortraitSide } = window.SillyTavern.getContext().extensionSettings.expressions;
        return { size: mobilePortraitSize, side: mobilePortraitSide };
    });
    async function drag(page, distance) {
        const box = await page.locator('.neconyan-sprite-handle').boundingBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + distance / 2, y, { steps: 3 });
        await page.mouse.move(x + distance, y, { steps: 3 });
        await page.mouse.up();
    }

    test('a tap offers resizing and sides, and the choice is kept', async ({ page }) => {
        const state = await fixture(page, 0);
        await selectSprite(page, 'joy-1.png');
        const portrait = page.locator('#chat .mes[mesid="0"] .neconyan-mobile-expression');
        const handle = page.locator('.neconyan-sprite-handle');
        const bar = page.locator('.neconyan-sprite-bar');
        await expect(portrait).toBeVisible();
        await expect(page.locator('#toast-container .toast')).toHaveCount(0, { timeout: 20000 });
        const width = async () => (await portrait.boundingBox()).width;
        const initial = await width();
        await portrait.tap({ position: { x: 20, y: 20 } });
        await expect(handle).toBeVisible();
        for (const control of [handle, ...await bar.locator('button').all()]) {
            const box = await control.boundingBox();
            expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(393);
        }
        // Past the room beside the text, the saved size is the one on screen, so the handle never feels stuck.
        await drag(page, 200);
        const widest = await width();
        // Sizes are whole percentages, so allow for the rounding.
        expect(widest).toBeGreaterThanOrEqual(initial - 2);
        expect(Math.abs((await phoneChoice(page)).size - widest / 3.93)).toBeLessThanOrEqual(1);
        await drag(page, -12);
        expect(await width()).toBeLessThan(widest - 6);
        await drag(page, -300);
        expect((await phoneChoice(page)).size).toBe(16);
        const smallest = await width();
        await drag(page, 24);
        expect(await width()).toBeGreaterThan(smallest + 15);
        await drag(page, -300);
        await bar.getByText('Right', { exact: true }).tap();
        expect((await phoneChoice(page)).side).toBe('right');
        await drag(page, -40);
        expect((await phoneChoice(page)).size).toBeGreaterThan(20);
        const beforeKey = (await phoneChoice(page)).size;
        await handle.press('ArrowRight');
        const afterKey = (await phoneChoice(page)).size;
        expect(afterKey).toBeLessThan(beforeKey);
        await handle.press('ArrowLeft');
        expect((await phoneChoice(page)).size).toBeGreaterThan(afterKey);
        await bar.getByText('Done', { exact: true }).tap();
        await expect(handle).toHaveCount(0);
        await portrait.tap({ position: { x: 20, y: 20 } });
        await expect(handle).toBeVisible();
        await page.locator('#send_textarea').focus();
        await expect(handle).toHaveCount(0);
        const chosen = await phoneChoice(page);
        await expect.poll(() => state.savedSettings?.extension_settings?.expressions?.mobilePortraitSize).toBe(chosen.size);
        expect(state.savedSettings.extension_settings.expressions.mobilePortraitSide).toBe('right');
        expect(state.savedSettings.extension_settings.expressions.mobilePortraits).toBeUndefined();
        expect(state.errors).toEqual([]);
    });

    test('dragging restyles the messages near the screen, and the whole chat only once', async ({ page }) => {
        await fixture(page, 0);
        await selectSprite(page, 'joy-1.png');
        const portrait = page.locator('#chat .mes[mesid="0"] .neconyan-mobile-expression');
        await portrait.tap({ position: { x: 20, y: 20 } });
        const before = (await portrait.boundingBox()).width;
        await page.evaluate(() => {
            window.wideStyleWrites = 0;
            const observer = new window.MutationObserver(records => { window.wideStyleWrites += records.length; });
            for (const node of [document.documentElement, document.body, document.querySelector('#chat')]) observer.observe(node, { attributeFilter: ['style'] });
        });
        const box = await page.locator('.neconyan-sprite-handle').boundingBox();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let step = 1; step <= 6; step++) {
            await page.mouse.move(x - step * 5, y);
            await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))));
        }
        const during = await page.evaluate(() => window.wideStyleWrites);
        const dragged = (await portrait.boundingBox()).width;
        await page.mouse.up();
        expect(during).toBe(0);
        expect(dragged).toBeLessThan(before - 15);
        expect(Math.abs((await portrait.boundingBox()).width - dragged)).toBeLessThanOrEqual(2);
        expect(await page.locator('#chat .mes_block[style*="--nn-phone-sprite-width"]').count()).toBe(0);
    });

    test('an explicit off stays off for a character with sprites', async ({ page }) => {
        await fixture(page, 0, { expressions: { mobilePortraits: false } });
        await selectSprite(page, 'joy-1.png');
        await expect(page.locator('#expression-image')).toHaveAttribute('src', /joy-1/);
        await expect(page.locator('body')).not.toHaveClass(/neconyan-mobile-expressions/);
        await expect(page.locator('#chat .neconyan-mobile-expression')).toHaveCount(0);
    });

    test('a character without sprites leaves the automatic switch off', async ({ page }) => {
        await fixture(page, 0, { sprites: [] });
        await page.evaluate(() => window.NeconyanShell.openExtensionSettings('expressions'));
        await page.locator('#expression_tab_display').tap();
        await expect(page.locator('#expressions_mobile_portraits')).not.toBeChecked();
        await expect(page.locator('body')).not.toHaveClass(/neconyan-mobile-expressions/);
    });

    test('Meownuscript hides phone sprites and closes their controls without changing the saved setting', async ({ page }) => {
        const state = await fixture(page, 0);
        await selectSprite(page, 'joy-1.png');
        const portrait = page.locator('#chat .mes[mesid="0"] .neconyan-mobile-expression');
        const handle = page.locator('.neconyan-sprite-handle');
        const bar = page.locator('.neconyan-sprite-bar');
        await expect(portrait).toBeVisible();
        await portrait.tap({ position: { x: 20, y: 20 } });
        await expect(handle).toBeVisible();
        await expect(bar).toBeVisible();

        await page.evaluate(() => window.NeconyanShell.activateMode('story'));
        await expect(page.locator('body')).toHaveClass(/neco-own-surface/);
        await expect(page.locator('body')).not.toHaveClass(/neconyan-mobile-expressions/);
        await expect(page.locator('#chat .neconyan-mobile-expression')).toHaveCount(0);
        await expect(handle).toHaveCount(0);
        await expect(bar).toHaveCount(0);

        await page.locator('#sbstory-start-convert').tap();
        await expect(page.locator('body')).toHaveClass(/sbstory/);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toBeVisible();
        await expect(page.locator('body')).not.toHaveClass(/neconyan-mobile-expressions/);
        await expect(page.locator('#chat .neconyan-mobile-expression')).toHaveCount(0);
        await expect(handle).toHaveCount(0);
        await expect(bar).toHaveCount(0);
        expect(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.expressions.mobilePortraits)).toBeUndefined();

        await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
        await expect(page.locator('body')).not.toHaveClass(/neco-own-surface/);
        await expect(page.locator('body')).toHaveClass(/neconyan-mobile-expressions/);
        await expect(portrait).toBeVisible();
        await expect(handle).toHaveCount(0);
        await expect(bar).toHaveCount(0);
        expect(state.errors).toEqual([]);
    });

    test('Meownuscript hides phone sprites even when switched on explicitly', async ({ page }) => {
        const state = await fixture(page, 0, { expressions: { mobilePortraits: true } });
        await selectSprite(page, 'joy-1.png');
        const portrait = page.locator('#chat .mes[mesid="0"] .neconyan-mobile-expression');
        await expect(portrait).toBeVisible();

        await page.evaluate(() => window.NeconyanShell.activateMode('story'));
        await page.locator('#sbstory-start-convert').tap();
        await expect(page.locator('body')).toHaveClass(/neco-own-surface/);
        await expect(page.locator('body')).not.toHaveClass(/neconyan-mobile-expressions/);
        await expect(page.locator('#chat .neconyan-mobile-expression')).toHaveCount(0);
        expect(await page.evaluate(() => window.SillyTavern.getContext().extensionSettings.expressions.mobilePortraits)).toBe(true);

        await page.evaluate(() => window.NeconyanShell.activateMode('roleplay'));
        await expect(page.locator('body')).toHaveClass(/neconyan-mobile-expressions/);
        await expect(portrait).toBeVisible();
        expect(state.errors).toEqual([]);
    });
});
