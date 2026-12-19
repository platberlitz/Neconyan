/* global document, window */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

const SOLO = ['Rainy day', 'Cafe notes', 'Lighthouse', 'Late train', 'Garden party', 'Paper boats', 'Night market'];

async function trackedChat(account, { group = false, name }) {
    const fields = group ? { id: name } : { avatar_url: account.avatar, file_name: name };
    const route = group ? '/api/chats/group/' : '/api/chats/';
    const vacancyResponse = await account.context.request.post(route + 'get', { headers: account.headers, data: { ...fields, allow_create: true } });
    expect(vacancyResponse.ok()).toBe(true);
    const vacancy = JSON.parse(vacancyResponse.headers()['x-neconyan-roleplay']);
    const records = [{ user_name: 'User', character_name: 'Durable Nova', chat_metadata: { retained: true } },
        { name: 'User', is_user: true, mes: name + ' question.', extra: {} },
        { name: 'Durable Nova', is_user: false, mes: name + ' answer.', original_avatar: account.avatar, extra: {} }];
    await account.post(route + 'save', { ...fields, chat: records,
        roleplay: { account: vacancy.account, vacancy: vacancy.vacancy, operationKey: crypto.randomUUID() } });
    return { fields, route };
}

async function refused(account, chat) {
    const response = await account.context.request.post(chat.route + 'get', { headers: account.headers, data: chat.fields });
    return response.ok() ? null : (await response.json()).code;
}

function backupFiles(directory) {
    const found = [];
    const walk = (folder, prefix = '') => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const relative = prefix ? prefix + '/' + entry.name : entry.name;
            if (entry.isDirectory()) walk(path.join(folder, entry.name), relative);
            else found.push(relative);
        }
    };
    walk(directory);
    return found.sort();
}

for (const phone of [false, true]) test(`${phone ? 'phone' : 'desktop'} repairs only the chosen changed files from the chat error`, async ({ app }) => {
    test.setTimeout(300000);
    const shots = process.env.NECONYAN_RECOVERY_SCREENSHOTS;
    const viewport = phone ? 'phone' : 'desktop';
    const account = await app.account({ phone, seedConversation: false });
    const dataRoot = path.join(app.directory, 'data');
    const root = path.join(dataRoot, 'default-user');
    const stem = account.avatar.replace('.png', '');
    const chats = new Map();
    for (const name of [...SOLO, 'Old copy']) chats.set(name, await trackedChat(account, { name }));
    const group = await account.post('/api/groups/create', { name: 'Night shift', members: [account.avatar], chat_id: 'Night shift log', chats: ['Night shift log'] });
    chats.set('Night shift log', await trackedChat(account, { group: true, name: 'Night shift log' }));
    await expect.poll(async () => (await account.post('/api/groups/all')).some(item => item.id === group.id)).toBe(true);
    await app.stop();

    const solo = name => path.join(root, 'chats', stem, name + '.jsonl');
    // Edited in place: the same file now holds one more message, as a sync tool or text editor would leave it.
    for (const name of SOLO) {
        const separator = fs.readFileSync(solo(name), 'utf8').endsWith('\n') ? '' : '\n';
        fs.appendFileSync(solo(name), separator + JSON.stringify({ name: 'User', is_user: true, mes: name + ' added elsewhere.', extra: {} }));
    }
    // Replaced by a copy with different contents.
    const replacement = solo('Old copy') + '.incoming';
    fs.writeFileSync(replacement, fs.readFileSync(solo('Old copy'), 'utf8').replace('Old copy answer.', 'Old copy answer from the laptop.'));
    fs.renameSync(replacement, solo('Old copy'));
    // Cut off half way, which repair must never accept.
    const groupChat = path.join(root, 'group chats', 'Night shift log.jsonl');
    fs.writeFileSync(groupChat, fs.readFileSync(groupChat).subarray(0, 40));
    const untouched = {
        old: fs.readFileSync(solo('Old copy')),
        group: fs.readFileSync(groupChat),
        lighthouse: fs.readFileSync(solo('Lighthouse')),
    };
    await app.start();
    expect(await refused(account, chats.get('Rainy day'))).toBe('ROLEPLAY_SOURCE_CHANGED');

    const page = await account.open({ workspace: false });
    if (shots) fs.mkdirSync(shots, { recursive: true });
    const shoot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `after-${viewport}-${name}.png`) }); };
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        const core = await import('/script.js');
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await page.evaluate(() => window.toastr.clear());
    // Started without awaiting it, so the toast is what the test waits for.
    await page.evaluate(avatar => void import('/script.js').then(core => core.openCharacterChat('Rainy day', { avatar })), account.avatar);
    const action = page.locator('#toast-container .neconyan-roleplay-review-action');
    await expect(action).toBeVisible({ timeout: 30000 });
    await expect(page.locator('#toast-container')).toContainText('Repair transferred data');
    const actionBox = await action.boundingBox();
    expect(actionBox.height).toBeGreaterThanOrEqual(44);
    await shoot('1-error');
    const started = page.waitForResponse(response => response.url().endsWith('/api/roleplay/recovery/review'));
    await action.click();
    const reviewBody = await (await started).request().postDataJSON();
    expect(reviewBody.focus).toEqual({ chat: { group: false, avatar: account.avatar, chat: 'Rainy day' } });

    const card = page.locator('#sb-roleplay-recovery');
    await expect(card).toBeVisible();
    await expect(card.locator('.sb-recovery-heading')).toHaveText('Review of this chat');
    const rows = card.locator('.sb-recovery-list:not(.sb-recovery-attention-list) .sb-recovery-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Rainy day');
    await expect(rows.first()).toContainText('Edited in place');
    await expect(rows.first().locator('input[type="checkbox"]')).toBeChecked();
    await expect(card.locator('.sb-recovery-tally')).toContainText('1 of 1 selected');
    await expect(card.locator('.sb-recovery-fallback')).not.toHaveAttribute('open', '');
    await card.locator('.sb-recovery-heading').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await shoot('2-focused-review');

    // The whole library: tick a few by hand, leave the rest protected.
    await card.getByRole('button', { name: 'Check the whole library', exact: true }).click();
    await expect(card.locator('.sb-recovery-heading')).toHaveText('Review of the whole library');
    await expect(rows).toHaveCount(SOLO.length + 1);
    // The chat ticked from the error stays ticked; everything else starts unticked.
    await expect(card.locator('.sb-recovery-tally')).toContainText('1 of 8 selected');
    await expect(rows.filter({ hasText: 'Rainy day' }).locator('input[type="checkbox"]')).toBeChecked();
    await expect(rows.filter({ hasText: 'Lighthouse' }).locator('input[type="checkbox"]')).not.toBeChecked();
    const attention = card.locator('.sb-recovery-attention-list .sb-recovery-row');
    await expect(attention).toHaveCount(1);
    await expect(attention.first()).toHaveAttribute('data-problem', 'damaged');
    await expect(attention.first()).toContainText('Night shift log');
    await expect(attention.first()).toContainText('Restore it from a backup');
    const oldRow = rows.filter({ hasText: 'Old copy' });
    await expect(oldRow).toContainText('Replaced with different contents');
    await expect(oldRow.locator('input[type="checkbox"]')).not.toBeChecked();
    // Long lists get a filter: narrowing to one chat and ticking 'Select all shown' selects only that chat.
    const search = card.locator('.sb-recovery-search');
    await expect(search).toBeVisible();
    await search.fill('cafe');
    await expect(rows).toHaveCount(1);
    await expect(card.locator('.sb-recovery-all input')).not.toBeChecked();
    await card.locator('.sb-recovery-all input').check();
    await search.fill('');
    await expect(rows).toHaveCount(SOLO.length + 1);
    await expect(rows.filter({ hasText: 'Cafe notes' }).locator('input[type="checkbox"]')).toBeChecked();
    await expect(card.locator('.sb-recovery-all input')).toHaveJSProperty('indeterminate', true);
    await expect(card.locator('.sb-recovery-tally')).toContainText('2 of 8 selected');
    // Every candidate here is a chat, so the type filter has nothing to choose between.
    await expect(card.locator('.sb-recovery-filters')).toBeHidden();
    for (const control of [card.locator('.sb-recovery-search'), card.locator('.sb-recovery-all'), rows.first().locator('.sb-recovery-pick')]) {
        expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await card.locator('.sb-recovery-heading').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await shoot('3-library-selection');

    await card.getByRole('button', { name: 'Back up selected and repair', exact: true }).click();
    const confirm = card.locator('.sb-recovery-confirm');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Repair 2 files?');
    await expect(confirm.locator('.sb-recovery-names li')).toHaveCount(2);
    await confirm.scrollIntoViewIfNeeded();
    await shoot('4-confirm');
    const accepted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/recovery/accept'));
    await confirm.getByRole('button', { name: 'Repair 2 files', exact: true }).click();
    const response = await accepted;
    expect(response.ok(), await response.text()).toBe(true);
    const receipt = await response.json();
    await expect(card.locator('.sb-recovery-done')).toContainText('Repaired 2 files');
    await expect(card.locator('.sb-recovery-done')).toContainText(receipt.backup);
    await card.locator('.sb-recovery-done').scrollIntoViewIfNeeded();
    await shoot('5-done');

    // Only the two chosen chats and the manifest were backed up; nothing else was copied or changed.
    const backup = path.join(dataRoot, receipt.backup);
    expect(backupFiles(backup)).toEqual([`chats/${stem}/Cafe notes.jsonl`, `chats/${stem}/Rainy day.jsonl`, 'manifest.json'].sort());
    expect(fs.readFileSync(path.join(backup, 'chats', stem, 'Rainy day.jsonl'))).toEqual(fs.readFileSync(solo('Rainy day')));
    expect(fs.readFileSync(solo('Old copy'))).toEqual(untouched.old);
    expect(fs.readFileSync(groupChat)).toEqual(untouched.group);
    expect(fs.readFileSync(solo('Lighthouse'))).toEqual(untouched.lighthouse);
    expect(fs.readdirSync(path.dirname(backup)).filter(name => name.startsWith('.partial-'))).toEqual([]);
    expect(await refused(account, chats.get('Rainy day'))).toBe(null);
    expect(await refused(account, chats.get('Cafe notes'))).toBe(null);
    expect(await refused(account, chats.get('Lighthouse'))).toBe('ROLEPLAY_SOURCE_CHANGED');
    expect(await refused(account, chats.get('Old copy'))).toBe('ROLEPLAY_SOURCE_CHANGED');

    // A second look finds what is left, and a repaired chat opens and saves after the reload.
    await card.getByRole('button', { name: 'Check again', exact: true }).last().click();
    await expect(card.locator('.sb-recovery-review .sb-recovery-status')).toContainText(`Review finished. ${SOLO.length - 1} files can be repaired.`, { timeout: 30000 });
    await expect(card.locator('.sb-recovery-heading')).toHaveText('Review of the whole library');
    await expect(rows).toHaveCount(SOLO.length - 1);
    await expect(rows.filter({ hasText: 'Rainy day' })).toHaveCount(0);
    await expect(card.locator('.sb-recovery-done')).toBeHidden();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
    await page.evaluate(async avatar => {
        const context = window.SillyTavern.getContext();
        await context.getCharacters();
        const core = await import('/script.js');
        await core.selectCharacterById(context.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        await core.openCharacterChat('Rainy day', { avatar });
    }, account.avatar);
    await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toHaveText('Rainy day added elsewhere.');
    const message = page.locator('#chat .mes[mesid="1"]');
    await message.locator('.mes_edit').click();
    await page.locator('#curEditTextarea').fill('Rainy day edited after repair.');
    await message.locator('.mes_edit_done').click();
    expect(await page.evaluate(async () => (await import('/script.js')).flushPendingChatSavesForNavigation())).toBe(true);
    await expect.poll(() => fs.readFileSync(solo('Rainy day'), 'utf8')).toContain('Rainy day edited after repair.');
    expect(fs.readFileSync(path.join(backup, 'chats', stem, 'Rainy day.jsonl'), 'utf8')).not.toContain('edited after repair');
    await page.close();
});
