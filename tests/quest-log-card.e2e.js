/* global document, window, getComputedStyle, NodeFilter */
/* eslint-disable playwright/no-conditional-in-test -- Viewport setup, palettes and picture phases share the same checks. */
import { expect } from '@playwright/test';
import { test, acknowledgeActiveSettings, MODEL } from './neconyan-conversation-durable-fixture.js';

const PHASE = process.env.NECONYAN_SCREENSHOT_PHASE;
const LEDGER = `[QUEST|📜 ACTIVE|Recover the harbour ledger|Miruku]
goal: Bring the ledger back before the watch changes.
done: Found the brass key
left: Open the upper vault; Slip past the clerk
outcome: pending
[/QUEST]`;
const CAT = `[QUEST|✅ FINISHED|Feed the lighthouse cat|The keeper]
goal: Bring a fish to the lamp room.
done: Delivered the mackerel
left: none
outcome: The keeper owes a favour.
[/QUEST]`;
const FERRY = `[QUEST|❌ FAILED|Catch the night ferry|Kris]
goal: Board before midnight.
done: none
left: none
outcome: The ferry left early.
[/QUEST]`;
const LOG = [LEDGER, CAT, FERRY].join('\n\n');
const GIVERS = ['Miruku', 'Makiri', 'Ryuunosuke', 'Kuro', 'Jin-ri', 'Fran', 'Coco', 'Asa'];
const PLACES = ['the harbour ledger', 'the lamp room keys', 'the ferry timetable', 'the storehouse lantern', 'the watchtower bell', 'the tide charts', 'the brass compass', 'the bakery order'];
const LONG = Array.from({ length: 24 }, (_, index) => {
    const state = index < 6 ? '📜 ACTIVE' : index < 18 ? '✅ FINISHED' : '❌ FAILED';
    return `[QUEST|${state}|${['Recover', 'Deliver', 'Return'][index % 3]} ${PLACES[index % PLACES.length]}|${GIVERS[index % GIVERS.length]}]
goal: Settle this before the watch changes.
done: ${index < 6 ? 'Asked at the harbour office' : 'none'}
left: ${index < 6 ? 'Search the north pier; Report back' : 'none'}
outcome: ${index < 6 ? 'pending' : 'Settled at the harbour office.'}
[/QUEST]`;
}).join('\n\n');
const STORY = 'Rain ticks against the glass while the harbour goes quiet.';

function configureSettings(saved) {
    saved.extension_settings.connectionManager.profiles[0].model = MODEL;
    saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped' };
    saved.power_user = { ...saved.power_user, auto_focus_chat_input: false };
}

/** What a person can see wrong in the cards of one message. */
function inspectCards(message) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const paint = colours => {
        context.clearRect(0, 0, 1, 1);
        for (const colour of colours) {
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const light = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
    const faults = [];
    let lowest = 21;
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const element = node.parentElement;
        if (!element.closest('details') || element.closest('style') || !node.data.trim()) continue;
        for (const word of node.data.matchAll(/[^\s-]+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const boxes = [...range.getClientRects()].filter(box => box.width > 0);
            if (!boxes.length) continue;
            if (new Set(boxes.map(box => Math.round(box.top))).size > 1) faults.push(`split ${word[0]}`);
            const card = element.closest('details').getBoundingClientRect();
            if (boxes.some(box => box.right > card.right + 1 || box.left < card.left - 1)) faults.push(`${word[0]} leaves its card`);
        }
        if (!element.getClientRects().length) continue;
        const layers = [];
        for (let parent = element; parent; parent = parent.parentElement) layers.unshift(getComputedStyle(parent).backgroundColor);
        const base = getComputedStyle(document.documentElement).getPropertyValue('--neco-surface').trim() || '#1c1816';
        const back = light(paint([base, ...layers]));
        const front = light(paint([base, ...layers, getComputedStyle(element).color]));
        const ratio = (Math.max(back, front) + .05) / (Math.min(back, front) + .05);
        lowest = Math.min(lowest, ratio);
        if (ratio < 4.5) faults.push(`contrast ${ratio.toFixed(2)} on ${node.data.trim().slice(0, 30)}`);
    }
    let mark = 21;
    for (const shape of message.querySelectorAll('.custom-ql-mark')) {
        const page = light(paint([getComputedStyle(shape.closest('details')).backgroundColor]));
        const fill = light(paint([getComputedStyle(shape).backgroundColor]));
        mark = Math.min(mark, (Math.max(page, fill) + .05) / (Math.min(page, fill) + .05));
    }
    if (mark < 3) faults.push(`mark contrast ${mark.toFixed(2)}`);
    if (message.scrollWidth > message.clientWidth + 1) faults.push('message scrolls sideways');
    return { faults: [...new Set(faults)], lowest: Number(lowest.toFixed(2)), mark: Number(mark.toFixed(2)) };
}

test.describe('Quest Log card', () => {
    // eslint-disable-next-line playwright/no-skipped-test -- Uses an owned server and a deterministic model provider.
    test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires the disposable Conversation fixture.');

    for (const phone of [true, false]) {
        const device = phone ? 'phone' : 'desktop';
        test(`quests stay readable and told apart on ${device}`, async ({ app }) => {
            test.setTimeout(240000);
            const account = await app.account({ phone, seedConversation: false, activeConnection: true, configureSettings });
            const created = await account.context.request.post('/api/characters/create', { headers: account.headers, data: { ch_name: 'Miruku' } });
            expect(created.ok()).toBe(true);
            const page = await account.open({ workspace: false });
            await page.evaluate(async () => (await import('/scripts/settings-setup.js')).waitForSettingsSetup());
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.getCharacters();
                await core.selectCharacterById(core.characters.findIndex(character => character.name === 'Miruku'), { switchMenu: false });
            });
            await expect(page.locator('#send_textarea')).toBeVisible();
            await acknowledgeActiveSettings(page);

            // The cards belong to the agent that ran on a reply, so every log arrives as a real one.
            const draw = async (text, theme = null) => {
                await page.evaluate(async theme => {
                    const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
                    const base = '/scripts/extensions/in-chat-agents/templates/';
                    const [template, bundles] = await Promise.all(['quest-log.json', 'regex-bundles.json'].map(file => fetch(base + file).then(response => response.json())));
                    let regexScripts = bundles[template.id];
                    if (theme) {
                        const themes = '/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/';
                        const { buildAgentScripts } = await import(`${themes}build.js`);
                        const { getTheme } = await import(`${themes}themes/index.js`);
                        regexScripts = buildAgentScripts(template.id, regexScripts, getTheme(theme), {}, 'preview').scripts;
                    }
                    await store.saveAgent({ ...template, id: 'quest-log-look', enabled: true, regexScripts });
                }, theme);
                await acknowledgeActiveSettings(page);
                app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] };
                return page.evaluate(async () => {
                    const core = await import('/script.js');
                    core.chat.splice(0, core.chat.length);
                    document.querySelector('#send_textarea').value = 'I look at the log.';
                    await core.Generate('normal');
                    const start = performance.now();
                    await core.printMessages();
                    return Math.round(performance.now() - start);
                });
            };
            const message = page.locator('#chat .mes[is_user="false"] .mes_text').last();
            const cards = message.locator('details');
            const open = value => cards.evaluateAll((all, value) => all.forEach(card => { card.open = value; }), value);
            const viewport = page.viewportSize();
            const picture = async (name, whole = false) => {
                if (!PHASE) return;
                await page.evaluate(() => {
                    document.querySelector('#toast-container')?.replaceChildren();
                    document.activeElement?.blur();
                });
                const path = `../screenshots/quest-look-${device}-${name}-${PHASE}.png`;
                if (whole) {
                    await page.setViewportSize({ width: viewport.width, height: 2000 });
                    await message.screenshot({ path, animations: 'disabled' });
                    await page.setViewportSize(viewport);
                } else {
                    await message.evaluate(element => element.closest('.mes').scrollIntoView({ block: 'start' }));
                    await page.screenshot({ path, animations: 'disabled' });
                }
            };
            const findings = {};
            const check = async name => {
                if (PHASE === 'before') return;
                findings[name] = await message.evaluate(inspectCards);
                expect.soft(findings[name].faults, name).toEqual([]);
            };

            await draw(`${STORY}\n\n${LOG}`);
            await expect(cards).toHaveCount(3);
            await picture('closed');
            await open(true);
            await picture('open', true);
            if (PHASE !== 'before') {
                await expect(message).not.toContainText('[QUEST');
                for (const [index, state] of ['Active', 'Finished', 'Failed'].entries()) {
                    await expect(cards.nth(index).locator('summary').getByText(state, { exact: true })).toBeVisible();
                }
                const shapes = await cards.locator('.custom-ql-mark').evaluateAll(marks => marks.map(mark => getComputedStyle(mark).clipPath + getComputedStyle(mark, '::before').clipPath));
                expect(new Set(shapes).size, 'each state has its own shape').toBe(3);
                await expect(cards.first().locator('li:visible')).toHaveText(['Found the brass key', 'Open the upper vault', 'Slip past the clerk']);
                await expect(message.getByText(/^(?:none|pending)$/)).toHaveCount(0);
                await open(false);
                const summary = cards.first().locator('summary');
                expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
                await expect(summary.locator('.custom-ql-arrow')).toBeVisible();
                await summary.focus();
                await page.keyboard.press('Enter');
                await expect(cards.first()).toHaveAttribute('open', '');
                await expect(summary.locator('.custom-ql-arrow')).toBeVisible();
            }

            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                await page.evaluate(name => window.jQuery('#themes').val(name).trigger('change'), theme);
                for (const accent of [null, 'Pearl', 'Midnight Ink']) {
                    if (accent) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${accent} accent profile"]`).evaluate(element => element.click());
                    await open(true);
                    // Colour transitions of the page settle before anything is measured.
                    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)).length)).toBe(0);
                    const name = `${theme === 'Neconyan Calico' ? 'light' : 'dark'}-${accent?.split(' ')[0].toLowerCase() ?? 'default'}`;
                    await check(name);
                    if (name !== 'dark-default') await picture(name, true);
                }
            }
            await page.evaluate(() => window.jQuery('#themes').val('Neconyan Calico Dark').trigger('change'));

            await page.evaluate(() => document.documentElement.style.setProperty('--fontScale', '1.4'));
            await open(true);
            await check('large text');
            await picture('large', true);
            await page.evaluate(() => document.documentElement.style.removeProperty('--fontScale'));

            const drawing = await draw(`${STORY}\n\n${LONG}`);
            await expect(cards).toHaveCount(24);
            await check('24 quests');
            await picture('long');

            await draw(`${STORY}\n\n${LOG}`, 'obsidian-ink');
            await expect(cards).toHaveCount(3);
            await open(true);
            await picture('themed', true);
            if (PHASE !== 'before') {
                for (const text of ['Bring the ledger back', 'Found the brass key', 'Slip past the clerk', 'The keeper owes a favour.', 'The ferry left early.']) {
                    await expect(message.getByText(text)).toBeVisible();
                }
            }
            if (PHASE) console.log(JSON.stringify({ device, drawing, findings }));
        });
    }
});
