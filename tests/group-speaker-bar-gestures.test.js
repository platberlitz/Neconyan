import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');

describe('group speaker bar on phones', () => {
    const rossSource = readSource('public', 'scripts', 'RossAscends-mods.js');
    const groupStyles = readSource('public', 'css', 'neconyan-groups.css');

    test('sliding along the bar, the member card or the hidden-bar row never swipes the last reply', () => {
        expect(rossSource).toContain('const MESSAGE_SWIPE_IGNORED_SELECTOR = \'#group_speaker_controls, #group_scene_strip, #group_member_card, #group_speaker_hidden_row\';');
        const guard = rossSource.slice(rossSource.indexOf('function isMessageSwipeGesture(e)'));
        expect(guard.slice(0, guard.indexOf('\n    }\n'))).toContain('target.closest(MESSAGE_SWIPE_IGNORED_SELECTOR).length');
        for (const type of ['swiped-left', 'swiped-right']) {
            const listener = rossSource.slice(rossSource.indexOf(`document.addEventListener('${type}'`));
            expect(listener.slice(0, listener.indexOf('\n    });\n'))).toContain('if (!isMessageSwipeGesture(e)) {');
        }
    });

    test('the bar sits inside the bottom panel\'s generating ring', () => {
        const rule = groupStyles.slice(groupStyles.indexOf('\n#group_speaker_controls {'));
        expect(rule.slice(0, rule.indexOf('\n}\n'))).toContain('margin: 0 4px 2px;');
        expect(readSource('public', 'css', 'neconyan-mobile-shell.css')).toContain('box-shadow: var(--neco-generating-shadow);');
    });

    test('the cast rail scrolls sideways on phones without stealing the page pan', () => {
        const rule = groupStyles.slice(groupStyles.indexOf('#group_speaker_controls .group_speaker_list {'));
        const body = rule.slice(0, rule.indexOf('\n}\n'));
        expect(body).toContain('overflow-x: auto;');
        expect(body).toContain('touch-action: pan-x;');
        expect(readSource('public', 'scripts', 'mobile-shell-lifecycle', 'index.js')).toContain('    \'.group_speaker_list\',\n');
    });

    test('the old phone grid that squeezed the faces into one cell is gone', () => {
        expect(readSource('public', 'css', 'mobile-styles.css')).not.toContain('.group_speaker_controls {');
        expect(readSource('public', 'style.css')).not.toContain('grid-area: avatars');
    });
});
