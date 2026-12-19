import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(240000);

const DIRECTOR_MARK = 'You direct a group roleplay scene';
const promptText = body => (body?.messages ?? []).map(message => String(message.content)).join('\n');
const textReply = content => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });

// Scene Director, Narrator and whispered turns go to the server when the account chose server replies,
// so the reply keeps being written after every page closes and is waiting in the chat on return.
const TURNS = {
    'Scene Director': {
        group: () => ({ activation_strategy: 4 }),
        message: 'Where are the old maps kept?',
        reply: 'The maps sit in the east wing, under the clock.',
        speaker: 'Durable Mira',
        heard: ['write only as Durable Mira'],
        unheard: [],
    },
    Narrator: {
        group: ({ kit }) => ({ activation_strategy: 1, member_roles: { [kit]: 'narrator' } }),
        only: ({ kit }) => [kit],
        message: 'I push open the creaking door.',
        reply: 'Dust swirls in the lamplight as the door gives way.',
        speaker: 'Durable Kit',
        heard: ['[Narrator / GM: describe the setting'],
        unheard: ['write only as Durable Kit'],
    },
    'whispered Scene Director': {
        group: () => ({ activation_strategy: 4 }),
        whisper: ({ mira }) => [mira],
        message: 'Only you should know the vault code is 4471.',
        reply: 'Mira tucks the note away without a word.',
        speaker: 'Durable Mira',
        heard: ['Other members cannot hear or react to it. Keep the reply private.]'],
        unheard: [],
    },
};

async function createCharacter(account, name, description) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: name, description, first_mes: `Hello from ${name}.` } });
    expect(created.ok()).toBe(true);
    return created.text();
}

async function prepare(app, phone, turn) {
    const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
        saved.power_user.auto_swipe = false;
        saved.power_user.auto_continue = { enabled: false };
        saved.power_user.reply_generation_location = 'server';
        saved.oai_settings.stream_openai = false;
    } });
    const kit = await createCharacter(account, 'Durable Kit', 'Kit is a cheerful mechanic.');
    const mira = await createCharacter(account, 'Durable Mira', 'Mira is a quiet archivist.');
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Durable scene probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const members = turn.only ? turn.only({ kit, mira }) : [kit, mira];
    const group = await account.post('/api/groups/create', { name: 'Durable scene', members,
        ...turn.group({ kit, mira }), roleplay: { account: stamp, operationKey: randomUUID() } });
    return { account, group, members: { kit, mira } };
}

async function openGroup(account, group) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async id => { await (await import('/scripts/group-chats.js')).openGroupById(id); }, group.id);
    await acknowledgeActiveSettings(page);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).flushPendingChatSaves({ silent: true })), { timeout: 15000 }).toBe(true);
    return page;
}

for (const [name, turn] of Object.entries(TURNS)) {
    for (const phone of [false, true]) {
        test(`a ${name} turn finishes on the server after the page closes on ${phone ? 'phone' : 'desktop'}`, async ({ app, browser }) => {
            const { account, group, members } = await prepare(app, phone, turn);
            let release;
            const held = new Promise(resolve => { release = resolve; });
            const speakerCalls = [];
            app.provider.mode.reply = async body => {
                const prompt = promptText(body);
                if (prompt.includes(DIRECTOR_MARK)) return textReply('{"speakers": ["Durable Mira"], "reason": "Mira knows the archive"}');
                speakerCalls.push(prompt);
                await held;
                return textReply(turn.reply);
            };
            const page = await openGroup(account, group);
            if (turn.whisper) {
                await page.evaluate(async whisper => (await import('/scripts/group-chat-scene-ui.js')).changeGroupScene({ whisper_to: whisper }), turn.whisper(members));
            }
            const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
            await page.locator('#send_textarea').fill(turn.message);
            await page.locator('#send_but').click();
            const response = await submitted;
            expect(response.status(), await response.text()).toBe(202);
            const { jobId } = await response.json();
            await expect.poll(() => speakerCalls.length, { timeout: 30000 }).toBe(1);

            for (const context of browser.contexts()) {
                for (const open of context.pages()) await open.close();
            }
            release();
            await account.settled(jobId);
            expect(speakerCalls).toHaveLength(1);
            for (const text of turn.heard) expect(speakerCalls[0]).toContain(text);
            for (const text of turn.unheard) expect(speakerCalls[0]).not.toContain(text);

            const reopened = await openGroup(account, group);
            const last = await reopened.evaluate(async () => {
                const message = (await import('/script.js')).chat.at(-1);
                return { name: message.name, mes: message.mes, user: message.is_user, whisper: message.extra?.group_scene?.whisper_to ?? [] };
            });
            expect(last).toEqual({ name: turn.speaker, mes: turn.reply, user: false, whisper: turn.whisper?.(members) ?? [] });
            await expect(reopened.locator('#chat .mes').last()).toContainText(turn.reply);
            expect(speakerCalls).toHaveLength(1);
        });
    }
}
