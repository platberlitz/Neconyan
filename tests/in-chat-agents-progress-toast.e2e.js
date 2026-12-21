/* global document, window, getComputedStyle, localStorage */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';
import { startNativeReply } from './native-roleplay-helpers.js';

test.setTimeout(180000);

const MAIN_REPLY = 'The kettle clicks off and the kitchen fills with steam.';
const REPLIES = {
    [MODEL]: MAIN_REPLY,
    'polish-model': 'The kettle clicks off, and soft steam fills the kitchen.',
    'tone-model': 'The kettle clicks off and the little kitchen fills with warm steam.',
    'grammar-model': MAIN_REPLY,
    'scout-model': 'Scout note: the window is fogged over.',
    'mood-model': 'Mood note: calm and cosy.',
};
const MERGED_REPLY = 'The kettle clicks off, and warm, soft steam fills the little kitchen.';
const modelReply = body => ({ choices: [{ message: { role: 'assistant', content: REPLIES[body.model] ?? MAIN_REPLY }, finish_reason: 'stop' }] });

function profile(app, id, model) {
    return { id, name: `${id} fixture`, api: 'custom', mode: 'cc', model, 'api-url': app.provider.url };
}

async function writeAgents(app, single = false) {
    const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(directory, { recursive: true });
    const postGen = [['polish', 'Prose Polish'], ['tone', 'Tone Match'], ['grammar', 'Grammar'], ['broken', 'Fact Check']].map(([id, name], order) => ({
        id, name, enabled: true, phase: 'post', order, prompt: `${name}: revise the reply.`, connectionProfile: id,
        postProcess: { enabled: false, promptTransformEnabled: true, promptTransformMode: 'rewrite' },
    }));
    const companions = [['scout', 'Scene Scout'], ['mood', 'Mood Notes']].map(([id, name]) => ({
        id, name, enabled: true, category: 'companion', execution: 'companion', prompt: `${name}: write a short note.`,
        connectionProfile: id, companion: { trigger: 'auto', displayMode: 'card', includeWorldInfo: false },
    }));
    for (const agent of [...postGen, ...companions]) {
        if (single) agent.connectionProfile = agent.companion ? 'scout' : 'polish';
        await fs.writeFile(path.join(directory, `${agent.id}.json`), JSON.stringify(agent));
    }
}

async function openProgressFixture(app, { phone, contextOptions, single = false } = {}) {
    const mode = single ? 'single' : 'parallel';
    app.provider.mode.reply = body => {
        if (single && body.model === 'polish-model') return { choices: [{ message: { role: 'assistant', content: `<<<reply>>>${MERGED_REPLY}<<<end:reply>>>` }, finish_reason: 'stop' }] };
        if (single && body.model === 'scout-model') {
            const content = ['scout', 'mood'].map(id => `<<<companion:${id}>>>\n${REPLIES[`${id}-model`]}\n<<<end:${id}>>>`).join('\n');
            return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
        }
        const merged = JSON.stringify(body.messages ?? '').includes('Combine parallel edits');
        return { choices: [{ message: { role: 'assistant', content: merged ? MERGED_REPLY : REPLIES[body.model] ?? MAIN_REPLY }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ phone, activeConnection: true, ...(contextOptions ? { contextOptions } : {}), configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles.push(
            profile(app, 'polish', 'polish-model'), profile(app, 'tone', 'tone-model'), profile(app, 'grammar', 'grammar-model'),
            profile(app, 'broken', 'broken-model'), profile(app, 'scout', 'scout-model'), profile(app, 'mood', 'mood-model'));
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            trackerCompanionAutoLoopVersion: 4, connectionProfile: 'polish', appendAgentsExecutionMode: mode,
            companionExecutionMode: mode, companionConcurrentWithPostGen: true, promptTransformShowNotifications: true } };
    } });
    await writeAgents(app, single);
    const page = await account.open({ workspace: false });
    const gates = new Map();
    const gate = key => {
        if (!gates.has(key)) {
            let open;
            gates.set(key, { promise: new Promise(resolve => { open = resolve; }), open, seen: false });
        }
        return gates.get(key);
    };
    for (const key of ['polish-model', 'scout-model', 'synthesis']) gate(key);
    await page.route('**/api/backends/chat-completions/generate', async route => {
        const body = route.request().postDataJSON() ?? {};
        const key = JSON.stringify(body.messages ?? '').includes('Combine parallel edits') ? 'synthesis' : body.model;
        if (key === 'broken-model') {
            return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Fixture provider is down' } }) });
        }
        if (gates.has(key)) {
            gates.get(key).seen = true;
            await gates.get(key).promise;
        }
        return route.continue();
    });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    return { account, page, release: key => gate(key).open(), seen: key => gate(key).seen };
}

function chipStatuses(toast) {
    return toast.locator('.ica--progress-chip').evaluateAll(chips => Object.fromEntries(chips.map(chip => [chip.querySelector('.ica--progress-name').textContent, chip.dataset.status])));
}

async function measureFit(page) {
    return page.evaluate(() => [...document.querySelectorAll('#toast-container > .ica--progress-toast')].map(toast => {
        const box = toast.getBoundingClientRect();
        const clipped = [...toast.querySelectorAll('.ica--progress-chip, .ica--progress-name, .ica--progress-title')]
            .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent);
        const close = toast.querySelector('.ica--progress-close').getBoundingClientRect();
        return { left: box.left, right: box.right, viewport: window.innerWidth, clipped, close: [Math.round(close.width), Math.round(close.height)] };
    }));
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} One prompt shows every name while each group shares a request`, async ({ app }) => {
        // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
        const { page, release } = await openProgressFixture(app, { phone, single: true });
        const requests = [];
        page.on('request', request => {
            if (request.url().endsWith('/api/backends/chat-completions/generate')) requests.push(request.postDataJSON().model);
        });
        await page.locator('#send_textarea').fill('Put the kettle on, please.');
        await page.locator('#send_textarea').press('Enter');
        const post = page.locator('.ica--progress-toast[data-agent-progress-key^="post-gen:"]');
        const companions = page.locator('.ica--progress-toast[data-agent-progress-key^="companion:"]');
        await expect.poll(() => chipStatuses(post)).toEqual({ 'Prose Polish': 'running', 'Tone Match': 'running', Grammar: 'running', 'Fact Check': 'running' });
        await expect.poll(() => chipStatuses(companions)).toEqual({ 'Scene Scout': 'running', 'Mood Notes': 'running' });
        release('polish-model');
        await expect(post).toHaveAttribute('data-phase', 'done');
        await expect(post.locator('.ica--progress-count')).toHaveText('4/4');
        await expect(companions.locator('.ica--progress-count')).toHaveText('0/2');
        release('scout-model');
        await expect(companions).toHaveAttribute('data-phase', 'done');
        await expect.poll(() => page.evaluate(async () => {
            const message = (await import('/script.js')).chat.at(-1);
            const notes = message.extra?.inChatAgentCompanionResults;
            return [message.mes, notes?.scout?.status, notes?.mood?.status];
        })).toEqual([MERGED_REPLY, 'done', 'done']);
        expect(requests.filter(model => model !== MODEL).sort()).toEqual(['polish-model', 'scout-model']);
    });

    test(`${viewport} Agent changes and Companion agents progress toasts follow a reply`, async ({ app }) => {
        // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
        const { page, release, seen } = await openProgressFixture(app, { phone });
        await page.locator('#send_textarea').fill('Put the kettle on, please.');
        await page.locator('#send_textarea').press('Enter');

        const postGen = page.locator('#toast-container > .ica--progress-toast[data-agent-progress-key^="post-gen:"]');
        const companions = page.locator('#toast-container > .ica--progress-toast[data-agent-progress-key^="companion:"]');
        await expect(postGen).toBeVisible();
        await expect(companions).toBeVisible();
        await expect(postGen.locator('.ica--progress-title')).toHaveText('Agent changes');
        await expect(companions.locator('.ica--progress-title')).toHaveText('Companion agents');

        await expect.poll(() => chipStatuses(postGen)).toEqual({
            'Prose Polish': 'running', 'Tone Match': 'changed', Grammar: 'unchanged', 'Fact Check': 'error',
        });
        await expect.poll(() => chipStatuses(companions)).toEqual({ 'Scene Scout': 'running', 'Mood Notes': 'done' });
        await expect(postGen.locator('.ica--progress-chip[data-status="unchanged"] .ica--progress-glyph')).toHaveText('–');
        await expect(postGen.locator('.ica--progress-chip[data-status="error"] .ica--progress-glyph')).toHaveText('!');
        await expect(postGen.locator('.ica--progress-count')).toHaveText('3/4');
        await expect(postGen.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '3');
        expect(seen('polish-model')).toBe(true);

        const fit = await measureFit(page);
        expect(fit).toHaveLength(2);
        for (const toast of fit) {
            expect(toast.left).toBeGreaterThanOrEqual(0);
            expect(toast.right).toBeLessThanOrEqual(toast.viewport);
            expect(toast.clipped).toEqual([]);
            expect(toast.close).toEqual(phone ? [44, 44] : [28, 28]);
        }

        release('polish-model');
        await expect(postGen).toHaveAttribute('data-phase', 'combining');
        await expect(postGen.locator('.ica--progress-phase')).toHaveText('Combining');
        await expect(postGen.locator('.ica--progress-count')).toHaveText('4/4');
        const tones = await postGen.evaluate(toast => ({
            stripe: getComputedStyle(toast.querySelector('.ica--progress-stripe')).backgroundColor,
            accent: getComputedStyle(toast.querySelector('.ica--progress-chip[data-status="running"], .ica--progress-title')).color,
            done: getComputedStyle(toast).getPropertyValue('--ica-progress-done').trim(),
        }));
        expect(tones.stripe).toMatch(/\S/);
        expect(tones.stripe).not.toBe(tones.done);

        release('synthesis');
        await expect(postGen).toHaveAttribute('data-phase', 'done');
        await expect(postGen).toHaveCount(0, { timeout: 5000 });
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).chat.at(-1).mes)).toBe(MERGED_REPLY);

        await companions.locator('.ica--progress-close').click();
        await expect(companions).toHaveCount(0);
        release('scout-model');
        await expect.poll(() => page.evaluate(async () => {
            const message = (await import('/script.js')).chat.at(-1);
            return message.extra?.inChatAgentCompanionResults?.scout?.status;
        })).toBe('done');
        await expect(page.locator('#toast-container > .ica--progress-toast')).toHaveCount(0);
    });
}

test('desktop Companion agents progress toast follows a server Roleplay reply', async ({ app }) => {
    // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
    app.provider.mode.hold = ['scout-model', 'mood-model'];
    app.provider.mode.reply = modelReply;
    const account = await app.account({ activeConnection: true, configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles.push(profile(app, 'scout', 'scout-model'), profile(app, 'mood', 'mood-model'));
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            trackerCompanionAutoLoopVersion: 4, connectionProfile: 'durable', companionExecutionMode: 'parallel',
            companionConcurrentWithPostGen: true, promptTransformShowNotifications: true } };
    } });
    const directory = path.join(app.dataRoot, 'default-user', 'InChatAgents');
    await fs.mkdir(directory, { recursive: true });
    for (const [id, name] of [['scout', 'Scene Scout'], ['mood', 'Mood Notes']]) {
        await fs.writeFile(path.join(directory, `${id}.json`), JSON.stringify({ id, name, enabled: true, category: 'companion',
            execution: 'companion', prompt: `${name}: write a short note.`, connectionProfile: id,
            companion: { trigger: 'auto', displayMode: 'card', includeWorldInfo: false } }));
    }
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);

    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('Put the kettle on, please.');
    await startNativeReply(page);
    const { jobId } = await (await submitted).json();
    const toasts = page.locator('#toast-container > .ica--progress-toast');
    const companions = toasts.and(page.locator(`[data-agent-progress-key="companion:job:${jobId}"]`));
    try {
        await expect(page.locator('#neconyan-roleplay-preview .ica--companion-pending')).toHaveCount(2);
        await expect(companions).toBeVisible();
        await expect(toasts).toHaveCount(1);
        await expect(companions.locator('.ica--progress-title')).toHaveText('Companion agents');
        await expect.poll(() => chipStatuses(companions)).toEqual({ 'Scene Scout': 'running', 'Mood Notes': 'running' });
        await expect(companions.locator('.ica--progress-count')).toHaveText('0/2');
        expect(await companions.locator('.ica--progress-chip[data-status="running"]').first().evaluate(chip => getComputedStyle(chip).borderTopStyle)).toBe('dashed');
        expect(app.provider.calls.filter(call => ['scout-model', 'mood-model'].includes(call.model) && call.completedAt === null)).toHaveLength(2);

        await app.release();
        await expect(companions).toHaveAttribute('data-phase', 'done');
        await expect.poll(() => chipStatuses(companions)).toEqual({ 'Scene Scout': 'done', 'Mood Notes': 'done' });
        await expect(companions.locator('.ica--progress-count')).toHaveText('2/2');
        await expect(companions).toHaveCount(0, { timeout: 5000 });
    } finally {
        await app.release();
    }
    await account.settled(jobId);
    await expect(page.locator('#neconyan-roleplay-preview')).toHaveCount(0);
    await expect(page.locator('#chat .mes[mesid]').last()).toContainText(MAIN_REPLY);
    await expect(page.locator('#chat .mes[mesid]').last().locator('.ica--companion-ledger')).toContainText('Mood note: calm and cosy.');
    await expect(toasts).toHaveCount(0);
});

const COLLAPSED_KEY = 'neconyan-agent-progress-collapsed';

async function showSixteenAgents(page, { kind = 'companion', title = 'Companion agents', key = 'fixture:sixteen' } = {}) {
    await page.evaluate(async ({ kind, title, key }) => {
        const toast = await import('/scripts/extensions/in-chat-agents/agent-progress-toast.js');
        const names = ['Scene Scout', 'Mood Notes', 'Weather Watch', 'Inventory', 'Relationship Ledger', 'Timeline', 'Location Map', 'Outfit Tracker',
            'Plot Threads', 'Secrets', 'Health', 'Quest Log', 'Lore Keeper', 'Name Book', 'Clock', 'Narrator Notes'];
        const controller = toast.showAgentProgressToast({ key, kind, title, agents: names.map((name, index) => ({ id: `agent-${index}`, name })) });
        names.forEach((_, index) => index < 11 ? controller.setStatus(`agent-${index}`, 'done') : controller.markRunning(`agent-${index}`));
        window.__sixteen = controller;
    }, { kind, title, key });
    return page.locator(`#toast-container > .ica--progress-toast[data-agent-progress-key="${key}"]`);
}

async function measureCollapsedRow(toast) {
    return toast.evaluate(node => {
        const box = element => element.getBoundingClientRect();
        const root = node.querySelector('.ica--progress');
        // The chevron stands in for its button: on phones the button's 44px target reaches back over the folded bar on purpose.
        const parts = ['title', 'phase', 'track', 'count', 'chevron', 'close'].map(part => [part, node.querySelector(`.ica--progress-${part}`)]);
        const rects = Object.fromEntries(parts.filter(([, element]) => element && element.getClientRects().length).map(([part, element]) => [part, box(element)]));
        const centre = rect => rect.top + rect.height / 2;
        return {
            height: Math.round(box(node).height),
            right: box(node).right,
            viewport: window.innerWidth,
            track: Math.round(rects.track?.width ?? 0),
            rowAligned: Object.values(rects).every(rect => Math.abs(centre(rect) - centre(rects.title)) <= 3),
            overlaps: Object.entries(rects).flatMap(([a, ra], i, all) => all.slice(i + 1)
                .filter(([, rb]) => ra.left < rb.right - 0.5 && rb.left < ra.right - 0.5).map(([b]) => `${a}/${b}`)),
            clipped: ['title', 'phase', 'count'].map(part => node.querySelector(`.ica--progress-${part}`))
                .filter(element => element && element.getClientRects().length && element.scrollWidth > element.clientWidth + 1).map(element => element.className),
            chips: root.querySelector('.ica--progress-drawer').getBoundingClientRect().height,
            toggle: [Math.round(box(node.querySelector('.ica--progress-toggle')).width), Math.round(box(node.querySelector('.ica--progress-toggle')).height)],
        };
    });
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`${viewport} Agent progress card folds 16 Agents into one remembered row`, async ({ app }) => {
        // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
        test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
        const account = await app.account({ phone, activeConnection: true });
        const page = await account.open({ workspace: false });
        const toast = await showSixteenAgents(page);
        const toggle = toast.locator('.ica--progress-toggle');
        await expect(toast.locator('.ica--progress-chip')).toHaveCount(16);
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(toggle).toHaveAttribute('aria-label', 'Agent list');
        await expect(toggle).toHaveAttribute('title', 'Hide Agent list');
        const controls = await toggle.getAttribute('aria-controls');
        await expect(toast.locator(`#${controls}`)).toHaveClass(/ica--progress-chips/);
        const expanded = await toast.evaluate(node => node.getBoundingClientRect().height);

        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(toggle).toHaveAttribute('title', 'Show Agent list');
        await expect(toast.locator('.ica--progress-drawer')).toHaveAttribute('aria-hidden', 'true');
        await expect(toast.locator('.ica--progress-chips')).toBeHidden();
        expect(await page.evaluate(key => localStorage.getItem(key), COLLAPSED_KEY)).toBe('1');
        const row = await measureCollapsedRow(toast);
        expect(row.height).toBeLessThan(Math.min(72, expanded / 2));
        expect(row.rowAligned).toBe(true);
        expect(row.overlaps).toEqual([]);
        expect(row.clipped).toEqual([]);
        expect(row.right).toBeLessThanOrEqual(row.viewport);
        expect(row.track).toBeGreaterThanOrEqual(48);
        expect(row.chips).toBe(0);
        expect(row.toggle).toEqual(phone ? [44, 44] : [28, 28]);
        await expect(toast.locator('.ica--progress-count')).toHaveText('11/16');
        await expect(toast.locator('.ica--progress-count')).toBeVisible();

        await page.evaluate(() => { for (let index = 11; index < 14; index += 1) window.__sixteen.setStatus(`agent-${index}`, 'done'); });
        await expect(toast.locator('.ica--progress-count')).toHaveText('14/16');
        await expect(toast.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '14');

        await toggle.focus();
        await page.keyboard.press('Enter');
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(toast.locator('.ica--progress-chips')).toBeVisible();
        await page.keyboard.press('Space');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');

        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        const again = await showSixteenAgents(page, { kind: 'post-gen', title: 'Agent changes', key: 'fixture:combining' });
        await expect(again.locator('.ica--progress-toggle')).toHaveAttribute('aria-expanded', 'false');
        await page.evaluate(() => window.__sixteen.setCombining(true));
        await expect(again.locator('.ica--progress-phase')).toHaveText('Combining');
        const combining = await measureCollapsedRow(again);
        expect(combining.rowAligned).toBe(true);
        expect(combining.overlaps).toEqual([]);
        expect(combining.clipped).toEqual([]);
        expect(combining.track).toBeGreaterThanOrEqual(48);
        await again.locator('.ica--progress-close').click();
        await expect(again).toHaveCount(0);
    });
}

test('phone Agent changes follow a server Roleplay reply beside Companion agents', async ({ app }) => {
    // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
    const isSynthesis = call => JSON.stringify(call?.messages ?? '').includes('Combine parallel edits');
    const holds = { agents: true, synthesis: true };
    Object.defineProperty(app.provider.mode, 'hold', {
        configurable: true,
        get() {
            const call = app.provider.calls.at(-1);
            if (isSynthesis(call)) return holds.synthesis ? [call.model] : [];
            return holds.agents ? ['polish-model', 'scout-model'] : [];
        },
        set() {},
    });
    app.provider.mode.reply = body => {
        const content = isSynthesis(body) ? MERGED_REPLY : body.model === 'broken-model' ? '' : REPLIES[body.model] ?? MAIN_REPLY;
        return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ phone: true, activeConnection: true, configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles.push(
            profile(app, 'polish', 'polish-model'), profile(app, 'tone', 'tone-model'), profile(app, 'grammar', 'grammar-model'),
            profile(app, 'broken', 'broken-model'), profile(app, 'scout', 'scout-model'), profile(app, 'mood', 'mood-model'));
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            trackerCompanionAutoLoopVersion: 4, connectionProfile: 'durable', appendAgentsExecutionMode: 'parallel',
            companionExecutionMode: 'parallel', companionConcurrentWithPostGen: true, promptTransformShowNotifications: true } };
    } });
    await writeAgents(app);
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);

    const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
    await page.locator('#send_textarea').fill('Put the kettle on, please.');
    await startNativeReply(page);
    const { jobId } = await (await submitted).json();
    const toasts = page.locator('#toast-container > .ica--progress-toast');
    const postGen = toasts.and(page.locator(`[data-agent-progress-key="post-gen:job:${jobId}"]`));
    const companions = toasts.and(page.locator(`[data-agent-progress-key="companion:job:${jobId}"]`));
    try {
        await expect(postGen).toBeVisible();
        await expect(postGen.locator('.ica--progress-title')).toHaveText('Agent changes');
        await expect.poll(() => chipStatuses(postGen)).toEqual({
            'Prose Polish': 'running', 'Tone Match': 'changed', Grammar: 'unchanged', 'Fact Check': 'warning',
        });
        await expect(postGen.locator('.ica--progress-count')).toHaveText('3/4');
        await expect(companions).toBeVisible();
        await expect(toasts).toHaveCount(2);

        await postGen.locator('.ica--progress-toggle').tap();
        await expect(postGen.locator('.ica--progress-toggle')).toHaveAttribute('aria-expanded', 'false');
        await expect(companions.locator('.ica--progress-toggle')).toHaveAttribute('aria-expanded', 'false');
        expect((await measureCollapsedRow(postGen)).overlaps).toEqual([]);

        holds.agents = false;
        await app.release();
        await expect(postGen).toHaveAttribute('data-phase', 'combining');
        await expect(postGen.locator('.ica--progress-phase')).toHaveText('Combining');
        await expect(postGen.locator('.ica--progress-count')).toHaveText('4/4');
        const combining = await measureCollapsedRow(postGen);
        expect(combining.overlaps).toEqual([]);
        expect(combining.clipped).toEqual([]);
        expect(combining.track).toBeGreaterThanOrEqual(48);
        expect(app.provider.calls.filter(call => isSynthesis(call) && call.completedAt === null)).toHaveLength(1);
        await expect(toasts).toHaveCount(2);

        // Opened again with Combining showing, the long title still fits beside both buttons.
        await postGen.locator('.ica--progress-toggle').tap();
        await expect(postGen.locator('.ica--progress-toggle')).toHaveAttribute('aria-expanded', 'true');
        expect(await postGen.locator('.ica--progress-title').evaluate(title => title.scrollWidth - title.clientWidth)).toBeLessThanOrEqual(1);

        // The tapped card still closes by itself after Done: a tap is not a hover or keyboard focus.
        holds.synthesis = false;
        await app.release();
        await expect(postGen).toHaveAttribute('data-phase', 'done');
        await expect(postGen).toHaveCount(0, { timeout: 5000 });
    } finally {
        holds.agents = false;
        holds.synthesis = false;
        await app.release();
    }
    await account.settled(jobId);
    await expect(page.locator('#chat .mes[mesid]').last()).toContainText(MERGED_REPLY);
    await expect(toasts).toHaveCount(0, { timeout: 5000 });
});
