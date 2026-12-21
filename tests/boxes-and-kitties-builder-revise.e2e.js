/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { layoutProblems, openAccount, openMode, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { BUILDER, LIVE_SETTINGS, PART_VALUES, build, buildFile, importBuild, openBuild, openTab, scripted } from './boxes-and-kitties-builder-e2e-fixture.js';

// Revising, locking, checking and versions (milestone M7) with a mocked provider: 'Ask for a change'
// with a chip comes back as a suggestion beside the part, with what changed, and takes focus; 'Use
// suggestion' replaces the part; the padlock locks it so nothing is offered to change it; 'Check the
// campaign' lists findings that change nothing, each opening the change box on its part; a saved
// version restores and the build it replaced is kept as a version.

test.describe.configure({ mode: 'serial' });

const DARKER = PART_VALUES.facts.map(fact => `${fact.replace(/\.$/, '')}, and worse.`.slice(0, 200));
const FINDING = { part: 'cast', issue: 'Sir Hesketh is at the ford and the waystation in the same hour.', suggestion: 'Give Sir Hesketh a reason to leave the waystation before the ford.' };

for (const device of ['phone', 'desktop']) {
    test(`revise, lock, check and restore a campaign build on ${device}`, async ({ app }, info) => {
        test.setTimeout(300000);
        const phone = device === 'phone';
        const answers = {
            'revise:facts': () => ({ value: DARKER, coverage: 'Made every fact darker; invented nothing new.', questions: [], characterChecks: [] }),
            review: () => ({ findings: [FINDING] }),
        };
        app.provider.mode.reply = scripted({ answers }).reply;
        const { page } = await openAccount(app, { phone, activeConnection: true, configureSettings: LIVE_SETTINGS });
        await openMode(page);
        const title = `Crown Road ${device}`;
        const made = await importBuild(page, buildFile(title, { complete: true }));
        await openBuild(page, title, phone);
        const primary = page.locator(`${BUILDER} .bk-bld-primary`);
        const note = page.locator(`${BUILDER} .bk-bld-bar-note`).first();
        await page.locator(`${BUILDER} [data-bk-bld-field='askFirst']`).uncheck();
        // A complete build plays from the bar; 'Check the campaign' is in Fine-tuning (plan 1.2, 1.7).
        await expect(primary).toHaveText('Play');

        // A version of the build as imported.
        await press(page, page.locator(`${BUILDER} .bk-bld-version`), phone);
        await expect(note).toHaveText(/^Saved a version: .+\.$/);

        // 'Ask for a change' with the Darker chip: a suggestion beside the part, with what changed.
        await openTab(page, 'world', phone);
        const facts = page.locator(`${BUILDER} [data-bk-bld-card='facts']`);
        await press(page, facts.locator('.bk-bld-change-open'), phone);
        await facts.locator('.bk-bld-revise textarea').fill('Every fact should cost someone something.');
        await press(page, facts.locator('[data-bk-chip=\'darker\']'), phone);
        await press(page, facts.locator('.bk-bld-ask-change'), phone);
        const suggestion = facts.locator('.bk-bld-suggest');
        await expect(suggestion).toBeVisible({ timeout: 60000 });
        await expect(suggestion).toBeFocused();
        await expect(suggestion.locator('.bk-bld-suggest-text')).toContainText(DARKER[0]);
        await expect(suggestion).toContainText('What changed: Made every fact darker; invented nothing new.');
        await expect(note).toHaveText('A suggestion is waiting on the part.');
        expect((await build(page, made.id)).parts.facts.value).toEqual(PART_VALUES.facts);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        // The box head, with the start of the words, under the sticky tab row.
        await suggestion.evaluate(node => {
            node.scrollIntoView({ block: 'start' });
            let box = node.parentElement;
            while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
            (box ?? document.scrollingElement).scrollTop -= 150;
        });
        await screenshot(page, info, `after-${device}-builder-suggestion`);
        await suggestion.locator('.bk-bld-use').scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-suggestion-actions`);
        await press(page, suggestion.locator('.bk-bld-use'), phone);
        await expect(suggestion).toHaveCount(0);
        await expect(note).toHaveText('');
        await expect.poll(async () => (await build(page, made.id)).parts.facts.value).toEqual(DARKER);
        await expect(facts.locator('.bk-bld-chip')).toHaveText('Drafted');

        // The padlock: the part is locked and nothing offers to change it.
        const lock = facts.locator('.bk-bld-lock');
        await expect(lock).toHaveAttribute('aria-pressed', 'false');
        await press(page, lock, phone);
        await expect(lock).toHaveAttribute('aria-pressed', 'true');
        await expect(facts.locator('.bk-bld-chip')).toHaveText('Locked');
        await expect(facts.locator('.bk-bld-change-open')).toBeHidden();
        expect((await build(page, made.id)).parts.facts.locked).toBe(true);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await facts.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-locked`);

        // 'Check the campaign': findings only; each opens the change box on its part.
        const before = await build(page, made.id);
        await openTab(page, 'brief', phone);
        await press(page, page.locator(`${BUILDER} [data-bk-bld-fine] summary`), phone);
        await press(page, page.locator(`${BUILDER} .bk-bld-review`), phone);
        const findings = page.locator(`${BUILDER} .bk-bld-findings`);
        await expect(findings).toBeVisible({ timeout: 60000 });
        await expect(note).toHaveText('The check found 1 thing to look at.');
        await expect(findings.locator('.bk-bld-finding p')).toHaveText(['The cast', FINDING.issue, FINDING.suggestion]);
        expect((await build(page, made.id)).revision).toBe(before.revision);
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await findings.scrollIntoViewIfNeeded();
        await screenshot(page, info, `after-${device}-builder-review`);
        await press(page, findings.locator('.bk-bld-finding-ask'), phone);
        await expect(page.locator(`${BUILDER} .bk-bld-panel`)).toHaveAttribute('data-bk-bld-tab', 'cast');
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='people'] .bk-bld-revise textarea`)).toHaveValue(FINDING.suggestion);
        await press(page, findings.locator('.bk-bld-findings-close'), phone);
        await expect(findings).toBeHidden();

        // Versions in Fine-tuning: restore the imported build; the one it replaced is kept.
        await openTab(page, 'brief', phone);
        const fine = page.locator(`${BUILDER} [data-bk-bld-fine]`);
        await press(page, fine.locator('summary'), phone);
        const rows = fine.locator('.bk-bld-version-row');
        await expect(rows).toHaveCount(1);
        await expect(fine.locator('.bk-bld-versions-box [role=status]')).toHaveText('1 of 20 versions kept.');
        await rows.first().scrollIntoViewIfNeeded();
        await settle(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `after-${device}-builder-versions`);
        await press(page, rows.first().locator('.bk-bld-version-restore'), phone);
        await expect.poll(async () => (await build(page, made.id)).parts.facts.value).toEqual(PART_VALUES.facts);
        const restored = await build(page, made.id);
        expect(restored.parts.facts.locked).toBe(false);
        expect((await (await page.request.get(`/api/boxes-and-kitties/builds/${made.id}/versions`)).json()).versions.map(item => item.name)).toEqual([expect.any(String), expect.stringMatching(/^Before restoring /)]);
        await openTab(page, 'world', phone);
        await expect(page.locator(`${BUILDER} [data-bk-bld-card='facts'] .bk-bld-chip`)).toHaveText('Drafted');
    });
}
