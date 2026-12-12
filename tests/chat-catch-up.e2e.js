/* global document, window */
/* eslint playwright/expect-expect: ["warn", { "assertFunctionNames": ["savedTogether", "expectClash"] }] */
// A chat that Neconyan's own server wrote to while the page was open: the reader's next save carries both changes
// instead of stopping at the integrity popup. Whatever cannot be carried for certain still stops there, with the file as it was.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { acknowledgeActiveSettings, test } from './neconyan-conversation-durable-fixture.js';

test.setTimeout(240000);

// A memory reader that finds Nayuta's compass but forgets to cite it: Mewmory holds that passage for review.
function extract(input) {
    const scene = (input.sources ?? []).filter(source => source.type === 'chat');
    if (input.mode === 'targeted_repair' || !scene.some(source => source.text.includes('Nayuta is the surveyor.'))) return { records: [], commitmentDecisions: [], interviews: [], activeNpcIds: [] };
    return { records: [{ id: 'entity:nayuta', entityId: 'npc:nayuta', kind: 'entity', isCharacter: true, name: 'Nayuta', claims: [
        { field: 'name', value: 'Nayuta', quote: 'Nayuta is the surveyor.' }, { field: 'text', value: 'Nayuta is the surveyor.', quote: 'Nayuta is the surveyor.' },
        { field: 'appearance', value: 'Nayuta wears the brass survey compass.' }] }], activeNpcIds: ['npc:nayuta'], interviews: [] };
}

async function openGroup(page, account) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'Kit is a cheerful mechanic.', first_mes: 'Hello from Kit.' } });
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group probe', allow_create: true } });
    const group = await account.post('/api/groups/create', { name: 'Catch-up scene', members: [account.avatar, await created.text()],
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

async function open(app, location, { group = false, without = [] } = {}) {
    let release;
    let reached;
    const held = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { reached = resolve; });
    let replies = 0;
    let hold = false;
    let refuse = false;
    app.provider.mode.reply = async body => {
        const answer = (content, reason = 'stop') => ({ choices: [{ message: { role: 'assistant', content }, finish_reason: reason }] });
        if (body.model === 'extractor') return answer(JSON.stringify(extract(JSON.parse(body.messages.at(-1).content))));
        if (hold) { reached(); await held; }
        return refuse ? answer('', 'content_filter') : answer(`Plain reply ${++replies}`);
    };
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.power_user.reply_generation_location = location;
        saved.oai_settings = { ...saved.oai_settings, stream_openai: false };
        saved.extension_settings.disabledExtensions.push(...without);
    } });
    const page = await account.open({ workspace: false });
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
    return { page, account, chat, disk, file, release, waiting, holdReplies: () => { hold = true; }, refuseReplies: () => { refuse = true; } };
}

const popup = page => page.getByText('Chat integrity check failed').first();
/** Waits for an action, unless the popup stops it. */
const unlessPopup = (page, action) => Promise.race([action, popup(page).waitFor({ state: 'visible', timeout: 60000 })
    .then(() => { throw new Error('The integrity popup appeared.'); }, () => action)]);
const savedText = async (page, disk, line) => await popup(page).isVisible() ? 'The integrity popup appeared.' : (await disk())[line].mes;
const live = page => page.evaluate(() => window.SillyTavern.getContext().chat.map(message => [message.mes, message.is_system === true]));
const shown = rows => rows.slice(1).map(message => [message.mes, message.is_system === true]);
const rendered = page => page.evaluate(() => [...document.querySelectorAll('#chat .mes')].map(row => [Number(row.getAttribute('mesid')), row.getAttribute('is_system')]));

async function say(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
}

// The code behind Scratchpad's Apply button, without a model to write the proposal.
const applyNote = (page, value) => page.evaluate(async value => {
    const { prepareChange } = await import('/scripts/scratchpad/changes.js');
    const { currentSource } = await import('/scripts/scratchpad/context.js');
    const plan = await prepareChange({ type: 'authors-note', action: 'replace', value }, currentSource(), { authorsNoteShared: true });
    await plan.commit(value);
}, value);

/** Mewmory's own background update holds a passage for review, which shows the two messages it had hidden. */
async function mewmoryUnhides(page, account, app, chat, disk, { group = false } = {}) {
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();
        const row = (mes, isUser, hidden) => ({ name: isUser ? 'User' : 'Durable Nova', is_user: isUser, is_system: hidden, mes, send_date: new Date().toISOString(), extra: hidden ? { mewmoryKeepHidden: true } : {} });
        context.chat.push(row('Nayuta is the surveyor.', false, true), row('Nayuta wears the brass survey compass.', false, true),
            row('Where are we going?', true, false), row('Down to the river.', false, false));
        await context.saveChat();
        await context.reloadCurrentChat();
    });
    expect((await disk()).filter(row => row.is_system)).toHaveLength(2);
    const locator = group ? { chat, group } : { avatar: account.avatar, chat, group };
    const { config } = await account.post('/api/mewmory/config/get');
    for (const role of Object.values(config.roles)) Object.assign(role, { enabled: false, profileId: '', endpoint: '', model: '', modelOverride: '', tokenizer: 'cl100k_base' });
    Object.assign(config, { autoUpdate: true, writerTokenizer: 'cl100k_base' });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: app.provider.url, model: 'extractor', allowedData: ['chat', 'character', 'lore', 'memory', 'file'] });
    await account.post('/api/mewmory/config/save', { config });
    const view = await account.post('/api/mewmory/inspect', { locator });
    await account.post('/api/mewmory/enabled', { locator, revision: view.revision, enabled: true });
    await expect.poll(async () => (await disk()).filter(row => row.is_system).length, { timeout: 90000 }).toBe(0);
    expect((await live(page)).filter(([, hidden]) => hidden), 'the page has not heard about it').toHaveLength(2);
}

/** No popup, and what the page holds is what the file holds, now and after a little while. */
async function savedTogether(page, disk) {
    await expect.poll(async () => JSON.stringify(await live(page)) === JSON.stringify(shown(await disk())), { timeout: 20000 }).toBe(true);
    await page.waitForTimeout(2500);
    await expect(popup(page)).toBeHidden();
    expect(await live(page)).toEqual(shown(await disk()));
    const rows = shown(await disk());
    for (const [index, hidden] of await rendered(page)) expect(hidden, `message ${index} on screen`).toBe(String(rows[index][1]));
    expect((await rendered(page)).at(-1)[0], 'the last message is on screen').toBe(rows.length - 1);
}

async function expectClash(page, file, act) {
    const before = await fs.readFile(file, 'utf8');
    await act();
    await expect(popup(page)).toBeVisible({ timeout: 15000 });
    expect(await fs.readFile(file, 'utf8')).toBe(before);
}

for (const location of ['browser', 'server']) {
    test(`an Author's Note is saved after Mewmory showed messages again: ${location} replies`, async ({ app }) => {
        const { page, account, chat, disk } = await open(app, location);
        await mewmoryUnhides(page, account, app, chat, disk);
        await unlessPopup(page, applyNote(page, 'Keep it rainy.'));
        await savedTogether(page, disk);
        expect((await disk())[0].chat_metadata.note_prompt).toBe('Keep it rainy.');
        expect((await disk()).filter(row => row.is_system)).toHaveLength(0);
    });

    test(`Regenerate replaces the reply once after Mewmory showed messages again: ${location} replies`, async ({ app }) => {
        const { page, account, chat, disk } = await open(app, location);
        await mewmoryUnhides(page, account, app, chat, disk);
        const count = (await disk()).length;
        await unlessPopup(page, page.evaluate(async () => { const { Generate } = await import('/script.js'); await Generate('regenerate'); }));
        await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
        await savedTogether(page, disk);
        const rows = await disk();
        expect(rows).toHaveLength(count);
        expect(rows.filter(row => row.mes === 'Plain reply 1')).toHaveLength(1);
        expect(rows.filter(row => row.is_system)).toHaveLength(0);
    });
}

async function heldReply(app) {
    const chat = await open(app, 'server');
    await say(chat.page, 'Hello there.');
    await expect.poll(async () => (await chat.disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
    await chat.page.waitForFunction(() => document.body.dataset.generating === undefined, null, { timeout: 60000 });
    await chat.page.waitForTimeout(1500);
    chat.holdReplies();
    await say(chat.page, 'And then?');
    await chat.waiting;
    return chat;
}

test('an Author\'s Note is saved before the page has read back a reply the server saved', async ({ app }) => {
    const { page, disk, release } = await heldReply(app);
    let letGo;
    const gate = new Promise(resolve => { letGo = resolve; });
    await page.route(/workflow\/receipt/, async route => { await gate; await route.continue(); });
    release();
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 30000 }).toBe('Plain reply 2');
    await unlessPopup(page, applyNote(page, 'Keep it rainy.'));
    letGo();
    await savedTogether(page, disk);
    const rows = await disk();
    expect(rows[0].chat_metadata.note_prompt).toBe('Keep it rainy.');
    expect(rows.filter(row => row.mes === 'Plain reply 2')).toHaveLength(1);
});

test('an edit confirmed after the server saved a reply keeps both', async ({ app }) => {
    const { page, disk, release } = await heldReply(app);
    await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit').click());
    await page.locator('#curEditTextarea').fill('Hello there, edited.');
    release();
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 30000 }).toBe('Plain reply 2');
    await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit_done').click());
    await expect.poll(() => savedText(page, disk, 2), { timeout: 20000 }).toBe('Hello there, edited.');
    await savedTogether(page, disk);
    expect((await disk()).filter(row => row.mes === 'Plain reply 2')).toHaveLength(1);
});

test('a group keeps a member\'s reply and an edit confirmed after the server saved it', async ({ app }) => {
    const { page, disk, release, waiting, holdReplies } = await open(app, 'server', { group: true });
    const start = (await disk()).length;
    holdReplies();
    await say(page, 'Hello, both of you.');
    await waiting;
    const sent = await page.evaluate(() => window.SillyTavern.getContext().chat.findIndex(message => message.mes === 'Hello, both of you.'));
    await page.evaluate(index => document.querySelector(`#chat .mes[mesid="${index}"] .mes_edit`).click(), sent);
    await page.locator('#curEditTextarea').fill('Hello, the two of you.');
    release();
    await expect.poll(async () => (await disk()).length, { timeout: 30000 }).toBeGreaterThan(start + 1);
    await page.evaluate(index => document.querySelector(`#chat .mes[mesid="${index}"] .mes_edit_done`).click(), sent);
    await expect.poll(() => savedText(page, disk, sent + 1), { timeout: 20000 }).toBe('Hello, the two of you.');
    await page.waitForFunction(() => document.body.dataset.generating === undefined, null, { timeout: 60000 });
    await savedTogether(page, disk);
    const replies = (await disk()).slice(1).map(row => row.mes).filter(mes => mes.startsWith('Plain reply'));
    expect(replies.length).toBeGreaterThan(0);
    expect(new Set(replies).size).toBe(replies.length);
});

test('the first reply of a chat brings the chat variables the server wrote with it', async ({ app }) => {
    const { page, disk, release, waiting, holdReplies } = await open(app, 'server');
    holdReplies();
    await say(page, 'Hello there.');
    await waiting;
    await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit').click());
    await page.locator('#curEditTextarea').fill('Hello there, edited.');
    release();
    await expect.poll(async () => (await disk()).at(-1).mes, { timeout: 60000 }).toBe('Plain reply 1');
    const { variables } = (await disk())[0].chat_metadata;
    expect(variables, 'this reply wrote chat variables').toBeTruthy();
    await page.evaluate(() => document.querySelector('#chat .mes[mesid="1"] .mes_edit_done').click());
    await expect.poll(() => savedText(page, disk, 2), { timeout: 20000 }).toBe('Hello there, edited.');
    await savedTogether(page, disk);
    expect((await disk())[0].chat_metadata.variables).toEqual(variables);
    expect(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables)).toEqual(variables);
});

/**
 * Two pages on one chat that ends with `last`. The server writes the replies `other` asks for; `page` writes its own,
 * and has not heard of anything `other` did.
 */
async function twoPages(app, last) {
    // Enhanced macros count replies, and each page saves its own count before it asks for one.
    const chat = await open(app, 'server', { without: ['third-party/MacroEnhanced'] });
    const { page, account } = chat;
    await page.evaluate(async last => {
        const context = window.SillyTavern.getContext();
        const row = (mes, isUser) => ({ name: isUser ? 'User' : 'Durable Nova', is_user: isUser, is_system: false, mes, send_date: new Date().toISOString(), extra: {} });
        context.chat.push(row('Where are we going?', true));
        if (last) context.chat.push(row(last, false));
        await context.saveChat();
        await context.reloadCurrentChat();
    }, last);
    await acknowledgeActiveSettings(page);
    // A later settings save by this page would leave the other one's settings out of date.
    await page.route('**/api/settings/save', route => route.abort());
    const other = await account.open({ workspace: false });
    await openCharacter(other, account);
    await acknowledgeActiveSettings(other);
    await page.evaluate(async () => {
        const { power_user: settings } = await import('/scripts/power-user.js');
        settings.reply_generation_location = 'browser';
    });
    const before = JSON.stringify(await live(page));
    const ask = async (type, mes) => {
        await other.evaluate(async type => { const { Generate } = await import('/script.js'); await Generate(type); }, type);
        await expect.poll(async () => (await chat.disk()).at(-1).mes, { timeout: 60000 }).toBe(mes);
        expect(JSON.stringify(await live(page)), 'the page has not heard about it').toBe(before);
    };
    return { ...chat, other, ask };
}

test('a reply the server wrote for another page is kept, and that page\'s own save still stops at the popup', async ({ app }) => {
    const { page, other, ask, disk, file } = await twoPages(app);
    await ask('normal', 'Plain reply 1');
    await unlessPopup(page, applyNote(page, 'Keep it rainy.'));
    await savedTogether(page, disk);
    expect((await disk())[0].chat_metadata.note_prompt).toBe('Keep it rainy.');
    expect((await disk()).filter(row => row.mes === 'Plain reply 1')).toHaveLength(1);
    await other.evaluate(async () => { await window.SillyTavern.getContext().reloadCurrentChat(); });
    await applyNote(other, 'The other page wrote this.');
    expect((await disk())[0].chat_metadata.note_prompt).toBe('The other page wrote this.');
    await expectClash(page, file, () => { void applyNote(page, 'This page wrote that.').catch(() => {}); });
});

test('a note typed while the redraw of a caught-up reply reads the chat is kept whole', async ({ app }) => {
    const { page, ask, disk } = await twoPages(app);
    await ask('normal', 'Plain reply 1');
    const note = 'Keep it rainy. Nobody has an umbrella, and the ferry is late.';
    const [start, rest] = [note.slice(0, 15), note.slice(15)];
    await page.evaluate(() => import('/scripts/authors-note.js').then(module => module.openAuthorsNotePanel('chat')));
    const input = page.locator('#extension_floating_prompt');
    await expect(input).toBeVisible();
    // The redraw's read is held until the rest of the note has been typed.
    let reached;
    let letGo;
    const arrived = new Promise(resolve => { reached = resolve; });
    const gate = new Promise(resolve => { letGo = resolve; });
    let held = false;
    await page.route(/\/api\/chats\/get$/, async route => {
        if (held) return route.continue();
        held = true;
        reached();
        await gate;
        await route.continue();
    });
    await input.focus();
    await input.pressSequentially(start, { delay: 40 });
    // The note is saved a second later and catches up with the reply; only then does the page read the chat back.
    await unlessPopup(page, arrived);
    await input.focus();
    await input.press('End');
    await input.pressSequentially(rest, { delay: 40 });
    letGo();
    await expect(input).toHaveValue(note);
    await expect.poll(async () => (await disk())[0].chat_metadata.note_prompt, { timeout: 30000 }).toBe(note);
    await savedTogether(page, disk);
    await expect(input).toHaveValue(note);
    expect(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.note_prompt)).toBe(note);
    expect((await disk())[0].chat_metadata.note_prompt).toBe(note);
    expect((await disk()).filter(row => row.mes === 'Plain reply 1')).toHaveLength(1);
    expect((await live(page)).filter(([mes]) => mes === 'Plain reply 1')).toHaveLength(1);
});

test('a last message the server rewrote stops at the popup', async ({ app }) => {
    const { page, ask, file } = await twoPages(app, 'Down to the river.');
    await ask('regenerate', 'Plain reply 1');
    await expectClash(page, file, () => { void applyNote(page, 'Keep it rainy.').catch(() => {}); });
});

// A reply this page writes itself puts its own copy of the last message back when nothing comes of it.
for (const type of ['swipe', 'continue']) {
    test(`a ${type} the provider refuses does not drop a message the server added before it`, async ({ app }) => {
        const { page, ask, disk, file, waiting, holdReplies, refuseReplies, release } = await twoPages(app, 'Down to the river.');
        await ask('normal', 'Plain reply 1');
        const before = await fs.readFile(file, 'utf8');
        holdReplies();
        refuseReplies();
        await page.evaluate(async type => {
            const core = await import('/script.js');
            window.SillyTavern.getContext().chatMetadata.note_prompt = 'Not saved yet.';
            if (type === 'swipe') void core.swipe(null, 'right');
            else void core.Generate('continue').catch(() => {});
        }, type);
        const outcome = await Promise.race([waiting.then(() => 'asked'), popup(page).waitFor({ state: 'visible', timeout: 60000 }).then(() => 'popup')]);
        release();
        await page.waitForTimeout(4000);
        expect((await disk()).map(row => row.mes), 'the server\'s message is still saved').toContain('Plain reply 1');
        expect(outcome).toBe('popup');
        expect(await fs.readFile(file, 'utf8')).toBe(before);
    });
}

test('Undo does not hide a message again that Mewmory showed', async ({ app }) => {
    const { page, account, chat, disk, file } = await open(app, 'browser');
    await mewmoryUnhides(page, account, app, chat, disk);
    const before = await fs.readFile(file, 'utf8');
    await page.evaluate(async () => {
        const { deleteMessage } = await import('/script.js');
        const index = window.SillyTavern.getContext().chat.findIndex(message => message.mes === 'Nayuta is the surveyor.');
        void deleteMessage(index, undefined, false, { offerUndo: true });
    });
    const undo = page.getByRole('button', { name: 'Undo' }).first();
    const saved = async () => (await disk()).some(row => row.mes === 'Nayuta is the surveyor.');
    let outcome = null;
    await expect.poll(async () => outcome = await popup(page).isVisible() ? 'popup' : await saved() ? null : 'deleted', { timeout: 60000 }).not.toBeNull();
    if (outcome === 'deleted') {
        await undo.click();
        await expect.poll(saved, { timeout: 20000 }).toBe(true);
    }
    expect((await disk()).filter(row => row.is_system).map(row => row.mes), 'nothing is hidden again').toEqual([]);
    expect(outcome).toBe('popup');
    expect(await fs.readFile(file, 'utf8')).toBe(before);
});

// Guided Regenerate copies the whole chat before it asks, and puts the copy back when no reply comes.
test('a Guided Regenerate the provider refuses does not hide messages again that Mewmory showed', async ({ app }) => {
    const { page, account, chat, disk, file, refuseReplies } = await open(app, 'browser', { group: true });
    await mewmoryUnhides(page, account, app, chat, disk, { group: true });
    const before = await fs.readFile(file, 'utf8');
    refuseReplies();
    await page.locator('#send_textarea').fill('Make it rainier.');
    await page.evaluate(async () => {
        const { guidedRegenerate } = await import('/scripts/extensions/guided-generations/scripts/guidedCorrection.js');
        void guidedRegenerate().finally(() => { window.guidedEnded = true; });
    });
    let outcome = null;
    await expect.poll(async () => outcome = await popup(page).isVisible() ? 'popup' : await page.evaluate(() => window.guidedEnded) ? 'put back' : null, { timeout: 60000 }).not.toBeNull();
    expect((await disk()).filter(row => row.is_system).map(row => row.mes), 'nothing is hidden again').toEqual([]);
    expect(outcome).toBe('popup');
    expect(await fs.readFile(file, 'utf8')).toBe(before);
});
