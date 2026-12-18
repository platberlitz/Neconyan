/* global document, window */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openSceneGroup, readSceneChat, textReply } from './group-chat-fixture.js';

test.setTimeout(240000);

const CAST = ['Bar Juniper', 'Bar Bram', 'Bar Pip'];

async function makeGroup(account, strategy) {
    const avatars = {};
    for (const name of CAST) {
        const response = await account.context.request.post('/api/characters/create', { headers: account.headers,
            data: { ch_name: name, description: `${name} drinks at the harbour.`, first_mes: `Evening, I'm ${name}.` } });
        expect(response.ok()).toBe(true);
        avatars[name] = await response.text();
    }
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Bar probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Harbour crew', members: CAST.map(name => avatars[name]),
        activation_strategy: strategy, disabled_members: [avatars['Bar Pip']],
        roleplay: { account: stamp, operationKey: randomUUID() } });
    return { group, avatars };
}

const face = (page, avatar) => page.locator(`#group_speaker_controls .group_speaker_avatar[data-avatar=${JSON.stringify(avatar)}]`);

const horizontalOverflow = (page, selector) => page.locator(selector).evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.left < -0.5 || box.right > document.documentElement.clientWidth + 0.5;
});

const height = locator => locator.evaluate(node => node.getBoundingClientRect().height);

for (const phone of [true, false]) {
    const kind = phone ? 'phone' : 'desktop';
    const target = phone ? 44 : 32;

    test(`group bar, member card, Scene drawer and Show group bar row work on ${kind}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.power_user.auto_swipe = false;
            saved.power_user.auto_continue = { enabled: false };
        } });
        const { group, avatars } = await makeGroup(account, 0);
        const page = await account.open({ workspace: false });
        app.provider.mode.reply = () => textReply('The lamps swing as the door opens.');
        await openSceneGroup(page, group);

        const bar = page.locator('#group_speaker_controls');
        const stage = page.locator('#group_scene_open');
        const talk = page.locator('#group_let_them_talk');
        await expect(bar).toBeVisible();
        await expect(page.locator('#group_next_up')).toHaveText(phone ? 'Whoever fits' : 'Whoever fits answers');
        await expect(page.locator('#group_stage_scene')).toHaveText(phone ? '3 of 3 here' : 'Scene · 3 of 3 here');
        await expect(talk).toContainText('Let them talk');
        expect(await horizontalOverflow(page, '#group_speaker_controls')).toBe(false);
        expect(await height(stage)).toBeGreaterThanOrEqual(phone ? 44 : 34);
        expect(await height(talk)).toBeGreaterThanOrEqual(phone ? 44 : 34);

        // Every member is on the rail, muted ones too, and the rail is one Tab stop.
        await expect(page.locator('#group_speaker_controls .group_speaker_avatar')).toHaveCount(3);
        await expect(face(page, avatars['Bar Pip'])).toHaveClass(/\bis-muted\b/);
        await expect(page.locator('#group_speaker_controls .group_speaker_avatar[tabindex="0"]')).toHaveCount(1);
        expect(await height(face(page, avatars['Bar Juniper']))).toBeGreaterThanOrEqual(phone ? 44 : 36);

        // Tapping a face queues them and opens the member card above the bar.
        const juniper = face(page, avatars['Bar Juniper']);
        if (phone) await juniper.tap(); else await juniper.click();
        const card = page.locator('#group_member_card');
        await expect(card).toBeVisible();
        await expect(juniper).toHaveAttribute('aria-pressed', 'true');
        await expect(juniper).toHaveClass(/\bis-queued\b/);
        await expect(page.locator('#group_next_up')).toHaveText(phone ? 'Next: Bar Juniper' : 'Next up: Bar Juniper');
        await expect(page.locator('#group_member_card_next')).toHaveAttribute('aria-pressed', 'true');
        for (const button of await card.locator('.group_member_card_button').all()) {
            expect(await height(button)).toBeGreaterThanOrEqual(target);
        }
        expect(await horizontalOverflow(page, '#group_member_card')).toBe(false);
        const cardBox = await card.boundingBox();
        const railBox = await page.locator('#group_speaker_controls .group_speaker_list').boundingBox();
        expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(railBox.y + 1);
        await expect(page.locator('#send_textarea')).toBeInViewport();

        // Tapping the same face again takes them out of the queue and closes the card.
        if (phone) await juniper.tap(); else await juniper.click();
        await expect(card).toHaveCount(0);
        await expect(juniper).toHaveAttribute('aria-pressed', 'false');

        // A muted face only opens the card, with the speaking buttons off and a hint.
        const pip = face(page, avatars['Bar Pip']);
        await pip.click();
        await expect(card).toBeVisible();
        await expect(pip).toHaveAttribute('aria-pressed', 'false');
        await expect(page.locator('#group_speaker_now')).toBeDisabled();
        await expect(card.locator('.group_member_card_hint')).toHaveText('Muted: unmute to let them speak.');
        await card.locator('[data-card-action="close"]').click();
        await expect(card).toHaveCount(0);

        // Asking a muted member to speak says why nothing happens.
        await pip.click({ modifiers: ['Shift'] });
        await expect(page.locator('#group_next_up')).toContainText('Bar Pip is muted');
        await expect.poll(async () => (await readSceneChat(page)).length).toBe(1);

        // The stage line opens the Scene drawer.
        await stage.click();
        await expect(stage).toHaveAttribute('aria-expanded', 'true');
        const drawer = page.locator('#group_scene_strip');
        await expect(drawer).toBeVisible();
        await expect(page.locator('#group_scene_whisper_chips [data-whisper-everyone]')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#group_scene_all_here')).toBeDisabled();
        expect(await horizontalOverflow(page, '#group_scene_strip')).toBe(false);
        await expect(page.locator('#send_textarea')).toBeInViewport();
        for (const chip of await drawer.locator('.group_scene_chip:visible').all()) {
            expect(await height(chip)).toBeGreaterThanOrEqual(target);
        }

        const bramChip = page.locator(`#group_scene_members .group_scene_member[data-avatar=${JSON.stringify(avatars['Bar Bram'])}]`);
        await bramChip.click();
        await expect(bramChip).toHaveAttribute('aria-pressed', 'false');
        await expect(face(page, avatars['Bar Bram'])).toHaveClass(/\bis-away\b/);
        await expect(page.locator('#group_stage_scene')).toContainText('2 of 3 here');
        await page.locator('#group_scene_all_here').click();
        await expect(bramChip).toHaveAttribute('aria-pressed', 'true');

        const whisperChip = page.locator(`#group_scene_whisper_chips .group_scene_chip[data-avatar=${JSON.stringify(avatars['Bar Juniper'])}]`);
        await whisperChip.click();
        await expect(whisperChip).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#group_scene_whisper')).toHaveValue(avatars['Bar Juniper']);
        await page.locator('#group_scene_whisper_chips [data-whisper-everyone]').click();
        await expect(page.locator('#group_scene_whisper')).toHaveValue('');

        // Hide bar leaves a Show group bar row, which brings it back without the wand menu.
        await page.locator('#group_speaker_hide').click();
        await expect(bar).toBeHidden();
        await expect(drawer).toBeHidden();
        const hiddenRow = page.locator('#group_speaker_hidden_row');
        await expect(hiddenRow).toBeVisible();
        await expect(hiddenRow).toContainText('Group bar hidden');
        expect(await height(page.locator('#group_speaker_show'))).toBeGreaterThanOrEqual(target);
        await page.locator('#group_speaker_show').click();
        await expect(bar).toBeVisible();
        await expect(hiddenRow).toBeHidden();

        if (!phone) {
            // Alt+W toggles the Scene drawer and Alt+C moves focus onto the rail.
            await page.locator('body').click({ position: { x: 640, y: 120 } });
            await page.keyboard.press('Alt+W');
            await expect(stage).toHaveAttribute('aria-expanded', 'true');
            await page.keyboard.press('Alt+W');
            await expect(stage).toHaveAttribute('aria-expanded', 'false');
            await page.keyboard.press('Alt+C');
            await expect(page.locator('#group_speaker_controls .group_speaker_avatar[tabindex="0"]')).toBeFocused();
            // The last face used keeps the Tab stop; Pip was clicked last, so Right wraps round to Juniper.
            await expect(face(page, avatars['Bar Pip'])).toBeFocused();
            await page.keyboard.press('ArrowRight');
            await expect(face(page, avatars['Bar Juniper'])).toBeFocused();
            await page.keyboard.press('End');
            await expect(face(page, avatars['Bar Pip'])).toBeFocused();
            await page.keyboard.press('Home');
            await page.keyboard.press('ArrowRight');
            await expect(face(page, avatars['Bar Bram'])).toBeFocused();
            await page.keyboard.press('Enter');
            await expect(face(page, avatars['Bar Bram'])).toHaveAttribute('aria-pressed', 'true');
            await expect(card).toHaveCount(0);
            await page.keyboard.press('Space');
            await expect(card).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(card).toHaveCount(0);
        }
    });

    test(`Manual order asks who answers and the editor tabs switch on ${kind}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.power_user.auto_swipe = false;
            saved.power_user.auto_continue = { enabled: false };
        } });
        const { group } = await makeGroup(account, 2);
        const page = await account.open({ workspace: false });
        app.provider.mode.reply = () => textReply('Someone stirs by the fire.');
        await openSceneGroup(page, group);

        await expect(page.locator('#group_next_up')).toHaveText(phone ? 'You pick' : 'You pick who answers');
        await page.locator('#send_textarea').fill('Anyone awake?');
        await page.locator('#send_but').click();
        const prompt = page.locator('#group_manual_prompt');
        await expect(prompt).toBeVisible();
        await expect(page.locator('#group_next_up')).toHaveText(phone ? 'Who answers?' : 'Your message is in. Who answers?');
        expect(await horizontalOverflow(page, '#group_manual_prompt')).toBe(false);
        expect(await height(page.locator('#group_pick_for_me'))).toBeGreaterThanOrEqual(phone ? 44 : 32);
        expect((await readSceneChat(page)).at(-1).mes).toBe('Anyone awake?');

        await page.locator('#group_pick_for_me').click();
        await expect.poll(async () => (await readSceneChat(page)).at(-1)?.mes, { timeout: 30000 }).toBe('Someone stirs by the fire.');
        await expect(prompt).toBeHidden();

        if (phone) await page.locator('#sb-hamburger').click();
        await page.getByRole('button', { name: 'Characters', exact: true }).click();
        await page.getByRole('tab', { name: 'Groups', exact: true }).click();
        await page.evaluate(async id => (await import('/scripts/group-chats.js')).select_group_chats(id, false), group.id);
        await expect(page.locator('#rm_group_editor_tabs')).toBeVisible();
        const tabs = page.locator('#rm_group_editor_tabs [role="tab"]');
        await expect(tabs).toHaveText(['Cast', 'Turns', 'Opening', 'Fine-tuning']);
        expect(await horizontalOverflow(page, '#rm_group_editor_tabs')).toBe(false);
        for (const tab of await tabs.all()) expect(await height(tab)).toBeGreaterThanOrEqual(phone ? 44 : 36);

        await page.locator('#rm_group_tab_turns').click();
        await expect(page.locator('#rm_group_tab_turns')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#rm_group_panel_turns')).toBeVisible();
        await expect(page.locator('#rm_group_panel_cast')).toBeHidden();
        await expect(page.locator('#rm_group_order_manual')).toBeChecked();
        await page.locator('label[for="rm_group_order_list"]').click();
        await expect(page.locator('#rm_group_activation_strategy')).toHaveValue('1');
        await expect(page.locator('#rm_group_list_rotate_block')).toBeVisible();

        await page.locator('#rm_group_tab_turns').focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#rm_group_tab_opening')).toBeFocused();
        await expect(page.locator('#rm_group_panel_opening')).toBeVisible();
        await page.locator('#rm_group_tab_fine').click();
        await expect(page.locator('#rm_group_panel_fine')).toBeVisible();
        await page.evaluate(() => window.scrollTo(0, 0));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
}
