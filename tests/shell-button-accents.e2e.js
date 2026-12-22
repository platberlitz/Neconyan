/* global document, window, NeconyanShell, jQuery, getComputedStyle */
import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { contrastRatio } from '../public/scripts/theme-contrast.js';
import { acknowledgeSettingsSave, isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

const shellSource = await readFile(new URL('../public/scripts/neconyan-tabs.js', import.meta.url), 'utf8');
const shells = [...shellSource.match(/const NN_THEMES = Object\.freeze\(\[([\s\S]*?)\]\);/)[1].matchAll(/id:\s*'([^']+)'/g)].map(match => match[1]);

async function colours(subject, regexSelector) {
    const sample = target => {
        const compareRegexAccent = typeof target === 'string';
        const matches = compareRegexAccent ? document.querySelectorAll(target) : null;
        const element = matches ? (matches.length === 1 ? matches[0] : null) : target;
        if (!element) return null;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d');
        const rgb = colour => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
        };
        const composite = (over, under) => over.slice(0, 3).map((channel, i) => Math.round(channel * over[3] / 255 + under[i] * (1 - over[3] / 255)));
        const format = channels => `rgb(${channels.slice(0, 3).join(', ')})`;
        const measure = button => {
            const style = getComputedStyle(button);
            let backdrop = [255, 255, 255];
            const ancestors = [];
            for (let parent = button.parentElement; parent; parent = parent.parentElement) ancestors.unshift(parent);
            for (const parent of ancestors) backdrop = composite(rgb(getComputedStyle(parent).backgroundColor), backdrop);
            const base = composite(rgb(style.backgroundColor), backdrop);
            const brightness = Number(style.filter.match(/brightness\(([\d.]+)\)/)?.[1] || 1);
            const filtered = channels => format(channels.map(channel => Math.min(255, Math.round(channel * brightness))));
            // A padding-box fill covers the lower border-only gradient behind the label.
            const image = style.backgroundClip === 'padding-box, border-box'
                ? style.backgroundImage.split(/, (?=linear-gradient)/)[0] : style.backgroundImage;
            const stops = image.match(/(?:rgba?|color)\([^)]+\)/g) || [];
            return {
                background: style.backgroundColor, image: style.backgroundImage,
                ink: filtered(rgb(style.color)),
                stops: stops.length ? stops.map(stop => filtered(composite(rgb(stop), base))) : [filtered(base)],
                children: [...button.querySelectorAll('i, span')].map(child => filtered(rgb(getComputedStyle(child).color))),
                filter: style.filter,
                shadow: style.boxShadow,
                outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
            };
        };
        const value = measure(element);
        if (!compareRegexAccent) return value;

        // Accent changes can replace the whole stage. Compare with a fresh
        // shared button in the current stage, in the same browser call.
        const stageApply = element.closest('#rat_drawer')?.querySelector('.rat-stage-apply');
        if (!stageApply) return null;
        const reference = document.createElement('button');
        reference.className = 'menu_button menu_button_primary';
        reference.hidden = true;
        stageApply.parentElement.append(reference);
        try {
            return {
                ...value,
                pair: measure(reference),
                fullOpacity: [...element.children].every(child => getComputedStyle(child).opacity === '1'),
                height: element.getBoundingClientRect().height,
            };
        } finally {
            reference.remove();
        }
    };
    if (!regexSelector) return subject.evaluate(sample);

    // Re-resolve the control if pressing or focusing it coincides with a redraw.
    // Only retry finding the live control, never a measured contrast result.
    let value;
    await expect.poll(async () => {
        value = await subject.evaluate(sample, regexSelector);
        return value !== null;
    }, { message: 'measure the current Regex Agent Themes control and its accent reference' }).toBe(true);
    return value;
}

for (const phone of [false, true]) {
    test(`Slate Flat top bar keeps its accent line and readable icons on ${phone ? 'phone' : 'desktop'}`, async ({ browser }, info) => {
        test.setTimeout(120000);
        const context = await browser.newContext({
            baseURL: info.project.use.baseURL,
            viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
            hasTouch: phone, isMobile: phone, serviceWorkers: 'block', reducedMotion: 'reduce',
        });
        try {
            const page = await context.newPage();
            await page.route('**/api/characters/all', route => route.fulfill({ json: [] }));
            await page.route('**/api/server-admin/crash-reports/status', route => route.fulfill({ json: { runId: 'slate-flat-test', latest: null } }));
            await page.route('**/api/settings/get', async route => {
                if (isScopedSettingsRead(route.request())) return route.continue();
                const response = await route.fetch();
                const data = await response.json();
                const settings = JSON.parse(data.settings || await readFile(new URL('../default/content/settings.json', import.meta.url), 'utf8'));
                settings.firstRun = false;
                settings.power_user.neconyan_shell_style = 'slate-flat';
                settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', WelcomePage_PanelMode: 'full' };
                await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
            });
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await page.goto('/');
            await page.waitForFunction(() => window.NeconyanShell && !document.querySelector('#preloader'));
            await expect(page.locator('#neconyan-home-skeleton')).toBeHidden({ timeout: 60000 });
            await expect(page.locator('html')).toHaveAttribute('data-sb-theme', 'slate-flat');
            // Accent-profile toast shadows must not tint the pixels being checked below.
            await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; } #toast-container { visibility: hidden !important; }' });
            const control = page.locator(phone ? '#sb-hamburger' : '#sb-shortcut-left');
            const checkAccentLine = async label => {
                const bar = page.locator('#top-bar');
                const rect = await bar.boundingBox();
                const accent = await bar.evaluate(el => {
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 1;
                    const context = canvas.getContext('2d');
                    context.fillStyle = getComputedStyle(el).borderBottomColor;
                    context.fillRect(0, 0, 1, 1);
                    return [...context.getImageData(0, 0, 1, 1).data];
                });
                const image = PNG.sync.read(await page.screenshot({ clip: {
                    x: rect.x, y: rect.y + rect.height - 3, width: rect.width, height: 3,
                } }));
                let covered = 0;
                for (let pixel = 0; pixel < image.data.length; pixel += 4) {
                    if (accent.some((channel, index) => image.data[pixel + index] !== channel)) covered++;
                }
                expect(covered, `${label}: the full three-pixel accent line stays visible`).toBe(0);
            };
            const check = async label => {
                const value = await colours(control);
                expect(value.children, `${label}: icons inherit the highlight ink`).toEqual(value.children.map(() => value.ink));
                for (const ink of [value.ink, ...value.children]) {
                    expect(Math.min(...value.stops.map(stop => contrastRatio(ink, stop))), `${label}: contrast`).toBeGreaterThanOrEqual(4.5);
                }
            };
            for (const theme of ['Game Boy DMG', 'Neconyan Calico Dark', 'Neconyan Calico']) {
                for (const profile of theme === 'Game Boy DMG' ? [null] : [null, 'Mint Glass', 'Plum Wine']) {
                    await page.evaluate(name => jQuery('#themes').val(name).trigger('change'), theme);
                    if (profile) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${profile} accent profile"]`).evaluate(el => el.click());
                    const label = `${theme}/${profile || 'default'}`;
                    await page.mouse.move(0, 100);
                    await checkAccentLine(`${label}/at rest`);
                    await control.hover();
                    await check(`${label}/closed hover`);
                    await checkAccentLine(`${label}/hover`);
                    if (phone) {
                        await control.click();
                        await expect(control).toHaveClass(/is-open/);
                        await check(`${label}/open hover`);
                        await checkAccentLine(`${label}/open hover`);
                        await control.click();
                        await expect(control).not.toHaveClass(/is-open/);
                    }
                    // Exercise every shared proxy-icon state, including ones used by other top-bar controls.
                    for (const state of ['is-open', 'is-active', 'is-current']) {
                        await control.evaluate((el, state) => el.classList.add(state), state);
                        await check(`${label}/${state} hover`);
                        await control.evaluate((el, state) => el.classList.remove(state), state);
                    }
                    await page.mouse.move(0, 0);
                    await control.evaluate(el => {
                        el.classList.add('is-active');
                        el.setAttribute('aria-pressed', 'true');
                    });
                    await check(`${label}/selected`);
                    await control.evaluate(el => {
                        el.classList.remove('is-active');
                        el.removeAttribute('aria-pressed');
                    });
                }
            }
        } finally {
            await context.close();
        }
    });

    test(`Regex Agent Themes uses accent pairs on every shell on ${phone ? 'phone' : 'desktop'}`, async ({ browser }, info) => {
        test.setTimeout(300000);
        const context = await browser.newContext({
            baseURL: info.project.use.baseURL,
            viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
            hasTouch: phone, isMobile: phone, serviceWorkers: 'block', reducedMotion: 'reduce',
        });
        const findings = [];
        try {
            const page = await context.newPage();
            await page.route('**/api/characters/all', route => route.fulfill({ json: [] }));
            await page.route('**/api/settings/get', async route => {
                if (isScopedSettingsRead(route.request())) return route.continue();
                const response = await route.fetch();
                const data = await response.json();
                const settings = JSON.parse(data.settings || await readFile(new URL('../default/content/settings.json', import.meta.url), 'utf8'));
                settings.firstRun = false;
                settings.extension_settings ||= {};
                settings.extension_settings.disabledExtensions = [...new Set([...(settings.extension_settings.disabledExtensions || []), 'third-party/Neconyan-Time-Machine'])];
                settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', WelcomePage_PanelMode: 'full' };
                await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
            });
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await page.goto('/');
            await page.waitForFunction(() => window.NeconyanShell && document.querySelector('#rat_drawer') && !document.querySelector('#preloader'));
            await page.evaluate(() => NeconyanShell.openIncludedTool('third-party/Neconyan-Regex-Agent-Themes'));
            await page.locator('#rat_toggle_browse').click();
            const applySelector = '#rat_drawer .rat-stage-apply';
            const apply = page.locator(applySelector);
            await expect(apply).toBeDisabled();
            await page.locator('#rat_drawer [data-focus-key="mode-light"]').click();
            await expect(page.locator('#rat_drawer [data-focus-key="mode-light"]')).toHaveAttribute('aria-pressed', 'true');
            await page.locator('#rat_drawer [data-focus-key="mode-all"]').click();
            await expect(page.locator('#rat_drawer [data-focus-key="mode-light"]')).not.toHaveClass(/menu_button_primary/);
            await page.locator('#rat_drawer [data-focus-key="stage-next"]').click();
            await expect(apply).toBeEnabled();
            await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
            for (const shell of shells.filter(shell => shell !== 'calico')) await page.addStyleTag({ url: `/css/shell-styles/${shell}.css` });
            await page.addStyleTag({ url: '/css/neconyan-kittyless.css' });
            const selectedSelector = '#rat_drawer .rat-chip[aria-pressed="true"]';
            const check = async (selector, label) => {
                const { pair, fullOpacity, height, ...value } = await colours(page, selector);
                const minimum = Math.min(...value.stops.map(stop => contrastRatio(value.ink, stop)));
                if (minimum < 4.5 || value.ink !== pair.ink || JSON.stringify(value.stops) !== JSON.stringify(pair.stops)
                    || value.children.some(ink => ink !== value.ink)) findings.push({ label, minimum, ...value, pair });
                expect(fullOpacity, `${label}: counts keep full contrast`).toBe(true);
                if (phone) expect(height, `${label}: phone tap height`).toBeGreaterThanOrEqual(44);
            };
            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                for (const profile of [null, 'Mint Glass', 'Plum Wine']) {
                    await page.evaluate(name => jQuery('#themes').val(name).trigger('change'), theme);
                    await expect(page.locator('#themes')).toHaveValue(theme);
                    if (profile) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${profile} accent profile"]`).evaluate(el => el.click());
                    for (const shell of shells) {
                        await page.evaluate(shell => {
                            document.documentElement.dataset.sbTheme = shell;
                            if (shell === 'kittyless') document.documentElement.dataset.sbKittyless = 'true';
                            else delete document.documentElement.dataset.sbKittyless;
                        }, shell);
                        for (const [name, selector] of [['apply', applySelector], ['selected filter', selectedSelector]]) {
                            const control = page.locator(selector);
                            const label = `${theme}/${profile || 'default'}/${shell}/${name}`;
                            // Hover scrolls the live button into view and re-resolves it if the panel redraws.
                            await control.hover();
                            await page.mouse.move(0, 0);
                            await check(selector, `${label}/rest`);
                            await control.focus();
                            await page.keyboard.press('Shift');
                            await check(selector, `${label}/focus`);
                            await control.hover();
                            await check(selector, `${label}/hover`);
                            await page.mouse.down();
                            await check(selector, `${label}/pressed`);
                            // Release away from the control so the audit does not apply a tracker theme.
                            await page.mouse.move(0, 0);
                            await page.mouse.up();
                            await control.blur();
                        }
                    }
                }
            }
            await info.attach('regex-accent-audit', { body: JSON.stringify(findings, null, 2), contentType: 'application/json' });
            expect(findings.map(({ label, minimum }) => ({ label, minimum })), 'Regex Agent Themes keeps the shared accent fill and matching ink').toEqual([]);
        } finally {
            await context.close();
        }
    });

    test(`accent button pairs across every shell on ${phone ? 'phone' : 'desktop'}`, async ({ browser }, info) => {
        test.setTimeout(300000);
        const context = await browser.newContext({
            baseURL: info.project.use.baseURL,
            viewport: phone ? { width: 393, height: 852 } : { width: 1280, height: 900 },
            hasTouch: phone, isMobile: phone, serviceWorkers: 'block', reducedMotion: 'reduce',
        });
        const findings = [];
        try {
            const page = await context.newPage();
            await page.route('**/api/characters/all', route => route.fulfill({ json: [] }));
            await page.route('**/api/settings/get', async route => {
                if (isScopedSettingsRead(route.request())) return route.continue();
                const response = await route.fetch();
                const data = await response.json();
                const settings = JSON.parse(data.settings || await readFile(new URL('../default/content/settings.json', import.meta.url), 'utf8'));
                settings.firstRun = false;
                settings.extension_settings ||= {};
                settings.extension_settings['quick-image-gen'] = { provider: 'pixai', setupWizardSeen: true };
                const disabled = new Set(settings.extension_settings.disabledExtensions || []);
                disabled.delete('quick-image-gen');
                disabled.add('third-party/Neconyan-Time-Machine');
                settings.extension_settings.disabledExtensions = [...disabled];
                settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', WelcomePage_PanelMode: 'full' };
                await route.fulfill({ response, json: { ...data, settings: JSON.stringify(settings) } });
            });
            await page.route('**/api/settings/save', route => acknowledgeSettingsSave(route));
            await page.goto('/');
            await page.waitForFunction(() => window.NeconyanShell && document.querySelector('.neconyan-home') && !document.querySelector('#preloader'));
            // Measure settled colours, not intermediate transition frames between shells.
            await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
            for (const shell of shells.filter(shell => shell !== 'calico')) await page.addStyleTag({ url: `/css/shell-styles/${shell}.css` });
            await page.addStyleTag({ url: '/css/neconyan-kittyless.css' });
            await page.evaluate(() => {
                NeconyanShell.openTab('left', 'api');
                for (const [id, classes] of [['primary', 'menu_button_primary'], ['confirm', 'popup-button-ok'], ['secondary', '']]) {
                    const probe = document.createElement('button');
                    probe.id = `accent-${id}-reference`;
                    probe.className = `menu_button menu_button_icon ${classes}`;
                    probe.innerHTML = '<i class="fa-solid fa-check"></i><span>Button audit</span>';
                    document.querySelector('#api_button_openai').parentElement.append(probe);
                }
            });
            const primary = page.locator('#accent-primary-reference');
            const confirm = page.locator('#accent-confirm-reference');
            const secondary = page.locator('#accent-secondary-reference');
            const connect = page.locator('#api_button_openai');
            const generating = page.locator('#qig-generate-btn');
            const addLora = page.locator('#qig-pixai-lora-add');
            await expect(addLora).toBeAttached();
            await generating.evaluate(async button => {
                const { resolveMainGenerationControlState } = await import('/scripts/extensions/quick-image-gen/lib/action-controls.js');
                const state = resolveMainGenerationControlState({ active: true, paletteAvailable: true, manageBusyState: true });
                button.disabled = state.disabled;
                button.setAttribute('aria-busy', String(state.ariaBusy));
                button.innerHTML = `<span class="fa-solid ${state.iconClass}"></span><span>${state.label}</span>`;
            });
            const check = async (locator, label) => {
                const value = await colours(locator);
                const minimum = Math.min(...value.stops.map(stop => contrastRatio(value.ink, stop)));
                if (minimum < 4.5 || value.children.some(ink => ink !== value.ink)) findings.push({ label, minimum, ...value });
                return value;
            };
            for (const theme of ['Neconyan Calico Dark', 'Neconyan Calico']) {
                for (const profile of [null, 'Mint Glass', 'Plum Wine']) {
                    await page.evaluate(name => jQuery('#themes').val(name).trigger('change'), theme);
                    await expect(page.locator('#themes')).toHaveValue(theme);
                    if (profile) await page.locator(`.sb-accent-profile-apply[aria-label="Apply ${profile} accent profile"]`).evaluate(el => el.click());
                    for (const shell of shells) {
                        await page.evaluate(shell => {
                            document.documentElement.dataset.sbTheme = shell;
                            if (shell === 'kittyless') document.documentElement.dataset.sbKittyless = 'true';
                            else delete document.documentElement.dataset.sbKittyless;
                        }, shell);
                        const label = `${theme}/${profile || 'default'}/${shell}`;
                        await page.mouse.move(0, 0);
                        const normal = await check(primary, `${label}/primary`);
                        const add = await check(addLora, `${label}/PixAI Add LoRA`);
                        expect.soft([add.background, add.image, add.ink], `${label}/PixAI Add LoRA`).toEqual([normal.background, normal.image, normal.ink]);
                        await check(generating, `${label}/Quick Image Gen busy`);
                        const busyPair = await generating.evaluate(button => {
                            const style = getComputedStyle(button);
                            const reference = document.createElement('span');
                            reference.style.cssText = 'background: var(--neco-ginger); color: var(--neco-on-accent)';
                            button.after(reference);
                            const accent = getComputedStyle(reference);
                            const matches = style.backgroundColor === accent.backgroundColor && style.color === accent.color
                                && style.opacity === '1' && getComputedStyle(button, '::after').backgroundColor === style.color;
                            reference.remove();
                            return matches;
                        });
                        expect.soft(busyPair, `${label}/Quick Image Gen busy accent pair`).toBe(true);
                        await check(confirm, `${label}/confirmation`);
                        const neutral = await check(secondary, `${label}/secondary`);
                        const actual = await check(connect, `${label}/Connect`);
                        if (actual.background !== normal.background || actual.image !== normal.image || actual.ink !== normal.ink) findings.push({ label: `${label}/Connect pair differs from primary`, actual, normal });
                        if (!phone) {
                            await primary.hover();
                            const hovered = await check(primary, `${label}/hover`);
                            if (hovered.shadow === normal.shadow && hovered.filter === normal.filter && hovered.background === normal.background) findings.push({ label: `${label}/primary hover looks the same as rest`, minimum: null });
                            await primary.focus();
                            await page.keyboard.press('Shift');
                            await check(primary, `${label}/focus`);
                            await page.mouse.move(0, 0);
                            await secondary.hover();
                            await check(secondary, `${label}/secondary hover`);
                            await page.mouse.move(0, 0);
                        }
                        await primary.evaluate(el => el.setAttribute('aria-pressed', 'true'));
                        await check(primary, `${label}/selected`);
                        await primary.evaluate(el => el.removeAttribute('aria-pressed'));
                        await secondary.evaluate(el => el.setAttribute('aria-pressed', 'true'));
                        const selected = await check(secondary, `${label}/secondary selected`);
                        expect(selected.outline, `${label}: selection keeps an accent indicator`).not.toBe(neutral.outline);
                        await secondary.evaluate(el => el.removeAttribute('aria-pressed'));
                        await primary.evaluate(el => el.classList.add('active'));
                        await check(primary, `${label}/active`);
                        await primary.evaluate(el => el.classList.remove('active'));
                        // Only the reply formats #main_api still offers. Playwright retries a missing
                        // option until the test times out, so a removed format must not stay here.
                        for (const [backend, id] of [['textgenerationwebui', 'api_button_textgenerationwebui'], ['openai', 'api_button_openai']]) {
                            await page.locator('#main_api').selectOption(backend);
                            await expect(page.locator(`#${id}`)).toBeVisible();
                            await check(page.locator(`#${id}`), `${label}/${backend} Connect`);
                        }
                        await primary.evaluate(el => { el.blur(); });
                    }
                }
            }
            await info.attach('accent-audit', { body: JSON.stringify(findings, null, 2), contentType: 'application/json' });
            await writeFile(info.outputPath('accent-audit.json'), JSON.stringify(findings, null, 2));
            expect(findings.map(({ label, minimum }) => ({ label, minimum })), 'button fills, labels and icons keep their contrast-aware pair').toEqual([]);
        } finally {
            await context.close();
        }
    });
}
