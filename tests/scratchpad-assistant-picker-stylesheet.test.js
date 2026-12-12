import fs from 'node:fs/promises';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const loadStylesheetAsync = jest.fn();
const callGenericPopup = jest.fn(async () => undefined);
const readAssistants = jest.fn(async () => ({ library: { assistants: [], revision: 1 } }));

await jest.unstable_mockModule('../public/scripts/dynamic-styles.js', () => ({
    loadStylesheetAsync,
}));
await jest.unstable_mockModule('../public/script.js', () => ({
    characters: [],
    getThumbnailUrlForViewport: () => '',
}));
await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, part, index) => acc + part + (values[index] ?? ''), ''),
}));
await jest.unstable_mockModule('../public/scripts/notebooks/dom.js', () => ({
    h: (tag, attrs = {}, ...children) => ({
        tag,
        ...attrs,
        children,
        value: attrs.value ?? '',
        hidden: Boolean(attrs.hidden),
        replaceChildren(...next) { this.children = next; },
        append(...next) { this.children.push(...next); },
        addEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        querySelector: () => null,
        focus() {},
    }),
}));
await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    callGenericPopup,
    POPUP_TYPE: { TEXT: 'text', CONFIRM: 'confirm' },
}));
await jest.unstable_mockModule('../public/scripts/user.js', () => ({
    getCurrentUserHandle: () => 'tester',
}));
await jest.unstable_mockModule('../public/scripts/scratchpad/api.js', () => ({
    readAssistants,
    saveAssistant: jest.fn(),
    deleteAssistant: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/util/fuzzy-search.js', () => ({
    foldSearchText: value => String(value ?? '').toLowerCase(),
}));

const {
    SCRATCHPAD_STYLESHEET,
    SCRATCHPAD_STYLESHEET_ID,
    loadScratchpadStylesheet,
} = await import('../public/scripts/scratchpad/stylesheet.js');
const { openAssistantLibrary } = await import('../public/scripts/scratchpad/assistants.js');

function pickerOptions() {
    return {
        assistants: () => [],
        portrait: () => '',
        selected: () => [],
        canChoose: () => true,
        choose: jest.fn(),
        onSave: jest.fn(),
    };
}

describe('Scratchpad assistant picker stylesheet loading', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        loadStylesheetAsync.mockResolvedValue(undefined);
        callGenericPopup.mockResolvedValue(undefined);
        readAssistants.mockResolvedValue({ library: { assistants: [], revision: 1 } });
    });

    test('loadScratchpadStylesheet loads the Scratchpad CSS asset with its canonical id', async () => {
        expect(SCRATCHPAD_STYLESHEET).toMatch(/^css\/neconyan-scratchpad\.css\?v=/);
        expect(SCRATCHPAD_STYLESHEET_ID).toBe('neconyan-scratchpad-css');

        await loadScratchpadStylesheet();

        expect(loadStylesheetAsync).toHaveBeenCalledTimes(1);
        expect(loadStylesheetAsync).toHaveBeenCalledWith(SCRATCHPAD_STYLESHEET, { id: 'neconyan-scratchpad-css' });
    });

    test('openAssistantLibrary awaits loadScratchpadStylesheet before opening the popup', async () => {
        const stylesheet = Promise.withResolvers();
        loadStylesheetAsync.mockReturnValueOnce(stylesheet.promise);

        const opening = openAssistantLibrary(pickerOptions());

        for (let i = 0; i < 5; i += 1) {
            await Promise.resolve();
        }
        expect(readAssistants).toHaveBeenCalledTimes(1);
        expect(loadStylesheetAsync).toHaveBeenCalledTimes(1);
        expect(callGenericPopup).not.toHaveBeenCalled();

        stylesheet.resolve();
        await opening;

        expect(callGenericPopup).toHaveBeenCalledTimes(1);
    });

    test('openAssistantLibrary still opens the popup if loadScratchpadStylesheet rejects', async () => {
        loadStylesheetAsync.mockRejectedValueOnce(new Error('Stylesheet failed to load'));

        await openAssistantLibrary(pickerOptions());

        expect(callGenericPopup).toHaveBeenCalledTimes(1);
    });

    test('scratchpad/index.js imports and calls loadScratchpadStylesheet without duplicating the CSS URL', async () => {
        const indexSource = await fs.readFile(new URL('../public/scripts/scratchpad/index.js', import.meta.url), 'utf8');

        expect(indexSource).toMatch(/import\s*\{\s*loadScratchpadStylesheet\s*\}\s*from\s*'\.\/stylesheet\.js';/);
        expect(indexSource).toContain('loadScratchpadStylesheet()');
        expect(indexSource).not.toContain('css/neconyan-scratchpad.css');
    });
});
