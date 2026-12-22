/* global window, document */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { assembleLocaleData } from '../public/scripts/locale-assembly.js';

// Scratchpad's hidden status line (role="status") announces "<name> replied." and "<name> could not finish the reply." already translated, with
// the name put in unchanged by t. The page localiser can still rewrite such a line when the name is a dictionary word (User becomes Пользователь in
// Russian, Custom agent 1 becomes 自定义智能体 1 in Chinese), so announceReplyChange marks the line as written. The real announceReply, announceReplyChange and
// ui-localization.js run here; no server is needed (the same technique as label-name-captions.e2e.js).

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const json = async path => JSON.parse(await read(path));
const FAILED = '${0} could not finish the reply.';
const REPLIED = '${0} replied.';

function cut(text, name) {
    const match = text.match(new RegExp(`^function ${name}\\b[^]*?\\n}$`, 'm'));
    if (!match) throw new Error(`Set-up error: ${name} could not be cut out of public/scripts/scratchpad/index.js`);
    return match[0];
}

// Each pair is a name the localiser changes in the unprotected caption of that language (measured on the shipped dictionaries).
const cases = [
    { language: 'ru-ru', name: 'User', changed: [FAILED] },
    { language: 'zh-cn', name: 'Custom agent 1', changed: [FAILED, REPLIED] },
];

for (const { language, name, changed } of cases) {
    test(`the reply status line keeps the name as typed in ${language}, and still translates plain text`, async ({ page }) => {
        const index = await read('public/scripts/scratchpad/index.js');
        const source = ['announceReply', 'announceReplyChange'].map(function_ => cut(index, function_)).join('\n');
        const dictionary = assembleLocaleData({
            base: await json(`public/locales/${language}.json`),
            supplement: await json(`public/locales/neconyan/${language}.json`),
            catalogue: await json('public/locales/neconyan/en.json'),
        }).dictionary;
        for (const key of [FAILED, REPLIED, 'Reply saved']) expect(dictionary[key], `Set-up error: ${language} has no ${key}`).toBeTruthy();
        await page.setContent('<div id="status" role="status" class="sr-only"></div>');
        await page.addScriptTag({ type: 'module', content: `${await read('public/scripts/ui-localization.js')}\nwindow.localizeControls = localizeControls;` });
        await page.waitForFunction(() => typeof window.localizeControls === 'function');

        const readings = await page.evaluate(([code, words, who, keys]) => {
            const status = document.getElementById('status');
            const t = (strings, ...values) => {
                const key = strings.reduce((text, part, at) => text + part + (at < values.length ? `\${${at}}` : ''), '');
                return (words[key] ?? key).replace(/\$\{(\d+)\}/g, (_, at) => values[at]);
            };
            const { announceReply, announceReplyChange } = new Function('app', 't', 'pendingReply', 'assistantInfo', 'stageLabel',
                `${code}\nreturn { announceReply, announceReplyChange };`)({ el: { replyStatus: status } }, t, () => null, () => ({ name: 'Miso' }), () => '');
            // What the page's observer does to an element that was given new text.
            const settle = () => window.localizeControls(status, words);
            const finish = state => {
                announceReplyChange({ id: 's', messages: [{ id: 'm', state: 'pending' }] }, { id: 's', messages: [{ id: 'm', state, assistantName: who }] });
                settle();
                return status.textContent;
            };
            const out = { failed: finish('failed'), replied: finish('done'), control: {} };
            // Control: the same text announced without the mark is changed by the localiser, so the test can see the defect.
            for (const key of keys) {
                announceReply(words[key].replace('${0}', () => who));
                settle();
                out.control[key] = status.textContent;
            }
            announceReply('Reply saved');
            settle();
            out.plain = status.textContent;
            out.plainMarked = status.hasAttribute('data-i18n-ignore');
            return out;
        }, [source, dictionary, name, changed]);

        const written = key => dictionary[key].replace('${0}', () => name);
        expect.soft(readings.failed).toBe(written(FAILED));
        expect.soft(readings.replied).toBe(written(REPLIED));
        for (const key of changed) expect.soft(readings.control[key], `control for ${key}`).not.toBe(written(key));
        expect.soft(readings.plain).toBe(dictionary['Reply saved']);
        expect.soft(readings.plainMarked).toBe(false);
    });
}
