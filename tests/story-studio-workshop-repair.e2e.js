/* global window, document, requestAnimationFrame */
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';

test.use({ serviceWorkers: 'block' });

async function openStory(page) {
    await openQuietChatForSmoke(page, { realChatSaves: true });
    await page.evaluate(async () => {
        await window.NeconyanShell.activateMode('roleplay');
        await (await import('/script.js')).doNewChat();
    });
    await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story')), { timeout: 30000 }).toBe(true);
}

async function openCharacters(page) {
    const inspector = page.locator('#sbstory-inspector-toggle');
    if (await inspector.getAttribute('aria-expanded') === 'false') await inspector.click();
    await page.locator('#sbstory-tab-workshop').click();
    await page.locator('.sbstory-workshop-view[data-view=character]').click();
    await expect(page.locator('.sbstory-charchat-character')).toBeVisible();
}

for (const width of [393, 1280]) {
    test.describe(`Workshop at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

        test('Character Chat keeps the selected thread and conversation after reopening and branching', async ({ page }) => {
            await openStory(page);
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext;
                window.SillyTavern.getContext = () => ({ ...context(), generateRaw: async () => 'The ferry leaves at dawn.' });
            });
            await openCharacters(page);
            const input = page.locator('.sbstory-charchat-input');
            await input.fill('When does the ferry leave?');
            await page.locator('.sbstory-charchat-send').click();
            const reply = page.locator('.sbstory-charchat-message.is-character');
            await expect(reply).toHaveText(/The ferry leaves at dawn\./);
            const thread = await page.locator('.sbstory-charchat-thread').inputValue();
            const original = await page.evaluate(async () => {
                const { captureSource, fetchStudioState } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
                const getContext = () => window.SillyTavern.getContext();
                if (await getContext().saveChat({ throwOnError: true }) !== true) throw new Error('Could not persist the original chat.');
                const source = captureSource(getContext());
                const disk = await fetchStudioState({ source, getContext });
                return { locator: source.locator, owner: source.handle, activeId: disk.characterChats.activeId };
            });
            expect(original.activeId).toBe(thread);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => !document.getElementById('preloader') && typeof window.SillyTavern?.getContext === 'function');
            const reopened = await page.evaluate(async ({ locator }) => {
                const getContext = () => window.SillyTavern.getContext();
                await window.NeconyanShell.activateMode('roleplay');
                if (!getContext().characters?.length) await getContext().getCharacters();
                const index = getContext().characters.findIndex(character => character.avatar === locator.characterAvatar);
                if (index < 0) throw new Error('Could not find the saved character.');
                await getContext().selectCharacterById(index, { switchMenu: false });
                await getContext().openCharacterChat(locator.chatId, { avatar: locator.characterAvatar });
                const { captureSource } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
                const source = captureSource(getContext());
                return { locator: source.locator, owner: source.handle };
            }, original);
            expect(reopened).toEqual({ locator: original.locator, owner: original.owner });
            await expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
            await openCharacters(page);
            await expect(page.locator('.sbstory-charchat-thread')).toHaveValue(thread);
            await expect(reply).toHaveText(/The ferry leaves at dawn\./);
            const requests = [];
            const endpoint = request => new URL(request.url()).pathname;
            const relevant = url => /^\/api\/(?:story-studio\/state\/(?:clone|get)|mewmory\/inspect|worldinfo\/get)$/.test(url);
            page.on('response', response => {
                const path = endpoint(response);
                if (relevant(path)) requests.push([path, response.status()]);
            });
            page.on('requestfailed', request => {
                const path = endpoint(request);
                if (relevant(path)) requests.push([path, 'failed']);
            });
            const branch = await page.evaluate(async () => {
                const { createTimelineBranch } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/timelines.js');
                return createTimelineBranch(0, 'Ferry crossing');
            });
            expect(branch).toBeTruthy();
            await openCharacters(page);
            try {
                await expect(page.locator('.sbstory-charchat-thread')).toHaveValue(thread);
            } catch (error) {
                const panel = await page.evaluate(branch => {
                    const context = window.SillyTavern.getContext();
                    return {
                        branchOpen: context.getCurrentChatId() === branch,
                        story: document.body.classList.contains('sbstory'),
                        view: document.querySelector('.sbstory-workshop')?.dataset.sbstoryView,
                        options: document.querySelectorAll('.sbstory-charchat-thread option').length,
                        status: document.querySelector('.sbstory-charchat-status')?.textContent,
                    };
                }, branch);
                throw new Error(error.message + '\n' + JSON.stringify({ panel, requests }));
            }
            await expect(reply).toHaveText(/The ferry leaves at dawn\./);
        });
    });
}

test('manual and automatic Librarian approvals create entries only in the selected book', async ({ page }) => {
    await openStory(page);
    const result = await page.evaluate(async () => {
        const { createLibrarian } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/librarian.js');
        const codex = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex.js');
        const worldInfo = await import('/scripts/world-info.js');
        const names = ['selected', 'other'].map(s => 'Workshop ' + s + ' ' + crypto.randomUUID());
        const [book, foreign] = names;
        for (const name of names) {
            if (!await worldInfo.createNewWorldInfo(name)) throw new Error('Test book creation failed');
            const data = await worldInfo.loadWorldInfo(name);
            const entry = worldInfo.createWorldInfoEntry(name, data);
            Object.assign(entry, { comment: 'Keep this', key: ['Keep this'], content: 'Original text' });
            if (!await worldInfo.saveWorldInfo(name, data, true)) throw new Error('Test book setup failed');
        }
        const ctx = window.SillyTavern.getContext();
        ctx.chatMetadata.world_info = book;
        let auto = false;
        let request = '';
        const librarian = createLibrarian({
            getContext: () => ({ ...ctx, generateRaw: async () => JSON.stringify({ suggestions: [
                { target: 'world-info', name: request, keywords: [request], content: 'Verified addition', world: foreign, uid: 0, previousContent: 'Original text' },
            ] }) }),
            getSettings: () => ({ librarianAutoApplyLore: auto }),
            getTargetBook: () => book, getLoreEntries: options => codex.getLoreEntries(options),
            getPassages: () => [{ mesId: 0, text: request }],
        });
        for (const mode of ['Manual', 'Automatic']) {
            auto = mode === 'Automatic';
            request = mode;
            await librarian.check();
            const item = librarian.state.suggestions.find(found => found.name === mode);
            if (!item || item.world || item.uid != null) throw new Error('Suggestion kept a foreign write target');
            if (!auto && !await librarian.applySuggestion(item.id)) throw new Error(librarian.error);
            if (librarian.state.suggestions.find(found => found.id === item.id)?.status !== 'applied') throw new Error(librarian.error || 'Suggestion never applied');
        }
        const read = async name => {
            const response = await fetch('/api/worldinfo/get', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name }) });
            if (!response.ok) throw new Error('Could not reopen book');
            return Object.values((await response.json()).entries).map(entry => [entry.comment, entry.content]);
        };
        return { selected: await read(book), foreign: await read(foreign) };
    });
    expect(result.selected).toEqual([['Keep this', 'Original text'], ['Manual', 'Verified addition'], ['Automatic', 'Verified addition']]);
    expect(result.foreign).toEqual([['Keep this', 'Original text']]);
});


test('a Librarian edit and bundle export preserve prior sidecar records', async ({ page }) => {
    await openStory(page);
    const result = await page.evaluate(async () => {
        const { captureSource, fetchStudioState, saveStudioState } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
        const { createLibrarian } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/librarian.js');
        const { collectStoryBundle } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js');
        const getContext = () => window.SillyTavern.getContext();
        const options = { source: captureSource(getContext()), getContext };
        const base = await fetchStudioState(options);
        const legacy = { rollingSummary: 'A legacy summary', lastAnalyzedRev: 'commit-3',
            activityLog: [{ note: 'First chapter' }], structuredState: { events: ['Arrived'], stateChanges: ['Dock closed'], openThreads: ['Missing key'] } };
        await saveStudioState({ librarian: { ...base.librarian, ...legacy, contradictions: [{ id: 'old', description: 'Review colour', status: 'open' }] } },
            { ...options, expectedRevisions: { librarian: base.revisions.librarian } });
        const librarian = createLibrarian({ getContext });
        await librarian.load();
        await librarian.setStatus('contradiction', 'old', 'fixed');
        const disk = (await fetchStudioState(options)).librarian;
        const bundled = (await collectStoryBundle()).librarian;
        return { legacy, disk, bundled };
    });
    for (const copy of [result.disk, result.bundled]) {
        expect(copy).toMatchObject(result.legacy);
        expect(copy.contradictions[0].status).toBe('fixed');
    }
});

test('Librarian bundle exports trim later and unlocated legacy records only on an earlier fork', async ({ page }) => {
    await openStory(page);
    const result = await page.evaluate(async () => {
        const { captureSource, fetchStudioState, saveStudioState } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
        const { createTimelineBranch } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/timelines.js');
        const { collectStoryBundle } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/export.js');
        const getContext = () => window.SillyTavern.getContext();
        const parent = getContext();
        const latest = parent.chat.length;
        if (!latest) throw new Error('Expected the opening passage.');
        parent.chat.push({ name: 'Writer', is_user: false, is_system: false, send_date: Date.now(), mes: 'The last passage.', extra: {} });
        if (await parent.saveChat({ throwOnError: true }) !== true) throw new Error('Could not save the final passage.');
        const source = captureSource(getContext());
        const base = await fetchStudioState({ source, getContext });
        const legacy = {
            lastAnalyzedMesId: latest, lastAnalyzedRev: 'future-revision', rollingSummary: 'future-summary',
            structuredState: {
                events: [{ mesId: 0, text: 'safe-event' }, { mesId: latest, text: 'future-event' }],
                stateChanges: ['opaque-change'], openThreads: [{ text: 'opaque-thread' }],
            },
            activityLog: [{ sourceMesIds: [0], note: 'safe-activity' }, { sourceMesIds: [0, latest], note: 'future-activity' }, { note: 'opaque-activity' }],
        };
        await saveStudioState({ librarian: { ...base.librarian, ...legacy } }, { source, getContext, expectedRevisions: base.revisions });
        const parentBefore = (await collectStoryBundle()).librarian;
        async function forkExport(cutoff, title) {
            const name = await createTimelineBranch(cutoff, title);
            if (!name || getContext().getCurrentChatId() !== name) throw new Error('The requested fork did not open.');
            return (await collectStoryBundle()).librarian;
        }
        const earlier = await forkExport(0, 'Early outline');
        await getContext().openCharacterChat(source.locator.chatId, { avatar: source.locator.characterAvatar });
        if (getContext().getCurrentChatId() !== source.locator.chatId) throw new Error('The parent did not reopen.');
        const parentAfter = (await collectStoryBundle()).librarian;
        const atLatest = await forkExport(latest, 'Complete outline');
        return { legacy, parentBefore, parentAfter, earlier, atLatest };
    });
    expect(result.parentBefore).toMatchObject(result.legacy);
    expect(result.parentAfter).toEqual(result.parentBefore);
    expect(result.atLatest).toEqual(result.parentBefore);
    expect(result.earlier.structuredState.events).toEqual([{ mesId: 0, text: 'safe-event' }]);
    expect(result.earlier.activityLog).toEqual([{ sourceMesIds: [0], note: 'safe-activity' }]);
    expect(JSON.stringify(result.earlier)).not.toMatch(/future-|opaque-/);
});

for (const outcome of ['complete', 'switch on success', 'switch on failure', 'switch on retry']) {
    test(`Writers' Room: room context reads and source binding on ${outcome}`, async ({ page }) => {
        await openStory(page);
        const origin = await page.evaluate(async () => {
            const ctx = window.SillyTavern.getContext();
            const original = ctx.getCurrentChatId();
            window.roomReads = 0;
            const { provideWorkshopHost } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/workshop-host.js');
            const { openInspectorTab } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/studio.js');
            provideWorkshopHost({ getCodexContext: () => {
                window.roomReads++;
                return window.SillyTavern.getContext().getCurrentChatId() === original ? 'First harbour.' : 'Private second harbour.';
            } });
            openInspectorTab('workshop');
            return original;
        });
        const sends = [];
        const notes = [];
        let sessionId = '';
        let release;
        const paused = new Promise(resolve => { release = resolve; });
        await page.route('**/api/scratchpad/bucket', async route => {
            const response = await route.fetch();
            const wire = await response.json();
            for (const session of wire.bucket?.sessions ?? []) {
                if (session.id === sessionId) session.messages = [...session.messages, ...notes];
            }
            await route.fulfill({ response, json: wire });
        });
        await page.route('**/api/scratchpad/preview/repair-room-*', route =>
            route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"state":"completed"}\n\n' }));
        await page.route('**/api/scratchpad/send', async route => {
            const index = sends.length;
            const body = route.request().postDataJSON();
            sends.push(body);
            sessionId = body.sessionId;
            if (outcome !== 'complete' && index === 0) await paused;
            if (outcome === 'switch on failure') return route.fulfill({ status: 400, json: { message: 'Fixture refusal' } });
            if (outcome === 'switch on retry') return route.fulfill({ status: 409, json: { code: 'active_settings_ack_required', message: 'Fixture connection changed' } });
            const job = { id: 'repair-room-' + index };
            const assistant = body.studioSpeaker.assistant;
            notes.push({ id: job.id, jobId: job.id, assistant, role: 'assistant', state: 'done', text: 'Fixture note ' + index });
            await route.fulfill({ status: 200, json: { job, bucket: { activeSessionId: sessionId,
                sessions: [{ id: sessionId, name: 'Workshop: Writers\' Room', assistant, settings: {}, messages: notes }] } } });
        });
        await page.locator('.sbstory-workshop-persona').last().click();
        await page.locator('.sbstory-workshop-input').fill('Discuss the harbour.');
        await page.locator('.sbstory-workshop-input').press('Enter');
        if (outcome === 'complete') {
            await expect(page.locator('.sbstory-workshop-messages')).toContainText('Fixture note 2');
            await expect(page.locator('.sbstory-workshop-composer .is-stop')).toHaveCount(0);
            expect(sends.map(body => body.studioSpeaker.assistant)).toEqual(['miso', 'taro', 'nori']);
            for (const [index, body] of sends.entries()) {
                expect(body.manuscript).toContain('First harbour.');
                for (let prior = 0; prior < index; prior++) expect(body.text).toContain('Fixture note ' + prior);
            }
        } else {
            try {
                await expect.poll(() => sends.length).toBe(1);
                await page.evaluate(async () => (await import('/script.js')).doNewChat());
                await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId())).not.toBe(origin);
            } finally {
                release();
            }
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            expect(sends).toHaveLength(1);
            expect(sends[0].manuscript).toContain('First harbour.');
        }
        expect(await page.evaluate(() => window.roomReads)).toBe(1);
        expect(sends.every(body => !body.manuscript.includes('Private second harbour.'))).toBe(true);
    });
}

test('a delayed Codex read cannot replace new or empty lore after navigation with highlights off', async ({ page }) => {
    await openStory(page);
    const books = ['first', 'second', 'empty'].map(name => name + '-' + Date.now());
    const requests = new Map();
    let release, held;
    const pending = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { held = resolve; });
    // The host reads the chat's lorebook as well: world-info.js caches it when a chat loads, MacroEnhanced warms its
    // cache, and lorebook-link-notice.js checks the file 400 ms after the chat changes. Only Codex reads are counted
    // and held; every other reader gets the same entries without touching the counts.
    await page.evaluate(() => {
        const originalFetch = window.fetch;
        window.fetch = (input, init) => {
            const fromCodex = String(input).includes('/api/worldinfo/get') && new Error().stack?.includes('/Neconyan-Story-Mode/src/codex.js');
            const marked = fromCodex ? { ...init, headers: { ...init?.headers, 'X-Test-Codex-Read': '1' } } : init;
            return originalFetch(input, marked);
        };
    });
    await page.route('**/api/worldinfo/get', async route => {
        const { name } = route.request().postDataJSON();
        if (!books.includes(name)) return route.continue();
        const fromCodex = route.request().headers()['x-test-codex-read'] === '1';
        if (fromCodex) requests.set(name, (requests.get(name) ?? 0) + 1);
        const entries = name === books[2] ? {} : { 0: { uid: 0, comment: name, key: [name], content: name, order: 1 } };
        if (!fromCodex) return route.fulfill({ status: 200, json: { entries } });
        if (name === books[0]) {
            held();
            await pending;
        }
        return route.fulfill({ status: 200, json: { entries } });
    });
    const original = await page.evaluate(async book => {
        const api = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js');
        const codex = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex.js');
        await api.updateSettings({ entityHighlight: false });
        const ctx = window.SillyTavern.getContext();
        ctx.chatMetadata.world_info = book;
        window.oldLore = codex.getLoreEntries({ fresh: true }).then(() => 'accepted', () => 'discarded');
        return ctx.getCurrentChatId();
    }, books[0]);
    try {
        await started;
        await page.evaluate(async () => (await import('/script.js')).doNewChat());
        const second = await page.evaluate(async book => {
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.world_info = book;
            const codex = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex.js');
            return (await codex.getLoreEntries({ fresh: true })).map(row => row.content);
        }, books[1]);
        expect(second).toContain(books[1]);
        expect(second).not.toContain(books[0]);
        await page.evaluate(async id => window.SillyTavern.getContext().openCharacterChat(id), original);
        const latest = await page.evaluate(async book => {
            const ctx = window.SillyTavern.getContext();
            ctx.chatMetadata.world_info = book;
            const codex = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex.js');
            await codex.getLoreEntries({ fresh: true });
            return (await codex.getLoreEntries()).filter(entry => entry.world === book).length;
        }, books[2]);
        expect(latest).toBe(0);
    } finally {
        release();
    }
    expect(await page.evaluate(() => window.oldLore)).toBe('discarded');
    const visible = await page.evaluate(async () => {
        const codex = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/codex.js');
        return (await codex.getLoreEntries()).map(row => row.content);
    });
    expect(visible).not.toContain(books[0]);
    expect(visible).not.toContain(books[1]);
    expect(requests.get(books[2])).toBe(1);
});

test('an already-open Character Chat switches to the destination thread and only saves its replies there', async ({ page }) => {
    await openStory(page);
    await page.evaluate(() => {
        const host = window.SillyTavern.getContext;
        window.SillyTavern.getContext = () => ({ ...host(), generateRaw: async () => window.fixtureReply });
    });
    await openCharacters(page);
    const thread = page.locator('.sbstory-charchat-thread');
    const responses = page.locator('.sbstory-charchat-message.is-character');
    const send = async (question, answer) => {
        await page.evaluate(text => { window.fixtureReply = text; }, answer);
        await page.locator('.sbstory-charchat-input').fill(question);
        await page.locator('.sbstory-charchat-send').click();
        await expect(responses.last()).toContainText(answer);
    };
    const read = () => page.evaluate(async () => {
        const { captureSource, fetchStudioState } = await import('/scripts/extensions/third-party/Neconyan-Story-Mode/src/state-contract.js');
        const getContext = () => window.SillyTavern.getContext();
        const source = captureSource(getContext());
        const state = await fetchStudioState({ source, getContext });
        return { locator: source.locator, thread: state.characterChats.activeId, revision: state.revisions.characterChats,
            replies: state.characterChats.threads.find(item => item.id === state.characterChats.activeId)?.messages.map(item => item.text) };
    });
    const openExisting = locator => page.evaluate(async locator => {
        await window.SillyTavern.getContext().openCharacterChat(locator.chatId, { avatar: locator.characterAvatar });
    }, locator);
    await send('Question for B', 'Reply B1');
    const b = await read();
    await page.evaluate(async () => {
        await (await import('/script.js')).doNewChat();
        await window.NeconyanShell.activateMode('story');
    });
    await expect(thread).toHaveCount(0);
    await expect(responses).toHaveCount(0);
    await openCharacters(page);
    await send('Question for A', 'Reply A');
    const a = await read();
    expect(a.locator.chatId).not.toBe(b.locator.chatId);
    expect(a.thread).not.toBe(b.thread);
    await openExisting(b.locator);
    await expect(thread).toHaveValue(b.thread);
    await expect(responses).toHaveText(/Reply B1/);
    await send('Another question for B', 'Reply B2');
    const bAfter = await read();
    expect(bAfter.thread).toBe(b.thread);
    expect(bAfter.revision).not.toBe(b.revision);
    expect(bAfter.replies).toEqual(['Question for B', 'Reply B1', 'Another question for B', 'Reply B2']);
    await openExisting(a.locator);
    await expect(thread).toHaveValue(a.thread);
    expect(await read()).toEqual(a);
});
