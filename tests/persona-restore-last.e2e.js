/* global window */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves, openPersonaEditor } from './chat-scroll-regression-helpers.js';
import { createMockRoleplayStore, requestJson } from './roleplay-browser-fixture.js';

const personas = { 'default.png': 'Rin', 'rin 2.png': 'Rin', 'ash.png': 'Ash' };
const rin = { name: 'Rin', is_user: true, force_avatar: '/thumbnail?type=persona&file=rin%202.png' };
const ash = { name: 'Ash', is_user: true, force_avatar: '/User%20Avatars/ash.png' };
const reply = { name: 'Cat', is_user: false };

async function prepare(page, enabled = false) {
    const { promise: account, resolve: setAccount } = Promise.withResolvers();
    const store = createMockRoleplayStore(() => account);
    await isolateSettingsSaves(page, settings => {
        settings.firstRun = false;
        settings.active_character = settings.active_group = '';
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'neconyanToolTourInvite.persona': 'seen', 'NeconyanAssistantSeed.v1': 'done' };
        settings.user_avatar = 'default.png';
        if (enabled) settings.power_user.persona_restore_last = true;
        Object.assign(settings.power_user, {
            personas, default_persona: 'default.png', persona_auto_lock: false,
            persona_descriptions: Object.fromEntries(Object.keys(personas).map(id => [id, { description: id, connections: [] }])),
        });
    }, data => { if (data.roleplayAccount) setAccount(data.roleplayAccount); });
    await page.route('**/api/extensions/discover', route => route.fulfill({ json: [] }));
    await page.route('**/thumbnail?*', route => route.fulfill({ path: '../public/img/user-default.png' }));
    await page.route('**/api/avatars/get?*', route => route.fulfill({ json: Object.keys(personas) }));
    await page.route('**/api/characters/all', route => route.fulfill({ json: ['cat.png', 'kitten.png'].map(avatar => ({
        name: 'Cat', avatar, chat: 'first', first_mes: '', mes_example: '', shallow: false, data: {},
    })) }));
    await page.route('**/api/characters/edit-attribute', route => route.fulfill({ json: {} }));
    await page.route('**/api/characters/chats', route => route.fulfill({
        json: [{ file_name: requestJson(route.request()).file_name || 'first', last_mes: Date.now() }],
    }));
    await page.route('**/api/groups/all', route => store.readGroups(route, [{
        id: 'cats', name: 'Cats', members: ['cat.png', 'kitten.png'], disabled_members: [], chat_id: 'group-chat', chats: ['group-chat'], chat_metadata: {},
    }]));
    await page.route('**/api/groups/edit', route => store.saveGroup(route));
    await page.route('**/api/chats/group/info', route => route.fulfill({ json: { file_name: 'group-chat', message_count: 2 } }));
    const history = {
        first: [ash, rin, reply, { ...ash, is_system: true }],
        missing: [ash, { ...rin, force_avatar: '/User%20Avatars/deleted.png' }],
        ambiguous: [{ name: 'Rin', is_user: true }],
        legacy: [{ name: 'Ash', is_user: true }],
        greeting: [reply],
        note: [{ ...rin, force_avatar: '/user/images/persona-notes/winter.png', extra: { persona_avatar: 'rin 2.png' } }],
    };
    const read = route => {
        const { file_name, avatar_url } = requestJson(route.request());
        const messages = avatar_url === 'kitten.png' ? [ash] : history[file_name] ?? [rin, reply];
        return store.read(route, [
            { chat_metadata: file_name === 'locked' ? { tainted: true, persona: 'ash.png' } : { tainted: true } },
            ...messages.map(message => ({ is_system: false, mes: 'Hello', send_date: '2026-01-01', extra: {}, ...message })),
        ]);
    };
    for (const prefix of ['', 'group/']) {
        await page.route(`**/api/chats/${prefix}get`, read);
        await page.route(`**/api/chats/${prefix}patch`, route => route.fulfill({ status: 404 }));
        await page.route(`**/api/chats/${prefix}save`, route => store.save(route));
    }
    await page.addInitScript(() => window.addEventListener('neconyan:ready', () => { window.personaTestReady = true; }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.personaTestReady);
}

async function open(page, file, avatar = 'cat.png') {
    return page.evaluate(async ({ file, avatar }) => {
        const core = await import('/script.js');
        if (file === 'group-chat') await (await import('/scripts/group-chats.js')).openGroupChat('cats', file);
        else if (file === 'note') await core.openSavedCharacterChat(avatar, file);
        else await core.openCharacterChat(file, { avatar });
        return [core.getCurrentChatId(), (await import('/scripts/personas.js')).user_avatar, core.chat_metadata.persona ?? null];
    }, { file, avatar });
}

for (const phone of [true, false]) {
    test.describe(`Persona history on ${phone ? 'phone' : 'desktop'}`, () => {
        test.use({ viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 }, isMobile: phone, hasTouch: phone });
        test('starts off and remembers the choice after reloading', async ({ page }) => {
            await prepare(page);
            expect(await open(page, 'first')).toEqual(['first', 'default.png', null]);
            await page.evaluate(() => window.NeconyanShell.openTab('characters', 'persona'));
            await openPersonaEditor(page, 'tools');
            const checkbox = page.locator('#persona_restore_last');
            await expect(checkbox).not.toBeChecked();
            const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save') && requestJson(response.request()).power_user?.persona_restore_last);
            await checkbox.check();
            await saved;
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => window.personaTestReady);
            await expect(checkbox).toBeChecked();
            expect(await open(page, 'first')).toEqual(['first', 'rin 2.png', null]);
        });

        test('restores character and group history and respects locks', async ({ page }) => {
            await prepare(page, true);
            expect(await open(page, 'first')).toEqual(['first', 'rin 2.png', null]);
            expect(await open(page, 'first', 'kitten.png')).toEqual(['first', 'ash.png', null]);
            expect(await open(page, 'group-chat')).toEqual(['group-chat', 'rin 2.png', null]);
            expect(await open(page, 'locked')).toEqual(['locked', 'ash.png', 'ash.png']);
            expect(await open(page, 'note')).toEqual(['note', 'rin 2.png', null]);
            await page.evaluate(async () => {
                const { power_user } = await import('/scripts/power-user.js');
                power_user.persona_descriptions['ash.png'].connections = [{ type: 'character', id: 'cat.png' }];
            });
            expect(await open(page, 'first')).toEqual(['first', 'ash.png', null]);
        });

        test('avoids guessing and follows a new send without locking', async ({ page }) => {
            await prepare(page, true);
            expect(await open(page, 'missing')).toEqual(['missing', 'default.png', null]);
            expect(await open(page, 'legacy')).toEqual(['legacy', 'ash.png', null]);
            expect(await open(page, 'ambiguous')).toEqual(['ambiguous', 'default.png', null]);
            await page.evaluate(async () => {
                const { setUserAvatar } = await import('/scripts/personas.js');
                await setUserAvatar('ash.png');
                await (await import('/script.js')).sendMessageAsUser('A new choice', '');
            });
            expect(await open(page, 'greeting')).toEqual(['greeting', 'default.png', null]);
            await page.evaluate(async () => { (await import('/scripts/power-user.js')).power_user.persona_auto_lock = true; });
            expect(await open(page, 'ambiguous')).toEqual(['ambiguous', 'ash.png', null]);
            expect(await open(page, 'legacy')).toEqual(['legacy', 'ash.png', null]);
        });
    });
}
