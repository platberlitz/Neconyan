/* global document, window, Element */
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

const modules = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

test.beforeEach(async ({ page }) => {
    await openQuietChatForSmoke(page, { realChatSaves: true });
});

test('unchanged binder and word badge reuse their rows across nine 500-passage draws', async ({ page }) => {
    const original = await page.evaluate(() => {
        const context = window.SillyTavern.getContext();
        return { chatId: context.getCurrentChatId(), avatar: context.characters[context.characterId].avatar };
    });
    try {
        await measureBinderDraws(page);
    } finally {
        await page.evaluate(async ({ chatId, avatar }) => {
            const getContext = () => window.SillyTavern.getContext();
            if (getContext().getCurrentChatId() !== chatId) await getContext().openCharacterChat(chatId, { avatar });
            if (getContext().getCurrentChatId() !== chatId) throw new Error('The original chat did not reopen.');
        }, original);
    }
});

async function measureBinderDraws(page) {
    await page.evaluate(async () => {
        const { initLocales } = await import('/scripts/i18n.js');
        const { saveLanguagePreference } = await import('/scripts/page-locale.js');
        saveLanguagePreference('ja-jp');
        await initLocales();
        const context = window.SillyTavern.getContext();
        const character = context.characters[context.characterId];
        const name = 'Binder stress ' + crypto.randomUUID();
        const fields = { avatar_url: character.avatar, file_name: name };
        const post = async (action, body) => {
            const response = await fetch('/api/chats/' + action, {
                method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ ...fields, ...body }),
            });
            if (!response.ok) throw new Error(`Binder chat ${action} failed with HTTP ${response.status}`);
            return response;
        };
        const probe = await post('get', { allow_create: true });
        const { account, vacancy, source } = JSON.parse(probe.headers.get('X-Neconyan-Roleplay'));
        if (source || !Number.isSafeInteger(vacancy) || vacancy < 0) throw new Error('Expected a vacant Binder chat name.');
        const story = { enabled: true, outline: Array.from({ length: 50 }, (_, index) => ({
            id: 'heading-' + index, kind: 'chapter', anchor: index * 10, title: 'Chapter ' + index,
        })), beats: [] };
        const passages = Array.from({ length: 500 }, (_, index) => ({
            name: character.name, is_user: false, send_date: Date.now(), mewmory_id: crypto.randomUUID(),
            mes: `Passage ${index} in the manuscript.`, extra: {},
        }));
        passages[0].mes += ' 赤い狐が森を走る。';
        await post('save', { roleplay: { account, vacancy, operationKey: crypto.randomUUID() },
            chat: [{ user_name: context.name1, character_name: character.name, chat_metadata: { story_mode: story } }, ...passages] });
        await context.openCharacterChat(name, { avatar: character.avatar });
        const opened = window.SillyTavern.getContext();
        if (opened.getCurrentChatId() !== name || opened.chat.length !== passages.length) throw new Error('The saved Binder stress chat did not open.');
    });
    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
    const sample = await page.evaluate(async base => {
        const { renderAll } = await import(base + 'manuscript.js');
        const { refreshBar } = await import(base + 'ui.js');
        const { buildManuscript, countWords } = await import(base + 'core.js');
        const { initLocales, getCurrentLocale } = await import('/scripts/i18n.js');
        const { saveLanguagePreference } = await import('/scripts/page-locale.js');
        // Story activation renders the last page. Mount the first heading's host for this range-count check.
        if (!document.querySelector('#chat .mes[mesid="0"]')) {
            const first = document.createElement('div');
            first.className = 'mes';
            first.setAttribute('mesid', '0');
            document.querySelector('#chat').prepend(first);
        }
        renderAll();
        refreshBar();
        const badge = document.querySelector('#sbstory-words');
        const rows = [...document.querySelectorAll('[data-sbstory-entry-row]')];
        const context = window.SillyTavern.getContext();
        const originalCreate = document.createElement;
        const replace = Element.prototype.replaceChildren;
        const segment = Intl.Segmenter.prototype.segment;
        const trim = String.prototype.trim;
        const lastPassage = context.chat.at(-1).mes;
        let lastPassageTrims = 0;
        let referenceTrims = 0;
        let elements = 0;
        let replacements = 0;
        let segments = 0;
        let measuringBadge = false;
        try {
            document.createElement = function (...args) { elements++; return originalCreate.apply(this, args); };
            Element.prototype.replaceChildren = function (...args) { if (this === badge) replacements++; return replace.apply(this, args); };
            Intl.Segmenter.prototype.segment = function (...args) { if (measuringBadge) segments++; return segment.apply(this, args); };
            // The full builder trims the last passage before appending it. Calibrate on the real builder.
            String.prototype.trim = function () {
                if (measuringBadge && this.valueOf() === lastPassage) lastPassageTrims++;
                return trim.call(this);
            };
            measuringBadge = true;
            buildManuscript(context.chat);
            referenceTrims = lastPassageTrims;
            lastPassageTrims = 0;
            measuringBadge = false;
            for (let i = 0; i < 9; i++) {
                renderAll();
                measuringBadge = true;
                refreshBar();
                measuringBadge = false;
            }
        } finally {
            document.createElement = originalCreate;
            Element.prototype.replaceChildren = replace;
            Intl.Segmenter.prototype.segment = segment;
            String.prototype.trim = trim;
        }
        const stable = rows.every(row => row.isConnected);
        const drawn = rows[0].querySelector('.sbstory-entry-count').textContent;
        context.chat[0].mes += ' Extra words.';
        context.chat[1].is_system = true;
        renderAll();
        refreshBar();
        const changed = document.querySelector('[data-sbstory-entry-row] .sbstory-entry-count').textContent;
        const number = node => Number(node.textContent.replace(/[^0-9]/g, ''));
        const counts = (id, end) => {
            const row = document.querySelector(`[data-sbstory-entry-row="${id}"]`);
            const heading = document.querySelector(`#chat .mes[mesid="0"] > [data-sbstory-entry="${id}"]`);
            const locale = getCurrentLocale();
            if (!row) throw new Error(`Missing ${id} binder row in ${locale}`);
            if (!heading) throw new Error(`Missing ${id} inline heading at passage 0 in ${locale}`);
            return { locale, expected: countWords(buildManuscript(context.chat), locale), displayed: number(badge.querySelector('.sbstory-words-num')),
                chapter: countWords(buildManuscript(context.chat.slice(0, end)), locale),
                row: number(row.querySelector('.sbstory-entry-count')), heading: number(heading.querySelector('.sbstory-heading-count')),
                rowTitle: row.querySelector('.sbstory-entry-title').textContent, headingTitle: heading.querySelector('.sbstory-heading-title').textContent };
        };
        const edited = counts('heading-0', 10);
        saveLanguagePreference('en');
        await initLocales();
        renderAll();
        refreshBar();
        const switched = counts('heading-0', 10);
        const story = context.chatMetadata.story_mode;
        story.outline = [{ id: 'merged', kind: 'chapter', anchor: 0, title: 'Merged chapter' }, ...story.outline.slice(2)];
        renderAll();
        refreshBar();
        const merged = counts('merged', 20);
        const remaining = document.querySelectorAll('[data-sbstory-entry-row]').length;
        const stale = document.querySelectorAll('[data-sbstory-entry-row="heading-0"],[data-sbstory-entry-row="heading-1"],[data-sbstory-entry="heading-0"],[data-sbstory-entry="heading-1"]').length;
        const beatText = 'Reveal the missing manuscript.';
        story.beats = [{ id: 'test-beat', anchor: 499, text: beatText, status: 'pending' }];
        renderAll();
        const beatRow = document.querySelector('.sbstory-beat-row[data-sbstory-index="499"]');
        const beat = document.querySelector('#chat .mes[mesid="499"] > [data-sbstory-beat="test-beat"]');
        if (!beatRow || !beat) throw new Error(`Missing test-beat at passage 499: binder row=${Boolean(beatRow)}, inline beat=${Boolean(beat)}`);
        const beatSummary = beatRow.querySelector('.sbstory-beat-summary').textContent;
        const observer = new window.MutationObserver(() => {});
        observer.observe(beatRow.parentElement, { childList: true, subtree: true });
        observer.observe(beat.parentElement, { childList: true, subtree: true });
        let beatElements = 0;
        let beatMutations;
        try {
            document.createElement = function (...args) { beatElements++; return originalCreate.apply(this, args); };
            for (let i = 0; i < 9; i++) renderAll();
            beatMutations = observer.takeRecords().length;
        } finally {
            document.createElement = originalCreate;
            observer.disconnect();
        }
        return { size: rows.length, elements, replacements, segments, referenceTrims, lastPassageTrims, stable, changed: drawn !== changed,
            edited, switched, merged, remaining, stale, beatSummary, beatElements, beatMutations, beatNodesRetained: beatRow.isConnected && beat.isConnected };
    }, modules);
    console.log('Story Studio nine draws', sample);
    expect(sample).toMatchObject({ size: 50, elements: 0, replacements: 0, segments: 0, lastPassageTrims: 0,
        stable: true, changed: true, remaining: 49, stale: 0 });
    expect(sample.referenceTrims).toBeGreaterThan(0);
    expect(sample.edited.locale).toBe('ja-jp');
    expect(sample.switched.locale).toBe('en');
    expect(sample.switched.displayed).toBeLessThan(sample.edited.displayed);
    expect(sample.switched.chapter).toBeLessThan(sample.edited.chapter);
    expect(sample.merged.displayed).toBe(sample.switched.displayed);
    expect(sample.merged.chapter).toBeGreaterThan(sample.switched.chapter);
    for (const state of [sample.edited, sample.switched, sample.merged]) {
        expect(state.displayed).toBe(state.expected);
        expect(state.row).toBe(state.chapter);
        expect(state.heading).toBe(state.chapter);
    }
    expect(sample.merged).toMatchObject({ rowTitle: 'Merged chapter', headingTitle: 'Merged chapter' });
    expect(sample).toMatchObject({ beatSummary: 'Reveal the missing manuscript.', beatElements: 0, beatMutations: 0, beatNodesRetained: true });
}

test('a guarded branch refuses a changed account at the host filename lookup', async ({ page }) => {
    const seen = [];
    const writes = [];
    page.on('response', response => {
        if (response.url().endsWith('/api/characters/chats') && response.request().postDataJSON()?.simple) {
            seen.push([response.request().headers()['x-neconyan-account'], response.status()]);
        }
    });
    await page.route(/\/api\/(chats\/(save|patch)|story-studio\/state\/clone)$/, route => {
        writes.push(route.request().url());
        return route.fulfill({ status: 409, json: { error: 'unexpected write' } });
    });
    const result = await page.evaluate(async base => {
        const { createTimelineBranch } = await import(base + 'timelines.js');
        const original = window.SillyTavern.getContext;
        const context = original();
        const owner = context.getCurrentUserHandle() + '-stale';
        const before = JSON.stringify(context.chat);
        window.SillyTavern.getContext = () => ({ ...original(), getCurrentUserHandle: () => owner,
            chatMetadata: { story_mode: { timeline: { id: 'already-saved' } } } });
        try {
            const name = await createTimelineBranch(0);
            return { owner, name, unchanged: before === JSON.stringify(context.chat) };
        } finally {
            window.SillyTavern.getContext = original;
        }
    }, modules);
    expect(result).toMatchObject({ name: null, unchanged: true });
    expect(seen).toEqual([[result.owner, 409]]);
    expect(writes).toEqual([]);
});

for (const group of [false, true]) test(`first branch read, restore and renamed timeline family in a ${group ? 'group' : 'character'} chat`, async ({ page }) => {
    let rejectedCleanup = false;
    await page.route('**/api/story-studio/state/save', route => {
        const archive = route.request().postDataJSON().patch?.archive;
        if (!rejectedCleanup && archive?.length === 1 && archive[0].id === 'sibling') {
            rejectedCleanup = true;
            return route.fulfill({ status: 409, json: {} });
        }
        return route.continue();
    });
    page.on('console', message => { if (message.type() === 'error') console.log('timeline browser', message.text()); });
    page.on('response', response => { if (response.status() >= 400 && response.url().includes('/api/chats/')) console.log('timeline HTTP', response.status(), response.url()); });
    const result = await page.evaluate(async ({ base, group }) => {
        const host = await import('/script.js');
        const groups = await import('/scripts/group-chats.js');
        const timelines = await import(base + 'timelines.js');
        const client = await import(base + 'state-contract.js');
        const archive = await import(base + 'archive.js');
        const getContext = () => window.SillyTavern.getContext();
        const avatar = getContext().characters[getContext().characterId].avatar;
        const root = 'Studio family ' + crypto.randomUUID();
        const names = [root, 'Child ' + root, 'Sibling ' + root, 'Leaf ' + root];
        const post = async (url, body) => {
            const response = await fetch(url, { method: 'POST', headers: getContext().getRequestHeaders(), body: JSON.stringify(body) });
            if (!response.ok) throw new Error(url + ' ' + response.status);
            return response;
        };
        const route = group ? '/api/chats/group/' : '/api/chats/';
        for (const [index, name] of names.entries()) {
            const fields = group ? { id: name } : { avatar_url: avatar, file_name: name };
            const empty = await post(route + 'get', { ...fields, allow_create: true });
            const { account, vacancy } = JSON.parse(empty.headers.get('X-Neconyan-Roleplay'));
            const parent = index === 3 ? names[1] : root;
            const metadata = index ? { main_chat: parent, story_mode: { counts: { words: 7, passages: 1 } } } : {};
            await post(route + 'save', { ...fields, roleplay: { account, vacancy, operationKey: crypto.randomUUID() },
                chat: [{ user_name: 'User', character_name: 'Writer', chat_metadata: metadata }, { name: 'Writer', mes: 'A new chapter.', is_user: false, extra: {} }] });
        }
        let groupId;
        if (group) {
            const created = await (await post('/api/groups/create', { name: root, members: [avatar], chat_id: root, chats: names })).json();
            groupId = created.id;
            await groups.getGroups();
            await groups.openGroupById(groupId);
        }
        const open = name => group ? groups.openGroupChat(groupId, name) : host.openCharacterChat(name);
        await open(root);
        const source = client.captureSource(getContext());
        const state = await client.fetchStudioState({ source });
        const entry = archive.makeArchiveEntry([{ mes: 'Previously archived.', extra: {} }], 0, { id: 'kept' });
        const sibling = archive.makeArchiveEntry([{ mes: 'Another archived passage.' }], 0, { id: 'sibling' });
        await client.saveStudioState({ archive: [entry, sibling], librarian: { contradictions: [{ id: 'c1', mesId: 0 }] },
            characterChats: { version: 1, activeId: 'thread', threads: [{ id: 'thread', messages: [{ role: 'user', text: 'Hello', knownThroughMesId: 0 },
                { role: 'character', text: 'A future scene.', knownThroughMesId: 3 }] }] } },
        { source, expectedRevisions: state.revisions });
        const branchName = await timelines.createTimelineBranch(0, 'First branch');
        if (!branchName) throw new Error('Branch creation failed');
        const first = await client.fetchStudioState({ source: client.captureSource(getContext()) });
        const firstHistory = first.characterChats.threads[0].messages.map(item => item.text);
        const partial = await archive.restoreArchivedPassage('kept', 'end');
        await open(root);
        await open(branchName);
        const afterFailure = await client.fetchStudioState({ source: client.captureSource(getContext()) });
        const reopened = getContext().chat.find(message => message.extra?.storyStudioArchiveId === 'kept');
        const initialized = [reopened?.swipe_id, reopened?.swipes, reopened?.swipe_info?.[0]?.extra?.storyStudioArchiveId];
        const restored = await archive.restoreArchivedPassage('kept', 'end');
        if (restored < 0) throw new Error('Restore retry failed: ' + JSON.stringify(reopened) + ' ' + document.querySelector('#toast-container')?.textContent);
        await open(branchName);
        const saved = getContext().chat.filter(message => message.extra?.storyStudioArchiveId === 'kept').map(message => message.mes);
        // Re-import the same archive ID after an editor has changed the restored passage.
        const branch = client.captureSource(getContext());
        const afterRestore = await client.fetchStudioState({ source: branch });
        await client.saveStudioState({ archive: [entry, sibling] }, { source: branch, expectedRevisions: afterRestore.revisions });
        getContext().chat[restored].mes = 'The edited manuscript.';
        if (await getContext().saveChat({ throwOnError: true }) !== true) throw new Error('Edited copy was not saved');
        await open(branchName);
        const conflict = await archive.restoreArchivedPassage('kept');
        const retained = (await client.fetchStudioState({ source: client.captureSource(getContext()) })).archive.map(item => item.text);
        const edited = getContext().chat.filter(message => message.extra?.storyStudioArchiveId === 'kept').map(message => message.mes);
        await open(root);
        const renamed = 'New ' + root;
        const renamedChild = 'Harbour ' + crypto.randomUUID();
        const renameRoot = await timelines.renameTimeline(root, renamed);
        if (!renameRoot) throw new Error('Root rename failed: ' + getContext().getCurrentChatId() + ' ' + document.querySelector('#toast-container')?.textContent);
        await open(renamed);
        const renameChild = await timelines.renameTimeline(names[1], renamedChild);
        if (!renameChild) throw new Error('Child rename failed: ' + getContext().getCurrentChatId() + ' ' + document.querySelector('#toast-container')?.textContent);
        await open(renamed);
        const family = (await timelines.listTimelines()).map(item => [item.id, item.parentId, item.depth, item.words]);
        let info = null;
        if (group) {
            const plain = await (await post(route + 'info', { id: names[3] })).json();
            const detailed = await (await post(route + 'info', { id: names[3], metadata: true })).json();
            info = [Boolean(plain.chat_metadata), Boolean(detailed.chat_metadata?.story_mode?.timeline?.parentId)];
        }
        return { first: [first.archive[0]?.id, first.librarian.contradictions[0]?.id, first.characterChats.activeId],
            firstHistory, partial, afterFailure: afterFailure.archive, initialized, restored, saved, afterCleanup: afterRestore.archive,
            sibling: first.archive.find(item => item.id === 'sibling'), conflict, retained, edited, family, renamed, renamedChild, names, branchName, info };
    }, { base: modules, group });
    expect(result.first).toEqual(['kept', 'c1', 'thread']);
    expect(result.firstHistory).toEqual(['Hello']);
    expect(rejectedCleanup).toBe(true);
    expect(result.partial).toBe(-1);
    expect(result.afterFailure.map(item => item.id)).toEqual(['kept', 'sibling']);
    expect(result.initialized).toEqual([0, ['Previously archived.'], 'kept']);
    expect(result.restored).toBe(1);
    expect(result.saved).toEqual(['Previously archived.']);
    expect(result.afterCleanup).toEqual([result.sibling]);
    expect(result.conflict).toBe(-1);
    expect(result.retained).toEqual(['Previously archived.', 'Another archived passage.']);
    expect(result.edited).toEqual(['The edited manuscript.']);
    expect(result.family).toContainEqual([result.names[3], result.renamedChild, 2, 7]);
    expect(result.family).toContainEqual([result.names[2], result.renamed, 1, 7]);
    expect(result.family.map(item => item[0])).toContain(result.branchName);
    if (group) expect(result.info).toEqual([false, true]);
});
