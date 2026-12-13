import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { buildNoteEmbeds } from '../src/notebooks/embeds.js';
import { extractLinks, inlineTags } from '../src/notebooks/markdown.js';
import { buildEntry } from '../src/notebooks/note-index.js';

const CPU_LIMIT_MS = 100;
const MAX_RUNS = 3;

const renderSource = fs.readFileSync(new URL('../public/scripts/notebooks/render.js', import.meta.url), 'utf8');

function functionSource(source, name) {
    return source.match(new RegExp(`(?:export )?(?:async )?function ${name}\\([^]*?\\n}`, 'm'))[0].replace(/^export /, '');
}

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

function createTextNode(nodeValue) {
    return { nodeType: 3, nodeValue };
}

function createInputElement(tag) {
    return {
        tagName: tag.toUpperCase(),
        type: '',
        checked: false,
        disabled: false,
        attributes: {},
        setAttribute(name, value) {
            this.attributes[name] = value;
        },
        getAttribute(name) {
            return this.attributes[name];
        },
    };
}

function createListItem({ text = null, firstNode = null, classes = [] } = {}) {
    const classSet = new Set(classes);
    const childNodes = [];
    if (firstNode) childNodes.push(firstNode);
    else if (text !== null) childNodes.push(createTextNode(text));
    return {
        tagName: 'LI',
        childNodes,
        classSet,
        classList: {
            contains: name => classSet.has(name),
            add: name => classSet.add(name),
        },
        get firstChild() {
            return this.childNodes[0] ?? null;
        },
        prepend(...nodes) {
            this.childNodes.unshift(...nodes.map(node => typeof node === 'string' ? createTextNode(node) : node));
        },
    };
}

function runRestoreTaskBoxes(body, items) {
    const container = {
        ownerDocument: { createElement: createInputElement },
        querySelectorAll: selector => (selector === 'li' ? items : []),
    };
    const context = vm.createContext({
        readerControl: el => el,
        container,
        body,
    });
    vm.runInContext(functionSource(renderSource, 'restoreTaskBoxes'), context);
    vm.runInContext('restoreTaskBoxes(container, body)', context);
    return items;
}

function measureRestoreTaskBoxes(body, buildItems) {
    const context = vm.createContext({
        readerControl: el => el,
        container: null,
        body,
    });
    vm.runInContext(functionSource(renderSource, 'restoreTaskBoxes'), context);
    let lastItems = [];
    const elapsed = fastestCpuMs(() => {
        lastItems = buildItems();
        context.container = {
            ownerDocument: { createElement: createInputElement },
            querySelectorAll: selector => (selector === 'li' ? lastItems : []),
        };
        vm.runInContext('restoreTaskBoxes(container, body)', context);
    });
    return { elapsed, items: lastItems };
}

describe('Notebooks codeSpans and restoreTaskBoxes ReDoS linear-time performance', () => {
    test('extractLinks and inlineTags handle 60k hostile backtick payloads under CPU budget', () => {
        const unmatched = 'a ' + '`'.repeat(60000) + 'x [[Target]] #tag';
        for (const [name, run] of [
            ['extractLinks unmatched 60k', () => extractLinks(unmatched)],
            ['inlineTags unmatched 60k', () => inlineTags(unmatched)],
        ]) {
            const elapsed = fastestCpuMs(run);
            assert.ok(elapsed < CPU_LIMIT_MS, `${name} took ${elapsed.toFixed(2)} ms`);
        }
        assert.deepEqual(extractLinks(unmatched).map(link => link.target), ['Target']);
        assert.deepEqual(inlineTags(unmatched), ['tag']);

        const pureFence = '`'.repeat(60000);
        const pureIndented = '    ' + '`'.repeat(60000);
        for (const payload of [pureFence, pureIndented]) {
            const linksMs = fastestCpuMs(() => extractLinks(payload));
            const tagsMs = fastestCpuMs(() => inlineTags(payload));
            assert.ok(linksMs < CPU_LIMIT_MS, `pure 60k extractLinks took ${linksMs.toFixed(2)} ms`);
            assert.ok(tagsMs < CPU_LIMIT_MS, `pure 60k inlineTags took ${tagsMs.toFixed(2)} ms`);
            assert.deepEqual(extractLinks(payload), []);
            assert.deepEqual(inlineTags(payload), []);
        }

        const symmetric = '`'.repeat(30000) + '[[Inside]] #inside' + '`'.repeat(30000);
        assert.ok(fastestCpuMs(() => extractLinks(symmetric)) < CPU_LIMIT_MS);
        assert.ok(fastestCpuMs(() => inlineTags(symmetric)) < CPU_LIMIT_MS);
        assert.deepEqual(extractLinks(symmetric), []);
        assert.deepEqual(inlineTags(symmetric), []);

        const shrinkMatch = '`'.repeat(30000) + '[[Inside]] #inside' + '`'.repeat(29999);
        assert.ok(fastestCpuMs(() => extractLinks(shrinkMatch)) < CPU_LIMIT_MS);
        assert.ok(fastestCpuMs(() => inlineTags(shrinkMatch)) < CPU_LIMIT_MS);
        assert.deepEqual(extractLinks(shrinkMatch), []);
        assert.deepEqual(inlineTags(shrinkMatch), []);

        const unclosedShorter = '`'.repeat(29999) + '[[Outside]] #outside' + '`'.repeat(30000);
        assert.ok(fastestCpuMs(() => extractLinks(unclosedShorter)) < CPU_LIMIT_MS);
        assert.ok(fastestCpuMs(() => inlineTags(unclosedShorter)) < CPU_LIMIT_MS);
        assert.deepEqual(extractLinks(unclosedShorter).map(link => link.target), ['Outside']);
        assert.deepEqual(inlineTags(unclosedShorter), ['outside']);

        const staircaseParts = ['``a '.repeat(10000)];
        for (let len = 3; len <= 200; len++) staircaseParts.push('`'.repeat(len) + ' ');
        const staircase = staircaseParts.join('') + ' [[Target]] #tag';
        assert.ok(fastestCpuMs(() => extractLinks(staircase)) < CPU_LIMIT_MS);
        assert.ok(fastestCpuMs(() => inlineTags(staircase)) < CPU_LIMIT_MS);
        assert.deepEqual(extractLinks(staircase).map(link => link.target), ['Target']);
        assert.deepEqual(inlineTags(staircase), ['tag']);
    });

    test('insideSpan avoids quadratic slowdown with 15k code spans and 15k links or tags', () => {
        const manyLinks = '`a` '.repeat(15000) + '[[Target]] '.repeat(15000);
        const linksMs = fastestCpuMs(() => extractLinks(manyLinks));
        assert.ok(linksMs < CPU_LIMIT_MS, `15k spans + 15k links took ${linksMs.toFixed(2)} ms`);
        assert.equal(extractLinks(manyLinks).length, 15000);

        const manyTags = '`a` '.repeat(15000) + '#tag '.repeat(15000);
        const tagsMs = fastestCpuMs(() => inlineTags(manyTags));
        assert.ok(tagsMs < CPU_LIMIT_MS, `15k spans + 15k tags took ${tagsMs.toFixed(2)} ms`);
        assert.deepEqual(inlineTags(manyTags), ['tag']);
    });

    test('buildEntry and buildNoteEmbeds process 60k hostile backticks under CPU budget', () => {
        const hostileText = 'a ' + '`'.repeat(60000) + 'x\n![[Target]] #tag';
        const targetEntry = buildEntry('target', 'Target.md', 'Target body', 'hash-target');

        const entryMs = fastestCpuMs(() => buildEntry('source', 'Source.md', hostileText, 'hash-source'));
        assert.ok(entryMs < CPU_LIMIT_MS, `buildEntry took ${entryMs.toFixed(2)} ms`);

        const sourceEntry = buildEntry('source', 'Source.md', hostileText, 'hash-source');
        assert.deepEqual(sourceEntry.tags, ['tag']);
        assert.deepEqual(sourceEntry.links.map(link => link.target), ['Target']);

        const draftText = `${hostileText}\n`;
        const embedsMs = fastestCpuMs(() => buildNoteEmbeds([sourceEntry, targetEntry], {
            sourceId: 'source',
            text: draftText,
            canRead: () => true,
        }));
        assert.ok(embedsMs < CPU_LIMIT_MS, `buildNoteEmbeds took ${embedsMs.toFixed(2)} ms`);

        const resolved = buildNoteEmbeds([sourceEntry, targetEntry], {
            sourceId: 'source',
            text: draftText,
            canRead: () => true,
        });
        assert.equal(resolved.status, 'success');
        assert.equal(resolved.embeds.length, 1);
        assert.equal(resolved.embeds[0].status, 'rendered');
        assert.equal(resolved.embeds[0].text, 'Target body');
    });

    test('restoreTaskBoxes handles 60k blank and whitespace lines under CPU budget', () => {
        const cases = [
            {
                name: '60k LF',
                body: '\n'.repeat(60000) + '- [x] done',
                itemText: '[x] done',
                checked: true,
                label: 'Done',
                stripped: 'done',
            },
            {
                name: '60k space+LF',
                body: ' \n'.repeat(60000) + '- [x] done',
                itemText: '[x] done',
                checked: true,
                label: 'Done',
                stripped: 'done',
            },
            {
                name: '60k space+tab+CRLF',
                body: ' \t\r\n'.repeat(60000) + '1. [X] done',
                itemText: '[X] done',
                checked: true,
                label: 'Done',
                stripped: 'done',
            },
            {
                name: '60k U+2028',
                body: '\u2028'.repeat(60000) + '* [ ] todo',
                itemText: '[ ] todo',
                checked: false,
                label: 'Not done',
                stripped: 'todo',
            },
            {
                name: 'dash + 60k LF',
                body: '-' + '\n'.repeat(60000) + 'a\n- [x] tail',
                itemText: '[x] tail',
                checked: true,
                label: 'Done',
                stripped: 'tail',
            },
            {
                name: '30k dash+space+LF',
                body: '- \n'.repeat(30000) + '+ [x] ok',
                itemText: '[x] ok',
                checked: true,
                label: 'Done',
                stripped: 'ok',
            },
        ];

        for (const item of cases) {
            const { elapsed, items } = measureRestoreTaskBoxes(item.body, () => [createListItem({ text: item.itemText })]);
            assert.ok(elapsed < CPU_LIMIT_MS, `${item.name} took ${elapsed.toFixed(2)} ms`);
            const li = items[0];
            assert.equal(li.classSet.has('notes-task'), true);
            assert.equal(li.childNodes[0].type, 'checkbox');
            assert.equal(li.childNodes[0].checked, item.checked);
            assert.equal(li.childNodes[0].disabled, true);
            assert.equal(li.childNodes[0].getAttribute('aria-label'), item.label);
            assert.equal(li.childNodes[1].nodeValue, ' ');
            assert.equal(li.childNodes[2].nodeValue, item.stripped);
        }
    });
});

describe('Notebooks codeSpans and restoreTaskBoxes semantic parity', () => {
    test('codeSpans suppresses links and tags across single, double, triple, and asymmetric runs', () => {
        const suppressed = [
            '`[[a]]` `[b](c.md)` `#d`',
            '``[[a]]`` ``[b](c.md)`` ``#d``',
            '```[[a]]``` ```[b](c.md)``` ```#d```',
            '``[[a]]`',
            '```[[a]]``',
            '`[[a]]``[[b]]`',
            '``[[a]]`[[b]]``',
            '\\`[[a]]`',
        ];
        for (const line of suppressed) {
            assert.deepEqual(extractLinks(line), [], `expected links suppressed for: ${line}`);
            assert.deepEqual(inlineTags(line), [], `expected tags suppressed for: ${line}`);
        }

        const exposed = [
            ['`[[a]]`` #d', ['a'], ['d']],
            ['``[[a]]``` #d', ['a'], ['d']],
        ];
        for (const [line, expectedTargets, expectedTags] of exposed) {
            assert.deepEqual(extractLinks(line).map(link => link.target), expectedTargets, `exposed links: ${line}`);
            assert.deepEqual(inlineTags(line), expectedTags, `exposed tags: ${line}`);
        }
    });

    test('codeSpans preserves adjacent offsets, surrogate pairs, fences, and HTML comments', () => {
        const doc = [
            '---',
            'title: Parity',
            '---',
            '🐈 [[pre]] `[[mid]]` [[post]] #pre `#mid` #post',
            '```js',
            '[[in-fence]] #in-fence',
            '```',
            '<!--',
            '[[in-comment]] #in-comment',
            '-->',
            '[[after]] [md](note.md) #after',
        ].join('\n');

        const links = extractLinks(doc);
        assert.deepEqual(
            links.map(link => ({ kind: link.kind, target: link.target, start: link.start, end: link.end })),
            [
                { kind: 'wiki', target: 'pre', start: doc.indexOf('[[pre]]'), end: doc.indexOf('[[pre]]') + '[[pre]]'.length },
                { kind: 'wiki', target: 'post', start: doc.indexOf('[[post]]'), end: doc.indexOf('[[post]]') + '[[post]]'.length },
                { kind: 'wiki', target: 'after', start: doc.indexOf('[[after]]'), end: doc.indexOf('[[after]]') + '[[after]]'.length },
                { kind: 'markdown', target: 'note.md', start: doc.indexOf('[md](note.md)'), end: doc.indexOf('[md](note.md)') + '[md](note.md)'.length },
            ],
        );
        assert.deepEqual(inlineTags(doc), ['pre', 'post', 'after']);
    });

    test('restoreTaskBoxes preserves markers, whitespace classes, multiline tasks, non-tasks, and fallback', () => {
        const body = [
            '',
            '  - [ ] unordered dash',
            '* [x] unordered star',
            '+ [X] unordered plus',
            '1. [ ] ordered dot',
            '2) [x] ordered paren',
            '123. [X] multi digit',
            '\u00A0\v-   \t[x] non-ascii space',
            '-\n[x] multiline one',
            '-\n\n[ ] multiline two',
            '-[x] ignored no space',
            'a - [x] ignored prefix',
            '- regular bullet',
        ].join('\r\n');

        const items = [
            createListItem({ text: '[ ] unordered dash' }),
            createListItem({ text: '[x] unordered star' }),
            createListItem({ text: '[X] unordered plus' }),
            createListItem({ text: '[ ] ordered dot' }),
            createListItem({ text: '[x] ordered paren' }),
            createListItem({ text: '[X] multi digit' }),
            createListItem({ text: '[x] non-ascii space' }),
            createListItem({ text: '[x] multiline one' }),
            createListItem({ text: '[ ] multiline two' }),
            createListItem({ text: 'regular bullet' }),
            createListItem({ firstNode: { nodeType: 1 }, classes: ['task-list-item'] }),
            createListItem({ text: '[X] extra fallback' }),
        ];

        runRestoreTaskBoxes(body + '\n\u2028- [x] task-list-item\n\u2029', items);

        const expectedChecked = [false, true, true, false, true, true, true, true, false, null, true, true];
        for (let i = 0; i < items.length; i++) {
            const li = items[i];
            if (expectedChecked[i] === null) {
                assert.equal(li.classSet.has('notes-task'), false, `item ${i} should remain non-task`);
                assert.equal(li.childNodes[0].nodeValue, 'regular bullet');
                continue;
            }
            assert.equal(li.classSet.has('notes-task'), true, `item ${i} missing notes-task`);
            assert.equal(li.childNodes[0].type, 'checkbox');
            assert.equal(li.childNodes[0].checked, expectedChecked[i], `item ${i} checked mismatch`);
            assert.equal(li.childNodes[0].disabled, true);
            assert.equal(li.childNodes[0].getAttribute('aria-label'), expectedChecked[i] ? 'Done' : 'Not done');
        }
        assert.equal(items[0].childNodes[2].nodeValue, 'unordered dash');
        assert.equal(items[10].childNodes.length, 3);
        assert.equal(items[11].childNodes[2].nodeValue, 'extra fallback');
    });
});
