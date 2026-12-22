/* global document, getComputedStyle, innerHeight, localStorage, window */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test } from './neconyan-conversation-durable-fixture.js';
import {
    ROOT, beginCampaign, goToChoicesPage, layoutProblems, openAccount, openMode, openStudioTab, press, screenshot, waitForChoices,
} from './boxes-and-kitties-e2e-helpers.js';

// Table Studio changes how the table looks, never what the player can do: every preset keeps the
// plaques and the reroll counter, adds no text box and keeps the story readable on a phone.

const PRESETS = [
    'phantom-stage', 'cinema-dock', 'standing-stage', 'casebook-column',
    'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'storybook-folio', 'tactical-minimal',
];
const TEXT_FIELD_PARTS = ['input:not([type=range]):not([type=file]):not([type=checkbox]):not(#bk-say-input):not(#bk-free-action-input)', 'textarea:not(#bk-free-action-input)', '[contenteditable]:not([contenteditable=false])'];
const STUDIO_TEXT_FIELD_PARTS = ['input:not([type=range]):not([type=file]):not([type=checkbox]):not([type=color]):not([type=number]):not([type=search]):not(.bk-dialogue-hex-input):not(.bk-prose-lang-input):not(#bk-say-input):not(#bk-free-action-input)', 'textarea:not(#bk-custom-prompt-input):not(.bk-prose-textarea):not(.bk-tg-list-input):not(.bk-look-css-input):not(#bk-free-action-input)', '[contenteditable]:not([contenteditable=false])'];
const textFields = (scope, parts = TEXT_FIELD_PARTS) => parts.map(part => `${scope} ${part}`).join(', ');

async function openStudioFromTable(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-menu-button`), phone);
    await press(page, page.locator(`${ROOT} .bk-menu .bk-studio-open`), phone);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
}

async function leaveStudio(page, phone) {
    await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
}

async function choosePreset(page, phone, preset) {
    await openStudioTab(page, 'layout', phone);
    const card = page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='${preset}']`);
    await press(page, card, phone);
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
}

// Tactical Minimal shows no scene art (spec 8.16), and full-bleed / casebook layouts intentionally
// anchor sprites or columns across the stage area.
const PICTURELESS = new Set([
    'tactical-minimal', 'phantom-stage', 'standing-stage', 'casebook-column',
    'pantheon-plaque', 'classic-adv', 'nvl-overlay',
]);

// The point the backdrop art is framed around stays clear: only the plate, its tint or the
// backdrop itself may sit there, never a caption, crest or text.
function focalProblem(page, preset) {
    if (PICTURELESS.has(preset)) return null;
    return page.evaluate(() => {
        const scroller = document.querySelector('#bk-root .bk-scroll');
        if (scroller) scroller.scrollTop = 0;
        const plate = document.querySelector('#bk-root .bk-plate');
        if (!plate) return 'no plate';
        const rect = plate.getBoundingClientRect();
        const style = getComputedStyle(plate);
        const share = name => (Number.parseFloat(style.getPropertyValue(name)) || 50) / 100;
        const x = rect.left + rect.width * share('--bk-focus-x');
        const y = rect.top + rect.height * share('--bk-focus-y');
        const top = document.elementFromPoint(x, y);
        if (!top) return 'focal point is off screen';
        if (top === plate || top.closest('.bk-stage-tint')) return '';
        return `focal point covered by ${top.className || top.tagName}`;
    });
}

function savedLook(page) {
    return page.evaluate(async () => {
        const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
        return createApi().settings();
    });
}

// Performance level lives on this device only: switch it, reopen the mode and the campaign.
async function reopenWithPerf(page, phone, perf) {
    await page.evaluate(async level => {
        if (level) localStorage.setItem('neconyan:boxes-and-kitties:perf:v1', level);
        else localStorage.removeItem('neconyan:boxes-and-kitties:perf:v1');
        await window.NeconyanShell.activateMode('roleplay');
    }, perf);
    await expect(page.locator(ROOT)).toHaveCount(0);
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-card`).first(), phone);
    await expect(page.locator(`${ROOT} .bk-table-view`)).toBeVisible({ timeout: 30000 });
    await waitForChoices(page);
    await goToChoicesPage(page, phone);
    await settleCssTransitions(page);
}

function storySpace(page) {
    return page.evaluate(() => {
        const plate = document.querySelector('#bk-root .bk-plate');
        const rect = plate?.getBoundingClientRect();
        return rect && rect.height ? rect.height / innerHeight : 0;
    });
}

for (const device of ['phone', 'desktop']) {
    test(`every Table Studio preset keeps the table playable on ${device}`, async ({ app }, info) => {
        test.setTimeout(720000);
        const phone = device === 'phone';
        const { page } = await openAccount(app, { phone });
        await openMode(page);

        await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`), phone);
        await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
        await expect(page.locator(textFields(`${ROOT} .bk-studio`, STUDIO_TEXT_FIELD_PARTS))).toHaveCount(0);
        await expect(page.locator(`${ROOT} .bk-studio-preset`)).toHaveCount(PRESETS.length);
        await expect(page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='phantom-stage']`)).toContainText('Phantom Stage');
        await expect(page.locator(`${ROOT} .bk-studio-preset[data-bk-preset='cinema-dock']`)).toContainText('Cinema Dock');

        // The reroll counter offers no Hidden choice, and the server refuses one.
        await openStudioTab(page, 'choices-widgets', phone);
        const reroll = page.locator(`${ROOT} .bk-studio-field[data-bk-field='widgets.rerollCounter'] .bk-studio-segment`);
        await expect(reroll).toHaveCount(2);
        expect(await reroll.evaluateAll(nodes => nodes.map(node => node.dataset.bkValue))).toEqual(['pinned', 'sheet']);
        const refusal = await page.evaluate(async () => {
            const { createApi } = await import('/scripts/boxes-and-kitties/api.js');
            const api = createApi();
            const { revision } = await api.settings();
            try {
                await api.putUi(revision, { schema: 'bk.ui/1', preset: 'storybook-folio', profileId: null, overrides: { widgets: { rerollCounter: 'hidden' } } });
                return 'saved';
            } catch (error) {
                return `${error.status} ${error.code}`;
            }
        });
        expect(refusal).toBe('400 bad_ui_value');
        // No odds readout choice turns the odds off.
        expect(await page.locator(`${ROOT} .bk-studio-field[data-bk-field='plaques.odds'] .bk-studio-segment`)
            .evaluateAll(nodes => nodes.map(node => node.dataset.bkValue))).toEqual(['exact-and-band', 'band-only', 'dice-formula']);
        await settleCssTransitions(page);
        expect(await layoutProblems(page)).toEqual([]);
        await screenshot(page, info, `${device}-studio`);

        await press(page, page.locator(`${ROOT} .bk-studio-back`), phone);
        await expect(page.locator(`${ROOT} .bk-hall`)).toBeVisible();
        await beginCampaign(page, { phone, tier: 'alley-cat', length: 'short' });

        const failures = [];
        for (const preset of PRESETS) {
            await openStudioFromTable(page, phone);
            await choosePreset(page, phone, preset);
            await expect(page.locator(`${ROOT} .bk-studio-look-name`)).not.toContainText('customised');
            await leaveStudio(page, phone);
            await settleCssTransitions(page);

            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
            await expect(page.locator(`${ROOT} .bk-plaques .bk-plaque`).first()).toBeVisible();
            await expect(page.locator(`${ROOT} :is(.bk-reroll, .bk-reroll-badge)`).first()).toBeVisible();
            await expect(page.locator(textFields(`${ROOT} .bk-table-view`))).toHaveCount(0);
            expect(await page.locator(`${ROOT} .bk-table-view input:not([type=range]):not([type=file])`).count()).toBeLessThanOrEqual(1);
            const problems = await layoutProblems(page);
            if (problems.length) failures.push(`${preset}: ${problems.join(', ')}`);
            if (phone && !PICTURELESS.has(preset)) {
                const share = await storySpace(page);
                if (share > 0.55) failures.push(`${preset}: plate takes ${Math.round(share * 100)}% of the phone screen`);
            }
            const focal = await focalProblem(page, preset);
            if (focal) failures.push(`${preset}: ${focal}`);
            await screenshot(page, info, `${device}-table-${preset}`);

            // Switching this device to Lite and back keeps the look on screen and never writes the saved one.
            const before = await savedLook(page);
            const perf = await page.evaluate(() => localStorage.getItem('neconyan:boxes-and-kitties:perf:v1'));
            await reopenWithPerf(page, phone, 'lite');
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-perf', 'lite');
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
            await expect(page.locator(`${ROOT} .bk-plaques .bk-plaque`).first()).toBeVisible();
            const liteProblems = await layoutProblems(page);
            if (liteProblems.length) failures.push(`${preset} on Lite: ${liteProblems.join(', ')}`);
            const liteFocal = await focalProblem(page, preset);
            if (liteFocal) failures.push(`${preset} on Lite: ${liteFocal}`);
            await reopenWithPerf(page, phone, perf);
            await expect(page.locator(ROOT)).toHaveAttribute('data-bk-layout', preset);
            expect(await savedLook(page)).toEqual(before);
        }

        // Back to the default look so the account ends where it started.
        await openStudioFromTable(page, phone);
        await choosePreset(page, phone, phone ? 'phantom-stage' : 'storybook-folio');
        await leaveStudio(page, phone);
        expect(failures).toEqual([]);
    });
}

test('the Decision checks picker is off by default, saves a preset and fits a phone', async ({ app }, info) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: true });
    await openMode(page);
    await press(page, page.locator(`${ROOT} .bk-hall .bk-studio-open`), true);
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });
    await openStudioTab(page, 'table', true);
    const picker = page.locator(`${ROOT} .bk-studio-field[data-bk-field='checks.decision'] select[data-bk-decision-select='primary']`);
    await expect(picker).toHaveValue('off');
    await expect(picker.locator('option[value="mewmory"]')).toHaveCount(1);
    await expect(picker.locator('option[value="preset:nanogpt-kev-9b"]')).toHaveCount(1);
    await picker.selectOption('preset:nanogpt-kev-9b');
    await expect(page.locator(`${ROOT} .bk-studio-status`)).toContainText('Decision checks now use');
    const preset = { source: 'preset', presetId: 'nanogpt-kev-9b', endpoint: '', model: '', threshold: null, profileId: '' };
    await expect.poll(async () => (await savedLook(page)).values.decision).toEqual(preset);
    const box = await picker.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return { inside: rect.left >= 0 && rect.right <= window.innerWidth, tall: rect.height >= 44 };
    });
    expect(box).toEqual({ inside: true, tall: true });
    await picker.scrollIntoViewIfNeeded();
    await screenshot(page, info, 'phone-studio-decision');
    await picker.selectOption('off');
    await expect.poll(async () => (await savedLook(page)).values.decision.source).toBe('off');
});

test('a customised look is named, resettable and shows the Second Winds in a row', async ({ app }, info) => {
    test.setTimeout(240000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await page.locator(`${ROOT} .bk-hall .bk-studio-open`).click();
    await expect(page.locator(`${ROOT} .bk-studio`)).toBeVisible({ timeout: 30000 });

    await openStudioTab(page, 'choices-widgets', false);
    await page.locator(`${ROOT} .bk-studio-field[data-bk-field='plaques.odds'] .bk-studio-segment[data-bk-value='band-only']`).click();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-odds', 'band-only');
    await expect(page.locator(`${ROOT} .bk-studio-look-name`)).toContainText('Storybook Folio (customised)');
    const sample = page.locator(`${ROOT} .bk-studio-preview .bk-plaque`).first();
    await expect(sample.locator('.bk-odds-band')).toBeVisible();
    await expect(sample.locator('.bk-odds-exact')).toBeHidden();

    // The hearts sit in one row beside their label.
    const winds = await page.evaluate(() => {
        const row = document.querySelector('#bk-root .bk-studio-preview .bk-winds-row');
        const label = row.querySelector('.bk-quiet').getBoundingClientRect();
        const tokens = [...row.querySelectorAll('.bk-token')].map(node => node.getBoundingClientRect());
        return {
            count: tokens.length,
            oneRow: tokens.every(rect => Math.abs(rect.top - tokens[0].top) < 1),
            besideLabel: tokens.every(rect => rect.left >= label.right && rect.top < label.bottom && rect.bottom > label.top),
        };
    });
    expect(winds).toEqual({ count: 3, oneRow: true, besideLabel: true });
    await screenshot(page, info, 'desktop-studio-customised');

    await page.locator(`${ROOT} .bk-studio-group[data-bk-group='plaques'] .bk-studio-reset`).click();
    await expect(page.locator(ROOT)).toHaveAttribute('data-bk-odds', 'exact-and-band');
    await expect(page.locator(`${ROOT} .bk-studio-look-name`)).not.toContainText('customised');
});

test('mid-campaign Models & profiles popup saves global polish, narrative and image instructions', async ({ app }) => {
    test.setTimeout(180000);
    const { page } = await openAccount(app, { phone: false });
    await openMode(page);
    await beginCampaign(page, { phone: false });
    await waitForChoices(page);

    await page.locator(`${ROOT} .bk-menu-button`).click();
    const mpItem = page.locator(`${ROOT} .bk-menu .bk-menu-models`);
    await expect(mpItem).toBeVisible();
    await mpItem.click();

    const popup = page.locator('#bk-models-popup');
    await expect(popup).toBeVisible({ timeout: 30000 });
    await expect(popup.locator('#bk-mp-polish-mode')).toBeVisible();
    await expect(popup.locator('#bk-mp-custom-prompt')).toBeVisible();
    await expect(popup.locator('#bk-mp-art-instructions')).toBeVisible();

    await popup.locator('#bk-mp-polish-mode').selectOption('both');
    await expect.poll(async () => (await savedLook(page)).values.prose?.polishMode).toBe('both');

    await popup.locator('#bk-mp-custom-prompt').fill('Crisp lantern-lit dialogue, steady pace.');
    await popup.locator('#bk-mp-custom-prompt').locator('..').locator('button').click();
    await expect.poll(async () => (await savedLook(page)).values.customPrompt).toBe('Crisp lantern-lit dialogue, steady pace.');

    await popup.locator('#bk-mp-art-instructions').fill('watercolour ink wash, warm amber glow');
    await popup.locator('#bk-mp-art-instructions').locator('..').locator('button').click();
    await expect.poll(async () => (await savedLook(page)).values.artInstructions).toBe('watercolour ink wash, warm amber glow');

    // Reset global fields so the account stays clean for subsequent checks.
    await popup.locator('#bk-mp-polish-mode').selectOption('auto');
    await popup.locator('#bk-mp-custom-prompt').fill('');
    await popup.locator('#bk-mp-custom-prompt').locator('..').locator('button').click();
    await popup.locator('#bk-mp-art-instructions').fill('');
    await popup.locator('#bk-mp-art-instructions').locator('..').locator('button').click();
    await expect.poll(async () => {
        const vals = (await savedLook(page)).values;
        return `${vals.prose?.polishMode}|${vals.customPrompt}|${vals.artInstructions}`;
    }).toBe('auto||');
});
