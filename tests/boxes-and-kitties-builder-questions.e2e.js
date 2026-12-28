/* global document, window */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, build, buildFile, editBuildInSetup, gate, importBuild, openBuild, openTab, scripted } from './boxes-and-kitties-builder-e2e-fixture.js';

// The Game Master asks the builder's questions (milestones M6a and M6b) with a mocked provider. Beau,
// picked on the Brief tab, asks a round: his name and portrait head it, his greeting carries a kaomoji,
// each question is in his words with 'In plain words' beneath, and a chip fills the answer. Bella's lines
// lose any face glyph; when her wording fails, the plain questions show with the real reason; with no
// Game Master the questions are plain and the picker is offered. 'Write the campaign' then writes every
// empty part with progress. Checked for overflow and 44 px targets at 393 x 852.

test.describe.configure({ mode: 'serial' });

const { hasAnyFaceGlyph, hasKaomoji } = await import('../src/boxes-and-kitties/prompts/house-voice.js');

async function start(app, phone, script) {
    app.provider.mode.reply = script.reply;
    const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
    await openMode(page);
    return page;
}

async function pickGm(page, id, phone) {
    const card = page.locator(`${BUILDER} .bk-bld-gm .bk-gm-card[data-bk-gm='${id}']`);
    await press(page, card, phone);
    await expect(card).toHaveAttribute('aria-checked', 'true');
}

for (const device of ['phone', 'desktop']) {
    test(`Beau asks the questions and the campaign is written on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const hold = gate(['cast']);
        const script = scripted({ gate: hold });
        const page = await start(app, phone, script);
        const title = `Thorn Court ${device}`;
        const made = await importBuild(page, buildFile(title));
        await openBuild(page, title, phone);
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        const progress = page.locator(`${BUILDER} .bk-bld-progress`);

        // Brief: Beau picked first; 'Ask me questions first' is on, so the primary asks.
        await pickGm(page, 'beau', phone);
        await expect.poll(async () => (await build(page, made.id)).setup.gm).toBe('beau');
        await expect(page.locator(`${BUILDER} [data-bk-bld-field='askFirst']`)).toBeChecked();
        await expect(primary).toHaveText('Ask me questions');
        // One request decides what to ask and one more is Beau's wording.
        await expect(progress).toHaveText('About 2 requests');
        await press(page, primary, phone);
        await expect(primary).toHaveText('Write the campaign', { timeout: 60000 });
        expect(script.seen.slice(0, 2)).toEqual(['questions', 'ask']);
        await expect(page.locator(`${BUILDER} .bk-bld-bar-note`).first()).toHaveText('2 questions are waiting on the Questions tab.');
        await expect(page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='questions']`)).toHaveAttribute('aria-label', 'Questions, 2 waiting');

        await openTab(page, 'questions', phone);
        const round = page.locator(`${BUILDER} .bk-bld-round`);
        await expect(round.locator('.bk-bld-asker .bk-bld-item-title')).toHaveText('Asked by Beau');
        await expect(round.locator('.bk-bld-asker-portrait')).toBeVisible();
        expect(hasKaomoji(await round.locator('.bk-bld-greeting').textContent())).toBe(true);
        const first = round.locator('[data-bk-question=\'round-1/q-1\']');
        await expect(first.locator('.bk-bld-q')).toHaveText('So, how grim are we going tonight?');
        await press(page, first.locator('.bk-bld-plain summary'), phone);
        await expect(first.locator('.bk-bld-plain p')).toHaveText('How dark should it get?');
        await press(page, first.locator('.bk-bld-pick', { hasText: 'Grim' }), phone);
        await expect(first.locator('textarea')).toHaveValue('Grim');
        // A chip fills the answer without focusing the box, so a phone keyboard stays closed and the bar stays shown.
        expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('TEXTAREA');
        await expect(page.locator(`${BUILDER} .bk-bld-bar`)).toBeVisible();
        // The bar's two buttons share the width equally and neither label is cut.
        const barButtons = await page.locator(`${BUILDER} .bk-bld-bar-buttons > button:visible`).evaluateAll(nodes => nodes.map(node => ({
            width: node.getBoundingClientRect().width,
            clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1,
        })));
        expect(barButtons).toHaveLength(2);
        expect(Math.abs(barButtons[0].width - barButtons[1].width)).toBeLessThanOrEqual(1);
        expect(barButtons.map(entry => entry.clipped)).toEqual([false, false]);
        await expect.poll(async () => (await build(page, made.id)).interview.rounds[0].questions[0].answer, { timeout: 15000 }).toBe('Grim');
        // Chips stay plain; the stored question is the plain wording.
        const stored = (await build(page, made.id)).interview.rounds[0];
        expect(stored.questions.map(question => question.plain)).toEqual(['How dark should it get?', 'Who do you play?']);
        expect(stored.questions[0].suggestions).toEqual(['Light', 'Grim']);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await round.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-questions`);

        // 'Write the campaign' fills every empty part, with progress per step.
        await expect(progress).toHaveText(/^About 1[45] requests$/);
        await press(page, primary, phone);
        await expect(primary).toHaveText('Stop');
        await hold.reached();
        await expect(progress).toHaveText(/^Writing .*the cast.*: \d+ of 1[45] parts done$/);
        await expect(page.locator(`${BUILDER} .bk-bld-tab[data-bk-bld-tab='questions']`)).toHaveAttribute('aria-label', 'Questions, 1 waiting');
        await openTab(page, 'cast', phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='people'] .bk-bld-card-state`)).toHaveText('Being written now...');
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-progress`);
        hold.release();
        // Every part written: the bar plays the build (milestone M8).
        await expect(primary).toHaveText('Play', { timeout: 90000 });
        await expect(page.locator(`${BUILDER} .bk-bld-bar-note`).first()).toHaveText(/^Wrote 1[45] parts\.$/);
        const written = await build(page, made.id);
        expect(Object.values(written.parts).filter(record => record.status === 'empty').map(record => record.status)).toEqual([]);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='people'] .bk-bld-chip`)).toHaveText('Drafted');
        await settle(page);
        await screenshot(page, info, `after-${device}-builder-writing`);
    });

    test(`Bella, a failed wording and no Game Master on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const answers = { ask: () => ({ greeting: 'Right. (≧▽≦) Questions.', questions: [{ id: 'q-1', text: 'How dark. Pick one ^_^' }, { id: 'q-2', text: 'Who are you.' }] }) };
        const page = await start(app, phone, scripted({ answers }));
        const title = `Hedge Watch ${device}`;
        await importBuild(page, buildFile(title));
        await openBuild(page, title, phone);
        await pickGm(page, 'bella', phone);
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        await press(page, primary, phone);
        await expect(primary).toHaveText('Write the campaign', { timeout: 60000 });
        await openTab(page, 'questions', phone);
        const round = page.locator(`${BUILDER} .bk-bld-round[data-bk-round='round-1']`);
        await expect(round.locator('.bk-bld-asker .bk-bld-item-title')).toHaveText('Asked by Bella');
        for (const text of [await round.locator('.bk-bld-greeting').textContent(), ...await round.locator('.bk-bld-q').allTextContents()]) expect(hasAnyFaceGlyph(text)).toBe(false);

        // Her wording fails its checks: the plain questions show at once, with the reason.
        answers.ask = () => ({ greeting: '', questions: [] });
        await press(page, page.locator(`${BUILDER} .bk-bld-ask`), phone);
        const second = page.locator(`${BUILDER} .bk-bld-round[data-bk-round='round-2']`);
        await expect(second).toBeVisible({ timeout: 60000 });
        await expect(second.locator('.bk-bld-asker')).toContainText(/^Asked by Bella.*Bella could not ask these: .+\. They are in plain words\.$/);
        await expect(second.locator('.bk-bld-q')).toHaveText(['How dark should it get?', 'Who do you play?']);
        await expect(second.locator('.bk-bld-plain')).toHaveCount(0);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await second.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-questions-plain`);

        // No Game Master: plain questions and the picker offered; nothing waits on it.
        const plainTitle = `Plain Hedge ${device}`;
        await press(page, page.locator(`${BUILDER} .bk-bld-back`), phone);
        await importBuild(page, buildFile(plainTitle));
        await page.reload();
        await page.waitForFunction(() => window.durableFixtureAppReady === true, undefined, { timeout: 60000 });
        await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none; }' });
        await openMode(page, 'setup');
        await expect(page.locator(BUILDER)).toHaveCount(0);
        await editBuildInSetup(page, plainTitle, phone);
        await press(page, primary, phone);
        await expect(primary).toHaveText('Write the campaign', { timeout: 60000 });
        await openTab(page, 'questions', phone);
        await expect(page.locator(`${BUILDER} .bk-bld-nogm`)).toContainText('Pick a Game Master and they will ask the questions.');
        await expect(page.locator(`${BUILDER} .bk-bld-round .bk-bld-asker .bk-bld-item-title`)).toHaveText('In plain words');
        await press(page, page.locator(`${BUILDER} .bk-bld-pick-gm`), phone);
        await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toHaveAttribute('data-bk-bld-tab', 'brief');
        await expect(page.locator(`${BUILDER} .bk-bld-gm .bk-gm-card`).first()).toBeFocused();
    });
}
