import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(process.cwd(), '..');
const templatePath = path.join(repoRoot, 'public/scripts/templates/importCharacters.html');
const scriptPath = path.join(repoRoot, 'public/script.js');
const cssPath = path.join(repoRoot, 'public/css/neconyan-character-tags.css');
const enLocalePath = path.join(repoRoot, 'public/locales/neconyan/en.json');

describe('Import Characters from URL dialog', () => {
    const template = fs.readFileSync(templatePath, 'utf8');
    const script = fs.readFileSync(scriptPath, 'utf8');
    const css = fs.readFileSync(cssPath, 'utf8');
    const enLocale = JSON.parse(fs.readFileSync(enLocalePath, 'utf8'));

    test('places the URL input slot before the collapsed supported-sources disclosure', () => {
        const inputSlotIndex = template.indexOf('data-import-url-input-slot');
        const sourcesIndex = template.indexOf('<details class="neconyan-import-url-sources">');

        expect(inputSlotIndex).toBeGreaterThan(-1);
        expect(sourcesIndex).toBeGreaterThan(inputSlotIndex);
        expect(template).not.toMatch(/<details[^>]*\bopen\b[^>]*class="neconyan-import-url-sources"/);
        expect(template).not.toMatch(/<details[^>]*class="neconyan-import-url-sources"[^>]*\bopen\b/);
    });

    test('preserves existing translation keys and documents all supported URL sources including Botbooru and Wyvern', () => {
        const requiredKeys = [
            'Import Characters',
            'Enter the URL of the content to import',
            'URLs or IDs',
            'One per line',
            'Supported sources:',
            'char_import_1',
            'char_import_2',
            'char_import_3',
            'char_import_4',
            'char_import_5',
            'Botbooru Character URL',
            'Wyvern Character URL',
            'char_import_6',
            'char_import_9',
            'char_import_10',
            'char_import_example',
            'char_import_janny_cloudflare',
            'Supports importing multiple characters.',
            'Write each URL or ID into a new line.',
        ];

        for (const key of requiredKeys) {
            expect(template).toContain(`data-i18n="${key}"`);
        }

        expect(template).toContain('https://botbooru.com/character/12345');
        expect(template).toContain('https://app.wyvern.chat/characters/_1McBhggC3MXLTmACMxPFD');
        expect(template).toMatch(/sources-preview" data-i18n-ignore>[^<]*\bWyvern\b/);
        expect(enLocale['URLs or IDs']).toBe('URLs or IDs');
        expect(enLocale['One per line']).toBe('One per line');
        expect(enLocale['Botbooru Character URL']).toBe('Botbooru Character URL');
        expect(enLocale['Wyvern Character URL']).toBe('Wyvern Character URL');
    });

    test('mounts Popup.mainInput into the template slot before showing the dialog', () => {
        const handlerStart = script.indexOf('$(document).on(\'click\', \'.external_import_button, #external_import_button\'');
        expect(handlerStart).toBeGreaterThan(-1);

        const handlerSlice = script.slice(handlerStart, handlerStart + 1400);
        expect(handlerSlice).toContain('popup.content.querySelector(\'[data-import-url-input-slot]\')');
        expect(handlerSlice).toContain('popup.mainInput.id = \'neconyan_import_url_input\'');
        expect(handlerSlice).toContain('popup.mainInput.setAttribute(\'aria-describedby\', \'neconyan_import_url_hint\')');
        expect(handlerSlice).toContain('inputSlot.append(popup.mainInput)');
        expect(handlerSlice.indexOf('inputSlot.append(popup.mainInput)')).toBeLessThan(handlerSlice.indexOf('await popup.show()'));
    });

    test('styles the dialog with an opaque non-Win98 surface and responsive source grid', () => {
        expect(css).toContain(':root:not([data-sb-theme=\'windows-98\']) body.neconyan dialog.popup:has(#neconyan_import_url_dialog)');
        expect(css).toContain('#neconyan_import_url_dialog .neconyan-import-url-source-list');
        expect(css).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
        expect(css).toContain('overflow-wrap: anywhere');
    });
});
