/* eslint-env browser */
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acknowledgeActiveSettings, test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

test.setTimeout(240000);

const ANSWER = 'The group reply was written by the server.';
// getByLabel scans every element's label on each poll, which blocks a busy group chat for seconds.
const PREVIEW = '#neconyan-roleplay-preview[aria-label="Reply in progress"]';

async function prepare(app, phone, companionCount = 0, companionTrigger = 'manual', stream = false, contextOptions = {}) {
    app.provider.mode.hold = ['conversation-fixture'];
    app.provider.mode.reply = () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] });
    const companions = Array.from({ length: companionCount }, (_, index) => ({ id: `group-note-${index}`,
        name: `Group note ${index}`, enabled: true, category: 'companion', execution: 'companion',
        prompt: 'Write a short note.', companion: { trigger: companionTrigger, includeWorldInfo: false } }));
    for (const companion of companions) {
        await fs.writeFile(path.join(app.directory, 'data/default-user/InChatAgents', `${companion.id}.json`), JSON.stringify(companion));
    }
    const account = await app.account({ phone, contextOptions, activeConnection: true, configureSettings(saved) {
        saved.oai_settings.openai_max_context = 8192;
        saved.oai_settings.openai_max_tokens = 256;
        saved.oai_settings.stream_openai = stream;
        saved.power_user.auto_swipe = false;
        saved.power_user.auto_continue = { enabled: false, allow_chat_completions: false, target_length: 400 };
        if (companionCount) {
            saved.extension_settings.inChatAgents = { ...saved.extension_settings.inChatAgents, globalSettings: {
                ...saved.extension_settings.inChatAgents?.globalSettings, enabled: true, hiddenCompanionAgentIds: [],
                separateRecentChats: true, scopedEnabledAgentIdsInitialized: true,
                enabledAgentIdsByChatType: { group: companions.map(companion => companion.id), individual: [] },
            } };
        }
    } });
    const probe = await account.context.request.post('/api/chats/get', { headers: account.headers,
        data: { avatar_url: account.avatar, file_name: 'Group account probe', allow_create: true } });
    expect(probe.ok(), await probe.text()).toBe(true);
    const stamp = JSON.parse(probe.headers()['x-neconyan-roleplay']).account;
    const group = await account.post('/api/groups/create', { name: 'Native Group', members: [account.avatar],
        activation_strategy: 1, roleplay: { account: stamp, operationKey: randomUUID() } });
    const file = path.join(app.directory, 'data/default-user/group chats', `${group.chat_id}.jsonl`);
    return { account, group, file };
}

// The server rewrites a chat in place and, to survive a crash, first flips the file's first byte and flushes; it puts the byte back
// when the rest is written and flushed. A reader that does not take the chat lock can land in that window, so it reads again
// until the file is whole (a file that stays unreadable for a full second is a real failure and is reported).
async function readRows(file) {
    for (let attempt = 0; ; attempt++) {
        try {
            return (await fs.readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        } catch (error) {
            if (!(error instanceof SyntaxError) || attempt >= 40) throw error;
            await delay(25);
        }
    }
}

async function openGroup({ account, group }) {
    const page = await account.open({ workspace: false, readyTimeout: 60000 });
    await page.evaluate(async id => {
        const groups = await import('/scripts/group-chats.js');
        await groups.openGroupById(id);
    }, group.id);
    await expect(page.locator('#send_textarea')).toBeVisible();
    await acknowledgeActiveSettings(page);
    return page;
}

async function closeEveryPage(browser) {
    for (const context of browser.contexts()) {
        for (const open of context.pages()) await open.close();
    }
    expect(browser.contexts().flatMap(context => context.pages())).toHaveLength(0);
}

for (const phone of [false, true]) {
    test(`ordinary group replies use browser generation on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const fixture = await prepare(app, phone);
        const page = await openGroup(fixture);
        const submissions = [];
        page.on('request', request => {
            if (/\/api\/roleplay\/(group|workflow)\/submit$/.test(request.url())) submissions.push(request.url());
        });
        const generated = page.waitForRequest(request => request.url().endsWith('/api/backends/chat-completions/generate'));
        await page.locator('#send_textarea').fill('Answer in the open group chat.');
        await page.locator('#send_textarea').press('Enter');
        await generated;
        await expect.poll(() => app.provider.calls.length).toBe(1);
        await app.release();
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        await expect.poll(async () => (await readRows(fixture.file)).filter(row => row.mes === ANSWER).length).toBe(1);
        expect(submissions).toEqual([]);
        expect(app.provider.calls).toHaveLength(1);
    });
}

for (const [viewport, phone, standalone] of [['desktop', false, false], ['iPhone browser', true, false], ['iPhone home screen', true, true]]) {
    const installPhone = phone ? context => installIPhoneSafari(context, { standalone }) : async () => {};
    const syncPhoneCss = phone ? applyIOSOnlyCss : async () => {};
    test(`a long group reply stays readable while Companions run on ${viewport}`, async ({ app }, info) => {
        const fixture = await prepare(app, phone, 1, 'auto', true, phone ? IPHONE_SAFARI_CONTEXT : {});
        await fs.writeFile(path.join(app.directory, 'data/default-user/InChatAgents/group-display.json'), JSON.stringify({
            id: 'group-display', name: 'Group display', enabled: true, phase: 'post',
            regexScripts: [{ id: 'mood', scriptName: 'Mood display', findRegex: '/\\[MOOD\\|([^\\]]+)\\]/g',
                replaceString: '<em class="mood-display">$1</em>', placement: [2], markdownOnly: true, promptOnly: false }],
        }));
        await installPhone(fixture.account.context);
        const page = await openGroup(fixture);
        await page.evaluate(async () => {
            window.jQuery('#chat_display').val('6').trigger('change');
            window.NeconyanShell.applyTheme('windows-98');
            const { extension_settings } = await import('/scripts/extensions.js');
            extension_settings.inChatAgents.globalSettings.enabledAgentIdsByChatType.group.push('group-display');
            extension_settings.regex = [...(extension_settings.regex ?? []), {
                id: 'group-scene-display', scriptName: 'Group scene display', disabled: false,
                findRegex: '/\\[SCENE\\|([^\\]]+)\\]/g', replaceString: '<div class="scene-heading">$1</div>',
                placement: [2], markdownOnly: true, promptOnly: false, trimStrings: [], substituteRegex: 0,
            }];
        });
        await page.waitForFunction(() => document.querySelector('#neconyan-native-chat-styles')?.sheet
            && document.querySelector('link[data-sb-shell-style="windows-98"]')?.sheet);
        await syncPhoneCss(page);
        await acknowledgeActiveSettings(page);
        const first = '[SCENE|Town square]\n\n[MOOD|Curious]\n\n**The reply has started.**\n\n';
        const rest = Array(50).fill('The traveller pauses by the fountain, then follows the music through the town square.').join(' ') + '\n\nThe reply ends here.';
        app.provider.mode.streamReply = { first, rest, reasoning: 'Consider the **town square** before replying.' };
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit') && response.status() === 202);
        await page.locator('#send_textarea').fill('I enter the town and look around. What happens next?');
        await startNativeReply(page);
        const { jobId } = await (await submitted).json();
        await expect.poll(() => app.provider.calls.length, { timeout: 30000 }).toBe(1);
        const preview = page.locator(PREVIEW);
        await expect(preview).toBeVisible({ timeout: 15000 });
        await expect(preview).toHaveClass(/\bmes\b/);
        await app.release();
        await expect(preview.locator('.mes_text strong')).toHaveText('The reply has started.');
        await expect(preview.locator('.custom-scene-heading')).toHaveText('Town square');
        await page.screenshot({ path: info.outputPath('reply-first-chunk.png') });
        await expect(preview.locator('.custom-mood-display')).toHaveText('Curious');
        await expect(preview.locator('.mes_text')).not.toContainText('[MOOD|');
        await expect(preview.getByRole('status')).toHaveText('Writing reply…');
        await expect(preview.locator('.mes_reasoning strong')).toHaveText('town square');
        await preview.locator('.mes_reasoning_summary').click();
        const reasoningOpen = await preview.locator('.mes_reasoning_details').evaluate(details => details.open);
        await expect(preview.locator('.avatar img').first()).toHaveAttribute('src', new RegExp(encodeURIComponent(fixture.account.avatar)));
        expect(await preview.getAttribute('mesid')).toBeNull();
        expect(await page.evaluate(() => window.SillyTavern.getContext().chat.at(-1).is_user)).toBe(true);
        const appearance = await page.evaluate(() => {
            const read = node => [
                [node, ['backgroundColor', 'color', 'borderRadius', 'padding', 'marginTop']],
                [node.querySelector('.mes_text'), ['fontFamily', 'fontSize', 'color']],
                [node.querySelector('.mesIDDisplay'), ['display', 'fontSize', 'padding', 'borderWidth', 'backgroundColor']],
            ].map(([element, keys]) => {
                const style = getComputedStyle(element);
                return Object.fromEntries(keys.map(key => [key, style[key]]));
            });
            return { saved: read(document.querySelector('#chat .mes[mesid="0"]')), draft: read(document.querySelector('#neconyan-roleplay-preview')) };
        });
        expect(appearance.draft).toEqual(appearance.saved);
        await page.screenshot({ path: info.outputPath('reply-formatted-stream.png') });
        await expect.poll(() => typeof app.provider.mode.finishStream).toBe('function');
        app.provider.mode.hold = ['conversation-fixture', 'unused-named-model'];
        app.provider.mode.finishStream();
        await expect.poll(() => app.provider.calls.length).toBe(2);
        await expect(preview.getByRole('status')).toHaveText('Running Companions…');
        await expect(preview.locator('.mes_text')).toContainText('The reply ends here.');
        await expect(preview.locator('.custom-mood-display')).toHaveText('Curious');
        await expect(preview.locator('.mes_text')).not.toContainText('[SCENE|');
        await expect(preview.locator('.mes_text')).not.toContainText('[MOOD|');
        expect(await preview.locator('.mes_reasoning_details').evaluate(details => details.open)).toBe(reasoningOpen);
        expect(await preview.locator('.mes_buttons').evaluate(buttons => buttons.inert)).toBe(true);
        await page.screenshot({ path: info.outputPath('reply-awaiting-companion.png') });
        const bounds = await preview.evaluate(node => ({ clientHeight: node.clientHeight, scrollHeight: node.scrollHeight, height: node.getBoundingClientRect().height,
            textBottom: node.querySelector('.mes_text').getBoundingClientRect().bottom - node.getBoundingClientRect().top }));
        expect(bounds.scrollHeight - bounds.clientHeight, JSON.stringify(bounds)).toBeLessThanOrEqual(1);
        expect(bounds.textBottom).toBeLessThanOrEqual(bounds.height);
        expect((await readRows(fixture.file)).some(row => row.mes === first + rest)).toBe(false);

        const endVisible = await page.evaluate(() => {
            const chat = document.querySelector('#chat');
            chat.scrollTop = chat.scrollHeight;
            const text = document.querySelector('#neconyan-roleplay-preview .mes_text');
            const range = document.createRange();
            const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
            let last;
            while (walker.nextNode()) last = walker.currentNode;
            range.setStart(last, last.textContent.length - 10);
            range.setEnd(last, last.textContent.length);
            const end = range.getBoundingClientRect();
            const x = (end.left + end.right) / 2;
            const y = (end.top + end.bottom) / 2;
            return text.contains(document.elementFromPoint(x, y));
        });
        expect(endVisible).toBe(true);
        await page.locator('#chat').evaluate(chat => { chat.scrollTop = 0; });
        await delay(650); // Cross a preview refresh while the user is reading earlier messages.
        expect(await page.locator('#chat').evaluate(chat => chat.scrollTop)).toBe(0);
        await app.release();
        await fixture.account.settled(jobId);
        await expect(preview).toHaveCount(0);
        await expect(page.locator('#chat .mes').last()).toContainText('The reply ends here.');
        await expect(page.locator('#chat .mes').last().locator('.custom-scene-heading')).toHaveText('Town square');
        await expect(page.locator('#chat .mes').last().locator('.custom-mood-display')).toHaveText('Curious');
        const replies = (await readRows(fixture.file)).filter(row => row.mes?.includes('The reply ends here.'));
        expect(replies).toHaveLength(1);
        expect(replies[0].mes).toBe(first + rest);
        expect(app.provider.calls).toHaveLength(2);
    });
}

for (const [viewport, phone] of [['desktop', false], ['phone', true]]) {
    test(`a dropped group provider connection shows its reason, is not retried and frees the chat on ${viewport}`, async ({ app }) => {
        const setup = await prepare(app, phone, 0, 'manual', true);
        const page = await openGroup(setup);
        app.provider.mode.disconnect = true;
        const accepted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit') && response.status() === 202);
        await page.locator('#send_textarea').fill('Please answer this group message.');
        await startNativeReply(page);
        const { jobId } = await (await accepted).json();
        await expect.poll(() => app.provider.calls.length).toBe(1);
        await app.release();
        await setup.account.settled(jobId, 'interrupted');
        await expect(page.locator('.toast-error')).toContainText('Reply interrupted');
        await expect(page.locator('.toast-error')).toContainText('Neconyan lost its connection to the AI provider before a reply arrived. Wait a moment, then try again.');
        await expect(page.locator('.toast-error')).toContainText('not retried automatically');
        await expect.poll(() => page.evaluate(async () => {
            const core = await import('/script.js');
            const groups = await import('/scripts/group-chats.js');
            return core.is_send_press || groups.is_group_generating;
        })).toBe(false);
        app.provider.mode.disconnect = false;
        app.provider.mode.streamReply = { first: 'The group reply was written', rest: ' by the server.' };
        const resent = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
        await page.locator('#send_textarea').fill('Please try the group reply again.');
        await startNativeReply(page);
        const response = await resent;
        expect(response.status(), await response.text()).toBe(202);
        const retry = await response.json();
        await expect.poll(() => app.provider.calls.length).toBe(2);
        await app.release();
        await expect.poll(() => typeof app.provider.mode.finishStream).toBe('function');
        app.provider.mode.finishStream();
        await setup.account.settled(retry.jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        await app.restart();
        await delay(1200);
        expect(app.provider.calls).toHaveLength(2);
        expect(app.provider.calls[0].stream).toBe(true);
        const rows = await readRows(setup.file);
        expect(rows.filter(row => row.is_user)).toHaveLength(2);
        expect(rows.filter(row => row.mes === ANSWER)).toHaveLength(1);
        expect((await setup.account.job(jobId)).state).toBe('interrupted');
    });
}

for (const [viewport, phone, raceSettings, companionCount] of [
    ['desktop', false, false, 0], ['phone', true, false, 0], ['phone with a raced settings save', true, true, 0],
    ['desktop with eleven Companions', false, false, 11], ['phone with eleven Companions', true, false, 11],
]) {
    test(`${viewport} group turn finishes on the server after every page closes`, async ({ app, browser }) => {
        const fixture = await prepare(app, phone, companionCount);
        const page = await openGroup(fixture);
        const submissions = [];
        if (raceSettings) {
            await page.route('**/api/roleplay/group/submit', async route => {
                const body = route.request().postDataJSON();
                if (!submissions.length) {
                    // Move the real saved revision after the browser captured its proof.
                    await page.evaluate(async () => {
                        // An unchanged body is not uploaded again, so change a setting the turn does not read.
                        (await import('/scripts/extensions.js')).extension_settings.raceTest = Date.now();
                        if (!await (await import('/script.js')).saveSettings(0, { returnResult: true })) throw new Error('The racing settings save failed.');
                    });
                }
                const response = await route.fetch();
                submissions.push({ body, status: response.status() });
                await route.fulfill({ response });
            });
        }
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit') && (!raceSettings || response.status() === 202));
        await page.locator('#send_textarea').fill('Tell the group about the moon.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const accepted = await response.json();
        if (raceSettings) {
            expect(submissions.map(entry => entry.status)).toEqual([409, 202]);
            expect(submissions[1].body).toEqual({ ...submissions[0].body, acknowledgement: submissions[1].body.acknowledgement });
            expect(submissions[1].body.acknowledgement.settingsRevision).toBeGreaterThan(submissions[0].body.acknowledgement.settingsRevision);
        }
        await expect.poll(() => app.provider.calls.length).toBe(1);
        await closeEveryPage(browser);
        await app.release();
        await fixture.account.settled(accepted.jobId);
        const rows = await readRows(fixture.file);
        expect(rows.some(row => row.is_user && row.mes === 'Tell the group about the moon.')).toBe(true);
        expect(rows.at(-1).mes).toBe(ANSWER);
        expect(rows.at(-1).is_user).toBe(false);
        expect(app.provider.calls).toHaveLength(1);
        const reopened = await openGroup(fixture);
        await expect(reopened.locator('#chat .mes').last()).toContainText(ANSWER);
        expect(app.provider.calls).toHaveLength(1);
    });
}

for (const [viewport, phone] of [['desktop', false], ['phone', true]]) {
    test(`${viewport} group reply with eleven Companions appears without reopening the chat`, async ({ app }) => {
        const fixture = await prepare(app, phone, 11);
        const page = await openGroup(fixture);
        const saves = [];
        page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith('/api/chats/group/save')) {
                // Integrity tokens and the save chain's receipt of the previous write change on every save.
                const volatile = (key, value) => key === 'integrity' || key === 'operationKey' || (key === 'source' && value?.instanceId) ? undefined : value;
                saves.push(JSON.stringify(JSON.parse(request.postData() ?? 'null'), volatile));
            }
        });
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
        await page.locator('#send_textarea').fill('Keep this group chat open while replying.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const accepted = await response.json();
        // Each save before the submission must carry something new; a repeat only delays the reply.
        expect(saves.length).toBeGreaterThan(0);
        expect(new Set(saves).size).toBe(saves.length);
        await expect.poll(() => app.provider.calls.length).toBe(1);
        await expect(page.locator(PREVIEW)).toBeVisible({ timeout: 15000 });
        await app.release();
        await fixture.account.settled(accepted.jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        await expect(page.locator(PREVIEW)).toHaveCount(0);
        expect((await readRows(fixture.file)).at(-1).mes).toBe(ANSWER);
        expect(app.provider.calls).toHaveLength(1);
    });

    test(`${viewport} group refusal shows the server reason and allows a fresh send without duplicate requests`, async ({ app }) => {
        const fixture = await prepare(app, phone);
        const page = await openGroup(fixture);
        const reason = 'This complete workflow cannot fit inside its protected chat capacity.';
        let refusedRequests = 0;
        await page.route('**/api/roleplay/group/submit', async route => {
            refusedRequests++;
            await route.fulfill({ status: 507, json: { error: reason, code: 'ROLEPLAY_WORKFLOW_CAPACITY' } });
        });
        const refusal = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
        await page.locator('#send_textarea').fill('This question is saved even if the reply is refused.');
        await startNativeReply(page);
        expect((await refusal).status()).toBe(507);
        await expect(page.locator('.toast-error')).toContainText(reason);
        await expect(page.locator('.toast-error .toast-title')).toHaveText('Group reply failed');
        await expect.poll(() => page.evaluate(async () => {
            const core = await import('/script.js');
            const groups = await import('/scripts/group-chats.js');
            return core.is_send_press || groups.is_group_generating;
        })).toBe(false);
        expect(refusedRequests).toBe(1);
        expect(app.provider.calls).toHaveLength(0);
        expect((await readRows(fixture.file)).filter(row => row.is_user)).toHaveLength(1);

        await page.unroute('**/api/roleplay/group/submit');
        const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
        await page.locator('#send_textarea').fill('Please answer this new question.');
        await startNativeReply(page);
        const response = await submitted;
        expect(response.status(), await response.text()).toBe(202);
        const accepted = await response.json();
        await app.release();
        await fixture.account.settled(accepted.jobId);
        await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
        const rows = await readRows(fixture.file);
        expect(rows.filter(row => row.is_user)).toHaveLength(2);
        expect(rows.at(-1).mes).toBe(ANSWER);
        expect(app.provider.calls).toHaveLength(1);
    });
}

test('stopping a group submission does not show a late refusal as a new error', async ({ app }) => {
    const fixture = await prepare(app, false);
    const page = await openGroup(fixture);
    let releaseRefusal;
    const held = new Promise(resolve => { releaseRefusal = resolve; });
    await page.route('**/api/roleplay/group/submit', async route => {
        await held;
        await route.fulfill({ status: 507, json: { error: 'The cancelled submission was refused.' } });
    });
    const requested = page.waitForRequest(request => request.url().endsWith('/api/roleplay/group/submit'));
    const response = page.waitForResponse(result => result.url().endsWith('/api/roleplay/group/submit'));
    await page.locator('#send_textarea').fill('Stop before the refusal returns.');
    await startNativeReply(page);
    await requested;
    expect(await page.evaluate(async () => (await import('/script.js')).stopGeneration())).toBe(true);
    releaseRefusal();
    expect((await response).status()).toBe(507);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating)).toBe(false);
    await expect(page.locator('.toast-error')).toHaveCount(0);
    expect(app.provider.calls).toHaveLength(0);
    expect((await readRows(fixture.file)).filter(row => row.is_user)).toHaveLength(1);
});

test('a native group reply runs its automatic Companion once, not again in the browser', async ({ app }) => {
    const fixture = await prepare(app, false, 1, 'auto');
    const page = await openGroup(fixture);
    const browserGenerations = [];
    page.on('request', request => {
        if (request.url().endsWith('/api/backends/chat-completions/generate')) browserGenerations.push(request.url());
    });
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
    await page.locator('#send_textarea').fill('Write one reply and one Companion note.');
    await startNativeReply(page);
    const response = await submitted;
    expect(response.status(), await response.text()).toBe(202);
    const accepted = await response.json();
    await app.release();
    await fixture.account.settled(accepted.jobId);
    await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
    // Cross the normal post-generation recovery window, which must not rerun saved server work.
    await delay(7200);
    expect(browserGenerations).toHaveLength(0);
    expect(app.provider.calls).toHaveLength(2);
});

test('a native group reply sent while a new account is still setting up keeps its Companion', async ({ app }) => {
    const fixture = await prepare(app, false, 1, 'auto');
    const catalogue = Promise.withResolvers();
    const releaseCatalogue = Promise.withResolvers();
    await fixture.account.context.route(url => url.pathname.endsWith('/in-chat-agents/templates/index.json'), async route => {
        catalogue.resolve();
        await releaseCatalogue.promise;
        await route.continue();
    });
    // Start from the group composer without detouring through the unrelated Home tour.
    let page;
    let submitted;
    try {
        page = await fixture.account.open({ workspace: false, readyTimeout: 60000, skipTour: false, waitForFirstStart: false });
        await page.evaluate(async id => {
            const groups = await import('/scripts/group-chats.js');
            await groups.openGroupById(id);
        }, fixture.group.id);
        await expect(page.locator('#send_textarea')).toBeVisible();
        await catalogue.promise;
        await page.locator('#send_textarea').fill('Write one reply and one Companion note.');
        submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/group/submit'));
        const pendingAtSend = await page.evaluate(async () => {
            const core = await import('/script.js');
            const setup = await import('/scripts/settings-setup.js');
            const pending = setup.getPendingSettingsSetupTaskNames();
            void core.Generate('normal', { skipNativeRoleplay: false });
            return pending;
        });
        expect(pendingAtSend).toContain('in-chat-agents first start');
    } finally {
        releaseCatalogue.resolve();
    }
    const response = await submitted;
    expect(response.status(), await response.text()).toBe(202);
    const accepted = await response.json();
    // The reply is held until the setup has saved, so a reply sent too early sees it land.
    await waitForAgentsFirstStart(page);
    await app.release();
    await fixture.account.settled(accepted.jobId);
    await expect(page.locator('#chat .mes').last()).toContainText(ANSWER);
    await expect.poll(() => app.provider.calls.length).toBe(2);
    await expect(page.getByText('Agents did not finish')).toHaveCount(0);
});
