/* global window */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect } from '@playwright/test';
import { MODEL, send, test } from './neconyan-conversation-durable-fixture.js';

test.describe.configure({ mode: 'default' });
test.setTimeout(240000);

const PANEL = '#neconyan-conversation-games';
const GAMES_BUTTON = '.sb-conversation-quick-actions [data-sb-conversation-action="games"]';
const screenshots = process.env.NECONYAN_M140_SCREENSHOTS;

/** The pal move request answers a column; ordinary chat replies talk about the game. */
function fixtureReply(body) {
    const text = JSON.stringify(body.messages || body.prompt || '');
    if (text.includes('playing Connect Four')) return '4';
    return 'Midgame chatter about the board.';
}

function gameAwareCalls(app) {
    return app.provider.calls.filter(call =>
        JSON.stringify(call.messages ?? call.prompt ?? '').includes('being played in this DM right now'));
}

async function openPanel(page) {
    const button = page.locator(GAMES_BUTTON);
    if (!(await button.isVisible())) await page.locator('#sb_conversation_toggle_tools').click();
    await button.click();
    await expect(page.locator(PANEL)).toBeVisible();
    return page.locator(PANEL);
}

/**
 * The panel saves onto the group anchor thread, keyed group:<id>:<avatar>.
 * Every member has a thread under the same group, in no fixed order, so the anchor is matched by its avatar.
 */
async function savedGroupRecord(account, groupId) {
    const store = await account.store();
    const key = Object.keys(store.characters || {}).find(value => value.endsWith(`group:${groupId}:${account.avatar}`));
    if (!key) return null;
    return store.characters[key]?.branches?.main?.games || null;
}

async function createGroup(account) {
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Durable Kit', description: 'A second group member.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const partner = await created.text();
    const current = await account.post('/api/neconyan-conversation/store/get');
    const { group } = await account.post('/api/neconyan-conversation/group/create', { version: current.version,
        personaId: account.personaId, members: [account.avatar, partner], name: 'Games group',
        settings: { enabled: true, availability: 'online', reply_delay_multiplier: 0 } });

    return { group, partner };
}

async function openGroup(page, account, partner, groupId) {
    await page.evaluate(async ({ avatar, partner, groupId }) => {
        const context = await import('/scripts/neconyan-conversation/context.js');
        for (const member of [avatar, partner]) {
            Object.assign(context.getConversationThreadStore(member, { groupId, create: true }).settings,
                { enabled: true, availability: 'online', connection_profile: 'durable', reply_delay_multiplier: 0 });
        }
        await (await import('/scripts/neconyan-conversation/chrome.js')).openConversationWorkspaceForAvatar(avatar, { groupId });
        if (!await (await import('/scripts/neconyan-conversation/store-sync.js')).flushConversationStore()) {
            throw new Error('Group setup failed');
        }
    }, { avatar: account.avatar, partner, groupId });
}

test('a group dm shares one game and every character sees it', async ({ app }, info) => {
    const account = await app.account({ phone: false });
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: fixtureReply(body) } }] });
    const { group, partner } = await createGroup(account);
    const page = await account.open();
    await openGroup(page, account, partner, group.id);

    // The panel names both group members, and the game starts on the shared branch.
    const panel = await openPanel(page);
    await expect(panel.locator('.neco-games-subtitle')).toContainText('Playing with');
    await expect(panel.locator('.neco-games-subtitle')).toContainText('Durable Kit');
    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await expect(panel.locator('.neco-games-setup')).toBeVisible();
    await panel.locator('.neco-games-choice', { hasText: 'Your pal' }).click();
    await panel.locator('.neco-games-start').click();

    // The pal side (both characters) drops first through the fixture model.
    await expect(panel.locator('[data-column="3"] .neco-games-cf-cell[data-row="5"][data-seat="y"]'))
        .toHaveCount(1, { timeout: 60000 });
    try {
        await expect.poll(async () => savedGroupRecord(account, group.id), { timeout: 30000 })
            .toMatchObject({ id: 'connect-four' });
    } finally {
        const remote = await account.store();
        const local = await page.evaluate(async () => {
            const context = await import('/scripts/neconyan-conversation/context.js');
            const avatar = context.getCurrentCharAvatar();
            return { avatar, groupId: context.getConversationGroupIdForAvatar(avatar),
                store: context.getConversationStore() };
        });
        await info.attach('group-game-store', { body: JSON.stringify({ group, remote, local }), contentType: 'application/json' });
    }

    // A normal group message makes the characters reply with the game in their system prompt.
    const sent = await send(page, 'How is the game going, both of you?');
    await account.settled(sent.job.id);
    const replies = gameAwareCalls(app);
    expect(replies.length).toBeGreaterThanOrEqual(1);
    for (const call of replies) {
        const text = JSON.stringify(call.messages ?? call.prompt ?? '');
        expect(text).toContain('a game of Connect Four');
        // Each speaker's pal side names both characters, its own name first.
        expect(text).toMatch(/Durable (Nova|Kit) and Durable (Kit|Nova) against/);
        expect(text).toContain('drops the O discs');
        expect(text).toMatch(/Durable (Nova|Kit) and Durable (Kit|Nova) drop the X discs/);
        // The board prompt belongs to the move request only, never to a chat reply.
        expect(text).not.toContain('Answer with one column number');
    }

    await page.close();
});

const englishOpponentFrames = [
    'You\'re playing against ${0}. The game uses this chat\'s connection profile or the main API.',
    'Working out a move for ${0}…',
    'This time the game picked the move for ${0} itself.',
    'No move could be found for ${0}. Try again, or start a new game.',
];

const fixtureOpponentFrames = [
    'Verbindung für das Spiel. Deine Gegenseite: ${0}.',
    'Für ${0} wird ein Zug gesucht …',
    'Das Spiel hat den Zug für ${0} gewählt.',
    'Kein Zug für ${0} gefunden. Versuch es erneut oder starte ein neues Spiel.',
];

const oldOpponentFrames = [
    '${0} plays the other side through this chat\'s connection profile, or the main API.',
    '${0} is working out a move.',
    '${0} answered from the board itself this time.',
    '${0} had no move to give. Try again, or start a new game.',
];

async function expectShippedTurkishPredecessors(page) {
    const shipped = JSON.parse(await readFile(new URL('../public/locales/neconyan/tr-tr.json', import.meta.url), 'utf8'));
    const predecessors = oldOpponentFrames.map(key => shipped[key]);
    expect(predecessors.every(value => typeof value === 'string' && value.length)).toBe(true);
    const active = await page.evaluate(async keys => {
        const { translate } = await import('/scripts/i18n.js');
        return keys.map(key => translate('', key));
    }, oldOpponentFrames);
    expect(active).toEqual(predecessors);
}

async function checkOpponentFrames(page, app, messages, screenshotPrefix) {
    const capture = async state => {
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `opponent-${screenshotPrefix}-${state}.png`) });
    };
    const panel = await openPanel(page);
    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await expect(panel.locator('.neco-games-setup-hint')).toHaveText(messages[0]);
    await capture('setup');
    await panel.locator('.neco-games-start').click();

    const calls = () => app.provider.calls.filter(call => JSON.stringify(call.messages ?? []).includes('playing Connect Four')).length;
    const previousCalls = calls();
    const note = panel.locator('.neco-games-note');
    app.provider.mode.hold = MODEL;
    try {
        await panel.locator('.neco-games-cf-column[data-column="0"]').click();
        await expect.poll(calls).toBe(previousCalls + 1);
        await expect(panel.locator('.neco-games-thinking-text')).toBeVisible();
        await expect(panel.locator('.neco-games-thinking-text')).toHaveText(messages[1]);
        await capture('pending');
    } finally {
        await app.release();
    }
    await expect(note).toHaveText(messages[2]);
    await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(1);
    await capture('local-search');

    const callsBeforeStub = calls();
    await page.evaluate(() => { window.m140NoOpponentMove = { response: null }; });
    try {
        await panel.locator('.neco-games-cf-column[data-column="1"]').click();
        await expect.poll(() => page.evaluate(() => window.m140NoOpponentMove?.response))
            .toEqual({ move: null, source: 'none' });
        await expect(note).toHaveText(messages[3]);
        await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(1);
        expect(calls()).toBe(callsBeforeStub);
        await expect(panel.locator('.neco-games-again')).toBeEnabled();
        await capture('no-move');
    } finally {
        await page.evaluate(() => { window.m140NoOpponentMove = null; });
    }
    await panel.locator('.neco-games-head-actions button').click();
    await expect(panel).toBeHidden();
}

for (const [locale, conjunction, phone] of [['en', 'and', false], ['en', 'and', true], ['de-de', 'und', false], ['tr-tr', 've', false]]) {
    test(`M140 four opponent captions with single and joined names in ${locale}, ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        const account = await app.account({ phone });
        await account.context.addInitScript(locale => window.localStorage.setItem('language', locale), locale);
        if (locale !== 'en') {
            await account.context.route(/\/locales\/(?:neconyan\/)?(?:de-de|tr-tr)\.json(?:\?|$)/, async route => {
                const response = await route.fetch();
                const dictionary = { ...await response.json() };
                for (const key of englishOpponentFrames) delete dictionary[key];
                await route.fulfill({ response, json: dictionary });
            });
        }
        await account.context.route('**/games/pal.js*', async route => {
            const response = await route.fetch();
            const source = await response.text();
            const declaration = 'export async function requestPalMove(';
            if (source.split(declaration).length !== 2) throw new Error('The fixture must intercept one opponent move export');
            await route.fulfill({ response, body: source.replace(declaration, 'async function requestActualPalMove(') + `
                export function requestPalMove(options) {
                    if (!window.m140NoOpponentMove) return requestActualPalMove(options);
                    const response = { move: null, source: 'none' };
                    window.m140NoOpponentMove.response = response;
                    return response;
                }
            ` });
        });
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'No column in this reply.' } }] };
        const { group, partner } = await createGroup(account);
        const page = await account.open();
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        if (locale === 'tr-tr') await expectShippedTurkishPredecessors(page);
        if (locale !== 'en') {
            const missing = await page.evaluate(async keys => {
                const { translate } = await import('/scripts/i18n.js');
                return keys.filter(key => translate('', key) === '');
            }, englishOpponentFrames);
            expect(missing).toEqual(englishOpponentFrames);
        }
        if (locale === 'de-de') {
            const overlay = Object.fromEntries(englishOpponentFrames.map((frame, index) => [frame, fixtureOpponentFrames[index]]));
            await page.evaluate(async captions => {
                const { addLocaleData } = await import('/scripts/i18n.js');
                addLocaleData('de-de', captions);
            }, overlay);
        }
        const frames = locale === 'de-de' ? fixtureOpponentFrames : englishOpponentFrames;
        const messages = owner => frames.map(frame => frame.replace('${0}', () => owner));
        const viewport = phone ? 'phone' : 'desktop';
        await checkOpponentFrames(page, app, messages('Durable Nova'), `${locale}-${viewport}-single`);
        await openGroup(page, account, partner, group.id);
        await checkOpponentFrames(page, app, messages(`Durable Nova ${conjunction} Durable Kit`), `${locale}-${viewport}-group`);
        await page.close();
    });
}
