/* global window, document, getComputedStyle */
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { acknowledgeSettingsSave, isScopedSettingsRead, settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { createMockRoleplayStore } from './roleplay-browser-fixture.js';
import { waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';

const avatar = fileURLToPath(new URL('../public/img/neconyan-character.png', import.meta.url));
const theme = JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico Dark.json', import.meta.url), 'utf8'));
const requestJson = request => JSON.parse((request.headers()['content-encoding'] === 'gzip'
    ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer()).toString());

// A settings read sent just before a test ends is still being fetched when the context closes.
test.afterEach(async ({ page }) => page.unrouteAll({ behavior: 'wait' }));

async function fixture(page, palette = theme, preferences = {}) {
    let settings;
    const envelope = Promise.withResolvers();
    const storage = createMockRoleplayStore(async () => (await envelope.promise).roleplayAccount);
    const character = { name: 'Mira and Sol', avatar: 'mira-and-sol.png', chat: 'expressions-workspace', first_mes: 'Mira: Hello!',
        mes_example: '', shallow: false, tags: [], data: { name: 'Mira and Sol', first_mes: 'Mira: Hello!',
            description: 'Mira has silver hair. Sol has red hair.', extensions: {} } };
    const state = { character, errors: [], folders: [], failSave: false, spriteNames: ['joy.png', 'neutral.png'], uploads: [], uploadFolders: [], uploadSizes: [], exports: [], draws: [], hold: false, jobs: [], controls: [], savedSettings: null };
    page.on('pageerror', error => state.errors.push(error.message));
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const data = await (await route.fetch()).json();
        envelope.resolve(data);
        const firstLoad = !settings;
        settings ??= JSON.parse(data.settings);
        settings.firstRun = false;
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
        // Other suites persist Shell Styles with translucent/gradient buttons.
        // This fixture measures the opaque Calico palette, so own both appearance settings.
        Object.assign(settings.power_user, palette, { theme: palette.name, neconyan_shell_style: 'calico', chat_display: preferences.chat_display ?? 6 });
        if (firstLoad) Object.assign(settings.power_user, preferences);
        settings.power_user.personas = { 'robin.png': 'Robin', 'robin-alt.png': 'Robin' };
        settings.power_user.persona_descriptions = { 'robin.png': { description: 'Blue eyes and a green coat.' }, 'robin-alt.png': { description: 'Red hair and a blue jacket.' } };
        settings.extension_settings.expressions = { ...settings.extension_settings.expressions, api: 99, showDefault: true };
        settings.extension_settings.disabledExtensions = (settings.extension_settings.disabledExtensions ?? []).filter(id => id !== 'expressions');
        await route.fulfill({ json: { ...data, settings: JSON.stringify(settings) } });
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
    await page.route('**/api/characters/merge-attributes', route => {
        if (state.failSave) return route.fulfill({ status: 500, json: {} });
        Object.assign(character.data.extensions, requestJson(route.request()).data.extensions);
        return route.fulfill({ json: {} });
    });
    await page.route('**/api/groups/all', route => storage.readGroups(route, []));
    await page.route('**/api/chats/get', route => storage.read(route));
    await page.route('**/api/chats/save', async route => {
        await storage.save(route);
        state.savedChat = requestJson(route.request()).chat;
    });
    await page.route('**/api/sprites/get?**', route => {
        const folder = new URL(route.request().url()).searchParams.get('name');
        state.folders.push(folder);
        return route.fulfill({ json: state.spriteNames.map(filename => ({ label: filename.split(/[.-]/)[0], path: `/characters/${folder}/${filename}` })) });
    });
    await page.route('**/api/sprites/upload', route => {
        const bytes = route.request().postDataBuffer(), body = bytes.toString();
        const png = bytes.indexOf(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        if (png >= 0) state.uploadSizes.push([bytes.readUInt32BE(png + 16), bytes.readUInt32BE(png + 20)]);
        const spriteName = body.match(/name="spriteName"\r\n\r\n([^\r]+)/)[1];
        state.uploads.push(spriteName);
        state.uploadFolders.push(body.match(/name="name"\r\n\r\n([^\r]+)/)[1]);
        if (!state.spriteNames.includes(`${spriteName}.png`)) state.spriteNames.push(`${spriteName}.png`);
        return route.fulfill({ json: {} });
    });
    const qig = { available: true, reason: '', provider: 'proxy', edit: true, pixai: false };
    await page.route('**/api/sprites/draw/jobs?**', route => route.fulfill({ json: { jobs: state.jobs, pending: 0, qig } }));
    await page.route('**/api/sprites/draw/control', route => {
        const { action } = requestJson(route.request());
        state.controls.push(action);
        if (action === 'cancel') state.jobs = [];
        else if (action === 'retry') state.jobs = state.jobs.map(job => job.status === 'failed' ? { ...job, status: 'queued', error: '' } : job);
        else state.jobs = state.jobs.map(job => ({ ...job, paused: action === 'pause' }));
        return route.fulfill({ json: { jobs: state.jobs, pending: 0, qig } });
    });
    await page.route('**/api/sprites/draw', route => {
        const body = requestJson(route.request());
        state.draws.push(body);
        const names = body.targets?.map(target => target.spriteName) ?? body.labels;
        if (!state.hold) for (const name of names) if (!state.spriteNames.includes(`${name}.png`)) state.spriteNames.push(`${name}.png`);
        const jobs = body.labels.map((label, index) => ({ jobId: `job-${state.draws.length}-${index}`, groupId: 'group', label, spriteName: names[index], status: 'queued', paused: false, error: '', isBase: false, baseJobId: null, replace: Boolean(body.replace), createdAt: Date.now() }));
        if (state.hold) state.jobs = [...state.jobs, ...jobs];
        return route.fulfill({ status: 202, json: { groupId: 'group', jobs, requests: jobs.length, reference: 'base' } });
    });
    await page.route('**/api/sprites/export', route => {
        state.exports.push(requestJson(route.request()).name);
        return route.fulfill({ contentType: 'application/zip', body: Buffer.from('export download fixture') });
    });
    await page.route(url => url.pathname.startsWith('/characters/'), route => route.fulfill({ path: avatar }));
    await page.route('**/thumbnail?**', route => route.fulfill({ path: avatar }));
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async locator => {
        await locator.getByText('Skip', { exact: true }).click();
    });
    await page.addLocatorHandler(page.locator('.neconyan-tool-tour-invite:visible').first(), async locator => {
        await locator.getByRole('button', { name: 'Not now', exact: true }).click();
    });
    await page.goto('/');
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
    await page.evaluate(async () => {
        await window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false });
        window.NeconyanShell.openExtensionSettings('expressions');
    });
    await expect(page.locator('#expression_panel_sprites')).toBeVisible();
    return state;
}

async function expectJoy(page) {
    const sprite = page.locator('#expression-image');
    await expect(sprite).toHaveAttribute('src', /\/joy\.png$/);
    await expect(sprite).toBeVisible();
    await sprite.evaluate(image => image.decode());
    expect(await sprite.evaluate(image => image.naturalWidth > 0 && image.naturalHeight > 0)).toBe(true);
    await settleCssTransitions(page);
}

async function selectFace(page, selector) {
    const tile = page.locator(`#image_list ${selector}`);
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
}

async function showInChat(page, filename) {
    await selectFace(page, `[data-filename="${filename}"]`);
    await page.locator('#expression_face_show').click();
}

// The people row drives this hidden list, which stays the source of truth.
const chooseOwner = (page, value) => page.locator('#expression_owner').selectOption(value, { force: true });
const chooseMember = (page, value) => page.locator('#expression_member').selectOption(value, { force: true });

async function setSidebar(page, expanded) {
    const toggle = page.locator('#neconyan-sidebar-toggle');
    if (await toggle.getAttribute('aria-expanded') !== String(expanded)) await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
}

async function editSprite(page, action, dx, dy) {
    const holder = page.locator('#expression-holder');
    const before = await holder.boundingBox();
    const grip = await page.locator('#expression-holderheader').boundingBox();
    const drag = action === 'drag';
    const x = drag ? grip.x + grip.width / 2 : before.x + before.width - 4;
    const y = drag ? grip.y + grip.height / 2 : before.y + before.height - 4;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 10 });
    await page.mouse.up();
    await settleCssTransitions(page);
    const after = await holder.boundingBox();
    const expected = drag ? { x: dx, y: dy, width: 0, height: 0 } : { x: 0, y: 0, width: dx, height: dy };
    for (const [key, delta] of Object.entries(expected)) {
        expect(Math.abs(after[key] - before[key] - delta), [action, key, JSON.stringify({ before, after })].join(' ')).toBeLessThanOrEqual(2);
    }
    return after;
}

test.describe('MoveUI expression grip and resize', () => {
    test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
    test('saved sprite clears Send and pinned Characters without changing the saved bounds', async ({ page }) => {
        await page.addInitScript(() => window.localStorage.setItem('neconyan-moving-ui-device', 'sprite-test'));
        const movingUIViewport = await page.evaluate(() => ({
            device: 'sprite-test', width: window.innerWidth, height: window.innerHeight,
            screenWidth: window.screen.width, screenHeight: window.screen.height, pixelRatio: window.devicePixelRatio,
        }));
        const original = { left: 956, top: 70, width: 196, height: 810, right: 128, bottom: 20, margin: 'unset' };
        const state = await fixture(page, theme, { movingUI: true, movingUIState: { 'expression-holder': original }, movingUIViewport, waifuMode: false, chat_display: 0 });
        await showInChat(page, 'joy.png');
        await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
        await expect(page.locator('#expression_panel_sprites')).toBeHidden();
        await setSidebar(page, true);
        await expectJoy(page);

        const holder = page.locator('#expression-holder');
        const form = page.locator('#form_sheld');
        const send = page.locator('#send_but');
        await send.evaluate(button => button.style.setProperty('display', 'inline-flex', 'important'));
        await settleCssTransitions(page);
        const box = await holder.boundingBox();
        expect(box.x).toBe(original.left);
        expect(box.y + box.height).toBeLessThanOrEqual((await form.boundingBox()).y);
        await send.hover();

        await page.locator('#neconyan-workspace-rail [data-neconyan-route="characters"]').click();
        const dock = page.locator('#sb_character_dock_toggle');
        await dock.click();
        const pinned = page.locator('#right-nav-panel.pinnedOpen');
        await expect(pinned).toBeVisible();
        await settleCssTransitions(page);
        const moved = await holder.boundingBox();
        expect(moved.x + moved.width).toBeLessThanOrEqual((await pinned.boundingBox()).x);
        await page.locator('#expression-holderheader').hover();
        await dock.click();
        await page.locator('#sb_character_shell_close').click();
        await expect(page.locator('#right-nav-panel')).toBeHidden();
        await form.evaluate(element => element.style.setProperty('display', 'none', 'important'));
        await settleCssTransitions(page);
        expect(await holder.boundingBox()).toEqual({ x: original.left, y: original.top, width: original.width, height: original.height });
        await expect.poll(() => state.savedSettings?.power_user.movingUIState['expression-holder']).toEqual(original);
    });

    for (const rail of ['expanded', 'collapsed']) {
        for (const first of ['resize', 'drag']) {
            const gestures = first === 'resize' ? [['resize', -18, -18], ['drag', 100, -210]] : [['drag', 100, -210]];
            test(`${rail} ${first} first`, async ({ page }) => {
                const state = await fixture(page, theme, { movingUI: true, movingUIState: {}, movingUIViewport: null, waifuMode: false, chat_display: 0 });
                await showInChat(page, 'joy.png');
                await expectJoy(page);
                await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
                await expect(page.locator('#expression_panel_sprites')).toBeHidden();
                await setSidebar(page, rail === 'expanded');
                await expectJoy(page);

                for (const gesture of gestures) await editSprite(page, ...gesture);
                const edited = await editSprite(page, 'resize', 40, 30);
                const saved = () => state.savedSettings?.power_user.movingUIState['expression-holder'];
                await expect.poll(() => saved()?.width).toBe(edited.width);
                expect(saved()).toMatchObject({ left: edited.x, top: edited.y, height: edited.height });
                const viewport = () => page.evaluate(() => ({
                    device: window.localStorage.getItem('neconyan-moving-ui-device'),
                    width: window.innerWidth, height: window.innerHeight,
                    screenWidth: window.screen.width, screenHeight: window.screen.height, pixelRatio: window.devicePixelRatio,
                }));
                const identity = await viewport();
                expect(identity.device).toBeTruthy();
                expect(state.savedSettings.power_user.movingUIViewport).toEqual(identity);
                await expect.poll(() => state.savedChat?.at(-1).extra?.neconyanExpression?.src).toMatch(/\/joy\.png$/);
                await page.reload();
                await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length);
                await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false }));
                await expectJoy(page);
                expect(await viewport()).toEqual(identity);
                const restored = await page.locator('#expression-holder').boundingBox();
                for (const [key, value] of Object.entries(edited)) expect(Math.abs(restored[key] - value)).toBeLessThanOrEqual(2);
                await editSprite(page, 'drag', 60, -40);
                await editSprite(page, 'resize', 20, 20);
                expect(state.errors).toEqual([]);
            });
        }
    }
});

async function inputPopup(page, value) {
    const popup = page.locator('dialog[open]').last();
    await popup.locator('.popup-input').fill(value);
    await popup.locator('.popup-button-ok').click();
}

async function addMember(page, name) {
    await page.locator('#expression_member_add').click();
    await inputPopup(page, name);
    await expect(page.locator('#expression_member option:checked')).toHaveText(name);
    return page.locator('#expression_member').inputValue();
}

for (const [name, phone] of [['desktop', false], ['phone', true]]) {
    test.describe(`${name}`, () => {
        test.use({ serviceWorkers: 'block', viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
            hasTouch: phone, isMobile: phone, contextOptions: { reducedMotion: 'reduce' } });
        test.setTimeout(120000);
        test('Expressions Agent chooses each persona from its own set without delaying Send', async ({ page }) => {
            const state = await fixture(page);
            await waitForAgentsFirstStart(page);
            const agentId = `persona-expression-${randomUUID()}`;
            const folders = await page.evaluate(async () => {
                const { personaExpressionFolder } = await import('/scripts/extensions/expressions/persona-expressions.js');
                return Promise.all(['robin.png', 'robin-alt.png', 'no-set.png'].map(personaExpressionFolder));
            });
            await page.route('**/api/sprites/get?**', route => {
                const folder = new URL(route.request().url()).searchParams.get('name');
                const labels = folder === folders[0] ? ['joy', 'neutral'] : folder === folders[1] ? ['love'] : folder === folders[2] ? [] : ['anger'];
                return route.fulfill({ json: labels.map(label => ({ label, path: `/characters/${folder}/${label}.png` })) });
            });
            await page.evaluate(async id => {
                const context = window.SillyTavern.getContext();
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                const template = await (await fetch('/scripts/extensions/in-chat-agents/templates/expressions-agent-companion.json')).json();
                store.setGlobalSettings({ enabled: true, separateRecentChats: false });
                await store.saveAgent({ ...template, id, sourceTemplateId: template.id, enabled: true, connectionProfile: 'expression-fixture', modelOverride: 'expression-model' });
                context.extensionSettings.expressions.api = 4;
                context.extensionSettings.expressions.agentUseQigLlmProfile = false;
                window.personaExpressionCalls = [];
                window.personaExpressionResolvers = [];
                context.ConnectionManagerRequestService.sendRequest = (profile, messages, maxTokens, options) => {
                    window.personaExpressionCalls.push({ profile, messages, maxTokens, model: options.modelOverride });
                    return new Promise(resolve => window.personaExpressionResolvers.push(resolve));
                };
            }, agentId);
            await page.getByRole('button', { name: 'Close Settings', exact: true }).click({ timeout: 10000 });
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.sendMessageAsUser('I am delighted to see you!', '', null, false, 'Robin', 'robin.png');
                await core.sendMessageAsUser('I love being here with you.', '', null, false, 'Robin', 'robin-alt.png');
                await core.sendMessageAsUser('No expression set for this persona.', '', null, false, 'Robin', 'no-set.png');
            });
            await expect.poll(() => page.evaluate(() => window.personaExpressionCalls.length)).toBe(2);
            const calls = await page.evaluate(() => window.personaExpressionCalls);
            expect(calls[0]).toMatchObject({ profile: 'expression-fixture', maxTokens: 64000, model: 'expression-model' });
            expect(calls[0].messages[0].content).toContain('joy, neutral');
            expect(calls[0].messages[0].content).not.toContain('anger');
            expect(calls[0].messages[1].content).toContain('Blue eyes and a green coat.');
            expect(calls[1].messages[1].content).toContain('Red hair and a blue jacket.');
            expect(calls[0].messages[1].content).not.toContain('Mira has silver hair');
            await expect(page.locator('#chat .mes[is_user="true"] .neconyan-expression-avatar')).toHaveCount(0);
            await page.screenshot({ path: `../screenshots/expressions-agent-persona-${name}-pending.png`, animations: 'disabled' });
            await page.evaluate(() => {
                window.personaExpressionResolvers[1]('love');
                window.personaExpressionResolvers[0]('joy');
            });
            await expect(page.locator('#chat .mes[is_user="true"] .neconyan-expression-avatar')).toHaveCount(2);
            const expressions = await page.evaluate(() => window.SillyTavern.getContext().chat.filter(message => message.is_user).map(message => message.extra.neconyanExpression));
            expect(expressions[0]).toEqual({ avatar: 'persona:robin.png', src: `/characters/${folders[0]}/joy.png` });
            expect(expressions[1]).toEqual({ avatar: 'persona:robin-alt.png', src: `/characters/${folders[1]}/love.png` });
            expect(expressions[2]).toBeUndefined();
            const portrait = page.locator('#chat .mes[is_user="true"] .neconyan-expression-avatar').first();
            await portrait.scrollIntoViewIfNeeded();
            const geometry = await portrait.evaluate(element => {
                const box = element.getBoundingClientRect();
                return { width: box.width, height: box.height, left: box.left, right: box.right, viewport: window.innerWidth, display: getComputedStyle(element).display };
            });
            expect(geometry.width).toBeGreaterThan(0);
            expect(geometry.height).toBeGreaterThan(0);
            expect(geometry.left).toBeGreaterThanOrEqual(0);
            expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
            expect(geometry.display).not.toBe('none');
            await page.screenshot({ path: `../screenshots/expressions-agent-persona-${name}-after.png`, animations: 'disabled' });
            await page.evaluate(async id => (await import('/scripts/extensions/in-chat-agents/agent-store.js')).deleteAgent(id), agentId);
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length);
            await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false }));
            await expect(page.locator('#chat .mes[is_user="true"] .neconyan-expression-avatar')).toHaveCount(2);
            expect(state.errors).toEqual([]);
        });

        test('expression workspace', async ({ page }) => {
            const state = await fixture(page);
            await expect(page.locator('#image_list .expression_list_item').first()).toBeVisible();
            await page.locator('#expression_add_many').click();
            await inputPopup(page, 'sleepy, joy-soft\nsurprised_2, sleepy');
            await expect(page.locator('#image_list [data-expression="joy-soft"]')).toHaveCount(1);
            await page.locator('#expression_search').fill('sleepy');
            await expect(page.locator('#image_list .expression_list_item:visible')).toHaveCount(1);
            await page.locator('#expression_visibility [data-value="ready"]').click();
            await expect(page.locator('#expression_visibility [data-value="ready"]')).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('#image_list .expression_list_item:visible')).toHaveCount(0);
            await expect(page.locator('#expression_count')).not.toBeEmpty();
            await page.locator('#expression_search').fill('');
            await page.locator('#expression_visibility [data-value="missing"]').click();
            await expect(page.locator('#image_list .expression_list_item[data-expression-type="failure"]:visible').first()).toBeVisible();
            await expect(page.locator('#image_list .expression_list_item:not([data-expression-type="failure"]):visible')).toHaveCount(0);
            await page.locator('#expression_visibility [data-value="all"]').click();
            await expect(page.locator('#expression_count')).toBeEmpty();
            await expect(page.locator('#expression_progress_bar')).toHaveAttribute('aria-valuemax', /\d+/);

            const mira = await addMember(page, 'Mira');
            await page.locator('#expression_member_details summary').click();
            await page.locator('#expression_member_description').fill('Silver hair, green eyes and a white coat.');
            await page.locator('#expression_member_save').click();
            await expect.poll(() => state.character.data.extensions.expression_sets?.members[0]?.description).toContain('Silver hair');
            const sol = await addMember(page, 'Sol');
            expect(sol).not.toBe(mira);
            const sets = state.character.data.extensions.expression_sets;
            expect(new Set(sets.members.map(member => member.folder)).size).toBe(2);
            await chooseMember(page, mira);
            await expect(page.locator('#expression_member_description')).toHaveValue('Silver hair, green eyes and a white coat.');
            await expect.poll(() => state.folders.at(-1)).toBe(sets.members[0].folder);
            state.failSave = true;
            await chooseMember(page, sol);
            await expect(page.locator('.toast-error').last()).toContainText('Could not save');
            await expect(page.locator('#expression_member')).toHaveValue(mira);
            state.failSave = false;
            await page.locator('#expression_member_auto').check();
            await expect.poll(() => state.character.data.extensions.expression_sets.auto).toBe(true);
            // Only an explicitly named speaker selects the other member.
            await page.evaluate(() => { window.SillyTavern.getContext().chat.at(-1).mes = 'Sol: Good evening.'; });
            await expect(page.locator('#expression_member')).toHaveValue(sol, { timeout: 10000 });
            await expect(page.locator('#image_list_header_name')).toHaveText(sets.members[1].folder);
            await chooseMember(page, mira);
            await expect.poll(() => state.character.data.extensions.expression_sets.auto).toBe(false);
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
            await page.evaluate(async () => {
                await window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false });
                window.NeconyanShell.openExtensionSettings('expressions');
            });
            await expect(page.locator('#expression_member')).toHaveValue(mira);
            await expect(page.locator('#image_list [data-expression="surprised_2"]')).toHaveCount(1);
            await page.locator('#expression_member_details').evaluate(element => { element.open = false; });
            await page.locator('#expression_people').scrollIntoViewIfNeeded();
            await page.screenshot({ path: `../screenshots/expressions-${name}-${process.env.EXPRESSIONS_SCREENSHOT_PHASE || 'after'}.png` });
            expect(state.errors).toEqual([]);
        });

        test('upload suggestions leave custom expression names and existing images intact', async ({ page }) => {
            const state = await fixture(page);
            state.spriteNames.push('joy-1.webp');
            await page.locator('#expression_add_many').click();
            await inputPopup(page, 'joy-1, joy-2');
            await expect(page.locator('#image_list [data-expression="joy-1"][data-expression-type="success"]')).toHaveCount(1);
            await page.locator('#expression_tab_display').click();
            await page.locator('#expressions_allow_multiple').check();
            await page.locator('#expression_tab_sprites').click();
            await selectFace(page, '[data-expression="joy"]');
            const chooser = page.waitForEvent('filechooser');
            await page.locator('#expression_face_upload').click();
            await (await chooser).setFiles({ name: 'another.png', mimeType: 'image/png', buffer: readFileSync(avatar) });
            const popup = page.locator('dialog[open]').last();
            await expect(popup.locator('.popup-input')).toHaveValue('joy-3');
            await popup.locator('.popup-button-ok').click();
            await expect.poll(() => state.uploads).toEqual(['joy-3']);
            await expect(page.locator('#image_list [data-filename="joy-1.webp"]')).toHaveAttribute('data-expression', 'joy-1');
            await expect(page.locator('#image_list [data-filename="joy-3.png"]')).toHaveAttribute('data-expression', 'joy');
            expect(state.errors).toEqual([]);
        });

        test('the delete confirmation names the image instead of [object Object]', async ({ page }) => {
            const state = await fixture(page);
            await selectFace(page, '[data-filename="joy.png"]');
            await page.locator('#expression_face_delete').click();
            const popup = page.locator('dialog[open]').last();
            await expect(popup.locator('h3')).toHaveText('Delete Expression');
            await expect(popup).toContainText('Are you sure you want to delete this expression?');
            await expect(popup.locator('code')).toHaveText('joy.png');
            await expect(popup).not.toContainText('[object Object]');
            await popup.locator('.popup-button-cancel').click();
            expect(state.errors).toEqual([]);
        });

        test('export downloads the current character set and reports an empty set without leaving the button disabled', async ({ page }) => {
            const state = await fixture(page);
            const download = page.waitForEvent('download');
            await page.locator('#expressions_export_sprites').click();
            expect((await download).suggestedFilename()).toBe('Mira and Sol-expressions.zip');
            expect(state.exports).toEqual(['Mira and Sol']);
            await page.route('**/api/sprites/export', route => route.fulfill({ status: 404 }));
            await page.locator('#expressions_export_sprites').click();
            await expect(page.getByText('This set has no images to export.', { exact: true })).toBeVisible();
            await expect(page.locator('#expressions_export_sprites')).toBeEnabled();
            expect(state.errors).toEqual([]);
        });

        test('persona sets generate, upload, export and retain independent user-message portraits', async ({ page }) => {
            const state = await fixture(page);
            await chooseOwner(page, 'robin.png');
            await expect(page.locator('#expression_member_controls')).toBeHidden();
            await expect(page.locator('#image_list_header_name')).toHaveText('Robin');
            const folder = await page.locator('#image_list').evaluate(element => window.$(element).data('name'));
            expect(folder).toMatch(/^__personas\/[a-f0-9]{64}$/);
            await selectFace(page, '[data-expression="anger"]');
            await page.locator('#expression_face_generate').click();
            await expect.poll(() => state.draws.length).toBe(1);
            expect(state.draws[0]).toMatchObject({ name: folder, labels: ['anger'], context: { characterName: 'Robin' } });
            expect(state.draws[0].context.characterCard).toContain('Blue eyes and a green coat.');
            expect(state.draws[0].context.characterCard).not.toContain('Mira has silver hair');
            await expect(page.locator('#image_list [data-filename="anger.png"]')).toHaveCount(1);
            const download = page.waitForEvent('download');
            await page.locator('#expressions_export_sprites').click();
            expect((await download).suggestedFilename()).toBe('Robin-expressions.zip');
            expect(state.exports).toEqual([folder]);

            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.sendMessageAsUser('My first reply.', '', null, false, 'Robin', 'robin.png');
            });
            await showInChat(page, 'joy.png');
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).extra.neconyanExpression?.avatar)).toBe('persona:robin.png');
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.sendMessageAsUser('Another reply.', '', null, false, 'Robin', 'robin.png');
                await core.sendMessageAsUser('A different persona.', '', null, false, 'Robin', 'robin-alt.png');
            });
            const history = await page.evaluate(() => window.SillyTavern.getContext().chat.slice(-3).map(message => message.extra.neconyanExpression));
            expect(history[0].src).toBe(`/characters/${folder}/joy.png`);
            expect(history[1]).toEqual(history[0]);
            expect(history[2]).toBeUndefined();
            await chooseOwner(page, 'robin-alt.png');
            await expect.poll(() => page.locator('#image_list').evaluate(element => window.$(element).data('name'))).not.toBe(folder);
            await showInChat(page, 'neutral.png');
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).extra.neconyanExpression?.avatar)).toBe('persona:robin-alt.png');
            await page.locator('#expression_persona_clear').click();
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).extra.neconyanExpression?.src)).toBeNull();
            await expect.poll(() => state.savedSettings?.extension_settings.expressions.personaSelections?.['robin.png']).toBe(history[0].src);
            await chooseOwner(page, 'robin.png');
            await page.locator('#expression_people').scrollIntoViewIfNeeded();
            await expect(page.locator('#toast-container .toast')).toHaveCount(0, { timeout: 20000 });
            await page.screenshot({ path: `../screenshots/expressions-persona-${name}-after.png`, animations: 'disabled' });
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
            await page.evaluate(async () => {
                await window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false });
                window.NeconyanShell.openExtensionSettings('expressions');
            });
            await chooseOwner(page, 'robin.png');
            await expect.poll(() => page.locator('#image_list').evaluate(element => window.$(element).data('name'))).toBe(folder);
            await expect(page.locator('#chat .mes[is_user="true"] .neconyan-expression-avatar')).toHaveCount(2);
            await expect(page.locator('#expression_member_add')).toBeHidden();
            await chooseOwner(page, '');
            await expect(page.locator('#expression_member_add')).toBeVisible();
            expect(state.errors).toEqual([]);
        });

        test('optional sprite models install explicitly, preserve output size, and stop without publishing failures', async ({ page }) => {
            const state = await fixture(page), installs = [], calls = [];
            let failInstall = true, failProcessing = false, holdProcessing = false, held;
            await page.route('**/api/sprites/models/install', route => {
                installs.push(requestJson(route.request()).kind);
                return route.fulfill({ status: failInstall ? 403 : 200, json: failInstall ? { error: 'Model downloads are disabled in the server configuration.' } : { ok: true } });
            });
            await page.route('**/api/sprites/process?**', async route => {
                const query = new URL(route.request().url()).searchParams;
                const kind = query.get('kind'), width = Number(query.get('width')), height = Number(query.get('height'));
                calls.push(kind);
                if (holdProcessing) { held = route; return; }
                if (failProcessing) return route.fulfill({ status: 500, json: { error: 'The model could not process this image.' } });
                if (kind === 'matting') return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.alloc(width * height, 255) });
                expect(route.request().postDataBuffer().length).toBe(width * height * 4);
                const scale = Number(query.get('scale'));
                return route.fulfill({ contentType: 'application/octet-stream', body: Buffer.alloc(width * height * scale * scale * 4, 150) });
            });
            const redoCleanup = async () => {
                const tools = page.locator('.expression_set_tools');
                if (await tools.getAttribute('open') === null) await tools.locator('summary').click();
                await page.locator('#expressions_redo_sprite_cleanup').click();
                await page.locator('dialog[open] .popup-button-ok').click();
            };
            const drawFace = async label => {
                await selectFace(page, `[data-expression="${label}"]`);
                await page.locator('#expression_face_generate').click();
            };
            await page.locator('.expression_generation_options summary').click();
            const background = page.locator('#expressions_agent_sprite_background');
            const matting = page.locator('#expressions_agent_sprite_matting'), upscale = page.locator('#expressions_agent_sprite_upscale');
            await expect(background).toHaveValue('green');
            await expect(matting).not.toBeChecked();
            await expect(upscale).toHaveValue('0');
            expect(installs).toEqual([]);
            await drawFace('anger');
            await expect.poll(() => state.draws.length).toBe(1);
            expect(state.draws[0].options).toMatchObject({ background: 'green', matting: false, upscale: 0 });
            await expect(page.locator('#image_list [data-filename="anger.png"]')).toBeVisible();
            await redoCleanup();
            await expect.poll(() => state.uploads.length).toBe(3);
            await expect(upscale).toBeEnabled();
            expect(calls).toEqual([]);
            const plainSize = state.uploadSizes[0];
            await background.selectOption('magenta');
            await matting.click();
            await expect(page.locator('#expressions_model_status')).toContainText('downloads are disabled');
            await expect(matting).not.toBeChecked();
            failInstall = false;
            await matting.check();
            await expect(matting).toBeEnabled();
            await upscale.selectOption('2');
            await expect(upscale).toBeEnabled();
            expect(installs).toEqual(['matting', 'matting', 'upscale']);
            await drawFace('caring');
            await expect.poll(() => state.draws.length).toBe(2);
            expect(state.draws[1].options).toMatchObject({ background: 'magenta', matting: true, upscale: 2 });
            await expect(page.locator('#image_list [data-filename="caring.png"]')).toBeVisible();
            await redoCleanup();
            // Four files are cleaned one after another, so each one gets its own wait.
            for (const done of [4, 5, 6, 7]) await expect.poll(() => state.uploads.length).toBeGreaterThanOrEqual(done);
            expect(state.uploads).toHaveLength(7);
            await expect(upscale).toBeEnabled();
            expect(calls).toEqual(Array(4).fill(['matting', 'upscale']).flat());
            expect(state.uploadSizes.at(-1)).toEqual(plainSize.map(size => size * 2));
            await expect.poll(() => state.savedSettings?.extension_settings.expressions.agentSpriteUpscale).toBe(2);
            await matting.scrollIntoViewIfNeeded();
            await expect(page.locator('#toast-container .toast')).toHaveCount(0, { timeout: 20000 });
            await page.screenshot({ path: `../screenshots/expressions-models-${name}-after.png`, animations: 'disabled' });
            for (const control of [background, upscale]) {
                await control.scrollIntoViewIfNeeded();
                const box = await control.boundingBox();
                expect(box.width).toBeGreaterThan(100);
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(phone ? 393 : 1280);
            }
            failProcessing = true;
            await redoCleanup();
            await expect(page.locator('.toast-warning').last()).toContainText('could not be cleaned up');
            await expect(upscale).toBeEnabled();
            expect(state.uploads).toHaveLength(7);
            failProcessing = false; holdProcessing = true;
            await redoCleanup();
            await expect.poll(() => Boolean(held)).toBe(true);
            await page.locator('#expressions_stop_sprite_generation').click();
            await held.abort();
            await expect(upscale).toBeEnabled();
            expect(state.uploads).toHaveLength(7);
            await page.reload();
            await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length && window.NeconyanShell?.openExtensionSettings);
            await page.evaluate(async () => {
                await window.SillyTavern.getContext().selectCharacterById(0, { switchMenu: false });
                window.NeconyanShell.openExtensionSettings('expressions');
            });
            await page.locator('.expression_generation_options summary').click();
            await expect(matting).toBeChecked();
            await expect(upscale).toHaveValue('2');
            expect(installs).toHaveLength(3);
            expect(state.errors).toEqual([]);
        });

        for (const light of [false, true]) {
            test(`buttons fit and retain contrast in ${light ? 'light' : 'dark'} colours`, async ({ page }) => {
                const palette = light ? JSON.parse(readFileSync(new URL('../default/content/themes/Neconyan Calico.json', import.meta.url), 'utf8')) : theme;
                await fixture(page, palette);
                await addMember(page, 'Mira');
                await page.locator('#expression_member_details summary').click();
                for (const accent of [null, 'Pearl', 'Midnight Ink']) {
                    await chooseOwner(page, '');
                    if (accent) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(element => element.click());
                    for (const id of ['expression_base_generate', 'expressions_generate_missing_sprites', 'expression_select', 'expression_add_many', 'expressions_export_sprites', 'expression_member_save', 'expression_member_add', 'expression_member_remove', 'expression_persona_clear']) {
                        if (id === 'expression_persona_clear') await chooseOwner(page, 'robin.png');
                        const button = page.locator(`#${id}`);
                        await button.scrollIntoViewIfNeeded();
                        for (const hover of [false, true]) {
                            if (hover) await button.hover();
                            else await page.locator('#expression_person_name').hover();
                            const result = await button.evaluate(async element => {
                                const { contrastRatio } = await import('/scripts/theme-contrast.js');
                                const ctx = document.createElement('canvas').getContext('2d');
                                const channels = colour => {
                                    ctx.fillStyle = colour;
                                    ctx.fillRect(0, 0, 1, 1);
                                    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
                                };
                                const style = getComputedStyle(element), box = element.getBoundingClientRect();
                                return { colour: style.color, background: style.backgroundColor,
                                    contrast: contrastRatio(channels(style.color), channels(style.backgroundColor)),
                                    height: box.height, left: box.left, right: box.right, viewport: window.innerWidth };
                            });
                            expect(result.contrast, `${id}: ${accent}, hover ${hover}, ${JSON.stringify(result)}`).toBeGreaterThanOrEqual(4.5);
                            expect(result.height).toBeGreaterThanOrEqual(44);
                            expect(result.left).toBeGreaterThanOrEqual(0);
                            expect(result.right).toBeLessThanOrEqual(result.viewport);
                        }
                    }
                }
            });
        }
    });
}

test.describe('phone › drawing queue', () => {
    test.use({ serviceWorkers: 'block', viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
    test.setTimeout(120000);
    const confirm = page => page.locator('dialog.popup[open] .popup-button-ok').click();

    test('the queue card, busy faces and failures follow the drawing queue', async ({ page }) => {
        const state = await fixture(page);
        state.hold = true;
        const queue = page.locator('#expression_queue');
        const cancel = page.locator('#expressions_stop_sprite_generation');
        const batch = page.locator('#expressions_generate_missing_sprites');
        await page.locator('#expression_batch_scope [data-value="all"]').click();
        await expect(batch).toContainText('(26)');
        await page.locator('#expression_batch_scope [data-value="core"]').click();
        await expect(batch).toContainText('(4)');
        await expect(cancel).toBeHidden();
        await selectFace(page, '[data-filename="joy.png"]');
        const face = name => page.locator(`#expression_face_${name}`);
        for (const control of [batch, ...await page.locator('#expression_face_actions button:visible').all(), page.locator('#image_list [data-filename="joy.png"]')]) {
            const box = await control.boundingBox();
            expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        }

        await batch.click();
        await expect(page.locator('#expression_queue_status')).toHaveText('Drawing: 0 of 4 ready.');
        expect([...state.draws[0].labels].sort()).toEqual(['anger', 'embarrassment', 'sadness', 'surprise']);
        expect(state.draws[0].replace).toBe(false);
        await expect(cancel).toBeVisible();
        await expect(batch).toBeDisabled();

        await face('generate').click();
        await confirm(page);
        await expect.poll(() => state.draws.length).toBe(2);
        expect(state.draws[1]).toMatchObject({ labels: ['joy'], replace: true });
        for (const name of ['generate', 'upload', 'delete']) await expect(face(name)).toBeDisabled();
        await expect(face('show')).toBeEnabled();
        await selectFace(page, '[data-filename="neutral.png"]');
        for (const name of ['generate', 'upload', 'delete']) await expect(face(name)).toBeEnabled();

        const pause = page.locator('#expression_queue_pause');
        await pause.click();
        await expect(page.locator('#expression_queue_status')).toContainText('Paused:');
        await expect(pause).toContainText('Resume');
        await pause.click();
        await expect(pause).toContainText('Pause');

        state.spriteNames.push('sadness.png', 'surprise.png', 'embarrassment.png');
        state.jobs = state.jobs.map(job => job.label === 'anger' ? { ...job, status: 'failed', error: 'No credit left.' } : { ...job, status: 'done' });
        await expect(page.locator('#image_list [data-filename="sadness.png"]')).toBeVisible({ timeout: 20000 });
        const anger = page.locator('#image_list [data-expression="anger"]');
        await expect(anger).toHaveAttribute('data-state', 'failed');
        await expect(page.locator('#expression_queue_error')).toHaveText('No credit left.');
        await selectFace(page, '[data-expression="anger"]');
        await expect(face('note')).toHaveText('No credit left.');
        await page.locator('#expression_queue_retry').click();
        await expect(anger).toHaveAttribute('data-state', 'queued');
        await cancel.click();
        await expect(queue).toBeHidden();
        expect(state.controls).toEqual(['pause', 'resume', 'retry', 'cancel']);
        expect(state.errors).toEqual([]);
    });

    test('tabs, cues, pose and several faces at once', async ({ page }) => {
        const state = await fixture(page);
        await page.locator('#expression_tab_sprites').press('ArrowRight');
        await expect(page.locator('#expression_tab_picking')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#expression_api')).toBeVisible();
        await expect(page.locator('#expression_panel_sprites')).toBeHidden();
        await page.locator('#expression_tab_sprites').click();

        await page.locator('#expression_cues').fill('red scarf');
        await page.locator('#expression_pose [data-value="steady"]').click();
        await selectFace(page, '[data-expression="anger"]');
        await page.locator('#expression_face_generate').click();
        await expect.poll(() => state.draws.length).toBe(1);
        expect(state.draws[0]).toMatchObject({ labels: ['anger'], cues: 'red scarf', options: { pose: 'steady' } });
        await page.locator('#expression_pose [data-value="lively"]').click();

        await page.locator('#expression_select').click();
        await page.locator('#image_list [data-filename="joy.png"]').click();
        await page.locator('#image_list [data-filename="neutral.png"]').click();
        await expect(page.locator('#expression_selection_count')).toHaveText('2 selected');
        await page.locator('#expression_selection_redo').click();
        await confirm(page);
        await expect.poll(() => state.draws.length).toBe(2);
        expect([...state.draws[1].labels].sort()).toEqual(['joy', 'neutral']);
        expect(state.draws[1]).toMatchObject({ replace: true, options: { pose: 'lively' } });
        expect(state.errors).toEqual([]);
    });

    test('a set that cannot be read is not shown as empty', async ({ page }) => {
        await fixture(page);
        const refuse = route => route.fulfill({ status: 500, json: { error: 'No.' } });
        await page.route('**/api/sprites/get?**', refuse);
        await chooseOwner(page, 'robin.png');
        const retry = page.locator('#expression_load_retry');
        await expect(retry).toBeVisible();
        await expect(page.locator('#expressions_generate_missing_sprites')).toBeHidden();
        await expect(page.locator('#expression_people [aria-selected="true"] small')).toHaveText('Persona');
        await page.unroute('**/api/sprites/get?**', refuse);
        await retry.click();
        await expect(retry).toBeHidden();
        await expect(page.locator('#expression_people [aria-selected="true"] small')).toContainText('2 of 28');
    });
});

for (const [name, phone] of [['desktop', false], ['phone', true]]) {
    test.describe(`${name} › Boxes & Kitties Library copy`, () => {
        test.use({ serviceWorkers: 'block', viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, hasTouch: phone, isMobile: phone });
        test.setTimeout(120000);

        async function openCopy(page, button, { chat, faces, result }) {
            const sent = [];
            const picture = '/img/No-Image-Placeholder.png';
            await page.route('**/api/sprites/library/preview', route => route.fulfill({ json: {
                expressions: chat.map(item => ({ path: picture, copyable: true, reason: '', ...item })),
                faces: faces.map(face => ({ face, url: picture, width: 512, height: 768 })),
                allFaces: [], toLibrary: [], fromLibrary: [],
            } }));
            await page.route('**/api/sprites/library/copy', route => {
                sent.push(requestJson(route.request()));
                return route.fulfill({ json: result });
            });
            await page.locator('.expression_set_tools > summary').click();
            await page.locator(button).click();
            const dialog = page.locator('dialog.expression_copy_dialog[open]');
            await expect(dialog.locator('.expression_copy_submit')).toBeVisible();
            await settleCssTransitions(page);
            for (const control of await dialog.locator('.expression_copy_picker, .expression_copy_check, .expression_copy_actions button').all()) {
                expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
            }
            if (phone) {
                const box = await dialog.boundingBox();
                expect([box.x, box.y, box.width, box.height].map(Math.round)).toEqual([0, 0, 393, 852]);
            }
            const submit = dialog.locator('.expression_copy_submit');
            await submit.scrollIntoViewIfNeeded();
            // A disabled button takes no pointer, so only an enabled one can be tested for something lying over it.
            if (await submit.isEnabled()) {
                expect(await submit.evaluate(element => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
                })).toBe(true);
            }
            return { sent, dialog, submit, row: face => dialog.locator('.expression_copy_row').filter({ has: page.locator('.expression_copy_name').getByText(face, { exact: true }) }) };
        }

        test('copies into the Library and asks before replacing', async ({ page }) => {
            await fixture(page);
            const { sent, dialog, submit, row } = await openCopy(page, '#expression_library_to', {
                chat: [{ label: 'neutral' }, { label: 'surprise' }, { label: 'joy' }, { label: 'fear', copyable: false, reason: 'file is larger than 6 MiB' }],
                faces: ['neutral'], result: { copied: 4, kept: 0, unchanged: 0, skipped: [{ face: 'worried', label: 'fear', reason: 'file is larger than 6 MiB' }] },
            });
            await expect(dialog.locator('.expression_copy_row')).toHaveCount(14);
            await expect(dialog).toContainText('fear (file is larger than 6 MiB)');
            await expect(row('neutral').locator('.expression_copy_badge')).toHaveText('Kept');
            await expect(row('shocked').locator('.expression_copy_badge')).toHaveText('New');
            await expect(row('smug').locator('.expression_copy_badge')).toHaveText('Not copied');
            const count = async () => Number((await submit.textContent()).match(/\d+/)[0]);
            const before = await count();
            await row('smug').locator('select').selectOption('joy');
            await expect(row('smug').locator('.expression_copy_badge')).toHaveText('New');
            expect(await count()).toBe(before + 1);
            await dialog.locator('.expression_copy_check input').first().check();
            await expect(row('neutral').locator('.expression_copy_badge')).toHaveText('Replaces a picture');
            expect(await count()).toBe(before + 2);
            await expect(dialog.locator('.expression_copy_summary')).toContainText(`Copies ${before + 2} pictures.`);
            await submit.click();
            const question = page.locator('dialog.popup[open]').last();
            await expect(question).toContainText('Replace 1 picture of');
            await question.locator('.popup-button-cancel').click();
            expect(sent).toEqual([]);
            await submit.click();
            await page.locator('dialog.popup[open]').last().locator('.popup-button-ok').click();
            await expect(dialog).toHaveCount(0);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatchObject({ direction: 'to-library', replace: true, fillSimilar: false });
            expect(sent[0].map).toContainEqual({ face: 'smug', label: 'joy' });
            expect(sent[0].map.every(item => item.label)).toBe(true);
            await expect(page.locator('#expression_library_note')).toHaveText('Copied 4 pictures to your Boxes & Kitties Library. 1 could not be copied: fear (file is larger than 6 MiB).');
        });

        test('copies out of the Library, with a new custom expression', async ({ page }) => {
            const state = await fixture(page);
            const { sent, dialog, submit, row } = await openCopy(page, '#expression_library_from', {
                chat: [{ label: 'neutral' }], faces: ['neutral', 'smug'], result: { copied: 1, kept: 1, unchanged: 0, skipped: [] },
            });
            await expect(dialog.locator('.expression_copy_row')).toHaveCount(2);
            const smug = row('smug').locator('select');
            await expect(smug).toHaveValue('');
            await expect(submit).toBeDisabled();
            await smug.selectOption('neutral');
            await expect(row('neutral').locator('select')).toHaveValue('');
            await smug.selectOption({ label: 'New custom expression \'smug\'' });
            await row('neutral').locator('select').selectOption('neutral');
            await expect(submit).toHaveText('Copy 1 picture');
            await submit.click();
            await expect(dialog).toHaveCount(0);
            expect(sent[0]).toMatchObject({ direction: 'from-library', replace: false, map: [{ face: 'neutral', label: 'neutral' }, { face: 'smug', label: 'smug' }] });
            await expect(page.locator('#expression_library_note')).toHaveText('Copied 1 picture to Character Expressions. 1 already there and left alone.');
            await expect(page.locator('#image_list [data-expression="smug"]')).toHaveCount(1);
            await expect.poll(() => state.savedSettings?.extension_settings.expressions.custom).toContain('smug');
        });
    });
}
