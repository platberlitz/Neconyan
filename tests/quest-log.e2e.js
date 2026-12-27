/* global document, window */
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings, MODEL } from './neconyan-conversation-durable-fixture.js';
import { addAgentFromLibrary } from './in-chat-agents-e2e-helpers.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires a disposable quest log fixture.');

const LOG = [
    '[QUEST|📜 ACTIVE|Recover the harbour ledger|Miruku]\ngoal: Bring the ledger back before the watch changes.\ndone: Found the brass key\nleft: Open the upper vault; Slip past the clerk\noutcome: pending\n[/QUEST]',
    '[QUEST|✅ FINISHED|Feed the lighthouse cat|The keeper]\ngoal: Bring a fish to the lamp room.\ndone: Delivered the mackerel\nleft: none\noutcome: The keeper owes a favour.\n[/QUEST]',
    '[QUEST|❌ FAILED|Catch the night ferry|Kris]\ngoal: Board before midnight.\ndone: none\nleft: none\noutcome: The ferry left early.\n[/QUEST]',
].join('\n\n');
const SAVED_LOG = 'blank until the first quest is recorded):\n';

function configureSettings(saved) {
    saved.extension_settings.connectionManager.profiles[0].model = MODEL;
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    saved.power_user.auto_focus_chat_input = false;
}

async function openSettled(app, phone) {
    const account = await app.account({ phone, seedConversation: false, activeConnection: true, configureSettings });
    const page = await account.open({ workspace: false });
    expect(await page.evaluate(async () => (await import('/scripts/settings-setup.js')).waitForSettingsSetup())).toBe(true);
    return { account, page };
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`${device}: the Quest Log arrives from the Library switched off`, async ({ app }) => {
        const { page } = await openSettled(app, phone);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(page.locator('#ica--settings')).toBeVisible({ timeout: 45000 });
        const id = await addAgentFromLibrary(page, 'tpl-quest-log', 'Quest Log');
        expect(await page.evaluate(async agentId => {
            const { getAgentById } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const { enabled, category, name } = getAgentById(agentId);
            return { enabled, category, name };
        }, id)).toEqual({ enabled: false, category: 'tracker', name: 'Quest Log' });
    });

    test(`${device}: finished and failed quests stay in the log through a quiet reply`, async ({ app }, info) => {
        const { account, page } = await openSettled(app, phone);
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            const { saveAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const templates = '/scripts/extensions/in-chat-agents/templates/';
            const template = await (await fetch(`${templates}quest-log.json`)).json();
            const bundles = await (await fetch(`${templates}regex-bundles.json`)).json();
            await saveAgent({ ...template, id: 'quest-log-check', enabled: true, regexScripts: bundles[template.id] });
        }, account.avatar);
        await acknowledgeActiveSettings(page);

        const send = async (text, reply) => {
            app.provider.calls.length = 0;
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] };
            await page.evaluate(async value => {
                document.querySelector('#send_textarea').value = value;
                await (await import('/script.js')).Generate('normal');
            }, text);
            return JSON.stringify(app.provider.calls).replace(/\\+n/g, '\n');
        };
        const savedLog = () => page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables?.agent_quest_data ?? '');
        const last = page.locator('#chat .mes[is_user="false"] .mes_text').last();

        const first = await send('I take the job.', `Miruku slides the key across the table.\n\n${LOG}`);
        await expect(last).toContainText('Miruku slides the key');
        await expect(last.locator('details')).toHaveCount(3);
        await expect(last).not.toContainText('[QUEST|');
        await expect.poll(savedLog).toBe(LOG);
        expect(first).toContain(SAVED_LOG);
        expect(first).not.toContain('{{getvar');
        expect(first).not.toContain('Recover the harbour ledger');

        for (const summary of await last.locator('summary').all()) await summary.click();
        await expect(last.locator('details[open]')).toHaveCount(3);
        const outside = await last.locator('details').evaluateAll(cards => cards.map(card => card.getBoundingClientRect())
            .filter(box => box.left < 0 || box.right > window.innerWidth + 1 || box.height < 1).length);
        expect(outside).toBe(0);
        await last.locator('details').first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath(`quest-log-${device}.png`) });

        const second = await send('I look out at the sea.', 'The tide turns, and nothing else does.\n\ntracker-none');
        await expect(last).toContainText('The tide turns');
        expect(second).toContain(`${SAVED_LOG}${LOG}`);
        await expect.poll(savedLog).toBe(LOG);
    });
}
