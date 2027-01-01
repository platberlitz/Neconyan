/* global window, document */
import { expect, test } from '@playwright/test';

const historyName = 'Send note history';
const AGENT_LIST_TAB_KEY = 'ica--agent-list-tab';

async function readSavedAgentListTab(page) {
    return page.evaluate(key => {
        const context = window.SillyTavern?.getContext?.();
        const account = context?.accountStorage?.getItem?.(key) ?? null;
        const local = Object.fromEntries(
            Object.keys(window.localStorage)
                .filter(storageKey => storageKey.startsWith('ica--ui:') && storageKey.includes(`"${key}"`))
                .map(storageKey => [storageKey, window.localStorage.getItem(storageKey)]),
        );
        return { account, local };
    }, AGENT_LIST_TAB_KEY);
}

async function restoreSavedAgentListTab(page, saved) {
    if (!saved || page.isClosed()) return;
    await page.waitForFunction(
        () => Boolean(window.SillyTavern?.getContext?.()?.accountStorage) && document.body.classList.contains('neconyan-rail-ready'),
        undefined,
        { timeout: 10000 },
    );
    const restored = await page.evaluate(async ({ key, saved }) => {
        for (const storageKey of Object.keys(window.localStorage)) {
            if (storageKey.startsWith('ica--ui:') && storageKey.includes(`"${key}"`)) {
                window.localStorage.removeItem(storageKey);
            }
        }
        for (const [storageKey, value] of Object.entries(saved.local || {})) {
            if (value !== null) window.localStorage.setItem(storageKey, value);
        }
        const storage = window.SillyTavern?.getContext?.()?.accountStorage;
        if (!storage) return false;
        if (saved.account === null) storage.removeItem(key);
        else storage.setItem(key, saved.account);
        const { saveSettings } = await import('/script.js');
        const ok = await saveSettings(0, { returnResult: true });
        return ok && (storage.getItem(key) ?? null) === saved.account;
    }, { key: AGENT_LIST_TAB_KEY, saved });
    expect(restored, 'restore saved Agents list tab filter').toBe(true);
}

async function openCardConnections(card) {
    const links = card.locator('.ica--companion-quick-links');
    if (!await links.evaluate(details => details.open)) await links.locator(':scope > summary').click();
    await expect(card.locator('.ica--companion-quick-groups')).toBeVisible();
}

async function searchForAgent(page, text, agentId) {
    await page.locator('#ica--search').fill(text);
    const cards = page.locator('#ica--agentList .ica--agent-card');
    await expect(page.locator(`#ica--agentList .ica--agent-card[data-agent-id="${agentId}"]`)).toBeVisible();
    await expect(cards).toHaveCount(1);
}

test.use({ serviceWorkers: 'block', actionTimeout: 15000 });
test.setTimeout(180000);

for (const width of [393, 1280]) {
    test.describe(`Agent shortcuts at ${width}px`, () => {
        test.use({ viewport: { width, height: width === 393 ? 852 : 900 }, hasTouch: width === 393, isMobile: width === 393 });
        test('bulk companion targets preserve choices, validate selection and persist chosen or all companions', async ({ page }, info) => {
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
            const skip = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skip.isVisible()) await skip.click();
            const prefix = `targets-${width}-${Date.now()}`;
            const ids = ['rewrite', 'both', 'pre', 'tool', 'scene', 'story'].map(suffix => `${prefix}-${suffix}`);
            const readAgents = () => page.evaluate(async ids => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                return ids.map(id => store.getAgentById(id));
            }, ids);
            const openPicker = async () => {
                if (!await page.locator('#ica--bulkBar').isVisible()) await page.locator('#ica--selectMode').click();
                await page.locator('#ica--bulkSelectAll').click();
                const more = page.locator('#ica--bulkBar details');
                if (!await more.evaluate(details => details.open)) await more.locator('summary').click();
                await page.locator('#ica--bulkEnableOnCompanions').click();
            };
            const dialog = page.getByRole('dialog', { name: 'On Companions', exact: true });
            const mode = dialog.getByLabel('Companions to change', { exact: true });
            const savedAgentListTab = await readSavedAgentListTab(page);
            try {
                await page.evaluate(async ({ ids, prefix }) => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    const names = ['Polish prose', 'Check continuity', 'Before reply', 'Utility tool', 'Scene notes', 'Story notes'];
                    for (const [i, id] of ids.entries()) {
                        await store.saveAgent({ ...store.createDefaultAgent(), id, name: names[i], tags: [prefix],
                            phase: i === 1 ? 'both' : i === 2 ? 'pre' : 'post', category: i === 3 ? 'tool' : 'custom',
                            execution: i >= 4 ? 'companion' : 'inline', enabled: false,
                            sourceTemplateId: i === 4 ? `${prefix}-template` : '',
                            conditions: { runOnCompanionOutputs: i === 1, companionOutputTargetAgentIds: i === 0 ? [`${prefix}-template`, 'unavailable-companion'] : i === 1 ? [ids[5]] : [] },
                        });
                    }
                    window.NeconyanShell.openTab('left', 'agents');
                }, { ids, prefix });
                await expect(page.locator('#ica--settings')).toBeVisible();
                await page.locator('#ica--agentTabs [data-tab="all"]').click();
                await page.locator('#ica--search').fill(prefix);
                await expect(page.locator('#ica--agentList .ica--agent-card')).toHaveCount(6);
                const original = await readAgents();
                await openPicker();
                await expect(dialog.locator('[data-selection]')).toHaveText('2 after-reply agents selected');
                await mode.selectOption('all');
                await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(await readAgents()).toEqual(original);
                await page.locator('#ica--bulkEnableOnCompanions').click();
                await dialog.getByRole('button', { name: 'Save changes' }).click();
                await expect(dialog).toHaveCount(0);
                const kept = await readAgents();
                expect(kept.slice(0, 2).map(agent => agent.conditions.runOnCompanionOutputs)).toEqual([true, true]);
                expect(kept[0].conditions.companionOutputTargetAgentIds).toEqual([`${prefix}-template`, 'unavailable-companion']);
                expect(kept[1].conditions.companionOutputTargetAgentIds).toEqual([ids[5]]);
                expect(kept.slice(2)).toEqual(original.slice(2));
                await openPicker();
                await mode.selectOption('chosen');
                const list = dialog.getByRole('group', { name: 'Chosen companions', exact: true });
                await expect(list.getByLabel('Scene notes', { exact: true })).toBeChecked();
                await expect(list.getByLabel('Unavailable: unavailable-companion', { exact: true })).toBeChecked();
                await list.getByRole('button', { name: 'Clear shown' }).click();
                await dialog.getByRole('button', { name: 'Save changes' }).click();
                await expect(dialog.getByRole('alert')).toHaveText('Choose at least one companion, or select All companions.');
                expect(await readAgents()).toEqual(kept);
                await list.getByLabel('Find a companion').fill('Scene notes');
                await list.getByRole('button', { name: 'Select shown' }).click();
                await expect(list.locator('input:checked')).toHaveCount(1);
                await list.getByLabel('Find a companion').fill('');
                // An unrelated edit while the picker is open must not be overwritten.
                await page.evaluate(async id => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    await store.saveAgent({ ...store.getAgentById(id), description: 'Changed elsewhere.' });
                }, ids[0]);
                await dialog.getByRole('button', { name: 'Save changes' }).click();
                await expect(dialog.getByRole('alert')).toHaveText('These agents changed. Cancel and reopen settings.');
                await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
                await page.locator('#ica--bulkEnableOnCompanions').click();
                await mode.selectOption('chosen');
                await list.getByRole('button', { name: 'Clear shown' }).click();
                await list.getByLabel('Scene notes', { exact: true }).check();
                const geometry = await dialog.evaluate(root => ({
                    width: root.clientWidth, scroll: root.scrollWidth, document: document.documentElement.scrollWidth,
                    targets: [...root.querySelectorAll('.ica--link-option')].map(row => row.getBoundingClientRect().height),
                }));
                expect(geometry.document).toBeLessThanOrEqual(width + 1);
                expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1);
                expect(geometry.targets.every(height => height >= 44)).toBe(true);
                await page.evaluate(() => window.toastr?.remove());
                await page.screenshot({ path: info.outputPath('companion-targets.png') });
                await dialog.getByRole('button', { name: 'Save changes' }).click();
                await expect(dialog).toHaveCount(0);
                const chosen = await readAgents();
                expect(chosen.slice(0, 2).map(agent => agent.conditions.companionOutputTargetAgentIds)).toEqual([[ids[4]], [ids[4]]]);
                expect(chosen.every(agent => !agent.enabled)).toBe(true);
                expect(chosen.slice(2)).toEqual(original.slice(2));
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
                await expect(page.locator('#ica--settings')).toBeVisible();
                await page.locator('#ica--search').fill(prefix);
                await expect(page.locator('#ica--agentList .ica--agent-card')).toHaveCount(6);
                expect((await readAgents()).slice(0, 2).map(agent => agent.conditions.companionOutputTargetAgentIds)).toEqual([[ids[4]], [ids[4]]]);
                await openPicker();
                await mode.selectOption('all');
                await dialog.getByRole('button', { name: 'Save changes' }).click();
                await expect(dialog).toHaveCount(0);
                expect((await readAgents()).slice(0, 2).map(agent => agent.conditions.companionOutputTargetAgentIds)).toEqual([[], []]);
                expect(errors).toEqual([]);
            } finally {
                try {
                    await page.evaluate(async ids => {
                        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                        for (const id of ids) await store.deleteAgent(id);
                    }, ids);
                } finally {
                    await restoreSavedAgentListTab(page, savedAgentListTab);
                }
            }
        });
        test('history, filtered batches, links and quick settings persist without opening the editor', async ({ page }, info) => {
            const errors = [];
            const timings = {};
            const storageRequests = [];
            page.on('request', request => {
                const path = new URL(request.url()).pathname;
                if (path.startsWith('/api/in-chat-agents/') || path === '/api/settings/get') storageRequests.push(path);
            });
            page.on('pageerror', error => errors.push(error.message));
            await page.route(/\/api\/.*\/(?:generate|generate-quiet)(?:\?|$)/, route => route.fulfill({ status: 503, json: { error: 'Generation disabled during UI verification.' } }));
            await page.goto('/', { waitUntil: 'domcontentloaded' });
            await expect(page.locator('[data-neconyan-cat]')).toBeVisible({ timeout: 45000 });
            await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready'));
            const assistant = page.locator('[data-assistant-personality="miso"]');
            await assistant.locator('input[value="miso-male"]').check();
            await assistant.locator('[data-assistant-open]').click();
            await page.waitForFunction(() => document.querySelector('[data-assistant-picker]')?.dataset.assistantBusy !== 'true');
            const skip = page.getByRole('region', { name: 'Neconyan interactive tutorial' }).getByRole('button', { name: 'Skip', exact: true });
            if (await skip.isVisible()) await skip.click();
            const prefix = `shortcut-${width}-${Date.now()}`;
            const ids = ['a', 'b', 'inline', 'outside'].map(suffix => `${prefix}-${suffix}`);
            const readAgents = () => page.evaluate(async ids => {
                const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                return ids.map(id => store.getAgentById(id));
            }, ids);
            const savedAgentListTab = await readSavedAgentListTab(page);
            try {
                await page.evaluate(async ({ ids, prefix }) => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    const companion = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                    const context = window.SillyTavern.getContext();
                    const index = context.chat.findLastIndex(message => !message.is_user && !message.is_system);
                    for (const [i, id] of ids.entries()) {
                        const agent = { ...store.createDefaultAgent(), id, name: `${prefix} ${i}`, execution: i === 2 ? 'inline' : 'companion', enabled: true, category: 'custom', prompt: 'Write a note.', connectionProfile: `missing-${i}`, modelOverride: `initial-${i}`, companion: { trigger: 'manual', batchAgentIds: i === 0 ? [ids[3]] : [] } };
                        await store.saveAgent(agent);
                        if (i < 2) companion.setCompanionResult(context.chat[index], store.getAgentById(id), { status: 'done', content: 'A retained test note.' });
                    }
                    await companion.emitCompanionResultsUpdated(index, ids[0]);
                    window.NeconyanShell.openTab('left', 'agents');
                }, { ids, prefix });
                await expect(page.locator('#ica--settings')).toBeVisible();
                await page.locator('#ica--search').fill(prefix);
                const cards = page.locator('#ica--agentList .ica--agent-card');
                const first = cards.filter({ has: page.locator(`.ica--card-name:text-is("${prefix} 0")`) });
                storageRequests.length = 0;
                const historyStart = Date.now();
                const keep = first.locator('.ica--companion-quick').getByLabel(historyName, { exact: true });
                await keep.check();
                await expect(keep).toBeChecked();
                await expect(keep).toBeFocused();
                timings.history = { milliseconds: Date.now() - historyStart, requests: [...storageRequests] };
                expect(storageRequests.filter(path => path.startsWith('/api/in-chat-agents/'))).toEqual(['/api/in-chat-agents/save']);
                expect(await page.evaluate(async id => {
                    const companion = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                    return window.SillyTavern.getContext().chat.some(message => companion.getCompanionResults(message)[id]?.includeInChatHistory);
                }, ids[0])).toBe(true);
                await first.getByRole('button', { name: 'Quick settings', exact: true }).click();
                const settings = page.getByRole('dialog', { name: 'Quick settings', exact: true });
                await settings.getByLabel('Send the whole history', { exact: true }).uncheck();
                await settings.getByRole('spinbutton', { name: 'How many history notes', exact: true }).fill('3');
                await settings.getByLabel('Order', { exact: true }).fill('42');
                await page.route('**/api/in-chat-agents/save', async route => {
                    await page.unroute('**/api/in-chat-agents/save');
                    await route.fulfill({ status: 503, json: { error: 'Test save unavailable.' } });
                });
                await settings.getByRole('button', { name: 'Save changes' }).click();
                await expect(settings.getByRole('alert')).toBeVisible();
                await expect(settings.getByRole('spinbutton', { name: 'How many history notes', exact: true })).toHaveValue('3');
                expect((await readAgents())[0].companion.chatHistoryDepth).toBe(1);
                await settings.getByRole('button', { name: 'Save changes' }).click();
                await expect(settings).toHaveCount(0);
                expect((await readAgents())[0].companion).toMatchObject({ includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 3 });
                expect((await readAgents())[0].injection.order).toBe(42);

                await page.locator('#ica--selectMode').click();
                await page.locator('#ica--agentTabs [data-tab="companion"]').click();
                await searchForAgent(page, `${prefix} 0`, ids[0]);
                await first.evaluate(card => { card.dataset.selectionIdentity = 'retained'; });
                const selectionStart = Date.now();
                await page.locator('#ica--bulkSelectAll').click();
                await expect(first).toHaveAttribute('data-selection-identity', 'retained');
                await expect(first.locator('.ica--card-select')).toBeChecked();
                timings.selectShown = { milliseconds: Date.now() - selectionStart };
                await first.locator('.ica--card-select').uncheck();
                await expect(first).toHaveAttribute('data-selection-identity', 'retained');
                await expect(first.locator('.ica--card-select')).toBeFocused();
                await first.locator('.ica--card-select').check();
                await searchForAgent(page, `${prefix} 1`, ids[1]);
                await page.locator('#ica--bulkSelectAll').click();
                await expect(page.locator('#ica--bulkCount')).toHaveText('2 selected');
                const bulkSizes = await page.locator('#ica--bulkBar > div > button').evaluateAll(buttons => buttons.map(button => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
                expect(bulkSizes.every(size => size.width >= 44 && size.height >= 44)).toBe(true);
                await page.screenshot({ path: info.outputPath('bulk-actions.png') });
                await page.locator('#ica--bulkConnect').click();
                const connections = page.getByRole('dialog', { name: 'Batch & connect', exact: true });
                await page.keyboard.press('Escape');
                await expect(page.locator('#ica--bulkConnect')).toBeFocused();
                await page.locator('#ica--bulkConnect').click();
                await connections.getByLabel('Batch in one request').selectOption('true');
                await connections.getByRole('button', { name: 'Save changes' }).click();
                await expect(connections).toHaveCount(0);
                const batched = await readAgents();
                expect(batched[0].companion.batchAgentIds).toEqual([ids[3], ids[1]]);
                expect(batched[1].companion.batchAgentIds).toEqual([ids[0]]);
                expect(batched[2].companion.batch).toBe(false);
                await page.locator('#ica--bulkHistory').click();
                await expect.poll(async () => (await readAgents())[1].companion.includeInChatHistory).toBe(true);
                expect((await readAgents())[1].companion.includeAllChatHistory).toBe(true);
                await page.locator('#ica--bulkSettings').click();
                await settings.getByLabel('Connection profile', { exact: true }).selectOption('');
                await settings.getByLabel('Set model for selected agents', { exact: false }).check();
                await settings.getByLabel('Model override', { exact: true }).fill('shared-test-model');
                await settings.getByRole('button', { name: 'Save changes' }).click();
                await expect(settings).toHaveCount(0);
                const updated = await readAgents();
                expect(updated.slice(0, 2).map(agent => [agent.connectionProfile, agent.modelOverride, agent.companion.chatHistoryDepth])).toEqual([['', 'shared-test-model', 3], ['', 'shared-test-model', 1]]);
                expect(updated[2]).toMatchObject({ connectionProfile: 'missing-2', modelOverride: 'initial-2' });
                await page.locator('#ica--bulkConnect').click();
                await connections.getByLabel('Share latest notes').selectOption('true');
                await connections.getByRole('button', { name: 'Save changes' }).click();
                await expect(connections).toHaveCount(0);
                expect((await readAgents())[0].companion.contextRecipientAgentIds).toEqual([ids[1]]);

                await page.locator('#ica--bulkCancel').click();
                await searchForAgent(page, `${prefix} 0`, ids[0]);
                await openCardConnections(first);
                await first.getByRole('button', { name: 'More connection options', exact: true }).click();
                const send = connections.getByRole('group', { name: 'Sends notes to', exact: true });
                await send.getByLabel('Find a companion').fill(`${prefix} 1`);
                await send.getByRole('button', { name: 'Clear shown' }).click();
                await connections.getByRole('button', { name: 'Save changes' }).click();
                await expect(connections).toHaveCount(0);
                expect((await readAgents())[0].companion.contextRecipientAgentIds).toEqual([]);
                await openCardConnections(first);
                await first.getByRole('button', { name: 'More connection options', exact: true }).click();
                await connections.getByLabel('Send latest notes to other companions', { exact: true }).uncheck();
                await send.getByLabel('Find a companion').fill(`${prefix} 1`);
                await send.getByRole('button', { name: 'Select shown' }).click();
                await expect(connections.getByLabel('Send latest notes to other companions', { exact: true })).toBeChecked();
                await page.screenshot({ path: info.outputPath('agent-connections.png') });
                await connections.getByRole('button', { name: 'Save changes' }).click();
                await expect(connections).toHaveCount(0);
                expect((await readAgents())[0].companion.contextRecipientAgentIds).toEqual([ids[1]]);
                await openCardConnections(first);
                const runsAfter = first.getByRole('group', { name: 'Runs after', exact: true });
                await runsAfter.getByLabel(`${prefix} 1`, { exact: true }).check();
                await expect.poll(async () => (await readAgents())[0].companion.dependencies).toEqual([ids[1]]);
                await expect(first.locator('.ica--companion-quick-links')).toHaveAttribute('open', '');
                await expect(first.locator('.ica--companion-quick-links > summary')).toContainText(`Runs after ${prefix} 1`);
                await first.locator('.ica--companion-quick [data-quick-selected-only]').click();
                await expect(first.locator('.ica--companion-quick [data-quick-selected-only]')).toHaveAttribute('aria-pressed', 'true');
                await expect(runsAfter.getByLabel(`${prefix} 1`, { exact: true })).toBeVisible();
                await expect(runsAfter.getByLabel(`${prefix} 3`, { exact: true })).toBeHidden();
                await first.locator('.ica--companion-quick [data-quick-selected-only]').click();
                await first.locator('.ica--companion-quick [data-quick-search]').fill('no-such-companion');
                await expect(runsAfter.locator('[data-quick-empty]')).toBeVisible();
                await first.locator('.ica--companion-quick [data-quick-search]').press('Escape');
                await expect(first.locator('.ica--companion-quick [data-quick-search]')).toHaveValue('');
                await first.locator('.ica--companion-quick [data-quick-tab="contextRecipientAgentIds"]').click();
                await expect(first.getByRole('group', { name: 'Sends notes to', exact: true })).toBeVisible();
                await expect(first.getByRole('group', { name: 'Runs after', exact: true })).toBeHidden();
                await first.locator('.ica--companion-quick [data-quick-tab="dependencies"]').click();
                await first.getByRole('group', { name: 'Runs after', exact: true }).getByLabel(`${prefix} 1`, { exact: true }).uncheck();
                await expect.poll(async () => (await readAgents())[0].companion.dependencies).toEqual([]);
                const depth = first.locator('.ica--companion-quick [data-quick-depth]');
                await depth.fill('5');
                await depth.press('Enter');
                await expect.poll(async () => (await readAgents())[0].companion).toMatchObject({ includeAllChatHistory: false, chatHistoryDepth: 5 });
                await first.locator('.ica--companion-quick [data-quick-depth]').fill('3');
                await first.locator('.ica--companion-quick [data-quick-depth]').press('Enter');
                await expect.poll(async () => (await readAgents())[0].companion.chatHistoryDepth).toBe(3);
                const quickSizes = await first.locator('.ica--companion-quick').evaluate(root => [...root.querySelectorAll('summary, input[type="number"], .checkbox_label')].filter(el => el.getBoundingClientRect().width).map(el => el.getBoundingClientRect().height));
                expect(quickSizes.every(height => height >= 32)).toBe(true);
                await page.screenshot({ path: info.outputPath('companion-quick-controls.png') });
                await first.getByRole('button', { name: 'Quick settings', exact: true }).click();
                const geometry = await settings.evaluate(root => ({
                    document: document.documentElement.scrollWidth, width: root.clientWidth, scroll: root.scrollWidth,
                    controls: [...root.querySelectorAll('.ica--quick-settings select, .ica--quick-settings input:not([type="checkbox"]), .ica--quick-settings .ica--quick-checkbox')].filter(el => el.getBoundingClientRect().width).map(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, font: window.getComputedStyle(el).fontFamily })),
                }));
                expect(geometry.document).toBeLessThanOrEqual(width + 1);
                expect(geometry.scroll).toBeLessThanOrEqual(geometry.width + 1);
                expect(geometry.controls.every(control => control.width >= 44 && control.height >= 44)).toBe(true);
                await page.screenshot({ path: info.outputPath('quick-settings.png') });
                await page.keyboard.press('Escape');
                await expect(settings).toHaveCount(0);
                await expect(first.locator('.ica--btn-settings')).toBeFocused();
                const quickButton = await first.locator('.ica--btn-settings').boundingBox();
                const editButton = await first.locator('.ica--btn-edit').boundingBox();
                const runButton = await first.locator('.ica--btn-run').boundingBox();
                const moreButton = await first.locator('.ica--card-more').boundingBox();
                expect(runButton.y).toBe(quickButton.y);
                expect(moreButton.y).toBe(editButton.y);
                if (width === 393) {
                    expect(quickButton.y + quickButton.height).toBeLessThanOrEqual(editButton.y);
                    expect(quickButton.x).toBe(editButton.x);
                    expect(runButton.x).toBe(moreButton.x);
                } else {
                    expect(quickButton.y).toBe(editButton.y);
                    expect(runButton.x + runButton.width).toBeLessThanOrEqual(quickButton.x);
                    expect(quickButton.x + quickButton.width).toBeLessThanOrEqual(editButton.x);
                    expect(editButton.x + editButton.width).toBeLessThanOrEqual(moreButton.x);
                }
                expect(runButton.height).toBe(quickButton.height);
                expect(moreButton.height).toBe(editButton.height);
                const actions = await first.locator('.ica--card-actions').boundingBox();
                expect(runButton.x).toBe(actions.x);
                const cardSizes = await first.locator('.ica--card-primary-actions button').evaluateAll(buttons => buttons.map(button => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
                expect(cardSizes.every(size => size.width >= 44 && size.height >= 44)).toBe(true);
                await page.screenshot({ path: info.outputPath('agent-shortcuts.png') });
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => document.body.classList.contains('neconyan-rail-ready') && window.SillyTavern?.getContext);
                await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
                await expect(page.locator('#ica--settings')).toBeVisible();
                await searchForAgent(page, `${prefix} 0`, ids[0]);
                await expect(keep).toBeChecked();
                await expect(first.locator('.ica--companion-quick [data-quick-depth]')).toHaveValue('3');
                expect((await readAgents())[0]).toMatchObject({ modelOverride: 'shared-test-model', companion: { batchAgentIds: [ids[3], ids[1]], contextRecipientAgentIds: [ids[1]], chatHistoryDepth: 3 } });
                await first.getByRole('button', { name: 'Quick settings', exact: true }).click();
                await settings.getByLabel('Model override', { exact: true }).fill('stale-dialog-model');
                await page.evaluate(async id => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    await store.saveAgent({ ...store.getAgentById(id), description: 'Changed while settings were open.' });
                }, ids[0]);
                await settings.getByRole('button', { name: 'Save changes' }).click();
                await expect(settings.getByRole('alert')).toHaveText('These agents changed. Cancel and reopen settings.');
                expect((await readAgents())[0]).toMatchObject({ description: 'Changed while settings were open.', modelOverride: 'shared-test-model' });
                await page.keyboard.press('Escape');
                expect(errors).toEqual([]);
            } finally {
                await info.attach('interaction-timings', { body: JSON.stringify(timings, null, 2), contentType: 'application/json' });
                console.log(`ICA ${width}px: ${JSON.stringify(timings)}`);
                try {
                    await page.evaluate(async ids => {
                        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                        const companion = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                        for (const id of ids) {
                            for (const message of window.SillyTavern.getContext().chat) companion.deleteCompanionResult(message, id);
                            await store.deleteAgent(id);
                        }
                    }, ids);
                } finally {
                    await restoreSavedAgentListTab(page, savedAgentListTab);
                }
            }
        });
    });
}
