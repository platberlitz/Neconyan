import { expect, test } from '@jest/globals';
import { fileURLToPath } from 'node:url';
import { parse } from '@adobe/css-tools';
import { minifyCss, optimizeAsset } from '../scripts/build-frontend-assets.js';

test('built CSS preserves descendant pseudo-classes, ear positioning and media rules', () => {
    const source = `
        body.neconyan :is(#chat,#sheld) { background: transparent; }
        .neconyan-whiskers :is(.neconyan-cat-head,.neconyan-cat-tail) { position: absolute; }
        @media (max-width: 768px) { body.neconyan :is(button,select) { min-height: 44px; } }
        .panel { height: calc(100dvh - 48px); }
    `;
    const rules = css => parse(css).stylesheet.rules.map(rule => rule.type === 'media'
        ? { media: rule.media, rules: rule.rules.map(entry => ({ selectors: entry.selectors, values: entry.declarations.map(value => [value.property, value.value]) })) }
        : { selectors: rule.selectors, values: rule.declarations.map(value => [value.property, value.value]) });
    expect(rules(minifyCss(source))).toEqual(rules(source));
});

test('minifyCss preserves spaces and punctuation inside quoted strings while minifying around them', () => {
    expect(minifyCss('.a { content: \'~ \'; } .b { content: \' ~\'; }'))
        .toBe('.a{content: \'~ \'}.b{content: \' ~\'}');
    expect(minifyCss('.a { content: \'> \'; } .b { content: \', \'; } .c { content: "=> "; }'))
        .toBe('.a{content: \'> \'}.b{content: \', \'}.c{content: "=> "}');
    expect(minifyCss('.a { content: "a  b; } /* keep */"; color: red; }'))
        .toBe('.a{content: "a  b; } /* keep */";color: red}');
    expect(minifyCss('.a { content: "a"   "b"; }'))
        .toBe('.a{content: "a" "b"}');
    expect(minifyCss('[data-foo="a ~ b"] > .x { color: red; }'))
        .toBe('[data-foo="a ~ b"]>.x{color: red}');
    expect(minifyCss('.a { font-family: "Times New Roman", serif; }'))
        .toBe('.a{font-family: "Times New Roman",serif}');
});

test('minifyCss respects backslash escapes inside quoted strings', () => {
    expect(minifyCss('.a { content: \'it\\\'s ~ \'; }'))
        .toBe('.a{content: \'it\\\'s ~ \'}');
    expect(minifyCss('.a { content: "say \\" ~ \\""; }'))
        .toBe('.a{content: "say \\" ~ \\""}');
    expect(minifyCss('.a { content: "ends \\\\"; color: red; }'))
        .toBe('.a{content: "ends \\\\";color: red}');
    expect(minifyCss('.a { content: "line1\\\nline2"; color: red; }'))
        .toBe('.a{content: "line1\\\nline2";color: red}');
});

test('minifyCss skips backslash escapes outside strings and URLs', () => {
    expect(minifyCss('.before\\:content-\\[\\\'\\~\\ \\\'\\]::before { content: \'~ \'; }'))
        .toBe('.before\\:content-\\[\\\'\\~\\ \\\'\\]::before{content: \'~ \'}');
    expect(minifyCss('.a\\/*b { color: red; } .c { content: \'~ \'; }'))
        .toBe('.a\\/*b{color: red}.c{content: \'~ \'}');
});

test('minifyCss strips comments outside strings without corrupting following rules', () => {
    expect(minifyCss('/* don\'t break */ .a { /* url(foo */ content: \'~ \'; }'))
        .toBe('.a{content: \'~ \'}');
});

test('minifyCss handles unquoted, quoted, and commented url() tokens', () => {
    expect(minifyCss('.a { background: url(data:image/svg+xml;utf8,<svg>/*x*/</svg>); }'))
        .toBe('.a{background: url(data:image/svg+xml;utf8,<svg>/*x*/</svg>)}');
    expect(minifyCss('.a { background: URL(data:image/png;base64,abc,def); }'))
        .toBe('.a{background: URL(data:image/png;base64,abc,def)}');
    expect(minifyCss('.a { background: url(/images/cat.png); color: red; }'))
        .toBe('.a{background: url(/images/cat.png);color: red}');
    expect(minifyCss('.a { background: url("data:image/svg+xml;utf8,<svg></svg>"); }'))
        .toBe('.a{background: url("data:image/svg+xml;utf8,<svg></svg>")}');
    expect(minifyCss('.a { background: url(  "a ~ b"  ); }'))
        .toBe('.a{background: url( "a ~ b" )}');
    expect(minifyCss('.a { background: url(/* (old) */ "foo)bar.png"); } .b { content: \'~ \'; }'))
        .toBe('.a{background: url( "foo)bar.png")}.b{content: \'~ \'}');
    expect(minifyCss('.a { background: my-url( a , b ); }'))
        .toBe('.a{background: my-url( a,b )}');
});

test('minifyCss terminates cleanly on unterminated comments, strings, and url()', () => {
    expect(minifyCss('.a { color: red; } /* unterminated'))
        .toBe('.a{color: red}');
    expect(minifyCss('.a { content: \'unterminated'))
        .toBe('.a{content: \'unterminated');
    expect(minifyCss('.a { background: url(data:image/png;base64,abc'))
        .toBe('.a{background: url(data:image/png;base64,abc');
});

test('optimizeAsset preserves quoted content spaces in real stylesheets', async () => {
    const cases = [
        {
            relativePath: 'css/neconyan-chat-styles.css',
            required: ['content: \'~ \'', 'content: \' ~\''],
            forbidden: ['content: \'~\''],
        },
        {
            relativePath: 'style.css',
            required: ['content: \', \'', 'content: "=> "'],
            forbidden: [],
        },
        {
            relativePath: 'scripts/extensions/third-party/Neconyan-Terminal-UI/style.css',
            required: ['content: \'> \''],
            forbidden: [],
        },
    ];

    for (const entry of cases) {
        const warnings = [];
        const inputPath = fileURLToPath(new URL(`../public/${entry.relativePath}`, import.meta.url));
        const output = (await optimizeAsset(inputPath, entry.relativePath, '.css', warnings)).toString('utf8');
        expect(warnings).toEqual([]);
        for (const text of entry.required) {
            expect(output).toContain(text);
        }
        for (const text of entry.forbidden) {
            expect(output).not.toContain(text);
        }
    }
});
