import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isScopedSettingsRead } from './chat-scroll-regression-helpers.js';

const testsDirectory = new URL('./', import.meta.url);
const read = name => readFileSync(new URL(name, testsDirectory), 'utf8');

const request = body => ({ postDataJSON: () => body });
const unreadable = () => ({ postDataJSON: () => { throw new SyntaxError('Unexpected end of JSON input'); } });

// These handlers keep a hand-written check of the same request body fields.
const inlineGuards = new Map([
    ['neconyan-assistant-knowledge.e2e.js', 'body.extensionSettings || body.sections || body.settingsOnly'],
    ['neconyan-character-folder-tabs.e2e.js', 'request?.settingsOnly || request?.extensionSettings || (request?.sections && !request.sections.includes(\'settings\'))'],
]);

/** Lines of the callback passed to `page.route`, from its opening line to its closing brace. */
function handlerBlock(lines, start) {
    let depth = 0;
    let opened = false;
    for (let index = start; index < lines.length; index++) {
        depth += (lines[index].match(/\{/g) ?? []).length - (lines[index].match(/\}/g) ?? []).length;
        if (lines[index].includes('{')) opened = true;
        if (opened && depth <= 0) return lines.slice(start, index + 1).join('\n');
    }
    assert.fail(`route handler at line ${start + 1} never closes`);
}

function fetchedSettingsHandlers() {
    const handlers = [];
    const files = readdirSync(testsDirectory).filter(name => name.endsWith('.js') && !name.endsWith('.node.js'));
    for (const file of files) {
        const lines = read(file).split('\n');
        lines.forEach((line, index) => {
            const registers = line.includes('route(\'**/api/settings/get\',');
            const matchesPath = /=== '\/api\/settings\/get'\) \{\s*$/.test(line);
            if (!registers && !matchesPath) return;
            const block = handlerBlock(lines, index);
            if (block.includes('route.fetch(')) handlers.push({ file, line: index + 1, block });
        });
    }
    return handlers;
}

test('isScopedSettingsRead names the reads the server answers without the settings document', () => {
    // The app's boot read, which every settings mock edits.
    assert.equal(isScopedSettingsRead(request({})), false);
    assert.equal(isScopedSettingsRead(request(null)), false);
    assert.equal(isScopedSettingsRead(unreadable()), false);
    // Extensions reread their own saved blocks after every save.
    assert.equal(isScopedSettingsRead(request({ extensionSettings: ['dialogue-colors', 'regex'] })), true);
    assert.equal(isScopedSettingsRead(request({ extensionSettings: ['regex'], extensionSettingsToken: 'a'.repeat(64) })), true);
    // The Agents library and preset lists name sections that leave out the document.
    assert.equal(isScopedSettingsRead(request({ sections: ['agents'] })), true);
    assert.equal(isScopedSettingsRead(request({ sections: ['presets'] })), true);
    assert.equal(isScopedSettingsRead(request({ sections: ['worlds', 'quickReplies'] })), true);
    // These two still carry the settings document, so a mock keeps editing them.
    assert.equal(isScopedSettingsRead(request({ settingsOnly: true })), false);
    assert.equal(isScopedSettingsRead(request({ sections: ['settings'] })), false);
    assert.equal(isScopedSettingsRead(request({ sections: ['settings', 'presets'] })), false);
    // Wrong shapes are the server's to reject (HTTP 400), not a reason to skip a mock.
    assert.equal(isScopedSettingsRead(request({ extensionSettings: 'regex' })), false);
    assert.equal(isScopedSettingsRead(request({ sections: 'agents' })), false);
});

test('every settings/get mock that fetches lets scoped reads through without a fetch', () => {
    const unguarded = [];
    const staleInlineGuards = [];
    for (const { file, block, line } of fetchedSettingsHandlers()) {
        const inlineGuard = inlineGuards.get(file);
        if (block.includes('isScopedSettingsRead(route.request())')) continue;
        if (inlineGuard && block.includes(inlineGuard)) continue;
        if (inlineGuard) staleInlineGuards.push(`${file}:${line}`);
        else unguarded.push(`${file}:${line}`);
    }
    assert.deepEqual(unguarded, [], 'these mocks still call route.fetch() on section and extension reads');
    assert.deepEqual(staleInlineGuards, [], 'the hand-written guard changed; move the file to the shared helper');
});

test('the shared helper itself stays in step with the server', () => {
    // src/endpoints/settings.js answers `extensionSettings`, then `settingsOnly` or `sections`.
    const server = readFileSync(new URL('../src/endpoints/settings.js', testsDirectory), 'utf8');
    assert.match(server, /const extensionNames = request\.body\?\.extensionSettings;/);
    assert.match(server, /request\.body\?\.settingsOnly === true \? \['settings'\] : request\.body\?\.sections;/);
});
