/* global window, document */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';
import { openAgentLibrary } from './in-chat-agents-e2e-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

const EXPECTED_KIT_PILLS = {
    en: [
        ['Pura\'s Randomisers Only', '8 agents'],
        ['Pura\'s Trackers Only', '16 agents'],
    ],
    'tr-tr': [
        ['Yalnızca Pura\'nın Rastgeleleştiricileri', '8 ajan'],
        ['Yalnızca Pura\'nın İzleyicileri', '16 ajan'],
    ],
};

async function measureStarterKits(browser, { width, height, hasTouch, locale }) {
    const context = await browser.newContext({
        viewport: { width, height },
        hasTouch,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    try {
        await page.addInitScript(lang => window.localStorage.setItem('language', lang), locale);
        const wizard = page.locator('#qig-setup-wizard');
        await page.addLocatorHandler(wizard, async () => wizard.locator('.popup-button-cancel, .popup-button-ok').first().click());
        await isolateSettingsSaves(page, settings => {
            const accountStorage = {
                ...settings.accountStorage,
                language: locale,
                'NeconyanTutorialStatus.v1': 'skipped',
                'NeconyanTutorialHidden.v1': 'true',
            };
            delete accountStorage['ica--workspace-view'];
            settings.accountStorage = accountStorage;
        });

        await page.goto('/', { waitUntil: 'domcontentloaded' });
        await expect(page.locator('html')).toHaveAttribute('lang', locale, { timeout: 45000 });
        await page.waitForFunction(() => Boolean(window.NeconyanShell) && document.body.classList.contains('neconyan-rail-ready'));

        const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
        if (await skipTour.isVisible()) await skipTour.click();

        await page.evaluate(() => window.NeconyanShell.openTab('left', 'agents'));
        await expect(page.locator('#ica--settings')).toBeVisible({ timeout: 45000 });
        await openAgentLibrary(page);

        const kits = page.locator('.ica--library-kits');
        await expect(kits).toBeVisible({ timeout: 45000 });
        if (!(await kits.evaluate(element => element.open))) {
            await kits.locator('summary').click();
        }
        await expect(kits).toHaveAttribute('open', '');
        await expect(kits.locator('.ica--group-card:not(.ica--group-card-create)').nth(3)).toBeVisible({ timeout: 45000 });

        if (locale === 'tr-tr') {
            await expect(kits).toContainText('Yalnızca Pura\'nın Rastgeleleştiricileri');
            await expect(kits).toContainText('8 ajan');
            await expect(kits).toContainText('Yalnızca Pura\'nın İzleyicileri');
            await expect(kits).toContainText('16 ajan');
        }

        return await page.evaluate(includeExtreme => {
            const mount = document.getElementById('ica--libraryMount');
            const grid = document.querySelector('.ica--library-kits .ica--group-grid');
            const countLines = element => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
            };
            const measureCard = card => {
                const title = card.querySelector('.ica--group-card-header strong');
                const pill = card.querySelector('.ica--group-card-header .ica--card-pill');
                const header = card.querySelector('.ica--group-card-header');
                const pillStyle = window.getComputedStyle(pill);
                const pillRect = pill.getBoundingClientRect();
                const headerRect = header.getBoundingClientRect();
                const cardRect = card.getBoundingClientRect();
                return {
                    title: title.textContent.trim(),
                    titleLines: countLines(title),
                    pillText: pill.textContent.trim(),
                    pillLines: countLines(pill),
                    whiteSpace: pillStyle.whiteSpace,
                    flexShrink: pillStyle.flexShrink,
                    withinHeader: pillRect.right <= headerRect.right + 1,
                    withinCard: pillRect.right <= cardRect.right + 1,
                    cardOverflowX: card.scrollWidth > card.clientWidth + 1,
                };
            };

            const cards = [...grid.querySelectorAll('.ica--group-card:not(.ica--group-card-create)')].map(measureCard);
            const mountOverflowX = mount.scrollWidth > mount.clientWidth + 1;
            const extremeResults = [];
            if (includeExtreme) {
                const clone = grid.querySelector('.ica--group-card:not(.ica--group-card-create)').cloneNode(true);
                clone.querySelector('.ica--group-card-header strong').textContent = 'SupercalifragilisticexpialidociousRandomisersKitTitle';
                grid.append(clone);
                try {
                    void clone.offsetHeight;
                    extremeResults.push({
                        ...measureCard(clone),
                        mountOverflowX: mount.scrollWidth > mount.clientWidth + 1,
                    });
                } finally {
                    clone.remove();
                }
            }
            return { cards, mountOverflowX, extremeResults };
        }, width === 320);
    } finally {
        await context.close();
    }
}

test('starter-kit count pills stay on one line without horizontal overflow on phones (393px and 320px, en and tr-tr)', async ({ browser }) => {
    const scenarios = [
        { width: 393, height: 852, hasTouch: true, locale: 'tr-tr' },
        { width: 393, height: 852, hasTouch: true, locale: 'en' },
        { width: 320, height: 568, hasTouch: true, locale: 'tr-tr' },
        { width: 320, height: 568, hasTouch: true, locale: 'en' },
    ];

    for (const scenario of scenarios) {
        const result = await measureStarterKits(browser, scenario);
        expect(result.mountOverflowX).toBe(false);
        expect(result.cards.length).toBeGreaterThanOrEqual(4);
        for (const card of result.cards) {
            expect(card.whiteSpace).toBe('nowrap');
            expect(card.flexShrink).toBe('0');
            expect(card.pillLines).toBe(1);
            expect(card.withinHeader).toBe(true);
            expect(card.withinCard).toBe(true);
            expect(card.cardOverflowX).toBe(false);
        }
        for (const [title, pillText] of EXPECTED_KIT_PILLS[scenario.locale]) {
            const match = result.cards.find(card => card.title === title);
            expect(match?.pillText).toBe(pillText);
            expect(match?.pillLines).toBe(1);
        }
        for (const extreme of result.extremeResults) {
            expect(extreme.titleLines).toBeGreaterThanOrEqual(2);
            expect(extreme.pillLines).toBe(1);
            expect(extreme.withinHeader).toBe(true);
            expect(extreme.withinCard).toBe(true);
            expect(extreme.cardOverflowX).toBe(false);
            expect(extreme.mountOverflowX).toBe(false);
        }
    }
});

test('starter-kit count pills stay on one line without overflow on desktop (1280x900, en and tr-tr)', async ({ browser }) => {
    const scenarios = [
        { width: 1280, height: 900, hasTouch: false, locale: 'en' },
        { width: 1280, height: 900, hasTouch: false, locale: 'tr-tr' },
    ];

    for (const scenario of scenarios) {
        const result = await measureStarterKits(browser, scenario);
        expect(result.mountOverflowX).toBe(false);
        expect(result.cards.length).toBeGreaterThanOrEqual(4);
        for (const card of result.cards) {
            expect(card.whiteSpace).toBe('nowrap');
            expect(card.flexShrink).toBe('0');
            expect(card.pillLines).toBe(1);
            expect(card.withinHeader).toBe(true);
            expect(card.withinCard).toBe(true);
            expect(card.cardOverflowX).toBe(false);
        }
        for (const [title, pillText] of EXPECTED_KIT_PILLS[scenario.locale]) {
            const match = result.cards.find(card => card.title === title);
            expect(match?.pillText).toBe(pillText);
            expect(match?.pillLines).toBe(1);
        }
    }
});
