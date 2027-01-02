import { describe, expect, jest, test } from '@jest/globals';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAgentScripts } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js';
import { DEFAULTS } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/settings.js';
import { themesInUse } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/theme-tools.js';
import { THEMES } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';

const root = fileURLToPath(new URL('../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/', import.meta.url));
const templates = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
const bundles = JSON.parse(readFileSync(new URL('regex-bundles.json', templates), 'utf8'));
const id = 'tpl-vitals-companion';
const stock = structuredClone(bundles[id] ?? JSON.parse(readFileSync(new URL('vitals-companion.json', templates), 'utf8')).regexScripts);
const themed = buildAgentScripts(id, structuredClone(stock), THEMES[0]).scripts;

/** Files of this extension that load with the entry, leaving out `import()`. */
function startupFiles(entry) {
    const found = new Set();
    const visit = (file) => {
        if (found.has(file) || !file.startsWith(root) || !existsSync(file)) return;
        found.add(file);
        for (const [, target] of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\b[^;]*?['"](\.[^'"]+)['"];/gm)) {
            visit(resolve(dirname(file), target));
        }
    };
    visit(resolve(root, entry));
    return [...found].map(file => file.slice(root.length));
}

async function withProjection(run) {
    const previous = { SillyTavern: global.SillyTavern, fetch: global.fetch };
    global.SillyTavern = { libs: { sha256: value => createHash('sha256').update(value).digest('hex') } };
    global.fetch = async url => ({
        ok: true,
        json: () => JSON.parse(readFileSync(new URL('../public' + url.split('?')[0], import.meta.url), 'utf8')),
    });
    try {
        await jest.isolateModulesAsync(async () => {
            await run(await import('../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/display-projection.js'));
        });
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete global[key];
            else global[key] = value;
        }
    }
}

// A marked card whose text matches no shipped proof, so only the theme tools can recognise it.
const custom = themed.filter(script => /data-rat="/.test(script.replaceString))
    .map(script => ({ ...script, replaceString: script.replaceString + '<!-- other options -->' }));

describe('Regex Agent Themes loads its theme tools when they are needed', () => {
    test('startup leaves out the stock templates, renderers and previews', () => {
        const files = startupFiles('index.js');
        expect(files).toEqual(expect.arrayContaining(['index.js', 'src/ui.js', 'src/settings.js', 'src/theme-tools.js']));
        expect(files.filter(file => /^src\/(?:stock|apply|build|drift|preview|samples|render\/.*)\.js$/.test(file))).toEqual([]);
    });

    test('a chosen theme, an override or a themed tracker counts as in use', () => {
        const settings = () => structuredClone(DEFAULTS);
        expect(themesInUse(settings())).toBe(false);
        expect(themesInUse({ ...settings(), overrides: { [id]: 'stock' } })).toBe(false);
        expect(themesInUse({ ...settings(), theme: THEMES[0].slug })).toBe(true);
        expect(themesInUse({ ...settings(), overrides: { [id]: THEMES[0].slug } })).toBe(true);
        expect(themesInUse({ ...settings(), applied: { agent: { scripts: {} } } })).toBe(true);
    });

    test('original cards never ask for the theme tools', async () => {
        await withProjection(async ({ prepareRegexDisplayProofs, setGeneratedRegexDisplayLoader }) => {
            const load = jest.fn();
            await setGeneratedRegexDisplayLoader(load);
            await prepareRegexDisplayProofs(stock);
            expect(load).not.toHaveBeenCalled();
        });
    });

    test('a saved themed card waits for the theme tools, before or after the extension starts', async () => {
        expect(custom.length).toBeGreaterThan(0);
        for (const early of [true, false]) {
            await withProjection(async ({ prepareRegexDisplayProofs, setGeneratedRegexDisplayLoader, setGeneratedRegexDisplayVerifier }) => {
                const load = jest.fn(async () => setGeneratedRegexDisplayVerifier(() => true));
                if (early) await prepareRegexDisplayProofs(custom);
                await setGeneratedRegexDisplayLoader(load);
                expect(load).toHaveBeenCalledTimes(early ? 1 : 0);
                await prepareRegexDisplayProofs(custom);
                expect(load).toHaveBeenCalledTimes(1);
            });
        }
    });

    test('a failed load is tried again for the next card', async () => {
        await withProjection(async ({ prepareRegexDisplayProofs, setGeneratedRegexDisplayLoader }) => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const load = jest.fn(async () => { throw new Error('offline'); });
            await setGeneratedRegexDisplayLoader(load);
            await prepareRegexDisplayProofs(custom);
            await prepareRegexDisplayProofs(custom);
            expect(load).toHaveBeenCalledTimes(2);
            warn.mockRestore();
        });
    });
});
