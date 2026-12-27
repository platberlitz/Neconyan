/* global document, window */
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings, MODEL } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(180000);
// eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires a disposable tracker fixture.');

const TRACKERS = [
    {
        id: 'tpl-scene-tracker',
        key: 'agent_scene_data',
        open: '[SCENE|Harbour office|Late evening|Wet and quiet]\ndetail: The lamp hums above the ledgers.',
        close: '\n[/SCENE]',
        next: '[SCENE|North pier|Midnight|Cold wind]\ndetail: Ropes knock against the posts.',
    },
    {
        id: 'tpl-status-tracker',
        key: 'agent_status_data',
        open: '[STATUS|Kris|Soaked|🟡 MODERATE]\nnote: Walked the pier in the rain.',
        close: '\n[/STATUS]',
        next: '[STATUS|Miruku|Tired|🟢 MILD]\nnote: Awake since the first ferry.',
    },
];
const PHASE = process.env.NECONYAN_SCREENSHOT_PHASE;

function configureSettings(saved) {
    saved.extension_settings.connectionManager.profiles[0].model = MODEL;
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    saved.power_user.auto_focus_chat_input = false;
}

for (const phone of [true, false]) {
    const device = phone ? 'phone' : 'desktop';

    test(`${device}: an unclosed scene or status leaves the last complete one saved`, async ({ app }) => {
        const account = await app.account({ phone, seedConversation: false, activeConnection: true, configureSettings });
        const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Miruku' } });
        expect(created.ok()).toBe(true);
        const page = await account.open({ workspace: false });
        expect(await page.evaluate(async () => (await import('/scripts/settings-setup.js')).waitForSettingsSetup())).toBe(true);
        await page.evaluate(async ({ ids }) => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.name === 'Miruku'), { switchMenu: false });
            const { saveAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            const folder = '/scripts/extensions/in-chat-agents/templates/';
            const templates = await (await fetch(`${folder}index.json`)).json();
            const bundles = await (await fetch(`${folder}regex-bundles.json`)).json();
            for (const id of ids) {
                await saveAgent({ ...templates.find(template => template.id === id), id: `${id}-check`, enabled: true, regexScripts: bundles[id] });
            }
        }, { ids: TRACKERS.map(tracker => tracker.id) });
        await acknowledgeActiveSettings(page);

        const send = async (text, reply) => {
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] };
            await page.evaluate(async value => {
                document.querySelector('#send_textarea').value = value;
                await (await import('/script.js')).Generate('normal');
            }, text);
            await expect(page.locator('#chat .mes[is_user="false"] .mes_text').last()).toContainText(reply.split('\n')[0]);
        };
        const saved = () => page.evaluate(keys => {
            const { variables = {} } = window.SillyTavern.getContext().chatMetadata;
            return keys.map(key => variables[key] ?? '');
        }, TRACKERS.map(tracker => tracker.key));

        const complete = TRACKERS.map(tracker => tracker.open + tracker.close);
        await send('I step inside.', `Miruku shuts the door.\n\n${complete.join('\n\n')}`);
        await expect.poll(saved).toEqual(complete);

        const next = TRACKERS.map(tracker => tracker.next + tracker.close);
        for (const [name, story, blocks, expected = complete] of [
            ['unclosed', 'Kris walks out to the pier.', TRACKERS.map(tracker => tracker.next)],
            ['cut off', 'Miruku follows with the lamp.', TRACKERS.map(tracker => tracker.next.slice(0, -12))],
            ['one complete, one unclosed', 'The rain gets heavier.', TRACKERS.map(tracker => `${tracker.next}${tracker.close}\n\n${tracker.open}`), next],
        ]) {
            await send('I go on.', `${story}\n\n${blocks.join('\n\n')}`);
            const values = await saved();
            // eslint-disable-next-line playwright/no-conditional-in-test -- Optional review output.
            if (PHASE) console.log(JSON.stringify({ device, name, scene: values[0], status: values[1] }));
            expect.soft(values, name).toEqual(expected);
        }

        const later = TRACKERS.map((tracker, index) => `${complete[index]}\n\n${next[index]}`);
        await send('I wait.', `The bell rings.\n\n${later.join('\n\n')}`);
        await expect.poll(saved).toEqual(later);
    });
}
