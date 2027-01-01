/* global document, getComputedStyle, localStorage, window */
import { expect, test } from '@playwright/test';

const CAPTION = '캐릭터를 불러오는 동안 잠시 기다려 주세요';

async function openIn(page, language) {
    await page.addInitScript(value => {
        localStorage.setItem('language', value);
        window.addEventListener('neconyan:ready', () => { window.lineBreakTestReady = true; }, { once: true });
    }, language);
    await page.goto('/');
    await page.waitForFunction(() => window.lineBreakTestReady, undefined, { timeout: 90000 });
    await expect(page.locator('html')).toHaveAttribute('lang', language);
}

/** Shows the caption at every width from 90 to 200 px and lists the words that end up on two lines. */
const brokenWords = (page, className) => page.evaluate(({ className, caption }) => {
    const box = document.createElement('div');
    box.className = className;
    box.textContent = caption;
    box.style.cssText = 'position: fixed; inset: 0 auto auto 0; display: block; font-size: 16px;';
    document.body.append(box);
    const broken = new Set(), range = document.createRange();
    for (let width = 90; width <= 200; width += 5) {
        box.style.width = `${width}px`;
        for (const word of caption.matchAll(/\S+/g)) {
            range.setStart(box.firstChild, word.index);
            range.setEnd(box.firstChild, word.index + word[0].length);
            if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) broken.add(word[0]);
        }
    }
    box.remove();
    return [...broken];
}, { className, caption: CAPTION });

test('Korean captions break between words; messages and editors keep the browser\'s own breaks', async ({ page }) => {
    test.setTimeout(150000);
    await openIn(page, 'ko-kr');

    expect(await brokenWords(page, 'caption-under-test')).toEqual([]);
    expect(await brokenWords(page, 'sb-conversation-message')).not.toEqual([]);

    const style = await page.evaluate(() => {
        const read = (parent, tag, className = '') => {
            const node = document.createElement(tag);
            node.className = className;
            parent.append(node);
            const { wordBreak, overflowWrap } = getComputedStyle(node);
            node.remove();
            return [wordBreak, overflowWrap];
        };
        const chat = document.getElementById('chat');
        return {
            caption: read(document.body, 'div'),
            message: read(chat, 'div', 'mes'),
            conversation: read(document.body, 'div', 'sb-conversation-message'),
            scratchpad: read(document.body, 'div', 'scratchpad-text')[0],
            scratchpadPlain: read(document.body, 'p', 'scratchpad-plain')[0],
            editor: read(document.body, 'textarea')[0],
            // Story Mode measures its editor's selection with this copy, so both must wrap alike.
            editorCopy: read(document.body, 'div', 'sbstory-mirror')[0],
            code: read(document.body, 'code')[0],
        };
    });
    expect(style).toEqual({
        caption: ['keep-all', 'anywhere'],
        message: ['normal', 'normal'],
        conversation: ['normal', 'normal'],
        scratchpad: 'normal',
        scratchpadPlain: 'normal',
        editor: 'normal',
        editorCopy: 'normal',
        code: 'normal',
    });
});

test('other languages keep their line breaks', async ({ page }) => {
    test.setTimeout(150000);
    await openIn(page, 'ja-jp');
    expect(await page.evaluate(() => {
        const { wordBreak, overflowWrap } = getComputedStyle(document.body);
        return [wordBreak, overflowWrap];
    })).toEqual(['normal', 'normal']);
});
