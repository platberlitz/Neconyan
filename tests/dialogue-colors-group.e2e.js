/* global document */
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openSceneGroup } from './group-chat-fixture.js';
import {
    ACCENTS, createCard, editColor, entries, extension, measureButton, openSection, press, savedColor, setAccent, startDialogueColors,
} from './dialogue-colors-e2e-helpers.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const PINK = '#e0679f';
const GREEN = '#3f9e5a';
const RED = '#c0392b';
const greeting = (name, line) => `${name} looked up. <font color="#888888">"${line}"</font>\n\n[COLORS:${name}=#888888]`;

async function createGroup(account, members) {
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Colour probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    return account.post('/api/groups/create', { name: 'Tea at the Cottage', members, activation_strategy: 1,
        roleplay: { account: stamp, operationKey: randomUUID() } });
}

// Each quote in the chat with the member who said it, for example 'Alice:#e0679f'.
async function paint(page) {
    return page.evaluate(() => [...document.querySelectorAll('#chat .mes .mes_text font')].map(font =>
        `${font.closest('.mes')?.getAttribute('ch_name')}:${font.getAttribute('color')}`));
}

// A new group chat opens with one member's greeting, painted in that member's colour.
async function expectGreetingPainted(page) {
    const colors = await entries(page);
    await expect.poll(async () => (await paint(page)).map(quote => {
        const [name, color] = quote.split(':');
        return color === colors[name.toLowerCase()]?.color;
    })).toEqual([true]);
}

// The member who did not greet answers the way a reply arrives: in the colour Dialogue Colors
// asks the model to use, which is the colour their own card gave them.
async function addOtherMemberLine(page) {
    const colors = await entries(page);
    await expect.poll(() => page.evaluate(async extension => (await import(`${extension}/prompts.js`)).buildMinimalPromptInstruction(), extension))
        .toEqual(expect.stringMatching(new RegExp(`(?=[\\s\\S]*${colors.alice.color})(?=[\\s\\S]*${colors.bram.color})`, 'i')));
    await page.evaluate(async ({ colors, lines }) => {
        const core = await import('/script.js');
        const greeter = core.chat.find(message => !message.is_user)?.name;
        const other = lines.find(line => line.name !== greeter);
        const color = colors[other.name.toLowerCase()].color;
        core.chat.push({ name: other.name, original_avatar: `${other.name}.png`, is_user: false, is_system: false,
            send_date: new Date().toISOString(), extra: {},
            mes: `${other.name} smiled. <font color="${color}">"${other.line}"</font>\n\n[COLORS:${other.name}=${color}]` });
        await core.saveChatConditional();
        await core.reloadCurrentChat();
    }, { colors, lines: [{ name: 'Alice', line: 'Milk first, always.' }, { name: 'Bram', line: 'The kettle is on.' }] });
}

async function expectMembersPainted(page) {
    const colors = await entries(page);
    await expect.poll(async () => (await paint(page)).sort()).toEqual([`Alice:${colors.alice.color}`, `Bram:${colors.bram.color}`]);
    return colors;
}

for (const phone of [true, false]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`group members take their own card colours on ${viewport}`, async ({ app }) => {
        const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
            saved.power_user.reply_generation_location = 'browser';
            const dialogueColors = saved.extension_settings['dialogue-colors'] || {};
            saved.extension_settings['dialogue-colors'] = {
                ...dialogueColors,
                colorData: {
                    ...dialogueColors.colorData,
                    'dc_char_Alice.png': { colors: { alice: { name: 'Alice', color: PINK, baseColor: PINK } }, updatedAt: 1 },
                },
            };
        } });
        const alice = await createCard(account, { ch_name: 'Alice', first_mes: greeting('Alice', 'Milk first, always.') });
        expect(alice).toBe('Alice.png');
        const bram = await createCard(account, {
            ch_name: 'Bram',
            first_mes: greeting('Bram', 'The kettle is on.'),
            extensions: JSON.stringify({ dialogueColors: { version: 10, settings: { colorSchemaVersion: 10 },
                colors: { bram: { name: 'Bram', color: GREEN, baseColor: GREEN } } } }),
        });
        const group = await createGroup(account, [alice, bram]);

        const shot = name => `../screenshots/dialogue-group-${viewport}-${name}.png`;
        const castRow = page => page.locator('#dc-cast-row');

        // First open: Alice's colour comes from her card's saved table, Bram's from the
        // colours embedded in his card file.
        let page = await account.open({ workspace: false });
        await startDialogueColors(page);
        await openSceneGroup(page, group);
        await expect.poll(async () => (await entries(page)).bram?.baseColor, { timeout: 15000 }).toBe(GREEN);
        await expectGreetingPainted(page);
        await addOtherMemberLine(page);
        let colors = await expectMembersPainted(page);
        expect(colors.alice.baseColor).toBe(PINK);
        await openSection(page.locator('#dc-page-characters'), phone);
        await expect(castRow(page)).toBeVisible();
        await expect(page.locator('#dc-refresh-cast-colors > :not([hidden])')).toHaveText('Refresh member colours');
        await expect(page.locator('#dc-cast-note > :not([hidden])')).toHaveText('Copies each member\'s colour from their own card.');
        await castRow(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('first-sight') });

        // A colour chosen in the group stays after a reload.
        await editColor(page, 'alice', RED, phone);
        await expect.poll(() => savedColor(page, {}, 'alice')).toBe(RED);
        await page.close();
        page = await account.open({ workspace: false });
        await startDialogueColors(page);
        await openSceneGroup(page, group);
        await page.waitForTimeout(1500);
        colors = await expectMembersPainted(page);
        expect(colors.alice.baseColor).toBe(RED);
        expect(colors.bram.baseColor).toBe(GREEN);

        // The button copies the cards' colours again on purpose.
        await openSection(page.locator('#dc-page-characters'), phone);
        await press(page.locator('#dc-refresh-cast-colors'), phone);
        await expect(page.locator('#toast-container')).toContainText('Refreshed 2 member colours.');
        await expect.poll(async () => (await entries(page)).alice.baseColor).toBe(PINK);
        await expectMembersPainted(page);
        await expect.poll(() => savedColor(page, {}, 'alice')).toBe(PINK);
        await page.evaluate(() => document.getElementById('toast-container')?.replaceChildren());
        await castRow(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: shot('refreshed') });

        // The button keeps a readable label on the default, a pale and a dark accent.
        for (const [name, rgba] of ACCENTS) {
            if (rgba) await setAccent(page, rgba);
            await castRow(page).scrollIntoViewIfNeeded();
            const measured = await measureButton(page);
            console.log(viewport, name, JSON.stringify(measured));
            expect(measured.label).toBe('Refresh member colours');
            expect(measured.note).toBe('Copies each member\'s colour from their own card.');
            expect(measured.fitsLabel).toBe(true);
            expect(measured.contrast).toBeGreaterThanOrEqual(4.5);
            await castRow(page).screenshot({ path: shot(`button-${name}`) });
        }
        await press(page.locator('.sb-shell-close:visible').first(), phone);
        await expect(castRow(page)).toBeHidden();
        await page.locator('#chat').screenshot({ path: shot('chat') });
    });
}
