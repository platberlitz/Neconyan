/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

async function savedChat(account, { avatar, id }) {
    const records = await account.post('/api/chats/get', { avatar_url: avatar, file_name: id });
    const metadata = records[0].chat_metadata;
    return { avatar, id, message: records.at(-1).mes, note: metadata.note_prompt ?? '', variable: metadata.variables?.navproof ?? '' };
}

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'} saves pending edits in the outgoing chat before selection, /go and /random`, async ({ app }) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, seedConversation: false });
        const created = await account.context.request.post('/api/characters/create', {
            headers: account.headers, data: { ch_name: 'NavBeta', first_mes: 'Beta greeting.' },
        });
        expect(created.ok()).toBe(true);
        const beta = await created.text();
        const page = await account.open({ workspace: false });
        const [destination, source] = await page.evaluate(async avatars => {
            const core = await import('/script.js');
            const { tags, tag_map } = await import('/scripts/tags.js');
            await core.getCharacters();
            window.selectChat = avatar => core.selectCharacterById(core.characters.findIndex(char => char.avatar === avatar), { switchMenu: false });
            window.currentChat = () => ({
                avatar: core.characters[core.this_chid].avatar, id: core.getCurrentChatId(),
                message: core.chat.at(-1).mes, note: core.chat_metadata.note_prompt ?? '', variable: core.chat_metadata.variables?.navproof ?? '',
            });
            const chats = [];
            for (const avatar of avatars) {
                // Each tag matches just one character, including when /random picks the current chat.
                const name = 'nav' + chats.length;
                tags.push({ id: name, name });
                tag_map[avatar] = [name];
                await window.selectChat(avatar);
                await core.saveChatConditional({ throwOnError: true });
                chats.push(window.currentChat());
            }
            return chats;
        }, [beta, account.avatar]);
        expect(destination.avatar).toBe(beta);
        expect(source.avatar).toBe(account.avatar);

        async function verifySwitch(expected) {
            expect(await page.evaluate(() => window.currentChat())).toEqual(destination);
            expect(await savedChat(account, expected)).toEqual(expected);
            expect(await page.evaluate(avatar => window.selectChat(avatar), source.avatar)).toBe(true);
            expect(await page.evaluate(() => window.currentChat())).toEqual(expected);
            expect(await savedChat(account, destination)).toEqual(destination);
        }

        const saveRoute = '**/api/chats/{save,patch}';
        let refused = 0;
        await page.route(saveRoute, async route => {
            refused++;
            await route.fulfill({ status: 507, json: { error: 'roleplay_store_full' } });
        });
        const noted = { ...source, note: 'Keep this note in Nova.' };
        expect(await page.evaluate(({ avatar, note }) => {
            const input = document.querySelector('#extension_floating_prompt');
            input.value = note;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return window.selectChat(avatar);
        }, { avatar: beta, note: noted.note })).toBe(false);
        expect(refused).toBe(1);
        expect(await page.evaluate(() => window.currentChat())).toEqual(noted);
        expect(await savedChat(account, source)).toEqual(source);
        await page.unroute(saveRoute);
        expect(await page.evaluate(avatar => window.selectChat(avatar), beta)).toBe(true);
        await verifySwitch(noted);

        await page.evaluate(async () => {
            const core = await import('/script.js');
            await core.processCommands('/setvar key=navproof local | /go NavBeta');
        });
        const withVariable = { ...noted, variable: 'local' };
        await verifySwitch(withVariable);

        for (const command of ['/go NavBeta', '/random nav0']) {
            const message = 'Edited before ' + command;
            const preserved = await page.evaluate(async ({ command, message }) => {
                const core = await import('/script.js');
                core.chat.at(-1).mes = message;
                core.saveChatDebounced();
                const generation = core.getChatGeneration();
                if (command.startsWith('/random')) await core.processCommands('/random nav1');
                const unchanged = generation === core.getChatGeneration() && core.chat.at(-1).mes === message;
                await core.processCommands(command);
                return unchanged;
            }, { command, message });
            expect(preserved).toBe(true);
            await verifySwitch({ ...withVariable, message });
        }
    });
}
