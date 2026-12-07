/* global document, window, getComputedStyle */
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { test, MODEL } from './neconyan-conversation-durable-fixture.js';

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

function profile(app, id, model) {
    return { id, name: `${id} fixture`, api: 'custom', mode: 'cc', model, 'api-url': app.provider.url };
}

async function writeAgents(app) {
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
    for (const agent of [...postGen, ...companions]) await fs.writeFile(path.join(directory, `${agent.id}.json`), JSON.stringify(agent));
}

async function openProgressFixture(app, { phone, contextOptions } = {}) {
    app.provider.mode.reply = body => {
        const merged = JSON.stringify(body.messages ?? '').includes('Combine parallel edits');
        return { choices: [{ message: { role: 'assistant', content: merged ? MERGED_REPLY : REPLIES[body.model] ?? MAIN_REPLY }, finish_reason: 'stop' }] };
    };
    const account = await app.account({ phone, activeConnection: true, ...(contextOptions ? { contextOptions } : {}), configureSettings(saved) {
        saved.extension_settings.connectionManager.profiles.push(
            profile(app, 'polish', 'polish-model'), profile(app, 'tone', 'tone-model'), profile(app, 'grammar', 'grammar-model'),
            profile(app, 'broken', 'broken-model'), profile(app, 'scout', 'scout-model'), profile(app, 'mood', 'mood-model'));
        saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, separateRecentChats: false,
            trackerCompanionAutoLoopVersion: 4, connectionProfile: 'polish', appendAgentsExecutionMode: 'parallel',
            companionExecutionMode: 'parallel', companionConcurrentWithPostGen: true, promptTransformShowNotifications: true } };
    } });
    await writeAgents(app);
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
