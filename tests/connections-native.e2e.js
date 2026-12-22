/* global document, window, getComputedStyle, requestAnimationFrame */
import { expect, test } from '@playwright/test';
import { acknowledgeSettingsSave } from './chat-scroll-regression-helpers.js';
import { IPHONE_SAFARI_CONTEXT, installIPhoneSafari, applyIOSOnlyCss } from './ios-safari-emulation.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(120000);

for (const phone of [true, false]) {
    test(`Connections feedback stays compact on ${phone ? 'phone' : 'desktop'}`, async ({ browser }, info) => {
        const context = await browser.newContext({
            ...(phone ? IPHONE_SAFARI_CONTEXT : { viewport: { width: 1280, height: 900 } }),
            serviceWorkers: 'block', reducedMotion: 'reduce',
        });
        if (phone) await installIPhoneSafari(context, { standalone: true });
        const page = await context.newPage();
        try {
            // This is a layout check, not a settings mutation. Keep main_api and the
            // custom source out of the shared account so later suites start clean.
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await page.goto(process.env.NECONYAN_TEST_BASE_URL || 'http://127.0.0.1:4433');
            await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
            await page.locator('#neconyan-home-skeleton').waitFor({ state: 'hidden' });
            const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
            if (await skip.isVisible()) await skip.click();
            await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
            await page.locator('#main_api').selectOption('openai');
            await page.locator('#chat_completion_source').selectOption('custom');
            const tools = page.locator('.neconyan-connection-tools');
            const status = page.locator('#openai_api .online_status');
            const indicator = status.locator('.online_status_indicator');
            const connect = page.locator('#api_button_openai');
            await tools.locator('summary').click();
            if (phone) await applyIOSOnlyCss(page);
            await page.evaluate(async () => {
                (await import('/script.js')).startStatusLoading();
            });
            // Establish both status conditions ourselves instead of inheriting
            // whichever provider state an earlier test left behind.
            await page.evaluate(async () => (await import('/script.js')).setOnlineStatus('no_connection'));
            await expect(indicator).not.toHaveClass(/success/);
            await page.evaluate(async () => (await import('/script.js')).setOnlineStatus('openai'));
            await expect(indicator).toHaveClass(/success/);
            await page.evaluate(() => {
                document.querySelector('#openai_api .online_status_text').textContent = 'Status check bypassed';
            });
            for (const width of phone ? [393, 320, 768] : [1280, 997]) {
                await page.setViewportSize({ width, height: phone ? 852 : 900 });
                await expect.poll(() => status.evaluate(element => element.getBoundingClientRect().height)).toBeLessThan(65);
                const bounds = await status.boundingBox();
                const toolBounds = await tools.boundingBox();
                expect(bounds.y + bounds.height).toBeLessThanOrEqual(toolBounds.y);
                expect((await connect.boundingBox()).height).toBeGreaterThanOrEqual(44);
                expect((await connect.boundingBox()).height).toBeLessThan(60);
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
            }
            await page.setViewportSize({ width: phone ? 393 : 1280, height: phone ? 852 : 900 });
            await connect.scrollIntoViewIfNeeded();
            await page.evaluate(() => { document.activeElement?.blur(); window.toastr?.remove(); });
            await page.screenshot({ path: info.outputPath('loading-expanded.png') });
            await page.locator('#openai_api .api_loading').click();
            await expect(page.locator('#openai_api .api_loading')).toBeHidden();
            await expect(connect).not.toHaveClass(/disabled/);
            await page.locator('#customize_additional_parameters').click();
            await expect(page.locator('dialog[open]')).toBeVisible();
            await page.locator('dialog[open] .popup-button-ok').click();

            // A long model name or translated status wraps inside the panel.
            await status.locator('.online_status_text').evaluate(element => element.textContent = 'Connected to a custom provider with a very long model identifier '.repeat(3));
            expect(await status.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
            const dot = await status.locator('.online_status_indicator').boundingBox();
            expect(dot.width).toBe(8);
            expect(dot.height).toBe(8);

            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                await page.locator('#themes').selectOption({ label: theme }, { force: true });
                for (const accent of [null, 'Mint Glass', 'Plum Wine']) {
                    if (accent) await page.locator(`.sb-accent-profile-apply[title="Apply ${accent}"]`).evaluate(element => element.click());
                    await expect.poll(() => connect.evaluate(element => {
                        const style = getComputedStyle(element);
                        const canvas = document.createElement('canvas');
                        canvas.width = canvas.height = 1;
                        const context = canvas.getContext('2d');
                        const luminance = colour => {
                            context.clearRect(0, 0, 1, 1);
                            context.fillStyle = colour;
                            context.fillRect(0, 0, 1, 1);
                            const rgb = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
                                const channel = value / 255;
                                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
                            });
                            return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
                        };
                        const foreground = luminance(style.color);
                        const background = luminance(style.backgroundColor);
                        return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
                    }), { message: `${theme}: ${accent || 'default'} Connect contrast` }).toBeGreaterThanOrEqual(4.5);
                }
            }
            await page.locator('#themes').selectOption({ label: 'Neconyan Calico Dark' }, { force: true });
        } finally {
            await context.close();
        }
    });
}

async function openConnections(browser, { width, height = 900, phone = false }) {
    const context = await browser.newContext({
        viewport: { width, height }, serviceWorkers: 'block', reducedMotion: 'reduce',
        ...(phone ? { hasTouch: true, isMobile: true } : {}),
    });
    const page = await context.newPage();
    await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
    await page.goto(process.env.NECONYAN_TEST_BASE_URL || 'http://127.0.0.1:4433');
    await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
    await page.locator('#neconyan-home-skeleton').waitFor({ state: 'hidden' });
    const skip = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skip.isVisible()) await skip.click();
    await page.evaluate(() => window.NeconyanShell.openTab('left', 'api'));
    await setSelect(page, '#main_api', 'openai');
    await setSelect(page, '#chat_completion_source', 'openai');
    await expect(page.locator('.neconyan-model-saved')).toBeVisible();
    await expect(page.locator('#openai_form .neconyan-provider-model')).toBeVisible();
    return { context, page };
}

function setSelect(page, selector, value) {
    return page.evaluate(({ selector, value }) => {
        const select = document.querySelector(selector);
        if (select.value === value) return;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, { selector, value });
}

function measureConnections(page) {
    return page.evaluate(() => {
        const box = selector => {
            const { left, right, top, bottom, width, height } = document.querySelector(selector).getBoundingClientRect();
            return { left, right, top, bottom, width, height };
        };
        const scroller = document.querySelector('#rm_api_block').closest('.sb-shell-panel-scroller');
        return {
            form: box('#neconyan-model-connections-native'),
            saved: box('.neconyan-model-saved'),
            stack: box('.neconyan-model-provider-stack'),
            format: box('#main_api'),
            provider: box('#chat_completion_source'),
            heading: box('#openai_api > h4'),
            model: box('#openai_form .neconyan-provider-model'),
            connection: box('#openai_form .neconyan-provider-connection'),
            connect: box('#api_button_openai'),
            status: box('#openai_api .online_status'),
            help: getComputedStyle(document.querySelector('.neconyan-reply-format-help')).display,
            describedBy: document.querySelector('#main_api').getAttribute('aria-describedby'),
            overflow: Math.max(
                document.documentElement.scrollWidth - document.documentElement.clientWidth,
                scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
            ),
        };
    });
}

for (const width of [1280, 1920]) {
    test(`Connections uses both columns on a ${width}px desktop`, async ({ browser }) => {
        const { context, page } = await openConnections(browser, { width });
        try {
            const m = await measureConnections(page);
            expect(Math.abs(m.saved.width - m.form.width)).toBeLessThanOrEqual(2);
            expect(m.saved.bottom).toBeLessThan(m.stack.top);
            expect(m.model.left).toBeGreaterThanOrEqual(m.connection.right);
            expect(Math.abs(m.model.top - m.heading.top)).toBeLessThanOrEqual(4);
            expect(Math.abs(m.format.left - m.provider.left)).toBeLessThanOrEqual(1);
            expect(Math.abs(m.format.width - m.provider.width)).toBeLessThanOrEqual(1);
            expect(m.format.width).toBeLessThan(m.stack.width * 0.6);
            expect(m.status.top).toBeLessThan(m.connect.bottom);
            expect(m.status.left).toBeGreaterThanOrEqual(m.connect.right);
            expect(m.form.width).toBeLessThanOrEqual(1320);
            expect(m.help).toBe('block');
            expect(m.describedBy).toBe('neconyan-reply-format-help');
            expect(m.overflow).toBeLessThanOrEqual(0);
        } finally {
            await context.close();
        }
    });
}

for (const width of [393, 768, 997]) {
    test(`Connections stays single column in a narrow panel at ${width}px`, async ({ browser }) => {
        const { context, page } = await openConnections(browser, { width, height: 852, phone: width < 997 });
        try {
            const m = await measureConnections(page);
            expect(Math.abs(m.saved.width - m.form.width)).toBeLessThanOrEqual(2);
            expect(m.saved.bottom).toBeLessThan(m.stack.top);
            expect(m.help).toBe('none');
            if (width === 393) expect(m.model.top).toBeGreaterThanOrEqual(m.connection.bottom);
            expect(m.overflow).toBeLessThanOrEqual(0);
        } finally {
            await context.close();
        }
    });
}

test('every provider fits the desktop Connections form', async ({ browser }) => {
    const { context, page } = await openConnections(browser, { width: 1280 });
    try {
        const providers = await page.locator('#chat_completion_source option').evaluateAll(options => options.map(option => option.value));
        expect(providers.length).toBeGreaterThan(10);
        const problems = [];
        for (const provider of providers) {
            await setSelect(page, '#chat_completion_source', provider);
            problems.push(...await page.evaluate(async provider => {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const found = [];
                const stack = document.querySelector('.neconyan-model-provider-stack').getBoundingClientRect();
                const controls = [...document.querySelectorAll('#openai_api :is(input, select, textarea, .menu_button)')]
                    .filter(control => control.checkVisibility())
                    .map(control => ({ id: control.id || control.className, box: control.getBoundingClientRect() }))
                    .filter(({ box }) => box.width > 0 && box.height > 0);
                for (const { id, box } of controls) {
                    if (box.left < stack.left - 1 || box.right > stack.right + 1) found.push(`${provider}: ${id} leaves the card`);
                }
                const blocks = [...document.querySelectorAll('#openai_api :is(.neconyan-provider-connection, .neconyan-provider-model, .neconyan-connect-actions), #openai_api > *')]
                    .filter(block => getComputedStyle(block).display !== 'contents' && block.checkVisibility())
                    .map(block => ({ block, box: block.getBoundingClientRect() }))
                    .filter(({ box }) => box.width > 1 && box.height > 1);
                blocks.forEach((a, index) => blocks.slice(index + 1).forEach(b => {
                    if (a.block.contains(b.block) || b.block.contains(a.block)) return;
                    const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
                    const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
                    if (x > 1 && y > 1) found.push(`${provider}: ${a.block.id || a.block.className} overlaps ${b.block.id || b.block.className}`);
                }));
                const scroller = document.querySelector('#rm_api_block').closest('.sb-shell-panel-scroller');
                if (document.documentElement.scrollWidth > document.documentElement.clientWidth) found.push(`${provider}: page scrolls sideways`);
                if (scroller && scroller.scrollWidth > scroller.clientWidth) found.push(`${provider}: panel scrolls sideways`);
                return found;
            }, provider));
        }
        expect(problems).toEqual([]);
    } finally {
        await context.close();
    }
});
