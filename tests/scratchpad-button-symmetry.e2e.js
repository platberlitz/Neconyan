/* global document, getComputedStyle, Node, window */
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari } from './ios-safari-emulation.js';
import { openContextDrawer, openScratchpadContext } from './neconyan-scratchpad-context-helpers.js';

/**
 * Buttons that sit together in Scratchpad read as one set: on every line they share one width,
 * they all share one height, and no label is clipped. Every row is measured as drawn.
 */

function measureRow(selector) {
    const row = document.querySelector(selector);
    if (!row) return null;
    const carriesText = node => [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
    const measure = (element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
            width: box.width,
            height: box.height,
            top: box.top,
            // An icon glyph may spill a little; text that does not fit is the defect.
            clipped: [element, ...element.querySelectorAll('*')].filter(carriesText).some(node => node.scrollWidth > node.clientWidth + 1),
            hidden: style.display === 'none' || style.visibility === 'hidden' || box.width === 0 || box.height === 0,
        };
    };
    const buttons = [...row.children]
        .filter(child => child.matches('button, .menu_button, a.scratchpad-button'))
        .map(measure)
        .filter(item => !item.hidden);
    return buttons.length > 1 ? buttons : null;
}

function textLines(selector) {
    return [...document.querySelectorAll(selector)]
        .filter(button => button.getBoundingClientRect().width > 0)
        .map((button) => {
            const range = document.createRange();
            range.selectNodeContents(button.querySelector('span') ?? button);
            return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        });
}

function linesOf(buttons) {
    const lines = [];
    for (const item of buttons) {
        const line = lines.find(group => Math.abs(group[0].top - item.top) < 2);
        if (line) line.push(item);
        else lines.push([item]);
    }
    return lines;
}

function describeRow(selector, buttons) {
    const widths = linesOf(buttons).map(line => line.map(item => item.width.toFixed(1)).join(' | ')).join(' / ');
    const heights = [...new Set(buttons.map(item => item.height.toFixed(1)))].join(', ');
    return `${selector}: widths ${widths || 'none'}; heights ${heights || 'none'}${buttons.some(item => item.clipped) ? '; a label is clipped' : ''}`;
}

function isOneSet(buttons) {
    if (!buttons || buttons.some(item => item.clipped)) return false;
    const heights = buttons.map(item => item.height);
    if (Math.max(...heights) - Math.min(...heights) >= 1) return false;
    return linesOf(buttons).every(line => line.every(item => Math.abs(item.width - line[0].width) < 1));
}

async function expectOneSet(page, selector) {
    await expect.poll(async () => {
        const buttons = await page.evaluate(measureRow, selector);
        return isOneSet(buttons) ? true : describeRow(selector, buttons ?? []);
    }, { message: `the buttons in ${selector} read as one set` }).toBe(true);
}

async function expectSquares(page, selector, minimum) {
    await expect.poll(async () => page.locator(selector).evaluateAll((buttons, min) => {
        const sizes = buttons.map((button) => {
            const box = button.getBoundingClientRect();
            return [box.width, box.height];
        }).filter(([width, height]) => width > 0 && height > 0);
        return sizes.length > 0 && sizes.every(([width, height]) => Math.abs(width - height) < 1 && Math.min(width, height) >= min)
            ? true
            : sizes.map(([width, height]) => `${width.toFixed(1)}x${height.toFixed(1)}`).join(' ');
    }, minimum), { message: `the buttons in ${selector} are squares of at least ${minimum}px` }).toBe(true);
}

// In a narrow panel the four chat tools form a 2x2 grid. It spans the row from edge to edge,
// the same width as the other content in the panel, instead of shrinking to its labels on the right.
async function expectGridFillsRow(page, selector) {
    await expect.poll(async () => page.evaluate((selector) => {
        const tools = document.querySelector(selector);
        const box = tools.getBoundingClientRect();
        if (getComputedStyle(tools).display !== 'grid') return 'still a single row';
        const row = tools.parentElement;
        const rowStyle = getComputedStyle(row);
        const left = row.getBoundingClientRect().left + parseFloat(rowStyle.paddingLeft);
        const right = row.getBoundingClientRect().right - parseFloat(rowStyle.paddingRight);
        const buttons = [...tools.children].map(child => child.getBoundingClientRect());
        const lines = [buttons.filter((_, index) => index < 2), buttons.filter((_, index) => index >= 2)];
        const spansRow = Math.abs(box.left - left) <= 1 && Math.abs(box.right - right) <= 1;
        const evenColumns = lines.every((line) => {
            const widths = line.map(item => item.width);
            return Math.abs(widths[0] - widths[1]) < 1 && Math.abs(line[0].left - buttons[0].left) < 1;
        });
        return buttons.length === 4 && spansRow && evenColumns
            ? true
            : `grid ${box.left.toFixed(1)}..${box.right.toFixed(1)}, row ${left.toFixed(1)}..${right.toFixed(1)}, buttons ${buttons.map(item => item.width.toFixed(1)).join(' ')}`;
    }, selector), { message: `the 2x2 grid in ${selector} spans the row with even columns` }).toBe(true);
}

async function closePopup(page) {
    // Leaving through Cancel keeps the pending changes for the rows that follow.
    const cancel = page.locator('dialog.popup[open] .popup-button-cancel:visible');
    if (await cancel.count()) await cancel.first().click();
    else await page.locator('dialog.popup[open] .popup-button-ok').first().click();
    await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
}

for (const phone of [false, true]) {
    test(`scratchpad button rows are symmetrical on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
        test.setTimeout(300000);
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {} });
        if (phone) await installIPhoneSafari(account.context, { standalone: true });
        await account.post('/api/worldinfo/edit', { name: 'Harbour', data: { entries: {
            0: { uid: 0, comment: 'Ferry', key: ['ferry'], content: 'The old timetable.' },
        } } });
        const page = await account.open();
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
        await expect(page.locator('.scratchpad-composer')).toBeEnabled();
        const source = await page.evaluate(async () => {
            const { currentSource, wireSource } = await import('/scripts/scratchpad/context.js');
            return wireSource(currentSource());
        });
        // The most recent import opens, so this one goes in first and stays closed.
        await account.post('/api/scratchpad/session/import', { source, session: { name: 'Earlier session', messages: [
            { role: 'user', text: 'An older conversation.' },
        ] } });
        const changes = [
            { type: 'character', character: 'Durable Nova', field: 'description', value: 'Nova waits by the quiet harbour.' },
            { type: 'lorebook', action: 'edit', book: 'Harbour', uid: 0, content: 'The new timetable.' },
        ];
        await account.post('/api/scratchpad/session/import', { source, session: { name: 'Symmetry session', messages: [
            { role: 'user', text: 'What changes do you suggest?' },
            { role: 'assistant', text: 'Two fixes.\n' + changes.map(change => '```scratchpad-change\n' + JSON.stringify(change) + '\n```').join('\n') },
            { role: 'assistant', text: 'One more thing.\n```neconyan-share-request\n' + JSON.stringify({ items: ['lastPrompt', 'regex'], reason: 'I need more about you.' }) + '\n```' },
        ] } });
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
        await expect(page.locator('.scratchpad-change')).toHaveCount(2);
        await expect(page.locator('.scratchpad-share-actions')).toBeVisible();

        // Beside the chat the header shows icons only: squares, none smaller than a tap target.
        await expectSquares(page, '.scratchpad-header-actions > button', phone ? 44 : 36);
        await expectOneSet(page, '.scratchpad-tabs');
        await expectOneSet(page, '.scratchpad-chat-tools');
        await expect.poll(async () => page.locator('.scratchpad-chat-tools > button:visible').evaluateAll(buttons =>
            new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top))).size), { message: 'the three English chat tools are one line' }).toBe(1);
        await expectOneSet(page, '.scratchpad-change-actions');
        // A share card with three choices lines up as a pair plus one that spans the card.
        await expectOneSet(page, '.scratchpad-share-actions');
        expect(await page.locator('.scratchpad-share-actions > button').evaluateAll(buttons => buttons.length)).toBe(3);

        // The message editor splits its row in two.
        await page.locator('.scratchpad-message.is-user .scratchpad-message-menu > summary').first().click();
        await page.locator('.scratchpad-message.is-user .scratchpad-message-actions button[title="Edit"]').click();
        await expectOneSet(page, '.scratchpad-editor-actions');
        await page.locator('.scratchpad-editor-actions button', { hasText: 'Cancel' }).click();
        await expect(page.locator('.scratchpad-editor-actions')).toBeHidden();

        // A generated picture that can become an avatar has two links and a review button. In a
        // picture column that is too narrow for all three, the links pair up and the review takes
        // the whole line, both lines one height. Only the image card is substituted.
        const pictureRow = '.scratchpad-generated-actions';
        await page.evaluate((selector) => {
            const card = document.createElement('div');
            card.className = 'scratchpad-change scratchpad-image-card';
            const pictures = document.createElement('div');
            pictures.className = 'scratchpad-generated-images';
            pictures.style.width = '216px';
            const figure = document.createElement('figure');
            figure.className = 'scratchpad-generated-figure';
            const row = document.createElement('figcaption');
            row.className = selector.slice(1);
            for (const [tag, text, className] of [['a', 'Open', 'scratchpad-button scratchpad-image-link'], ['a', 'Download', 'scratchpad-button scratchpad-image-link'], ['button', 'Use as avatar', 'menu_button scratchpad-button']]) {
                const item = document.createElement(tag);
                item.className = className;
                item.textContent = text;
                if (tag === 'a') item.href = '#';
                row.append(item);
            }
            figure.append(row);
            pictures.append(figure);
            card.append(pictures);
            document.querySelector('.scratchpad-message.is-assistant').append(card);
        }, pictureRow);
        await expect(page.locator(pictureRow)).toBeVisible();
        await expectOneSet(page, pictureRow);
        // The review takes the whole line below the pair of links.
        expect(await page.locator(pictureRow).evaluate((row) => {
            const [open, download, review] = [...row.children].map(item => item.getBoundingClientRect().width);
            return review > open + download;
        })).toBe(true);

        // The stops of the compose menu match, once it is open.
        await page.locator('.scratchpad-compose-row .scratchpad-plus').click();
        await expect(page.locator('#scratchpad-compose-menu')).toBeVisible();
        await expectOneSet(page, '#scratchpad-compose-menu');
        await page.keyboard.press('Escape');
        await expect(page.locator('#scratchpad-compose-menu')).toBeHidden();

        // Both review dialogs split their confirm row evenly, and a long label wraps whole.
        await page.locator('.scratchpad-change-actions button').first().click();
        await expect(page.locator('dialog.popup[open] .popup-controls')).toBeVisible();
        await expectOneSet(page, 'dialog.popup[open] .popup-controls');
        await closePopup(page);
        await page.locator('.scratchpad-review-all').click();
        await expect(page.locator('.scratchpad-batch')).toBeVisible();
        await expectOneSet(page, 'dialog.popup[open] .popup-controls');
        await closePopup(page);
        await expect(page.locator('.scratchpad-batch')).toBeHidden();

        // The assistant library opens on an even pair.
        await page.locator('.scratchpad-chat-top button[title="Choose or add an assistant"]').click();
        await expect(page.locator('.scratchpad-library')).toBeVisible();
        await expectOneSet(page, '.scratchpad-library > .scratchpad-library-actions');
        await closePopup(page);

        // With Round table on, the fourth chat tool keeps the set even.
        const roundTable = page.locator('.scratchpad-chat-tools .scratchpad-round-table');
        await roundTable.click();
        await expect(page.locator('.scratchpad-chat-tools .scratchpad-random')).toBeVisible();
        await expectOneSet(page, '.scratchpad-chat-tools');
        if (phone) {
            await expect.poll(async () => page.locator('.scratchpad-chat-tools > button').evaluateAll(buttons =>
                Math.min(...buttons.map(button => button.getBoundingClientRect().height))), { message: 'the chat tools keep a tap target' }).toBeGreaterThanOrEqual(44);
        }
        // In a narrow panel the four tools pair up in a grid that fills the row.
        await expectGridFillsRow(page, '.scratchpad-chat-tools');
        await roundTable.click();

        // The picture buttons in the assistant editor keep their compact size beside the portrait;
        // matching a row never stretches them to the picture's height.
        await page.locator('.scratchpad-chat-top button[title="Choose or add an assistant"]').click();
        await page.locator('.scratchpad-library > .scratchpad-library-actions button').first().click();
        const editor = page.locator('dialog.popup[open]');
        await editor.locator('.scratchpad-library-picture').waitFor();
        await editor.locator('input[aria-label="Assistant picture"]').setInputFiles({
            name: 'symmetry.png', mimeType: 'image/png',
            buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
        });
        await expect(editor.locator('button[aria-label="Remove picture"]')).toBeVisible();
        expect(await editor.locator('.scratchpad-library-picture').evaluate((row) => {
            const [portrait, ...buttons] = [...row.children].filter(child => child.matches('img, button') && child.getBoundingClientRect().width > 0)
                .map(child => child.getBoundingClientRect());
            return {
                besidePortrait: buttons.every(button => Math.abs(button.top + button.height / 2 - (portrait.top + portrait.height / 2)) < 2),
                shorterThanPortrait: buttons.every(button => button.height < portrait.height),
                heights: buttons.map(button => button.height.toFixed(1)).join(' '),
                portrait: portrait.height.toFixed(1),
            };
        })).toEqual(expect.objectContaining({ besidePortrait: true, shorterThanPortrait: true }));
        await closePopup(page);

        if (!phone) {
            // A wide panel gives the header buttons their labels back, each on one line.
            const layout = page.locator('.scratchpad-header-actions .scratchpad-layout-toggle');
            await layout.click();
            await expect(layout).toContainText('Beside chat');
            await expectOneSet(page, '.scratchpad-header-actions');
            await expect.poll(async () => page.evaluate(textLines, '.scratchpad-header-actions > button'), { message: 'the header labels stay on one line' }).toEqual([1, 1, 1]);
            await expectOneSet(page, '.scratchpad-chat-tools');
            await expectOneSet(page, '.scratchpad-change-actions');
            await expectOneSet(page, '.scratchpad-share-actions');
            await layout.click();
            await expect(layout).toContainText('Full width');
        }

        // The Context tab pairs its buttons the same way.
        await openScratchpadContext(page, 'sharing');
        await openContextDrawer(page, 'notes');
        await expect(page.locator('.scratchpad-notes > .scratchpad-note-actions')).toBeVisible();
        await expectOneSet(page, '.scratchpad-notes > .scratchpad-note-actions');
        await expectOneSet(page, '.scratchpad-context-tabs');

        // Session tools are one set of squares, Open included.
        await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'sessions' }));
        const actions = page.locator('.scratchpad-session:not(.is-active) .scratchpad-session-actions').first();
        await expect(actions).toBeVisible();
        await expect.poll(async () => actions.evaluate((row) => {
            const sizes = [...row.querySelectorAll('button')].map((button) => {
                const box = button.getBoundingClientRect();
                return `${box.width.toFixed(1)}x${box.height.toFixed(1)}`;
            });
            return sizes.length >= 4 && sizes.every(size => size === sizes[0]) ? true : sizes.join(' ');
        }), { message: 'the session actions are the same size' }).toBe(true);
        await expectOneSet(page, '#neconyan-scratchpad .scratchpad-session-tools');
    });
}

// Every text that reaches past its chat tool, every tool that reaches past the panel and every
// line of uneven heights.
function chatToolSpills() {
    const tools = document.querySelector('.scratchpad-chat-tools');
    const rowBox = tools.parentElement.getBoundingClientRect();
    const buttons = [...tools.children].filter(button => button.getBoundingClientRect().width > 0);
    const spills = [];
    for (const button of buttons) {
        const box = button.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button.querySelector('span'));
        const textOver = Math.max(0, ...[...range.getClientRects()].map(text => Math.max(
            box.left + 1 - text.left, text.right - (box.right - 1),
            box.top + 1 - text.top, text.bottom - (box.bottom - 1))));
        const rowOver = Math.max(0, rowBox.left - box.left, box.right - rowBox.right);
        if (textOver > 0.5 || rowOver > 0.5) spills.push(`${button.textContent.trim()}: text ${textOver.toFixed(1)}px past its button, button ${rowOver.toFixed(1)}px past the panel`);
        const uneven = buttons.some(other => Math.abs(other.getBoundingClientRect().top - box.top) < 2 && Math.abs(other.getBoundingClientRect().height - box.height) >= 1);
        if (uneven) spills.push(`${button.textContent.trim()}: uneven height on its line`);
    }
    return { captions: buttons.map(button => button.textContent.trim()), spills };
}

for (const phone of [false, true]) {
    for (const language of ['ru-ru', 'uk-ua', 'is-is']) {
        test(`scratchpad chat tools hold their ${language} captions on ${phone ? 'phone' : 'desktop'}`, async ({ app }) => {
            test.setTimeout(300000);
            // A few short words, Random among them, come from the older language file.
            const captions = Object.assign({}, ...['', 'neconyan/'].map(folder =>
                JSON.parse(readFileSync(new URL(`../public/locales/${folder}${language}.json`, import.meta.url), 'utf8'))));
            const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {} });
            if (phone) await installIPhoneSafari(account.context, { standalone: true });
            await account.context.addInitScript(language => window.localStorage.setItem('language', language), language);
            const page = await account.open();
            await page.evaluate(async () => (await import('/scripts/scratchpad/index.js')).openScratchpad({ tab: 'chat' }));
            await expect(page.locator('.scratchpad-composer')).toBeEnabled();
            const layout = page.locator('.scratchpad-header-actions .scratchpad-layout-toggle');
            const check = async (where, names) => {
                const result = await page.evaluate(chatToolSpills);
                expect(result.captions, `${where}: chat tools`).toEqual(names.map(name => captions[name]));
                expect.soft(result.spills, where).toEqual([]);
            };
            const sizes = phone ? [[393, 852], [375, 812], [320, 568]] : [[1280, 900]];
            for (const names of [['Assistants', 'Round table', 'Pinned note'], ['Assistants', 'Round table', 'Random', 'Pinned note']]) {
                if (names.length === 4) {
                    await page.locator('.scratchpad-chat-tools .scratchpad-round-table').click();
                    await expect(page.locator('.scratchpad-chat-tools .scratchpad-random')).toBeVisible();
                }
                for (const [width, height] of sizes) {
                    await page.setViewportSize({ width, height });
                    await check(phone ? `${width}px phone, ${names.length} tools` : `beside the chat, ${names.length} tools`, names);
                    if (!phone) {
                        await layout.click();
                        await check(`full width, ${names.length} tools`, names);
                        await layout.click();
                    }
                }
            }
        });
    }
}
