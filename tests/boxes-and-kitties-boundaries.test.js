/* global globalThis */
import { describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsRoot = path.join(repoRoot, 'public', 'scripts');
const modeRoot = path.join(scriptsRoot, 'boxes-and-kitties');

const ALLOWED_HOST_MODULES = new Set([
    'dynamic-styles.js',
    'ui-motion.js',
    'jobs.js',
    'i18n.js',
    'low-memory-mode.js',
    'background-memory-saver.js',
    'loaded-images.js',
    'neconyan-conversation/extension-capabilities.js',
    'extensions/in-chat-agents/companion/companion-shared.js',
    'extensions/expressions/library-copy-ui.js',
    'kamige-name.js',
    'popup.js',
    'util/lorebook-fuzzy-search.js',
]);

function walk(directory) {
    if (!fs.existsSync(directory)) {
        return [];
    }
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(directory, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

const browserFiles = walk(modeRoot).filter(file => file.endsWith('.js'));
const sources = new Map(browserFiles.map(file => [file, fs.readFileSync(file, 'utf8')]));

function importSpecifiers(source) {
    const specifiers = [];
    const patterns = [
        /\bimport\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/g,
        /\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
        /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];
    for (const pattern of patterns) {
        for (const match of source.matchAll(pattern)) {
            specifiers.push(match[1]);
        }
    }
    return specifiers;
}

function relative(file) {
    return path.relative(repoRoot, file).split(path.sep).join('/');
}

function callsHostContext(source) {
    for (const match of source.matchAll(/\bgetContext\s*(?:\?\.\s*)?\(/g)) {
        const before = source.slice(Math.max(0, match.index - 40), match.index);
        const after = source.slice(match.index + match[0].length, match.index + match[0].length + 24);
        const isCanvas2d = /\.\s*$/.test(before)
            && !/\b(?:SillyTavern|window|globalThis|self)\s*\??\.\s*$/.test(before)
            && /^\s*['"]2d['"]\s*(?:,|\))/.test(after);
        if (!isCanvas2d) {
            return true;
        }
    }
    return /\bSillyTavern\s*\??\.\s*getContext\b/.test(source);
}

describe('Boxes & Kitties boundaries', () => {
    test('the browser mode exists', () => {
        expect(browserFiles.length).toBeGreaterThan(10);
        expect(browserFiles.map(relative)).toEqual(expect.arrayContaining([
            'public/scripts/boxes-and-kitties/index.js',
            'public/scripts/boxes-and-kitties/api.js',
            'public/scripts/boxes-and-kitties/views/table.js',
        ]));
    });

    test('imports only its own files and the allowed host modules', () => {
        const problems = [];
        for (const [file, source] of sources) {
            for (const specifier of importSpecifiers(source)) {
                if (!specifier.startsWith('.')) {
                    problems.push(`${relative(file)} imports a bare module ${specifier}`);
                    continue;
                }
                const target = path.resolve(path.dirname(file), specifier);
                if (target.startsWith(modeRoot + path.sep)) {
                    if (!fs.existsSync(target)) {
                        problems.push(`${relative(file)} imports a missing file ${specifier}`);
                    }
                    continue;
                }
                const hostPath = path.relative(scriptsRoot, target).split(path.sep).join('/');
                if (!ALLOWED_HOST_MODULES.has(hostPath)) {
                    problems.push(`${relative(file)} imports ${specifier}`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    test('never reaches into the chat context, host events or the server rules', () => {
        expect(callsHostContext('getContext()')).toBe(true);
        expect(callsHostContext('getContext("2d")')).toBe(true);
        expect(callsHostContext('SillyTavern.getContext()')).toBe(true);
        expect(callsHostContext('SillyTavern?.getContext?.()')).toBe(true);
        expect(callsHostContext('SillyTavern.getContext("2d")')).toBe(true);
        expect(callsHostContext('window.getContext()')).toBe(true);
        expect(callsHostContext('ST.getContext()')).toBe(true);
        expect(callsHostContext('cv.getContext("2d"); getContext()')).toBe(true);
        expect(callsHostContext('cv.getContext("2d", { willReadFrequently: true })')).toBe(false);

        const problems = [];
        for (const [file, source] of sources) {
            if (callsHostContext(source)) {
                problems.push(`${relative(file)} calls getContext()`);
            }
            for (const line of source.split('\n')) {
                if (/\beventSource\b|\bevent_types\b/.test(line) && !line.includes('APP_READY')) {
                    problems.push(`${relative(file)} uses a host event: ${line.trim()}`);
                }
            }
            if (/src\/boxes-and-kitties|\/rules\//.test(importSpecifiers(source).join('\n'))) {
                problems.push(`${relative(file)} imports server rules`);
            }
        }
        expect(problems).toEqual([]);
    });

    test('keeps dice, effect tables and odds on the server', () => {
        for (const [file, source] of sources) {
            expect({ file: relative(file), rolls: /Math\.random|crypto\.getRandomValues/.test(source) })
                .toEqual({ file: relative(file), rolls: false });
        }
    });

    test('has no text inputs, text areas or editable regions on the table', () => {
        const tableFiles = ['views/table.js', 'views/act-break.js', 'components/plaque.js', 'components/tray.js', 'components/sheet.js', 'components/clocks.js']
            .map(name => sources.get(path.join(modeRoot, ...name.split('/'))));
        for (const source of tableFiles) {
            expect(source).toBeDefined();
            expect(source).not.toMatch(/['"](?:textarea|input)['"]|contenteditable/i);
        }
    });

    test('shared helpers load under Node without a DOM', async () => {
        const sharedFiles = browserFiles.filter(file => file.includes(`${path.sep}shared${path.sep}`));
        expect(sharedFiles.length).toBeGreaterThanOrEqual(4);
        expect(globalThis.document).toBeUndefined();
        for (const file of sharedFiles) {
            const source = sources.get(file);
            expect(source).not.toMatch(/\b(?:document|window|localStorage|navigator)\b/);
            const module = await import(pathToFileURL(file).href);
            expect(Object.keys(module).length).toBeGreaterThan(0);
        }
    });

    test('reads personas without switching, saving or templating them', () => {
        const forbidden = [
            /\bsetUserAvatar\b/,
            /persona-switch/,
            /\bsubstituteParams\b/,
            /\bgetActiveConversationPersonaAppendixIds\b/,
            /power_user\.persona_description\b/,
            /\bsaveSettingsDebounced\b/,
        ];
        const serverFiles = [
            ...walk(path.join(repoRoot, 'src', 'boxes-and-kitties')),
            path.join(repoRoot, 'src', 'endpoints', 'boxes-and-kitties.js'),
            path.join(repoRoot, 'src', 'endpoints', 'boxes-and-kitties-builds.js'),
        ].filter(file => file.endsWith('.js') && fs.existsSync(file));
        const problems = [];
        for (const file of [...browserFiles, ...serverFiles]) {
            const source = sources.get(file) ?? fs.readFileSync(file, 'utf8');
            for (const pattern of forbidden) {
                if (pattern.test(source)) problems.push(`${relative(file)} uses ${pattern.source}`);
            }
        }
        for (const [file, source] of sources) {
            if (source.includes('/thumbnail?type=')) problems.push(`${relative(file)} builds a host thumbnail URL`);
        }
        expect(serverFiles.length).toBeGreaterThan(5);
        expect(problems).toEqual([]);
    });

    test('never uses the banned record word or an em dash', () => {
        const banned = new RegExp(['led', 'ger'].join(''), 'i');
        const dash = String.fromCharCode(0x2014);
        const cssRoot = path.join(repoRoot, 'public', 'css');
        const sheets = fs.readdirSync(cssRoot)
            .filter(name => /^neconyan-boxes-and-kitties(?:-[a-z]+)?\.css$/.test(name))
            .map(name => path.join(cssRoot, name));
        const content = walk(path.join(repoRoot, 'default', 'content', 'boxes-and-kitties')).filter(file => file.endsWith('.json'));
        const files = [
            ...browserFiles,
            ...walk(path.join(repoRoot, 'src', 'boxes-and-kitties')),
            path.join(repoRoot, 'src', 'endpoints', 'boxes-and-kitties.js'),
            path.join(repoRoot, 'src', 'endpoints', 'boxes-and-kitties-builds.js'),
            ...sheets,
            ...content,
            ...fs.readdirSync(path.join(repoRoot, 'tests'))
                .filter(name => name.includes('boxes-and-kitties'))
                .map(name => path.join(repoRoot, 'tests', name))
                .filter(file => fs.statSync(file).isFile()),
        ].filter(file => fs.existsSync(file));
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-battle.css');
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-audio.css');
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-play.css');
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-builder.css');
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-chatroom.css');
        expect(sheets.map(file => path.basename(file))).toContain('neconyan-boxes-and-kitties-pictures.css');
        expect(sheets).toHaveLength(12);
        expect(content.some(file => file.includes(`${path.sep}scenarios${path.sep}`))).toBe(true);
        expect(content.some(file => file.includes(`${path.sep}genres${path.sep}`))).toBe(true);
        const hits = files.filter(file => banned.test(fs.readFileSync(file, 'utf8')) || banned.test(path.basename(file)));
        expect(hits.map(relative)).toEqual([]);
        const dashes = files.filter((file) => {
            const text = fs.readFileSync(file, 'utf8');
            return text.includes(dash) || (file.endsWith('.json') && /\\u2014/i.test(text));
        });
        expect(dashes.map(relative)).toEqual([]);

        // The host catalogue already names the job and token records; only this mode's strings are checked.
        const catalogue = fs.readFileSync(path.join(repoRoot, 'public', 'locales', 'neconyan', 'en.json'), 'utf8');
        const modeLines = catalogue.split('\n').filter(line => /boxes|kitties|campaign|chronicle/i.test(line));
        expect(modeLines.filter(line => banned.test(line))).toEqual([]);
    });
});
