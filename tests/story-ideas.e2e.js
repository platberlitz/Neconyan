/** Ideas: jotting, asking, choosing and using them. Nothing here may touch the story until Use this idea. */
/* global document, window */
import fs from 'node:fs';

import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castField, openCardStory, openCast } from './story-cast-helpers.js';
import {
    add, backToStories, consentQuestion, expectStoryOpen, FIRST, idle, openPage, openStart, openStory, passages, reload,
    startBlank, tabTo, withoutModel,
} from './story-standalone-helpers.js';

const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const OPEN = 'SENTINEL-OPEN';
const CHOSEN = 'SENTINEL-CHOSEN';
const DISCARDED = 'SENTINEL-DISCARDED';
const noModel = (phone) => ({ phone, seedConversation: false, configureSettings: withoutModel });
const withModel = (phone) => ({ phone, activeConnection: true, seedConversation: false });
const reply = (content) => ({ choices: [{ message: { content } }] });
const FUTURES = JSON.stringify([
    { title: 'The keeper is in the lamp', text: 'He has been living behind the glass.' },
    { title: 'Someone put it out', text: 'The wick was cut from the inside.' },
    { title: 'It was never lit', text: 'Every story about it was a kindness.' },
]);

const control = (page, name) => page.locator(`[data-sbstory-idea-control="${name}"]`);
const ideaRow = (page, text) => page.locator('.sbstory-ideas [data-sbstory-idea]', { hasText: text }).first();
const press = (row, name) => row.locator(`[data-sbstory-idea-control^="${name}-"]`).first().click();
const status = (page) => page.locator('.sbstory-ideas-status');
const sent = (app) => JSON.stringify(app.provider.calls.at(-1).body);

async function blankStory(app, options, { empty = false } = {}) {
    const account = await app.account(options);
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    if (!empty) await add(page, FIRST);
    return page;
}

async function openIdeas(page) {
    if (!await page.locator('#sbstory-tab-ideas').isVisible()) await page.locator('#sbstory-inspector-toggle').click();
    await page.locator('#sbstory-tab-ideas').click();
    await expect(control(page, 'jot-any')).toBeVisible();
}

async function closeInspector(page) {
    const close = page.locator('#sbstory-inspector-toggle');
    if (await page.locator('#sbstory-tab-ideas').isVisible()) await close.click();
    await expect(page.locator('#sbstory-tab-ideas')).toBeHidden();
}

const comeBack = async (page) => {
    await reload(page);
    await expectStoryOpen(page).catch(async () => { await openStart(page); await openStory(page, 'The Lamplighter'); });
};

async function jot(page, text, topic = 'any') {
    await control(page, `jot-${topic}`).fill(text);
    await control(page, `jot-save-${topic}`).click();
    await expect(status(page)).toHaveText('Kept in Open.');
    await expect(control(page, `jot-${topic}`)).toHaveValue('');
}

const showList = (page, list) => control(page, `list-${list}`).click();

/** One idea on each list, each with words that are easy to find in a request. */
async function fillLists(page) {
    await jot(page, `${OPEN}-title\n${OPEN}-text`);
    await jot(page, `${CHOSEN}-title\n${CHOSEN}-text`);
    await press(ideaRow(page, CHOSEN), 'choose');
    await expect(status(page)).toHaveText('It\'s in Chosen.');
    await jot(page, `${DISCARDED}-title\n${DISCARDED}-text`);
    await press(ideaRow(page, DISCARDED), 'discard');
    await expect(status(page)).toHaveText('It\'s in Discarded, in case you want it back.');
}

async function confirm(page, answer = 'ok') {
    const popup = page.locator('dialog.popup[open]').last();
    await expect(popup).toBeVisible();
    const text = await popup.innerText();
    await popup.locator(answer === 'ok' ? '.popup-button-ok' : '.popup-button-cancel').click();
    return text;
}

/** Opens the Directions tray from the menu and asks for cards. */
async function openDirections(page) {
    await page.locator('#sbstory-more-button').click();
    await page.locator('#sbstory-studio-menu button', { hasText: 'Clarify & Brief' }).click();
    await page.locator('#sbstory-prewrite-tray [aria-controls="sbstory-prewrite-directions"]').click();
    await page.locator('.sbstory-directions-suggest').click();
}

/** Presses Ask, agrees to the first request of a story, and waits for the reply to be dealt with. */
async function go(app, page) {
    const before = app.provider.calls.length;
    await control(page, 'go').click();
    await expect.poll(async () => {
        const agree = consentQuestion(page).locator('.popup-button-ok');
        if (await agree.isVisible()) await agree.click();
        return app.provider.calls.length;
    }).toBe(before + 1);
    await idle(page);
}

/** Everything an idea must leave alone until it is used: the passages, the story's metadata and the Direction box. */
const storyNow = (page) => page.evaluate(async (src) => {
    const context = window.SillyTavern.getContext();
    const { getDirectionText } = await import(`${src}/ui.js`);
    return JSON.stringify({ chat: context.chat, metadata: context.chatMetadata, prompts: context.extensionPrompts, direction: getDirectionText() });
}, SRC);

/** What Continue asks the model for right now. The passage it writes is undone again. */
async function continuation(app, page) {
    const before = app.provider.calls.length;
    const written = await passages(page);
    await page.locator('#sbstory-continue').click();
    await expect.poll(async () => {
        const agree = consentQuestion(page).locator('.popup-button-ok');
        if (await agree.isVisible()) await agree.click();
        return app.provider.calls.length;
    }).toBe(before + 1);
    await idle(page);
    await expect.poll(() => passages(page)).not.toEqual(written);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    await page.locator('#sbstory-undo').click();
    await expect.poll(() => passages(page)).toEqual(written);
    await expect(page.locator('#sbstory-save')).toHaveText('Saved');
    // The bundled preset draws two random letters for new names on every request. Only those are blanked.
    return JSON.parse(JSON.stringify(app.provider.calls[before].body).replace(/(their name may start with: )[A-Z]( and\/or )[A-Z]\./gu, '$1?$2?.'));
}

const savedIdeas = (page) => page.evaluate(async (src) => {
    const { captureSource, fetchStudioState } = await import(`${src}/state-contract.js`);
    const state = await fetchStudioState({ source: captureSource(window.SillyTavern.getContext()) });
    return state.ideas.items;
}, SRC);

for (const phone of [false, true]) {
    test(`${phone ? 'phone' : 'desktop'}: with no model, ideas can be jotted, chosen, discarded, restored and used`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, noModel(phone));
        await openIdeas(page);
        await expect(page.locator('.sbstory-ideas')).toContainText('Park your what-ifs here. Nothing on this tab touches the story until you put it there.');
        await expect(page.locator('.sbstory-ideas')).toContainText('Connect a model to get suggestions.');
        for (const name of ['ask-questions', 'ask-alternatives', 'ask-whatif']) await expect(control(page, name)).toBeDisabled();

        await jot(page, 'The keeper is alive\nHe never left the lamp room.');
        await jot(page, 'A flood takes the pier');
        const keeper = ideaRow(page, 'The keeper is alive');
        await press(keeper, 'choose');
        await showList(page, 'chosen');
        await expect(keeper).toBeVisible();
        await press(keeper, 'use');
        await press(keeper, 'way-beat');
        await expect(status(page)).toHaveText('It\'s a beat now. The next Continue follows it.');
        const beats = await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.story_mode.beats);
        expect(beats).toHaveLength(1);
        expect(beats[0]).toMatchObject({ status: 'pending', anchor: 0 });
        expect(beats[0].text).toContain('The keeper is alive');
        await expect.poll(async () => (await savedIdeas(page)).find((idea) => idea.text.startsWith('The keeper'))?.usedAs?.map((use) => use.way)).toEqual(['beat']);

        await showList(page, 'open');
        await press(ideaRow(page, 'A flood takes the pier'), 'discard');
        await expect(status(page)).toHaveText('It\'s in Discarded, in case you want it back.');
        await comeBack(page);
        await openIdeas(page);
        await showList(page, 'discarded');
        const flood = ideaRow(page, 'A flood takes the pier');
        await expect(flood).toBeVisible();
        await press(flood, 'restore');
        await expect(status(page)).toHaveText('It\'s back in Open.');
        await showList(page, 'open');
        await press(flood, 'discard');
        await showList(page, 'discarded');
        await press(flood, 'more');
        await press(flood, 'delete');
        expect(await confirm(page, 'cancel')).toContain('It can\'t be undone.');
        await expect(flood).toBeVisible();
        await press(flood, 'delete');
        await confirm(page);
        await expect(status(page)).toHaveText('Deleted for good.');
        await expect.poll(async () => (await savedIdeas(page)).map((idea) => idea.text)).toEqual(['The keeper is alive\nHe never left the lamp room.']);
        expect(app.provider.calls).toHaveLength(0);
    });

    test(`${phone ? 'phone' : 'desktop'}: an empty page offers Brainstorm first, and the foundations work with no passages`, async ({ app }) => {
        test.setTimeout(180_000);
        const page = await blankStory(app, withModel(phone), { empty: true });
        await expect(page.locator('#sbstory-empty-ideas')).toHaveText('Brainstorm first');
        await page.locator('#sbstory-empty-ideas').click();
        const topics = ['premise', 'genre', 'goals', 'conflict', 'arcs', 'endings'];
        for (const topic of topics) {
            await control(page, `topic-${topic}`).click();
            await jot(page, `SENTINEL-${topic}`, topic);
        }
        await expect.poll(async () => (await savedIdeas(page)).map((idea) => idea.topic).sort()).toEqual([...topics].sort());
        expect(app.provider.calls).toHaveLength(0);

        await control(page, 'topic-premise').click();
        app.provider.mode.reply = reply(JSON.stringify([{ question: 'Who lit the lamp before her?' }, { question: 'What does the dark want?' }, { question: 'Why three nights?' }]));
        await control(page, 'ask-foundation-questions-premise').click();
        await go(app, page);
        expect(sent(app)).toContain('SENTINEL-premise');
        expect(sent(app)).toContain('None of the story is written yet.');
        expect(sent(app)).not.toMatch(/SENTINEL-(genre|goals|conflict|arcs|endings)/);
        await expect(page.locator('.sbstory-ideas-answers')).toContainText('What does the dark want?');
        await control(page, 'answer-0').fill('Her father, until the storm.');
        await control(page, 'answers-save').click();
        await expect.poll(async () => (await savedIdeas(page)).filter((idea) => idea.kind === 'questions')).toMatchObject([{ topic: 'premise', text: expect.stringContaining('Her father, until the storm.') }]);

        await closeInspector(page);
        await add(page, FIRST);
        await expect(page.locator('#sbstory-empty-ideas')).toHaveCount(0);
    });
}

test('nothing on the Ideas tab changes the story or the next Continue until an idea is used', async ({ app }) => {
    test.setTimeout(240_000);
    const page = await blankStory(app, withModel(false));
    app.provider.mode.reply = reply('The stairs turned twice.');
    await continuation(app, page);
    const request = await continuation(app, page);
    const before = await storyNow(page);

    await openIdeas(page);
    await fillLists(page);
    await showList(page, 'discarded');
    await press(ideaRow(page, DISCARDED), 'restore');
    await control(page, 'foundations').click();
    await control(page, 'topic-goals').click();
    await jot(page, 'SENTINEL-goal', 'goals');
    app.provider.mode.reply = reply(FUTURES);
    await control(page, 'ask-alternatives').click();
    await go(app, page);
    await expect(ideaRow(page, 'Someone put it out')).toBeVisible();
    app.provider.mode.reply = reply('The pier would go first, and Mara with it.');
    await control(page, 'ask-whatif').click();
    await control(page, 'premise').fill('the sea came up the stairs');
    await go(app, page);
    await expect(ideaRow(page, 'the sea came up the stairs')).toBeVisible();
    const parent = ideaRow(page, 'Someone put it out');
    await press(parent, 'more');
    await parent.locator('[data-sbstory-idea-control^="ask-develop-"]').first().click();
    app.provider.mode.reply = reply('She finds the scissors under the stairs.');
    await go(app, page);
    expect(sent(app)).toContain('Someone put it out');
    await expect.poll(async () => (await savedIdeas(page)).filter((idea) => idea.kind === 'development')).toMatchObject([{ parentId: expect.stringMatching(/./) }]);

    expect(await storyNow(page)).toBe(before);
    app.provider.mode.reply = reply('The stairs turned twice.');
    expect(await continuation(app, page)).toEqual(request);
});

test('open and discarded ideas are sent only in the one request whose box is ticked', async ({ app }) => {
    test.setTimeout(240_000);
    const page = await blankStory(app, withModel(false));
    await openCast(page);
    await addInDetail(page, { name: 'Mara', role: 'Runs the night ferry', privateNotes: 'SENTINEL-PRIVATE' });
    await addInDetail(page, { name: 'Quillon', role: 'SENTINEL-OFF' }, 'off');
    await openIdeas(page);
    await fillLists(page);
    app.provider.mode.reply = reply(JSON.stringify([
        { title: `${DISCARDED}-title`, text: 'The same thing again.' },
        { title: 'A bell under the water', text: 'It rings when nobody rows.' },
        { title: 'The ferry leaves early', text: 'Nobody is steering it.' },
    ]));

    const settings = () => page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().extensionSettings));
    const kept = await settings();
    await control(page, 'ask-alternatives').click();
    for (const tick of ['includeOpen', 'includeDiscarded']) await expect(control(page, `tick-${tick}`)).not.toBeChecked();
    await expect(page.locator('.sbstory-ideas-sends-text')).toHaveText('Sends: recent story, 1 cast, 1 chosen idea.');
    await control(page, 'show').click();
    const shown = await page.locator('#sbstory-ideas-exact').textContent();
    await go(app, page);
    const body = app.provider.calls.at(-1).body;
    const words = body.messages.map((message) => message.content).join('\n\n');
    expect(words).toBe(shown);
    expect(words).toContain(`${CHOSEN}-text`);
    expect(words).toContain('Runs the night ferry');
    expect(JSON.stringify(body)).not.toMatch(/SENTINEL-(OPEN|DISCARDED|PRIVATE|OFF)|Quillon/);
    await expect(ideaRow(page, 'The same thing again.')).toContainText('Like one you discarded');
    await expect(ideaRow(page, 'A bell under the water')).not.toContainText('Like one you discarded');

    await control(page, 'ask-alternatives').click();
    await control(page, 'tick-includeOpen').check();
    await control(page, 'tick-includeDiscarded').check();
    await expect(page.locator('.sbstory-ideas-sends-text')).toContainText('the title of 1 discarded idea');
    await go(app, page);
    expect(sent(app)).toContain(`${OPEN}-text`);
    expect(sent(app)).toContain(`${DISCARDED}-title`);
    expect(sent(app)).not.toContain(`${DISCARDED}-text`);
    expect(sent(app)).not.toMatch(/SENTINEL-(PRIVATE|OFF)|Quillon/);

    await control(page, 'ask-alternatives').click();
    for (const tick of ['includeOpen', 'includeDiscarded']) await expect(control(page, `tick-${tick}`)).not.toBeChecked();
    await go(app, page);
    expect(sent(app)).not.toMatch(/SENTINEL-(OPEN|DISCARDED)/);
    expect(await settings()).toBe(kept);
});

test('Set as the next direction fills the Direction box, and Add to story rules shows its text first', async ({ app }) => {
    test.setTimeout(240_000);
    const page = await blankStory(app, withModel(false));
    app.provider.mode.reply = reply('The stairs turned twice.');
    await continuation(app, page);
    const plain = await continuation(app, page);
    await openIdeas(page);
    await jot(page, 'SENTINEL-RULE\nNobody says his name.');
    const idea = ideaRow(page, 'SENTINEL-RULE');
    await press(idea, 'choose');
    await showList(page, 'chosen');
    await press(idea, 'use');
    const before = await storyNow(page);
    await press(idea, 'way-rules');
    await expect(idea).toContainText('Nobody says his name.');
    expect(await storyNow(page)).toBe(before);
    await press(idea, 'rules-cancel');
    expect(await storyNow(page)).toBe(before);
    expect(await continuation(app, page)).toEqual(plain);

    await press(idea, 'way-rules');
    await press(idea, 'rules-add');
    await expect(status(page)).toContainText('It\'s in this story\'s rules.');
    const rules = await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.story_mode.storyRules);
    expect(rules).toBe('SENTINEL-RULE\nNobody says his name.');
    expect(JSON.stringify(await continuation(app, page))).toContain('Nobody says his name.');
    expect(await page.evaluate(() => JSON.stringify(window.SillyTavern.getContext().extensionSettings))).not.toContain('SENTINEL-RULE');

    const changed = JSON.parse(await storyNow(page));
    await press(idea, 'use');
    await press(idea, 'way-direction');
    const after = JSON.parse(await storyNow(page));
    expect(after.direction).toContain('Nobody says his name.');
    expect({ chat: after.chat, metadata: after.metadata }).toEqual({ chat: changed.chat, metadata: changed.metadata });

    // Another story never hears about these rules.
    await backToStories(page);
    await startBlank(page, 'Another story');
    await add(page, 'Rain on the slates.');
    expect(JSON.stringify(await continuation(app, page))).not.toContain('SENTINEL-RULE');
});

test('an idea being typed and an open cast page both come back after a reload, in this story only', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openIdeas(page);
    await control(page, 'jot-any').fill('The keeper is still up there');
    await page.locator('#sbstory-tab-codex').click();
    await page.locator('.sbstory-codex-part-cast').click();
    await page.locator('.sbstory-cast-new').click();
    await castField(page, 'name').fill('Mara');
    await expect.poll(() => page.evaluate(async (src) => {
        const [{ draftStore }, { scopeOf }] = await Promise.all([import(`${src}/drafts.js`), import(`${src}/unsaved.js`)]);
        const scope = scopeOf(window.SillyTavern.getContext());
        return JSON.stringify([await draftStore().get(scope, 'ideas'), await draftStore().get(scope, 'cast')]);
    }, SRC)).toMatch(/still up there.*Mara/);
    await comeBack(page);
    await openIdeas(page);
    await expect(control(page, 'jot-any')).toHaveValue('The keeper is still up there');
    await expect(status(page)).toContainText('What you typed is back.');
    await page.locator('#sbstory-tab-codex').click();
    await page.locator('.sbstory-codex-part-cast').click();
    await expect(castField(page, 'name')).toHaveValue('Mara');
    expect(await savedIdeas(page)).toEqual([]);

    await backToStories(page);
    await startBlank(page, 'Another story');
    await openIdeas(page);
    await expect(control(page, 'jot-any')).toHaveValue('');
});

test('two tabs never overwrite each other\'s ideas, and the words stay in the box', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openIdeas(page);
    await jot(page, 'Kept by this tab');
    await page.evaluate(async (src) => {
        const { captureSource, fetchStudioState, saveStudioState } = await import(`${src}/state-contract.js`);
        const options = { source: captureSource(window.SillyTavern.getContext()) };
        const state = await fetchStudioState(options);
        const items = [{ ...state.ideas.items[0], id: 'i_other', text: 'Kept by the other tab' }, ...state.ideas.items];
        await saveStudioState({ ideas: { version: 1, items } }, { ...options, expectedRevisions: state.revisions });
    }, SRC);
    await control(page, 'jot-any').fill('Typed too late');
    await control(page, 'jot-save-any').click();
    await expect(page.locator('.sbstory-ideas')).toContainText('This story changed on another device.');
    await expect(control(page, 'jot-any')).toHaveValue('Typed too late');
    expect((await savedIdeas(page)).map((idea) => idea.text)).toEqual(['Kept by the other tab', 'Kept by this tab']);
    await control(page, 'reload').click();
    await expect(ideaRow(page, 'Kept by the other tab')).toBeVisible();
    await control(page, 'jot-save-any').click();
    await expect.poll(async () => (await savedIdeas(page)).map((idea) => idea.text)).toEqual(['Typed too late', 'Kept by the other tab', 'Kept by this tab']);
});

test('ideas survive Duplicate, and the copy has ideas of its own', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openIdeas(page);
    await jot(page, 'The keeper is alive');
    await backToStories(page);
    const row = page.locator('.sbstory-start-item', { has: page.locator('.sbstory-start-story-title').getByText('The Lamplighter', { exact: true }) });
    const duplicate = row.getByRole('button', { name: /Duplicate/ });
    if (!await duplicate.isVisible()) await row.locator('.sbstory-start-more').click();
    await duplicate.click();
    await expect(page.locator('.sbstory-start-story-title').getByText('The Lamplighter copy', { exact: true })).toBeVisible();
    await openStory(page, 'The Lamplighter copy');
    await openIdeas(page);
    await expect(ideaRow(page, 'The keeper is alive')).toBeVisible();
    await jot(page, 'Only in the copy');
    await backToStories(page);
    await openStory(page, 'The Lamplighter');
    await openIdeas(page);
    await expect(ideaRow(page, 'The keeper is alive')).toBeVisible();
    await expect(page.locator('.sbstory-ideas')).not.toContainText('Only in the copy');
});

test('a card story keeps ideas too, and one can go to the Workshop', async ({ app }) => {
    test.setTimeout(180_000);
    const account = await app.account(noModel(false));
    const page = await openPage(account);
    await openCardStory(page);
    await openIdeas(page);
    await jot(page, 'The keeper is alive');
    const idea = ideaRow(page, 'The keeper is alive');
    await press(idea, 'more');
    await press(idea, 'use');
    await press(idea, 'way-workshop');
    await expect(page.locator('#sbstory-inspector-workshop textarea').first()).toHaveValue(/> The keeper is alive/);
    expect(app.provider.calls).toHaveLength(0);
});

test('a shared Story Bundle holds chosen ideas only, unless the box is ticked', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openIdeas(page);
    await fillLists(page);
    const dialog = page.locator('#sbstory-export-dialog');
    const tick = dialog.locator('input[name="sbstory-export-private"]');
    const save = async (prepare) => {
        await page.evaluate(async (src) => { void (await import(`${src}/export.js`)).openExportDialog(); }, SRC);
        await dialog.locator('[data-sbstory-option="bundle"]').click();
        await prepare();
        const download = page.waitForEvent('download');
        await dialog.locator('.sbstory-export-primary').click();
        const text = fs.readFileSync(await (await download).path(), 'utf8');
        if (await dialog.isVisible()) await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        return text;
    };
    const shared = await save(async () => {
        await expect(dialog).toContainText('Ideas you haven\'t chosen are left out of this file.');
        await expect(tick).not.toBeChecked();
    });
    expect(shared).toContain(`${CHOSEN}-text`);
    expect(shared).not.toMatch(/SENTINEL-(OPEN|DISCARDED)/);
    const full = await save(() => tick.check());
    for (const words of [OPEN, CHOSEN, DISCARDED]) expect(full).toContain(`${words}-text`);
});

test('a direction card can be kept as an idea', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, withModel(false));
    const before = await storyNow(page);
    app.provider.mode.reply = reply(JSON.stringify([
        { title: 'Up the stairs', instruction: 'She climbs without a light.', pacing: 'slow' },
        { title: 'Down to the pier', instruction: 'The ferry is already moving.', pacing: 'fast' },
        { title: 'Stay put', instruction: 'She waits for the keeper to speak.', pacing: 'steady' },
    ]));
    await openDirections(page);
    await consentQuestion(page).locator('.popup-button-ok').click();
    const card = page.locator('.sbstory-direction-card', { hasText: 'Up the stairs' });
    await card.locator('.sbstory-direction-keep').click();
    await expect(card.locator('.sbstory-direction-keep')).toBeDisabled();
    await openIdeas(page);
    await expect(ideaRow(page, 'Up the stairs')).toContainText('She climbs without a light.');
    expect(await savedIdeas(page)).toHaveLength(1);
    const after = JSON.parse(await storyNow(page));
    expect({ chat: after.chat, direction: after.direction }).toEqual((({ chat, direction }) => ({ chat, direction }))(JSON.parse(before)));
});

test('every Ideas control is at least 44px tall and wide on a phone', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, withModel(true));
    await openIdeas(page);
    await fillLists(page);
    const small = () => page.locator('.sbstory-ideas').evaluate((host) => [...host.querySelectorAll('button, input:not([type="checkbox"]), textarea, label:has(input[type="checkbox"])')]
        .filter((node) => node.getClientRects().length)
        .map((node) => ({ name: node.dataset.sbstoryIdeaControl ?? node.textContent.trim(), box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.height < 43.5 || box.width < 43.5 || box.right > window.innerWidth + 0.5)
        .map(({ name, box }) => `${name} ${Math.round(box.width)}x${Math.round(box.height)}`));
    expect(await small()).toEqual([]);
    await control(page, 'foundations').click();
    await control(page, 'topic-premise').click();
    await control(page, 'ask-foundation-options-premise').click();
    expect(await small()).toEqual([]);
    const open = ideaRow(page, OPEN);
    await showList(page, 'open');
    await press(open, 'more');
    await press(open, 'use');
    await press(open, 'way-rules');
    expect(await small()).toEqual([]);
    await press(open, 'rules-cancel');
    await press(open, 'edit');
    expect(await small()).toEqual([]);
});

test('Ideas work from the keyboard and focus stays with the idea', async ({ app }) => {
    test.setTimeout(180_000);
    const page = await blankStory(app, noModel(false));
    await openIdeas(page);
    await control(page, 'jot-any').focus();
    await page.keyboard.type('The keeper is alive');
    await tabTo(page, control(page, 'jot-save-any'));
    await page.keyboard.press('Enter');
    const idea = ideaRow(page, 'The keeper is alive');
    await expect(idea).toBeVisible();
    await tabTo(page, idea.locator('[data-sbstory-idea-control^="more-"]'));
    await page.keyboard.press('Enter');
    await expect(idea.locator('[data-sbstory-idea-control^="more-"]')).toBeFocused();
    await tabTo(page, idea.locator('[data-sbstory-idea-control^="edit-"]').first());
    await page.keyboard.press('Enter');
    await expect(control(page, 'edit-text')).toBeFocused();
    await page.keyboard.type('!');
    await tabTo(page, control(page, 'edit-save'));
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await savedIdeas(page)).map((saved) => saved.text)).toEqual([expect.stringContaining('!')]);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});
