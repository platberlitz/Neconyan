/* global document, getComputedStyle */
import { expect } from '@playwright/test';
import { test } from './neconyan-conversation-durable-fixture.js';

// Quoted text inside a message-authored HTML card with a light background is painted in a dark
// ink, in Roleplay and in Conversation, with and without Dialogue Colors. Quotes on plain prose
// and on a dark card keep the colour the theme gave them.
test.skip(process.env.NECONYAN_CONVERSATION_TEST_DISPOSABLE !== '1', 'Requires an owned disposable server.');
test.setTimeout(240000);

const extension = '/scripts/extensions/third-party/sillytavern-character-colors/src';
// `NECONYAN_QUOTE_BEFORE=1` disables the quote-contrast module in-browser so baseline numbers
// and 'before' screenshots can be captured with the same test.
const before = process.env.NECONYAN_QUOTE_BEFORE === '1';
const screenshots = process.env.NECONYAN_QUOTE_SCREENSHOTS || '';
const MINIMUM = 4.5;

const ROLEPLAY_CARD = [
    'Nora reads. The ledger says "Plain prose quote keeps its theme colour."',
    '<div class="parch" style="background:#f3ecd8;color:#3b2a1a;padding:12px"><i>Source Fragment:</i> <q><i>"Khepri-anukh sa-meret, neb-tawy henqet-ef."</i></q> {DIALOGUE} <q>"Light card quote with <span class="dark-chip" style="background:#1d1a2b;color:#e8e2d0;padding:0 4px"><i>dark chip</i></span> inside."</q><div style="background:#1d1a2b;color:#e8e2d0;padding:8px;margin-top:6px"><q>"Nested dark box inside light card."</q></div></div>',
    '<div class="sheet" style="background:linear-gradient(135deg,#fff8e7,#e8dcc0);color:#3b2a1a;padding:12px"><div class="inner"><span>"A quote on a gradient wrapper."</span></div></div>',
    '<style>article { background: #f3ecd8; color: #3b2a1a; padding: 12px; margin-top: 8px; }</style><article><q>"Bare style element card quote."</q></article>',
    '<div class="sheen" style="background:linear-gradient(rgba(255,248,231,0.2),rgba(232,220,192,0.2));color:#e8e2d0;padding:12px;margin-top:8px"><q>"Translucent sheen on dark bubble."</q></div>',
    '<div class="ink" style="background:#1d1a2b;color:#e8e2d0;padding:12px;margin-top:8px"><q>"Dark card quote keeps its colour."</q></div>',
].join('\n');

const CONVERSATION_CARD = [
    'Nora reads. The ledger says "Plain prose quote keeps its theme colour."',
    '<div class="parch" style="background:#f3ecd8;color:#3b2a1a;padding:12px"><i>Source Fragment:</i> <q><i>"Khepri-anukh sa-meret, neb-tawy henqet-ef."</i></q></div>',
    '<div class="sheet" style="background:linear-gradient(135deg,#fff8e7,#e8dcc0);color:#3b2a1a;padding:12px"><div class="inner"><span>"A quote on a gradient wrapper."</span></div></div>',
    '<div class="ink" style="background:#1d1a2b;color:#e8e2d0;padding:12px"><q>"Dark card quote keeps its colour."</q></div>',
].join('\n');

const DIALOGUE = '<font color="#bde37a">"The steward offered grain and beer to the western threshold."</font> <font color="#8b1a1a">"Keep this."</font>';

/** Reads the colour each quote is painted in and the backdrop behind it. */
function readQuotes(rootSelector) {
    const root = document.querySelector(rootSelector);
    const channels = text => (String(text).match(/[\d.]+/g) || []).map(Number);
    const luminance = rgb => {
        const [r, g, b] = rgb.slice(0, 3).map(value => {
            const scaled = value / 255;
            return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (first, second) => {
        const a = luminance(first);
        const b = luminance(second);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const clear = colour => !colour || colour.endsWith(', 0)') || colour === 'transparent';
    const backdropOf = element => {
        let gradient = '';
        for (let node = element; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (!gradient && style.backgroundImage.includes('gradient')) gradient = style.backgroundImage;
            if (!clear(style.backgroundColor)) {
                const colour = channels(style.backgroundColor);
                return { colour, gradient, source: node.className || node.localName };
            }
        }
        return { colour: [255, 255, 255], gradient, source: 'page' };
    };
    return [...root.querySelectorAll('q')].filter(quote => !quote.parentElement.closest('q')).map(quote => {
        const style = getComputedStyle(quote);
        const backdrop = backdropOf(quote);
        const painted = channels(style.webkitTextFillColor);
        let against = backdrop.colour;
        if (backdrop.gradient) {
            const stops = backdrop.gradient.match(/rgba?\([^)]*\)/gi)?.map(channels) || [];
            if (stops.length > 0) {
                const mean = [0, 1, 2].map(index => stops.reduce((sum, stop) => sum + stop[index], 0) / stops.length);
                const alpha = stops.reduce((sum, stop) => sum + (stop[3] ?? 1), 0) / stops.length;
                const under = backdrop.colour;
                against = alpha >= 1
                    ? mean
                    : [0, 1, 2].map(index => mean[index] * alpha + (under[index] ?? 0) * (1 - alpha));
            }
        }
        const card = quote.closest('[data-nn-message-style]');
        const chip = quote.querySelector('.custom-dark-chip i');
        const chipStyle = chip ? getComputedStyle(chip) : null;
        return {
            text: quote.textContent.trim().slice(0, 48),
            painted: style.webkitTextFillColor,
            color: style.color,
            backgroundImage: style.backgroundImage,
            marked: quote.hasAttribute('data-nn-quote-ink'),
            cardMarked: !!card,
            backdrop: backdrop.colour,
            gradient: backdrop.gradient,
            contrast: Math.round(contrast(painted, against) * 100) / 100,
            chipPainted: chipStyle?.webkitTextFillColor ?? null,
            chipColor: chipStyle?.color ?? null,
            chipMarked: chip?.hasAttribute('data-nn-quote-ink') ?? false,
        };
    });
}

async function record(page, rootSelector, label) {
    const quotes = await page.evaluate(readQuotes, rootSelector);
    console.log(`QUOTE_CONTRAST ${label} ${JSON.stringify(quotes)}`);
    if (screenshots) {
        await page.screenshot({ path: `${screenshots}/quote-contrast-${before ? 'before' : 'after'}-${label}.png`, fullPage: false });
    }
    return quotes;
}

const byText = (quotes, part) => quotes.find(quote => quote.text.includes(part));

function expectRoleplayFixed(quotes) {
    const light = byText(quotes, 'Khepri-anukh');
    expect(light.cardMarked, 'the parchment card is marked as message-authored styling').toBe(true);
    expect(light.contrast, 'the quote on the parchment card reads').toBeGreaterThanOrEqual(MINIMUM);

    const gradient = byText(quotes, 'gradient wrapper');
    expect(gradient.contrast, 'the quote on a gradient wrapper reads').toBeGreaterThanOrEqual(MINIMUM);

    const bareStyle = byText(quotes, 'Bare style element');
    expect(bareStyle.marked, 'the quote inside a bare-element <style> light card is marked').toBe(true);
    expect(bareStyle.contrast, 'the quote inside a bare-element <style> light card reads').toBeGreaterThanOrEqual(MINIMUM);

    const chipQuote = byText(quotes, 'dark chip');
    expect(chipQuote.marked, 'the outer quote on a light card is marked').toBe(true);
    expect(chipQuote.chipMarked, 'a dark span inside a marked quote is left alone').toBe(false);
    expect(chipQuote.chipPainted, 'the dark span keeps its own light colour').toBe(chipQuote.chipColor);

    const nestedDark = byText(quotes, 'Nested dark box');
    expect(nestedDark.marked, 'a quote inside a nested dark box on a light card is left alone').toBe(false);
    expect(nestedDark.painted).toBe(nestedDark.color);

    const sheen = byText(quotes, 'Translucent sheen');
    expect(sheen.marked, 'a translucent light gradient over a dark bubble is left alone').toBe(false);
    expect(sheen.painted).toBe(sheen.color);

    const dialogue = byText(quotes, 'steward');
    if (dialogue) expect(dialogue.contrast, 'a Dialogue Colors quote on the parchment card reads').toBeGreaterThanOrEqual(MINIMUM);

    const keepThis = byText(quotes, 'Keep this');
    if (keepThis) {
        expect(keepThis.marked, 'an already-readable dark font inside a light card keeps its colour').toBe(false);
        expect(keepThis.painted).toBe('rgb(139, 26, 26)');
    }

    expect(byText(quotes, 'Dark card').painted, 'the quote on the dark card is not repainted').toBe(byText(quotes, 'Dark card').color);
    expect(byText(quotes, 'Plain prose').marked, 'a quote on plain prose is left alone').toBe(false);
}

for (const viewport of [
    { label: 'phone', phone: true, width: 393, height: 852 },
    { label: 'desktop', phone: false, width: 1280, height: 900 },
]) {
    for (const engine of ['core', 'dialogue-colors']) {
        test.describe(`Quote contrast with ${engine} at ${viewport.width}px`, () => {
            test('darkens quotes on light HTML cards and leaves the others alone', async ({ app }) => {
                const errors = [];
                const account = await app.account({
                    phone: viewport.phone,
                    activeConnection: true,
                    configureSettings(saved) {
                        saved.power_user.reply_generation_location = 'browser';
                        saved.oai_settings = { ...saved.oai_settings, stream_openai: false };
                    },
                });
                if (before) {
                    await account.context.route(url => url.pathname.endsWith('/scripts/neconyan-quote-contrast.js'), route => route.fulfill({ contentType: 'text/javascript', body: 'export {};' }));
                }
                const page = await account.open({ workspace: false });
                page.on('pageerror', error => errors.push(error.message));
                await page.setViewportSize({ width: viewport.width, height: viewport.height });
                await page.evaluate(async () => {
                    const core = await import('/script.js');
                    await core.getCharacters();
                    await core.selectCharacterById(core.characters.findIndex(c => c.avatar && !c.chat_id), { switchMenu: false });
                });
                if (engine === 'dialogue-colors') {
                    await page.evaluate(async extensionPath => {
                        const state = await import(`${extensionPath}/state.js`);
                        const main = await import(`${extensionPath}/main.js`);
                        const storage = await import(`${extensionPath}/storage.js`);
                        await state.runtimeState.ready;
                        Object.assign(state.settings, { enabled: true, coloringEngine: 'llm', autoScanNewMessages: true, disableToasts: true });
                        main.syncAutomaticRuntime();
                        state.characterColors.nora = {
                            key: 'nora',
                            name: 'Nora',
                            color: '#bde37a',
                            baseColor: '#bde37a',
                            locked: true,
                            gradient: {
                                type: 'linear',
                                angle: 90,
                                stops: [
                                    { color: '#fff8e7', baseColor: '#fff8e7', position: 0 },
                                    { color: '#bde37a', baseColor: '#bde37a', position: 100 },
                                ],
                            },
                        };
                        storage.saveData();
                    }, extension);
                }
                const dialogue = engine === 'dialogue-colors' ? DIALOGUE : '';
                const reply = ROLEPLAY_CARD.replace('{DIALOGUE}', dialogue) + (engine === 'dialogue-colors' ? '\n[COLORS:Nora=#bde37a]' : '');
                app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply } }] };
                await page.evaluate(() => (async () => (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true }))());
                await expect(page.locator('#chat .mes[mesid] .custom-parch')).toHaveCount(1, { timeout: 30000 });
                const quoteCount = engine === 'dialogue-colors' ? 10 : 8;
                await expect.poll(() => page.evaluate(expected => {
                    const text = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text');
                    if (!text) return false;
                    return [...text.querySelectorAll('q')].filter(q => !q.parentElement.closest('q')).length === expected;
                }, quoteCount), { timeout: 30000 }).toBe(true);

                if (!before) {
                    await expect.poll(() => page.evaluate(isDialogueColors => {
                        const text = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text');
                        const parchMarked = !!text?.querySelector('.custom-parch q[data-nn-quote-ink]');
                        const bareMarked = !!text?.querySelector('article q[data-nn-quote-ink]');
                        if (!parchMarked || !bareMarked) return false;
                        if (!isDialogueColors) return true;
                        return !!text.querySelector('.custom-parch .dc-gradient-text q[data-nn-quote-ink], .custom-parch q .dc-gradient-text[data-nn-quote-ink]');
                    }, engine === 'dialogue-colors'), { timeout: 30000 }).toBe(true);
                }

                const label = `${engine}-${viewport.label}`;
                const quotes = await record(page, '#chat .mes[mesid]:last-of-type .mes_text', label);
                expect(quotes.length, 'every quoted line became a quote').toBe(quoteCount);
                const coloured = await page.evaluate(() => document.querySelectorAll('#chat .mes[mesid] [data-dc-speaker-name]').length);
                if (engine === 'dialogue-colors') {
                    expect(coloured, 'Dialogue Colors painted the reply').toBeGreaterThan(0);
                    const gradientApplied = await page.evaluate(() => document.querySelectorAll('#chat .mes[mesid]:last-of-type .custom-parch .dc-gradient-text').length);
                    expect(gradientApplied, 'Dialogue Colors applied a gradient inside the light card').toBeGreaterThan(0);
                    if (!before) {
                        const steward = byText(quotes, 'steward');
                        expect(steward.marked, 'the quote inside Dialogue Colors gradient wrapper is marked').toBe(true);
                        expect(steward.painted, 'Dialogue Colors gives way to the ink').toBe(byText(quotes, 'Khepri-anukh').painted);
                    }
                } else {
                    expect(coloured, 'Dialogue Colors stays off').toBe(0);
                }
                if (!before) {
                    expectRoleplayFixed(quotes);

                    if (engine === 'dialogue-colors') {
                        // Also verify a `.dc-gradient-text` span nested inside `<q>` (as produced by
                        // the DOM Dialogue Colors engine) clears its text-clipped gradient while
                        // leaving a nested dark chip untouched.
                        await page.evaluate(async extensionPath => {
                            const [{ applyGradientText }, state] = await Promise.all([
                                import(`${extensionPath}/gradient-rendering.js`),
                                import(`${extensionPath}/state.js`),
                            ]);
                            const parch = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text .custom-parch');
                            const quote = document.createElement('q');
                            const span = document.createElement('span');
                            span.className = 'dc-dom-gradient';
                            span.append('"Gradient inside quote ');
                            const chip = document.createElement('span');
                            chip.className = 'dc-dom-dark-chip';
                            chip.setAttribute('data-nn-message-style', '');
                            chip.setAttribute('style', 'background:#1d1a2b;color:#e8e2d0;padding:0 4px');
                            chip.textContent = 'dark chip';
                            span.append(chip, '."');
                            quote.append(span);
                            parch.append(quote);
                            applyGradientText(span, state.characterColors.nora, { target: 'chat' });
                        }, extension);
                        await expect.poll(() => page.evaluate(() => {
                            const span = document.querySelector('#chat .mes[mesid]:last-of-type .custom-parch .dc-dom-gradient');
                            if (!span || !span.hasAttribute('data-nn-quote-ink')) return null;
                            const chip = span.querySelector('.dc-dom-dark-chip');
                            return {
                                marked: span.hasAttribute('data-nn-quote-ink'),
                                backgroundImage: getComputedStyle(span).backgroundImage,
                                fill: getComputedStyle(span).webkitTextFillColor,
                                chipMarked: chip?.hasAttribute('data-nn-quote-ink') ?? true,
                                chipFill: chip ? getComputedStyle(chip).webkitTextFillColor : null,
                            };
                        }), { timeout: 10000 }).toEqual({
                            marked: true,
                            backgroundImage: 'none',
                            fill: 'rgb(59, 42, 26)',
                            chipMarked: false,
                            chipFill: 'rgb(232, 226, 208)',
                        });
                    }

                    // Streaming / dynamic DOM updates inside an existing message pick up new light-card quotes.
                    await page.evaluate(() => {
                        const text = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text');
                        const streamed = document.createElement('div');
                        streamed.setAttribute('data-nn-message-style', '');
                        streamed.setAttribute('style', 'background:#f3ecd8;color:#3b2a1a;padding:8px');
                        const q = document.createElement('q');
                        q.textContent = '"Streamed quote chunk."';
                        streamed.append(q);
                        text.append(streamed);
                    });
                    await expect.poll(() => page.evaluate(() => {
                        const quotesList = [...document.querySelectorAll('#chat .mes[mesid]:last-of-type .mes_text q')];
                        const streamed = quotesList.find(q => q.textContent.includes('Streamed quote chunk'));
                        return !!streamed && streamed.hasAttribute('data-nn-quote-ink');
                    }), { timeout: 10000 }).toBe(true);

                    // A re-render or an edit that rebuilds the text is picked up without a reload.
                    await page.evaluate(() => {
                        const text = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text');
                        for (const element of text.querySelectorAll('[data-nn-quote-ink]')) element.removeAttribute('data-nn-quote-ink');
                        text.querySelector('.custom-parch').insertAdjacentHTML('afterbegin', '<!-- redraw -->');
                    });
                    await expect.poll(() => page.evaluate(() => document.querySelector('#chat .mes[mesid]:last-of-type .custom-parch q')?.hasAttribute('data-nn-quote-ink')), { timeout: 10000 }).toBe(true);
                }
                expect(errors, 'no page errors').toEqual([]);
            });
        });
    }
}

if (!before) {
    test.describe('Quote contrast in Conversation', () => {
        for (const viewport of [
            { label: 'phone', phone: true, width: 393, height: 852 },
            { label: 'desktop', phone: false, width: 1280, height: 900 },
        ]) {
            test(`darkens quotes on light HTML cards at ${viewport.width}px`, async ({ app }) => {
                const errors = [];
                const account = await app.account({ phone: viewport.phone });
                // Conversation strips inline styles and style sheets from replies, so there a card
                // takes its background from a stylesheet class instead. Styling `q` in a pale theme
                // colour ensures this test fails without the quote-contrast fix and passes with it.
                await account.context.addInitScript(() => {
                    document.addEventListener('DOMContentLoaded', () => {
                        const sheet = document.createElement('style');
                        sheet.textContent = [
                            '.sb-conversation-message-text q { color: #e5894b; }',
                            '.sb-conversation-message-text .custom-parch { background: #f3ecd8; color: #3b2a1a; padding: 12px; }',
                            '.sb-conversation-message-text .custom-sheet { background: linear-gradient(135deg, #fff8e7, #e8dcc0); color: #3b2a1a; padding: 12px; }',
                            '.sb-conversation-message-text .custom-ink { background: #1d1a2b; color: #e8e2d0; padding: 12px; }',
                        ].join('\n');
                        document.head.append(sheet);
                    });
                });
                const saved = await account.post('/api/neconyan-conversation/store/get');
                await account.post('/api/neconyan-conversation/thread/save', {
                    avatar: account.avatar,
                    personaId: account.personaId,
                    version: saved.version,
                    messages: [{
                        id: 'quote-contrast-0',
                        role: 'assistant',
                        name: 'Assistant',
                        mes: CONVERSATION_CARD,
                        timestamp: 1700000000000,
                    }],
                });
                const page = await account.open();
                page.on('pageerror', error => errors.push(error.message));
                await page.setViewportSize({ width: viewport.width, height: viewport.height });
                const messageSelector = '.sb-conversation-message-text:has(.custom-parch)';
                await expect(page.locator(`${messageSelector} .custom-parch`)).toHaveCount(1, { timeout: 30000 });
                await expect.poll(() => page.evaluate(sel => {
                    const root = document.querySelector(sel);
                    return root ? [...root.querySelectorAll('q')].filter(q => !q.parentElement.closest('q')).length : 0;
                }, messageSelector), { timeout: 30000 }).toBe(4);
                await expect.poll(() => page.evaluate(sel => !!document.querySelector(`${sel} .custom-parch q[data-nn-quote-ink]`), messageSelector), { timeout: 10000 }).toBe(true);

                const quotes = await record(page, messageSelector, `conversation-${viewport.label}`);
                const light = byText(quotes, 'Khepri-anukh');
                expect(light.marked, 'the pale quote on the parchment card is marked in Conversation').toBe(true);
                expect(light.contrast, 'the quote on the parchment card reads in Conversation').toBeGreaterThanOrEqual(MINIMUM);
                const gradient = byText(quotes, 'gradient wrapper');
                expect(gradient.marked).toBe(true);
                expect(gradient.contrast).toBeGreaterThanOrEqual(MINIMUM);
                expect(byText(quotes, 'Dark card').marked).toBe(false);
                expect(byText(quotes, 'Dark card').painted).toBe('rgb(229, 137, 75)');
                expect(byText(quotes, 'Plain prose').marked).toBe(false);
                expect(errors, 'no page errors').toEqual([]);
            });
        }
    });

    test.describe('Quote contrast on a light theme', () => {
        test('darkens quotes on light cards without misclassifying host blockquotes', async ({ app }) => {
            const errors = [];
            const account = await app.account({
                phone: false,
                activeConnection: true,
                configureSettings(saved) {
                    saved.power_user.reply_generation_location = 'browser';
                    saved.oai_settings = { ...saved.oai_settings, stream_openai: false };
                },
            });
            const page = await account.open({ workspace: false });
            page.on('pageerror', error => errors.push(error.message));
            await page.setViewportSize({ width: 1280, height: 900 });
            await page.evaluate(async () => {
                const core = await import('/script.js');
                await core.getCharacters();
                await core.selectCharacterById(core.characters.findIndex(c => c.avatar && !c.chat_id), { switchMenu: false });
                document.documentElement.style.setProperty('--SmartThemeQuoteColor', '#e5894b');
                const lightTheme = document.createElement('style');
                lightTheme.textContent = '#chat .mes > .mes_block { background: #f7f4ee !important; color: #241f1a !important; }';
                document.head.append(lightTheme);
            });

            const reply = [
                '<style>p { color: #3b2a1a; }</style>',
                '<blockquote><q>"Host blockquote on light theme."</q></blockquote>',
                '<div class="parch" style="background:#f3ecd8;color:#3b2a1a;padding:12px"><q>"Light card on light theme."</q></div>',
            ].join('\n');
            app.provider.mode.reply = { choices: [{ message: { role: 'assistant', content: reply } }] };
            await page.evaluate(() => (async () => (await import('/script.js')).Generate('normal', { skipNativeRoleplay: true }))());
            await expect(page.locator('#chat .mes[mesid] .custom-parch')).toHaveCount(1, { timeout: 30000 });
            await expect.poll(() => page.evaluate(() => {
                const text = document.querySelector('#chat .mes[mesid]:last-of-type .mes_text');
                return !!text?.querySelector('.custom-parch q[data-nn-quote-ink]');
            }), { timeout: 15000 }).toBe(true);

            const quotes = await record(page, '#chat .mes[mesid]:last-of-type .mes_text', 'light-theme-desktop');
            const cardQuote = byText(quotes, 'Light card on light theme');
            expect(cardQuote.marked).toBe(true);
            expect(cardQuote.contrast).toBeGreaterThanOrEqual(MINIMUM);

            const blockquoteQuote = byText(quotes, 'Host blockquote on light theme');
            expect(blockquoteQuote.marked, 'host blockquote is not misclassified as message-authored styling').toBe(false);
            expect(errors, 'no page errors').toEqual([]);
        });
    });
}
