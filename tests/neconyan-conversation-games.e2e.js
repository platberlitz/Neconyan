/* global document, getComputedStyle, window */
import path from 'node:path';
import { expect } from '@playwright/test';
import { CHESS_INTERNALS, RULES as chess } from '../public/scripts/neconyan-conversation/games/rules/chess.js';
import { RULES as connectFour } from '../public/scripts/neconyan-conversation/games/rules/connect-four.js';
import { RULES as mines } from '../public/scripts/neconyan-conversation/games/rules/minesweeper.js';
import { RULES as picross } from '../public/scripts/neconyan-conversation/games/rules/picross.js';
import { MODEL, test } from './neconyan-conversation-durable-fixture.js';

test.describe.configure({ mode: 'default' });
test.setTimeout(240000);

const PANEL = '#neconyan-conversation-games';
const GAMES_BUTTON = '.sb-conversation-quick-actions [data-sb-conversation-action="games"]';
const STARTED = 'Started a game of Connect Four with Durable Nova.';
const PUZZLE = 'Started a Picross puzzle.';
const captionScreenshots = process.env.NECONYAN_M140_SCREENSHOTS;

/**
 * The pal is asked to move through the saved connection, so the fixture answers with a legal
 * column. Connect Four reads a bare digit as a one-based column, which is what the board shows.
 */
function palReply(body) {
    const text = JSON.stringify(body.messages || body.prompt || '');
    if (text.includes('playing Connect Four')) {
        return '4';
    }
    if (text.includes('playing Chess')) {
        return 'e7e5';
    }
    return 'Unexpected fixture request.';
}

function palCalls(app) {
    return app.provider.calls.filter(call => JSON.stringify(call.messages ?? call.prompt ?? '').includes('playing Connect Four'));
}

async function oocNotes(account) {
    const branch = await account.branch();
    return (branch?.messages || [])
        .filter(message => message.extra?.conversation_mode_ooc)
        .map(message => String(message.mes || '').trim());
}

async function savedRecord(account) {
    const branch = await account.branch();
    return branch?.games || null;
}

async function openPanel(page) {
    const button = page.locator(GAMES_BUTTON);
    if (!await button.isVisible()) {
        await page.locator('#sb_conversation_toggle_tools').click();
    }
    await button.click();
    const panel = page.locator(PANEL);
    await expect(panel).toBeVisible();
    return panel;
}

test('desktop Connect Four plays against the pal seat and comes back after a reload', async ({ app }) => {
    const account = await app.account({ phone: false });
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await expect(panel.locator('.neco-games-card')).toHaveCount(4);
    await expect.poll(() => page.locator('#sb_conversation_header .sb-conversation-header-name')
        .evaluate(element => element.clientWidth > 120 && element.scrollWidth <= element.clientWidth)).toBe(true);

    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await expect(panel.locator('.neco-games-setup')).toBeVisible();
    await panel.locator('.neco-games-choice', { hasText: 'Your pal' }).click();
    await expect(panel.locator('.neco-games-choice', { hasText: 'Your pal' })).toHaveAttribute('aria-pressed', 'true');
    await panel.locator('.neco-games-start').click();

    // The pal opens, because the setup asked it to drop first.
    await expect(panel.locator('[data-column="3"] .neco-games-cf-cell[data-row="5"][data-seat="y"]')).toHaveCount(1, { timeout: 60000 });
    await expect(panel.locator('[data-column="3"] .neco-games-cf-cell[data-row="5"] .neco-games-cf-disc')).toHaveText('X');
    await expect(panel.locator('.neco-games-status')).toHaveAttribute('data-turn', 'you');
    await expect(panel.locator('.neco-games-status')).toContainText('Your turn to drop');
    expect(palCalls(app)).toHaveLength(1);
    expect(palCalls(app)[0].model).toBe(MODEL);

    await panel.locator('.neco-games-cf-column[data-column="0"]').click();
    await expect(panel.locator('[data-column="0"] .neco-games-cf-cell[data-row="5"][data-seat="r"]')).toHaveCount(1);
    await expect(panel.locator('[data-column="3"] .neco-games-cf-cell[data-seat="y"]')).toHaveCount(2, { timeout: 60000 });
    expect(palCalls(app)).toHaveLength(2);

    await expect.poll(async () => (await savedRecord(account))?.state.history).toEqual([3, 0, 3]);
    const record = await savedRecord(account);
    expect(record.state.history).toEqual([3, 0, 3]);
    expect(record.options.first).toBe('pal');
    expect(record.difficulty).toBe('normal');

    await expect.poll(() => oocNotes(account).then(notes => notes.join('\n'))).toContain(STARTED);

    // Close while a reply is pending. Reopening must resume that pal turn, not lock the board.
    app.provider.mode.hold = palCalls(app)[0].model;
    await panel.locator('.neco-games-cf-column[data-column="1"]').click();
    await expect.poll(() => palCalls(app).length).toBe(3);
    await expect.poll(async () => (await savedRecord(account))?.state.history).toEqual([3, 0, 3, 1]);
    await page.close();
    await app.release();
    const reopened = await account.open();
    const again = await openPanel(reopened);
    await expect(again.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(3, { timeout: 60000 });
    await expect(again.locator('.neco-games-cf-cell[data-seat="r"]')).toHaveCount(2);
    await expect(again.locator('.neco-games-status')).toHaveAttribute('data-turn', 'you');

    // Leaving the board and coming back keeps the game in progress.
    await again.locator('.neco-games-back').click();
    await expect(again.locator('.neco-games-resume')).toBeVisible();
    await expect(again.locator('.neco-games-resume')).toContainText('Connect Four in progress');
    await again.locator('.neco-games-resume button', { hasText: 'Back to the board' }).click();
    await expect(again.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(3);

    // A solo puzzle replaces the versus game on this branch, and never asks the model anything.
    const before = palCalls(app).length;
    await again.locator('.neco-games-back').click();
    await again.locator('.neco-games-card[data-game="picross"]').click();
    await again.locator('.neco-games-choice', { hasText: 'Small (5 by 5)' }).click();
    await again.locator('.neco-games-start').click();
    await expect(again.locator('.neco-games-picross-grid')).toBeVisible();
    await expect(again.locator('.neco-games-picross-cell')).toHaveCount(25);
    await expect(again.locator('.neco-games-hint')).toBeVisible();

    await again.locator('.neco-games-picross-cell[data-cell="0"]').click();
    await expect(again.locator('.neco-games-picross-cell[data-cell="0"]')).toHaveAttribute('data-value', '1');
    await expect(again.locator('.neco-games-status')).toContainText('rows and');
    await expect.poll(async () => (await savedRecord(account))?.state.cells?.[0]).toBe(1);
    const puzzle = (await savedRecord(account)).state;
    const hintIndex = puzzle.answer.findIndex((value, index) => value && puzzle.cells[index] !== 1);
    expect(hintIndex).toBeGreaterThanOrEqual(0);
    await again.locator('.neco-games-hint').click();
    await expect(again.locator('.neco-games-note')).toContainText(`Hint: Paint row ${Math.floor(hintIndex / puzzle.cols) + 1}, column ${hintIndex % puzzle.cols + 1}.`);

    await expect.poll(async () => (await savedRecord(account))?.id).toBe('picross');
    await expect.poll(() => oocNotes(account).then(notes => notes.join('\n'))).toContain(PUZZLE);
    expect(palCalls(app)).toHaveLength(before);
    expect(await oocNotes(account)).toEqual([STARTED, PUZZLE]);
});

test('desktop Chess plays a pawn for you and answers with the pal seat', async ({ app }) => {
    const account = await app.account({ phone: false });
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await panel.locator('.neco-games-card[data-game="chess"]').click();
    await panel.locator('.neco-games-start').click();
    await expect(panel.locator('.neco-games-chess-board')).toBeVisible();
    await expect(panel.locator('.neco-games-chess-square')).toHaveCount(64);

    // Your pieces are hollow, the pal's are solid, so the two sides read apart.
    await expect(panel.locator('.neco-games-chess-square[data-square="e2"] .neco-games-chess-glyph')).toHaveText('♙');
    await expect(panel.locator('.neco-games-chess-square[data-square="e7"] .neco-games-chess-glyph')).toHaveText('♟');
    await expect(panel.locator('.neco-games-status')).toContainText('Your move');

    await panel.locator('.neco-games-chess-square[data-square="e2"]').click();
    await panel.locator('.neco-games-chess-square[data-square="e4"]').click();
    await expect(panel.locator('.neco-games-chess-square[data-square="e4"] .neco-games-chess-glyph')).toHaveCount(1);
    await expect(panel.locator('.neco-games-chess-square[data-square="e2"] .neco-games-chess-glyph')).toHaveCount(0);

    // The fixture answers e7e5, which puts a second pawn on the board.
    await expect(panel.locator('.neco-games-chess-square[data-square="e5"] .neco-games-chess-glyph')).toHaveCount(1, { timeout: 60000 });
    await expect(panel.locator('.neco-games-status')).toHaveAttribute('data-turn', 'you');

    await expect.poll(async () => (await savedRecord(account))?.state.history?.length).toBe(2);
    const record = await savedRecord(account);
    expect(record.state.history.map(entry => entry.san).slice(0, 2)).toEqual(['e4', 'e5']);
    expect(record.options.first).toBe('you');
});

test('phone games cover the chat and a small puzzle fits the screen', async ({ app }) => {
    const account = await app.account({ phone: true });
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await expect(panel).toHaveCSS('position', 'fixed');
    const box = await panel.boundingBox();
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(393);

    await panel.locator('.neco-games-card[data-game="picross"]').click();
    // A phone starts on the smallest board, so the field simply fits.
    await expect(panel.locator('.neco-games-choice', { hasText: 'Small (5 by 5)' })).toHaveAttribute('aria-pressed', 'true');
    await panel.locator('.neco-games-start').click();
    await expect(panel.locator('.neco-games-picross-grid')).toBeVisible();

    const layout = await panel.evaluate(element => {
        const grid = element.querySelector('.neco-games-picross-grid');
        const cell = element.querySelector('.neco-games-picross-cell');
        const clue = element.querySelector('.neco-games-picross-row-clues');
        return {
            panelWidth: element.getBoundingClientRect().width,
            scrollWidth: element.scrollWidth,
            documentScroll: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
            gridWidth: grid.getBoundingClientRect().width,
            cellWidth: cell.getBoundingClientRect().width,
            cellHeight: cell.getBoundingClientRect().height,
            clueWidth: clue.getBoundingClientRect().width,
        };
    });
    expect(layout.documentScroll).toBeLessThanOrEqual(layout.viewport);
    expect(layout.panelWidth).toBeLessThanOrEqual(layout.viewport);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.panelWidth + 1);
    expect(layout.gridWidth + layout.clueWidth).toBeLessThanOrEqual(layout.panelWidth);

    await panel.locator('.neco-games-picross-cell[data-cell="6"]').tap();
    await expect(panel.locator('.neco-games-picross-cell[data-cell="6"]')).toHaveAttribute('data-value', '1');
    await expect.poll(async () => (await savedRecord(account))?.id).toBe('picross');

    // Measure controls on the active board, not the hidden setup screen.
    for (const selector of ['.neco-games-picross-tool', '.neco-games-again', '.neco-games-end']) {
        const target = panel.locator(selector).first();
        await expect(target).toBeVisible();
        const targetBox = await target.boundingBox();
        expect(targetBox.height, selector).toBeGreaterThanOrEqual(44);
    }
});

test('phone Connect Four drops discs and the board never scrolls sideways', async ({ app }) => {
    const account = await app.account({ phone: true });
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await panel.locator('.neco-games-start').click();

    await panel.locator('.neco-games-cf-column[data-column="6"]').tap();
    await expect(panel.locator('.neco-games-cf-cell[data-seat="r"]')).toHaveCount(1);
    await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(1, { timeout: 60000 });

    const layout = await panel.evaluate(element => ({
        scrollWidth: element.scrollWidth,
        width: element.getBoundingClientRect().width,
        documentScroll: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
        columnWidth: element.querySelector('.neco-games-cf-column').getBoundingClientRect().width,
    }));
    expect(layout.documentScroll).toBeLessThanOrEqual(layout.viewport);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width + 1);
    expect(layout.columnWidth).toBeGreaterThanOrEqual(44);
});

test('switching branches keeps each board separate and ignores a late pal reply', async ({ app }) => {
    const account = await app.account();
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await panel.locator('.neco-games-start').click();
    await panel.locator('.neco-games-cf-column[data-column="0"]').click();
    await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(1, { timeout: 60000 });
    app.provider.mode.hold = palCalls(app)[0].model;
    await panel.locator('.neco-games-cf-column[data-column="1"]').click();
    await expect.poll(() => palCalls(app).length).toBe(2);
    await expect.poll(async () => (await account.branch('main'))?.games?.state.history).toEqual([0, 3, 1]);

    const branchId = await page.evaluate(async avatar => {
        const { createConversationBranchForAvatar } = await import('/scripts/neconyan-conversation/context.js');
        const { openConversationWorkspaceForAvatar } = await import('/scripts/neconyan-conversation/chrome.js');
        const branch = createConversationBranchForAvatar(avatar, 'Separate game');
        openConversationWorkspaceForAvatar(avatar, { branchId: branch.id, showToast: false });
        return branch.id;
    }, account.avatar);
    await expect(panel.locator('.neco-games-card[data-game="minesweeper"]')).toBeVisible();
    await panel.locator('.neco-games-card[data-game="minesweeper"]').click();
    await panel.locator('.neco-games-start').click();
    await expect.poll(async () => (await account.branch(branchId))?.games?.id).toBe('minesweeper');
    await app.release();
    await expect.poll(() => palCalls(app).every(call => call.completedAt !== null)).toBe(true);
    await expect(panel.locator('.neco-games-mines-grid')).toBeVisible();
    expect((await account.branch('main')).games.state.history).toEqual([0, 3, 1]);
    expect((await account.branch(branchId)).games.id).toBe('minesweeper');

    await page.evaluate(async avatar => {
        const { openConversationWorkspaceForAvatar } = await import('/scripts/neconyan-conversation/chrome.js');
        openConversationWorkspaceForAvatar(avatar, { branchId: 'main', showToast: false });
    }, account.avatar);
    await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(2, { timeout: 60000 });
    await expect.poll(async () => (await account.branch('main'))?.games?.state.history).toEqual([0, 3, 1, 3]);
    expect((await account.branch(branchId)).games.id).toBe('minesweeper');

    app.provider.mode.hold = palCalls(app)[0].model;
    await panel.locator('.neco-games-cf-column[data-column="2"]').click();
    await expect.poll(() => palCalls(app).length).toBe(4);
    await expect.poll(async () => (await account.branch('main'))?.games?.state.history).toEqual([0, 3, 1, 3, 2]);
    await account.changeStore(store => { store.characters[account.threadKey].activeBranchId = branchId; });
    await page.evaluate(async () => (await import('/scripts/neconyan-conversation/store-sync.js')).refreshConversationStore());
    await expect(panel.locator('.neco-games-mines-grid')).toBeVisible();
    await app.release();
    await expect.poll(() => palCalls(app).every(call => call.completedAt !== null)).toBe(true);
    expect((await account.branch('main')).games.state.history).toEqual([0, 3, 1, 3, 2]);
    expect((await account.branch(branchId)).games.id).toBe('minesweeper');
});

test('a refreshed game deletion cancels a pending pal turn and a reset branch can save again', async ({ app }) => {
    const account = await app.account();
    app.provider.mode.reply = body => ({ choices: [{ message: { role: 'assistant', content: palReply(body) } }] });
    const page = await account.open();
    const panel = await openPanel(page);
    await panel.locator('.neco-games-card[data-game="connect-four"]').click();
    await panel.locator('.neco-games-start').click();
    await panel.locator('.neco-games-cf-column[data-column="0"]').click();
    await expect(panel.locator('.neco-games-cf-cell[data-seat="y"]')).toHaveCount(1, { timeout: 60000 });
    app.provider.mode.hold = palCalls(app)[0].model;
    await panel.locator('.neco-games-cf-column[data-column="1"]').click();
    await expect.poll(() => palCalls(app).length).toBe(2);
    await expect.poll(async () => (await account.branch('main'))?.games?.state.history).toEqual([0, 3, 1]);

    await account.changeStore(store => { delete store.characters[account.threadKey].branches.main.games; });
    await page.evaluate(async () => (await import('/scripts/neconyan-conversation/store-sync.js')).refreshConversationStore());
    await expect(panel.locator('.neco-games-card[data-game="minesweeper"]')).toBeVisible();
    await app.release();
    await expect.poll(() => palCalls(app).every(call => call.completedAt !== null)).toBe(true);
    expect((await account.branch('main')).games).toBeUndefined();

    await account.changeStore(store => { store.characters[account.threadKey].branches.main.lifetimeSeed = 'reset-empty-game-branch'; });
    await page.evaluate(async () => (await import('/scripts/neconyan-conversation/store-sync.js')).refreshConversationStore());
    await panel.locator('.neco-games-card[data-game="minesweeper"]').click();
    await panel.locator('.neco-games-start').click();
    await expect.poll(async () => (await account.branch('main'))?.games?.id).toBe('minesweeper');
});

test('M136-B games show a checked king, scoped hint and persisted result with literal game and Pal names', async ({ app }) => {
    const account = await app.account();
    let state = chess.createState({ options: { first: 'pal' } });
    for (const [from, to] of [['e2', 'e4'], ['f7', 'f6'], ['d1', 'h5']]) {
        state = chess.applyMove(state, { from: CHESS_INTERNALS.squareIndex(from), to: CHESS_INTERNALS.squareIndex(to) });
    }
    await account.changeStore(store => {
        store.characters[account.threadKey].branches.main.games = { version: 1, id: 'chess', difficulty: 'normal', options: { first: 'pal' }, state, startedAt: 1 };
    });
    const page = await account.open();
    await page.evaluate(async () => {
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), {
            Chess: 'wrong game', 'Durable Nova': 'wrong Pal', 'With ${0}': 'wrong frame',
            'scoped.games.with_pal': '[${0}] partner', 'scoped.games.chess_your_check': '#${0} checked',
            'scoped.games.hint': '[${0}] hint', 'scoped.games.picross_hint_paint': 'c${1} r${0}',
            'scoped.games.result_solved': '[${0}] solved fixture', 'scoped.count.games_picross_solved_other': '${0} taps fixture',
            'Drop in column ${0}': '[${0}] drop', 'Column ${0}, full': '[${0}] full', 'Column ${0}': 'wrong column',
        });
    });
    const panel = await openPanel(page);
    await expect(panel.locator('.neco-games-game-name')).toHaveText('Chess');
    await expect(panel.locator('.neco-games-game-meta')).toContainText('[Durable Nova] partner');
    await expect(panel.locator('.neco-games-status')).toHaveText('#2 checked');
    await expect(panel.locator('.neco-games-chess-square.is-check')).toHaveAttribute('data-square', 'e8');
    await panel.locator('.neco-games-back').click();
    await expect(panel.locator('[data-game="chess"] .neco-games-card-name')).toHaveText('Chess');
    await panel.locator('.neco-games-card[data-game="picross"]').click();
    await panel.locator('.neco-games-choice', { hasText: 'Small (5 by 5)' }).click();
    await panel.locator('.neco-games-start').click();
    await expect.poll(async () => (await savedRecord(account))?.id).toBe('picross');
    const puzzle = (await savedRecord(account)).state;
    const first = puzzle.answer.indexOf(1);
    await panel.locator('.neco-games-hint').click();
    await expect(panel.locator('.neco-games-note')).toHaveText(`[c${first % puzzle.cols + 1} r${Math.floor(first / puzzle.cols) + 1}] hint`);
    const paintedCells = [...puzzle.answer.entries()].filter(([, value]) => value);
    for (const [index] of paintedCells) {
        await panel.locator(`.neco-games-picross-cell[data-cell="${index}"]`).click();
    }
    await expect(panel.locator('.neco-games-status')).toHaveText(`${puzzle.answer.filter(Boolean).length} taps fixture`);
    await expect.poll(() => oocNotes(account)).toEqual([PUZZLE, '[Picross] solved fixture']);
    // Render a legally filled column beside a playable one through the actual board view.
    const labels = await page.evaluate(async () => {
        const { RULES } = await import('/scripts/neconyan-conversation/games/rules/connect-four.js');
        const { createConnectFourView } = await import('/scripts/neconyan-conversation/games/views/connect-four.js');
        const { applyLocale } = await import('/scripts/i18n.js');
        let state = RULES.createState();
        for (let i = 0; i < 6; ++i) state = RULES.applyMove(state, { column: 0 });
        const board = createConnectFourView();
        board.setState(state, { interactive: true });
        document.body.append(board.element);
        applyLocale(board.element);
        const labels = [...board.element.querySelectorAll('button')].slice(0, 2).map(button => button.getAttribute('aria-label'));
        board.element.remove();
        return labels;
    });
    expect(labels).toEqual(['[1] full', '[2] drop']);
    await page.close();
    const again = await account.open();
    await openPanel(again);
    expect(await oocNotes(account)).toEqual([PUZZLE, '[Picross] solved fixture']);
});

test('M136-B a group game names both Pals in the selected language on the board and saved result', async ({ app }) => {
    const account = await app.account();
    const { avatar, personaId } = account;
    const created = await account.context.request.post('/api/characters/create', { headers: account.headers,
        data: { ch_name: 'Recap $&', description: 'Second group member.', first_mes: 'Hello.' } });
    expect(created.ok()).toBe(true);
    const partner = await created.text();
    const api = '/api/neconyan-conversation';
    const { version } = await account.post(api + '/store/get');
    const { group } = await account.post(api + '/group/create', { version, personaId, members: [avatar, partner],
        name: 'Board group', settings: { enabled: true, availability: 'online', auto_character_chat: false } });
    const current = await account.post(api + '/store/get');
    await account.post(api + '/message/append', { version: current.version, personaId, avatar, groupId: group.id, text: 'Group game fixture' });
    const groupKey = Object.keys((await account.store()).characters).find(key => key.includes('group:' + group.id + ':') && key.endsWith(':' + avatar));
    expect(groupKey).toBeTruthy();
    let state = connectFour.createState();
    for (const column of [0, 6, 1, 6, 2, 5]) state = connectFour.applyMove(state, { column });
    await account.changeStore(store => {
        store.characters[groupKey].branches.main.games = { version: 1, id: connectFour.id, difficulty: 'normal', options: {}, state, startedAt: 1 };
    });
    await account.context.addInitScript(() => window.localStorage.setItem('language', 'pt-br'));
    const page = await account.open({ workspace: false });
    await page.evaluate(async ({ avatar, groupId }) => {
        await window.SillyTavern.getContext().getCharacters();
        const { addLocaleData, getCurrentLocale } = await import('/scripts/i18n.js');
        addLocaleData(getCurrentLocale(), { 'Durable Nova': 'wrong first Pal', 'Recap $&': 'wrong second Pal',
            'scoped.games.with_pal': '[${0}] parceiros', 'scoped.games.result_you_won': '[${1}] ganhou ${0}' });
        const { openConversationWorkspaceForAvatar } = await import('/scripts/neconyan-conversation/chrome.js');
        await openConversationWorkspaceForAvatar(avatar, { groupId });
    }, { avatar, groupId: group.id });
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-br');
    const board = await openPanel(page);
    await expect(board.locator('.neco-games-game-meta')).toContainText('[Durable Nova e Recap $&] parceiros');
    await board.locator('.neco-games-cf-column[data-column="3"]').click();
    const notes = async () => (await account.store()).characters[groupKey].branches.main.messages.filter(message => message.extra?.conversation_mode_ooc).map(message => message.mes);
    await expect.poll(notes).toContain('[Durable Nova e Recap $&] ganhou Connect Four');
});

async function checkPuzzleMarker(panel, cells, hint, cols) {
    const index = hint.row * cols + hint.col;
    const marker = panel.locator('.is-hint');
    const target = cells.nth(index);
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAttribute('data-cell', String(index));
    await expect(target).toBeVisible();
    const indicator = await target.evaluate(async cell => {
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const canvas = document.createElement('canvas').getContext('2d');
        const channels = color => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
            return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        let background = channels(getComputedStyle(cell).backgroundColor);
        if (background[3] === 0) background = channels(getComputedStyle(cell.parentElement).backgroundColor);
        const hintStyle = getComputedStyle(cell, '::after');
        return {
            content: hintStyle.content,
            style: hintStyle.borderTopStyle,
            width: Number.parseFloat(hintStyle.borderTopWidth),
            contrast: contrastRatio(channels(hintStyle.borderTopColor), background),
        };
    });
    expect(indicator).toMatchObject({ content: '""', style: 'dashed', width: 2 });
    expect(indicator.contrast).toBeGreaterThanOrEqual(3);
    return target;
}

async function checkPuzzleHintFocus(page, cells, target, hint, cols) {
    const direction = hint.col + 1 < cols ? 1 : -1;
    const neighbor = cells.nth(hint.row * cols + hint.col + direction);
    await target.focus();
    await page.keyboard.press(direction === 1 ? 'ArrowRight' : 'ArrowLeft');
    await expect(neighbor).toBeFocused();
    await expect(neighbor).toHaveCSS('outline-style', 'solid');
    await expect(neighbor).toHaveCSS('outline-width', '2px');
    await page.keyboard.press(direction === 1 ? 'ArrowLeft' : 'ArrowRight');
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS('outline-style', 'solid');
    await expect(target).toHaveCSS('outline-width', '2px');
}

async function capturePuzzleCaption(page, phone, name) {
    if (!captionScreenshots) return;
    await page.screenshot({ path: path.join(captionScreenshots, `puzzle-${name}-${phone ? 'phone' : 'desktop'}.png`) });
}

async function checkPuzzleCaptions(app, phone) {
    const account = await app.account({ phone });
    let field = mines.applyMove(mines.createState({ options: { size: 'easy' }, random: () => 0.25 }), { row: 3, col: 3, value: 'reveal' });
    const covered = field.revealed.flatMap((revealed, index) => revealed ? [] : [index]);
    for (const index of covered.slice(0, 11)) {
        field = mines.applyMove(field, { row: Math.floor(index / field.cols), col: index % field.cols, value: 'flag' });
    }
    await account.changeStore(store => {
        store.characters[account.threadKey].branches.main.games = {
            version: 1, id: 'minesweeper', difficulty: 'normal', options: { size: 'easy' }, state: field, startedAt: 1,
        };
    });
    await account.context.addInitScript(() => window.localStorage.setItem('language', 'de-de'));
    const minesCaptions = {
        'scoped.games.mines_hint_reveal': 'Spalte ${1}, Zeile ${0} aufdecken',
        'scoped.games.mines_progress_flags': 'Minen ${3}; frei ${0}/${1}; Flaggen ${2}',
    };
    const paintCaption = { 'scoped.games.picross_hint_paint': 'Spalte ${1}, Zeile ${0} ausfüllen' };
    const clearCaption = { 'scoped.games.picross_hint_clear': 'Spalte ${1}, Zeile ${0} leeren' };
    const captionKeys = Object.keys({ ...minesCaptions, ...paintCaption, ...clearCaption });
    await account.context.route(/\/locales\/(?:neconyan\/)?de-de\.json(?:\?|$)/, async route => {
        const response = await route.fetch();
        const dictionary = { ...await response.json() };
        for (const key of captionKeys) delete dictionary[key];
        if (new URL(route.request().url()).pathname.endsWith('/neconyan/de-de.json')) {
            Object.assign(dictionary, {
                'scoped.games.hint': 'Hint: ${0}.',
                'scoped.games.mines_reveal': 'Obsolete reveal ${0}/${1}',
                'scoped.games.mines_progress': 'Obsolete progress ${0}/${1}/${2}',
                'scoped.games.picross_paint': 'Obsolete paint ${0}/${1}',
                'scoped.games.picross_clear': 'Obsolete clear ${0}/${1}',
                'Uncover row ${0}, column ${1}': 'Ordinary reveal ${0}/${1}',
                'Clear row ${0}, column ${1}': 'Ordinary clear ${0}/${1}',
                'Paint row ${0}, column ${1}': 'Ordinary paint ${0}/${1}',
            });
        }
        await route.fulfill({ response, json: dictionary });
    });
    const page = await account.open();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-de');
    const panel = await openPanel(page);
    const status = panel.locator('.neco-games-status');
    const hintButton = panel.locator('.neco-games-hint');
    const note = panel.locator('.neco-games-note');
    const mineCells = panel.locator('.neco-games-mines-cell');
    const mineBoard = () => mineCells.evaluateAll(cells => cells.map(cell => [
        cell.classList.contains('is-revealed'), cell.classList.contains('is-flagged'),
    ]));
    const addCaptions = captions => page.evaluate(async captions => {
        const { addLocaleData } = await import('/scripts/i18n.js');
        addLocaleData('de-de', captions);
    }, captions);
    const revealed = field.revealed.filter(Boolean).length;
    const mineHint = mines.hintCell(field);
    await expect(status).toHaveText(`${revealed} of 54 safe cells uncovered. Flags placed: 11. Total mines: 10.`);
    const minesBefore = await mineBoard();
    expect(minesBefore).toHaveLength(64);
    expect(minesBefore.filter(([, flagged]) => flagged)).toHaveLength(11);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Uncover row ${mineHint.row + 1}, column ${mineHint.col + 1}.`);
    const mineTarget = await checkPuzzleMarker(panel, mineCells, mineHint, field.cols);
    await expect(mineTarget).not.toHaveClass(/is-revealed|is-flagged/);
    await capturePuzzleCaption(page, phone, 'mines-uncover');
    expect(await mineBoard()).toEqual(minesBefore);
    expect((await savedRecord(account)).state).toEqual(field);

    await addCaptions(minesCaptions);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Spalte ${mineHint.col + 1}, Zeile ${mineHint.row + 1} aufdecken.`);
    await expect(status).toHaveText(`Minen 10; frei ${revealed}/54; Flaggen 11`);
    expect(await mineBoard()).toEqual(minesBefore);
    await checkPuzzleHintFocus(page, mineCells, mineTarget, mineHint, field.cols);
    await mineTarget.click();
    await expect(mineTarget).toHaveClass(/is-revealed/);
    await expect(panel.locator('.is-hint')).toHaveCount(0);
    await expect(note).toBeHidden();

    await panel.locator('.neco-games-back').click();
    await panel.locator('.neco-games-card[data-game="picross"]').click();
    await panel.locator('.neco-games-choices .neco-games-choice').first().click();
    await panel.locator('.neco-games-start').click();
    await expect.poll(async () => (await savedRecord(account))?.id).toBe('picross');
    const puzzle = (await savedRecord(account)).state;
    const cells = panel.locator('.neco-games-picross-cell');
    const values = () => cells.evaluateAll(elements => elements.map(element => Number(element.dataset.value)));
    const paint = picross.hintCell(puzzle);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Paint row ${paint.row + 1}, column ${paint.col + 1}.`);
    const paintTarget = await checkPuzzleMarker(panel, cells, paint, puzzle.cols);
    await expect(paintTarget).toHaveAttribute('data-value', '0');
    await capturePuzzleCaption(page, phone, 'picross-paint');
    expect(await values()).toEqual(puzzle.cells);
    await addCaptions(paintCaption);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Spalte ${paint.col + 1}, Zeile ${paint.row + 1} ausfüllen.`);
    expect(await values()).toEqual(puzzle.cells);

    await panel.locator('.neco-games-picross-tool').nth(1).click();
    await paintTarget.click();
    await expect(paintTarget).toHaveAttribute('data-value', '2');
    await expect(panel.locator('.is-hint')).toHaveCount(0);
    const crossed = await values();
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Spalte ${paint.col + 1}, Zeile ${paint.row + 1} ausfüllen.`);
    await checkPuzzleMarker(panel, cells, paint, puzzle.cols);
    expect(await values()).toEqual(crossed);
    await panel.locator('.neco-games-picross-tool').first().click();

    const wrong = puzzle.answer.indexOf(0);
    await panel.locator(`.neco-games-picross-cell[data-cell="${wrong}"]`).click();
    const painted = puzzle.answer.map((value, index) => index === wrong ? 1 : value);
    for (const [index, answer] of puzzle.answer.entries()) {
        if (answer) await panel.locator(`.neco-games-picross-cell[data-cell="${index}"]`).click();
    }
    await expect.poll(async () => (await savedRecord(account))?.state.cells).toEqual(painted);
    const clear = picross.hintCell((await savedRecord(account)).state);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Clear row ${clear.row + 1}, column ${clear.col + 1}.`);
    const clearTarget = await checkPuzzleMarker(panel, cells, clear, puzzle.cols);
    await expect(clearTarget).toHaveAttribute('data-value', '1');
    await capturePuzzleCaption(page, phone, 'picross-clear');
    expect(await values()).toEqual(painted);
    await addCaptions(clearCaption);
    await hintButton.click();
    await expect(note).toHaveText(`Hint: Spalte ${clear.col + 1}, Zeile ${clear.row + 1} leeren.`);
    expect(await values()).toEqual(painted);
    expect((await savedRecord(account)).state.cells).toEqual(painted);
    await checkPuzzleHintFocus(page, cells, clearTarget, clear, puzzle.cols);

    // Replace only the saved game. The app stays on the same open chat and branch.
    await account.changeStore(store => {
        const games = store.characters[account.threadKey].branches.main.games;
        games.startedAt += 1;
        games.state = puzzle;
    });
    await page.evaluate(async () => (await import('/scripts/neconyan-conversation/store-sync.js')).refreshConversationStore());
    await expect.poll(values).toEqual(puzzle.cells);
    await expect(panel.locator('.is-hint')).toHaveCount(0);
    await expect(note).toBeHidden();
}

for (const phone of [true, false]) {
    test(`M140 puzzle hints mark all three actions without playing a move and count all flags on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        await checkPuzzleCaptions(app, phone);
    });
}
