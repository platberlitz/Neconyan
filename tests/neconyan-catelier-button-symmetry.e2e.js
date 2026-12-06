/* global document, getComputedStyle */
// @ts-check
import { test, expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';

const BASE_URL = process.env.NECONYAN_TEST_BASE_URL || 'http://127.0.0.1:8000';

async function dismissFirstRunOverlays(page) {
    await page.waitForFunction(
        () => document.body.classList.contains('neconyan') && !document.body.classList.contains('neconyan-home-booting'),
        null,
        { timeout: 30000 },
    );

    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible({ timeout: 1500 }).catch(() => false)) {
        await skipTour.click();
    }

    const qigWizard = page.locator('#qig-setup-wizard');
    if (await qigWizard.isVisible({ timeout: 400 }).catch(() => false)) {
        await qigWizard.locator('.qig-wizard-close, button').first().click().catch(() => {});
    }

    await page.addStyleTag({ content: '#nn-update-toast, #toast-container { display: none !important; }' });
}

async function openCatelier(page) {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await dismissFirstRunOverlays(page);

    const openDrawer = page.locator('#rightNavDrawerIcon');
    if (await openDrawer.isVisible().catch(() => false)) {
        await openDrawer.click();
    } else {
        await page.getByRole('button', { name: 'Choose a character', exact: true }).click();
    }

    const creatorTab = page.locator('#sb_character_tab_creator');
    await expect(creatorTab).toBeVisible({ timeout: 10000 });
    await creatorTab.click();

    const creator = page.locator('#sb_character_creator_panel');
    await expect(creator).toBeVisible({ timeout: 10000 });
    return creator;
}

async function measureGroup(locator) {
    return await locator.evaluate((container) => {
        const containerRect = container.getBoundingClientRect();
        const items = Array.from(container.children)
            .filter((el) => el.matches('button, label.menu_button, .menu_button, .creator-choice-pill, .sb-select-picker-button'))
            .filter((el) => {
                const style = getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            })
            .map((el) => {
                const rect = el.getBoundingClientRect();
                return {
                    text: (el.textContent || '').trim().replace(/\s+/g, ' '),
                    width: rect.width,
                    height: rect.height,
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    clipped: el.scrollWidth > el.clientWidth + 1,
                };
            });
        return {
            containerLeft: containerRect.left,
            containerRight: containerRect.right,
            items,
        };
    });
}

function assertEqualGroup(result, { minHeight = 0, expectCount = null } = {}) {
    if (expectCount !== null) {
        expect(result.items.length).toBe(expectCount);
    } else {
        expect(result.items.length).toBeGreaterThanOrEqual(2);
    }
    const widths = result.items.map((item) => item.width);
    const heights = result.items.map((item) => item.height);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1.5);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1.5);
    for (const item of result.items) {
        expect(item.clipped).toBe(false);
        expect(item.right).toBeLessThanOrEqual(result.containerRight + 1.5);
        if (minHeight > 0) {
            expect(item.height).toBeGreaterThanOrEqual(minHeight);
        }
    }
}

for (const phone of [false, true]) {
    test.describe(`Catelier button symmetry (${phone ? 'phone' : 'desktop'})`, () => {
        test.use(phone
            ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }
            : { viewport: { width: 1280, height: 900 } });

        test('keeps button pairs, toggle strips and multi-button bars equal and unclipped', async ({ page }) => {
            test.setTimeout(120000);
            const minHeight = phone ? 43.5 : 25;
            const creator = await openCatelier(page);

            // Tour invite actions when visible
            const tourActions = creator.locator('.neconyan-tool-tour-invite-actions');
            if (await tourActions.isVisible().catch(() => false)) {
                assertEqualGroup(await measureGroup(tourActions), { minHeight, expectCount: 2 });
            }

            // Hub welcome actions
            const welcomeActions = creator.locator('.creator-actions.creator-welcome-actions');
            await expect(welcomeActions).toBeVisible({ timeout: 10000 });
            const welcomeMetrics = await measureGroup(welcomeActions);
            assertEqualGroup(welcomeMetrics, { minHeight });

            // Create a draft and inspect sections
            await creator.getByRole('button', { name: 'Create a character', exact: true }).click();
            await expect(creator.locator('.creator-sections')).toBeVisible({ timeout: 10000 });

            // Phone draft header rows: 3 equal top buttons, 2 equal bottom buttons
            if (phone) {
                const headerMetrics = await measureGroup(creator.locator('.creator-header-actions'));
                expect(headerMetrics.items.length).toBeGreaterThanOrEqual(5);
                const topRow = headerMetrics.items.slice(0, 3);
                const secondRow = headerMetrics.items.slice(3, 5);
                expect(Math.max(...topRow.map((i) => i.width)) - Math.min(...topRow.map((i) => i.width))).toBeLessThanOrEqual(1.5);
                expect(Math.max(...secondRow.map((i) => i.width)) - Math.min(...secondRow.map((i) => i.width))).toBeLessThanOrEqual(1.5);
                for (const item of headerMetrics.items) {
                    expect(item.height).toBeGreaterThanOrEqual(43.5);
                    expect(item.clipped).toBe(false);
                }

                // An active request adds Cancel active request as one full-width row below the unchanged pair.
                const cancel = creator.locator('.creator-header-actions [data-creator-cancel-request]');
                await cancel.evaluate((node) => { node.hidden = false; });
                const activeMetrics = await measureGroup(creator.locator('.creator-header-actions'));
                await cancel.evaluate((node) => { node.hidden = true; });
                const activeItem = (text) => activeMetrics.items.find((item) => item.text === text);
                const [review, server, cancelItem] = ['Review & save', 'Server requests', 'Cancel active request'].map(activeItem);
                const idleItem = (text) => headerMetrics.items.find((item) => item.text === text);
                expect(Math.abs(server.top - review.top)).toBeLessThanOrEqual(1);
                expect(Math.abs(review.top - idleItem('Review & save').top)).toBeLessThanOrEqual(1);
                expect(Math.abs(server.left - idleItem('Server requests').left)).toBeLessThanOrEqual(1);
                expect(cancelItem.top).toBeGreaterThan(review.top + review.height);
                expect(cancelItem.width).toBeGreaterThanOrEqual(review.width + server.width);
                expect(cancelItem.clipped).toBe(false);
            }

            // Dossier: All/None pair + target toggles
            await creator.locator('[data-creator-section="dossier"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-selector-actions--pair').first()), { minHeight, expectCount: 2 });
            const strips = creator.locator('.creator-segmented-strip');
            const stripCount = await strips.count();
            expect(stripCount).toBeGreaterThanOrEqual(3);
            for (let i = 0; i < stripCount; i++) {
                assertEqualGroup(await measureGroup(strips.nth(i)), { minHeight });
            }

            // Guided facts: add a fact and check status + action pairs + writing format buttons
            await creator.locator('[data-creator-section="facts"]').click();
            await creator.locator('.creator-chip-strip button').first().click();
            const factStrips = creator.locator('.creator-fact-controls > .creator-actions');
            expect(await factStrips.count()).toBe(2);
            assertEqualGroup(await measureGroup(factStrips.nth(0)), { minHeight, expectCount: 3 });
            assertEqualGroup(await measureGroup(factStrips.nth(1)), { minHeight, expectCount: 2 });
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--grid').first()), { minHeight });

            // Lorebooks: Attach existing picker + New lorebook share height and width
            await creator.locator('[data-creator-section="lore"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-lore-attach-actions')), { minHeight, expectCount: 2 });

            // Pretty HTML: Preview display / Add display to draft
            await creator.locator('[data-creator-section="regex"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--pair').first()), { minHeight, expectCount: 2 });

            // Gamify: module choice grid + simulator action pair
            await creator.locator('[data-creator-section="game"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-choice-grid--fields').first()), { minHeight, expectCount: 6 });
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--pair').first()), { minHeight, expectCount: 2 });

            // Portrait: prompt actions + generate/upload actions
            await creator.locator('[data-creator-section="portrait"]').click();
            const portraitGroups = creator.locator('.creator-actions--equal-wide');
            expect(await portraitGroups.count()).toBeGreaterThanOrEqual(2);
            assertEqualGroup(await measureGroup(portraitGroups.nth(0)), { minHeight, expectCount: 2 });
            assertEqualGroup(await measureGroup(portraitGroups.nth(1)), { minHeight, expectCount: 2 });

            // Writing partner: shortcuts grid + fields grid + 3 mode buttons
            await creator.locator('[data-creator-section="helper"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--shortcuts')), { minHeight });
            assertEqualGroup(await measureGroup(creator.locator('.creator-choice-grid--fields').first()), { minHeight });
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--equal-wide').first()), { minHeight, expectCount: 3 });

            // Purrks toolbar (inside Prompts): 3 equal buttons
            await creator.locator('[data-creator-section="prompts"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-purrks-section .neconyan-purrks-toolbar')), { minHeight, expectCount: 3 });

            // Preview & export: Download + Count tokens
            await creator.locator('[data-creator-section="preview"]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--equal-wide').first()), { minHeight, expectCount: 2 });

            // Review & save: 3 equal buttons
            await creator.locator('[data-creator-review]').click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-actions--equal-wide').first()), { minHeight, expectCount: 3 });

            // Hub discard confirmation bar
            await creator.getByRole('button', { name: 'Drafts', exact: true }).click();
            const discardButton = creator.locator('.creator-draft-row-main .creator-danger-outline').first();
            await expect(discardButton).toBeVisible({ timeout: 10000 });
            await discardButton.click();
            assertEqualGroup(await measureGroup(creator.locator('.creator-confirm-bar:not([hidden]) .creator-actions--pair').first()), { minHeight, expectCount: 2 });
            await creator.getByRole('button', { name: 'Confirm discard', exact: true }).click();
            await expect(creator.locator('.creator-status')).toContainText('Draft discarded', { timeout: 10000 });
            await expect(creator.locator('.creator-welcome-actions .menu_button_primary').first()).toBeVisible();

            // Verify accent contrast on primary and active buttons across default, pale and dark accents
            const primaryBtn = creator.locator('.creator-welcome-actions .menu_button_primary').first();
            try {
                for (const accent of [null, 'rgba(110, 231, 183, 1)', 'rgba(126, 34, 206, 1)']) {
                    if (accent) {
                        await page.evaluate((rgba) => {
                            for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
                                const picker = document.getElementById(id);
                                if (picker) picker.dispatchEvent(new CustomEvent('change', { detail: { rgba } }));
                            }
                        }, accent);
                        await settleCssTransitions(page);
                    }
                    const sample = await primaryBtn.evaluate((node) => {
                        const canvas = document.createElement('canvas');
                        canvas.width = 1;
                        canvas.height = 1;
                        const ctx = canvas.getContext('2d');
                        const rgba = (val) => {
                            ctx.clearRect(0, 0, 1, 1);
                            ctx.fillStyle = val;
                            ctx.fillRect(0, 0, 1, 1);
                            return [...ctx.getImageData(0, 0, 1, 1).data].map((v) => v / 255);
                        };
                        const layers = [];
                        for (let cur = node; cur; cur = cur.parentElement) {
                            layers.unshift(rgba(getComputedStyle(cur).backgroundColor));
                        }
                        const bg = layers.reduce((b, f) => f.slice(0, 3).map((v, i) => v * f[3] + b[i] * (1 - f[3])), [1, 1, 1]);
                        const lum = (rgb) => rgb.slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                            .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
                        const cs = getComputedStyle(node);
                        const l1 = lum(rgba(cs.color));
                        const l2 = lum(bg);
                        return {
                            contrast: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05),
                            color: cs.color,
                            backgroundColor: cs.backgroundColor,
                            l1,
                            l2,
                            bg,
                        };
                    });
                    expect(sample.contrast, JSON.stringify({ accent, ...sample })).toBeGreaterThanOrEqual(4.5);
                }
            } finally {
                await page.evaluate(() => {
                    const preset = document.querySelector('.sb-accent-preset[data-accent="calico"], .sb-accent-preset[data-accent="default"]');
                    if (typeof preset?.click === 'function') {
                        preset.click();
                    }
                }).catch(() => {});
                await page.waitForTimeout(1500).catch(() => {});
            }
        });
    });
}
