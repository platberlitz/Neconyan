/* global document, window */
/* eslint-disable playwright/no-standalone-expect -- Assertions in test-owned helpers. */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable fixture.');
test.setTimeout(180000);

const CONFIG = '/api/neconyan-conversation';
const REFUSED_TOAST = 'This conversation could not be opened. Choose it from Characters or Home.';

function soloKeyFor(account, avatar) {
    return account.personaId ? `persona:${encodeURIComponent(account.personaId)}:${avatar}` : avatar;
}

function soloRecord(store, key) {
    const record = store.characters[key];
    return record ? { memorySummary: '', memoryMessageCount: 0, memoryUpdatedAt: 0, ...structuredClone(record) } : null;
}

function hasNavigationTargetForKey(store, key) {
    return Object.values(store.navigationTargets || {}).some(entry => entry?.threadKey === key);
}

async function addCard(account, name) {
    const created = await account.context.request.post('/api/characters/create', {
        headers: account.headers,
        data: {
            ch_name: name,
            description: `${name} is a test pal.`,
            first_mes: 'Hello.',
            mes_example: `${name}: Hello.`,
        },
    });
    expect(created.ok(), `creating the card named ${name}`).toBe(true);
    return { avatar: await created.text(), name };
}

async function addPal(account, name, { solo = true } = {}) {
    const pal = await addCard(account, name);
    if (!solo) return { ...pal, threadKey: null };
    const current = await account.post(`${CONFIG}/store/get`);
    const thread = await account.post(`${CONFIG}/thread/save`, {
        avatar: pal.avatar,
        personaId: account.personaId,
        version: current.version,
        messages: [{
            id: `seed-${pal.avatar.replace(/[^A-Za-z0-9]/g, '')}`,
            role: 'user',
            name: 'User',
            mes: `Original question for ${name}.`,
            timestamp: 1700000000000,
        }],
    });
    await account.changeStore((store) => {
        Object.assign(store.characters[thread.threadKey].settings, {
            enabled: true,
            availability: 'online',
            reply_delay_multiplier: 0,
            connection_profile: 'durable',
            auto_message: false,
            proactive_messaging: false,
            auto_character_chat: false,
            roleplay_reactions: false,
            multi_char: false,
            image_gen_enabled: false,
        });
    });
    return { ...pal, threadKey: thread.threadKey };
}

async function groupWithHistory(account, members) {
    const state = await account.post(`${CONFIG}/store/get`);
    const { group } = await account.post(`${CONFIG}/group/create`, {
        version: state.version,
        personaId: account.personaId,
        members,
        name: 'Synthetic group',
        settings: {
            enabled: true,
            availability: 'online',
            connection_profile: 'durable',
            auto_character_chat: false,
        },
    });
    const { version } = await account.post(`${CONFIG}/store/get`);
    await account.post(`${CONFIG}/message/append`, {
        avatar: members[0],
        groupId: group.id,
        personaId: account.personaId,
        version,
        text: 'Group seed question',
    });
    const keys = Object.keys((await account.store()).characters).filter(key => key.includes(`group:${group.id}:`));
    expect(keys).toHaveLength(1);
    return { group, key: keys[0] };
}

async function openWorkspace(page, avatar, groupId = null) {
    await page.evaluate(async ({ avatar: targetAvatar, groupId: targetGroupId }) => {
        await window.SillyTavern.getContext().getCharacters();
        await (await import('/scripts/neconyan-conversation/chrome.js'))
            .openConversationWorkspaceForAvatar(targetAvatar, targetGroupId ? { groupId: targetGroupId } : undefined);
    }, { avatar, groupId });
    await expect(page.locator('#sb_conversation_input')).toBeVisible();
}

async function flushStore(page) {
    const flushed = await page.evaluate(async () => (
        await import('/scripts/neconyan-conversation/store-sync.js')
    ).flushConversationStore());
    expect(flushed).toBe(true);
}

async function readWorkspaceState(page) {
    return page.evaluate(async () => {
        const { conversationState } = await import('/scripts/neconyan-conversation/state.js');
        const context = await import('/scripts/neconyan-conversation/context.js');
        const avatar = conversationState.conversationSelectedAvatar || context.getCurrentCharAvatar();
        const groupId = conversationState.conversationSelectedGroupId || '';
        const threadStore = avatar
            ? context.getConversationThreadStore(avatar, { groupId: groupId || null, create: false })
            : null;
        return {
            open: Boolean(conversationState.conversationWorkspaceOpen),
            group: groupId,
            avatar: avatar || '',
            branchId: threadStore?.activeBranchId || '',
        };
    });
}

async function captureOpeners(page, key, pair, senderName) {
    const url = '/?' + new URLSearchParams({
        neconyanView: 'conversation',
        neconyanAvatar: pair.avatar,
        groupId: pair.groupId,
        branchId: pair.branchId,
        personaId: pair.personaId,
    }).toString();

    await page.evaluate(async ({ key: captureKey, pair: targetPair, senderName: authorName }) => {
        window.__capturedOpeners = window.__capturedOpeners || {};
        const event = new CustomEvent('sb:open-conversation-workspace', { detail: targetPair });
        let click = null;
        const original = window.toastr.info;
        try {
            window.toastr.info = function (msg, title, options) {
                click = options?.onclick || null;
                return original.call(this, msg, title, options);
            };
            (await import('/scripts/neconyan-conversation/notifications.js')).showConversationToast(
                targetPair.avatar,
                { id: `old-alert-${captureKey}`, mes: 'Historical message', name: authorName },
                targetPair,
            );
        } finally {
            window.toastr.info = original;
        }
        window.__capturedOpeners[captureKey] = { click, event };
    }, { key, pair, senderName });

    return { key, pair, url };
}

async function replayInPageOpener(page, openerType, captureKey) {
    await page.evaluate(({ type, key }) => {
        const entry = window.__capturedOpeners?.[key];
        if (!entry) throw new Error(`Missing captured opener for ${key}`);
        if (type === 'notification') {
            entry.click();
            return;
        }
        window.dispatchEvent(entry.event);
    }, { type: openerType, key: captureKey });
}

async function navigateDeepLink(page, url) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'), undefined, { timeout: 60000 });
    await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
}

test('removed member with existing solo DM opens the group on explicit main across notification, workspace event, and deep link', async ({ app }) => {
    const account = await app.account();
    const A = { avatar: account.avatar, name: 'Durable Nova' };
    const B = await addPal(account, 'Stale Pal', { solo: true });
    const C = await addPal(account, 'Staying Pal', { solo: true });
    const { group } = await groupWithHistory(account, [A.avatar, B.avatar, C.avatar]);

    const page = await account.open({ workspace: false });
    await openWorkspace(page, A.avatar, group.id);
    const captured = await captureOpeners(page, 'b-main', {
        avatar: B.avatar,
        groupId: group.id,
        branchId: 'main',
        personaId: account.personaId,
    }, B.name);

    await page.evaluate(async ({ groupId, removeAvatar, personaId }) => {
        await (await import('/scripts/neconyan-conversation/dm-edits.js')).updateConversationGroupMembers({
            groupId,
            remove: [removeAvatar],
            add: [],
            personaId,
        });
    }, { groupId: group.id, removeAvatar: B.avatar, personaId: account.personaId });
    expect((await account.store()).groups.find(item => item.id === group.id)?.members).not.toContain(B.avatar);

    await flushStore(page);
    const beforeStore = await account.store();
    const soloBefore = soloRecord(beforeStore, B.threadKey);
    expect(hasNavigationTargetForKey(beforeStore, B.threadKey)).toBe(false);

    for (const opener of ['notification', 'event']) {
        await openWorkspace(page, C.avatar);
        await expect.poll(() => readWorkspaceState(page)).toEqual({
            open: true,
            group: '',
            avatar: C.avatar,
            branchId: 'main',
        });
        await replayInPageOpener(page, opener, captured.key);
        await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
            open: true,
            group: group.id,
            avatar: A.avatar,
            branchId: 'main',
        });
        await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Group seed question' }).first()).toBeVisible();
        await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Original question for Stale Pal.' })).toHaveCount(0);

        await flushStore(page);
        const afterStore = await account.store();
        expect(soloRecord(afterStore, B.threadKey)).toEqual(soloBefore);
        expect(hasNavigationTargetForKey(afterStore, B.threadKey)).toBe(false);
    }

    await navigateDeepLink(page, captured.url);
    await expect.poll(() => page.evaluate(() => !window.location.search.includes('neconyanView')), { timeout: 30000 }).toBe(true);
    await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
        open: true,
        group: group.id,
        avatar: A.avatar,
        branchId: 'main',
    });
    await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Group seed question' }).first()).toBeVisible();
    await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Original question for Stale Pal.' })).toHaveCount(0);

    await flushStore(page);
    const afterStore = await account.store();
    expect(soloRecord(afterStore, B.threadKey)).toEqual(soloBefore);
    expect(hasNavigationTargetForKey(afterStore, B.threadKey)).toBe(false);
});

test('removed member with absent solo DM opens the group without creating a solo DM for both omitted and explicit main branch', async ({ app }) => {
    const account = await app.account();
    const A = { avatar: account.avatar, name: 'Durable Nova' };
    const B = await addPal(account, 'Stale Pal', { solo: false });
    const C = await addPal(account, 'Staying Pal', { solo: true });
    const { group } = await groupWithHistory(account, [A.avatar, B.avatar, C.avatar]);
    const soloKey = soloKeyFor(account, B.avatar);

    const page = await account.open({ workspace: false });
    await openWorkspace(page, A.avatar, group.id);
    const omitted = await captureOpeners(page, 'omitted', {
        avatar: B.avatar,
        groupId: group.id,
        branchId: '',
        personaId: account.personaId,
    }, B.name);
    const explicit = await captureOpeners(page, 'main', {
        avatar: B.avatar,
        groupId: group.id,
        branchId: 'main',
        personaId: account.personaId,
    }, B.name);

    await page.evaluate(async ({ groupId, removeAvatar, personaId }) => {
        await (await import('/scripts/neconyan-conversation/dm-edits.js')).updateConversationGroupMembers({
            groupId,
            remove: [removeAvatar],
            add: [],
            personaId,
        });
    }, { groupId: group.id, removeAvatar: B.avatar, personaId: account.personaId });

    await flushStore(page);
    expect((await account.store()).characters[soloKey]).toBeUndefined();

    for (const captured of [omitted, explicit]) {
        for (const opener of ['notification', 'event']) {
            await openWorkspace(page, C.avatar);
            await expect.poll(() => readWorkspaceState(page)).toEqual({
                open: true,
                group: '',
                avatar: C.avatar,
                branchId: 'main',
            });
            await replayInPageOpener(page, opener, captured.key);
            await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
                open: true,
                group: group.id,
                avatar: A.avatar,
                branchId: 'main',
            });
            await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Group seed question' }).first()).toBeVisible();
            await flushStore(page);
            const afterStore = await account.store();
            expect(afterStore.characters[soloKey]).toBeUndefined();
            expect(hasNavigationTargetForKey(afterStore, soloKey)).toBe(false);
        }
    }

    for (const captured of [omitted, explicit]) {
        await navigateDeepLink(page, captured.url);
        await expect.poll(() => page.evaluate(() => !window.location.search.includes('neconyanView')), { timeout: 30000 }).toBe(true);
        await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
            open: true,
            group: group.id,
            avatar: A.avatar,
            branchId: 'main',
        });
        await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Group seed question' }).first()).toBeVisible();
        await flushStore(page);
        const afterStore = await account.store();
        expect(afterStore.characters[soloKey]).toBeUndefined();
        expect(hasNavigationTargetForKey(afterStore, soloKey)).toBe(false);
    }
});

test('removed former thread holder (and deleted member card) resolves to the new holder and honors a named branch across all three openers', async ({ app }) => {
    const account = await app.account();
    const A = { avatar: account.avatar, name: 'Durable Nova' };
    const B = await addPal(account, 'Former Holder', { solo: false });
    const C = await addPal(account, 'Staying Pal', { solo: true });
    const { group, key } = await groupWithHistory(account, [B.avatar, A.avatar, C.avatar]);
    const soloKey = soloKeyFor(account, B.avatar);

    await account.changeStore((store) => {
        const thread = store.characters[key];
        thread.branches['side-chat'] = {
            ...structuredClone(thread.branches.main),
            id: 'side-chat',
            name: 'Side chat',
            messages: [{
                id: 'side-chat-note',
                role: 'character',
                name: B.name,
                speakerAvatar: B.avatar,
                mes: 'Side chat group note.',
                timestamp: 1700000001000,
            }],
            preview: 'Side chat group note.',
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        };
        thread.activeBranchId = 'main';
    });

    const page = await account.open({ workspace: false });
    await openWorkspace(page, B.avatar, group.id);
    const captured = await captureOpeners(page, 'b-side-chat', {
        avatar: B.avatar,
        groupId: group.id,
        branchId: 'side-chat',
        personaId: account.personaId,
    }, B.name);

    await page.evaluate(async ({ groupId, removeAvatar, personaId }) => {
        await (await import('/scripts/neconyan-conversation/dm-edits.js')).updateConversationGroupMembers({
            groupId,
            remove: [removeAvatar],
            add: [],
            personaId,
        });
    }, { groupId: group.id, removeAvatar: B.avatar, personaId: account.personaId });

    const deletedCard = await account.context.request.post('/api/characters/delete', {
        headers: account.headers,
        data: { avatar_url: B.avatar },
    });
    expect(deletedCard.ok()).toBe(true);

    const cardAfterDelete = await page.evaluate(async (avatar) => {
        await window.SillyTavern.getContext().getCharacters();
        return (await import('/scripts/neconyan-conversation/media.js')).getCharacterForAvatar(avatar);
    }, B.avatar);
    expect(cardAfterDelete).toBeNull();

    for (const opener of ['notification', 'event']) {
        await page.evaluate(async ({ holderAvatar, groupId }) => {
            const context = await import('/scripts/neconyan-conversation/context.js');
            context.setActiveConversationBranch(holderAvatar, 'main', { groupId, persist: true });
        }, { holderAvatar: A.avatar, groupId: group.id });
        await flushStore(page);

        await openWorkspace(page, C.avatar);
        await expect.poll(() => readWorkspaceState(page)).toEqual({
            open: true,
            group: '',
            avatar: C.avatar,
            branchId: 'main',
        });
        await replayInPageOpener(page, opener, captured.key);

        await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
            open: true,
            group: group.id,
            avatar: A.avatar,
            branchId: 'side-chat',
        });
        await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Side chat group note.' }).first()).toBeVisible();

        await flushStore(page);
        const afterStore = await account.store();
        expect(afterStore.characters[soloKey]).toBeUndefined();
        expect(hasNavigationTargetForKey(afterStore, soloKey)).toBe(false);
    }

    await page.evaluate(async ({ holderAvatar, groupId }) => {
        const context = await import('/scripts/neconyan-conversation/context.js');
        context.setActiveConversationBranch(holderAvatar, 'main', { groupId, persist: true });
    }, { holderAvatar: A.avatar, groupId: group.id });
    await flushStore(page);

    await navigateDeepLink(page, captured.url);
    await expect.poll(() => page.evaluate(() => !window.location.search.includes('neconyanView')), { timeout: 30000 }).toBe(true);
    await expect.poll(() => readWorkspaceState(page), { timeout: 30000 }).toEqual({
        open: true,
        group: group.id,
        avatar: A.avatar,
        branchId: 'side-chat',
    });
    await expect(page.locator('article.sb-conversation-message').filter({ hasText: 'Side chat group note.' }).first()).toBeVisible();

    await flushStore(page);
    const afterStore = await account.store();
    expect(afterStore.characters[soloKey]).toBeUndefined();
    expect(hasNavigationTargetForKey(afterStore, soloKey)).toBe(false);
});

test('deleted group refuses cleanly across all three openers without opening an existing solo DM or creating an empty solo DM', async ({ app }) => {
    const account = await app.account();
    const A = { avatar: account.avatar, name: 'Durable Nova' };
    const B1 = await addPal(account, 'Solo Stale Pal', { solo: true });
    const B2 = await addPal(account, 'Absent Stale Pal', { solo: false });
    const C = await addPal(account, 'Outside Pal', { solo: true });
    const { group } = await groupWithHistory(account, [A.avatar, B1.avatar, B2.avatar]);
    const b2SoloKey = soloKeyFor(account, B2.avatar);

    const page = await account.open({ workspace: false });
    await openWorkspace(page, A.avatar, group.id);
    const captures = [
        await captureOpeners(page, 'b1-main', { avatar: B1.avatar, groupId: group.id, branchId: 'main', personaId: account.personaId }, B1.name),
        await captureOpeners(page, 'b1-omitted', { avatar: B1.avatar, groupId: group.id, branchId: '', personaId: account.personaId }, B1.name),
        await captureOpeners(page, 'b2-main', { avatar: B2.avatar, groupId: group.id, branchId: 'main', personaId: account.personaId }, B2.name),
        await captureOpeners(page, 'b2-omitted', { avatar: B2.avatar, groupId: group.id, branchId: '', personaId: account.personaId }, B2.name),
    ];

    await page.evaluate(async ({ avatar, groupId, personaId }) => {
        await (await import('/scripts/neconyan-conversation/dm-edits.js')).deleteConversationDm({
            avatar,
            groupId,
            personaId,
        });
    }, { avatar: A.avatar, groupId: group.id, personaId: account.personaId });

    await flushStore(page);
    const beforeStore = await account.store();
    expect(beforeStore.groups.find(item => item.id === group.id)).toBeUndefined();
    const b1SoloBefore = soloRecord(beforeStore, B1.threadKey);
    expect(beforeStore.characters[b2SoloKey]).toBeUndefined();
    expect(hasNavigationTargetForKey(beforeStore, B1.threadKey)).toBe(false);
    expect(hasNavigationTargetForKey(beforeStore, b2SoloKey)).toBe(false);

    for (const captured of captures) {
        for (const opener of ['notification', 'event']) {
            await openWorkspace(page, C.avatar);
            await expect.poll(() => readWorkspaceState(page)).toEqual({
                open: true,
                group: '',
                avatar: C.avatar,
                branchId: 'main',
            });
            await replayInPageOpener(page, opener, captured.key);
            await flushStore(page);
            expect(await readWorkspaceState(page)).toEqual({
                open: true,
                group: '',
                avatar: C.avatar,
                branchId: 'main',
            });
            const afterStore = await account.store();
            expect(soloRecord(afterStore, B1.threadKey)).toEqual(b1SoloBefore);
            expect(afterStore.characters[b2SoloKey]).toBeUndefined();
            expect(hasNavigationTargetForKey(afterStore, B1.threadKey)).toBe(false);
            expect(hasNavigationTargetForKey(afterStore, b2SoloKey)).toBe(false);
        }
    }

    for (const captured of captures) {
        await navigateDeepLink(page, captured.url);
        await expect(page.locator('.toast-message').filter({ hasText: REFUSED_TOAST }).first()).toBeVisible({ timeout: 30000 });
        const state = await readWorkspaceState(page);
        expect(state.open).toBe(false);
        expect(state.avatar).not.toBe(B1.avatar);
        expect(state.avatar).not.toBe(B2.avatar);

        await flushStore(page);
        const afterStore = await account.store();
        expect(soloRecord(afterStore, B1.threadKey)).toEqual(b1SoloBefore);
        expect(afterStore.characters[b2SoloKey]).toBeUndefined();
        expect(hasNavigationTargetForKey(afterStore, B1.threadKey)).toBe(false);
        expect(hasNavigationTargetForKey(afterStore, b2SoloKey)).toBe(false);
    }
});
