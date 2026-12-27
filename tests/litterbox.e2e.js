/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';

const DAY = 24 * 60 * 60 * 1000;
const TIME_MACHINE = 'third-party/Neconyan-Time-Machine';
const ASK = 'dialog.popup[open]:has(.nn-litterbox-gone)';
const SURE = 'dialog.popup[open]:has(.nn-litterbox-danger)';

test.setTimeout(300000);

const accountRoot = app => path.join(app.dataRoot, 'default-user');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const itemFolder = (app, id) => path.join(accountRoot(app), 'litterbox', 'items', id);

async function openReady(account) {
    const page = await account.open({ workspace: false });
    // The page asks the server whether the Litterbox is on once it is idle; until then deletes show the old dialog.
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    return page;
}

/** The question ignores presses in its first moments, so a double press cannot confirm it. */
async function confirmForGood(page) {
    const sure = page.locator(SURE);
    await expect(sure).toBeVisible();
    await expect(async () => {
        if (await sure.count()) await sure.locator('.nn-litterbox-danger').click();
        await expect(sure).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
}

async function openScreen(page) {
    await page.evaluate(() => { void import('/scripts/litterbox/index.js').then(module => module.openLitterbox()); });
    const screen = page.locator('.nn-litterbox-dialog');
    await expect(screen).toBeVisible();
    return screen;
}

const boxes = locator => locator.evaluateAll(nodes => nodes.map(node => {
    const { left, right, top, width, height } = node.getBoundingClientRect();
    return { text: node.innerText.trim(), left, right, top, width, height };
}));

const contrast = button => button.evaluate(element => {
    const paint = layers => {
        const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
        for (const layer of layers) {
            context.fillStyle = layer;
            context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => value / 255)
            .map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    };
    const style = window.getComputedStyle(element);
    const under = window.getComputedStyle(element.closest('dialog')).backgroundColor;
    const [light, dark] = [paint([under, style.backgroundColor]), paint([under, style.backgroundColor, style.color])].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
});

const sidewaysOverflow = page => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('phone: a deleted character comes back with its chat and tags', async ({ app }) => {
    const account = await app.account({ phone: true, seedConversation: false,
        configureSettings: saved => { saved.tags = [...(saved.tags ?? []), { id: 'lb-cosy', name: 'Cosy' }]; } });
    const { avatar } = account;
    const card = path.join(accountRoot(app), 'characters', avatar);
    const chat = path.join(accountRoot(app), 'chats', path.parse(avatar).name, 'Old harbour.jsonl');
    fs.mkdirSync(path.dirname(chat), { recursive: true });
    fs.writeFileSync(chat, [
        { user_name: 'User', character_name: 'Durable Nova', create_date: '2025-01-01T00:00:00.000Z', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, send_date: '2025-01-01T00:00:01.000Z', mes: 'The harbour is quiet.' },
        { name: 'User', is_user: true, send_date: '2025-01-01T00:00:02.000Z', mes: 'Then we wait.' },
    ].map(line => JSON.stringify(line)).join('\n'));
    const cardBefore = fs.readFileSync(card);

    const page = await openReady(account);
    await page.evaluate(async avatar => {
        const app = await import('/script.js');
        const { tag_map } = await import('/scripts/tags.js');
        await app.getCharacters();
        tag_map[avatar] = ['lb-cosy'];
        await app.saveSettings(0, { returnResult: true });
        await app.selectCharacterById(app.characters.findIndex(character => character.avatar === avatar));
    }, avatar);
    const state = () => page.evaluate(async avatar => {
        const { characters } = await import('/script.js');
        const { tag_map } = await import('/scripts/tags.js');
        return { listed: characters.some(character => character.avatar === avatar), tags: tag_map[avatar] ?? null };
    }, avatar);

    await page.evaluate(() => document.getElementById('delete_button').click());
    const ask = page.locator(ASK);
    await expect(ask).toBeVisible();
    const buttons = (await boxes(ask.locator('.popup-controls .menu_button:visible'))).sort((a, b) => a.top - b.top);
    expect(buttons.map(button => button.text)).toEqual(['Move to Litterbox', 'Keep', 'Delete for good']);
    for (const button of buttons) {
        expect(button.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(button.width - buttons[0].width)).toBeLessThan(1);
    }
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);

    await ask.locator('input[type=checkbox]').check();
    await ask.getByText('Move to Litterbox', { exact: true }).click();
    const toast = page.locator('#toast-container .toast', { hasText: 'moved to the Litterbox' });
    await expect(toast).toBeVisible();
    expect(await state()).toEqual({ listed: false, tags: null });
    expect(fs.existsSync(card)).toBe(false);
    expect(fs.existsSync(chat)).toBe(false);

    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('#toast-container')).toContainText('is back');
    await expect.poll(state).toEqual({ listed: true, tags: ['lb-cosy'] });
    expect(fs.readFileSync(card).equals(cardBefore)).toBe(true);
    const messages = fs.readFileSync(chat, 'utf8').trim().split('\n').slice(1).map(line => JSON.parse(line).mes);
    expect(messages).toEqual(['The harbour is quiet.', 'Then we wait.']);
    expect((await account.post('/api/litterbox/list')).ids).toEqual([]);
});

test('phone: a move toast closes with X, and a restored chat returns to Home', async ({ app }) => {
    const account = await app.account({ phone: true, seedConversation: false });
    const { avatar } = account;
    const chat = path.join(accountRoot(app), 'chats', path.parse(avatar).name, 'Tide pool.jsonl');
    fs.mkdirSync(path.dirname(chat), { recursive: true });
    fs.writeFileSync(chat, [
        { user_name: 'User', character_name: 'Durable Nova', create_date: '2025-01-01T00:00:00.000Z', chat_metadata: {} },
        { name: 'Durable Nova', is_user: false, send_date: '2025-01-01T00:00:01.000Z', mes: 'The tide is low.' },
    ].map(line => JSON.stringify(line)).join('\n'));

    const page = await openReady(account);
    await page.evaluate(async () => {
        const welcome = await import('/scripts/welcome-screen.js');
        await welcome.openWelcomeScreen({ force: true });
    });
    const recent = page.locator('#welcome-recent-chat-list .recentChat[data-file="Tide pool"]');
    await expect(recent).toBeVisible();
    await recent.locator('.deleteChat').click();
    const ask = page.locator(ASK);
    await expect(ask).toBeVisible();
    await ask.getByText('Move to Litterbox', { exact: true }).click();

    const toast = page.locator('#toast-container .toast', { hasText: 'moved to the Litterbox' });
    await expect(toast).toBeVisible();
    await expect(recent).toHaveCount(0);
    const close = toast.locator('.toast-close-button');
    await expect(close).toBeVisible();
    await expect(close).toHaveAttribute('aria-label', 'Close');
    await close.click();
    await expect(toast).toHaveCount(0);

    const screen = await openScreen(page);
    const row = screen.locator('.nn-litterbox-row', { hasText: 'Tide pool' });
    await expect(row).toBeVisible();
    await row.locator('.notes-primary').click();
    await expect(page.locator('#toast-container')).toContainText('is back');
    await expect.poll(() => page.locator('#welcome-recent-chat-list .recentChat[data-file="Tide pool"]').count()).toBe(1);
    await screen.locator('.popup-button-ok').click();
});

test('desktop: Delete for good asks twice, and the screen restores and empties', async ({ app }) => {
    const account = await app.account({ seedConversation: false });
    const world = name => path.join(accountRoot(app), 'worlds', `${name}.json`);
    const preset = path.join(accountRoot(app), 'OpenAI Settings', 'Cosy.json');
    for (const name of ['Atlas', 'Spare']) await account.post('/api/worldinfo/edit', { name, data: { entries: {} } });
    await account.post('/api/presets/save', { apiId: 'openai', name: 'Cosy', preset: { temperature: 1 } });
    const presetBefore = readJson(preset);

    const page = await openReady(account);
    await page.evaluate(async () => {
        const worlds = await import('/scripts/world-info.js');
        await worlds.updateWorldInfoList();
        await worlds.showWorldEditor('Atlas');
    });
    const askToDelete = async () => {
        await page.evaluate(() => document.getElementById('world_popup_delete').click());
        await page.locator(ASK).getByText('Delete for good', { exact: true }).click();
        await expect(page.locator(SURE)).toBeVisible();
    };
    await askToDelete();
    await expect(page.locator(SURE).locator('.popup-button-cancel')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator(SURE)).toHaveCount(0);
    expect(fs.existsSync(world('Atlas'))).toBe(true);

    await askToDelete();
    await confirmForGood(page);
    await expect.poll(() => fs.existsSync(world('Atlas'))).toBe(false);
    expect((await account.post('/api/litterbox/list')).ids).toEqual([]);

    const deletePreset = async () => (await account.post('/api/presets/delete', { apiId: 'openai', name: 'Cosy' })).litterbox.id;
    let id = await deletePreset();
    await account.post('/api/worldinfo/delete', { name: 'Spare' });
    await page.getByRole('button', { name: 'Litterbox', exact: true }).first().click();
    const screen = page.locator('.nn-litterbox-dialog');
    await expect(screen.locator('.nn-litterbox-row')).toHaveCount(2);
    await page.evaluate(() => document.querySelector('#sb-accent-primary-picker').dispatchEvent(new window.CustomEvent('change', { detail: { rgba: 'rgba(110,231,183,1)' } })));
    const presets = screen.locator('[data-filter]').filter({ hasText: 'Presets' });
    await presets.click();
    await expect(screen.locator('.nn-litterbox-row')).toHaveCount(1);
    await expect.poll(() => presets.evaluate(element => element.matches(':hover'))).toBe(true);
    await settleCssTransitions(page);
    expect(await contrast(presets)).toBeGreaterThan(4.5);
    await screen.getByRole('button', { name: 'Restore Cosy' }).click();
    await expect(page.locator('#toast-container')).toContainText('Cosy');
    await expect.poll(() => fs.existsSync(preset)).toBe(true);
    expect(readJson(preset)).toEqual(presetBefore);
    await screen.locator('.popup-button-ok').click();
    await expect(screen).toHaveCount(0);

    id = await deletePreset();
    await openScreen(page);
    await screen.locator(`[data-litterbox-item="${id}"]`).getByRole('button', { name: 'Delete Cosy now' }).click();
    await confirmForGood(page);
    await expect(screen.locator('.nn-litterbox-row')).toHaveCount(1);
    expect(fs.existsSync(itemFolder(app, id))).toBe(false);
    await screen.getByText('Empty Litterbox', { exact: true }).click();
    await confirmForGood(page);
    await expect(screen).toContainText('The Litterbox is empty.');
    expect((await account.post('/api/litterbox/list')).ids).toEqual([]);
});

test('desktop: the timer gives a day of notice, then deletes for good', async ({ app }) => {
    const account = await app.account({ seedConversation: false });
    const ids = {};
    for (const name of ['Old news', 'Fresh news']) {
        await account.post('/api/worldinfo/edit', { name, data: { entries: {} } });
        ids[name] = (await account.post('/api/worldinfo/delete', { name })).litterbox.id;
    }
    const old = ids['Old news'];
    const list = async () => Object.fromEntries((await account.post('/api/litterbox/list')).items.map(row => [row.id, row]));
    await list();

    // Three days pass for one of them: its own date and the moment this server first saw it.
    const stateFile = path.join(accountRoot(app), 'litterbox', 'state.json');
    const manifestFile = path.join(itemFolder(app, old), 'manifest.json');
    const earlier = (value, by) => typeof value === 'number' ? value - by : new Date(Date.parse(value) - by).toISOString();
    const manifest = readJson(manifestFile);
    fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, deletedAt: earlier(manifest.deletedAt, 3 * DAY) }));
    const state = readJson(stateFile);
    state.items[old].firstSeenAt = earlier(state.items[old].firstSeenAt, 3 * DAY);
    fs.writeFileSync(stateFile, JSON.stringify(state));

    const save = data => account.post('/api/litterbox/settings/save', data);
    expect(await save({ retentionDays: 1 })).toMatchObject({ ok: false, needsConfirm: true, due: 1 });
    expect((await list())[old].dueSince).toBeNull();
    expect(await save({ retentionDays: 1, confirmed: true })).toMatchObject({ ok: true, soon: 1 });
    expect(await save({ retentionDays: null })).toMatchObject({ ok: true, soon: 0 });
    expect((await list())[old]).toMatchObject({ dueSince: null, leavesAt: null });
    expect(await save({ retentionDays: 1, confirmed: true })).toMatchObject({ ok: true, soon: 1 });

    const page = await openReady(account);
    const screen = await openScreen(page);
    await expect(screen.locator('.nn-litterbox-row')).toHaveCount(2);
    await expect(screen.locator(`[data-litterbox-item="${old}"] .nn-litterbox-badge`)).toHaveText('Deleting soon');
    await expect(screen.locator('.nn-litterbox-badge')).toHaveCount(1);
    expect(fs.existsSync(manifestFile)).toBe(true);
    await page.close();

    // The notice has been up for more than a day when the server starts again. Its first round comes a minute later.
    await app.stop();
    const marked = readJson(stateFile);
    marked.items[old].dueSince = earlier(marked.items[old].dueSince, DAY + 60 * 60 * 1000);
    fs.writeFileSync(stateFile, JSON.stringify(marked));
    await app.start();
    expect(fs.existsSync(itemFolder(app, old))).toBe(true);
    await expect.poll(() => fs.existsSync(itemFolder(app, old)), { timeout: 120000, intervals: [1000] }).toBe(false);
    expect(fs.existsSync(path.join(itemFolder(app, ids['Fresh news']), 'manifest.json'))).toBe(true);
});

test('phone: Time Machine points to the Litterbox and forgets what is deleted for good', async ({ app }) => {
    const account = await app.account({ phone: true, seedConversation: false, configureSettings: saved => {
        saved.extension_settings.disabledExtensions = saved.extension_settings.disabledExtensions.filter(name => name !== TIME_MACHINE);
    } });
    const { avatar } = account;
    const source = `/scripts/extensions/${TIME_MACHINE}/src`;
    const page = await openReady(account);
    await page.evaluate(async ({ avatar, source }) => {
        const { getCharacters } = await import('/script.js');
        await getCharacters();
        const live = await (await import(`${source}/api.js`)).liveCharacterState(avatar);
        const { save } = await import(`${source}/store.js`);
        await save({ kind: 'character', target: avatar, label: 'Durable Nova', data: live.data, extra: { tags: live.tags } }, { skipPrune: true });
    }, { avatar, source });
    const versions = () => page.evaluate(async ({ avatar, source }) => {
        const { listSnapshots } = await import(`${source}/store.js`);
        return listSnapshots().filter(row => row.target === avatar).map(row => row.url);
    }, { avatar, source });
    const files = await versions();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect((await account.context.request.get(file)).status()).toBe(200);
    const { litterbox } = await account.post('/api/characters/delete', { avatar_url: avatar, delete_chats: true });

    await page.evaluate(source => { void import(`${source}/ui.js`).then(ui => ui.openTimeMachine()); }, source);
    const target = page.locator('.sbctm-target', { hasText: 'Durable Nova' });
    await expect(target.locator('.sbctm-badge-litterbox')).toHaveText('In the Litterbox');
    await target.click();
    await page.locator('.sbctm-version').first().getByText('Compare', { exact: true }).click();
    await expect(page.locator('.sbctm-warn')).toContainText('This character is in the Litterbox.');
    await page.locator('.sbctm-bar').getByText('Open Litterbox', { exact: true }).click();

    const screen = page.locator('.nn-litterbox-dialog');
    const row = screen.locator(`[data-litterbox-item="${litterbox.id}"]`);
    await expect(row).toBeVisible();
    await expect(page.locator('.sbctm')).toHaveCount(0);
    const [restore, remove] = await boxes(row.locator('.nn-litterbox-actions button, .nn-litterbox-actions .menu_button'));
    expect(Math.abs(restore.width - remove.width)).toBeLessThan(1);
    expect(Math.min(restore.height, remove.height)).toBeGreaterThanOrEqual(44);
    expect(await sidewaysOverflow(page)).toBeLessThanOrEqual(0);

    await row.getByRole('button', { name: 'Delete Durable Nova now' }).click();
    await confirmForGood(page);
    await expect(screen).toContainText('The Litterbox is empty.');
    await expect.poll(versions, { timeout: 30000 }).toEqual([]);
    // The list is saved first and the files go after it.
    for (const file of files) await expect.poll(async () => (await account.context.request.get(file)).status(), { timeout: 15000 }).toBe(404);
});
