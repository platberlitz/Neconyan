/* global document, window */
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';

const APP_URL = process.env.NECONYAN_TEST_BASE_URL || '/';

// The message below sets a history setting, which the app records as the account's own
// choice. Kept in memory, it cannot reach the preview account that later tests read.
test.beforeEach(async ({ page }) => { await isolateSettingsSaves(page); });

async function dismissOnboardingIfPresent(page) {
    const onboardingDialog = page.locator('dialog[open]:has(.onboarding)').first();

    if (await onboardingDialog.isVisible().catch(() => false)) {
        await onboardingDialog.locator('.popup-input').fill('Screenshot Tester');
        await onboardingDialog.locator('.popup-button-ok').click();
        await onboardingDialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    }
}

async function installScreenshotMessage(page, messageText) {
    await page.evaluate(async (text) => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.chat_truncation = 50;
        const { hideWelcomeHome } = await import('/scripts/welcome-screen.js');
        hideWelcomeHome();
        const context = window.SillyTavern.getContext();
        const chatElement = document.querySelector('#chat');
        if (!chatElement) {
            throw new Error('Chat element not found');
        }

        context.chat.length = 0;
        chatElement.replaceChildren();

        const makeMessage = (name, isUser, mes) => ({
            name,
            is_user: isUser,
            is_system: false,
            send_date: new Date().toISOString(),
            mes,
            extra: {},
        });
        const messages = [
            makeMessage('Screenshot Tester', true, text),
            makeMessage('Screenshot Assistant', false, 'range companion message'),
        ];

        for (const message of messages) {
            context.chat.push(message);
            context.addOneMessage(message, { scroll: false });
        }

        const messageTextElement = document.querySelector('#chat .mes[mesid="0"] .mes_text');
        if (!messageTextElement) {
            throw new Error('Screenshot message text not found');
        }

        messageTextElement.style.color = 'oklch(70% 0.2 140)';
        const messageElement = messageTextElement.closest('.mes');
        const messageBlock = messageTextElement.closest('.mes_block');
        if (!messageElement || !messageBlock) {
            throw new Error('Screenshot message layout not found');
        }

        messageElement.classList.add('message-screenshot-grid-probe', 'reasoning');
        messageBlock.style.setProperty('background-color', 'color(srgb 0.156863 0.164706 0.196078)', 'important');

        const reasoningDetails = document.createElement('details');
        reasoningDetails.className = 'mes_reasoning_details';
        reasoningDetails.open = true;
        const reasoningSummary = document.createElement('summary');
        reasoningSummary.className = 'mes_reasoning_summary flex-container';
        const reasoningHeaderBlock = document.createElement('div');
        reasoningHeaderBlock.className = 'mes_reasoning_header_block flex-container';
        const reasoningHeader = document.createElement('div');
        reasoningHeader.className = 'mes_reasoning_header flex-container';
        reasoningHeader.style.backgroundColor = 'rgb(0 255 255)';
        const reasoningTitle = document.createElement('span');
        reasoningTitle.className = 'mes_reasoning_header_title';
        reasoningTitle.style.color = 'rgb(255 128 0)';
        reasoningTitle.textContent = 'Thought for 3 minutes';
        const reasoningArrow = document.createElement('div');
        reasoningArrow.className = 'mes_reasoning_arrow fa-solid fa-chevron-up';
        reasoningArrow.style.color = 'rgb(255 0 128)';
        reasoningHeader.append(reasoningTitle, reasoningArrow);
        reasoningHeaderBlock.appendChild(reasoningHeader);
        reasoningSummary.appendChild(reasoningHeaderBlock);
        const reasoningText = document.createElement('div');
        reasoningText.className = 'mes_reasoning';
        reasoningText.textContent = 'Reasoning width probe.';
        reasoningDetails.append(reasoningSummary, reasoningText);
        messageBlock.prepend(reasoningDetails);

        const reflowStyle = document.createElement('style');
        reflowStyle.textContent = `
            .message-screenshot-grid-probe {
                contain: content !important;
                display: grid !important;
                grid-template-columns: 100px minmax(0, 1fr) !important;
                grid-template-rows: auto;
            }
            .message-screenshot-grid-probe > .mesAvatarWrapper { grid-area: 1 / 1 !important; }
            .message-screenshot-grid-probe > .mes_block { grid-area: 1 / 2 !important; }
            .message-screenshot-reflow-probe::first-line { font-size: 4px; }
            .message-screenshot-card-width-probe::first-line { font-size: 4px; }
        `;
        document.head.appendChild(reflowStyle);

        const overlapProbe = document.createElement('div');
        overlapProbe.style.cssText = 'width:270px;font:500 14px/24px sans-serif;';

        const quoteLine = document.createElement('p');
        quoteLine.style.margin = '0';
        const gradientQuote = document.createElement('q');
        gradientQuote.style.backgroundImage = 'linear-gradient(90deg, color(display-p3 1 0 0), color(display-p3 0 0 1))';
        gradientQuote.style.backgroundRepeat = 'no-repeat';
        gradientQuote.style.backgroundSize = '100% 100%';
        gradientQuote.style.webkitBackgroundClip = 'text';
        gradientQuote.style.backgroundClip = 'text';
        gradientQuote.style.webkitTextFillColor = 'transparent';
        // An inherited opaque text shadow would cover the gradient being measured.
        gradientQuote.style.textShadow = 'none';
        gradientQuote.textContent = 'This quote should just fit the source line.';
        quoteLine.appendChild(gradientQuote);

        const followingLine = document.createElement('p');
        followingLine.style.cssText = 'margin:0;color:rgb(255 255 0);';
        followingLine.textContent = 'Following narrow line.';
        overlapProbe.append(quoteLine, followingLine);

        const reflowProbe = document.createElement('div');
        reflowProbe.style.cssText = 'width:485px;font:500 24px/24px Figtree,sans-serif;';
        const reflowLine = document.createElement('p');
        reflowLine.style.margin = '0';
        reflowLine.className = 'message-screenshot-reflow-probe';
        const gradientReflowText = document.createElement('span');
        gradientReflowText.style.cssText = gradientQuote.style.cssText;
        gradientReflowText.textContent = 'He fixed my glasses. His hand is warm. Why is his hand warm. Walls. Drainage. Load-bearing things.';
        reflowLine.appendChild(gradientReflowText);

        const reflowMarker = document.createElement('p');
        reflowMarker.style.cssText = followingLine.style.cssText;
        reflowMarker.textContent = 'Following reflow line.';
        reflowProbe.append(reflowLine, reflowMarker);
        for (let index = 0; index < 6; index++) {
            const extraReflowLine = document.createElement('p');
            extraReflowLine.className = 'message-screenshot-reflow-probe';
            extraReflowLine.style.margin = '0';
            extraReflowLine.textContent = 'This source line fits narrowly but must wrap after foreign-object font reflow.';
            reflowProbe.appendChild(extraReflowLine);
        }
        messageTextElement.append(overlapProbe, reflowProbe);

        const companionLedger = document.createElement('div');
        companionLedger.className = 'ica--companion-ledger';
        companionLedger.style.cssText = 'width:520px;max-width:100%;';
        companionLedger.innerHTML = `
            <details class="ica--companion-card ica--companion-card--done" open>
                <summary class="ica--companion-summary">
                    <span class="ica--companion-title"><i class="fa-solid fa-user-astronaut"></i><span class="message-screenshot-card-width-probe" style="background:rgb(0 180 140)">World Details</span></span>
                    <span class="ica--companion-summary-spacer"></span>
                    <span class="ica--companion-meta message-screenshot-card-width-probe" style="background:rgb(180 80 180);opacity:1">companion-profile-label</span>
                    <span class="ica--companion-status">Ready</span>
                    <span class="ica--companion-actions">
                        ${['fa-rotate-right', 'fa-pen-to-square', 'fa-copy', 'fa-trash'].map(icon => `<button class="ica--companion-action"><i class="fa-solid ${icon}"></i></button>`).join('')}
                    </span>
                </summary>
                <div class="ica--companion-body">Companion content must remain visible.</div>
            </details>
        `;
        messageBlock.appendChild(companionLedger);

        const captureEndMarker = document.createElement('div');
        captureEndMarker.style.cssText = 'width:200px;height:12px;background:rgb(255 0 255);';
        messageBlock.appendChild(captureEndMarker);

        const assistantTextElement = document.querySelector('#chat .mes[mesid="1"] .mes_text');
        if (assistantTextElement) {
            assistantTextElement.style.color = 'lab(60% 20 -30)';
        }

        await new Promise(resolve => window.requestAnimationFrame(resolve));
        messageElement.style.gridTemplateRows = window.getComputedStyle(messageElement).gridTemplateRows;
    }, messageText);
}

const PROGRESS_TOAST = '#toast-container .neconyan-natural-choice-toast';

async function openPlainChat(page, count) {
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
    await dismissOnboardingIfPresent(page);
    await page.evaluate(async (total) => {
        const { hideWelcomeHome } = await import('/scripts/welcome-screen.js');
        hideWelcomeHome();
        const context = window.SillyTavern.getContext();
        context.chat.length = 0;
        document.querySelector('#chat').replaceChildren();
        for (let index = 0; index < total; index++) {
            const message = {
                name: index % 2 ? 'Miso' : 'Screenshot Tester',
                is_user: index % 2 === 0,
                is_system: false,
                send_date: new Date().toISOString(),
                mes: `Message ${index}. ${'The cat watches the rain and says nothing useful. '.repeat(12)}`,
                extra: {},
            };
            context.chat.push(message);
            context.addOneMessage(message, { scroll: false });
        }
    }, count);
}

async function openScreenshotPopup(page) {
    await page.locator('#chat .mes').first().locator('.mes_screenshot').dispatchEvent('click');
    await expect(page.locator('.message_screenshot_popup')).toBeVisible();
}

async function confirmScreenshot(page, startId, endId, split = false) {
    await openScreenshotPopup(page);
    await page.locator('#message_screenshot_start_id').fill(String(startId));
    await page.locator('#message_screenshot_end_id').fill(String(endId));
    // The box remembers its last state, so an interrupted run must not decide this one.
    await page.locator('#message_screenshot_split').setChecked(split);
    await page.locator('.message_screenshot_popup .popup-button-ok').click();
}

async function recordProgressStages(page) {
    await page.evaluate(() => {
        window.screenshotStages = [];
        new window.MutationObserver(() => {
            const text = document.querySelector('#toast-container .neconyan-natural-choice-label')?.textContent;
            if (text && window.screenshotStages.at(-1) !== text) {
                window.screenshotStages.push(text);
            }
        }).observe(document.body, { childList: true, characterData: true, subtree: true });
    });
}

async function readScreenshotPixelStats(page, download) {
    const downloadPath = await download.path();
    const imageData = await readFile(downloadPath);

    return await page.evaluate(async (source) => {
        const image = new window.Image();
        image.src = source;
        await image.decode();

        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);

        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let darkPixels = 0;
        let endMarkerPixels = 0;
        let endMarkerWidth = 0;
        let markerPixels = 0;
        // A line covers the one above when that line's colour appears level with or below its own pixels in the same column.
        // Sharing a row is fine: a descender can reach the height of the next line's tall letters without touching them.
        const markerColumns = new Uint8Array(canvas.width);
        const overlappingColumns = new Set();
        let lastMarkerRow = -1;
        let reasoningLeft = canvas.width;
        let reasoningRight = -1;
        let reasoningIconPixels = 0;
        let reasoningTitleBottom = -1;
        let reasoningTitleTop = canvas.height;
        let redPixels = 0;
        let bluePixels = 0;
        let companionMetaWidth = 0;
        let companionTitleWidth = 0;

        for (let y = 0; y < canvas.height; y++) {
            let hasMarker = false;
            if (lastMarkerRow >= 0 && y - lastMarkerRow > 4) {
                markerColumns.fill(0);
                lastMarkerRow = -1;
            }
            let hasReasoningHeader = false;
            let hasReasoningTitle = false;
            let markerRun = 0;
            let companionMetaRun = 0;
            let companionTitleRun = 0;
            for (let x = 0; x < canvas.width; x++) {
                const index = (y * canvas.width + x) * 4;
                const red = pixels[index];
                const green = pixels[index + 1];
                const blue = pixels[index + 2];
                const alpha = pixels[index + 3];
                if (alpha > 200 && red >= 25 && red <= 60 && green >= 25 && green <= 65 && blue >= 30 && blue <= 75) {
                    darkPixels++;
                }
                if (alpha > 200 && red > 170 && red > green * 1.4 && red > blue * 1.4) {
                    redPixels++;
                    if (markerColumns[x]) overlappingColumns.add(x);
                }
                if (alpha > 200 && blue > 120 && blue > red * 1.4 && blue > green * 1.4) {
                    bluePixels++;
                    if (markerColumns[x]) overlappingColumns.add(x);
                }
                if (alpha > 200 && red > 180 && green > 180 && blue < 100) {
                    markerPixels++;
                    markerColumns[x] = 1;
                    hasMarker = true;
                }
                if (alpha > 200 && red > 220 && green < 30 && blue > 220) {
                    endMarkerPixels++;
                    markerRun++;
                    endMarkerWidth = Math.max(endMarkerWidth, markerRun);
                } else {
                    markerRun = 0;
                }
                if (alpha > 200 && red < 30 && green > 220 && blue > 220) {
                    hasReasoningHeader = true;
                    reasoningLeft = Math.min(reasoningLeft, x);
                    reasoningRight = Math.max(reasoningRight, x);
                }
                if (alpha > 200 && red > 220 && green >= 70 && green <= 180 && blue < 40) {
                    hasReasoningTitle = true;
                }
                if (alpha > 200 && red > 220 && green < 40 && blue >= 80 && blue <= 190) {
                    reasoningIconPixels++;
                }
                if (alpha > 200 && red < 20 && green >= 160 && green <= 200 && blue >= 120 && blue <= 160) {
                    companionTitleRun++;
                    companionTitleWidth = Math.max(companionTitleWidth, companionTitleRun);
                } else {
                    companionTitleRun = 0;
                }
                if (alpha > 200 && red >= 160 && red <= 200 && green >= 60 && green <= 100 && blue >= 160 && blue <= 200) {
                    companionMetaRun++;
                    companionMetaWidth = Math.max(companionMetaWidth, companionMetaRun);
                } else {
                    companionMetaRun = 0;
                }
            }
            // Measure the title inside its cyan header, not orange cat artwork elsewhere.
            if (hasReasoningHeader && hasReasoningTitle) {
                reasoningTitleTop = Math.min(reasoningTitleTop, y);
                reasoningTitleBottom = Math.max(reasoningTitleBottom, y);
            }
            if (hasMarker) lastMarkerRow = y;
        }

        const reasoningWidth = reasoningRight >= reasoningLeft ? reasoningRight - reasoningLeft + 1 : 0;
        const reasoningTitleHeight = reasoningTitleBottom >= reasoningTitleTop ? reasoningTitleBottom - reasoningTitleTop + 1 : 0;
        return { bluePixels, companionMetaWidth, companionTitleWidth, darkPixels, endMarkerPixels, endMarkerWidth, markerPixels, overlappingColumns: overlappingColumns.size, reasoningIconPixels, reasoningTitleHeight, reasoningWidth, redPixels, totalPixels: canvas.width * canvas.height, width: canvas.width };
    }, `data:image/png;base64,${imageData.toString('base64')}`);
}

async function readScreenshotDimensions(download) {
    const bytes = await readFile(await download.path());
    return {
        width: bytes.readUInt32BE(16),
        height: bytes.readUInt32BE(20),
    };
}

async function completeScreenshotExport(page, startId, endId) {
    await page.locator('#message_screenshot_start_id').fill(String(startId));
    await page.locator('#message_screenshot_end_id').fill(String(endId));

    await page.locator('#message_screenshot_split').setChecked(false);
    const downloadPromise = page.waitForEvent('download', { timeout: 45000 });
    await page.locator('.message_screenshot_popup .popup-button-ok').dispatchEvent('click');
    return await downloadPromise;
}

async function exportScreenshotFromMessage(page, messageIndex, startId, endId) {
    await page.locator('#chat .mes').nth(messageIndex).locator('.mes_screenshot').dispatchEvent('click');
    return await completeScreenshotExport(page, startId, endId);
}

async function exportScreenshotFromWand(page, startId, endId) {
    await page.locator('#wand_message_screenshot').waitFor({ state: 'attached' });
    await page.locator('#wand_message_screenshot').dispatchEvent('click');
    return await completeScreenshotExport(page, startId, endId);
}

async function installHangingCloneImage(page) {
    await page.route('**/screenshot-hang.png', () => new Promise(() => {}));
    await page.locator('#chat .mes[mesid="0"] .mes_text').evaluate(element => {
        const style = document.createElement('style');
        style.textContent = '.message-screenshot-hanging-image::before { content: url("/screenshot-hang.png"); }';
        document.head.appendChild(style);
        element.classList.add('message-screenshot-hanging-image');
    });
}

test.describe('desktop message screenshots', () => {
    test.setTimeout(120000);

    test('exports message and wand screenshots with modern colors', async ({ page }, info) => {
        const screenshotErrors = [];
        page.on('console', message => {
            if (message.type() === 'error' && /screenshot|html2canvas|unsupported color/i.test(message.text())) {
                screenshotErrors.push(message.text());
            }
        });

        await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await dismissOnboardingIfPresent(page);
        await installScreenshotMessage(page, 'single screenshot oklch regression');
        await page.locator('#chat .mes[mesid="0"]').screenshot({ path: info.outputPath('source-message.png') });
        await page.evaluate(() => {
            const imageSource = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src');
            if (!imageSource?.get || !imageSource.set) {
                throw new Error('Image source descriptor unavailable');
            }

            window.messageScreenshotSvgDataCount = 0;
            Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
                configurable: true,
                get: imageSource.get,
                set(value) {
                    if (/^data:image\/svg\+xml.*;base64,/.test(String(value))) {
                        window.messageScreenshotSvgDataCount++;
                    }
                    imageSource.set.call(this, value);
                },
            });
        });

        const singleDownload = await exportScreenshotFromMessage(page, 0, 0, 0);
        await singleDownload.saveAs(info.outputPath('exported-message.png'));
        expect(singleDownload.suggestedFilename()).toContain('message-0.png');
        const { bluePixels, companionMetaWidth, companionTitleWidth, darkPixels, endMarkerPixels, endMarkerWidth, markerPixels, overlappingColumns, reasoningIconPixels, reasoningTitleHeight, reasoningWidth, redPixels, totalPixels, width } = await readScreenshotPixelStats(page, singleDownload);
        expect(darkPixels).toBeGreaterThan(totalPixels * 0.2);
        expect(redPixels).toBeGreaterThan(10);
        expect(bluePixels).toBeGreaterThan(10);
        expect(endMarkerPixels).toBeGreaterThan(1000);
        expect(endMarkerWidth).toBeGreaterThan(width * 0.15);
        expect(markerPixels).toBeGreaterThan(10);
        expect(overlappingColumns).toBe(0);
        expect(reasoningIconPixels).toBeGreaterThan(0);
        expect(reasoningTitleHeight).toBeGreaterThan(0);
        expect(reasoningTitleHeight).toBeLessThan(20);
        expect(reasoningWidth).toBeGreaterThan(width * 0.3);
        expect(companionTitleWidth).toBeGreaterThan(width * 0.06);
        expect(companionMetaWidth).toBeGreaterThan(width * 0.08);
        expect(redPixels).toBeLessThan(totalPixels * 0.01);
        expect(bluePixels).toBeLessThan(totalPixels * 0.01);
        expect(await page.evaluate(() => window.messageScreenshotSvgDataCount)).toBeGreaterThan(0);

        const rangeDownload = await exportScreenshotFromMessage(page, 0, 0, 1);
        expect(rangeDownload.suggestedFilename()).toContain('messages-0-1.png');

        const wandDownload = await exportScreenshotFromWand(page, 1, 1);
        expect(wandDownload.suggestedFilename()).toContain('message-1.png');

        expect(screenshotErrors).toEqual([]);
    });

    test('bounds long desktop captures by area and canvas side', async ({ browserName, page }) => {
        // This limit covers Chromium's larger desktop canvas; WebKit's mobile cap is tested below.
        // eslint-disable-next-line playwright/no-skipped-test
        test.skip(browserName !== 'chromium', 'Windows desktop coverage uses Chromium');
        await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await dismissOnboardingIfPresent(page);
        await installScreenshotMessage(page, 'desktop screenshot canvas side regression');
        await page.locator('#chat .mes[mesid="0"] .mes_text').evaluate(element => {
            const spacer = document.createElement('div');
            spacer.style.height = '70000px';
            element.appendChild(spacer);
        });

        const download = await exportScreenshotFromMessage(page, 0, 0, 0);
        const { width, height } = await readScreenshotDimensions(download);

        expect(width * height).toBeLessThanOrEqual(16_100_000);
        expect(height).toBeLessThanOrEqual(32_767);
        expect(height).toBeGreaterThan(20_000);
    });

    test('completes capture when a cloned image never finishes loading', async ({ page }) => {
        await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await dismissOnboardingIfPresent(page);
        await installScreenshotMessage(page, 'hanging desktop clone image regression');
        await installHangingCloneImage(page);

        const download = await exportScreenshotFromMessage(page, 0, 0, 0);
        expect(download.suggestedFilename()).toContain('message-0.png');
    });
});

test.describe('screenshot progress and splitting', () => {
    test.setTimeout(120000);

    test.beforeEach(({ browserName }) => {
        // These cover the shared capture flow; the mobile profiles below cover both engines.
        // eslint-disable-next-line playwright/no-skipped-test
        test.skip(browserName !== 'chromium', 'Desktop coverage uses Chromium');
    });

    test('shows progress outside the image and closes it when done', async ({ page }) => {
        await openPlainChat(page, 2);
        await recordProgressStages(page);
        const download = page.waitForEvent('download', { timeout: 60000 });
        await confirmScreenshot(page, 0, 1);

        await expect(page.locator(PROGRESS_TOAST)).toContainText('Creating screenshot');
        await expect(page.locator(PROGRESS_TOAST).getByRole('button', { name: 'Cancel' })).toBeVisible();
        expect((await download).suggestedFilename()).toMatch(/messages-0-1\.png$/);
        await expect(page.locator('.toast-success').filter({ hasText: 'Screenshot ready' })).toBeVisible();
        await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0);
        expect(await page.evaluate(() => window.screenshotStages)).toEqual(['Preparing messages...', 'Loading images...', 'Drawing the image...', 'Saving...']);
    });

    test('cancels a stalled capture at once and allows another', async ({ page }) => {
        await openPlainChat(page, 2);
        const downloads = [];
        page.on('download', download => downloads.push(download));
        await page.evaluate(() => {
            const imageSource = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src');
            window.originalImageConstructor = window.Image;
            window.originalEncodeURIComponent = window.encodeURIComponent;
            window.stalledScreenshotSvgs = 0;
            Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
                configurable: true,
                get: imageSource.get,
                set(value) {
                    const source = String(value);
                    if (window.stalledScreenshotSvgs === 0 && /^data:image\/svg\+xml.*;base64,/.test(source)
                        && window.atob(source.slice(source.indexOf(',') + 1)).includes('<foreignObject')) {
                        window.stalledScreenshotSvgs++;
                        return;
                    }
                    imageSource.set.call(this, value);
                },
            });
        });

        await confirmScreenshot(page, 0, 1);
        await expect.poll(() => page.evaluate(() => window.stalledScreenshotSvgs), { timeout: 30000 }).toBe(1);
        await page.locator(PROGRESS_TOAST).getByRole('button', { name: 'Cancel' }).click();
        await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0, { timeout: 2000 });

        // The abandoned pass has to end by itself before the next capture may start.
        const nextDownload = page.waitForEvent('download', { timeout: 60000 });
        await confirmScreenshot(page, 1, 1);
        expect((await nextDownload).suggestedFilename()).toMatch(/message-1\.png$/);
        await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0);
        await expect(page.locator('.toast-error')).toHaveCount(0);
        expect(downloads).toHaveLength(1);
        await expect(page.locator('.html2canvas-container, .sb-message-screenshot-shell')).toHaveCount(0);
        expect(await page.evaluate(() => window.Image === window.originalImageConstructor
            && window.encodeURIComponent === window.originalEncodeURIComponent)).toBe(true);
    });

    test('splits a long range between messages at the same width', async ({ page }) => {
        // A narrower window lowers the height limit, so fewer messages are enough to split.
        await page.setViewportSize({ width: 820, height: 900 });
        await openPlainChat(page, 10);
        const whole = page.waitForEvent('download', { timeout: 60000 });
        await confirmScreenshot(page, 0, 9);
        const wholeDownload = await whole;
        expect(wholeDownload.suggestedFilename()).toMatch(/messages-0-9\.png$/);
        const wholeSize = await readScreenshotDimensions(wholeDownload);
        const frame = await page.evaluate(() => {
            const surface = document.createElement('div');
            surface.className = 'sb-message-screenshot-surface';
            document.querySelector('#chat').append(surface);
            const style = window.getComputedStyle(surface);
            const result = { padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom), gap: parseFloat(style.rowGap) };
            surface.remove();
            return result;
        });

        const downloads = [];
        page.on('download', download => downloads.push(download));
        await confirmScreenshot(page, 0, 9, true);
        await expect(page.locator('.toast-success').filter({ hasText: 'screenshot images downloaded.' })).toBeVisible({ timeout: 60000 });
        await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0);

        const count = downloads.length;
        expect(count).toBeGreaterThan(1);
        const pad = value => String(value).padStart(2, '0');
        const sizes = [];
        for (const [index, download] of downloads.entries()) {
            expect(download.suggestedFilename()).toContain(`messages-0-9-part-${pad(index + 1)}-of-${pad(count)}.png`);
            sizes.push(await readScreenshotDimensions(download));
        }
        const target = Math.max(960, 3 * wholeSize.width);
        for (const { width, height } of sizes) {
            expect(width).toBe(wholeSize.width);
            expect(height).toBeLessThanOrEqual(target + 2);
        }
        const splitHeight = sizes.reduce((sum, { height }) => sum + height, 0);
        // Every image has its own padding, and the gap at each cut disappears.
        const expectedHeight = wholeSize.height + (count - 1) * (frame.padding - frame.gap);
        expect(Math.abs(splitHeight - expectedHeight)).toBeLessThanOrEqual(count * 2);
    });

    test('keeps one over-long message whole under its usual name', async ({ page }) => {
        await openPlainChat(page, 1);
        await page.locator('#chat .mes .mes_text').evaluate(element => {
            const spacer = document.createElement('div');
            spacer.style.height = '6000px';
            element.append(spacer);
        });
        const download = page.waitForEvent('download', { timeout: 60000 });
        await confirmScreenshot(page, 0, 0, true);
        expect((await download).suggestedFilename()).toMatch(/message-0\.png$/);
        await expect(page.locator('.toast-success').filter({ hasText: 'Message screenshot downloaded.' })).toBeVisible();
    });

    test('remembers the split choice after a reload', async ({ page }) => {
        // This one needs a real save, so it puts the account back afterwards.
        await page.unrouteAll();
        await openPlainChat(page, 1);
        const readSaved = () => page.evaluate(async () => {
            const context = window.SillyTavern.getContext();
            const response = await window.fetch('/api/settings/get', { method: 'POST', headers: context.getRequestHeaders(), body: '{}', cache: 'no-cache' });
            return Boolean(JSON.parse((await response.json()).settings).power_user.message_screenshot_split);
        });
        const saveUnsplit = async () => {
            await page.evaluate(async () => {
                const { power_user } = await import('/scripts/power-user.js');
                power_user.message_screenshot_split = false;
                window.SillyTavern.getContext().saveSettingsDebounced();
            });
            await expect.poll(readSaved, { timeout: 15000 }).toBe(false);
        };
        await saveUnsplit();
        try {
            await openScreenshotPopup(page);
            await expect(page.locator('#message_screenshot_split')).not.toBeChecked();
            await page.locator('.message_screenshot_popup .popup-button-cancel').click();
            await expect(page.locator('.message_screenshot_popup')).toHaveCount(0);

            const download = page.waitForEvent('download', { timeout: 60000 });
            await confirmScreenshot(page, 0, 0, true);
            await download;
            await expect.poll(readSaved, { timeout: 15000 }).toBe(true);

            await openPlainChat(page, 1);
            await openScreenshotPopup(page);
            await expect(page.locator('#message_screenshot_split')).toBeChecked();
            await page.locator('.message_screenshot_popup .popup-button-cancel').click();
        } finally {
            await saveUnsplit();
        }
    });
});

function registerMobileScreenshotTests(profileName, targetBrowserName, useOptions) {
    test.describe(`${profileName} message screenshots`, () => {
        test.setTimeout(120000);
        test.use(useOptions);

        test.beforeEach(({ browserName }) => {
            // Each emulated mobile profile runs only on its matching Playwright browser engine.
            // eslint-disable-next-line playwright/no-skipped-test
            test.skip(browserName !== targetBrowserName, `${profileName} coverage uses ${targetBrowserName}`);
        });

        test('bounds long screenshot raster memory and canvas side', async ({ page }) => {
            await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
            await dismissOnboardingIfPresent(page);
            await installScreenshotMessage(page, 'mobile screenshot raster budget regression');
            await page.locator('#chat .mes[mesid="0"] .mes_text').evaluate(element => {
                const originalFetch = window.fetch.bind(window);
                window.fetch = (input, init) => String(input).includes('screenshot-stall.png')
                    ? new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
                    : originalFetch(input, init);
                Object.defineProperty(document.fonts, 'ready', { configurable: true, value: new Promise(() => {}) });

                const spacer = document.createElement('div');
                spacer.style.height = '100000px';
                const stalledImage = document.createElement('img');
                stalledImage.src = '/screenshot-stall.png';
                element.append(spacer, stalledImage);
            });

            const download = await exportScreenshotFromMessage(page, 0, 0, 0);
            const { width, height } = await readScreenshotDimensions(download);

            expect(width).toBeLessThanOrEqual(400);
            expect(width * height).toBeLessThanOrEqual(4_100_000);
            expect(height).toBeGreaterThan(8000);
            expect(height).toBeLessThanOrEqual(16_384);
        });

        test('completes capture when a cloned image never finishes loading', async ({ page }) => {
            await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
            await dismissOnboardingIfPresent(page);
            await installScreenshotMessage(page, `hanging ${profileName} clone image regression`);
            await installHangingCloneImage(page);

            const download = await exportScreenshotFromMessage(page, 0, 0, 0);
            expect(download.suggestedFilename()).toContain('message-0.png');
        });

        test('reports a stalled foreign-object render instead of hanging', async ({ page }) => {
            const screenshotErrors = [];
            page.on('console', message => {
                if (message.type() === 'error' && /screenshot/i.test(message.text())) {
                    screenshotErrors.push(message.text());
                }
            });

            await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
            await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
            await dismissOnboardingIfPresent(page);
            await installScreenshotMessage(page, 'stalled mobile screenshot regression');
            await page.evaluate(() => {
                const imageSource = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src');
                if (!imageSource?.get || !imageSource.set) {
                    throw new Error('Image source descriptor unavailable');
                }

                window.stalledScreenshotSvgs = 0;
                Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
                    configurable: true,
                    get: imageSource.get,
                    set(value) {
                        const source = String(value);
                        // Stall the final capture, not ordinary SVG icons loaded while preparing it.
                        if (/^data:image\/svg\+xml.*;base64,/.test(source)
                            && window.atob(source.slice(source.indexOf(',') + 1)).includes('<foreignObject')) {
                            window.stalledScreenshotSvgs++;
                            return;
                        }
                        imageSource.set.call(this, value);
                    },
                });
            });

            await page.locator('#chat .mes').first().locator('.mes_screenshot').dispatchEvent('click');
            await page.locator('#message_screenshot_start_id').fill('0');
            await page.locator('#message_screenshot_end_id').fill('0');
            await page.locator('.message_screenshot_popup .popup-button-ok').dispatchEvent('click');

            // Preparation can take longer in WebKit; measure the real 15-second bound from the stalled render.
            await expect.poll(() => page.evaluate(() => window.stalledScreenshotSvgs), { timeout: 60000 }).toBe(1);
            await expect(page.locator('.toast-error').filter({ hasText: 'Screenshot failed' })).toBeVisible({ timeout: 20000 });
            expect(screenshotErrors).toHaveLength(1);
            expect(await page.locator('.html2canvas-container').count()).toBe(0);
            await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0);
        });

        test('captures an avatar far below the top of a long range', async ({ page }) => {
            await openPlainChat(page, 2);
            // An avatar that has never been near the screen is still lazy, and the spacer keeps its copy out of range too.
            await page.locator('#chat').evaluate(chat => {
                const spacer = document.createElement('div');
                spacer.style.height = '6000px';
                chat.querySelector('.mes .mes_text').append(spacer);
                chat.querySelector('.mes:last-child .avatar img').loading = 'lazy';
            });

            const download = await exportScreenshotFromMessage(page, 0, 0, 1);
            expect((await readScreenshotDimensions(download)).height).toBeGreaterThan(6000);
        });

        test('draws avatars in the first capture', async ({ page }) => {
            await openPlainChat(page, 2);
            await page.locator('#chat .mes .avatar img').evaluateAll(async images => {
                const canvas = document.createElement('canvas');
                canvas.width = 1024;
                canvas.height = 1024;
                const context = canvas.getContext('2d');
                context.fillStyle = '#ff00ff';
                context.fillRect(0, 0, 1024, 1024);
                const avatar = URL.createObjectURL(await new Promise(resolve => canvas.toBlob(resolve, 'image/png')));
                for (const image of images) {
                    image.src = avatar;
                    await image.decode();
                }
            });

            const download = await exportScreenshotFromMessage(page, 0, 0, 1);
            const { endMarkerPixels } = await readScreenshotPixelStats(page, download);
            // Two round avatars about 50 pixels across.
            expect(endMarkerPixels).toBeGreaterThan(2000);
        });

        test('offers split images for sharing, with a ZIP as the other way out', async ({ page }) => {
            await openPlainChat(page, 5);
            await page.evaluate(() => {
                window.sharedScreenshots = [];
                Object.defineProperty(window.navigator, 'canShare', { configurable: true, value: data => data.files.length > 0 });
                Object.defineProperty(window.navigator, 'share', { configurable: true, value: async data => {
                    window.sharedScreenshots.push(data.files.map(file => file.name));
                    if (window.sharedScreenshots.length === 1) throw new DOMException('Dismissed', 'AbortError');
                } });
            });
            await confirmScreenshot(page, 0, 4, true);

            const popup = page.locator('.message_screenshot_share_popup');
            await expect(popup).toContainText('images are ready.', { timeout: 90000 });
            await expect(page.locator(PROGRESS_TOAST)).toHaveCount(0);
            await popup.getByText('Share images').click();
            await expect.poll(() => page.evaluate(() => window.sharedScreenshots.length)).toBe(1);
            const names = await page.evaluate(() => window.sharedScreenshots[0]);
            expect(names.length).toBeGreaterThan(1);
            expect(names[0]).toMatch(/messages-0-4-part-01-of-\d\d\.png$/);

            const download = page.waitForEvent('download');
            await popup.getByText('Download ZIP').click();
            expect((await download).suggestedFilename()).toMatch(/messages-0-4\.zip$/);

            // A dismissed share sheet keeps the popup and raises no error; a finished one closes it.
            await expect(page.locator('.toast-error')).toHaveCount(0);
            await popup.getByText('Share images').click();
            await expect(popup).toHaveCount(0);
            expect(await page.evaluate(() => window.sharedScreenshots.length)).toBe(2);
        });

        test('downloads one ZIP of split images when sharing is unavailable', async ({ page }) => {
            await openPlainChat(page, 5);
            await page.evaluate(() => Object.defineProperty(window.navigator, 'canShare', { configurable: true, value: undefined }));
            const downloads = [];
            page.on('download', download => downloads.push(download));
            await confirmScreenshot(page, 0, 4, true);

            await expect(page.locator('.toast-success').filter({ hasText: 'screenshot images downloaded.' })).toBeVisible({ timeout: 90000 });
            await expect.poll(() => downloads.length).toBe(1);
            expect(downloads[0].suggestedFilename()).toMatch(/messages-0-4\.zip$/);
            // The images are stored uncompressed, so their names can be read straight from the file.
            const archive = (await readFile(await downloads[0].path())).toString('latin1');
            const parts = new Set(Array.from(archive.matchAll(/messages-0-4-part-(\d\d)-of-\d\d\.png/g), match => match[1]));
            expect(parts.size).toBeGreaterThan(1);
            expect(archive).toContain(`-part-01-of-${String(parts.size).padStart(2, '0')}.png`);
            await expect(page.locator('.message_screenshot_share_popup')).toHaveCount(0);
        });
    });
}

registerMobileScreenshotTests('Android', 'chromium', {
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36',
    viewport: { width: 412, height: 915 },
});

registerMobileScreenshotTests('iOS WebKit', 'webkit', {
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    viewport: { width: 393, height: 852 },
});
