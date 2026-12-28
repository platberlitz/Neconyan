/* global getComputedStyle, document, window */
import { expect, test } from '@playwright/test';
import { drawQuests, measure, openQuestPage, quest, steps } from './quest-log-card-helpers.js';
import { THEMES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(420000);

const LONG_WORD = 'Harbourmaster'.repeat(9);
const LOG = [
    quest({ title: 'Find the captain and learn where the ledger went after the storm', giver: 'Kris', done: steps(12, 'Checked berth'), left: steps(13, 'Ask at pier') }),
    quest({ status: '✅ FINISHED', title: `Bring back ${LONG_WORD}`, giver: LONG_WORD, goal: LONG_WORD, done: LONG_WORD, outcome: LONG_WORD }),
].join('\n\n');
const SHOWN = ['Find the captain', 'Kris', 'Settle the matter', 'Checked berth 12', 'Ask at pier 13', 'Bring back'];

for (const width of [320, 1280]) {
    test(`every regex theme dresses the Quest Log and keeps it inside at ${width}px`, async ({ browser }) => {
        const id = `quest-theme-${width}`;
        const { page, close } = await openQuestPage(browser, width, id);
        try {
            await page.evaluate(`window.measureQuestCards = ${measure}`);
            await drawQuests(page, { id, content: LOG, refs: true });
            const wear = (theme, wanted) => page.evaluate(async ({ theme, wanted, id, shown }) => {
                const themes = '/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/';
                const { updateSettings } = await import(`${themes}settings.js`);
                const { applyAll } = await import(`${themes}apply.js`);
                const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
                updateSettings({ theme, overrides: {} });
                await applyAll();
                const places = {
                    panel: `#ica--tracker-panel [data-agent-id="${id}"] .ica--tpanel-agent-body`,
                    note: `#chat .ica--companion-card[data-agent-id="${id}-note"] .ica--companion-body`,
                    message: '#chat .mes .mes_text',
                };
                const selector = theme === 'stock' ? 'details.custom-ql' : `details[data-rat^="${theme}@"]`;
                const problems = [];
                if (!wanted.includes('panel')) panel.closeCompanionPanel();
                for (const place of wanted) {
                    const path = places[place];
                    const cards = () => [...document.querySelector(path)?.querySelectorAll(selector) ?? []];
                    const ready = () => cards().length === 2 && cards().every(card => card.innerText.trim() && card.querySelector('summary').checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }));
                    for (let wait = 0; wait < 120 && !ready(); wait++) await new Promise(resolve => setTimeout(resolve, 50));
                    if (!ready()) {
                        problems.push(`${place}: ${cards().length} of 2 cards wear the theme, or they stay hidden`);
                        continue;
                    }
                    for (const open of [false, true]) {
                        for (const card of cards()) card.open = open;
                        const holder = document.querySelector(path);
                        for (const fault of window.measureQuestCards(holder).faults) problems.push(`${place}, ${open ? 'open' : 'closed'}: ${fault}`);
                        // The themes' stylesheet has to reach all three places, not only messages.
                        for (const card of cards()) {
                            const head = card.querySelector('summary'), arrow = head.querySelector('[data-rat-part="chevron"]');
                            if (arrow && (getComputedStyle(arrow).transform !== 'none') !== open) problems.push(`${place}, ${open ? 'open' : 'closed'}: the arrow points the wrong way`);
                            if ([...head.querySelectorAll('span')].some(part => part.getBoundingClientRect().bottom > head.getBoundingClientRect().bottom + 1)) problems.push(`${place}: something hangs out of the heading`);
                        }
                        if (open) for (const text of shown) if (!holder.innerText.toLowerCase().includes(text.toLowerCase())) problems.push(`${place}: "${text}" is missing`);
                    }
                }
                return problems;
            }, { theme, wanted, id, shown: SHOWN });

            const found = {};
            // A panel that was closed wakes its cards late, so it stays open for its own round.
            for (const wanted of [['panel'], ['note', 'message']]) {
                for (const theme of [...THEMES.map(theme => theme.slug), 'stock']) {
                    const problems = await wear(theme, wanted);
                    if (problems.length) (found[theme] ??= []).push(...problems);
                }
            }
            if (process.env.NECONYAN_SCREENSHOT_PHASE) console.log(JSON.stringify({ width, themes: THEMES.length, found }));
            expect(found).toEqual({});
        } finally {
            await close();
        }
    });
}
