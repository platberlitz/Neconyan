import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const shellSource = readSource('public', 'scripts', 'neconyan-tabs.js');
const settingsTabsSource = readSource('public', 'scripts', 'neconyan-settings-tabs.js');

function getTopLevel(source, pattern) {
    const match = source.match(pattern);
    if (!match) {
        throw new Error(`Missing ${pattern}`);
    }
    return match[0];
}

function getFunctionSource(name) {
    return getTopLevel(shellSource, new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'));
}

// A drawer that opens over several frames, inside a scroller, as the Settings sheet does.
function createRevealHarness({ growFrames = 4, animatingFrames = 3, growBy = 300 } = {}) {
    const frames = [];
    let now = 0;
    let frame = 0;
    const scrollCalls = [];

    const scroller = {
        scrollTop: 0,
        clientHeight: 744,
        get scrollHeight() {
            return 1300 + Math.min(frame, growFrames) * growBy;
        },
        getBoundingClientRect: () => ({ top: 132, bottom: 876, height: 744 }),
    };
    const drawerContent = { classList: { contains: name => name === 'inline-drawer-content' }, parentElement: null };
    const target = {
        isConnected: true,
        parentElement: drawerContent,
        getBoundingClientRect: () => {
            const top = 132 + 1200 + Math.min(frame, growFrames) * 40 - scroller.scrollTop;
            return { top, bottom: top + 57, height: 57 };
        },
    };

    const context = vm.createContext({
        performance: { now: () => now },
        window: {
            jQuery: element => ({ is: selector => selector === ':animated' && element === drawerContent && frame < animatingFrames }),
            requestAnimationFrame: callback => frames.push(callback),
        },
        getManagedScrollContainer: () => scroller,
        scrollElementIntoManagedView: (element, options) => {
            scrollCalls.push({ element, options, scrollHeight: scroller.scrollHeight, frame });
            return true;
        },
    });
    vm.runInContext([
        getTopLevel(shellSource, /^const NN_REVEAL_SETTLE_MAX_MS = \d+;/m),
        getFunctionSource('isRevealAncestorAnimating'),
        getFunctionSource('getRevealLayoutSignature'),
        getFunctionSource('scrollRevealedElementWhenSettled'),
        'globalThis.scrollRevealedElementWhenSettled = scrollRevealedElementWhenSettled;',
        'globalThis.NN_REVEAL_SETTLE_MAX_MS = NN_REVEAL_SETTLE_MAX_MS;',
    ].join('\n'), context);

    const runFrames = (count, msPerFrame = 16) => {
        for (let index = 0; index < count && frames.length; index += 1) {
            const callback = frames.shift();
            now += msPerFrame;
            frame += 1;
            callback(now);
        }
    };

    return { context, target, scroller, scrollCalls, runFrames, frames };
}

describe('revealing a setting waits for its drawer to finish opening', () => {
    test('scrolls once, after the drawer stops growing, against the final page height', () => {
        const harness = createRevealHarness();
        const options = { block: 'center', behavior: 'smooth' };

        harness.context.scrollRevealedElementWhenSettled(harness.target, options);
        harness.runFrames(3);
        expect(harness.scrollCalls).toHaveLength(0);

        harness.runFrames(20);
        expect(harness.scrollCalls).toHaveLength(1);
        expect(harness.scrollCalls[0].element).toBe(harness.target);
        expect(harness.scrollCalls[0].options).toBe(options);
        expect(harness.scrollCalls[0].scrollHeight).toBe(1300 + 4 * 300);
        expect(harness.frames).toHaveLength(0);
    });

    test('waits while jQuery still animates the drawer even when one frame looks still', () => {
        const harness = createRevealHarness({ growFrames: 0, animatingFrames: 8 });

        harness.context.scrollRevealedElementWhenSettled(harness.target, { block: 'center' });
        harness.runFrames(7);
        expect(harness.scrollCalls).toHaveLength(0);

        harness.runFrames(5);
        expect(harness.scrollCalls).toHaveLength(1);
        expect(harness.scrollCalls[0].frame).toBeGreaterThanOrEqual(8);
    });

    test('still scrolls after the time limit when the layout never settles', () => {
        const harness = createRevealHarness({ growFrames: 10_000, animatingFrames: 10_000 });

        harness.context.scrollRevealedElementWhenSettled(harness.target, { block: 'center' });
        harness.runFrames(Math.ceil(harness.context.NN_REVEAL_SETTLE_MAX_MS / 100) + 2, 100);
        expect(harness.scrollCalls).toHaveLength(1);
        expect(harness.context.NN_REVEAL_SETTLE_MAX_MS).toBeLessThanOrEqual(1500);
    });

    test('gives up quietly when the target leaves the page', () => {
        const harness = createRevealHarness();

        harness.context.scrollRevealedElementWhenSettled(harness.target, { block: 'center' });
        harness.runFrames(1);
        harness.target.isConnected = false;
        harness.runFrames(30);
        expect(harness.scrollCalls).toHaveLength(0);
        expect(harness.frames).toHaveLength(0);
    });

    test('settings and character search results both scroll only once the drawer has opened', () => {
        const revealSource = getFunctionSource('revealSearchMatch');
        const settledScrolls = revealSource.match(/scrollRevealedElementWhenSettled\(match\.element, (?:getRevealScrollOptions\(\)|\{ \.\.\.getRevealScrollOptions\(\), \.\.\.match\.scroll \})\);/g) ?? [];

        expect(settledScrolls).toHaveLength(2);
        expect(revealSource).not.toContain('scrollElementIntoManagedView(');
        expect(revealSource.indexOf('expandHiddenAccordions(match.element);')).toBeLessThan(revealSource.indexOf('scrollRevealedElementWhenSettled('));
        expect(getFunctionSource('getRevealScrollOptions')).toContain('(prefers-reduced-motion: reduce)');
    });
});

describe('Miso\'s Find it in for Chat style', () => {
    const findSource = getTopLevel(settingsTabsSource, /^ {4}function findMisoSettingControl\([\s\S]*?^ {4}}/m);

    function createFinder({ galleryHidden }) {
        class FakeElement {
            constructor(id, hidden = false) {
                this.id = id;
                this.hidden = hidden;
            }
        }
        const gallery = new FakeElement('nn-chat-style-gallery', galleryHidden);
        const select = new FakeElement('chat_display', true);
        const context = vm.createContext({
            HTMLElement: FakeElement,
            document: {
                getElementById: id => (id === 'nn-chat-style-gallery' ? gallery : null),
                querySelector: () => null,
            },
            misoControl: settingId => (settingId === 'chatDisplay' ? select : null),
        });
        vm.runInContext(`${findSource}\nglobalThis.findMisoSettingControl = findMisoSettingControl;`, context);
        return { find: context.findMisoSettingControl, gallery, select };
    }

    test('points at the visible style gallery, not the hidden select', () => {
        const { find, gallery } = createFinder({ galleryHidden: false });
        expect(find('chatDisplay')).toBe(gallery);
    });

    test('falls back to the select until the gallery has been built', () => {
        const { find, select } = createFinder({ galleryHidden: true });
        expect(find('chatDisplay')).toBe(select);
    });
});
