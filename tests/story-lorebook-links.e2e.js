/* global document */
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { openPage, openStart, openStory, withoutModel } from './story-standalone-helpers.js';

const BOOK = 'Harbour lore';
const TITLE = 'The Night Ferry';

test.setTimeout(240000);

/** Every blank story on disk: its title, the lorebook it links and its passages. */
function savedStories(app) {
    const root = path.join(app.dataRoot, 'default-user', 'story-studio', 'manuscripts');
    return fs.readdirSync(root).map(id => {
        const [header, ...passages] = fs.readFileSync(path.join(root, id, 'manuscript.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        return { title: header.manuscript.title, book: header.chat_metadata.world_info ?? null, passages: passages.map(passage => passage.mes) };
    }).sort((a, b) => a.title.localeCompare(b.title));
}

/** Makes a story that links a lorebook by hand, and a branch that shares it. */
const makeStories = (page, title, book) => page.evaluate(async ([name, lorebook]) => {
    const { getRequestHeaders } = await import('/script.js');
    const { getCurrentUserHandle } = await import('/scripts/user.js');
    const post = async (action, body) => {
        const response = await fetch(`/api/story-studio/manuscripts/${action}`, {
            method: 'POST', headers: { ...getRequestHeaders(), 'X-Neconyan-Account': getCurrentUserHandle() }, body: JSON.stringify(body),
        });
        const data = await response.json();
        if (!data.ok) throw new Error(data.error);
        return data.story;
    };
    const story = await post('create', { title: name });
    const [header] = story.chat;
    header.manuscript.revision = crypto.randomUUID();
    header.chat_metadata.world_info = lorebook;
    const passages = ['The ferry left at nine.', 'Coco counted the lamps.'].map(mes => ({ name: 'Narrator', is_user: false, is_system: false, send_date: 1, mes, extra: {} }));
    await post('save', { id: story.id, revision: story.revision, chat: [header, ...passages] });
    await post('branch', { id: story.id, mesId: 0, label: 'The ferry left' });
}, [title, book]);

const showBook = (page, name) => page.evaluate(async book => { await (await import('/scripts/world-info.js')).showWorldEditor(book); }, name);
const press = (page, id) => page.evaluate(name => { document.getElementById(name).click(); }, id);

test('a lorebook that goes to the Litterbox comes back linked to the blank stories that used it', async ({ app }) => {
    const account = await app.account({ seedConversation: false, configureSettings: withoutModel });
    const page = await openPage(account);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/litterbox-policy.js')).isLitterboxOn()), { timeout: 30000 }).toBe(true);
    await account.post('/api/worldinfo/edit', { name: BOOK, data: { entries: { 0: { uid: 0, key: ['harbour'], comment: 'Harbour', content: 'The harbour freezes in March.' } } } });
    await makeStories(page, TITLE, BOOK);
    const linked = book => [
        { title: TITLE, book, passages: ['The ferry left at nine.', 'Coco counted the lamps.'] },
        { title: `${TITLE} - branch`, book, passages: ['The ferry left at nine.'] },
    ];
    expect(savedStories(app)).toEqual(linked(BOOK));
    await openStart(page);
    await openStory(page, `${TITLE} - branch`);
    const openLink = () => page.evaluate(async () => (await import('/script.js')).chat_metadata.world_info ?? null);
    expect(await openLink()).toBe(BOOK);

    await showBook(page, BOOK);
    await press(page, 'world_popup_delete');
    await page.locator('dialog.popup[open]:has(.nn-litterbox-gone)').getByText('Move to Litterbox', { exact: true }).click();
    await expect.poll(() => savedStories(app), { timeout: 20000 }).toEqual(linked(null));
    expect(await openLink()).toBe(null);

    const undo = page.locator('#toast-container .toast', { hasText: 'moved to the Litterbox' }).getByRole('button', { name: 'Undo', includeHidden: true });
    await expect(undo).toHaveCount(1);
    await undo.evaluate(node => node.click());
    await expect.poll(() => savedStories(app), { timeout: 20000 }).toEqual(linked(BOOK));
    expect(await openLink()).toBe(BOOK);

    await showBook(page, BOOK);
    await press(page, 'world_popup_name_button');
    const dialog = page.locator('dialog.popup[open]').last();
    await dialog.getByRole('textbox').fill('Tide lore');
    await dialog.locator('.popup-button-ok').click();
    await expect.poll(() => savedStories(app), { timeout: 20000 }).toEqual(linked('Tide lore'));
    expect(await openLink()).toBe('Tide lore');
});
