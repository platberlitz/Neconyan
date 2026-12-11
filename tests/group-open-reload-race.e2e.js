/* global document, window */
import { expect, test } from '@playwright/test';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';
import { fileURLToPath } from 'node:url';
import { createMockRoleplayStore, requestJson } from './roleplay-browser-fixture.js';

const avatarImage = fileURLToPath(new URL('../public/img/neconyan-character.png', import.meta.url));
const devices = [
    { name: 'phone', options: { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true } },
    { name: 'desktop', options: { viewport: { width: 1280, height: 900 } } },
];

test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

function makeGroup(id, name, members) {
    return { id, name, members, disabled_members: [], chat_id: `${id}-chat`, chats: [`${id}-chat`], chat_metadata: {},
        generation_mode: 0, activation_strategy: 0, allow_self_responses: false };
}

/** Holds the group chat request for chatId: 'get' loads the chat, 'info' checks that it still exists. */
function holdGroupChatLoad(state, chatId, stage = 'get') {
    const hold = {};
    hold.arrived = new Promise(resolve => { hold.arrive = resolve; });
    hold.released = new Promise(resolve => { hold.release = resolve; });
    state.holds.set(`${stage}:${chatId}`, hold);
    return hold;
}

async function waitForHold(state, stage, chatId) {
    const hold = state.holds.get(`${stage}:${chatId}`);
    if (!hold) return;
    state.holds.delete(`${stage}:${chatId}`);
    hold.arrive();
    await hold.released;
}

async function openRaceFixture(page) {
    const state = { pageErrors: [], warnings: [], holds: new Map(), groupList: [] };
    const characters = ['Race Cat', 'Other Cat'].map((name, index) => ({
        name, avatar: `race-cat-${index}.png`, chat: `race-chat-${index}`, first_mes: '', mes_example: '',
        shallow: false, tags: [], data: { name, first_mes: '', description: '', extensions: {} },
    }));
    state.groupList = [
        makeGroup('race-group', 'Race Group', characters.map(c => c.avatar)),
        makeGroup('other-group', 'Other Group', characters.map(c => c.avatar)),
    ];
    page.on('pageerror', error => state.pageErrors.push(error.stack || error.message));
    page.on('console', message => {
        if (message.type() === 'warning' || message.type() === 'error') state.warnings.push(message.text());
    });
    let envelopePromise, settings;
    const storage = createMockRoleplayStore(async () => (await envelopePromise).roleplayAccount);
    await page.route('**/api/settings/get', async route => {
        if (isScopedSettingsRead(route.request())) return route.continue();
        const envelope = await (envelopePromise ??= route.fetch().then(r => r.json()));
        if (!settings) {
            settings = JSON.parse(envelope.settings);
            settings.active_character = '';
            settings.active_group = '';
            Object.assign(settings.oai_settings, { prompts: [], prompt_order: [] });
            settings.extension_settings.disabledExtensions = [...new Set([...(settings.extension_settings.disabledExtensions || []), 'third-party/Neconyan-Time-Machine'])];
            // The test reloads the group list itself, at a known point of the open.
            settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanAssistantSeed.v1': 'done' };
        }
        await route.fulfill({ json: { ...envelope, settings: JSON.stringify(settings) } });
    });
    await page.route('**/api/settings/save', async route => {
        const payload = requestJson(route.request());
        settings = { ...payload, _version: Math.max(Date.now(), Number(payload._version || 0) + 1), _settingsRevision: Number(payload._settingsRevision || 0) + 1 };
        await route.fulfill({ json: { result: 'ok', version: settings._version, settingsRevision: settings._settingsRevision } });
    });
    await page.route('**/api/characters/all', route => route.fulfill({ json: characters }));
    await page.route('**/api/characters/chats', route => route.fulfill({ json: [] }));
    await page.route('**/api/characters/edit-attribute', route => route.fulfill({ json: {} }));
    await page.route('**/api/groups/all', route => storage.readGroups(route, state.groupList));
    await page.route('**/api/groups/edit', route => storage.saveGroup(route));
    await page.route('**/api/chats/get', route => storage.read(route));
    await page.route('**/api/chats/group/get', async route => {
        const chatId = String(requestJson(route.request()).id);
        await waitForHold(state, 'get', chatId);
        await storage.read(route, [
            { chat_metadata: {}, user_name: 'unused', character_name: 'unused' },
            { name: 'Race Cat', original_avatar: 'race-cat-0.png', is_user: false, is_system: false, mes: `Hello from ${chatId}`, send_date: '2024-01-01T00:00:00.000Z', extra: {} },
        ]);
    });
    await page.route('**/api/chats/group/info', async route => {
        const chatId = String(requestJson(route.request()).id);
        await waitForHold(state, 'info', chatId);
        await route.fulfill({ json: { file_name: chatId, message_count: 2 } });
    });
    await page.route('**/api/chats/recent', route => route.fulfill({ json: state.groupList.map((group, index) => ({
        file_name: `${group.chat_id}.jsonl`, group: group.id, mes: `Hello from ${group.chat_id}`, chat_items: 2,
        file_size: '1 KB', last_mes: Date.now() - index * 60000,
    })) }));
    await page.route(/\/thumbnail\?/, async route => {
        if (new URL(route.request().url()).searchParams.get('type') === 'avatar') await route.fulfill({ path: avatarImage });
        else await route.continue();
    });
    for (const endpoint of ['**/api/chats/save', '**/api/chats/group/save']) {
        await page.route(endpoint, route => storage.save(route));
    }
    await page.route('**/api/server-admin/**', route => route.fulfill({ status: 403, json: { error: 'Server administration is disabled in group open tests.' } }));
    await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, route => route.fulfill({ status: 503, json: { error: 'No model requests in group open tests.' } }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.SillyTavern?.getContext && !document.getElementById('preloader'), undefined, { timeout: 60000 });
    await page.waitForFunction(() => window.SillyTavern.getContext().characters.some(character => character.avatar === 'race-cat-0.png'));
    await page.addStyleTag({ content: '#nn-update-toast { display: none !important; }' });
    await expect(page.locator('body')).toHaveClass(/neconyan-home-visible/);
    await expect(recentGroupButton(page, 'race-group')).toBeVisible();
    return state;
}

function recentGroupButton(page, groupId) {
    return page.locator(`.welcomePanel .recentChat.group[data-group="${groupId}"] .recentChatOpen`).first();
}

async function press(page, locator, device) {
    if (device.name === 'phone') await locator.tap();
    else await locator.click();
}

async function reloadGroupList(page) {
    // The quiet assistant install and other background work refresh the library like this.
    await page.evaluate(async () => {
        const core = await import('/script.js');
        await core.getCharacters();
    });
}

async function openState(page) {
    return page.evaluate(async () => {
        const groupChats = await import('/scripts/group-chats.js');
        return {
            selectedGroup: groupChats.selected_group,
            chatId: window.SillyTavern.getContext().chatId,
            homeVisible: document.body.classList.contains('neconyan-home-visible'),
            messages: [...document.querySelectorAll('#chat .mes .mes_text')].map(node => node.textContent.trim()),
        };
    });
}

for (const device of devices) {
    test.describe(`group open during a group list reload (${device.name})`, () => {
        test.use(device.options);

        for (const [stage, moment] of [['info', 'its chats are checked'], ['get', 'its chat loads']]) {
            test(`the group still opens when the list reloads while ${moment}`, async ({ page }) => {
                const state = await openRaceFixture(page);
                const hold = holdGroupChatLoad(state, 'race-group-chat', stage);
                await press(page, recentGroupButton(page, 'race-group'), device);
                await hold.arrived;
                await reloadGroupList(page);
                hold.release();

                await expect(page.locator('#chat .mes .mes_text').filter({ hasText: 'Hello from race-group-chat' })).toBeVisible();
                await expect(page.locator('#send_textarea')).toBeVisible();
                await expect(page.locator('body')).not.toHaveClass(/neconyan-home-visible/);
                expect(await openState(page)).toMatchObject({ selectedGroup: 'race-group', chatId: 'race-group-chat', homeVisible: false });
                expect(state.pageErrors).toEqual([]);
            });
        }

        test('a group deleted mid-open says so instead of failing silently', async ({ page }) => {
            const state = await openRaceFixture(page);
            const hold = holdGroupChatLoad(state, 'race-group-chat');
            await press(page, recentGroupButton(page, 'race-group'), device);
            await hold.arrived;
            state.groupList = state.groupList.filter(group => group.id !== 'race-group');
            await reloadGroupList(page);
            hold.release();

            await expect(page.locator('#toast-container .toast-error')).toContainText('The group \'Race Group\' no longer exists, so it could not open.');
            await expect.poll(() => state.warnings.some(text => text.includes('Group race-group no longer exists'))).toBe(true);
            const after = await openState(page);
            expect(after.selectedGroup).toBeNull();
            expect(after.messages).toEqual([]);
            expect(after.homeVisible).toBe(true);
            await expect(page.locator('#toast-container')).not.toContainText('Try again');
            expect(state.pageErrors).toEqual([]);
        });

        test('a newer open wins over the one the reload interrupted', async ({ page }) => {
            const state = await openRaceFixture(page);
            const hold = holdGroupChatLoad(state, 'race-group-chat');
            await press(page, recentGroupButton(page, 'race-group'), device);
            await hold.arrived;
            await press(page, recentGroupButton(page, 'other-group'), device);
            await expect(page.locator('#chat .mes .mes_text').filter({ hasText: 'Hello from other-group-chat' })).toBeVisible();
            await reloadGroupList(page);
            const settled = page.waitForResponse(response => response.url().endsWith('/api/chats/group/get'));
            hold.release();
            await settled;
            // Give the interrupted open every chance to finish what it started.
            await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));

            const after = await openState(page);
            expect(after).toMatchObject({ selectedGroup: 'other-group', chatId: 'other-group-chat', homeVisible: false });
            expect(after.messages).toEqual(['Hello from other-group-chat']);
            await expect(page.locator('#toast-container .toast-error')).toHaveCount(0);
            expect(state.pageErrors).toEqual([]);
        });
    });
}
