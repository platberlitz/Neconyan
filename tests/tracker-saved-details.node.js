import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const { nativeAgentDefinition } = await import('../src/generation/agent-definition.js');
const { reconcileAgentTrackerMetadata } = await import('../src/generation/agent-message-state.js');
const { findTrackerBlocks, getTrackerMetadataKey, getTrackerSavedValue, inspectTrackerState } = await import('../public/scripts/extensions/in-chat-agents/tracker-state.js');

const folder = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
const read = name => JSON.parse(fs.readFileSync(new URL(name, folder), 'utf8'));
const bundles = read('regex-bundles.json');
const savers = read('index.json')
    .filter(agent => agent.postProcess?.enabled && agent.postProcess.type === 'extract')
    .map(agent => ({ ...agent, sourceTemplateId: agent.id, regexScripts: agent.regexScripts?.length ? agent.regexScripts : bundles[agent.id] ?? [] }));

/** Trackers whose blocks each stand on their own, so a complete one counts beside an unclosed one. */
const STANDALONE = [
    'tpl-achievements-tracker',
    'tpl-event-tracker',
    'tpl-item-tracker',
    'tpl-reputation-tracker',
    'tpl-scene-tracker',
    'tpl-secrets-tracker',
    'tpl-status-tracker',
    'tpl-time-tracker',
    'tpl-world-detail',
    'tpl-drift-tracker',
    'tpl-motif-tracker',
    'tpl-omen-tracker',
    'tpl-thin-places-tracker',
    'tpl-entanglement-tracker',
    'tpl-clock-is-lying',
    'tpl-improbable-effects',
    'tpl-afflictions-blessings',
    'tpl-the-tally',
    'tpl-what-the-town-knows',
    'tpl-small-miracles',
    'tpl-thought-cabinet',
    'tpl-the-committee',
    'tpl-the-becoming',
    'tpl-doors',
    'tpl-doors-fate-checks',
    'tpl-almanac-generator',
    'tpl-the-turning',
];

const STORY = 'Rain ticks against the glass.';
const reply = (...blocks) => [STORY, ...blocks, 'Miruku sets the cup down.'].join('\n\n');

/** The saved value for a chat, which the browser and the server have to agree on. */
function saved(agent, replies) {
    const browser = [...replies].reverse().map(mes => getTrackerSavedValue(agent, mes)).find(Boolean) ?? '';
    const key = getTrackerMetadataKey(agent);
    const records = [{ chat_metadata: {} }, ...replies.map(mes => ({ mes, is_user: false }))];
    const server = reconcileAgentTrackerMetadata([nativeAgentDefinition(agent)], records);
    assert.ok(Object.hasOwn(server.variables, key), `${agent.name}: the server settles ${key}`);
    assert.equal(server.variables[key] ?? '', browser, `${agent.name}: browser and server save the same`);
    return browser;
}

/** The closed blocks an agent's own prompt shows as its format. */
function examples(agent) {
    const { tag } = inspectTrackerState(agent, agent.prompt);
    return findTrackerBlocks(agent.prompt, tag)
        .filter(block => block.complete && /^\[[^\n]+\]\n[\s\S]*\n\[\/[^\n]+\]$/.test(block.text))
        .map(block => block.text);
}

/** Every line end and every line middle at which a block can break off. */
function cuts(block) {
    const lines = block.split('\n');
    return lines.slice(0, -1).flatMap((line, index) => {
        const whole = lines.slice(0, index + 1).join('\n');
        return [whole, whole.slice(0, whole.length - Math.floor(line.length / 2))];
    });
}

test('every bundled tracker saves its complete blocks', () => {
    assert.ok(savers.length > 0);
    for (const agent of savers) {
        const blocks = examples(agent);
        assert.ok(blocks.length > 0, `${agent.name} shows its format`);
        for (const block of blocks) assert.equal(saved(agent, [reply(block)]), block, agent.name);
        assert.equal(saved(agent, [reply(...blocks)]), blocks.join('\n\n'), agent.name);
        assert.equal(saved(agent, [reply(blocks.join('\n'))]), blocks.join('\n\n'), agent.name);
        assert.equal(saved(agent, [reply(blocks[0], blocks[0])]), `${blocks[0]}\n\n${blocks[0]}`, agent.name);
        assert.equal(saved(agent, [reply(blocks[0]), reply('tracker-none'), reply()]), blocks[0], agent.name);
        assert.equal(saved(agent, [reply('tracker-none')]), '', agent.name);
    }
});

test('an unclosed block leaves the last complete value of every bundled tracker', () => {
    for (const agent of savers) {
        for (const block of examples(agent)) {
            const earlier = `${block}\n\n${block}`;
            for (const open of cuts(block)) {
                const where = `${agent.name}, cut after ${JSON.stringify(open.slice(-30))}`;
                assert.equal(saved(agent, [reply(earlier), `${STORY}\n\n${open}`]), earlier, where);
                assert.equal(saved(agent, [`${STORY}\n\n${open}`]), '', `${where}, nothing saved before`);
            }
            const open = block.slice(0, block.lastIndexOf('\n'));
            // Standalone blocks keep the complete one, a record spread over several keeps its last whole version.
            const kept = STANDALONE.includes(agent.id) ? block : '';
            assert.equal(saved(agent, [reply(earlier), reply(block, open)]), kept || earlier, `${agent.name}: complete, then unclosed`);
            assert.equal(saved(agent, [reply(earlier), reply(open, block)]), kept || earlier, `${agent.name}: unclosed, then complete`);
            assert.equal(saved(agent, [reply(block, open)]), kept, `${agent.name}: nothing saved before`);
        }
    }
});

test('only the Quest Log reads its own saved record back', () => {
    const readers = savers.filter(agent => agent.prompt.includes(getTrackerMetadataKey(agent))).map(agent => agent.id);
    assert.deepEqual(readers, ['tpl-quest-log']);
});

test('records written on one line by design still save', () => {
    for (const [id, records] of [
        ['tpl-npc-profiles', ['[NPC:REF|Fran|red scarf|wary]', '[NPC:REL|Coco|trust increased]']],
        ['tpl-the-census', ['[CENSUS:SIGHTING|Fran|red scarf|wary]', '[CENSUS:AMENDED|Coco|trust increased]']],
    ]) {
        const agent = savers.find(item => item.id === id);
        for (const record of records) assert.equal(saved(agent, [reply(record)]), record);
        assert.equal(saved(agent, [reply(...records)]), records.join('\n\n'));
    }
});

test('custom trackers keep their own formats', () => {
    const custom = (prompt, extractPattern, findRegex) => ({
        id: 'custom', name: 'Custom', category: 'custom', phase: 'both', prompt,
        postProcess: { enabled: true, type: 'extract', extractPattern, extractVariable: 'custom_data' },
        regexScripts: findRegex ? [{ id: 'custom-card', scriptName: 'Card', findRegex, replaceString: '<b>$1</b>', trimStrings: [],
            placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0 }] : [],
    });
    const mood = custom('End with [MOOD|Name|Feeling]', '\\[MOOD\\|[^\\]]*\\]', '/\\[MOOD\\|([^\\]]+)\\]/g');
    assert.equal(saved(mood, [reply('[MOOD|Kuro|calm]')]), '[MOOD|Kuro|calm]');
    assert.equal(saved(mood, [reply('[MOOD|Kuro|calm]', '[MOOD|Asa|awake]')]), '[MOOD|Kuro|calm]\n\n[MOOD|Asa|awake]');

    const plain = custom('End with Weather: what the sky does', 'Weather: [^\\n]+');
    assert.equal(saved(plain, [reply('Weather: light rain')]), 'Weather: light rain');

    const diary = custom('Use this format:\n[DIARY|Day]\nentry\n[/DIARY]', '\\[DIARY\\|[^\\]]*\\][\\s\\S]*?\\[/DIARY\\]', '/\\[DIARY\\|([^\\]]+)\\][^\\[]*(?:\\[\\/DIARY\\])?/g');
    const entry = '[DIARY|Monday]\nThe ferry came in late.\n[/DIARY]';
    assert.equal(saved(diary, [reply(entry)]), entry);
    assert.equal(saved(diary, [reply(entry), reply('[DIARY|Tuesday]\nThe fog')]), entry);
    const second = '[DIARY|Tuesday]\nThe fog lifted.\n[/DIARY]';
    assert.equal(saved(diary, [reply(entry), reply(second, '[DIARY|Wednesday]\nThe')]), second);

    const ledger = { ...diary, prompt: `${diary.prompt}\nSaved so far: {{getvar::agent_custom_data}}` };
    assert.equal(saved(ledger, [reply(entry), reply(second, '[DIARY|Wednesday]\nThe')]), entry);
});
