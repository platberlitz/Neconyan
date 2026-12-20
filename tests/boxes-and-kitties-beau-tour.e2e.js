/* global window, document, getComputedStyle */
import { test, expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

const BASE_URL = process.env.NECONYAN_TEST_BASE_URL || 'http://127.0.0.1:8000';

async function prepareFreshHome(page) {
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
        const closeBtn = page.locator('#qig-setup-wizard button:has-text("Skip"), #qig-setup-wizard button:has-text("Close"), #qig-setup-wizard .popup-button-close').first();
        if (await closeBtn.isVisible().catch(() => false)) {
            await closeBtn.click();
        }
    });
    await page.waitForFunction(() => !document.body.classList.contains('neconyan-home-booting'), { timeout: 30000 }).catch(() => {});
    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' }).catch(() => {});
}

async function openBoxesAndKitties(page) {
    const railBtn = page.locator('[data-neconyan-mode="boxes-and-kitties"], [data-rail-route="boxes-and-kitties"], .sb-rail-item[data-mode="boxes-and-kitties"], button:has-text("Boxes & Kitties")').first();
    const visible = await railBtn.isVisible().catch(() => false);
    if (visible) {
        await railBtn.click();
    } else {
        await page.evaluate(() => window.NeconyanShell.activateMode('boxes-and-kitties'));
    }
    await expect(page.locator('#bk-root .bk-hall')).toBeVisible({ timeout: 20000 });
}

async function sampleButtonContrast(page, selector) {
    return await page.evaluate(sel => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const style = getComputedStyle(el);
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d');
        const toRgb = colour => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = colour;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b];
        };
        const lum = rgb => {
            const c = rgb.map(v => {
                const s = v / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        };
        const bg = toRgb(style.backgroundColor);
        const fg = toRgb(style.color);
        const l1 = lum(bg);
        const l2 = lum(fg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return { bg, fg, ratio };
    }, selector);
}

async function setAccentRgba(page, rgba) {
    const applied = await page.evaluate(value => {
        const picker = document.getElementById('sb-accent-primary-picker');
        if (!picker) return false;
        picker.dispatchEvent(new CustomEvent('change', { detail: { rgba: value } }));
        return true;
    }, rgba);
    if (applied) {
        await settleCssTransitions(page);
    }
    return applied;
}

test.describe('Beau Boxes & Kitties guided tour', () => {
    test.describe.configure({ mode: 'serial' });

    test('desktop (1280x900): invitation, click-following, zero-POST safety, Home tour restoration, replay, and accent contrast', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });

        const forbiddenWrites = [];
        page.on('request', req => {
            if (req.method() === 'GET' || req.method() === 'HEAD') return;
            const url = req.url();
            if (/\/api\/boxes-and-kitties\/|\/api\/backends\/|\/api\/jobs\/|\/api\/chats\/(save|create|delete|edit|import)/.test(url)) {
                forbiddenWrites.push(`${req.method()} ${url}`);
            }
        });

        await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await prepareFreshHome(page);

        // Wait briefly for the first-run Home coachmark if it appears, without dismissing it, to verify restoration.
        const coachmark = page.locator('#neconyan-tour-coachmark');
        const coachmarkExisted = await coachmark.waitFor({ state: 'visible', timeout: 2500 }).then(() => true).catch(() => false);

        await openBoxesAndKitties(page);

        const invite = page.locator('#bk-root .neconyan-bk-tour-invite');
        await expect(invite).toBeVisible({ timeout: 10000 });
        await expect(invite).toContainText('Take a quick tour with Beau');
        await expect(page.locator('#bk-root .bk-hall-actions > button')).toHaveCount(4);

        const replayBtn = page.locator('#bk-root .bk-hall-titles > .neconyan-bk-tour-button');
        await expect(replayBtn).toBeVisible();

        // Start Beau's tour from the Hall invitation.
        await invite.getByRole('button', { name: 'Take Beau\'s tour' }).click();
        const dialog = page.locator('#neconyan-bk-tour');
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute('data-bk-tour-step', 'hall');
        await expect(invite).toBeHidden();
        await expect(page.locator('body')).toHaveClass(/neconyan-bk-tour-active/);

        // Follow user's own click on New game -> Setup Step 2 (story).
        await page.locator('#bk-root .bk-hall .bk-new-game').click();
        await expect(page.locator('#bk-root .bk-setup')).toBeVisible({ timeout: 15000 });
        await expect(dialog).toHaveAttribute('data-bk-tour-step', 'story');

        // Follow user's own click on Game Master tab -> Step 3 (gm).
        await page.locator('#bk-root [data-bk-setup-step="gm"]').click();
        await expect(dialog).toHaveAttribute('data-bk-tour-step', 'gm');
        const initialGm = await page.locator('#bk-root .bk-gm-card[aria-checked="true"]').getAttribute('data-bk-gm');

        // Advance through Character, Rules, Begin, and First turn via Beau's Next without pressing Begin.
        for (const stepId of ['character', 'rules', 'terms', 'table']) {
            await dialog.locator('[data-bk-tour-next]').click();
            await expect(dialog).toHaveAttribute('data-bk-tour-step', stepId);
        }
        await expect(dialog.locator('[data-bk-tour-skip]')).toBeHidden();
        await expect(dialog.locator('[data-bk-tour-next]')).toHaveText('Done');

        // Verify selected GM stayed untouched and zero B&K/generation writes fired.
        await page.locator('#bk-root [data-bk-setup-step="gm"]').click();
        await expect(page.locator(`#bk-root .bk-gm-card[data-bk-gm="${initialGm}"]`)).toHaveAttribute('aria-checked', 'true');
        expect(forbiddenWrites).toEqual([]);

        // Measure primary button label contrast across default, pale (Mint Glass), and dark (Plum Wine) accents.
        try {
            const defaultSample = await sampleButtonContrast(page, '#neconyan-bk-tour [data-bk-tour-next]');
            expect(defaultSample.ratio).toBeGreaterThanOrEqual(4.5);

            for (const rgba of ['rgba(110,231,183,1)', 'rgba(126,34,206,1)']) {
                const applied = await setAccentRgba(page, rgba);
                expect(applied).toBe(true);
                const sample = await sampleButtonContrast(page, '#neconyan-bk-tour [data-bk-tour-next]');
                expect(sample.ratio).toBeGreaterThanOrEqual(4.5);
            }
        } finally {
            await page.evaluate(() => {
                document.querySelector('.sb-accent-preset[data-accent="calico"]')?.click?.();
            });
            await settleCssTransitions(page);
        }

        // Escape closes Beau's tour and clears the active body class.
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(page.locator('body')).not.toHaveClass(/neconyan-bk-tour-active/);

        // Replay from Hall after returning via Setup Back.
        await page.locator('#bk-root .bk-setup .bk-back').click();
        await expect(page.locator('#bk-root .bk-hall')).toBeVisible();
        await replayBtn.click();
        await expect(dialog).toBeVisible();

        // Exiting B&K tears down Beau's tour and restores any active Home coachmark.
        await page.locator('#bk-root .bk-hall .bk-close').click();
        await expect(dialog).toBeHidden();
        await expect(page.locator('body')).not.toHaveClass(/neconyan-bk-tour-active/);
        expect(coachmarkExisted ? await coachmark.isVisible() : true).toBe(true);
    });

    test('phone (393x852 touch): zero overflow, symmetrical 44px touch buttons, and reduced motion', async ({ browser }) => {
        const context = await browser.newContext({
            viewport: { width: 393, height: 852 },
            hasTouch: true,
            isMobile: true,
            reducedMotion: 'reduce',
        });
        const page = await context.newPage();
        await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await prepareFreshHome(page);
        const coachSkip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await coachSkip.isVisible().catch(() => false)) {
            await coachSkip.click();
        }
        await page.evaluate(async () => {
            const { restoreTourInvitations } = await import('/scripts/neconyan-tour-invitations.js');
            restoreTourInvitations();
        });
        await openBoxesAndKitties(page);

        const invite = page.locator('#bk-root .neconyan-bk-tour-invite');
        await expect(invite).toBeVisible({ timeout: 10000 });

        const metrics = await page.evaluate(() => {
            const root = document.getElementById('bk-root');
            const actions = [...document.querySelectorAll('#bk-root .neconyan-bk-tour-invite-actions > button')];
            return {
                overflow: (root?.scrollWidth || 0) - (root?.clientWidth || 0),
                heights: actions.map(b => Math.round(b.getBoundingClientRect().height)),
                widths: actions.map(b => Math.round(b.getBoundingClientRect().width)),
            };
        });
        expect(metrics.overflow).toBeLessThanOrEqual(1);
        expect(Math.min(...metrics.heights)).toBeGreaterThanOrEqual(44);
        expect(Math.abs(metrics.widths[0] - metrics.widths[1])).toBeLessThanOrEqual(2);

        await invite.getByRole('button', { name: 'Take Beau\'s tour' }).tap();
        const dialog = page.locator('#neconyan-bk-tour');
        await expect(dialog).toBeVisible();

        const dialogMetrics = await page.evaluate(() => {
            const card = document.getElementById('neconyan-bk-tour');
            const rect = card.getBoundingClientRect();
            const buttons = [...card.querySelectorAll('.neconyan-bk-tour-actions button:not([hidden])')];
            const target = document.querySelector('#bk-root .neconyan-bk-tour-target');
            return {
                fitsViewport: rect.left >= 0 && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1,
                buttonHeights: buttons.map(b => Math.round(b.getBoundingClientRect().height)),
                animationName: target ? getComputedStyle(target).animationName : 'none',
            };
        });
        expect(dialogMetrics.fitsViewport).toBe(true);
        expect(Math.min(...dialogMetrics.buttonHeights)).toBeGreaterThanOrEqual(44);
        expect(dialogMetrics.animationName).toBe('none');

        await dialog.locator('[data-bk-tour-skip]').tap();
        await expect(dialog).toBeHidden();
        await context.close();
    });
});
