import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(process.cwd(), '..');
const creatorCssPath = path.join(repoRoot, 'public/css/neconyan-creator.css');
const creatorDir = path.join(repoRoot, 'public/scripts/creator');

describe('Catelier button symmetry rules', () => {
    const css = fs.readFileSync(creatorCssPath, 'utf8');

    test('keeps Catelier symmetry CSS free of new !important rules, hex colours and line comments', () => {
        const importantMatches = css.match(/!important/g) ?? [];
        expect(importantMatches.length).toBeLessThanOrEqual(7);
        expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(css).not.toMatch(/^\s*\/\//m);
    });

    test('defines equal-sized grid layouts for Catelier pairs, bars, toggle strips and pickers', () => {
        const expectedSelectors = [
            '.creator-actions.creator-welcome-actions',
            '.creator-actions--pair',
            '.creator-actions--equal-wide',
            '.creator-actions--grid',
            '.creator-actions--shortcuts',
            '.creator-segmented-strip',
            '.creator-selector-actions--pair',
            '.creator-lore-attach-actions',
            '.creator-proposal-field',
            '.creator-portrait-actions',
            '.creator-purrks-section .neconyan-purrks-toolbar',
            '.neconyan-tool-tour-invite-actions',
        ];
        for (const selector of expectedSelectors) {
            expect(css).toContain(selector);
        }
        expect(css).toContain('grid-auto-columns: minmax(max-content, 1fr)');
        expect(css).toContain('min-height: 44px');
    });

    test('wires semantic symmetry classes across Catelier sections', () => {
        const expectations = [
            ['index.js', 'creator-actions--pair'],
            ['index.js', 'creator-actions--equal-wide'],
            ['index.js', 'creator-actions--grid'],
            ['index.js', 'creator-selector-actions--pair'],
            ['index.js', 'creator-segmented-strip'],
            ['field-generator.js', 'creator-actions--pair'],
            ['format-picker.js', 'creator-segmented-strip'],
            ['format-picker.js', 'creator-segmented-strip--wide'],
            ['format-picker.js', 'creator-segmented-strip--compact'],
            ['interview.js', 'creator-actions--pair'],
            ['interview.js', 'creator-actions--equal-wide'],
            ['lore.js', 'creator-lore-attach-actions'],
            ['lore.js', 'creator-actions--equal-wide'],
            ['lore.js', 'creator-actions--grid'],
            ['lore-tools.js', 'creator-choice-grid--fields'],
            ['lore-tools.js', 'creator-actions--equal-wide'],
            ['lore-writer.js', 'creator-choice-grid--fields'],
            ['lore-writer.js', 'creator-actions--equal-wide'],
            ['assistant.js', 'creator-actions--shortcuts'],
            ['assistant.js', 'creator-choice-grid--fields'],
            ['assistant.js', 'creator-actions--equal-wide'],
            ['portrait.js', 'creator-actions--equal-wide'],
            ['portrait.js', 'creator-portrait-actions'],
            ['game.js', 'creator-choice-grid--fields'],
            ['game.js', 'creator-actions--pair'],
            ['regex.js', 'creator-actions--pair'],
            ['export.js', 'creator-actions--equal-wide'],
            ['web-search.js', 'creator-actions--pair'],
            ['notebooks.js', 'creator-actions--pair'],
            ['server-generation.js', 'creator-actions--pair'],
            ['agents.js', 'creator-selector-actions--pair'],
        ];
        for (const [file, token] of expectations) {
            const source = fs.readFileSync(path.join(creatorDir, file), 'utf8');
            expect(source).toContain(token);
        }
    });
});
