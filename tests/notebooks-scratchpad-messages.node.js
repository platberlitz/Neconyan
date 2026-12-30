import assert from 'node:assert/strict';
import { test } from 'node:test';

// It also points the server code at the default config, which must happen before the imports below.
import { fixture } from './roleplay-transactions-fixture.js';

const { normaliseFolder, normaliseRelativePath } = await import('../src/notebooks/paths.js');
const { validateCanvasDocument } = await import('../public/scripts/notebooks/canvas-format.js');
const web = await import('../src/scratchpad/web-search.js');

test('a refused notebook path or folder answers with a whole sentence', () => {
    const message = run => { try { run(); } catch (error) { return error.message; } return null; };
    assert.equal(message(() => normaliseRelativePath(7)), 'The path is invalid.');
    assert.equal(message(() => normaliseRelativePath('Plans/CON')), 'The path contains a name that cannot be saved.');
    assert.equal(message(() => normaliseFolder('Plans/CON')), 'The folder contains a name that cannot be saved.');
});

test('a missing search key is asked for in one sentence, alone and when a message is sent', t => {
    const { directories } = fixture(t, false, 'search-words').scope;
    const config = provider => ({ ...web.defaultWebSearchConfig(), provider });
    for (const [provider, alone] of [['brave', 'Add a Brave Search API key in Context.'], ['exa', 'Add an Exa API key in Context.'],
        ['searxng', 'Add the address of your SearXNG instance in Context.'], ['custom', 'Add your custom search address in Context.'],
        ['off', 'Choose a web search provider in Context.']]) {
        assert.equal(web.webSearchReadiness(directories, config(provider)).message, alone);
        assert.throws(() => web.planWebSearch(directories, config(provider), 'Where is the harbour?'),
            { code: 'SCRATCHPAD_WEB_SEARCH_UNCONFIGURED', message: `${alone} Or turn off Web search in the + menu.` });
    }
});

test('canvas text that is too long is refused in one sentence', () => {
    const card = extra => ({ id: 'a', x: 0, y: 0, width: 10, height: 10, ...extra });
    const refused = (nodes, message, edges = []) => assert.throws(() => validateCanvasDocument({ nodes, edges }), { code: 'CANVAS_INVALID', message });
    refused([card({ type: 'text', text: 7 })], 'The canvas card text must be text up to 2097152 characters.');
    refused([card({ type: 'file', file: 'x'.repeat(1025) })], 'The canvas file path must be text up to 1024 characters.');
    refused([card({ type: 'file', file: 'a.md', subpath: 7 })], 'The canvas heading or block must be text up to 1024 characters.');
    refused([card({ type: 'link', url: 7 })], 'The canvas link must be text up to 4096 characters.');
    refused([card({ type: 'text', text: 'a' })], 'The canvas connection label must be text up to 4096 characters.', [{ id: 'e', fromNode: 'a', toNode: 'a', label: 7 }]);
    refused([card({ type: 'group', background: 7 })], 'The canvas group background must be text up to 1024 characters.');
    refused([card({ type: 'group', label: 7 })], 'The canvas group label must be text up to 1024 characters.');
    refused([card({ id: 7, type: 'text' })], 'The canvas card ID must be text up to 128 characters.');
    refused([card({ type: 7 })], 'The canvas card type must be text up to 128 characters.');
    refused([card({ type: 'text', text: 'a' })], 'The canvas connection ID must be text up to 128 characters.', [{ id: 7, fromNode: 'a', toNode: 'a' }]);
});
