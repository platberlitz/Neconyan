/* global document, window */
/* eslint playwright/expect-expect: ["warn", { "assertFunctionNames": ["askedWithin", "levelWithoutPopup"] }] */
// When Mewmory holds a detail for review, the messages it had hidden come back only when an open page asks for them:
// the server writes the change, and the page reads it without saving it itself. Nothing writes the chat in the background.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(300000);

const COMPASS = 'Nayuta wears the brass survey compass.';
const SHOW = '/api/mewmory/review/show';
// A visible page asks within about 2 s of the review being recorded: one 1.5 s poll and its requests.
const NOTICE_MS = 2500;

// A memory reader that finds Nayuta's compass but forgets to cite it: Mewmory holds that passage for review.
function extract(input) {
    const scene = (input.sources ?? []).filter(source => source.type === 'chat');
    if (input.mode === 'targeted_repair' || !scene.some(source => source.text.includes('Nayuta is the surveyor.'))) return { records: [], commitmentDecisions: [], interviews: [], activeNpcIds: [] };
    return { records: [{ id: 'entity:nayuta', entityId: 'npc:nayuta', kind: 'entity', isCharacter: true, name: 'Nayuta', claims: [
        { field: 'name', value: 'Nayuta', quote: 'Nayuta is the surveyor.' }, { field: 'text', value: 'Nayuta is the surveyor.', quote: 'Nayuta is the surveyor.' },
        { field: 'appearance', value: COMPASS }] }], activeNpcIds: ['npc:nayuta'], interviews: [] };
}

async function openGroup(page, account) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'Kit is a cheerful mechanic.', first_mes: 'Hello from Kit.' } });
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group probe', allow_create: true } });
    const group = await account.post('/api/groups/create', { name: 'Review scene', members: [account.avatar, await created.text()],
        activation_strategy: 1, roleplay: { account: JSON.parse(probe.headers()['x-neconyan-roleplay']).account, operationKey: crypto.randomUUID() } });
    await page.evaluate(async id => {
        const [core, groups] = await Promise.all([import('/script.js'), import('/scripts/group-chats.js')]);
        await core.getCharacters();
        await groups.openGroupById(id);
    }, group.id);
    await acknowledgeActiveSettings(page);
}

const openCharacter = (page, account) => page.evaluate(async avatar => {
    const core = await import('/script.js');
    await core.getCharacters();
    await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
}, account.avatar);

/** When this page asked Mewmory to show held messages, when it saved the chat, and which of its saves were refused. */
function watch(page) {
    const seen = { asks: [], saves: [], refused: [] };
    const chatSave = pathname => /^\/api\/chats\/(group\/)?(save|patch)$/.test(pathname);
    page.on('request', request => {
        const { pathname } = new URL(request.url());
        if (pathname === SHOW) seen.asks.push(Date.now());
        if (chatSave(pathname)) seen.saves.push(Date.now());
    });
    page.on('response', async response => {
        const { pathname } = new URL(response.url());
        if (response.status() !== 400 || !chatSave(pathname)) return;
        const body = await response.json().catch(() => ({}));
        if (body.error === 'integrity') seen.refused.push({ pathname, offered: Array.isArray(body.serverWrites) ? body.serverWrites.length : 0 });
    });
    return seen;
}

async function open(app, location, { group = false, without = [] } = {}) {
    const prompts = [];
    let replies = 0;
    let hold = false;
    let refuse = false;
    let release;
    let reached;
    const held = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { reached = resolve; });
    app.provider.mode.reply = async body => {
        const answer = (content, reason = 'stop') => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: reason }] });
        if (body.model === 'extractor') return answer(JSON.stringify(extract(JSON.parse(body.messages.at(-1).content))));
        prompts.push(JSON.stringify(body.messages ?? body.prompt ?? ''));
        if (hold) { reached(); await held; }
        return refuse ? answer('', 'content_filter') : answer(`Plain reply ${++replies}`);
    };
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.power_user.reply_generation_location = location;
        // Naming the chat after its first sent message renames the file under the test; it is not what this test is about.
        saved.power_user.auto_label_chat = false;
        saved.oai_settings = { ...saved.oai_settings, stream_openai: false };
        saved.extension_settings.disabledExtensions.push(...without);
    } });
    const page = await account.open({ workspace: false });
    const seen = watch(page);
    if (group) await openGroup(page, account);
    else await openCharacter(page, account);
    await expect(page.locator('#send_textarea')).toBeVisible();
    const chat = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    const file = path.join(app.dataRoot, 'default-user', ...(group ? ['group chats'] : ['chats', account.avatar.replace(/\.png$/, '')]), `${chat}.jsonl`);
    // The server marks the file unreadable while it writes it in place, so read again until a write has finished.
    const disk = async () => {
        for (let attempt = 1; ; attempt++) {
            try {
                return (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
            } catch (error) {
                if (attempt === 20) throw error;
                await delay(50);
            }
        }
    };
    return { page, account, chat, disk, file, prompts, ...seen, locator: group ? { chat, group } : { avatar: account.avatar, chat, group },
        holdReplies: () => { hold = true; }, refuseReplies: () => { refuse = true; }, release, waiting };
}

const popup = page => page.getByText('Chat integrity check failed').first();
/** Waits for an action, unless the popup stops it. */
const unlessPopup = (page, action) => Promise.race([action, popup(page).waitFor({ state: 'visible', timeout: 60000 })
    .then(() => { throw new Error('The integrity popup appeared.'); }, () => action)]);
const live = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => [message.mes, message.is_system === true]));
const shown = rows => rows.slice(1).map(message => [message.mes, message.is_system === true]);
const rendered = page => page.evaluate(() => [...document.querySelectorAll('#chat .mes')].map(row => [Number(row.getAttribute('mesid')), row.getAttribute('is_system')]));
const hiddenCount = rows => rows.filter(([, hidden]) => hidden).length;
const regenerate = page => page.evaluate(async () => { const { Generate } = await import('/script.js'); await Generate('regenerate'); });
/** The reader types a message and sends it. */
const send = async (page, text) => {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_but').click();
};
const pageReview = page => page.evaluate(async () => (await import('/scripts/mewmory/index.js')).mewmory.view?.health?.pendingReview ?? 0);

// The code behind Scratchpad's Apply button, without a model to write the proposal.
const applyNote = (page, value) => page.evaluate(async value => {
    const { prepareChange } = await import('/scripts/scratchpad/changes.js');
    const { currentSource } = await import('/scripts/scratchpad/context.js');
    const plan = await prepareChange({ type: 'authors-note', action: 'replace', value }, currentSource(), { authorsNoteShared: true });
    await plan.commit(value);
}, value);

/** Two messages Mewmory hid, saved and read back by this page. */
async function seed(page, disk) {
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        const row = (mes, isUser, hidden) => ({ name: isUser ? 'User' : 'Durable Nova', is_user: isUser, is_system: hidden, mes, send_date: new Date().toISOString(), extra: hidden ? { mewmoryKeepHidden: true } : {} });
        context.chat.push(row('Nayuta is the surveyor.', false, true), row('Nayuta wears the brass survey compass.', false, true),
            row('Where are we going?', true, false), row('Down to the river.', false, false));
        await context.saveChat();
        await context.reloadCurrentChat();
    });
    expect(hiddenCount(shown(await disk()))).toBe(2);
}

/** Mewmory settings with automatic updates on; the memory reader is switched on only when asked. Other settings may be given. */
async function configure(account, app, { reader = true, ...settings } = {}) {
    const { config } = await account.post('/api/mewmory/config/get');
    for (const role of Object.values(config.roles)) Object.assign(role, { enabled: false, profileId: '', endpoint: '', model: '', modelOverride: '', tokenizer: 'cl100k_base' });
    Object.assign(config, { autoUpdate: true, writerTokenizer: 'cl100k_base', ...settings });
    Object.assign(config.roles.extractor, { enabled: reader, endpoint: app.provider.url, model: 'extractor', allowedData: ['chat', 'character', 'lore', 'memory', 'file'] });
    await account.post('/api/mewmory/config/save', { config });
}

/** What the Mewmory panel announces after a change, so the page reads Mewmory again. */
async function announce(page) {
    await page.evaluate(() => window.dispatchEvent(new Event('mewmory:configured')));
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/mewmory/index.js')).mewmory.view?.enabled === true), { timeout: 30000 }).toBe(true);
}

async function enable(account, locator) {
    const view = await account.post('/api/mewmory/inspect', { locator });
    await account.post('/api/mewmory/enabled', { locator, revision: view.revision, enabled: true });
}

/** Waits until Mewmory holds the compass for review. Returns when the update that recorded it finished, by the server's clock. */
async function heldReview(account, locator) {
    let health;
    await expect.poll(async () => {
        ({ health } = await account.post('/api/mewmory/inspect', { locator }));
        return health.pendingReview > 0 && health.processing?.status !== 'running';
    }, { timeout: 150000, intervals: [100] }).toBe(true);
    return health.processing?.finishedAt ?? Date.now();
}

/** The page's first request to show held messages after `after`, within NOTICE_MS of `since`. */
async function askedWithin(asks, after, since, label) {
    await expect.poll(() => asks.some(at => at >= after), { timeout: 20000, message: label }).toBe(true);
    const gap = asks.find(at => at >= after) - since;
    console.log(`M166 notice gap, ${label}: ${gap} ms`);
    expect(gap, label).toBeLessThanOrEqual(NOTICE_MS);
}

/** No popup, and what the page holds is what the file holds, now and after a little while. Returns when they first matched. */
async function levelWithoutPopup(page, disk) {
    await expect.poll(async () => JSON.stringify(await live(page)) === JSON.stringify(shown(await disk())), { timeout: 20000, intervals: [100] }).toBe(true);
    const at = Date.now();
    await page.waitForTimeout(2500);
    await expect(popup(page)).toBeHidden();
    expect(await live(page)).toEqual(shown(await disk()));
    const rows = shown(await disk());
    for (const [index, hidden] of await rendered(page)) expect(hidden, `message ${index} on screen`).toBe(String(rows[index][1]));
    return at;
}

/** A page's own visibility, as a browser reports it when the tab is put away and brought back. */
const setVisibility = (page, state) => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    return Date.now();
}, state);

for (const location of ['browser', 'server']) {
    test(`a held review: the page asks at once, the server shows the messages and the page reads them: ${location} replies`, async ({ app }) => {
        const { page, account, disk, locator, prompts, asks, saves, refused } = await open(app, location);
        await seed(page, disk);
        await configure(account, app);
        const started = Date.now();
        await enable(account, locator);
        await announce(page);
        const recorded = await heldReview(account, locator);
        await askedWithin(asks, started, recorded, 'the page asks Mewmory to show the held messages');
        const level = await levelWithoutPopup(page, disk);
        expect(hiddenCount(shown(await disk())), 'the server showed both messages').toBe(0);
        expect(saves.filter(at => at >= recorded && at <= level), 'the page saved nothing to show them').toEqual([]);
        expect(refused, 'no save was refused').toEqual([]);
        await unlessPopup(page, applyNote(page, 'Keep it rainy.'));
        await levelWithoutPopup(page, disk);
        expect((await disk())[0].chat_metadata.note_prompt).toBe('Keep it rainy.');
        expect(refused, 'the note was saved first time, because the page had read the change').toEqual([]);
        const count = (await disk()).length;
        await unlessPopup(page, regenerate(page));
        await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
        await levelWithoutPopup(page, disk);
        expect(await disk()).toHaveLength(count);
        expect(prompts.at(-1), 'the reply was written with the messages shown again').toContain(COMPASS);
        expect(refused).toEqual([]);
    });

    // How the reply is started, the last two messages of the file once it is saved, and how many messages it adds.
    const replies = [['regenerate', regenerate, ['Where are we going?', 'Plain reply 1'], 0],
        ['send', page => send(page, 'Is the river far?'), ['Is the river far?', 'Plain reply 1'], 2]];
    for (const [reply, start, tail, added] of replies) test(`a reply sent before the page noticed the review still has the held messages: ${location} replies, ${reply}`, async ({ app }) => {
        const { page, account, disk, locator, prompts, refused } = await open(app, location);
        await seed(page, disk);
        await configure(account, app, { reader: false });
        await enable(account, locator);
        await announce(page);
        // From here the page hears nothing from Mewmory until it starts a reply.
        await page.route('**/api/mewmory/inspect', route => route.abort());
        await configure(account, app);
        await heldReview(account, locator);
        await page.waitForTimeout(3000);
        expect(hiddenCount(shown(await disk())), 'nothing shows the held messages until a page asks').toBe(2);
        expect(await pageReview(page), 'the page has not noticed the review').toBe(0);
        expect(hiddenCount(await live(page))).toBe(2);
        const from = prompts.length;
        const count = (await disk()).length;
        await unlessPopup(page, start(page));
        await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
        await expect(popup(page)).toBeHidden();
        expect(prompts.slice(from).at(-1), 'the reply was written with the held messages').toContain(COMPASS);
        expect((await disk()).slice(-2).map(row => row.mes), 'each message was saved once').toEqual(tail);
        expect((await disk()).length - count, 'the file gained only the new messages').toBe(added);
        await page.unroute('**/api/mewmory/inspect');
        await levelWithoutPopup(page, disk);
        expect(hiddenCount(shown(await disk()))).toBe(0);
        expect(refused.filter(save => !save.offered), 'every refused save carried the server\'s write').toEqual([]);
    });
}

test('two pages: the visible one asks, the hidden one catches up once shown, and neither gets the popup', async ({ app }) => {
    const { page, account, disk, locator, asks, refused } = await open(app, 'browser', { without: ['third-party/MacroEnhanced'] });
    await seed(page, disk);
    await acknowledgeActiveSettings(page);
    // A settings save from either page would raise 'Settings changed on another device' on the other.
    await page.route('**/api/settings/save', route => route.abort());
    const other = await account.open({ workspace: false });
    const second = watch(other);
    await openCharacter(other, account);
    await acknowledgeActiveSettings(other);
    await expect.poll(async () => hiddenCount(await live(other))).toBe(2);
    await setVisibility(other, 'hidden');
    await configure(account, app);
    const started = Date.now();
    await enable(account, locator);
    await announce(page);
    const recorded = await heldReview(account, locator);
    await askedWithin(asks, started, recorded, 'the visible page asks');
    await levelWithoutPopup(page, disk);
    expect(hiddenCount(shown(await disk()))).toBe(0);
    await other.waitForTimeout(3000);
    expect(second.asks, 'a hidden page asks nothing').toEqual([]);
    expect(hiddenCount(await live(other)), 'the hidden page still holds its old copy').toBe(2);
    const shownAt = await setVisibility(other, 'visible');
    await askedWithin(second.asks, shownAt, shownAt, 'the page shown again asks');
    await levelWithoutPopup(other, disk);
    await unlessPopup(other, applyNote(other, 'Keep it rainy.'));
    await expect.poll(async () => (await disk())[0].chat_metadata.note_prompt).toBe('Keep it rainy.');
    expect(second.refused, 'the note was saved first time').toEqual([]);
    await expect(popup(page)).toBeHidden();
    await expect(popup(other)).toBeHidden();
    expect(refused).toEqual([]);
});

// Guided Regenerate copies the whole chat before it asks, and puts the copy back when no reply comes.
test('Guided Regenerate: in flight when the review arrives it ends without the popup, and refused later it puts the reply back', async ({ app }) => {
    const { page, account, disk, locator, refused, holdReplies, refuseReplies, release, waiting } = await open(app, 'browser', { group: true });
    await seed(page, disk);
    await configure(account, app, { reader: false });
    await enable(account, locator);
    await announce(page);
    const guided = async () => {
        await page.locator('#send_textarea').fill('Make it rainier.');
        await page.evaluate(async () => {
            window.guidedEnded = false;
            const { guidedRegenerate } = await import('/scripts/extensions/guided-generations/scripts/guidedCorrection.js');
            void guidedRegenerate().finally(() => { window.guidedEnded = true; });
        });
    };
    const outcome = async () => {
        let result = null;
        await expect.poll(async () => result = await popup(page).isVisible() ? 'popup' : await page.evaluate(() => window.guidedEnded) ? 'put back' : null, { timeout: 60000 }).not.toBeNull();
        return result;
    };
    holdReplies();
    refuseReplies();
    await guided();
    await waiting;
    await configure(account, app);
    await announce(page);
    await heldReview(account, locator);
    await page.waitForTimeout(3000);
    expect(hiddenCount(shown(await disk())), 'nothing is written while Guided Regenerate holds a copy of the chat').toBe(2);
    release();
    expect(await outcome(), 'a Guided Regenerate in flight when the review arrived').toBe('put back');
    await expect.poll(async () => hiddenCount(shown(await disk())), { timeout: 20000 }).toBe(0);
    await levelWithoutPopup(page, disk);
    const before = shown(await disk());
    await guided();
    expect(await outcome(), 'a refused Guided Regenerate after the page caught up').toBe('put back');
    await page.waitForTimeout(1500);
    await expect(popup(page)).toBeHidden();
    expect(hiddenCount(shown(await disk())), 'nothing is hidden again').toBe(0);
    expect(shown(await disk()), 'the reply it replaced is back').toEqual(before);
    expect(refused.filter(save => !save.offered), 'every refused save carried the server\'s write').toEqual([]);
});

/** Agents report work until `window.m166AgentsBusy` is false, as they do while they process a reply. */
const agentsBusy = (page, busy) => page.evaluate(async busy => {
    window.m166AgentsBusy = busy;
    const { setAgentWorkProbe } = await import('/scripts/extensions/in-chat-agents/agent-work-state.js');
    setAgentWorkProbe(() => window.m166AgentsBusy === true);
}, busy);

// After a reply, automatic hiding waits for Agents and only then saves and reloads the chat. A message sent while it waits
// still has the held messages, although the page reads nothing until the Agents are done.
test('automatic hiding waiting for Agents: a message sent meanwhile still has the held messages', async ({ app }) => {
    const { page, account, disk, locator, prompts, asks, refused } = await open(app, 'browser');
    await seed(page, disk);
    await configure(account, app, { reader: false, autoHide: true, autoHideTokens: 2000000 });
    await enable(account, locator);
    await announce(page);
    await agentsBusy(page, true);
    await send(page, 'First question.');
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
    await page.waitForFunction(() => document.body.dataset.generating === undefined, null, { timeout: 60000 });
    await configure(account, app);
    await announce(page);
    const recorded = await heldReview(account, locator);
    await page.waitForTimeout(3000);
    expect(hiddenCount(shown(await disk())), 'nothing shows the held messages until a page asks').toBe(2);
    expect(asks.filter(at => at >= recorded), 'the page reads nothing while Agents work on the reply').toEqual([]);
    expect(hiddenCount(await live(page))).toBe(2);
    const from = prompts.length;
    await unlessPopup(page, send(page, 'Is the river far?'));
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 2');
    expect(prompts.slice(from).at(-1), 'the reply was written with the held messages').toContain(COMPASS);
    expect((await disk()).slice(-2).map(row => row.mes), 'each message was saved once').toEqual(['Is the river far?', 'Plain reply 2']);
    await agentsBusy(page, false);
    await levelWithoutPopup(page, disk);
    expect(hiddenCount(shown(await disk()))).toBe(0);
    expect(refused.filter(save => !save.offered), 'every refused save carried the server\'s write').toEqual([]);
});

// A message sent while automatic hiding's own save is on its way waits for that save, then has the held messages.
test('automatic hiding saving the chat: a message sent meanwhile waits for the save, then has the held messages', async ({ app }) => {
    const { page, account, disk, locator, prompts, asks, refused } = await open(app, 'browser');
    // A long older message, so that the page finds something to hide.
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        context.chat.push({ name: 'User', is_user: true, is_system: false, mes: 'The road runs on. '.repeat(600), send_date: new Date().toISOString(), extra: {} });
        await context.saveChat();
    });
    await seed(page, disk);
    await configure(account, app, { reader: false, autoHide: true, autoHideTokens: 1024 });
    await enable(account, locator);
    await announce(page);
    await agentsBusy(page, false);
    // From here the page hears nothing from Mewmory until it starts a reply.
    await page.route('**/api/mewmory/inspect', route => route.abort());
    await configure(account, app);
    await heldReview(account, locator);
    await page.waitForTimeout(3000);
    expect(hiddenCount(shown(await disk())), 'nothing shows the held messages until a page asks').toBe(2);
    expect(await pageReview(page), 'the page has not noticed the review').toBe(0);
    let release;
    let reached;
    const held = new Promise(resolve => { release = resolve; });
    const saving = new Promise(resolve => { reached = resolve; });
    await page.route('**/api/chats/save', async route => {
        if (!route.request().postData()?.includes('"mewmoryHidePolicy"')) return route.continue();
        reached();
        await held;
        return route.continue();
    });
    await page.evaluate(() => { void import('/scripts/mewmory/index.js').then(mewmory => mewmory.hideOverflowAutomatically()); });
    await saving;
    const from = prompts.length;
    const sentAt = Date.now();
    await send(page, 'Is the river far?');
    await page.waitForTimeout(1500);
    expect(prompts.length - from, 'the reply waits while automatic hiding saves the chat').toBe(0);
    expect(asks.filter(at => at >= sentAt), 'nothing is asked beside that save').toEqual([]);
    // By the time the save arrives the server has nothing to hide, so the chat is not reloaded under the reply.
    await configure(account, app, { autoHide: false });
    release();
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
    expect(prompts.slice(from).at(-1), 'the reply was written with the held messages').toContain(COMPASS);
    expect((await disk()).slice(-2).map(row => row.mes), 'each message was saved once').toEqual(['Is the river far?', 'Plain reply 1']);
    await page.unroute('**/api/chats/save');
    await page.unroute('**/api/mewmory/inspect');
    await levelWithoutPopup(page, disk);
    expect(hiddenCount(shown(await disk()))).toBe(0);
    expect(refused.filter(save => !save.offered), 'every refused save carried the server\'s write').toEqual([]);
});
