import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';

const scratchpad = fs.readFileSync(new URL('../public/scripts/scratchpad/index.js', import.meta.url), 'utf8');
const header = scratchpad.slice(scratchpad.indexOf('function renderHeader()'), scratchpad.indexOf('function renderChat()'));

describe('the Scratchpad close button name', () => {
    test('a narrow panel hides the label, so the tooltip must name where the button returns', () => {
        expect(header).toContain('const closeLabel = app.source?.kind === \'notebook\' ? t`Back to note` : app.source?.kind === \'general\' ? t`Close` : t`Back to chat`;');
        expect(header).toContain('app.el.close.querySelector(\'span\').textContent = closeLabel;');
        expect(header).toContain('app.el.close.title = closeLabel;');
    });

    test('the button carries a tooltip before the first header draw', () => {
        const build = scratchpad.slice(scratchpad.indexOf('function build()'), scratchpad.indexOf('function renderHeader()'));
        expect(build).toMatch(/el\.close = iconButton\(t`Back to chat`,[\s\S]*?icon: 'fa-comments', className: 'scratchpad-close', title: t`Back to chat`/);
    });
});
