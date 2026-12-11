/* global window, document */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { withStoryProviders } from './story-studio-providers.js';

const modules = '/scripts/extensions/third-party/Neconyan-Story-Mode/src/';
const instruction = 'Use the GullCopperNeedle image.';
const isChatSave = url => /\/api\/chats\/(save|patch|append)$/.test(new URL(url).pathname);

// The tests share one account's settings, so they run one at a time. Unlike serial mode, a failure doesn't skip the rest.
test.describe.configure({ mode: 'default' });
test.use({ serviceWorkers: 'block' });
test.setTimeout(120000);

let undo = [];
let letSavesGo = null;
test.afterEach(async ({ page }) => {
    const steps = undo.reverse();
    undo = [];
    await page.close();
    letSavesGo?.();
    letSavesGo = null;
    const failures = [];
    for (const step of steps) await step().catch(error => failures.push(error));
    if (failures.length) throw failures[0];
});

/** Two saved stories on one card, a saved Text Selection connection and a gate on every chat save. */
async function openStory(page, { active, bound }, { fullContext = true } = {}) {
    const client = page.request;
    const headers = { 'X-CSRF-Token': (await (await client.get('/csrf-token')).json()).token };
    const post = async (path, data) => {
        const response = await client.post('/api/' + path, { headers, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response;
    };
    const settings = async () => JSON.parse((await (await post('settings/get', {})).json()).settings);
    const original = await settings();
    undo.push(async () => {
        const current = await settings();
        await post('settings/save', { ...original, _version: current._version, _settingsRevision: current._settingsRevision, _conversationOmitted: true });
    });
    const id = randomUUID();
    const preset = 'Rewrite during save ' + id;
    await post('presets/save', { apiId: 'openai', name: preset, preset: { temp_openai: 0.71 } });
    undo.push(() => post('presets/delete', { apiId: 'openai', name: preset }));
    const avatar = await (await post('characters/create', { ch_name: 'Rewrite during save ' + id, first_mes: 'A harbour.' })).text();
    undo.push(() => post('characters/delete', { avatar_url: avatar, delete_chats: true }));

    const next = structuredClone(original);
    next._conversationOmitted = true;
    next.main_api = 'openai';
    next.oai_settings = { ...next.oai_settings, stream_openai: false, chat_completion_source: 'custom', custom_url: active.url, custom_model: active.model };
    next.power_user = { ...next.power_user, auto_label_chat: false };
    next.extension_settings.connectionManager = { profiles: [{ id, name: 'Selection connection', api: 'custom', mode: 'cc', model: bound.model, 'api-url': bound.url, preset }] };
    next.extension_settings.disabledExtensions = (next.extension_settings.disabledExtensions ?? []).filter(name => name !== 'connection-manager');
    next.extension_settings['Neconyan-Story-Mode'] = { transformsUseFullContext: fullContext,
        roleBindings: { selection: { connectionProfileId: id, presetName: preset, temperature: 0 } } };
    await post('settings/save', next);

    const [name, other] = ['Story ' + id, 'Other story ' + id];
    for (const file of [other, name]) {
        const fields = { avatar_url: avatar, file_name: file };
        const { account, vacancy } = JSON.parse((await post('chats/get', { ...fields, allow_create: true })).headers()['x-neconyan-roleplay']);
        await post('chats/save', { ...fields, roleplay: { account, vacancy, operationKey: randomUUID() },
            chat: [{ user_name: 'Writer', character_name: 'Narrator', chat_metadata: { story_mode: { enabled: true } } },
                ...['The lighthouse shone.', 'An orchid opened.', 'The horizon dimmed.', 'Two brass bells.', 'The landing emptied.']
                    .map(mes => ({ mes, name: 'Narrator', is_user: false, extra: {} }))] });
    }

    // `hold` parks every chat save until `release`; `fate` answers a save in place of the server.
    const saves = { total: 0, held: 0, log: [], fate: null };
    let gate = null;
    let open = null;
    const arm = () => { gate = new Promise(resolve => { open = resolve; }); };
    saves.hold = () => {
        Object.assign(saves, { held: 0, log: [] });
        arm();
    };
    saves.release = ({ holdNext = false } = {}) => {
        const release = open;
        gate = open = null;
        if (holdNext) arm();
        release?.();
    };
    letSavesGo = saves.release;
    await page.route(url => isChatSave(url.href), async route => {
        saves.total++;
        const parked = gate;
        if (parked) {
            saves.held++;
            await parked;
        }
        // A failed test closes the page while its saves are still parked.
        await (saves.fate ? saves.fate(route) : route.continue()).catch(() => {});
    });
    page.on('response', response => {
        if (isChatSave(response.url()) && response.ok()) saves.log.push('saved');
    });
    bound.reply = () => {
        saves.log.push('rewrite');
        return 'bound reply';
    };
    await page.route('**/api/backends/chat-completions/generate', route =>
        [active.url, bound.url].includes(route.request().postDataJSON().custom_url) ? route.continue() : route.abort());

    await openQuietChatForSmoke(page, { selectCharacter: false, realChatSaves: true });
    // Failed saves raise notices that could cover the controls.
    await page.addStyleTag({ content: '#toast-container { display: none !important; }' });
    await page.evaluate(async ({ avatar, name }) => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(card => card.avatar === avatar), { switchMenu: false });
        if (core.getCurrentChatId() !== name) await core.openCharacterChat(name);
    }, { avatar, name });

    const pending = () => page.evaluate(async () => (await import('/script.js')).storyRewriteSavePending());
    const settled = () => expect.poll(pending).toBe(false);
    const enterStory = () => expect.poll(() => page.evaluate(() => window.NeconyanShell.activateMode('story'))).toBe(true);
    await enterStory();
    await settled();
    // Every test but the first-use ones starts with the prompt checker loaded.
    if (fullContext) {
        await expect.poll(() => page.evaluate(async modules => (await import(modules + 'api.js')).storyRewriteAvailability(), modules))
            .toMatchObject({ available: true });
    }
    const beginSave = () => page.evaluate(async () => { void (await import('/script.js')).saveMetadata(); });
    const calls = () => [active.calls.length, bound.calls.length];
    return {
        bound, calls, saves, settled, pending, beginSave, other,
        savedChat: async () => JSON.stringify(await (await post('chats/get', { avatar_url: avatar, file_name: name })).json()),
        async enterOther() {
            await expect.poll(() => page.evaluate(() => window.SillyTavern.getContext().chatId)).toBe(other);
            await enterStory();
        },
        async holdSave() {
            saves.hold();
            await beginSave();
            await expect.poll(() => saves.held, { message: 'A real chat save must be held' }).toBe(1);
            expect(await pending()).toBe(true);
        },
        /** Counts at both providers once saving ends, and again after a late or second request would have arrived. */
        async expectCalls(expected) {
            await settled();
            expect(calls()).toEqual(expected);
            // eslint-disable-next-line playwright/no-wait-for-timeout
            await page.waitForTimeout(3000);
            expect(calls()).toEqual(expected);
        },
        /** Exactly one rewrite left, after at least `count` saves were answered. */
        async expectOneAfterSaves(count = 1) {
            await this.expectCalls([0, 1]);
            const before = saves.log.slice(0, saves.log.indexOf('rewrite')).filter(entry => entry === 'saved');
            expect(before.length).toBeGreaterThanOrEqual(count);
        },
    };
}

async function selectRewriteWords(page) {
    const desktop = page.viewportSize().width > 1000;
    const passage = page.locator('#chat .mes[mesid="3"] .mes_text');
    await passage.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await expect.poll(async () => {
        const result = await passage.evaluate((node, desktop) => {
            const words = 'brass bells';
            const selection = window.getSelection();
            if (selection.toString() === words && node.contains(selection.anchorNode)) {
                return { ready: Boolean(document.querySelector('.sbstory-toolbar')?.getBoundingClientRect().width) };
            }
            const walker = document.createTreeWalker(node, window.NodeFilter.SHOW_TEXT);
            let text = walker.nextNode();
            while (text && !text.data.includes(words)) text = walker.nextNode();
            if (!text) return { ready: false };
            const start = text.data.indexOf(words);
            const end = start + words.length;
            const range = document.createRange();
            if (desktop) {
                range.setStart(text, start);
                range.setEnd(text, start + 1);
                const first = range.getBoundingClientRect();
                range.setStart(text, end - 1);
                range.setEnd(text, end);
                const last = range.getBoundingClientRect();
                return { from: [first.left + first.width * 0.2, first.top + first.height / 2],
                    to: [last.right - last.width * 0.2, last.top + last.height / 2] };
            }
            range.setStart(text, start);
            range.setEnd(text, end);
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new Event('selectionchange'));
            document.dispatchEvent(new window.MouseEvent('mouseup', { bubbles: true }));
            return { ready: false };
        }, desktop);
        if (result.from) {
            await page.mouse.move(...result.from);
            await page.mouse.down();
            await page.mouse.move(...result.to, { steps: 12 });
            await page.mouse.up();
        }
        return Boolean(result.ready);
    }, { message: 'The rendered words “brass bells” must open the selection toolbar' }).toBe(true);
}

function toolbarOf(page) {
    const toolbar = page.locator('.sbstory-toolbar');
    const chip = label => toolbar.locator('.sbstory-tool', { hasText: new RegExp(`^${label}$`) });
    const status = toolbar.locator('.sbstory-tstatus');
    const preview = page.locator('.sbstory-diff');
    return {
        status, preview,
        off: toolbar.locator('.sbstory-toolbar-row .sbstory-tool:disabled'),
        stop: toolbar.locator('.sbstory-stop'),
        again: preview.locator('.sbstory-diff-again'),
        async typeCustom() {
            await chip('Custom').click();
            await toolbar.locator('.sbstory-instruction').fill(instruction);
        },
        enter: () => toolbar.locator('.sbstory-instruction').press('Enter'),
        async rewrite() {
            await selectRewriteWords(page);
            await chip('Rewrite').click();
        },
        says: text => expect(status).toContainText(text),
        waiting: () => expect(status).toHaveText('Waiting for the story to save...'),
        async previewed() {
            await expect(preview).toBeVisible({ timeout: 45000 });
            await expect(preview.locator('.sbstory-diff-body')).toContainText('bound reply');
        },
    };
}

function refineOf(page) {
    const panel = page.locator('.sbstory-refine');
    const status = panel.locator('.sbstory-refine-status');
    const input = panel.locator('.sbstory-refine-instruction');
    return {
        status, input,
        off: panel.locator('button:disabled'),
        stop: panel.locator('.sbstory-refine-stop'),
        preview: panel.locator('.sbstory-refine-preview'),
        open: () => page.evaluate(async modules => { (await import(modules + 'variations.js')).openPassageRefine(3); }, modules),
        async submit() {
            await input.fill(instruction);
            await input.press('Enter');
            await expect(status).toContainText('Waiting for the story to save...');
        },
    };
}

/** Story chat context goes on only now, so the prompt checker first loads during the save. */
const firstUseDuringSave = page => page.evaluate(async modules => {
    (await import(modules + 'api.js')).updateSettings({ transformsUseFullContext: true });
}, modules);

async function toolbarDuringSave(page, providers, { firstUse = false } = {}) {
    const story = await openStory(page, providers, { fullContext: !firstUse });
    const toolbar = toolbarOf(page);
    await story.holdSave();
    if (firstUse) await firstUseDuringSave(page);
    await selectRewriteWords(page);
    await expect(toolbar.status).toHaveText('');
    await expect(toolbar.off).toHaveCount(0);
    await toolbar.typeCustom();
    await toolbar.enter();
    await toolbar.waiting();
    await expect(toolbar.stop).toBeVisible();
    expect(story.calls()).toEqual([0, 0]);
    story.saves.release();
    await toolbar.previewed();
    await expect(toolbar.again).toBeEnabled();
    await story.expectOneAfterSaves();
    expect(JSON.stringify(story.bound.calls[0].messages)).toContain(instruction);
}

async function refineDuringSave(page, providers, { firstUse = false } = {}) {
    const story = await openStory(page, providers, { fullContext: !firstUse });
    const refine = refineOf(page);
    await story.holdSave();
    if (firstUse) await firstUseDuringSave(page);
    await refine.open();
    await expect(refine.status).toHaveText('');
    await expect(refine.off).toHaveCount(0);
    await refine.submit();
    await expect(refine.stop).toBeVisible();
    expect(story.calls()).toEqual([0, 0]);
    story.saves.release();
    await expect(refine.preview).toContainText('bound reply', { timeout: 45000 });
    await story.expectOneAfterSaves();
    expect(JSON.stringify(story.bound.calls[0].messages)).toContain(instruction);
}

/* eslint-disable playwright/expect-expect -- the shared cases above hold the assertions */
for (const width of [393, 1280]) test.describe(`Rewriting during a save at ${width}px`, () => {
    test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, isMobile: width === 393, hasTouch: width === 393 });

    test('the toolbar stays on, waits for the save and sends once', async ({ page }) => {
        await withStoryProviders(providers => toolbarDuringSave(page, providers));
    });

    test('Refine stays on, waits for the save and sends once', async ({ page }) => {
        await withStoryProviders(providers => refineDuringSave(page, providers));
    });

    test('text typed in Refine keeps its value, focus and cursor when the save ends', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const refine = refineOf(page);
            await story.holdSave();
            await refine.open();
            await refine.input.fill('Make it shorter');
            await refine.input.evaluate(input => input.setSelectionRange(4, 4));
            story.saves.release();
            await story.expectCalls([0, 0]);
            await expect(refine.input).toBeFocused();
            await expect(refine.input).toHaveValue('Make it shorter');
            expect(await refine.input.evaluate(input => [input.selectionStart, input.selectionEnd])).toEqual([4, 4]);
        });
    });
});

test.describe('Rewriting during a save', () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test('the first selection of a session can happen during a save', async ({ page }) => {
        await withStoryProviders(providers => toolbarDuringSave(page, providers, { firstUse: true }));
    });

    test('the first Refine of a session can happen during a save', async ({ page }) => {
        await withStoryProviders(providers => refineDuringSave(page, providers, { firstUse: true }));
    });

    const cancellations = {
        'Stop': async (page, story, toolbar) => {
            await toolbar.stop.click();
            await toolbar.says('Stopped. No text was replaced.');
            story.saves.release();
        },
        'a changed passage': async (page, story, toolbar) => {
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext();
                context.chat[3].mes += ' They rang.';
                context.updateMessageBlock(3, context.chat[3]);
            });
            story.saves.release();
            await toolbar.says('changed. Select it again.');
        },
        'opening another chat': async (page, story) => {
            await page.evaluate(async name => { void (await import('/script.js')).openCharacterChat(name); }, story.other);
            story.saves.release();
            await story.enterOther();
        },
    };
    for (const [name, cancel] of Object.entries(cancellations)) {
        test(`${name} cancels a waiting rewrite`, async ({ page }) => {
            await withStoryProviders(async providers => {
                const story = await openStory(page, providers);
                const toolbar = toolbarOf(page);
                await story.holdSave();
                await toolbar.rewrite();
                await toolbar.waiting();
                await cancel(page, story, toolbar);
                await story.expectCalls([0, 0]);
                await toolbar.rewrite();
                await toolbar.previewed();
                await story.expectCalls([0, 1]);
            });
        });
    }

    // The first passage is outside the two Refine watches around passage 3, and the prompt must carry it.
    const farText = 'The lighthouse shone. AmberKeelNote.';
    const editFarPassage = page => page.evaluate(text => {
        const context = window.SillyTavern.getContext();
        context.chat[0].mes = text;
        context.updateMessageBlock(0, context.chat[0]);
    }, farText);
    const noRetries = page => page.evaluate(async () => { (await import('/scripts/roleplay-save-chain.js')).setRoleplaySaveRetryDelays([]); });
    const refuse = route => route.fulfill({ status: 507, json: { error: 'roleplay_store_full' } });
    const unsent = 'The story could not be saved, so nothing was sent.';
    /** A press while saving still fails: another save was tried, the message stands and nothing was sent. */
    const pressAgainWhileFailing = async (story, toolbar) => {
        const before = story.saves.total;
        await toolbar.rewrite();
        await expect.poll(() => story.saves.total).toBeGreaterThan(before);
        await story.settled();
        await expect(toolbar.status).toHaveText(unsent);
        await story.expectCalls([0, 0]);
    };

    const failures = {
        'the server refuses': refuse,
        'cannot reach the server': route => route.abort(),
    };
    for (const [name, fate] of Object.entries(failures)) {
        test(`a save that ${name} sends nothing and can be pressed again`, async ({ page }) => {
            await withStoryProviders(async providers => {
                const story = await openStory(page, providers);
                const toolbar = toolbarOf(page);
                await noRetries(page);
                await editFarPassage(page);
                await story.holdSave();
                await toolbar.rewrite();
                await toolbar.waiting();
                story.saves.fate = fate;
                story.saves.release();
                await expect(toolbar.status).toHaveText(unsent);
                await expect(toolbar.status).toBeVisible();
                await expect(toolbar.off).toHaveCount(0);
                await story.expectCalls([0, 0]);
                expect(story.saves.log).toEqual([]);
                await pressAgainWhileFailing(story, toolbar);
                story.saves.fate = null;
                await toolbar.rewrite();
                await toolbar.previewed();
                await story.expectOneAfterSaves();
                expect(JSON.stringify(story.bound.calls[0].messages)).toContain(farText);
            });
        });
    }

    test('a save refused with no rewrite waiting is tried again by the next press', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            await noRetries(page);
            await editFarPassage(page);
            story.saves.fate = refuse;
            await story.beginSave();
            await expect.poll(() => page.evaluate(async () => {
                const notices = await import('/scripts/save-failure-notices.js');
                const context = window.SillyTavern.getContext();
                return notices.lastSaveFailure(notices.chatSaveNoticeKey(context.characters[context.characterId].avatar, context.chatId));
            }), { message: 'The refused save must be on the host record' }).not.toBeNull();
            await story.settled();
            await pressAgainWhileFailing(story, toolbar);
            story.saves.fate = null;
            await toolbar.rewrite();
            await toolbar.previewed();
            await story.expectOneAfterSaves();
            expect(JSON.stringify(story.bound.calls[0].messages)).toContain(farText);
        });
    });

    test('a reply that starts during the wait is kept, and the rewrite gives way', async ({ page }) => {
        await withStoryProviders(async providers => {
            const { active } = providers;
            const story = await openStory(page, providers);
            const refine = refineOf(page);
            await page.evaluate(async () => { (await import('/script.js')).setOnlineStatus('Story fixture connection'); });
            let answer;
            active.reply = () => new Promise(resolve => { answer = resolve; });
            const generating = () => page.evaluate(() => document.body.dataset.generating ?? '');

            /** Sends a message during a held save and returns how many saves ran before its reply arrived. */
            const sendDuringSave = async (number, { before, after } = {}) => {
                await story.settled();
                const start = story.saves.total;
                await story.holdSave();
                await before?.();
                await page.evaluate(async number => {
                    const core = await import('/script.js');
                    document.getElementById('send_textarea').value = `Message ${number}.`;
                    void core.sendTextareaMessage();
                }, number);
                await expect.poll(generating, { message: 'The reply must start before the save ends' }).toBe('true');
                expect(await story.pending()).toBe(true);
                story.saves.release();
                await after?.();
                await expect.poll(() => active.calls.length, { timeout: 30000 }).toBe(number);
                await story.expectCalls([number, 0]);
                const count = story.saves.total - start;
                answer(`Reply ${number} arrived.`);
                await expect.poll(story.savedChat, { timeout: 30000 }).toContain(`Reply ${number} arrived.`);
                await expect.poll(generating).toBe('');
                return count;
            };

            const usual = await sendDuringSave(1);
            const withRewrite = await sendDuringSave(2, {
                before: async () => {
                    await refine.open();
                    await refine.submit();
                },
                after: () => expect(refine.status).toHaveText('Wait for the current reply to finish, then try again.'),
            });
            // The press queued one save before the reply started. The rewrite may add no more.
            expect(withRewrite).toBeLessThanOrEqual(usual + 1);
            expect(await story.savedChat()).toContain('Message 2.');
            await story.expectCalls([2, 0]);
        });
    });

    test('a save that starts while the request is prepared leaves a message that stays true', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            await page.evaluate(async modules => {
                const api = await import(modules + 'api.js');
                const core = await import('/script.js');
                const off = api.onStudioRequest(event => {
                    if (event.phase !== 'start' || event.role !== 'selection') return;
                    off();
                    void core.saveMetadata();
                });
            }, modules);
            story.saves.hold();
            await toolbar.rewrite();
            await expect(toolbar.status).toHaveText('A save interrupted the rewrite. Try again.');
            await expect.poll(() => story.saves.held).toBe(1);
            expect(await story.pending()).toBe(true);
            story.saves.release();
            await story.expectCalls([0, 0]);
            await expect(toolbar.status).toHaveText('A save interrupted the rewrite. Try again.');
            await expect(toolbar.status).toBeVisible();
            await expect(toolbar.off).toHaveCount(0);
            await toolbar.rewrite();
            await toolbar.previewed();
            await story.expectCalls([0, 1]);
        });
    });

    test('Try Again, the setting hint and Role routing ignore a save but not another reason', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            const refine = refineOf(page);
            const again = page.locator('.sbstory-diff-availability');
            const hint = page.locator('#sbstory-rewrite-context-hint');
            const routing = page.locator('[data-route-availability="selection"]');
            // The event redraws all of these places, as a change of route does.
            const setScan = value => page.evaluate(value => {
                window.SillyTavern.getContext().setExtensionPrompt('writer_scan', value, 1, 0, Boolean(value), 0);
                window.dispatchEvent(new CustomEvent('sbstory:role-routing-changed', { detail: { role: 'selection' } }));
            }, value);
            await toolbar.rewrite();
            await toolbar.previewed();
            await story.holdSave();
            await refine.open();
            await page.evaluate(async modules => { (await import(modules + 'presets.js')).openRoleRouting('selection'); }, modules);
            await expect(routing).toHaveCount(1);
            await setScan('Unrepresentable scan');
            for (const place of [again, hint, routing, refine.status]) await expect(place).toContainText('World Info scan');
            await expect(toolbar.again).toBeDisabled();
            await expect(refine.off).not.toHaveCount(0);
            await setScan('');
            for (const place of [again, routing, refine.status]) await expect(place).toHaveText('');
            await expect(hint).toContainText('context limit determines how much saved history fits');
            await expect(toolbar.again).toBeEnabled();
            await expect(refine.off).toHaveCount(0);
            expect(await story.pending()).toBe(true);
            // The routing list can lie over the preview, so this click doesn't go through the pointer.
            await toolbar.again.dispatchEvent('click');
            await toolbar.waiting();
            expect(story.calls()).toEqual([0, 1]);
            story.saves.release();
            await expect(toolbar.preview.locator('.sbstory-diff-count')).toHaveText('2 / 2', { timeout: 45000 });
            await story.expectCalls([0, 2]);
        });
    });

    test('Try Again while Refine waits for a save does not start a second wait', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            const refine = refineOf(page);
            await toolbar.rewrite();
            await toolbar.previewed();
            await story.holdSave();
            await refine.open();
            await refine.submit();
            // Dispatched, so nothing lying over the preview can intercept it.
            await toolbar.again.dispatchEvent('click');
            await expect(toolbar.status).not.toHaveText('Waiting for the story to save...');
            expect(story.calls()).toEqual([0, 1]);
            story.saves.release();
            // Two waits would keep saving behind each other, so Refine's reply would never arrive.
            await expect(refine.preview).toContainText('bound reply', { timeout: 20000, message: 'Refine must finish while saves are not repeating' });
            await story.settled();
            const saves = story.saves.total;
            await story.expectCalls([0, 2]);
            expect(story.saves.total).toBe(saves);
        });
    });

    test('a save that was only scheduled runs first, and the rewrite goes through', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            await selectRewriteWords(page);
            await toolbar.typeCustom();
            const running = await page.evaluate(async () => {
                const core = await import('/script.js');
                (await import('/scripts/extensions.js')).saveMetadataDebounced();
                return core.storyRewriteSavePending();
            });
            expect(running).toBe(false);
            story.saves.log = [];
            await toolbar.enter();
            await toolbar.previewed();
            await story.expectOneAfterSaves();
            await expect(toolbar.status).toHaveText('');
        });
    });

    test('two saves in a row send one request, after the second', async ({ page }) => {
        await withStoryProviders(async providers => {
            const story = await openStory(page, providers);
            const toolbar = toolbarOf(page);
            await story.holdSave();
            await toolbar.rewrite();
            await toolbar.waiting();
            // Queued behind the press's own save, so it is still pending when that one ends.
            await story.beginSave();
            story.saves.release({ holdNext: true });
            await expect.poll(() => story.saves.held).toBe(2);
            await toolbar.waiting();
            expect(story.calls()).toEqual([0, 0]);
            story.saves.release();
            await toolbar.previewed();
            await story.expectOneAfterSaves(3);
        });
    });
});
