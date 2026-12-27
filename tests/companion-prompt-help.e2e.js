/* global document, getComputedStyle, window */
import fs from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { applyIOSOnlyCss, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';
import { searchAgentList } from './in-chat-agents-e2e-helpers.js';

const id = 'prompt-help-notes';
const name = 'Help Notes';
const exclusionName = 'Send nothing to the main chat model';
const helpName = label => `${label}: more information`;
const helpButton = (scope, label) => scope.getByRole('button', { name: helpName(label), exact: true });

/** Whether every help button under `scope` names the tooltip that describes it and sits beside it. */
const buttonsWired = scope => scope.locator('.ica--prompt-help-btn').evaluateAll(buttons => buttons.every(button => {
    const target = button.getAttribute('aria-controls');
    const tip = target ? document.getElementById(target) : null;
    return target === button.getAttribute('aria-describedby')
        && tip?.classList.contains('ica--prompt-help-tip')
        && tip.closest('.ica--prompt-help') === button.closest('.ica--prompt-help');
}));

/**
 * Every visible help button under `scope`: a 22px disc, beside its label and inside its own line.
 * A phone rule gives the buttons of the card and the editor a 44px box, and a long label used to wrap its
 * button onto the line below, so both are checked here.
 */
const buttonPlacement = scope => scope.locator('.ica--prompt-help-btn').evaluateAll(buttons => buttons
    .filter(button => button.getClientRects().length > 0)
    .map(button => {
        const box = button.getBoundingClientRect();
        const label = button.closest('.ica--prompt-help')?.previousElementSibling?.getBoundingClientRect();
        const line = button.closest('.ica--prompt-line')?.getBoundingClientRect();
        return {
            name: button.getAttribute('aria-label'),
            size: Math.abs(box.width - 22) <= 0.5 && Math.abs(box.height - 22) <= 0.5,
            disc: parseFloat(getComputedStyle(button).borderTopLeftRadius) >= box.width / 2 - 0.5,
            beside: Boolean(label) && box.top < label.bottom - 2 && box.bottom > label.top + 2 && box.left >= label.right - 1,
            insideLine: Boolean(line) && box.top >= line.top - 1 && box.bottom <= line.bottom + 1 && box.right <= line.right + 1,
        };
    }));

const expectPlaced = async (scope) => {
    const placed = await buttonPlacement(scope);
    expect(placed.length).toBeGreaterThan(0);
    for (const button of placed) {
        expect(button.size, `${button.name}: a 22px button`).toBe(true);
        expect(button.disc, `${button.name}: a round button`).toBe(true);
        expect(button.beside, `${button.name}: beside its label`).toBe(true);
        expect(button.insideLine, `${button.name}: inside its line`).toBe(true);
    }
};

/**
 * The buttons under `scope` whose hit area (the button's box grown by `reach` on every side) is taken by
 * another help button. Each button is scrolled to the middle of the screen first, so a fixed bar above it
 * is never mistaken for a neighbour.
 */
const hitAreasShared = (scope, reach) => scope.locator('.ica--prompt-help-btn').evaluateAll((buttons, grow) => {
    const shared = new Set();
    for (const button of buttons) {
        if (!button.getClientRects().length) continue;
        button.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const box = button.getBoundingClientRect();
        for (let y = box.top - grow; y <= box.bottom + grow; y += 2) {
            for (let x = box.left - grow; x <= box.right + grow; x += 2) {
                if (y < 0 || y >= window.innerHeight || x < 0 || x >= window.innerWidth) continue;
                const other = document.elementFromPoint(x, y)?.closest('.ica--prompt-help-btn');
                if (other && other !== button) shared.add(button.getAttribute('aria-label'));
            }
        }
    }
    return [...shared];
}, reach);

/** Whether everything inside each companion row under `scope` ends within the row. */
const fitsRows = scope => scope.locator('.ica--companion-quick-history').evaluateAll(rows => rows.length > 0 && rows.every(row => {
    const right = row.getBoundingClientRect().right;
    return [...row.querySelectorAll('*')].every(el => el.getBoundingClientRect().right <= right + 1);
}));

/** The tooltip's on-screen box, and whether the browser paints it above everything else. */
async function readTip(page) {
    return page.locator('.ica--prompt-help-tip:popover-open, .ica--prompt-help-tip.ica--prompt-help-tip--local:not([hidden])').evaluate(tip => {
        const box = tip.getBoundingClientRect();
        const probe = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
            left: box.left, right: box.right, top: box.top, bottom: box.bottom,
            width: box.width, height: box.height,
            viewportWidth: document.documentElement.clientWidth, viewportHeight: window.innerHeight,
            scrollWidth: tip.scrollWidth, clientWidth: tip.clientWidth,
            paintsOnTop: tip === probe || tip.contains(probe),
            expanded: tip.closest('.ica--prompt-help').querySelector('.ica--prompt-help-btn').getAttribute('aria-expanded'),
            fontSize: parseFloat(getComputedStyle(tip).fontSize),
            // The arrow outside the box is painted: its point is hit-tested, not clipped by the box.
            arrowPaints: (() => {
                const before = getComputedStyle(tip, '::before');
                const arrowX = box.left + parseFloat(getComputedStyle(tip).borderLeftWidth)
                    + parseFloat(before.left) + parseFloat(before.marginLeft) + parseFloat(before.width) / 2;
                const above = tip.classList.contains('ica--prompt-help-tip--above');
                return document.elementFromPoint(arrowX, above ? box.bottom + 1.5 : box.top - 1.5) === tip;
            })(),
        };
    });
}

for (const phone of [true, false]) {
    test(`help buttons explain 'Sent to the main chat model' without changing anything on ${phone ? 'phone' : 'desktop'}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const account = await app.account({ phone, contextOptions: phone ? IPHONE_SAFARI_CONTEXT : {}, configureSettings(saved) {
            saved.accountStorage = { ...saved.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
            saved.extension_settings.inChatAgents = { globalSettings: { enabled: true, trackerCompanionAutoLoopVersion: 4 } };
        } });
        await account.post('/api/in-chat-agents/save', { id, name, enabled: true, execution: 'companion', category: 'companion',
            prompt: 'Record scene details.', companion: { trigger: 'manual', displayMode: 'panel', includeInChatHistory: true,
                includeAllChatHistory: true, feedback: { enabled: true, depth: 2 } } });
        const page = await account.open({ workspace: false });
        await page.evaluate(async ({ avatar }) => {
            const core = await import('/script.js');
            await core.getCharacters();
            await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
            window.NeconyanShell.openTab('left', 'agents');
            window.toastr?.remove();
        }, { avatar: account.avatar });
        if (phone) await applyIOSOnlyCss(page, { inPlace: true });
        await searchAgentList(page, name, { agentId: id, count: 1 });
        const card = page.locator(`[data-agent-id="${id}"].ica--agent-card`);
        const controls = card.locator(`[data-companion-quick="${id}"]`);
        const openTip = () => page.locator('.ica--prompt-help-tip:popover-open, .ica--prompt-help-tip.ica--prompt-help-tip--local:not([hidden])');
        const agentFile = () => fs.readFile(`${app.dataRoot}/default-user/InChatAgents/${id}.json`, 'utf8');
        const savedAgent = await agentFile();
        const shot = label => page.screenshot({ path: info.outputPath(`prompt-help-${label}.png`), scale: 'css' });
        // Neutral ground for an outside press: the card's name has no action of its own.
        const outside = phone ? card.locator('.ica--card-name') : page.locator('body');
        const dismiss = async (target = outside) => {
            if (phone) await target.tap();
            else await page.mouse.move(4, 4);
        };

        // The card: every line has a button, and a button never overflows its row.
        const cardButtons = controls.locator('.ica--prompt-help-btn');
        expect(await cardButtons.count()).toBeGreaterThanOrEqual(5);
        expect(await controls.locator('.ica--prompt-help-btn[title], controls [title]').count()).toBe(0);
        // Each button names the tooltip it opens, and that is the one that describes it.
        expect(await buttonsWired(controls)).toBe(true);
        expect(await controls.locator('.ica--regex-note, .ica--profile-help').count()).toBe(0);
        // Each visible button is a 22px disc at the end of its own line, nothing in a row reaches past the
        // row (the button's invisible hit area may extend a few pixels into the padding), and no two buttons
        // share a hit area.
        const reach = phone ? 11 : 5;
        await expectPlaced(controls);
        expect(await fitsRows(controls)).toBe(true);
        expect(await hitAreasShared(controls, reach)).toEqual([]);

        const historyCount = helpButton(controls, 'How many history notes');
        await historyCount.scrollIntoViewIfNeeded();
        const keep = controls.getByRole('checkbox', { name: 'Send note history', exact: true });
        const keepBefore = await keep.isChecked();
        if (phone) {
            await historyCount.tap();
        } else {
            await historyCount.hover();
        }
        await expect(openTip()).toBeVisible();
        await expect(openTip()).toContainText('Leave it blank to send all of them.');
        let tip = await readTip(page);
        expect(tip.paintsOnTop).toBe(true);
        expect(tip.expanded).toBe('true');
        expect(tip.left).toBeGreaterThanOrEqual(12);
        expect(tip.right).toBeLessThanOrEqual(tip.viewportWidth - 12);
        expect(tip.top).toBeGreaterThanOrEqual(12);
        expect(tip.bottom).toBeLessThanOrEqual(tip.viewportHeight - 12);
        expect(tip.width).toBeLessThanOrEqual(320);
        expect(tip.scrollWidth).toBeLessThanOrEqual(tip.clientWidth + 1);
        expect(tip.fontSize).toBeGreaterThanOrEqual(12);
        expect(tip.arrowPaints).toBe(true);
        await shot(`card-${phone ? 'phone' : 'desktop'}`);

        // The explanation follows its line, and closing it changes no setting.
        await keep.scrollIntoViewIfNeeded();
        if (phone) {
            // A tap outside (here on the card's name) dismisses it and reaches nothing underneath.
            await openTip().tap();
            await expect(openTip()).toHaveCount(0);
            await helpButton(controls, 'Send note history').tap();
            await expect(openTip()).toContainText('it also gets the notes this companion has saved');
            await outside.tap();
            await expect(openTip()).toHaveCount(0);
            await historyCount.tap();
            await expect(openTip()).toBeVisible();
            await controls.getByRole('checkbox', { name: exclusionName, exact: true }).tap();
            await expect(openTip()).toHaveCount(0);
            await controls.getByRole('checkbox', { name: exclusionName, exact: true }).tap();
            // The card redraws once the change is saved; Quick settings reads the saved choice.
            await expect(controls.getByRole('checkbox', { name: exclusionName, exact: true })).not.toBeChecked();
            await expect(keep).toBeEnabled();
        } else {
            await page.mouse.move(4, 4);
            await expect(openTip()).toHaveCount(0);
            await helpButton(controls, 'Send note history').focus();
            await expect(openTip()).toContainText('it also gets the notes this companion has saved');
            await page.keyboard.press('Escape');
            await expect(openTip()).toHaveCount(0);
            await expect(helpButton(controls, 'Send note history')).toBeFocused();
            await historyCount.click();
            await expect(openTip()).toBeVisible();
            await helpButton(controls, 'Send the newest notes').hover();
            await expect(openTip()).toContainText('gets only the latest notes, in a separate block');
            // A click keeps a hover-open tooltip on screen, and a second click closes it.
            await helpButton(controls, 'Send the newest notes').click();
            await page.mouse.move(4, 4);
            await expect(openTip()).toBeVisible();
            await helpButton(controls, 'Send the newest notes').click();
            await expect(openTip()).toHaveCount(0);
        }
        await expect(keep).toBeChecked({ checked: keepBefore });
        expect(await agentFile()).toBe(savedAgent);

        // Quick settings: the paused line and its button appear together.
        const quick = page.getByRole('dialog', { name: 'Quick settings', exact: true });
        await card.getByRole('button', { name: 'Quick settings', exact: true }).click();
        // `includeHidden` keeps the line findable while it is hidden, so the checks below can see it come back.
        const quickLine = label => quick.locator('.ica--prompt-line').filter({ has: page.getByRole('button', { name: helpName(label), exact: true, includeHidden: true }) });
        const pausedLine = quickLine('Nothing is sent to the main chat model');
        const paused = quick.getByText('Nothing is sent to the main chat model', { exact: true });
        await expect(pausedLine).toHaveCount(1);
        await expect(quick.locator('.ica--prompt-help-btn')).toHaveCount(10);
        // Quick settings gives buttons a 44px box; the help buttons stay 22px discs.
        const discs = await quick.locator('.ica--prompt-help-btn').evaluateAll(buttons => buttons
            .filter(button => button.getBoundingClientRect().width > 0)
            .every(button => { const { width, height } = button.getBoundingClientRect(); return width === 22 && height === 22; }));
        expect(discs).toBe(true);
        await expectPlaced(quick);
        expect(await hitAreasShared(quick, reach)).toEqual([]);
        // The whole line hides with its button, so no '?' is ever left on its own.
        await expect(pausedLine).toHaveAttribute('hidden');
        await expect(paused).toBeHidden();
        await expect(helpButton(quick, 'Nothing is sent to the main chat model')).toBeHidden();
        const quickExclude = quick.getByRole('checkbox', { name: exclusionName, exact: true });
        await quickExclude.scrollIntoViewIfNeeded();
        if (phone) await helpButton(quick, exclusionName).tap();
        else await helpButton(quick, exclusionName).hover();
        await expect(openTip()).toContainText('This companion can still run, remember its notes');
        await shot(`quick-${phone ? 'phone' : 'desktop'}`);
        await dismiss(quick.locator('[data-selection]'));
        await expect(openTip()).toHaveCount(0);
        if (phone) await quickExclude.tap();
        else {
            await quickExclude.focus();
            await page.keyboard.press('Space');
        }
        await expect(pausedLine).not.toHaveAttribute('hidden');
        await expect(paused).toBeVisible();
        await expect(helpButton(quick, 'Nothing is sent to the main chat model')).toBeVisible();
        await expect(helpButton(quick, 'How many history notes')).toBeVisible();
        // Quick settings keeps the saved number when the field is cleared, so its tip offers no 'blank means all'.
        if (phone) await helpButton(quick, 'How many history notes').tap();
        else await helpButton(quick, 'How many history notes').hover();
        await expect(openTip()).toContainText('Once saved, a change applies to this chat straight away and to other chats after the companion’s next note there.');
        await expect(openTip()).not.toContainText('Leave it blank to send all of them.');
        await dismiss(quick.locator('[data-selection]'));
        await expect(openTip()).toHaveCount(0);
        // A line that stacks its field above its button keeps its content inside the dialog
        // (the button's invisible hit area may reach a few pixels into the dialog's padding).
        const fit = await quick.locator('.ica--prompt-line').evaluateAll(lines => lines
            .filter(line => !line.hidden && line.getBoundingClientRect().width > 0)
            .map(line => {
                const right = line.getBoundingClientRect().right;
                return {
                    width: line.getBoundingClientRect().width,
                    dialog: line.closest('dialog').getBoundingClientRect().width,
                    section: line.closest('.ica--quick-fields'),
                    inside: [...line.querySelectorAll('*')].every(el => el.getBoundingClientRect().right <= right + 1),
                };
            })
            .map(line => ({ width: line.width, dialog: line.dialog, inside: line.inside, sectionScroll: line.section.scrollWidth, sectionClient: line.section.clientWidth })));
        expect(fit.length).toBeGreaterThan(0);
        for (const line of fit) {
            expect(line.inside).toBe(true);
            expect(line.width).toBeLessThanOrEqual(line.dialog);
            expect(line.sectionScroll).toBeLessThanOrEqual(line.sectionClient + 1);
        }
        if (phone) await helpButton(quick, 'Nothing is sent to the main chat model').tap();
        else await helpButton(quick, 'Nothing is sent to the main chat model').focus();
        await expect(openTip()).toContainText('While this is on, the main chat model gets nothing');
        await shot(`quick-paused-${phone ? 'phone' : 'desktop'}`);
        if (phone) await dismiss(quick.locator('[data-selection]'));
        else await page.keyboard.press('Escape');
        await expect(openTip()).toHaveCount(0);
        await quick.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(quick).toBeHidden();
        expect(await agentFile()).toBe(savedAgent);

        // The editor: the same buttons, no notes left under them.
        const editor = page.locator('dialog').filter({ has: page.locator('#ica--editor') });
        await card.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
        await editor.getByRole('tab', { name: 'Companion notes', exact: true }).click();
        const promptControls = editor.locator('#ica--companion-prompt-controls');
        await expect(promptControls.locator('.ica--prompt-help-btn')).toHaveCount(10);
        expect(await buttonsWired(promptControls)).toBe(true);
        await expectPlaced(promptControls);
        expect(await hitAreasShared(promptControls, reach)).toEqual([]);
        await expect(promptControls.locator('#ica--companion-prompt-paused')).toBeHidden();
        // With the paused line shown, its button keeps its own hit area as well.
        const editorExclude = editor.getByRole('checkbox', { name: exclusionName, exact: true });
        if (phone) await editorExclude.tap();
        else await editorExclude.check();
        await expect(helpButton(editor, 'Nothing is sent to the main chat model')).toBeVisible();
        await expectPlaced(promptControls);
        expect(await hitAreasShared(promptControls, reach)).toEqual([]);
        await expect(promptControls.locator('.ica--regex-note')).toHaveCount(1); // only the paused line
        await expect(promptControls.locator('[data-prompt-help-key="feedback"]')).toHaveText(/Converting a tracker|^The main chat model gets only the latest notes/);
        const feedbackDepth = helpButton(editor, 'How many newest notes');
        await feedbackDepth.scrollIntoViewIfNeeded();
        if (phone) await feedbackDepth.tap();
        else await feedbackDepth.hover();
        await expect(openTip()).toContainText('How many of the latest notes go in that block, from 1 to 10.');
        tip = await readTip(page);
        expect(tip.paintsOnTop).toBe(true);
        expect(tip.left).toBeGreaterThanOrEqual(12);
        expect(tip.right).toBeLessThanOrEqual(tip.viewportWidth - 12);
        expect(tip.bottom).toBeLessThanOrEqual(tip.viewportHeight - 12);
        await shot(`editor-${phone ? 'phone' : 'desktop'}`);
        // The editor also keeps the saved number when the field is cleared.
        const editorCount = helpButton(editor, 'How many history notes');
        await editorCount.scrollIntoViewIfNeeded();
        if (phone) await editorCount.tap();
        else await editorCount.hover();
        await expect(openTip()).toContainText('Once saved, a change applies to this chat straight away and to other chats after the companion’s next note there.');
        await expect(openTip()).not.toContainText('Leave it blank to send all of them.');
        if (phone) {
            // The editor is a full-screen sheet, so its own tab row is the nearest neutral spot.
            await editor.getByRole('tab', { name: 'Companion notes', exact: true }).tap();
        } else {
            await page.keyboard.press('Escape');
        }
        await expect(openTip()).toHaveCount(0);
        await expect(editor).toBeVisible();
        // The history line's button takes its name from the category chosen under 'What it does'.
        const whatItDoes = editor.getByRole('tab', { name: 'What it does', exact: true });
        const companionNotes = editor.getByRole('tab', { name: 'Companion notes', exact: true });
        await whatItDoes.click();
        await editor.locator('#ica--editor-category').selectOption('tracker');
        await companionNotes.click();
        await expect(helpButton(editor, 'Send tracker history')).toBeVisible();
        await expect(helpButton(editor, 'Send note history')).toHaveCount(0);
        await whatItDoes.click();
        await editor.locator('#ica--editor-category').selectOption('companion');
        await companionNotes.click();
        await expect(helpButton(editor, 'Send note history')).toBeVisible();
        await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
        // The exclusion was switched on above, so the editor asks before it drops that change.
        const discard = page.getByRole('button', { name: 'Discard', exact: true });
        if (phone) await discard.tap();
        else await discard.click();
        await expect(editor).toBeHidden();
        expect(await agentFile()).toBe(savedAgent);
    });
}
