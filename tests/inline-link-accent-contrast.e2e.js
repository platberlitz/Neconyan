/* global document, window, getComputedStyle */
import { expect, test } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { IPHONE_SAFARI_CONTEXT, applyIOSOnlyCss, installIPhoneSafari } from './ios-safari-emulation.js';

const baseUrl = process.env.NECONYAN_TEST_BASE_URL;

async function waitForReadyAfterLoad(page, { iphone = false } = {}) {
    await page.waitForFunction(() => (
        !document.body.classList.contains('neconyan-home-booting')
        && Boolean(window.NeconyanShell?.openTab)
        && document.querySelectorAll('#themes option').length > 0
    ), null, { timeout: 45_000 });

    if (iphone) {
        await applyIOSOnlyCss(page);
    }

    const skipTour = page.locator('#neconyan-tour-coachmark [data-tour-coach-skip]');
    if (await skipTour.isVisible().catch(() => false)) {
        await skipTour.click().catch(() => undefined);
    }

    await page.evaluate(() => {
        for (const id of ['nn-update-toast', 'toast-container']) {
            const el = document.getElementById(id);
            if (el) {
                el.style.display = 'none';
            }
        }
    });
}

async function openReadyPage(page, url, { iphone = false } = {}) {
    await page.addLocatorHandler(page.locator('#qig-setup-wizard'), async () => {
        const dismiss = page.locator('#qig-setup-wizard [data-qig-dismiss], #qig-setup-wizard .popup-button-close, #qig-setup-wizard button:has-text("Skip"), #qig-setup-wizard button:has-text("Later")').first();
        if (await dismiss.isVisible().catch(() => false)) {
            await dismiss.click().catch(() => undefined);
        }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitForReadyAfterLoad(page, { iphone });
}

async function applyThemeAndSave(page, themeName) {
    await page.evaluate(async name => {
        const select = document.getElementById('themes');
        if (select) {
            window.jQuery(select).val(name).trigger('change');
        }
        const core = await import('/script.js');
        await core.saveSettings(0);
    }, themeName);
    await settleCssTransitions(page);
}

async function selectAccentProfileAndSave(page, profileName) {
    await page.evaluate(name => {
        window.NeconyanShell.openTab('right', 'settings');
        const tabBtn = Array.from(document.querySelectorAll('.sb-settings-tab-btn[data-tab="appearance"]'))
            .find(el => el.offsetParent !== null || getComputedStyle(el).display !== 'none');
        tabBtn?.click();
        const applyBtn = Array.from(document.querySelectorAll(`.sb-accent-profile-apply[aria-label="Apply ${name} accent profile"]`))
            .find(el => getComputedStyle(el).display !== 'none');
        const drawer = applyBtn?.closest('.inline-drawer');
        const toggle = drawer?.querySelector('.inline-drawer-toggle');
        const content = drawer?.querySelector('.inline-drawer-content');
        if (toggle && content && getComputedStyle(content).display === 'none') {
            toggle.click();
        }
        applyBtn?.click();
    }, profileName);

    await page.waitForFunction(name => {
        const btn = document.querySelector(`.sb-accent-profile-apply[aria-label="Apply ${name} accent profile"]`);
        return Boolean(btn?.classList.contains('is-selected') && btn.getAttribute('aria-pressed') === 'true');
    }, profileName);

    await page.evaluate(async () => {
        const core = await import('/script.js');
        await core.saveSettings(0);
        document.querySelector('#user-settings-block .sb-shell-close')?.click();
    });
    await settleCssTransitions(page);
}

async function restoreSettingsAndSave(page, snapshot) {
    await page.evaluate(async saved => {
        const { power_user } = await import('/scripts/power-user.js');
        const select = document.getElementById('themes');
        if (select && saved.theme) {
            window.jQuery(select).val(saved.theme).trigger('change');
        }
        power_user.quote_text_color = saved.quote_text_color;
        power_user.underline_text_color = saved.underline_text_color;
        const quotePicker = document.getElementById('quote-color-picker');
        if (quotePicker) {
            quotePicker.dispatchEvent(new CustomEvent('change', { detail: { rgba: saved.quote_text_color } }));
        }
        const underlinePicker = document.getElementById('underline-color-picker');
        if (underlinePicker) {
            underlinePicker.dispatchEvent(new CustomEvent('change', { detail: { rgba: saved.underline_text_color } }));
        }
        const core = await import('/script.js');
        await core.saveSettings(0);
    }, snapshot);
    await settleCssTransitions(page);
}

async function renderChatSamplesAndMeasure(page, { expectedProfile = null } = {}) {
    return page.evaluate(async profileName => {
        const [{ messageFormatting }, { power_user }, { contrastRatio }] = await Promise.all([
            import('/script.js'),
            import('/scripts/power-user.js'),
            import('/scripts/theme-contrast.js'),
        ]);
        window.dispatchEvent(new CustomEvent('sb:activate-neconyan-mode', { detail: { mode: 'roleplay' } }));
        document.querySelector('#right-nav-panel.openDrawer .sb-shell-close')?.click();
        document.querySelector('#left-nav-panel.openDrawer .sb-shell-close')?.click();

        const chat = document.getElementById('chat');
        chat.querySelectorAll('[data-inline-contrast-probe]').forEach(node => node.remove());

        const createProbeMessage = (isUser) => {
            const mes = document.createElement('div');
            mes.className = 'mes';
            mes.setAttribute('mesid', isUser ? '999902' : '999901');
            mes.setAttribute('is_user', isUser ? 'true' : 'false');
            mes.setAttribute('data-inline-contrast-probe', 'true');

            const block = document.createElement('div');
            block.className = 'mes_block';

            const text = document.createElement('div');
            text.className = 'mes_text';
            const markdown = [
                'Check [this inline link](https://example.com) and `inlineCode()` right here.',
                '',
                '```js',
                'const preBlock = true;',
                '```',
            ].join('\n');
            text.innerHTML = messageFormatting(markdown, isUser ? 'You' : 'Assistant', isUser, false, -1, {}, false);

            const menuAnchor = document.createElement('a');
            menuAnchor.className = 'menu_button';
            menuAnchor.setAttribute('href', '#probe');
            menuAnchor.setAttribute('data-probe-menu-anchor', 'true');
            menuAnchor.textContent = 'Button anchor';
            text.appendChild(menuAnchor);

            block.appendChild(text);
            mes.appendChild(block);
            chat.appendChild(mes);
            return mes;
        };

        const botMes = createProbeMessage(false);
        const userMes = createProbeMessage(true);

        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        const parseColor = (cssColor) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = '#000000';
            ctx.fillStyle = cssColor;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return { r, g, b, a: a / 255 };
        };

        const compositeEffectiveBackground = (element) => {
            const chain = [];
            for (let cur = element; cur && cur.nodeType === 1; cur = cur.parentElement) {
                chain.unshift(cur);
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, 1, 1);
            for (const node of chain) {
                const bg = getComputedStyle(node).backgroundColor;
                if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') {
                    continue;
                }
                ctx.fillStyle = bg;
                ctx.fillRect(0, 0, 1, 1);
            }
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b];
        };

        const measureElement = (element) => {
            const style = getComputedStyle(element);
            const fg = parseColor(style.color);
            const bg = compositeEffectiveBackground(element);
            const ratio = contrastRatio([fg.r, fg.g, fg.b], bg);
            return {
                color: style.color,
                bg: `rgb(${bg.join(', ')})`,
                contrast: Number(ratio.toFixed(2)),
            };
        };

        const rootStyle = document.documentElement.style;
        const bodyStyle = getComputedStyle(document.body);
        const sendButton = document.getElementById('send_but');
        const gingerRaw = bodyStyle.getPropertyValue('--neco-ginger').trim();
        const gingerParsed = parseColor(gingerRaw);
        const gingerNormalized = `rgb(${gingerParsed.r}, ${gingerParsed.g}, ${gingerParsed.b})`;

        let profileActive = null;
        if (profileName) {
            const btn = document.querySelector(`.sb-accent-profile-apply[aria-label="Apply ${profileName} accent profile"]`);
            profileActive = Boolean(
                btn?.classList.contains('is-selected')
                && btn?.getAttribute('aria-pressed') === 'true',
            );
        }

        const result = {
            accentTextVar: rootStyle.getPropertyValue('--neco-accent-text').trim(),
            ginger: gingerNormalized,
            quoteTextColor: power_user.quote_text_color,
            underlineTextColor: power_user.underline_text_color,
            palette: document.documentElement.dataset.neconyanPalette || '',
            accentMode: document.documentElement.dataset.neconyanAccent || '',
            profileActive,
            sendButtonBg: sendButton ? getComputedStyle(sendButton).backgroundColor : null,
            botLink: measureElement(botMes.querySelector('a:not(.menu_button)')),
            botCode: measureElement(botMes.querySelector('code:not(pre code)')),
            botPreCodeColor: getComputedStyle(botMes.querySelector('pre code')).color,
            botMenuAnchorColor: getComputedStyle(botMes.querySelector('[data-probe-menu-anchor]')).color,
            userLink: measureElement(userMes.querySelector('a:not(.menu_button)')),
            userCode: measureElement(userMes.querySelector('code:not(pre code)')),
        };

        chat.querySelectorAll('[data-inline-contrast-probe]').forEach(node => node.remove());
        return result;
    }, expectedProfile);
}

test.describe('inline link and inline code accent contrast', () => {
    test.skip(!baseUrl, 'Requires NECONYAN_TEST_BASE_URL');
    test.describe.configure({ mode: 'serial' });

    for (const viewport of [
        { name: 'desktop', iphone: false },
        { name: 'iphone', iphone: true },
    ]) {
        test(`${viewport.name}: lifts pale/dark accents on light/dark themes without mutating user settings or passing accents`, async ({ browser }) => {
            test.setTimeout(120_000);
            const contextOptions = viewport.iphone
                ? IPHONE_SAFARI_CONTEXT
                : { viewport: { width: 1280, height: 900 } };
            const context = await browser.newContext(contextOptions);
            if (viewport.iphone) {
                await installIPhoneSafari(context, { standalone: false });
            }
            const page = await context.newPage();

            await openReadyPage(page, baseUrl, { iphone: viewport.iphone });
            const initialSnapshot = await page.evaluate(async () => {
                const { power_user } = await import('/scripts/power-user.js');
                return {
                    theme: power_user.theme,
                    quote_text_color: power_user.quote_text_color,
                    underline_text_color: power_user.underline_text_color,
                };
            });

            try {
                // 1. Light theme + default Calico accent (already passing: --neco-accent-text stays unset)
                await applyThemeAndSave(page, 'Neconyan Calico');
                const lightDefault = await renderChatSamplesAndMeasure(page);
                expect(lightDefault.accentTextVar).toBe('');
                expect(lightDefault.botLink.color).toBe(lightDefault.ginger);
                expect(lightDefault.botCode.color).toBe(lightDefault.ginger);
                expect(lightDefault.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(lightDefault.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(lightDefault.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(lightDefault.userCode.contrast).toBeGreaterThanOrEqual(4.5);

                // 2. Light theme + pale Mint Glass accent (must lift/darken >= 4.5, preserve user pick & buttons, survive reload)
                await selectAccentProfileAndSave(page, 'Mint Glass');
                const mintLive = await renderChatSamplesAndMeasure(page, { expectedProfile: 'Mint Glass' });
                expect(mintLive.quoteTextColor).toBe('rgba(110, 231, 183, 1)');
                expect(mintLive.underlineTextColor).toBe('rgba(167, 243, 208, 1)');
                expect(mintLive.accentTextVar).not.toBe('');
                expect(mintLive.accentTextVar).not.toBe(mintLive.ginger);
                expect(mintLive.sendButtonBg).toBe(mintLive.ginger);
                expect(mintLive.profileActive).toBe(true);
                expect(mintLive.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintLive.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintLive.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintLive.userCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintLive.botPreCodeColor).not.toBe(mintLive.botCode.color);
                expect(mintLive.botMenuAnchorColor).not.toBe(mintLive.botLink.color);

                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForReadyAfterLoad(page, { iphone: viewport.iphone });
                const mintReloaded = await renderChatSamplesAndMeasure(page, { expectedProfile: 'Mint Glass' });
                expect(mintReloaded.quoteTextColor).toBe('rgba(110, 231, 183, 1)');
                expect(mintReloaded.accentTextVar).toBe(mintLive.accentTextVar);
                expect(mintReloaded.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintReloaded.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintReloaded.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(mintReloaded.userCode.contrast).toBeGreaterThanOrEqual(4.5);

                // 3. Light theme + Warning Tape accent (yellow on light)
                await selectAccentProfileAndSave(page, 'Warning Tape');
                const warningLive = await renderChatSamplesAndMeasure(page, { expectedProfile: 'Warning Tape' });
                expect(warningLive.quoteTextColor).toBe('rgba(250, 204, 21, 1)');
                expect(warningLive.accentTextVar).not.toBe('');
                expect(warningLive.sendButtonBg).toBe(warningLive.ginger);
                expect(warningLive.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(warningLive.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(warningLive.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(warningLive.userCode.contrast).toBeGreaterThanOrEqual(4.5);

                // 4. Dark theme + default Calico Dark accent (already passing: --neco-accent-text stays unset)
                await applyThemeAndSave(page, 'Neconyan Calico Dark');
                const darkDefault = await renderChatSamplesAndMeasure(page);
                expect(darkDefault.accentTextVar).toBe('');
                expect(darkDefault.botLink.color).toBe(darkDefault.ginger);
                expect(darkDefault.botCode.color).toBe(darkDefault.ginger);
                expect(darkDefault.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(darkDefault.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(darkDefault.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(darkDefault.userCode.contrast).toBeGreaterThanOrEqual(4.5);

                // 5. Dark theme + dark Plum Wine accent (must lift >= 4.5, preserve user pick & profile, survive reload)
                await selectAccentProfileAndSave(page, 'Plum Wine');
                const plumLive = await renderChatSamplesAndMeasure(page, { expectedProfile: 'Plum Wine' });
                expect(plumLive.quoteTextColor).toBe('rgba(126, 34, 206, 1)');
                expect(plumLive.underlineTextColor).toBe('rgba(216, 180, 254, 1)');
                expect(plumLive.accentTextVar).not.toBe('');
                expect(plumLive.accentTextVar).not.toBe(plumLive.ginger);
                expect(plumLive.sendButtonBg).toBe(plumLive.ginger);
                expect(plumLive.profileActive).toBe(true);
                expect(plumLive.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumLive.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumLive.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumLive.userCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumLive.botPreCodeColor).not.toBe(plumLive.botCode.color);
                expect(plumLive.botMenuAnchorColor).not.toBe(plumLive.botLink.color);

                await page.reload({ waitUntil: 'domcontentloaded' });
                await waitForReadyAfterLoad(page, { iphone: viewport.iphone });
                const plumReloaded = await renderChatSamplesAndMeasure(page, { expectedProfile: 'Plum Wine' });
                expect(plumReloaded.quoteTextColor).toBe('rgba(126, 34, 206, 1)');
                expect(plumReloaded.accentTextVar).toBe(plumLive.accentTextVar);
                expect(plumReloaded.botLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumReloaded.botCode.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumReloaded.userLink.contrast).toBeGreaterThanOrEqual(4.5);
                expect(plumReloaded.userCode.contrast).toBeGreaterThanOrEqual(4.5);
            } finally {
                await restoreSettingsAndSave(page, initialSnapshot).catch(() => undefined);
                await context.close();
            }
        });
    }
});
