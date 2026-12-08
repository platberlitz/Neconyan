/* global getComputedStyle, window */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(180000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';
const NOVA = '#d96a9e';
const GUEST = '#70cfff';
const REPLY = `<font color="${GUEST}">"Makima,"</font> Nayuki said. <font color="${NOVA}">"Sit down."</font> Nova poured the tea.`;
const REWRITES = { 'polish-a': REPLY.replace('Nayuki said', 'Nayuki said softly'), 'polish-b': REPLY.replace('poured the tea', 'poured the tea slowly') };
const rgb = hex => `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

// Two Agents rewrite the same reply at once, so a combining request merges them. The fixture's combining model
// copies the last candidate exactly as it appears in its request, as the real models did with JSON-escaped input.
async function openChat(app, { location, phone }) {
    app.provider.mode.reply = body => {
        const request = (body.messages ?? []).map(message => String(message.content ?? '')).join('\n');
        let content = REWRITES[body.model] ?? REPLY;
        if (request.includes('Combine parallel edits')) {
            const last = REWRITES['polish-b'];
            content = request.includes(last) ? last : JSON.stringify(last).slice(1, -1);
        }
        return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ phone, activeConnection: true, configureSettings(saved) {
        saved.power_user.reply_generation_location = location;
        saved.oai_settings = { ...saved.oai_settings, stream_openai: false };
        for (const model of Object.keys(REWRITES)) {
            saved.extension_settings.connectionManager.profiles.push({ id: model, name: `${model} fixture`, api: 'custom', mode: 'cc', model, 'api-url': app.provider.url });
        }
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false, trackerCompanionAutoLoopVersion: 4,
            connectionProfile: 'polish-a', appendAgentsExecutionMode: 'parallel' } };
    } });
    const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(directory, { recursive: true });
    for (const [order, model] of Object.keys(REWRITES).entries()) {
        await fs.writeFile(path.join(directory, `${model}.json`), JSON.stringify({
            id: model, name: `Polish ${order + 1}`, enabled: true, phase: 'post', order, prompt: `Polish ${order + 1}: revise the reply.`, connectionProfile: model,
            postProcess: { enabled: false, promptTransformEnabled: true, promptTransformMode: 'rewrite' },
        }));
    }
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, extension, NOVA, GUEST }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        const state = await import(`${extension}/state.js`);
        await state.runtimeState.ready;
        const { buildCharacterEntry } = await import(`${extension}/palettes.js`);
        Object.assign(state.settings, { enabled: true, coloringEngine: 'llm', autoColorize: false, llmAttributionCheck: false, disableToasts: true });
        (await import(`${extension}/main.js`)).syncAutomaticRuntime();
        const nova = buildCharacterEntry('Durable Nova', { color: NOVA, origin: 'manual' });
        const guest = buildCharacterEntry('Nayuki', { color: GUEST, origin: 'manual' });
        state.setCharacterColors({ [nova.key]: nova.entry, [guest.key]: guest.entry });
        await (await import(`${extension}/storage.js`)).saveData();
    }, { avatar: account.avatar, extension, NOVA, GUEST });
    await expect(page.locator('#send_textarea')).toBeVisible();
    return page;
}

const lastReply = page => page.evaluate(() => window.SillyTavern.getContext().chat.at(-1)?.mes ?? '');

for (const location of ['browser', 'server']) {
    for (const phone of [false, true]) {
        test(`${phone ? 'phone' : 'desktop'} ${location} reply combined from parallel Agents keeps its quotes and Dialogue Colors`, async ({ app }) => {
            const page = await openChat(app, { location, phone });
            await page.locator('#send_textarea').fill('Put the kettle on, please.');
            await page.locator('#send_textarea').press('Enter');
            await expect.poll(() => lastReply(page), { timeout: 60000 }).toContain('slowly');

            // Each speaker keeps the colour locked in the panel and the quotes show without backslashes.
            const message = page.locator('#chat .mes').last().locator('.mes_text');
            expect(await message.locator('font').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color)))
                .toEqual([rgb(GUEST), rgb(NOVA)]);
            await expect(message).toContainText('"Makima,"');
            expect(await message.textContent()).not.toContain('\\');
            expect(await lastReply(page)).toContain(REWRITES['polish-b']);
            expect(await lastReply(page)).not.toContain('\\');

            // The combining request carries both edits as written, not escaped.
            const combine = app.provider.calls.find(call => JSON.stringify(call.messages ?? []).includes('Combine parallel edits'));
            expect(combine.messages.map(message => message.content).join('\n')).toContain(REWRITES['polish-a']);
        });
    }
}
