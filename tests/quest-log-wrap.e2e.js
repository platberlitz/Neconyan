/* global document, window */
/* eslint-disable playwright/no-conditional-in-test -- Widths and picture phases share the same checks. */
import { expect, test } from '@playwright/test';
import { LOGS, drawQuests, measure, openQuestPage } from './quest-log-card-helpers.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(180000);

const PHASE = process.env.NECONYAN_SCREENSHOT_PHASE;

for (const width of [320, 360, 393, 1280]) {
    test(`Quest Log cards stay inside at ${width}px`, async ({ browser }) => {
        const id = `quest-wrap-${width}`;
        const { page, close } = await openQuestPage(browser, width, id);
        try {
            const body = page.locator(`#ica--tracker-panel [data-agent-id="${id}"] .ica--tpanel-agent-body`);
            const note = page.locator(`#chat .ica--companion-card[data-agent-id="${id}-note"] .ica--companion-body`);
            const message = page.locator('#chat .mes .mes_text').last();
            for (const [name, log] of Object.entries(LOGS)) {
                await drawQuests(page, { id, content: log.text });
                for (const [place, holder] of [['panel', body], ['note', note], ['message', message]]) {
                    if (place === 'note') await page.evaluate(async () => (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).closeCompanionPanel());
                    await expect(holder.locator('details')).toHaveCount(log.count.length);
                    for (const open of [false, true]) {
                        await holder.locator('details').evaluateAll((all, open) => all.forEach(card => { card.open = open; }), open);
                        for (const scale of [1, 1.4]) {
                            await page.evaluate(scale => document.documentElement.style.setProperty('--fontScale', String(scale)), scale);
                            const { faults, counts } = await holder.evaluate(measure);
                            const where = `${name}, ${place}, ${open ? 'open' : 'closed'}, text ${scale}`;
                            if (PHASE) console.log(JSON.stringify({ width, where, counts, faults: faults.slice(0, 12) }));
                            expect.soft(faults, where).toEqual([]);
                            expect.soft(counts, `count in ${where}`).toEqual(log.count);
                            if (PHASE && place === 'note' && !open) {
                                await page.evaluate(() => { window.toastr?.clear(); document.activeElement?.blur(); });
                                await note.evaluate(element => element.scrollIntoView({ block: 'start' }));
                                await page.screenshot({ path: `../screenshots/quest-wrap-${width}-${name}-note${scale > 1 ? '-large' : ''}-${PHASE}.png`, animations: 'disabled' });
                            }
                            if (PHASE && place === 'panel' && (scale === 1 || name === 'thirteen')) {
                                await page.evaluate(() => { window.toastr?.clear(); document.activeElement?.blur(); });
                                await page.locator(`#ica--tracker-panel [data-agent-id="${id}"]`).evaluate(element => element.scrollIntoView({ block: 'start' }));
                                await page.screenshot({ path: `../screenshots/quest-wrap-${width}-${name}-${open ? 'open' : 'closed'}${scale > 1 ? '-large' : ''}-${PHASE}.png`, animations: 'disabled' });
                            }
                        }
                    }
                }
                await page.evaluate(() => document.documentElement.style.setProperty('--fontScale', '1'));
            }
        } finally {
            await close();
        }
    });
}
