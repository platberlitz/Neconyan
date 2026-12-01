/* global window, document, getComputedStyle */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const SOUND_EFFECTS_ID = 'dialogue-colors:sound-effects:v1';
const SOUND_EFFECTS_TRIM_ID = 'dialogue-colors:trim-sound-effect-tags:v1';
const FONT_TRIM_ID = 'dialogue-colors:trim-font-tags:v1';
const REPLY = 'The door went <sfx>BOOM!</sfx> and Nova jumped. "Who is there?" she asked.';
const PROMPT_RULE = 'wrap each standalone sound-effect word';
const THEMES = [['light', 'Neconyan Calico'], ['dark', 'Neconyan Calico Dark']];
const ACCENTS = [['Calico', null], ['Mint Glass', 'rgba(110,231,183,1)'], ['Plum Wine', 'rgba(126,34,206,1)']];

async function openChat(account) {
    const page = await account.open({ workspace: false });
    await page.evaluate(async avatar => {
        const core = await import('/script.js');
        await core.getCharacters();
        await core.selectCharacterById(core.characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, account.avatar);
    await expect(page.locator('#send_textarea')).toBeVisible();
    return page;
}

async function send(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.evaluate(async () => {
        window.fixtureGenerationError = undefined;
        window.fixtureGeneration = (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true })
            .catch(error => { window.fixtureGenerationError = error.message; });
    });
    await page.evaluate(() => window.fixtureGeneration);
    expect(await page.evaluate(() => window.fixtureGenerationError)).toBeUndefined();
}

function readRules(page) {
    return page.evaluate(async () => {
        const { extension_settings } = await import('/scripts/extensions.js');
        return (extension_settings.regex ?? []).map(rule => ({ id: rule.id, scriptName: rule.scriptName, disabled: rule.disabled === true }));
    });
}

function soundEffectStyle(page) {
    return page.evaluate(() => {
        const effect = [...document.querySelectorAll('#chat .mes[mesid] .mes_text .custom-dc-sfx')].at(-1);
        if (!effect) return null;
        const style = getComputedStyle(effect);
        return {
            text: effect.textContent,
            weight: Number(style.fontWeight),
            colour: style.color,
            prose: getComputedStyle(effect.closest('.mes_text')).color,
            animation: style.animationName,
        };
    });
}

async function setTheme(page, name, tone) {
    await page.locator('#themes').evaluate((element, theme) => window.jQuery(element).val(theme).trigger('change'), name);
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.sbSurfaceTone)).toBe(tone);
    await settleCssTransitions(page);
}

// Applies an accent (null keeps the theme's own) and measures the probed sound
// effect in the same call, as accent changes repaint the page.
function measureSoundEffect(page, rgba) {
    return page.evaluate(async colour => {
        if (colour) {
            for (const id of ['sb-accent-primary-picker', 'sb-accent-secondary-picker']) {
                document.getElementById(id)?.dispatchEvent(new window.CustomEvent('change', { detail: { rgba: colour } }));
            }
        }
        for (let frame = 0; frame < 2; frame++) await new Promise(resolve => window.requestAnimationFrame(resolve));
        await Promise.all(document.getAnimations()
            .filter(animation => animation.effect?.getTiming?.().iterations !== Infinity)
            .map(animation => animation.finished.catch(() => {})));
        const { contrastRatio } = await import('/scripts/theme-contrast.js');
        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const pixel = colours => {
            context.clearRect(0, 0, 1, 1);
            for (const fill of colours) {
                context.fillStyle = fill;
                context.fillRect(0, 0, 1, 1);
            }
            return [...context.getImageData(0, 0, 1, 1).data];
        };
        const paint = colours => pixel(colours).slice(0, 3);
        const effect = window.dcSoundEffectProbe;
        const text = effect.closest('.mes_text');
        const surfaceProbe = document.createElement('span');
        surfaceProbe.style.color = 'var(--neco-surface)';
        text.append(surfaceProbe);
        const surface = getComputedStyle(surfaceProbe).color;
        surfaceProbe.remove();
        const layers = [];
        for (let node = effect; node; node = node.parentElement) {
            const background = getComputedStyle(node).backgroundColor;
            if (pixel([background])[3] === 0) continue;
            layers.unshift(background);
            if (pixel([background])[3] === 255) break;
        }
        const backdrop = paint([surface, ...layers]);
        const style = getComputedStyle(effect);
        const ink = paint([style.color]);
        return {
            connected: effect.isConnected,
            ginger: style.getPropertyValue('--neco-ginger').trim(),
            colour: ink,
            prose: paint([getComputedStyle(text).color]),
            glow: style.textShadow,
            ratio: Math.round(contrastRatio(ink, backdrop) * 100) / 100,
            vsSurface: Math.round(contrastRatio(ink, paint([surface])) * 100) / 100,
        };
    }, rgba);
}

// The fixture shares one account between tests, so put the default theme and
// accent back and wait for the save.
async function restoreCalico(page) {
    if (!page || page.isClosed()) return;
    await setTheme(page, 'Neconyan Calico', 'light').catch(() => {});
    await page.evaluate(async () => (await import('/script.js')).saveSettings(0, { returnResult: true })).catch(() => {});
}

for (const phone of [false, true]) {
    const viewport = phone ? 'phone' : 'desktop';

    test(`styles tagged sound effects, strips the tag for the AI and keeps a deleted rule gone on ${viewport}`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: REPLY } }] };
        const account = await app.account({
            phone,
            activeConnection: true,
            contextOptions: { reducedMotion: 'no-preference' },
            configureSettings(saved) {
                saved.power_user.reply_generation_location = 'browser';
            },
        });
        try {
            let page = await openChat(account);
            expect(page.viewportSize()).toEqual(phone ? { width: 393, height: 852 } : { width: 1280, height: 900 });

            // A new account gets both rules once and remembers that it did.
            const installed = await readRules(page);
            expect(installed).toEqual(expect.arrayContaining([
                { id: SOUND_EFFECTS_ID, scriptName: '[Dialogue Colors] Sound Effects', disabled: false },
                { id: SOUND_EFFECTS_TRIM_ID, scriptName: '[Dialogue Colors] Trim Sound Effect Tags (Prompt)', disabled: false },
            ]));
            expect(await page.evaluate(async () => {
                const { extension_settings } = await import('/scripts/extensions.js');
                return extension_settings['dialogue-colors']?.ui?.seededRegexRules;
            })).toEqual([SOUND_EFFECTS_ID, SOUND_EFFECTS_TRIM_ID]);

            await send(page, 'Knock on the door.');
            expect(app.provider.calls).toHaveLength(1);
            expect(JSON.stringify(app.provider.calls[0].messages)).toContain(PROMPT_RULE);

            await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text .custom-dc-sfx')).toHaveText('BOOM!');
            const styled = await soundEffectStyle(page);
            expect(styled.weight).toBeGreaterThanOrEqual(700);
            expect(styled.colour).not.toBe(styled.prose);
            expect(styled.animation).toBe('dc-sfx-pop');

            // Both reduced motion switches stop the pop.
            await page.evaluate(() => document.body.classList.add('reduced-motion'));
            expect((await soundEffectStyle(page)).animation).toBe('none');
            await page.evaluate(() => document.body.classList.remove('reduced-motion'));
            await page.emulateMedia({ reducedMotion: 'reduce' });
            expect((await soundEffectStyle(page)).animation).toBe('none');
            await page.emulateMedia({ reducedMotion: 'no-preference' });

            // The saved reply keeps its tag; the copy sent back to the model does not.
            expect(await page.evaluate(async () => (await import('/script.js')).chat.filter(message => !message.is_user).at(-1).mes)).toBe(REPLY);
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'Nobody answered.' } }] };
            await send(page, 'Open it.');
            expect(app.provider.calls).toHaveLength(2);
            const history = app.provider.calls[1].messages.filter(message => message.role === 'assistant').map(message => String(message.content));
            expect(history.some(content => content.includes('The door went BOOM! and Nova jumped.'))).toBe(true);
            expect(history.join('\n')).not.toContain('<sfx');

            // Delete the on-screen rule on the Regex page.
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('regex'));
            const item = page.locator(`#saved_regex_scripts [id="${SOUND_EFFECTS_ID}"]`);
            await expect(item.locator('.regex_script_name')).toHaveText('[Dialogue Colors] Sound Effects', { timeout: 15000 });
            await item.locator('.delete_regex').click();
            await page.locator('dialog[open] .popup-button-ok').click();
            await expect(item).toHaveCount(0);
            // A trim rule removed as well comes back once the installer has run again,
            // which shows the reload below really gave the installer its turn.
            await page.evaluate(async fontTrimId => {
                const { extension_settings } = await import('/scripts/extensions.js');
                extension_settings.regex = extension_settings.regex.filter(rule => rule.id !== fontTrimId);
                const core = await import('/script.js');
                if (!await core.saveSettings(0, { returnResult: true })) throw new Error('Saving the deleted rules failed.');
            }, FONT_TRIM_ID);
            await page.close();

            page = await openChat(account);
            await waitForAgentsFirstStart(page);
            const reloaded = (await readRules(page)).map(rule => rule.id);
            expect(reloaded).toContain(FONT_TRIM_ID);
            expect(reloaded).toContain(SOUND_EFFECTS_TRIM_ID);
            expect(reloaded).not.toContain(SOUND_EFFECTS_ID);

            // Without the rule the word shows as plain text.
            const old = page.locator('#chat .mes[mesid]').filter({ hasText: 'The door went BOOM!' });
            await expect(old.locator('.mes_text')).toContainText('The door went BOOM! and Nova jumped.');
            await expect(old.locator('.custom-dc-sfx')).toHaveCount(0);

            // Switching Sound effects off and on again is how the rule comes back.
            await page.evaluate(() => {
                const toggle = document.getElementById('dc-sound-effects');
                for (const checked of [false, true]) {
                    toggle.checked = checked;
                    toggle.dispatchEvent(new Event('change'));
                }
            });
            await expect.poll(async () => (await readRules(page)).find(rule => rule.id === SOUND_EFFECTS_ID)?.disabled).toBe(false);
        } finally {
            await account.context.close().catch(() => {});
        }
    });

    test(`tints sound effects from the accent and keeps them readable on ${viewport}`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: REPLY } }] };
        const account = await app.account({
            phone,
            activeConnection: true,
            configureSettings(saved) {
                saved.power_user.reply_generation_location = 'browser';
            },
        });
        let page;
        try {
            page = await openChat(account);
            await send(page, 'Knock on the door.');
            await expect(page.locator('#chat .mes[mesid]').last().locator('.mes_text .custom-dc-sfx')).toHaveText('BOOM!');

            const results = [];
            for (const [tone, theme] of THEMES) {
                // Switching theme also puts back that theme's own accent.
                await setTheme(page, theme, tone);
                await page.evaluate(() => {
                    window.dcSoundEffectProbe = [...document.querySelectorAll('#chat .mes[mesid] .mes_text .custom-dc-sfx')].at(-1);
                });
                const measured = [];
                for (const [accent, rgba] of ACCENTS) {
                    const sample = await measureSoundEffect(page, rgba);
                    measured.push({ tone, accent, ...sample });
                }
                for (const sample of measured) {
                    const label = JSON.stringify(sample);
                    // The same node repaints, so no reload or redraw is needed.
                    expect(sample.connected, label).toBe(true);
                    // The accent variables resolve inside the sanitised message.
                    expect(sample.ginger, label).not.toBe('');
                    expect(sample.colour, label).not.toEqual(sample.prose);
                    expect(sample.glow, label).not.toBe('none');
                    expect(sample.ratio, label).toBeGreaterThanOrEqual(4.5);
                }
                expect(new Set(measured.map(sample => sample.colour.join())).size).toBe(ACCENTS.length);
                expect(new Set(measured.map(sample => sample.glow)).size).toBe(ACCENTS.length);
                results.push(...measured);
            }
            await test.info().attach(`sound-effect-contrast-${viewport}`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
        } finally {
            await restoreCalico(page);
            await account.context.close().catch(() => {});
        }
    });
}
