/* global globalThis */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, jest, test } from '@jest/globals';
import { addShowdownPatch } from '../public/scripts/util/showdown-patch.js';

globalThis.window ??= globalThis;
globalThis.document ??= { createElement: () => ({}) };

await jest.unstable_mockModule('slidetoggle', () => ({ toggle: () => {} }));
const { showdown, initLibraryShims } = await import('../public/lib.js');

function createConverterWith(showdownImpl, overrides = {}) {
    return new showdownImpl.Converter({
        emoji: true,
        literalMidWordUnderscores: true,
        parseImgDimensions: true,
        simplifiedAutoLink: false,
        strikethrough: true,
        tables: true,
        simpleLineBreaks: true,
        openLinksInNewWindow: true,
        ...overrides,
    });
}

function createConverter(overrides = {}) {
    return createConverterWith(showdown, overrides);
}

function loadUnpatchedShowdown() {
    const require = createRequire(new URL('../package.json', import.meta.url));
    const showdownPath = require.resolve('showdown');
    const src = fs.readFileSync(showdownPath, 'utf8');
    const mod = { exports: {} };
    vm.runInNewContext(src, { module: mod, exports: mod.exports });
    return mod.exports;
}

function createSubParserGlobals() {
    return {
        gUrls: {},
        gTitles: {},
        gDimensions: {},
        gHtmlSpans: [],
        gHtmlBlocks: [],
        hashLinkCounts: {},
        converter: { _dispatch: (_name, value) => value },
    };
}

// A busy machine can slow one run of a healthy pattern; a backtracking pattern is slow on every run.
// So the fastest of a few runs decides, in CPU time, which leaves out waiting for a turn on the processor.
// Each input is long enough to push a backtracking pattern far past the limit: shortening one can hide the fault.
// A Showdown-independent V8 regex baseline scales the limit modestly only on materially slower runners (capped at 100ms).
const CPU_LIMIT_MS = 50;
const MAX_CALIBRATED_CPU_LIMIT_MS = 100;
const CALIBRATION_FLOOR_MS = 20;
const MAX_RUNS = 3;
const CALIBRATION_SAMPLE = 'alpha beta gamma delta 12345 [ref] <tag> '.repeat(2500);
const CALIBRATION_REGEX = /\b[a-z]+\b/g;

function measureCpuMs(fn) {
    const before = process.threadCpuUsage();
    fn();
    const { user, system } = process.threadCpuUsage(before);
    return (user + system) / 1000;
}

function calibrateCpuLimitMs() {
    const runWorkload = () => {
        let total = 0;
        for (let i = 0; i < 5; i++) {
            total += CALIBRATION_SAMPLE.replace(CALIBRATION_REGEX, match => match.toUpperCase()).length;
        }
        return total;
    };
    runWorkload();
    let fastestBaseline = Infinity;
    for (let run = 0; run < MAX_RUNS; run++) {
        fastestBaseline = Math.min(fastestBaseline, measureCpuMs(runWorkload));
    }
    if (fastestBaseline <= CALIBRATION_FLOOR_MS) {
        return CPU_LIMIT_MS;
    }
    return Math.min(MAX_CALIBRATED_CPU_LIMIT_MS, Math.round(CPU_LIMIT_MS * (fastestBaseline / CALIBRATION_FLOOR_MS)));
}

const EFFECTIVE_CPU_LIMIT_MS = calibrateCpuLimitMs();

function fastestCpuMs(parse) {
    let fastest = Infinity;
    for (let run = 0; run < MAX_RUNS; run++) {
        const elapsed = measureCpuMs(parse);
        if (elapsed < fastest) {
            fastest = elapsed;
        }
        // Stop once it is within the limit, or so far over it that a busy machine cannot be the reason.
        if (fastest < EFFECTIVE_CPU_LIMIT_MS || fastest > 1000) break;
    }
    return fastest;
}

describe('Showdown shared parser ReDoS mitigation and Markdown compatibility', () => {
    const converter = createConverter();
    converter.makeHtml('warmup');

    const distinctUnusedDefs = count => Array.from({ length: count }, (_, i) => `[id${i}]: https://example.com/${i}`).join('\n');

    test.each([
        ['auditor parens payload', '[a](' + '()'.repeat(10000) + ' '],
        ['GHSA-rmmh-p597-ppvv unclosed brackets', '['.repeat(20000)],
        ['GHSA-rmmh-p597-ppvv nested unclosed brackets', '[[a]'.repeat(8000)],
        ['inline link single closing parenthesis between open parens', '[a](' + '('.repeat(8000) + ')' + '('.repeat(8000) + ' '],
        ['inline image single closing parenthesis between open parens', '![a](' + '('.repeat(8000) + ')' + '('.repeat(8000) + ' '],
        ['repeated single-quoted unclosed link titles', '[a](u \'a'.repeat(5000)],
        ['angle-bracket link with repeated paren-quote pairs', '[a](<' + '(\''.repeat(16000) + '>)'],
        ['repeated incomplete base64 image prefixes', '![a](data:a/'.repeat(4000)],
        ['repeated unclosed reference link definition lines', '\n[a'.repeat(8000)],
        ['incomplete base64 reference link definition reaching callback', '[id]\n[id]: data:' + 'a/'.repeat(16000)],
        ['stripLinkDefinitions adjacent horizontal whitespace', '[a]:' + ' '.repeat(600) + 'u' + ' '.repeat(600) + 'x\n'],
        ['stripLinkDefinitions ambiguous title quotes', '[a]: u' + ' '.repeat(2000) + '"' + '"'.repeat(20000) + 'x\n'],
        ['stripLinkDefinitions base64 ambiguous title quotes', '[a]: data:a/b;base64,AA' + ' '.repeat(2000) + '"' + '"'.repeat(20000) + 'x\n'],
        ['stripLinkDefinitions trailing double closing angle brackets', '[a]: ' + '"'.repeat(10000) + '>>\n'],
        ['stripLinkDefinitions repeated identical reference definitions', '[a]: u\n'.repeat(4500)],
        ['stripLinkDefinitions repeated distinct unused reference definitions', distinctUnusedDefs(3000)],
        ['repeated unclosed tags', '<a '.repeat(2000)],
        ['repeated unclosed angle-bracket link URLs', '[a](<u'.repeat(6000)],
        ['long space run on one line', 'a' + ' '.repeat(60000) + 'b\n'],
        ['long tab run on one line', 'a' + '\t'.repeat(20000) + 'b\n'],
        ['ATX heading with long spaces before text', '# a' + ' '.repeat(60000) + 'b\n'],
        ['ATX heading with long hashes before text', '# a' + '#'.repeat(60000) + 'b\n'],
        ['ATX heading with long tabs before text', '# a' + '\t'.repeat(20000) + 'b\n'],
        ['Setext H1-like underline with long spaces', 'a\n' + '='.repeat(30000) + ' '.repeat(30000) + 'x\n'],
        ['Setext H2-like underline with long spaces', 'a\n' + '-'.repeat(30000) + ' '.repeat(30000) + 'x\n'],
    ])('converts hostile input within calibrated CPU budget: %s', (_label, input) => {
        let html;
        const cpuMs = fastestCpuMs(() => { html = converter.makeHtml(input); });
        expect(typeof html).toBe('string');
        expect(cpuMs).toBeLessThan(EFFECTIVE_CPU_LIMIT_MS);
    });

    test.each([
        ['long space run without hard break', 'a' + ' '.repeat(60000) + 'b\n'],
        ['ATX heading with long spaces', '# a' + ' '.repeat(60000) + 'b\n'],
    ])('converts hostile input with simpleLineBreaks false within calibrated CPU budget: %s', (_label, input) => {
        const vanillaConverter = createConverter({ simpleLineBreaks: false });
        vanillaConverter.makeHtml('warmup');
        let html;
        const cpuMs = fastestCpuMs(() => { html = vanillaConverter.makeHtml(input); });
        expect(typeof html).toBe('string');
        expect(cpuMs).toBeLessThan(EFFECTIVE_CPU_LIMIT_MS);
    });

    test.each([
        ['escapeSpecialCharsWithinTagAttributes', 'open tag and spaces', '<a' + ' '.repeat(60000)],
        ['stripLinkDefinitions', 'adjacent horizontal whitespace', '[a]:' + ' '.repeat(2000) + 'u' + ' '.repeat(2000) + 'x\n'],
        ['stripLinkDefinitions', 'ambiguous title quotes', '[a]: u' + ' '.repeat(6000) + '"' + '"'.repeat(6000) + 'x\n'],
        ['stripLinkDefinitions', 'base64 ambiguous title quotes', '[a]: data:a/b;base64,AA' + ' '.repeat(4000) + '"' + '"'.repeat(4000) + 'x\n'],
        ['stripLinkDefinitions', 'repeated distinct unused reference definitions', distinctUnusedDefs(6000)],
        ['headers', 'long space run on one line', 'a' + ' '.repeat(60000) + 'b\n'],
        ['headers', 'long tab run on one line', 'a' + '\t'.repeat(60000) + 'b\n'],
        ['headers', 'ATX heading with long spaces', '# a' + ' '.repeat(60000) + 'b\n'],
        ['headers', 'ATX heading with long hashes', '# a' + '#'.repeat(60000) + 'b\n'],
        ['headers', 'ATX heading without trailing newline', '# a' + ' '.repeat(60000) + 'b'],
        ['spanGamut', 'long space run without hard break', 'a' + ' '.repeat(60000) + 'b'],
    ])('runs %s alone on hostile input within calibrated CPU budget: %s', (subParserName, _label, input) => {
        const options = showdown.getDefaultOptions();
        let out;
        const cpuMs = fastestCpuMs(() => {
            const globals = createSubParserGlobals();
            out = showdown.subParser(subParserName)(input, options, globals);
        });
        expect(typeof out).toBe('string');
        expect(cpuMs).toBeLessThan(EFFECTIVE_CPU_LIMIT_MS);
    });

    test.each([
        ['long space run on one line', 'a' + ' '.repeat(60000) + 'b\n'],
        ['ATX heading with custom id and long spaces', '# {id}' + ' '.repeat(60000) + 'x\n'],
    ])('runs headers alone with smoothLivePreview and customizedHeaderId within calibrated CPU budget: %s', (_label, input) => {
        const options = {
            ...showdown.getDefaultOptions(),
            smoothLivePreview: true,
            customizedHeaderId: true,
        };
        let out;
        const cpuMs = fastestCpuMs(() => {
            const globals = createSubParserGlobals();
            out = showdown.subParser('headers')(input, options, globals);
        });
        expect(typeof out).toBe('string');
        expect(cpuMs).toBeLessThan(EFFECTIVE_CPU_LIMIT_MS);
    });

    test('preserves valid Markdown links, titles, escapes, nested parentheses, images, tag attributes, and reference links', () => {
        initLibraryShims();
        addShowdownPatch(showdown);
        const converter = createConverter();

        expect(converter.makeHtml('[Example](https://example.com/path)'))
            .toBe('<p><a href="https://example.com/path" rel="noopener noreferrer" target="_blank">Example</a></p>');

        expect(converter.makeHtml('[Section](#overview)'))
            .toBe('<p><a href="#overview">Section</a></p>');

        expect(converter.makeHtml('[Double title](https://example.com "Bob\'s page")'))
            .toBe('<p><a href="https://example.com" title="Bob\'s page" rel="noopener noreferrer" target="_blank">Double title</a></p>');

        expect(converter.makeHtml('[Single title](https://example.com \'Say "hello"\')'))
            .toBe('<p><a href="https://example.com" title="Say &quot;hello&quot;" rel="noopener noreferrer" target="_blank">Single title</a></p>');

        expect(converter.makeHtml('[Escaped \\[brackets\\]](https://example.com/a\\(1\\)b)'))
            .toBe('<p><a href="https://example.com/a(1)b" rel="noopener noreferrer" target="_blank">Escaped [brackets]</a></p>');

        expect(converter.makeHtml('[One-level parens](./image/cat(1).png)'))
            .toBe('<p><a href="./image/cat(1).png" rel="noopener noreferrer" target="_blank">One-level parens</a></p>');

        expect(converter.makeHtml('[Multiple parens](https://example.com/a(1)/b(2))'))
            .toBe('<p><a href="https://example.com/a(1)/b(2)" rel="noopener noreferrer" target="_blank">Multiple parens</a></p>');

        expect(converter.makeHtml('[Nested parens](https://example.com/wiki/Foo_(bar_(baz)))'))
            .toBe('<p><a href="https://example.com/wiki/Foo_(bar_(baz))" rel="noopener noreferrer" target="_blank">Nested parens</a></p>');

        expect(converter.makeHtml('[Angle URL](<https://example.com/cat).png> "Angle title")'))
            .toBe('<p><a href="https://example.com/cat).png" title="Angle title" rel="noopener noreferrer" target="_blank">Angle URL</a></p>');

        expect(converter.makeHtml('[Empty angle](<> "Empty title")'))
            .toBe('<p><a href="" title="Empty title" rel="noopener noreferrer" target="_blank">Empty angle</a></p>');

        expect(converter.makeHtml('[Empty angle multi-space](<>  "Empty title")'))
            .toBe('<p><a href="" title="Empty title" rel="noopener noreferrer" target="_blank">Empty angle multi-space</a></p>');

        expect(converter.makeHtml('[Empty angle tab](<>\t"Empty title")'))
            .toBe('<p><a href="" title="Empty title" rel="noopener noreferrer" target="_blank">Empty angle tab</a></p>');

        expect(converter.makeHtml('[Empty angle trailing space](<> "Empty title" )'))
            .toBe('<p><a href="" title="Empty title" rel="noopener noreferrer" target="_blank">Empty angle trailing space</a></p>');

        expect(converter.makeHtml('[Untouched empty]()'))
            .toBe('<p>[Untouched empty]()</p>');

        expect(converter.makeHtml('[![Alt [tag]](https://example.com/img(1).png =120x* "Img title")](https://example.com/target(1) "Link title")'))
            .toBe('<p><a href="https://example.com/target(1)" title="Link title" rel="noopener noreferrer" target="_blank"><img src="https://example.com/img(1).png" alt="Alt [tag]" title="Img title" width="120" height="auto" /></a></p>');

        const b64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        expect(converter.makeHtml(`![Pixel](${b64} =16x16 'Pixel title')`))
            .toBe(`<p><img src="${b64}" alt="Pixel" title="Pixel title" width="16" height="16" /></p>`);

        expect(converter.makeHtml('<div data-x="`hello`" data-y="_ital_">text</div>'))
            .toBe('<div data-x="`hello`" data-y="_ital_">text</div>');

        const refMarkdown = [
            '[Full ref][Ref-ID]',
            '[Paren ref][Paren-ID]',
            '[Nextline ref][Next-ID]',
            '[Shortcut ref]',
            '![Ref image][Img-ID]',
            '![B64 image][B64-ID]',
            '',
            '[ref-id]: https://example.com/ref "Reference Title"',
            '[paren-id]: <https://example.com/paren> (Parenthesized Title)',
            '   [next-id]:',
            '   https://example.com/nextline',
            '   "Nextline Title"',
            '[shortcut ref]: https://example.com/shortcut \'Shortcut Title\'',
            '[img-id]: https://example.com/pic(1).png =64x48 "Image Ref Title"',
            '[b64-id]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC',
            'AAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII= =8x8 "Multiline B64"',
            '',
            '[unused-only-once]: https://example.com/unused',
        ].join('\n');
        const refHtml = converter.makeHtml(refMarkdown);
        expect(refHtml).toContain('<a href="https://example.com/ref" title="Reference Title" rel="noopener noreferrer" target="_blank">Full ref</a>');
        expect(refHtml).toContain('<a href="https://example.com/paren" title="Parenthesized Title" rel="noopener noreferrer" target="_blank">Paren ref</a>');
        expect(refHtml).toContain('<a href="https://example.com/nextline" title="Nextline Title" rel="noopener noreferrer" target="_blank">Nextline ref</a>');
        expect(refHtml).toContain('<a href="https://example.com/shortcut" title="Shortcut Title" rel="noopener noreferrer" target="_blank">Shortcut ref</a>');
        expect(refHtml).toContain('<img src="https://example.com/pic(1).png" alt="Ref image" title="Image Ref Title" width="64" height="48" />');
        expect(refHtml).toContain(`<img src="${b64}" alt="B64 image" title="Multiline B64" width="8" height="8" />`);
        expect(refHtml).toContain('[unused-only-once]:');
    });

    test('preserves Setext, ATX, CRLF/CR, escaped hashes, header ID options, and vanilla hard breaks with exact unpatched Showdown parity', () => {
        const oracleShowdown = loadUnpatchedShowdown();
        const patched = createConverter();
        const oracle = createConverterWith(oracleShowdown);

        // Setext H1 & H2
        expect(patched.makeHtml('Title\n===')).toBe('<h1 id="title">Title</h1>');
        expect(patched.makeHtml('Title\n=')).toBe('<h1 id="title">Title</h1>');
        expect(patched.makeHtml('Sub\n---')).toBe('<h2 id="sub">Sub</h2>');
        expect(patched.makeHtml('Sub\n-')).toBe('<h2 id="sub">Sub</h2>');
        expect(patched.makeHtml('Title  \t \n===  \t\nSub\t\n---\n\nMultiple  words\n===\nSecond\n---'))
            .toBe(oracle.makeHtml('Title  \t \n===  \t\nSub\t\n---\n\nMultiple  words\n===\nSecond\n---'));

        // smoothLivePreview Setext
        const smoothPatched = createConverter({ smoothLivePreview: true });
        const smoothOracle = createConverterWith(oracleShowdown, { smoothLivePreview: true });
        expect(smoothPatched.makeHtml('Title\n=')).toBe('<p>Title<br />\n=</p>');
        expect(smoothPatched.makeHtml('Sub\n-')).toBe('<p>Sub<br />\n-</p>');
        expect(smoothPatched.makeHtml('Title\n==')).toBe('<h1 id="title">Title</h1>');
        expect(smoothPatched.makeHtml('Sub\n--')).toBe('<h2 id="sub">Sub</h2>');
        expect(smoothPatched.makeHtml('Title\n=\nTitle2\n==\nSub\n-\nSub2\n--'))
            .toBe(smoothOracle.makeHtml('Title\n=\nTitle2\n==\nSub\n-\nSub2\n--'));

        // ATX #..###### and edge cases
        expect(patched.makeHtml('# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6'))
            .toBe(oracle.makeHtml('# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6'));
        expect(patched.makeHtml('## Title ##')).toBe('<h2 id="title">Title</h2>');
        expect(patched.makeHtml('## Title##')).toBe('<h2 id="title">Title</h2>');
        expect(patched.makeHtml('## Title ##  ')).toBe('<h2 id="title">Title ##</h2>');
        expect(patched.makeHtml('####### Title')).toBe('<h6 id="title"># Title</h6>');
        expect(patched.makeHtml('#\n##\n###\n# \n#  \n#   ###\n# **Bold** [Link](https://example.com)'))
            .toBe(oracle.makeHtml('#\n##\n###\n# \n#  \n#   ###\n# **Bold** [Link](https://example.com)'));

        // CRLF / CR and escaped hashes
        for (const crlfInput of [
            'Title\r\n===\r\n',
            '# ATX ##\r\n',
            'Title\r===\r',
            '\\# Not a heading',
            '# Heading \\#',
        ]) {
            expect(patched.makeHtml(crlfInput)).toBe(oracle.makeHtml(crlfInput));
        }
        expect(createConverter({ simpleLineBreaks: false }).makeHtml('foo  \r\nbar'))
            .toBe(createConverterWith(oracleShowdown, { simpleLineBreaks: false }).makeHtml('foo  \r\nbar'));

        // requireSpaceBeforeHeadingText: true vs false
        const reqSpacePatched = createConverter({ requireSpaceBeforeHeadingText: true });
        const reqSpaceOracle = createConverterWith(oracleShowdown, { requireSpaceBeforeHeadingText: true });
        expect(reqSpacePatched.makeHtml('#NoSpace')).toBe('<p>#NoSpace</p>');
        expect(reqSpacePatched.makeHtml('####### Title')).toBe('<p>####### Title</p>');
        expect(reqSpacePatched.makeHtml('# Space')).toBe('<h1 id="space">Space</h1>');
        expect(reqSpacePatched.makeHtml('# \n#  \n## \t\n#NoSpace\n# Space'))
            .toBe(reqSpaceOracle.makeHtml('# \n#  \n## \t\n#NoSpace\n# Space'));

        // headerLevelStart
        expect(createConverter({ headerLevelStart: 2 }).makeHtml('Setext\n===\n\nSetext2\n---\n\n# ATX'))
            .toBe('<h2 id="setext">Setext</h2>\n<h3 id="setext2">Setext2</h3>\n<h2 id="atx">ATX</h2>');
        expect(createConverter({ headerLevelStart: '3' }).makeHtml('Setext\n===\n\n# ATX'))
            .toBe('<h3 id="setext">Setext</h3>\n<h3 id="atx">ATX</h3>');
        expect(createConverter({ headerLevelStart: 'invalid' }).makeHtml('Setext\n===\n\n# ATX'))
            .toBe('<h1 id="setext">Setext</h1>\n<h1 id="atx">ATX</h1>');

        // noHeaderId & duplicate IDs
        expect(createConverter({ noHeaderId: true }).makeHtml('Setext\n===\n\n# ATX'))
            .toBe('<h1>Setext</h1>\n<h1>ATX</h1>');
        expect(patched.makeHtml('# Foo\n# Foo\n# Foo'))
            .toBe('<h1 id="foo">Foo</h1>\n<h1 id="foo-1">Foo</h1>\n<h1 id="foo-2">Foo</h1>');

        // customizedHeaderId (ATX strips {id}; Setext keeps {id} in visible text)
        const customPatched = createConverter({ customizedHeaderId: true });
        const customOracle = createConverterWith(oracleShowdown, { customizedHeaderId: true });
        expect(customPatched.makeHtml('# Heading {custom-id}')).toBe('<h1 id="customid">Heading</h1>');
        expect(customPatched.makeHtml('Setext {custom-id}\n===')).toBe(customOracle.makeHtml('Setext {custom-id}\n==='));
        expect(createConverter({ customizedHeaderId: true, prefixHeaderId: 'sec-' }).makeHtml('# Heading {custom-id}'))
            .toBe('<h1 id="seccustomid">Heading</h1>');

        // prefixHeaderId & rawPrefixHeaderId
        expect(createConverter({ prefixHeaderId: true }).makeHtml('# Title')).toBe('<h1 id="sectiontitle">Title</h1>');
        expect(createConverter({ prefixHeaderId: 'My Prefix: ', rawPrefixHeaderId: false }).makeHtml('# Title'))
            .toBe('<h1 id="myprefixtitle">Title</h1>');
        expect(createConverter({ prefixHeaderId: 'My Prefix: ', rawPrefixHeaderId: true }).makeHtml('# Title'))
            .toBe('<h1 id="My Prefix: title">Title</h1>');

        // ghCompatibleHeaderId & rawHeaderId
        const idCorpus = '# Hello, World! & $ ¨ "Quotes" \'Single\' / [Test]';
        expect(createConverter({ ghCompatibleHeaderId: true }).makeHtml(idCorpus))
            .toBe(createConverterWith(oracleShowdown, { ghCompatibleHeaderId: true }).makeHtml(idCorpus));
        expect(createConverter({ rawHeaderId: true }).makeHtml(idCorpus))
            .toBe(createConverterWith(oracleShowdown, { rawHeaderId: true }).makeHtml(idCorpus));

        // Long space/tab run text fidelity
        const longInline = 'a' + ' '.repeat(500) + 'b';
        const longHeading = '# a' + ' '.repeat(500) + 'b';
        expect(patched.makeHtml(longInline)).toBe(`<p>${longInline}</p>`);
        expect(patched.makeHtml(longHeading)).toBe(oracle.makeHtml(longHeading));

        // Vanilla hard breaks (simpleLineBreaks: false) vs simpleLineBreaks: true
        const vanilla = createConverter({ simpleLineBreaks: false });
        expect(vanilla.makeHtml('foo  \nbar')).toBe('<p>foo<br />\nbar</p>');
        expect(vanilla.makeHtml('foo    \nbar')).toBe('<p>foo<br />\nbar</p>');
        expect(vanilla.makeHtml('foo \nbar')).toBe('<p>foo \nbar</p>');
        expect(vanilla.makeHtml('a  \nb   \nc')).toBe('<p>a<br />\nb<br />\nc</p>');
        expect(patched.makeHtml('foo\nbar')).toBe('<p>foo<br />\nbar</p>');

        // Option matrix parity against unpatched Showdown 2.1.0 oracle
        const optionMatrix = [
            {},
            { smoothLivePreview: true, requireSpaceBeforeHeadingText: true },
            { customizedHeaderId: true, prefixHeaderId: 'My Prefix: ', rawPrefixHeaderId: true },
            { customizedHeaderId: true, prefixHeaderId: true, ghCompatibleHeaderId: true },
            { rawHeaderId: true, headerLevelStart: 2, simpleLineBreaks: false },
            { noHeaderId: true, headerLevelStart: 'invalid', simpleLineBreaks: false },
            { backslashEscapesHTMLTags: true },
        ];
        const matrixInputs = [
            'Title\n===\nSub\n---\n# H1\n###### H6\n####### H7',
            'Single Eq\n=\nSingle Dash\n-\n## Closed ##  \n#NoSpace\n#  \n##\n#',
            'Custom {my-id}\n===\n# ATX {atx-id}\n# & $ ¨ "Q" \'S\'',
            'Line one  \nLine two    \nLine three \nLine four\n\nTitle\r\n===\r\n\\# Escaped\n# Tail \\#',
            'a\tb\tc\na\t\tb\t\t\tc\n\t\t\n¨A\t¨B\t¨A¨B\n',
            '<div>hello</div>\n\n\\<div>escaped\\</div>\n\n<div markdown="1">*hi*</div>\n\n<hr />\n\n<!-- multi\ncomment -->\n\n\n\n<?php echo 1; ?>\n\n\n\n<% asp %>\n\nend',
        ];
        for (const opts of optionMatrix) {
            const pConv = createConverter(opts);
            const oConv = createConverterWith(oracleShowdown, opts);
            for (const input of matrixInputs) {
                expect(pConv.makeHtml(input)).toBe(oConv.makeHtml(input));
            }
        }
    });

    test('matches unpatched Showdown subParser("headers") directly on literal-tab inputs', () => {
        const oracleShowdown = loadUnpatchedShowdown();
        const literalTabInputs = [
            '#\t\n',
            '##\t\n',
            '##\t\t\n',
            '# Title\t##\t\n',
            'Title\t\n===\t\n',
        ];

        for (const requireSpaceBeforeHeadingText of [false, true]) {
            const patchedOpts = { ...showdown.getDefaultOptions(), requireSpaceBeforeHeadingText };
            const oracleOpts = { ...oracleShowdown.getDefaultOptions(), requireSpaceBeforeHeadingText };

            for (const input of literalTabInputs) {
                const pGlobals = createSubParserGlobals();
                const oGlobals = createSubParserGlobals();
                const pOut = showdown.subParser('headers')(input, patchedOpts, pGlobals);
                const oOut = oracleShowdown.subParser('headers')(input, oracleOpts, oGlobals);
                expect(pOut).toBe(oOut);
                expect(pGlobals.gHtmlBlocks).toEqual(oGlobals.gHtmlBlocks);
            }
        }

        const reqSpaceGlobals = createSubParserGlobals();
        const reqSpaceOut = showdown.subParser('headers')(
            '#\t\n',
            { ...showdown.getDefaultOptions(), requireSpaceBeforeHeadingText: true },
            reqSpaceGlobals,
        );
        expect(reqSpaceOut).toBe('#\t\n');
        expect(reqSpaceGlobals.gHtmlBlocks).toEqual([]);

        const doubleTabGlobals = createSubParserGlobals();
        const doubleTabOut = showdown.subParser('headers')(
            '##\t\t\n',
            { ...showdown.getDefaultOptions(), requireSpaceBeforeHeadingText: true },
            doubleTabGlobals,
        );
        expect(doubleTabOut).toBe('\n\n¨K0K\n\n');
        expect(doubleTabGlobals.gHtmlBlocks).toEqual(['<h2 id="">\t</h2>']);
    });

    test('fires detab, hashHTMLBlocks, headers, and spanGamut dispatch hooks and remains idempotent when re-patched', () => {
        const events = [];
        const converter = createConverter();
        for (const hookName of [
            'detab.before',
            'detab.after',
            'hashHTMLBlocks.before',
            'hashHTMLBlocks.after',
            'headers.before',
            'headers.after',
            'spanGamut.before',
            'spanGamut.after',
        ]) {
            converter.listen(hookName, (_evtName, text) => {
                events.push(hookName);
                return text;
            });
        }

        expect(converter.makeHtml('# Hook Title')).toBe('<h1 id="hooktitle">Hook Title</h1>');
        expect(events).toEqual([
            'detab.before',
            'detab.after',
            'hashHTMLBlocks.before',
            'hashHTMLBlocks.after',
            'headers.before',
            'spanGamut.before',
            'spanGamut.after',
            'headers.after',
            'hashHTMLBlocks.before',
            'hashHTMLBlocks.after',
        ]);

        // Re-applying addShowdownPatch must be idempotent for both functionality and linear speed
        addShowdownPatch(showdown);
        const repatched = createConverter({ simpleLineBreaks: false });
        expect(repatched.makeHtml('# Re-patched\n\nfoo  \nbar')).toBe('<h1 id="repatched">Re-patched</h1>\n<p>foo<br />\nbar</p>');

        const cpuMs = fastestCpuMs(() => repatched.makeHtml('a' + ' '.repeat(60000) + 'b\n'));
        expect(cpuMs).toBeLessThan(EFFECTIVE_CPU_LIMIT_MS);
    });
});
