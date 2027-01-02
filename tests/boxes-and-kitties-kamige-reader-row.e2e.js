/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';
import { ROOT, goToChoicesPage, openAccount, press, screenshot, settle } from './boxes-and-kitties-e2e-helpers.js';
import { beginStory, openKamige } from './boxes-and-kitties-kamige-e2e-helpers.js';

// The rows under a kamige's page (Log, Auto, Speed and Skip; Previous, Next and More below): every label stays inside its button.

const LAYOUTS = ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv', 'nvl-overlay', 'casebook-column', 'storybook-folio', 'tactical-minimal', 'cinema-dock'];
const SPEEDS = ['Instant', 'Slow', 'Normal', 'Fast'];

/** Every button of both rows, and what is wrong with it. Skip and More below come and go, so `extra` puts them there for the measuring: Skip as a copy of Auto with its own words, icon and class. */
const measure = (page, extra) => page.evaluate(shown => {
    const problems = [];
    const boxes = [];
    const more = document.querySelector('#bk-root .bk-story-pager .bk-more-below');
    const below = more.hidden;
    more.hidden = !shown;
    const reader = document.querySelector('#bk-root .bk-reader');
    const skip = reader.querySelector(':scope > button[aria-pressed]').cloneNode(true);
    skip.classList.add('bk-reader-skip');
    skip.setAttribute('aria-pressed', 'true');
    skip.querySelector('i').classList.replace('fa-play', 'fa-forward-fast');
    skip.querySelector('span').textContent = 'Skip';
    if (shown) reader.append(skip);
    for (const row of document.querySelectorAll('#bk-root .bk-reader, #bk-root .bk-story-pager .bk-pager-bar')) {
        const frame = row.getBoundingClientRect();
        const seen = [];
        if (row.matches('.bk-pager-bar')) {
            const choices = row.querySelectorAll('.bk-to-choices-btn');
            if (choices.length !== 1) problems.push('Choices: expected one control in the page bar');
            else {
                const choicesBox = choices[0].getBoundingClientRect();
                const choicesStyle = getComputedStyle(choices[0]);
                const isPhone = document.querySelector('#bk-root').dataset.bkDevice === 'phone';
                if (isPhone) {
                    if (choices[0].hidden || choicesStyle.visibility !== 'hidden' || choicesBox.width <= 0) problems.push('Choices: kept out of sight while holding its place on a phone');
                } else if (!choices[0].hidden) problems.push('Choices: hidden on its own page on a desktop');
            }
        }
        if (row.matches('.bk-pager-bar')) {
            const moreButton = row.querySelector('.bk-more-below');
            if (!shown) {
                if (!moreButton || !moreButton.hidden) problems.push('More below: should be hidden when not needed');
            } else if (!moreButton || moreButton.hidden) {
                problems.push('More below: should be shown when extra controls are measured');
            }
        }
        for (const button of row.querySelectorAll('button')) {
            if (button.classList.contains('bk-to-choices-btn')) continue;
            if (!shown && button.classList.contains('bk-more-below')) continue;
            const box = button.getBoundingClientRect();
            const style = getComputedStyle(button);
            if (button.hidden || !box.width || style.visibility === 'hidden') {
                problems.push(`${button.textContent.trim() || 'button'}: hidden control in ${row.className || 'its row'}`);
                continue;
            }
            const name = `${button.textContent.trim()} (${Math.round(box.width)} px)`;
            const words = document.createRange();
            words.selectNodeContents(button);
            for (const part of [...words.getClientRects(), ...[...button.querySelectorAll('i')].flatMap(icon => [...icon.getClientRects()])]) {
                const out = Math.max(box.left - part.left, part.right - box.right, box.top - part.top, part.bottom - box.bottom);
                if (part.width && out > 0.5) problems.push(`${name}: ${Math.round(out)} px outside its button`);
            }
            if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) problems.push(`${name}: outside its row`);
            if (box.height < 43.5 || box.width < 43.5) problems.push(`${name}: ${Math.round(box.height)} px high, too small to tap`);
            for (const other of seen) {
                if (other.right > box.left + 0.5 && other.left < box.right - 0.5 && other.bottom > box.top + 0.5 && other.top < box.bottom - 0.5) problems.push(`${name}: lies over its neighbour`);
            }
            seen.push(box);
            boxes.push([button.textContent.trim(), Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)]);
        }
    }
    skip.remove();
    more.hidden = below;
    return { problems: [...new Set(problems)], boxes };
}, extra);

for (const phone of [true, false]) {
    const size = phone ? 'phone' : 'desktop';

    test(`the buttons under the page hold their labels in every layout on ${size}`, async ({ app }, info) => {
        test.setTimeout(180000);
        const { page } = await openAccount(app, { phone });
        await openKamige(page);
        await beginStory(page, 'Kneading You', phone);
        await goToChoicesPage(page, phone);
        const [auto, speed] = [page.locator(`${ROOT} .bk-reader > button[aria-pressed]`), page.locator(`${ROOT} .bk-reader > button:has(.bk-reader-speed)`)];
        await press(page, auto, phone);
        await expect(auto).toHaveAttribute('aria-pressed', 'true');

        const problems = [];
        const sizes = {};
        const labels = new Set();
        for (let turn = 0; turn < 2 * SPEEDS.length; turn += 1) {
            // Once round with Auto on, once with it off.
            if (turn === SPEEDS.length) await press(page, auto, phone);
            const on = await auto.getAttribute('aria-pressed') === 'true';
            const label = await speed.innerText();
            labels.add(label);
            for (const layout of LAYOUTS) {
                await page.locator(ROOT).evaluate((node, value) => { node.dataset.bkLayout = value; }, layout);
                await settle(page);
                for (const extra of [false, true]) {
                    const found = await measure(page, extra);
                    const where = [layout, label, on ? 'Auto on' : 'Auto off', extra ? 'with Skip and More below' : ''].filter(Boolean).join(', ');
                    sizes[where] = found.boxes;
                    expect(found.boxes.map(([name]) => name)).toEqual(['Previous', 'Next', ...(extra ? ['More below'] : []), 'Log', 'Auto', label, ...(extra ? ['Skip'] : [])]);
                    problems.push(...found.problems.map(problem => `${where}: ${problem}`));
                }
                if (!on && label === 'Speed: Normal') await screenshot(page, info, `reader-row-${layout}-${size}`);
            }
            await press(page, speed, phone);
        }
        // Narrow windows and a long label, as another language may have: what does not fit goes to a further row.
        const { height } = page.viewportSize();
        // Below 900 px the story column itself is narrower than one button in some layouts.
        for (const width of phone ? [393, 320] : [1280, 1000, 900]) {
            await page.setViewportSize({ width, height });
            for (const label of ['Speed: Normal', 'Geschwindigkeit: Augenblicklich']) {
                await speed.locator('.bk-reader-speed').evaluate((node, words) => { node.textContent = words; }, label);
                for (const layout of LAYOUTS) {
                    await page.locator(ROOT).evaluate((node, value) => { node.dataset.bkLayout = value; }, layout);
                    await settle(page);
                    for (const extra of [false, true]) {
                        const found = await measure(page, extra);
                        problems.push(...found.problems.map(problem => `${layout}, ${width} px, ${label}, ${extra}: ${problem}`));
                    }
                    if (width === 1000 && label === 'Speed: Normal') await screenshot(page, info, `reader-row-1000-${layout}`);
                }
            }
        }
        await info.attach('sizes', { body: JSON.stringify(sizes), contentType: 'application/json' });
        expect([...labels].sort()).toEqual(SPEEDS.map(name => `Speed: ${name}`).sort());
        expect(problems).toEqual([]);
    });
}
