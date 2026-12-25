import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';

test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const SAVED = '<font color="#a1b2c3">"Stay with me."</font> Nova waits by the red door.';
const FIRST = 'Then she turns';
const REST = ' and smiles.';
// The separator between the old and the new text is the default Continue postfix, one space.
const JOINED = SAVED + ' ';
const rule = (id, findRegex, replaceString) => ({ id, scriptName: id, findRegex, replaceString, trimStrings: [], placement: [2],
    disabled: false, markdownOnly: false, promptOnly: true, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null });
// The first is Dialogue Colors' bundled rule; the second stands for a reader's own.
const RULES = [rule('trim-font', '/<font(?:\\s+[^<>]*?)?\\s*\\/?>|<\\/font\\s*>/gi', ''), rule('own-rule', '/red door/g', 'blue gate')];

async function openChat(account) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await expect(page.locator('#send_textarea')).toBeVisible();
    return page;
}

const lastMessage = page => page.evaluate(async () => {
    const message = (await import('/script.js')).chat.at(-1);
    return { mes: message.mes, swipe: message.swipes?.[message.swipe_id ?? 0] ?? message.mes };
});

async function setUp(app, { stream, phone }) {
    const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
        saved.oai_settings.stream_openai = stream;
        saved.extension_settings.regex = [...(saved.extension_settings.regex ?? []), ...RULES];
    } });
    const page = await openChat(account);
    await page.evaluate(async mes => {
        const core = await import('/script.js');
        const message = core.chat.at(-1);
        message.mes = mes;
        if (Array.isArray(message.swipes)) message.swipes[message.swipe_id ?? 0] = mes;
        await core.saveChatConditional();
    }, SAVED);
    return { account, page };
}

async function pressContinue(page) {
    await page.locator('#options_button').click();
    await page.locator('#option_continue').click();
}

function expectPromptCleaned(app) {
    const calls = app.provider.calls.filter(call => call.model === MODEL);
    expect(calls).toHaveLength(1);
    const sent = JSON.stringify(calls[0].body.messages);
    expect(sent).toContain('Nova waits by the blue gate.');
    expect(sent).not.toContain('red door');
    // Dialogue Colors' own instructions mention font tags, so look for this reply's colour.
    expect(sent).not.toContain('a1b2c3');
}

for (const [phone, stream] of [[false, false], [false, true], [true, true]]) {
    test(`${phone ? 'phone' : 'desktop'} Continue keeps saved colours and words, ${stream ? 'streamed' : 'whole'}`, async ({ app }, info) => {
        app.provider.mode.reply = { choices: [{ message: { content: FIRST + REST } }] };
        if (stream) app.provider.mode.streamReply = { first: FIRST, rest: REST };
        const { account, page } = await setUp(app, { stream, phone });
        await pressContinue(page);
        const text = page.locator('#chat .mes[mesid]').last().locator('.mes_text');
        if (stream) {
            await expect(text).toContainText('red door. Then she turns');
            await expect(text.locator('font')).toHaveCount(1);
            app.provider.mode.finishStream();
        }
        await expect(text).toContainText('red door. Then she turns and smiles.');
        await expect(text.locator('font')).toHaveCount(1);
        await page.evaluate(async () => (await import('/script.js')).saveChatConditional());
        await page.screenshot({ path: info.outputPath('continued.png') });
        expect(await lastMessage(page)).toEqual({ mes: JOINED + FIRST + REST, swipe: JOINED + FIRST + REST });
        expectPromptCleaned(app);
        await page.close();
        const reopened = await openChat(account);
        expect((await lastMessage(reopened)).mes).toBe(JOINED + FIRST + REST);
    });
}

test('Stop part-way through Continue keeps saved colours and words', async ({ app }) => {
    app.provider.mode.streamReply = { first: FIRST, rest: REST };
    const { account, page } = await setUp(app, { stream: true, phone: false });
    try {
        await pressContinue(page);
        await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text')).toContainText('Then she turns');
        await page.locator('#mes_stop').click();
        await expect(page.locator('#mes_stop')).toBeHidden();
        await page.close();
        expect((await lastMessage(await openChat(account))).mes).toBe(JOINED + FIRST);
    } finally {
        app.provider.mode.finishStream?.();
    }
});
