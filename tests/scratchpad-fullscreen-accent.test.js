import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../public/scripts/scratchpad/index.js', import.meta.url), 'utf8');

describe('Scratchpad full screen button accent state', () => {
    test('the pressed button carries menu_button_primary so every Shell Style keeps its accent fill', () => {
        expect(source).toContain('app.el.fullscreenButton.setAttribute(\'aria-pressed\', String(fullscreen));');
        expect(source).toContain('app.el.fullscreenButton.classList.toggle(\'menu_button_primary\', fullscreen);');
    });
});
