/* global window, document */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, MODEL, test } from './neconyan-conversation-durable-fixture.js';
import { searchAgentList } from './in-chat-agents-e2e-helpers.js';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

test.setTimeout(240000);

const NOTES = ['turn-note-a', 'turn-note-b'];
const textReply = content => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
const companion = id => ({
    id, name: id === 'turn-note-a' ? 'Scene Notes' : 'Mood Notes', enabled: true, category: 'companion', execution: 'companion',
    connectionProfile: id, prompt: `Write the ${id} note.`, companion: { trigger: 'auto', includeWorldInfo: false, displayMode: 'card' },
});

const createAccount = (app, { cadence, phone = false } = {}) => app.account({ phone, activeConnection: true, configureSettings(saved) {
    saved.power_user.auto_swipe = false;
    saved.power_user.auto_continue = { enabled: false };
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
    saved.extension_settings.connectionManager.profiles.push(...NOTES.map(id => ({
        id, name: id, api: 'custom', mode: 'cc', model: id, 'api-url': app.provider.url,
    })));
    // Saved settings without a cadence are an existing install, which keeps Every reply.
    saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, trackerCompanionAutoLoopVersion: 4,
        ...(cadence ? { companionGroupCadence: cadence } : {}) } };
} });

const createCharacter = async (account, name) => {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: name, description: `${name} is in the scene.`, first_mes: `Hello from ${name}.` } });
    expect(created.ok()).toBe(true);
    return created.text();
};

const createGroup = async (app, account) => {
    const agents = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(agents, { recursive: true });
    for (const id of NOTES) await fs.writeFile(path.join(agents, `${id}.json`), JSON.stringify(companion(id)));
    const kit = await createCharacter(account, 'Durable Kit');
    const mira = await createCharacter(account, 'Durable Mira');
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Cadence probe', allow_create: true } });
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Cadence scene', members: [account.avatar, kit, mira],
        activation_strategy: 1, roleplay: { account: stamp, operationKey: randomUUID() } });
    return { group, members: [account.avatar, kit, mira] };
};

const openGroup = async (page, group) => {
    await page.evaluate(async id => { await (await import('/scripts/group-chats.js')).openGroupById(id); }, group.id);
    await acknowledgeActiveSettings(page);
    await expect.poll(() => page.evaluate(async () => (await import('/script.js')).flushPendingChatSaves({ silent: true })), { timeout: 15000 }).toBe(true);
};

// Paints each pressed control's fill and label on a canvas, with the accent applied first.
const pressedColours = async (page, accent) => {
    if (accent) await page.evaluate(rgba => {
        for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
            document.getElementById(id).dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
        }
    }, accent);
    await settleCssTransitions(page);
    return page.evaluate(({ selectors }) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const paint = colour => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1, 1); ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const luminance = rgb => rgb.map(value => {
            value /= 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        const probe = document.createElement('span');
        probe.style.background = 'var(--neco-ginger)';
        document.querySelector('#ica--editor').append(probe);
        const ginger = paint(window.getComputedStyle(probe).backgroundColor);
        probe.remove();
        return selectors.map(selector => {
            const control = document.querySelector(selector);
            const style = window.getComputedStyle(control);
            const fill = paint(style.backgroundColor), label = paint(style.color);
            const [light, dark] = [luminance(fill), luminance(label)].sort((a, b) => b - a);
            return { selector, fillMatchesAccent: fill.every((value, index) => Math.abs(value - ginger[index]) <= 2), contrast: (light + 0.05) / (dark + 0.05) };
        });
    }, { selectors: ['#ica--settings .ica--group-cadence-option[aria-pressed="true"]', '#ica--editor .ica--run-for-chip[aria-pressed="true"]'] });
};

const noteCalls = app => app.provider.calls.filter(call => NOTES.includes(call.model)).map(call => call.model);
const replyCalls = app => app.provider.calls.filter(call => call.model === MODEL);

const sendTurn = async page => {
    await page.locator('#send_textarea').fill('Everyone, what do you see?');
    await page.locator('#send_textarea').press('Enter');
};

const notesByReply = page => page.evaluate(async () => (await import('/script.js')).chat
    .filter(message => !message.is_user && !message.is_system)
    .map(message => ({ name: message.name, notes: Object.keys(message.extra?.inChatAgentCompanionResults ?? {}).sort() })));

test('once per turn runs each group Companion one time after the last speaker', async ({ app }) => {
    let lines = 0;
    app.provider.mode.reply = body => textReply(NOTES.includes(body.model) ? `${body.model} written.` : `Line ${++lines}.`);
    app.provider.mode.hold = ['turn-note-a'];
    const account = await createAccount(app, { cadence: 'turn' });
    const { group } = await createGroup(app, account);
    const page = await account.open({ workspace: false });
    await openGroup(page, group);
    const before = (await notesByReply(page)).length;

    await sendTurn(page);
    await expect.poll(() => replyCalls(app).length, { timeout: 60000 }).toBe(3);
    const title = page.locator('.ica--progress-toast .ica--progress-title');
    await expect(title).toHaveText('Companion agents · whole turn', { timeout: 30000 });
    await app.release();
    await expect.poll(() => noteCalls(app).sort(), { timeout: 30000 }).toEqual(NOTES);
    await expect.poll(async () => (await notesByReply(page)).slice(before).map(entry => entry.notes), { timeout: 30000 })
        .toEqual([[], [], NOTES]);
    // Nothing else is waiting to run once the turn has had its notes.
    await page.waitForTimeout(2000);
    expect(noteCalls(app)).toHaveLength(2);

    const card = page.locator('#chat .mes').last().locator('.ica--companion-card').first();
    await expect(card.locator('.ica--companion-heard')).toContainText('Heard by');
});

test('saved settings from before keep group Companions running after every reply', async ({ app }) => {
    let lines = 0;
    app.provider.mode.reply = body => textReply(NOTES.includes(body.model) ? `${body.model} written.` : `Line ${++lines}.`);
    const account = await createAccount(app);
    const { group } = await createGroup(app, account);
    const page = await account.open({ workspace: false });
    await openGroup(page, group);
    expect(await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/agent-store.js'))
        .getGlobalSettings().companionGroupCadence)).toBe('reply');
    const before = (await notesByReply(page)).length;

    await sendTurn(page);
    await expect.poll(() => noteCalls(app).length, { timeout: 90000 }).toBe(6);
    await expect.poll(async () => (await notesByReply(page)).slice(before).map(entry => entry.notes), { timeout: 30000 })
        .toEqual([NOTES, NOTES, NOTES]);
    await page.waitForTimeout(2000);
    expect(noteCalls(app)).toHaveLength(6);
    expect(replyCalls(app)).toHaveLength(3);
});

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';
    test(`group Companion controls save on ${size}`, async ({ app, browserName }) => {
        const account = await createAccount(app, { cadence: 'turn', phone });
        const { group, members } = await createGroup(app, account);
        const page = await account.open({ workspace: false });
        await openGroup(page, group);
        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(page.locator('#ica--settings')).toBeVisible({ timeout: 60000 });
        await searchAgentList(page, 'Scene Notes', { agentId: 'turn-note-a', count: 1 });
        await page.evaluate(() => document.querySelectorAll('#toast-container, #nn-update-toast').forEach(node => { node.style.display = 'none'; }));
        const press = locator => phone ? locator.tap() : locator.click();
        const settings = () => account.post('/api/settings/get').then(result => JSON.parse(result.settings).extension_settings.inChatAgents.globalSettings);

        const control = page.locator('#ica--settings .ica--group-cadence');
        await expect(control).toBeVisible();
        await expect(control.getByText('In group chats, run Companions', { exact: true })).toBeVisible();
        const once = control.getByRole('button', { name: 'Once per turn', exact: true });
        const every = control.getByRole('button', { name: 'Every reply', exact: true });
        await expect(once).toHaveAttribute('aria-pressed', 'true');
        await expect(every).toHaveAttribute('aria-pressed', 'false');
        for (const button of [once, every]) {
            const box = await button.boundingBox();
            expect(box.height).toBeGreaterThanOrEqual(phone ? 44 : 30);
        }
        await control.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `../screenshots/group-agents-cadence-${size}-${browserName}-after.png` });

        await press(every);
        await expect(every).toHaveAttribute('aria-pressed', 'true');
        await expect(control.locator('.ica--group-cadence-hint')).toHaveText('Runs after each member reply.');
        await expect.poll(async () => (await settings()).companionGroupCadence, { timeout: 15000 }).toBe('reply');
        await press(once);
        await expect.poll(async () => (await settings()).companionGroupCadence, { timeout: 15000 }).toBe('turn');

        const card = page.locator('[data-agent-id="turn-note-a"].ica--agent-card');
        await press(card.getByRole('button', { name: 'Edit Scene Notes', exact: true }));
        const editor = page.locator('dialog').filter({ has: page.locator('#ica--editor') });
        await press(editor.getByRole('tab', { name: 'When it runs', exact: true }));
        const runFor = editor.locator('#ica--editor-run-for-row');
        await expect(runFor).toBeVisible();
        const chips = runFor.locator('.ica--run-for-chip');
        await expect(chips).toHaveCount(4);
        await expect(chips.first()).toHaveText('Everyone');
        await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
        for (const chip of await chips.all()) {
            const box = await chip.boundingBox();
            expect(box.height).toBeGreaterThanOrEqual(phone ? 44 : 30);
        }
        const kit = runFor.locator(`.ica--run-for-chip[data-avatar="${members[1]}"]`);
        await press(kit);
        await expect(kit).toHaveAttribute('aria-pressed', 'true');
        await expect(chips.first()).toHaveAttribute('aria-pressed', 'false');
        await press(runFor.getByText('Skip the Narrator', { exact: true }));
        await expect(runFor.locator('#ica--editor-run-for-skipNarrator')).toBeChecked();
        await runFor.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `../screenshots/group-agents-run-for-${size}-${browserName}-after.png` });

        await press(editor.getByRole('tab', { name: 'Companion notes', exact: true }));
        const cadence = editor.locator('#ica--editor-companion-groupCadence');
        await expect(cadence).toBeVisible();
        await expect(cadence).toHaveValue('');
        await cadence.selectOption('reply');
        await cadence.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `../screenshots/group-agents-override-${size}-${browserName}-after.png` });
        // Pressed buttons take the accent fill with readable text, for the default, a pale and a dark accent.
        // WebKit skips styling the hidden tab, so the chips are measured on their own tab.
        await press(editor.getByRole('tab', { name: 'When it runs', exact: true }));
        await expect(runFor).toBeVisible();
        for (const accent of [null, 'rgba(110,231,183,1)', 'rgba(126,34,206,1)']) {
            for (const measured of await pressedColours(page, accent)) {
                expect(measured, `${measured.selector} with ${accent ?? 'the default accent'}`).toMatchObject({ fillMatchesAccent: true });
                expect(measured.contrast, `${measured.selector} with ${accent ?? 'the default accent'}`).toBeGreaterThanOrEqual(4.5);
            }
        }
        await press(editor.getByRole('button', { name: 'Save', exact: true }));
        await expect(editor).toBeHidden();

        const saved = JSON.parse(await fs.readFile(path.join(app.dataRoot, 'default-user', 'InChatAgents', 'turn-note-a.json'), 'utf8'));
        expect(saved.conditions.groupMembers).toEqual({ mode: 'only', avatars: [members[1]], skipNarrator: true });
        expect(saved.companion.groupCadence).toBe('reply');

        // Outside a group chat the group-only controls stay out of the way.
        await page.evaluate(async avatar => {
            const core = await import('/script.js');
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }, account.avatar);
        await expect(page.locator('#ica--settings .ica--group-cadence')).toHaveCount(0);
    });
}
