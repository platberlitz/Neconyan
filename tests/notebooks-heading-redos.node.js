import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { headingSections, splitNoteFrontmatter, topLevelSections } from '../public/scripts/notebooks/folding.js';
import { headingsOf, noteBody, resolveSection, scanLines, sectionBody } from '../src/notebooks/markdown.js';
import { resolveEmbedRegion } from '../src/notebooks/embeds.js';

const CPU_LIMIT_MS = 100;
const MAX_RUNS = 3;

function cpuMillis(usage) {
    return (usage.user + usage.system) / 1000;
}

function fastestCpuMs(run) {
    run();
    let fastest = Infinity;
    for (let attempt = 0; attempt < MAX_RUNS; attempt++) {
        const before = process.threadCpuUsage();
        run();
        const elapsed = cpuMillis(process.threadCpuUsage(before));
        if (elapsed < fastest) fastest = elapsed;
    }
    return fastest;
}

describe('Notebooks heading ReDoS linear-time performance', () => {
    test('headingSections handles 60k-character hostile ATX, Setext, and fence lines under CPU budget', () => {
        const cases = [
            {
                name: 'ATX 60k spaces',
                input: '# a' + ' '.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 60k tabs',
                input: '# a' + '\t'.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 30k spaces + 30k hashes',
                input: '# a' + ' '.repeat(30000) + '#'.repeat(30000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 60k hashes after space',
                input: '# a ' + '#'.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a '), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60003);
                },
            },
            {
                name: 'ATX 60k spaces + U+2028',
                input: '# ' + ' '.repeat(60000) + '\u2028\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text, '');
                },
            },
            {
                name: 'Setext = with 60k spaces',
                input: 'a' + ' '.repeat(60000) + 'b\n===\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'Setext - with 60k spaces',
                input: 'a' + ' '.repeat(60000) + 'b\n---\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 2);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'Setext = with 60k tabs',
                input: 'a' + '\t'.repeat(60000) + 'b\n===\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'Setext non-matching underline 60k = + 60k spaces + x',
                input: 'Title\n' + '='.repeat(60000) + ' '.repeat(60000) + 'x\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
            {
                name: 'Setext non-matching underline 60k - + 60k tabs + x',
                input: 'Title\n' + '-'.repeat(60000) + '\t'.repeat(60000) + 'x\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
            {
                name: 'Fence 60k backticks + U+2028',
                input: '`'.repeat(60000) + '\u2028\n# Inside\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
            {
                name: 'Fence 60k tildes + U+2028',
                input: '~'.repeat(60000) + '\u2028\n# Inside\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
        ];

        for (const item of cases) {
            const elapsed = fastestCpuMs(() => headingSections(item.input));
            assert.ok(elapsed < CPU_LIMIT_MS, `${item.name} took ${elapsed.toFixed(2)} ms`);
            item.check(headingSections(item.input));
        }
    });

    test('headingsOf handles 60k-character hostile ATX and fence lines under CPU budget', () => {
        const cases = [
            {
                name: 'ATX 60k spaces',
                input: '# a' + ' '.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.startsWith('a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 60k tabs',
                input: '# a' + '\t'.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 30k spaces + 30k hashes',
                input: '# a' + ' '.repeat(30000) + '#'.repeat(30000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.length, 60002);
                },
            },
            {
                name: 'ATX 60k hashes after space',
                input: '# a ' + '#'.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text.length, 60003);
                },
            },
            {
                name: 'ATX 60k leading spaces after #',
                input: '# ' + ' '.repeat(60000) + 'Title\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text, 'Title');
                },
            },
            {
                name: 'ATX 60k spaces + U+2028',
                input: '# ' + ' '.repeat(60000) + '\u2028\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].text, '');
                },
            },
            {
                name: 'ATX 60k spaces after ^a',
                input: '# x ^a' + ' '.repeat(60000) + 'b\n',
                check(result) {
                    assert.equal(result.length, 1);
                    assert.equal(result[0].level, 1);
                    assert.equal(result[0].blockId, null);
                    assert.equal(result[0].text.startsWith('x ^a'), true);
                    assert.equal(result[0].text.endsWith('b'), true);
                    assert.equal(result[0].text.length, 60005);
                },
            },
            {
                name: 'Fence 60k backticks + U+2028',
                input: '`'.repeat(60000) + '\u2028\n# Inside\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
            {
                name: 'Fence 60k tildes + U+2028',
                input: '~'.repeat(60000) + '\u2028\n# Inside\n',
                check(result) {
                    assert.deepEqual(result, []);
                },
            },
        ];

        for (const item of cases) {
            const elapsed = fastestCpuMs(() => headingsOf(item.input));
            assert.ok(elapsed < CPU_LIMIT_MS, `${item.name} took ${elapsed.toFixed(2)} ms`);
            item.check(headingsOf(item.input));
        }
    });

    test('sectionBody and noteBody handle 60k interior blank lines in linear time', () => {
        const bodies = [
            { name: '60k LF', body: 'a' + '\n'.repeat(60000) + 'a' },
            { name: '60k LF+space', body: 'a' + '\n '.repeat(60000) + 'a' },
            { name: '60k CRLF+tab', body: 'a' + '\r\n\t'.repeat(60000) + 'a' },
        ];

        for (const item of bodies) {
            const noteElapsed = fastestCpuMs(() => noteBody(item.body));
            assert.ok(noteElapsed < CPU_LIMIT_MS, `noteBody ${item.name} took ${noteElapsed.toFixed(2)} ms`);
            assert.equal(noteBody(item.body), item.body);

            const full = `# Heading\n\n${item.body}\n\n`;
            const [heading] = headingsOf(full);
            const sectionElapsed = fastestCpuMs(() => sectionBody(full, heading));
            assert.ok(sectionElapsed < CPU_LIMIT_MS, `sectionBody ${item.name} took ${sectionElapsed.toFixed(2)} ms`);
            assert.equal(sectionBody(full, heading), item.body);
        }
    });

    test('resolveEmbedRegion resolves 60k-space ATX and Setext headings without freezing', () => {
        const atxTitle = 'a' + ' '.repeat(60000) + 'b';
        const atxDoc = `# ${atxTitle}\nBody\n`;
        const atxElapsed = fastestCpuMs(() => resolveEmbedRegion(atxDoc, atxTitle));
        assert.ok(atxElapsed < CPU_LIMIT_MS, `resolveEmbedRegion ATX took ${atxElapsed.toFixed(2)} ms`);
        assert.equal(resolveEmbedRegion(atxDoc, atxTitle)?.text, atxDoc);

        const setextTitle = 'a' + ' '.repeat(60000) + 'b';
        const setextDoc = `${setextTitle}\n===\nBody\n`;
        const setextElapsed = fastestCpuMs(() => resolveEmbedRegion(setextDoc, setextTitle));
        assert.ok(setextElapsed < CPU_LIMIT_MS, `resolveEmbedRegion Setext took ${setextElapsed.toFixed(2)} ms`);
        assert.equal(resolveEmbedRegion(setextDoc, setextTitle)?.text, setextDoc);
    });
});

describe('Notebooks heading and body semantic parity', () => {
    test('ATX levels, leading spaces, no-space, 7+ hashes, and empty headings match across both parsers', () => {
        const lines = [
            '# One',
            '## Two',
            '### Three',
            '#### Four',
            '##### Five',
            '###### Six',
            '####### Seven',
            '#NoSpace',
            '   # ThreeSpaces',
            '    # FourSpaces',
            '\t# LeadingTab',
            '#',
            '# ',
            '#   ',
            '###',
        ];
        const source = lines.join('\n');
        const folded = headingSections(source).map(item => [item.level, item.text]);
        const md = headingsOf(source).map(item => [item.level, item.text]);
        const expected = [
            [1, 'One'],
            [2, 'Two'],
            [3, 'Three'],
            [4, 'Four'],
            [5, 'Five'],
            [6, 'Six'],
            [1, 'ThreeSpaces'],
            [1, ''],
            [1, ''],
            [1, ''],
            [3, ''],
        ];
        assert.deepEqual(folded, expected);
        assert.deepEqual(md, expected);
    });

    test('optional closing hashes and whitespace edge cases preserve exact semantics', () => {
        const cases = [
            ['# a ###', 'a'],
            ['# a ###  ', 'a'],
            ['# a###', 'a###'],
            ['# ###', '###'],
            ['#  ###  ', '###'],
            ['# a  ##  ##', 'a  ##'],
            ['# a # b', 'a # b'],
            ['# \t Title \t ## \t ', 'Title'],
            ['# Title\v###', 'Title\v###'],
            ['# Title\u00A0###', 'Title\u00A0###'],
        ];
        for (const [line, expected] of cases) {
            const folded = headingSections(line);
            const md = headingsOf(line);
            assert.equal(folded.length, 1, line);
            assert.equal(md.length, 1, line);
            assert.equal(folded[0].text, expected, `folding: ${line}`);
            assert.equal(md[0].text, expected, `markdown: ${line}`);
        }
    });

    test('block IDs preserve each parser contract', () => {
        const foldingCases = [
            ['# a ^id', 'a'],
            ['# a ^id  ', 'a'],
            ['# a\u00A0^id\u00A0', 'a'],
            ['# a ^id_1-2', 'a'],
            ['# a ^-bad', 'a'],
            ['# a ^id ###', 'a'],
            ['# a ### ^id', 'a ###'],
            ['# ^id', '^id'],
            ['a ^id\n===', 'a'],
            ['^id\n===', '^id'],
        ];
        for (const [input, expectedText] of foldingCases) {
            const [heading] = headingSections(input);
            assert.equal(heading.text, expectedText, `folding blockId: ${JSON.stringify(input)}`);
        }

        const id64 = 'a'.repeat(64);
        const id65 = 'a'.repeat(65);
        const markdownCases = [
            ['# a ^id', 'a', 'id', '^id'],
            ['# a ^id ###', 'a', 'id', '^id'],
            ['# a ### ^id', 'a ###', 'id', '^id'],
            ['# a ^id_1-2', 'a ^id_1-2', null, 'a-id1-2'],
            ['# a ^-bad', 'a ^-bad', null, 'a--bad'],
            [`# a ^${id64}`, 'a', id64, `^${id64}`],
            [`# a ^${id65}`, `a ^${id65}`, null, `a-${id65}`],
            ['# a\u00A0^id\u00A0', 'a\u00A0^id', null, 'a-id'],
        ];
        for (const [input, expectedText, expectedBlockId, expectedId] of markdownCases) {
            const [heading] = headingsOf(input);
            assert.equal(heading.text, expectedText, `markdown text: ${JSON.stringify(input)}`);
            assert.equal(heading.blockId, expectedBlockId, `markdown blockId: ${JSON.stringify(input)}`);
            assert.equal(heading.id, expectedId, `markdown id: ${JSON.stringify(input)}`);
        }
    });

    test('Setext headings in folding.js respect boundaries while headingsOf remains ATX-only', () => {
        const source = [
            'One',
            '=',
            '   Two   \t ',
            '   --- \t ',
            'Three',
            '    ===',
            '',
            '===',
            '    Indented',
            '===',
            '\tTabbed',
            '---',
            '> Quoted',
            '---',
            '- List',
            '===',
            '+ Plus',
            '===',
            '* Star',
            '===',
            'After',
            '===',
        ].join('\n');

        const folded = headingSections(source);
        assert.deepEqual(folded.map(item => [item.level, item.text]), [
            [1, 'One'],
            [2, 'Two'],
            [1, 'After'],
        ]);
        assert.equal(folded[0].offset, 0);
        assert.equal(folded[0].from, 'One\n='.length);
        assert.equal(folded[0].to, source.indexOf('After') - 1);
        assert.equal(folded[0].end, source.indexOf('After'));
        assert.equal(folded[1].offset, source.indexOf('   Two'));
        assert.equal(folded[1].from, source.indexOf('   --- \t ') + '   --- \t '.length);
        assert.equal(folded[1].to, source.indexOf('After') - 1);
        assert.equal(folded[1].end, source.indexOf('After'));

        assert.deepEqual(headingsOf(source), []);
    });

    test('line endings, BOM, frontmatter, and UTF-16 offsets stay exact', () => {
        const crOnly = '---\r\ntitle: Ignored\r\n...\r\n# One\rBody\r## Sub\rSub body\r# Two\rEnd';
        const crHeadings = headingSections(crOnly);
        assert.deepEqual(crHeadings.map(item => [item.level, item.text]), [[1, 'One'], [2, 'Sub'], [1, 'Two']]);
        assert.equal(crOnly.slice(crHeadings[0].from, crHeadings[0].to), '\rBody\r## Sub\rSub body');
        assert.equal(crHeadings[0].end, crOnly.indexOf('# Two'));

        const full = '\uFEFF--- \t\r\ntitle: Cat\r\n... \t\r\n# Alpha 🐈\r\nFirst\r\n## Beta\r\nSecond\r\n# Gamma\r\nThird';
        const front = splitNoteFrontmatter(full);
        assert.equal(front.hasFrontmatter, true);
        assert.equal(front.bodyStart, full.indexOf('# Alpha'));

        const folded = headingSections(full);
        assert.deepEqual(folded.map(item => [item.level, item.text]), [[1, 'Alpha 🐈'], [2, 'Beta'], [1, 'Gamma']]);
        assert.equal(folded[0].offset, full.indexOf('# Alpha'));
        assert.equal(folded[0].from, full.indexOf('\r\nFirst'));
        assert.equal(folded[0].to, full.indexOf('\r\n# Gamma'));
        assert.equal(folded[0].end, full.indexOf('# Gamma'));
        assert.deepEqual(topLevelSections(folded).map(item => item.text), ['Alpha 🐈', 'Gamma']);

        const md = headingsOf(full);
        assert.deepEqual(md.map(item => ({
            level: item.level,
            text: item.text,
            start: item.start,
            lineEnd: item.lineEnd,
            bodyStart: item.bodyStart,
            end: item.end,
            path: item.path,
            id: item.id,
        })), [
            {
                level: 1,
                text: 'Alpha 🐈',
                start: full.indexOf('# Alpha'),
                lineEnd: full.indexOf('\r\nFirst') + 1,
                bodyStart: full.indexOf('First'),
                end: full.indexOf('# Gamma'),
                path: ['Alpha 🐈'],
                id: 'alpha',
            },
            {
                level: 2,
                text: 'Beta',
                start: full.indexOf('## Beta'),
                lineEnd: full.indexOf('\r\nSecond') + 1,
                bodyStart: full.indexOf('Second'),
                end: full.indexOf('# Gamma'),
                path: ['Alpha 🐈', 'Beta'],
                id: 'alpha/beta',
            },
            {
                level: 1,
                text: 'Gamma',
                start: full.indexOf('# Gamma'),
                lineEnd: full.indexOf('\r\nThird') + 1,
                bodyStart: full.indexOf('Third'),
                end: full.length,
                path: ['Gamma'],
                id: 'gamma',
            },
        ]);
    });

    test('fenced code blocks and HTML comments respect nesting, info strings, and indentation', () => {
        const source = [
            '   ```js',
            '# Hidden 1',
            '~~~',
            '``',
            '```` not-a-close',
            '   ````   ',
            '# Visible 1',
            '    ```',
            '# Visible 2 (4-space fence ignored)',
            '```inline `backtick` info',
            '# Visible 3 (backtick in backtick info string does not open fence)',
            '~~~tilde~info',
            '# Hidden 2 (tilde in tilde info string opens fence)',
            '~~~~   ',
            '# Visible 4',
            '  <!--',
            '# Hidden by comment in markdown.js',
            '-->',
            '# Visible 5',
            '~~~~',
            '# Hidden 3 (unclosed tilde fence)',
        ].join('\n');

        assert.deepEqual(
            headingSections(source).map(item => item.text),
            [
                'Visible 1',
                'Visible 2 (4-space fence ignored)',
                'Visible 3 (backtick in backtick info string does not open fence)',
                'Visible 4',
                'Hidden by comment in markdown.js',
                'Visible 5',
            ],
        );

        assert.deepEqual(
            headingsOf(source).map(item => item.text),
            [
                'Visible 1',
                'Visible 2 (4-space fence ignored)',
                'Visible 3 (backtick in backtick info string does not open fence)',
                'Visible 4',
                'Visible 5',
            ],
        );

        const scanned = scanLines('  <!--\ninside\n-->\nafter');
        assert.deepEqual(scanned.map(line => line.kind), ['comment', 'comment', 'comment', 'text']);
    });

    test('sectionBody and noteBody trim newline-delimited edge blank lines without altering interior or space-only lines', () => {
        assert.equal(noteBody('\n  \n\t\r\n'), '');
        assert.equal(noteBody('   '), '   ');
        assert.equal(noteBody('  \n  '), '  ');
        assert.equal(noteBody('---\ntitle: Test\n---\n \t\r\n\nLine 1  \n\n \t\nLine 2\t\r\n\t \r\n'), 'Line 1  \n\n \t\nLine 2\t');

        const doc = '# Title\n \t \r\n\nAlpha  \n\n  \nBeta\n \t\n# Next\nTail';
        const resolved = resolveSection(doc, { kind: 'heading', path: ['Title'] });
        assert.equal(resolved.status, 'ok');
        assert.equal(sectionBody(doc, resolved.heading), 'Alpha  \n\n  \nBeta');

        const blankSectionDoc = '# Empty\n  \r\n\t\n# Next\nBody';
        const emptySection = resolveSection(blankSectionDoc, { kind: 'heading', path: ['Empty'] });
        assert.equal(emptySection.status, 'ok');
        assert.equal(sectionBody(blankSectionDoc, emptySection.heading), '');
    });
});
