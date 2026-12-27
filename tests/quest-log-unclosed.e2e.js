/* global document, window */
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings, MODEL } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires a disposable quest log fixture.');

const HEAD = '[QUEST|📜 ACTIVE|Recover the harbour ledger|Miruku]';
const OPEN = `${HEAD}\ngoal: Bring the ledger back before the watch changes.\ndone: Found the brass key\nleft: Open the upper vault; Slip past the clerk\noutcome: pending`;
const FERRY = '[QUEST|❌ FAILED|Catch the night ferry|Kris]\ngoal: Board before midnight.\ndone: none\nleft: none\noutcome: The ferry left early.\n[/QUEST]';
const LOG = `${OPEN}\n[/QUEST]`;
const PHASE = process.env.NECONYAN_SCREENSHOT_PHASE;

const CASES = [
    { name: 'alone', story: 'Miruku points at the vault door.', log: OPEN, cards: [['Bring the ledger back', 'Found the brass key', 'Open the upper vault', 'Slip past the clerk']] },
    { name: 'before-another-quest', story: 'Kris watches the ferry go.', log: `${OPEN}\n\n${FERRY}`, cards: [['Bring the ledger back', 'Found the brass key', 'Open the upper vault', 'Slip past the clerk'], ['Board before midnight.', 'The ferry left early.']] },
    { name: 'cut-off', story: 'Miruku counts the steps to the vault.', log: OPEN.slice(0, OPEN.indexOf(' past the clerk')), cards: [['Bring the ledger back', 'Found the brass key', 'Open the upper vault', 'Slip']] },
    { name: 'cut-off-in-a-label', story: 'Miruku tries the brass key.', log: OPEN.slice(0, OPEN.indexOf('left:') + 3), cards: [['Bring the ledger back', 'Found the brass key']] },
];

function configureSettings(saved) {
    saved.extension_settings.connectionManager.profiles[0].model = MODEL;
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    saved.power_user.auto_focus_chat_input = false;
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`${device}: a quest without its closing tag keeps every line in its card`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, activeConnection: true, configureSettings });
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Miruku' } });
        expect(created.ok()).toBe(true);
        const page = await account.open({ workspace: false });
        expect(await page.evaluate(async () => (await import('/scripts/settings-setup.js')).waitForSettingsSetup())).toBe(true);
        await page.evaluate(async () => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.name === 'Miruku'), { switchMenu: false });
            const { saveAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const templates = '/scripts/extensions/in-chat-agents/templates/';
            const template = await (await fetch(`${templates}quest-log.json`)).json();
            const bundles = await (await fetch(`${templates}regex-bundles.json`)).json();
            await saveAgent({ ...template, id: 'quest-log-check', enabled: true, regexScripts: bundles[template.id] });
        });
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

        await send('I take the job.', `Miruku slides the key across the table.\n\n${LOG}`);
        await expect.poll(savedLog).toBe(LOG);

        for (const { name, story, log, cards } of CASES) {
            await send('I go on.', `${story}\n\n${log}`);
            await expect(last).toContainText(story);
            const drawn = await last.evaluate(message => {
                const details = [...message.querySelectorAll('details')];
                details.forEach(card => { card.open = true; });
                const rest = message.cloneNode(true);
                rest.querySelectorAll('details').forEach(card => card.remove());
                return {
                    outside: rest.textContent.trim(),
                    cards: details.map(card => card.innerText),
                    wide: details.some(card => card.getBoundingClientRect().right > window.innerWidth + 1),
                };
            });
            const saved = await savedLog();
            // eslint-disable-next-line playwright/no-conditional-in-test -- Optional review pictures.
            if (PHASE) {
                console.log(JSON.stringify({ device, name, ...drawn, saved, calls: app.provider.calls.length }));
                await last.scrollIntoViewIfNeeded();
                await page.screenshot({ path: `../screenshots/quest-unclosed-${device}-${name}-${PHASE}.png`, scale: 'css' });
            }
            expect.soft(drawn.outside, `${name}: nothing beside the story is left outside the card`).toBe(story);
            expect.soft(drawn.wide, `${name}: the card fits`).toBe(false);
            expect.soft(drawn.cards, `${name}: one card per quest`).toHaveLength(cards.length);
            cards.forEach((lines, index) => lines.forEach(line => expect.soft(drawn.cards[index] ?? '', `${name}: card ${index + 1}`).toContain(line)));
            expect.soft(saved, `${name}: the last complete log stays saved`).toBe(LOG);
        }

        const next = await send('What is left to do?', 'The tide turns.\n\ntracker-none');
        expect(next).toContain(`blank until the first quest is recorded):\n${LOG}`);
    });
}
