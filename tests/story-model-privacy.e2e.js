/** What each story model call sends, captured at the provider: never Private notes, never anyone Off. */
import { expect } from '@playwright/test';

import { test } from './neconyan-conversation-durable-fixture.js';
import { addInDetail, castField, castPage, castRow, openCardStory, openCast, savedCast, savedEntries } from './story-cast-helpers.js';
import { add, consentQuestion, FIRST, idle, openPage, openStart, passages, startBlank } from './story-standalone-helpers.js';

const SRC = '/scripts/extensions/third-party/Neconyan-Story-Mode/src';
const MEMORY = '/scripts/mewmory/index.js';
const NOTE = 'SENTINEL-PRIVATE-NOTE';
const SECRET = 'SENTINEL-SECRET';
const UNMENTIONED = 'SENTINEL-UNMENTIONED';
const OFF = 'SENTINEL-OFF';
const FIELDS = ['role', 'looks', 'personality', 'wants', 'voice', 'relationships', 'secret', 'privateNotes'];

const people = [
    [{ name: 'Mara', aliases: 'the ferrywoman', role: 'Runs the night ferry', secret: SECRET, privateNotes: NOTE }, 'mentioned'],
    [{ name: 'Bram', role: UNMENTIONED, privateNotes: NOTE }, 'mentioned'],
    [{ name: 'Quillon', aliases: `${OFF}-alias`, ...Object.fromEntries(FIELDS.map((id) => [id, `${OFF}-${id}`])) }, 'off'],
];

const reply = (content) => ({ choices: [{ message: { content } }] });

async function fillCast(page) {
    await openCast(page);
    for (const [values, presence] of people) await addInDetail(page, values, presence);
}

/** Runs one action and returns the bodies of the requests that reached the provider because of it. */
async function sentBy(app, page, name, action) {
    const before = app.provider.calls.length;
    await action();
    await expect.poll(async () => {
        const agree = consentQuestion(page).locator('.popup-button-ok');
        if (await agree.isVisible()) await agree.click();
        return app.provider.calls.length;
    }, { message: `${name} reached the model`, timeout: 60_000 }).toBeGreaterThan(before);
    await expect.poll(() => page.evaluate(async (src) => (await import(`${src}/api.js`)).isBusy(), SRC), { timeout: 60_000 }).toBe(false);
    return app.provider.calls.slice(before).map((call) => JSON.stringify(call.body)).join('\n');
}

function expectPrivate(name, sent) {
    expect(sent, `${name}: Private notes`).not.toContain(NOTE);
    expect(sent, `${name}: someone Off`).not.toContain(OFF);
    expect(sent, `${name}: the name of someone Off`).not.toContain('Quillon');
}

/** Every story action that asks a model for something, called the way its button calls it. A reply that
    can't be read is fine here: what matters is what was sent. */
const ACTIONS = {
    'Clarify': async (src) => (await import(`${src}/prewriter.js`)).askClarifyingQuestions({ direction: 'Go on' }),
    'Brief': async (src) => (await import(`${src}/prewriter.js`)).draftBrief({ direction: 'Go on' }),
    'Write from brief': async (src) => (await import(`${src}/prewriter.js`)).writeFromBrief({ brief: 'She lights the lamp.' }),
    'Directions': async (src) => (await import(`${src}/directions.js`)).suggestDirections({ count: 3 }),
    'Fill in for me': async (src) => {
        const { readCast } = await import(`${src}/cast.js`);
        const person = readCast().people.find((item) => item.name === 'Mara');
        return (await import(`${src}/cast-help.js`)).draftFields(person, { id: person.id });
    },
    'Ideas: questions': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('questions', describeIdeasRequest('questions', options), {});
    },
    'Ideas: alternatives': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('alternatives', describeIdeasRequest('alternatives', options), {});
    },
    'Ideas: whatif': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('whatif', describeIdeasRequest('whatif', options), {});
    },
    'Ideas: develop': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('develop', describeIdeasRequest('develop', options), {});
    },
    'Ideas: foundation-questions': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('foundation-questions', describeIdeasRequest('foundation-questions', options), {});
    },
    'Ideas: foundation-options': async (src) => {
        const { askForIdeas, describeIdeasRequest } = await import(`${src}/ideas-help.js`);
        const { loadIdeas } = await import(`${src}/ideas.js`);
        const ideas = await loadIdeas();
        const options = { ideas, idea: ideas.items[0] ?? { id: 'i_0', title: 'The keeper', text: 'He never left.' }, premise: 'the sea came up', topic: 'premise', includeOpen: true, includeDiscarded: true };
        return askForIdeas('foundation-options', describeIdeasRequest('foundation-options', options), {});
    },
    'Suggest someone new': async (src) => (await import(`${src}/cast-help.js`)).suggestPeople(),
    'Rewrite': async (src) => (await import(`${src}/api.js`)).runTransform({
        kind: 'rewrite', instruction: 'Shorter.', value: 'The lamp had been out for three nights.', start: 0, end: 12,
    }),
    'Story Wizard': async (src) => {
        const wizard = await import(`${src}/wizard.js`);
        const state = wizard.setFieldValue(wizard.emptyWizardState(), 'characters', [
            { name: 'Mara', description: 'Runs the night ferry' },
            { name: 'Quillon', description: 'SENTINEL-OFF-draft' },
        ]);
        return wizard.requestField('characters', state, {});
    },
};

async function runAction(page, name) {
    await page.evaluate(async ({ source, src }) => {
        const action = new Function(`return (${source})`)();
        await action(src).catch((error) => console.warn('[story-model-privacy]', error?.message));
    }, { source: ACTIONS[name].toString(), src: SRC });
}

async function sweep(app, page) {
    const sent = {};
    const press = (selector) => () => page.locator(selector).click();
    sent.Continue = await sentBy(app, page, 'Continue', press('#sbstory-continue'));
    await idle(page);
    sent.Retry = await sentBy(app, page, 'Retry', () => page.evaluate(async (src) => {
        await (await import(`${src}/api.js`)).retry();
    }, SRC));
    for (const name of Object.keys(ACTIONS)) sent[name] = await sentBy(app, page, name, () => runAction(page, name));
    for (const [name, body] of Object.entries(sent)) expectPrivate(name, body);
    for (const name of ['Continue', 'Retry']) {
        expect(sent[name], `${name}: the person who was mentioned`).toContain('Runs the night ferry');
        expect(sent[name], `${name}: their secret`).toContain(SECRET);
        expect(sent[name], `${name}: someone nobody mentioned`).not.toContain(UNMENTIONED);
    }
    return sent;
}

async function expectHelpOff(page) {
    await castRow(page, 'Quillon').locator('.sbstory-cast-edit').click();
    await expect(page.locator('.sbstory-cast-fill')).toBeDisabled();
    await expect(page.locator('#sbstory-cast-fill-note')).toHaveText('Turn this person on to get help with them.');
    await expect(castField(page, 'privateNotes')).toHaveValue(`${OFF}-privateNotes`);
    await page.locator('.sbstory-cast-back').click();
    await expect(castPage(page)).toHaveCount(0);
}

test.setTimeout(300_000);

test('a blank story keeps Private notes and Off people out of every model call', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false });
    const { config } = await account.post('/api/mewmory/config/get');
    Object.assign(config, { autoUpdate: false, writerTokenizer: 'cl100k_base' });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: app.provider.url, model: 'extractor', profileId: '' });
    await account.post('/api/mewmory/config/save', { config });
    const page = await openPage(account);
    await openStart(page);
    await startBlank(page, 'The Lamplighter');
    await add(page, FIRST);

    const saves = [];
    page.on('request', (request) => {
        if (request.url().endsWith('/api/story-studio/manuscripts/save')) saves.push(request.postData() ?? '');
    });
    await fillCast(page);
    expect(saves.some((body) => body.includes(NOTE) && body.includes(`${OFF}-role`)), 'the save to their own server').toBe(true);
    expect(JSON.stringify(savedCast(app, 'blank'))).toContain(NOTE);
    expect(JSON.stringify(savedEntries(app)), 'the lorebook').not.toContain(NOTE);
    await expectHelpOff(page);

    // Turned down once, nothing is sent; agreed to, the story remembers it.
    app.provider.mode.reply = reply('She struck a match.');
    const calls = app.provider.calls.length;
    await page.locator('#sbstory-continue').click();
    await consentQuestion(page).locator('.popup-button-cancel').click();
    await expect(consentQuestion(page)).toHaveCount(0);
    expect(app.provider.calls).toHaveLength(calls);

    await sweep(app, page);

    // Mewmory reads the story and the enabled Cast entries, and nothing else.
    app.provider.mode.reply = null;
    const from = app.provider.calls.length;
    const exported = await page.evaluate(async (src) => {
        const { changeMewmory, mewmory, processMewmory, refreshMewmory, requestMewmory } = await import(src);
        await refreshMewmory();
        await changeMewmory('enabled', { enabled: true, revision: mewmory.view.revision });
        await processMewmory({ all: true });
        return JSON.stringify(await requestMewmory('export'));
    }, MEMORY);
    expectPrivate('Mewmory export', exported);
    const reads = () => app.provider.calls.slice(from).filter((call) => call.body.model === 'extractor').map((call) => JSON.stringify(call.body)).join('\n');
    await expect.poll(reads).toContain(FIRST);
    await expect.poll(() => page.evaluate(async (src) => {
        const { mewmory } = await import(src);
        return Boolean(mewmory.busy) || mewmory.view?.health?.processing?.status === 'running';
    }, MEMORY)).toBe(false);
    expect(reads(), 'the Cast entry').toContain('Runs the night ferry');
    expectPrivate('Mewmory', reads());
    const again = await page.evaluate(async (src) => JSON.stringify(await (await import(src)).requestMewmory('export')), MEMORY);
    expectPrivate('Mewmory export after reading', again);
});

test('a card story keeps them out too, with the Workshop, Character Chat and the Librarian', async ({ app }) => {
    const account = await app.account({ activeConnection: true, seedConversation: false });
    const page = await openPage(account);
    app.provider.mode.reply = reply('She struck a match.');
    await openCardStory(page);
    // Only a blank story shows its save state, so here the passage itself is what to wait for.
    await page.locator('#send_textarea').fill(FIRST);
    await page.locator('#sbstory-add').click();
    await expect.poll(async () => (await passages(page)).at(-1)).toBe(FIRST);
    await fillCast(page);
    expect(JSON.stringify(savedCast(app, 'card'))).toContain(NOTE);
    await expectHelpOff(page);
    await sweep(app, page);

    await page.locator('#sbstory-tab-workshop').click();
    await expect(page.locator('.sbstory-workshop-input')).toBeVisible();
    const workshop = await sentBy(app, page, 'Workshop', async () => {
        await page.locator('.sbstory-workshop-input').fill('Who is on the stairs?');
        await page.locator('.sbstory-workshop-input').press('Enter');
    });
    expectPrivate('Workshop', workshop);
    await expect(page.locator('.sbstory-workshop-composer .is-stop')).toHaveCount(0);

    await page.locator('.sbstory-workshop-view[data-view=character]').click();
    const pick = page.locator('.sbstory-charchat-character');
    await expect(pick).toBeVisible();
    const names = await pick.locator('option').allTextContents();
    expect(names).toContain('Mara');
    expect(names).not.toContain('Quillon');
    await pick.selectOption('Mara');
    const chat = await sentBy(app, page, 'Character Chat', async () => {
        await page.locator('.sbstory-charchat-input').fill('Why the stairs?');
        await page.locator('.sbstory-charchat-send').click();
    });
    expectPrivate('Character Chat', chat);
    expect(chat).toContain('Mara');

    await page.locator('#sbstory-tab-librarian').click();
    const librarian = await sentBy(app, page, 'Librarian', () => page.locator('.sbstory-librarian-run').click());
    expectPrivate('Librarian', librarian);
    expect(librarian).toContain('Mara');
});
