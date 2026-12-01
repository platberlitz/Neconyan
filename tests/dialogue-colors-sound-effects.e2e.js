/* global window, document, getComputedStyle */
import { expect } from '@playwright/test';
import { settleCssTransitions } from './chat-scroll-regression-helpers.js';
import { startNativeReply } from './native-roleplay-helpers.js';
import { test, waitForAgentsFirstStart } from './neconyan-conversation-durable-fixture.js';

// eslint-disable-next-line playwright/no-skipped-test -- This fixture must use an explicitly disposable server.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const SOUND_EFFECTS_ID = 'dialogue-colors:sound-effects:v1';
const SOUND_EFFECTS_TRIM_ID = 'dialogue-colors:trim-sound-effect-tags:v1';
const FONT_TRIM_ID = 'dialogue-colors:trim-font-tags:v1';
const REPLY = 'The door went <sfx>BOOM!</sfx> and Nova jumped. "Who is there?" she asked.';
const SWIPE_REPLY = 'Something upstairs went <sfx>CRASH!</sfx> and Nova froze.';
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

// Records which message each sound effect pop played through in, from the first
// page load. A pop stopped at its first frame is still at rest, so it does not count.
function recordPops(context) {
    return context.addInitScript(() => {
        window.dcPops = [];
        document.addEventListener('animationend', event => {
            if (event.animationName === 'dc-sfx-pop') window.dcPops.push(event.target.closest('.mes')?.getAttribute('mesid') ?? null);
        }, true);
    });
}

function readPops(page) {
    return page.evaluate(() => window.dcPops);
}

function clearPops(page) {
    return page.evaluate(() => { window.dcPops = []; });
}

// Waits longer than the 520 ms pop, so a pop that was going to start has started.
function outlastPop(page) {
    return page.evaluate(() => new Promise(resolve => window.setTimeout(resolve, 900)));
}

async function swipe(page, direction) {
    await page.evaluate(async name => {
        const core = await import('/script.js');
        const { SWIPE_DIRECTION } = await import('/scripts/constants.js');
        window.fixtureSwipeError = undefined;
        window.fixtureSwipe = core.swipe(null, SWIPE_DIRECTION[name], { generationOptions: { skipNativeRoleplay: true } })
            .catch(error => { window.fixtureSwipeError = error.message; });
    }, direction);
    await page.evaluate(() => window.fixtureSwipe);
    expect(await page.evaluate(() => window.fixtureSwipeError)).toBeUndefined();
    await expect.poll(() => page.evaluate(() => document.body.dataset.generating ?? null)).toBeNull();
}

// Marks the last message as fresh by hand and reads the animation it gets.
function markedAnimation(page) {
    return page.evaluate(() => {
        const message = [...document.querySelectorAll('#chat .mes[mesid]')].at(-1);
        message.setAttribute('data-dc-sfx-pop', '');
        const name = getComputedStyle(message.querySelector('.mes_text .custom-dc-sfx')).animationName;
        message.removeAttribute('data-dc-sfx-pop');
        return name;
    });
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
        await recordPops(account.context);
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

            // The reply that just arrived popped once, then the mark came off.
            const reply = page.locator('#chat .mes[mesid]').last();
            const replyId = await reply.getAttribute('mesid');
            await expect.poll(() => readPops(page)).toContain(replyId);
            await expect(reply).not.toHaveAttribute('data-dc-sfx-pop');
            expect((await soundEffectStyle(page)).animation).toBe('none');

            // Both reduced motion switches stop the pop, even on a marked reply.
            expect(await markedAnimation(page)).toBe('dc-sfx-pop');
            await page.evaluate(() => document.body.classList.add('reduced-motion'));
            expect(await markedAnimation(page)).toBe('none');
            await page.evaluate(() => document.body.classList.remove('reduced-motion'));
            await page.emulateMedia({ reducedMotion: 'reduce' });
            expect(await markedAnimation(page)).toBe('none');
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await clearPops(page);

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

            // The note under the switch names the modes where it does nothing.
            const toggle = page.locator('#dc-sound-effects');
            await expect(toggle).toHaveAttribute('aria-describedby', 'dc-sound-effects-note');
            await expect(page.locator('#dc-sound-effects-note')).toHaveText('Does nothing with \'Use the colorize profile\', or with \'Local (DOM-only)\' unless \'Ask for hidden speaker color blocks\' is on.');

            // Switching Sound effects off and on again brings the rule back, and an
            // open Regex page and the message on screen catch up without a reload.
            await page.evaluate(() => window.NeconyanShell.openIncludedTool('regex'));
            const restored = page.locator(`#saved_regex_scripts [id="${SOUND_EFFECTS_ID}"]`);
            await expect(page.locator(`#saved_regex_scripts [id="${SOUND_EFFECTS_TRIM_ID}"]`)).toHaveCount(1, { timeout: 15000 });
            await expect(restored).toHaveCount(0);
            await clearPops(page);
            await page.evaluate(() => {
                window.dcNoReload = true;
                const input = document.getElementById('dc-sound-effects');
                for (const checked of [false, true]) {
                    input.checked = checked;
                    input.dispatchEvent(new Event('change'));
                }
            });
            await expect.poll(async () => (await readRules(page)).find(rule => rule.id === SOUND_EFFECTS_ID)?.disabled).toBe(false);
            await expect(restored).toHaveCount(1);
            await expect(old.locator('.custom-dc-sfx')).toHaveText('BOOM!');
            expect(await page.evaluate(() => window.dcNoReload)).toBe(true);
            // A redraw is not a new reply, so nothing pops.
            expect(await readPops(page)).toEqual([]);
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

    test(`pops sound effects only on a reply that has just arrived on ${viewport}`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: REPLY } }] };
        const account = await app.account({
            phone,
            activeConnection: true,
            contextOptions: { reducedMotion: 'no-preference' },
            configureSettings(saved) {
                saved.power_user.reply_generation_location = 'browser';
            },
        });
        await recordPops(account.context);
        try {
            let page = await openChat(account);
            await send(page, 'Knock on the door.');
            const last = () => page.locator('#chat .mes[mesid]').last();
            const replyId = await last().getAttribute('mesid');
            await expect.poll(() => readPops(page)).toContain(replyId);
            await expect(last()).not.toHaveAttribute('data-dc-sfx-pop');

            // Redrawing the chat is not a new reply.
            await clearPops(page);
            await page.evaluate(async () => (await import('/script.js')).reloadCurrentChat());
            await expect(last().locator('.custom-dc-sfx')).toHaveText('BOOM!');
            await outlastPop(page);
            expect(await readPops(page)).toEqual([]);

            // A new swipe has just arrived, so it pops. Swiping back to the old one does not.
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: SWIPE_REPLY } }] };
            await swipe(page, 'RIGHT');
            await expect(last().locator('.custom-dc-sfx')).toHaveText('CRASH!');
            await expect.poll(() => readPops(page)).toContain(replyId);
            await clearPops(page);
            await swipe(page, 'LEFT');
            await expect(last().locator('.custom-dc-sfx')).toHaveText('BOOM!');
            await outlastPop(page);
            expect(await readPops(page)).toEqual([]);

            // Opening the chat again leaves every sound effect still.
            await page.evaluate(async () => (await import('/script.js')).saveChatConditional());
            await page.close();
            page = await openChat(account);
            await expect(last().locator('.custom-dc-sfx')).toHaveText('BOOM!');
            await outlastPop(page);
            expect(await readPops(page)).toEqual([]);
        } finally {
            await account.context.close().catch(() => {});
        }
    });

    test(`styles sound effects from a server Roleplay reply and strips the tag for the AI on ${viewport}`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: REPLY } }] };
        const account = await app.account({ phone, activeConnection: true });
        try {
            const page = await openChat(account);
            const last = () => page.locator('#chat .mes[mesid]').last();
            const replyOnServer = async text => {
                const submitted = page.waitForResponse(response => response.url().endsWith('/api/roleplay/workflow/submit') && response.status() !== 409);
                await page.locator('#send_textarea').fill(text);
                await startNativeReply(page);
                expect((await submitted).ok()).toBe(true);
            };

            await replyOnServer('Knock on the door.');
            await expect(last().locator('.mes_text .custom-dc-sfx')).toHaveText('BOOM!');
            expect(JSON.stringify(app.provider.calls.at(-1).messages)).toContain(PROMPT_RULE);

            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'Nobody answered.' } }] };
            await replyOnServer('Open it.');
            await expect(last().locator('.mes_text')).toHaveText('Nobody answered.');
            const history = JSON.stringify(app.provider.calls.at(-1).messages.filter(message => message.role === 'assistant'));
            expect(history).toContain('The door went BOOM! and Nova jumped.');
            expect(history).not.toContain('<sfx');
        } finally {
            await account.context.close().catch(() => {});
        }
    });

    test(`styles sound effects in Conversation mode and strips the tag for the AI on ${viewport}`, async ({ app }) => {
        app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: REPLY } }] };
        const account = await app.account({ phone, activeConnection: true });
        try {
            const page = await account.open();
            const reply = async text => {
                const calls = app.provider.calls.length;
                const submitted = page.waitForResponse(response => response.url().endsWith('/reply/submit'));
                await page.locator('#sb_conversation_input').fill(text);
                await page.locator('#sb_conversation_send').click();
                const accepted = await (await submitted).json();
                await account.settled(accepted.job.id);
                expect(app.provider.calls.length).toBeGreaterThan(calls);
            };

            await reply('Knock on the door.');
            const effect = page.locator('.sb-conversation-message-text .custom-dc-sfx');
            await expect(effect.last()).toHaveText('BOOM!');
            const styled = await effect.last().evaluate(element => ({
                weight: Number(getComputedStyle(element).fontWeight),
                colour: getComputedStyle(element).color,
                prose: getComputedStyle(element.closest('.sb-conversation-message-text')).color,
            }));
            expect(styled.weight).toBeGreaterThanOrEqual(700);
            expect(styled.colour).not.toBe(styled.prose);
            // Conversation mode writes its own text-message prompt without Dialogue
            // Colors, so it never asks for tags; a tag that arrives is still styled.
            expect(JSON.stringify(app.provider.calls.at(-1).messages)).not.toContain(PROMPT_RULE);
            await expect.poll(async () => (await account.branch()).messages.at(-1)?.mes).toContain('The door went <sfx>BOOM!</sfx> and Nova jumped.');

            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: 'Nobody answered.' } }] };
            await reply('Open it.');
            await expect(page.locator('.sb-conversation-message-text').last()).toHaveText('Nobody answered.');
            const history = JSON.stringify(app.provider.calls.at(-1).messages.filter(message => message.role === 'assistant'));
            expect(history).toContain('The door went BOOM! and Nova jumped.');
            expect(history).not.toContain('<sfx');
        } finally {
            await account.context.close().catch(() => {});
        }
    });
}
