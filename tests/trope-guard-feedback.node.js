import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareCompanionFeedback } from '../src/generation/companion-feedback.js';

const agent = { id: 'guard', name: 'Trope Guard', sourceTemplateId: 'tpl-trope-guard-companion',
    execution: 'companion', injection: { position: 0, depth: 4, role: 0, scan: false },
    companion: { feedback: { enabled: false, depth: 1 } },
    settings: {
        tropeGuardTropes: 'Possessive growling\n{{char}} calling {{user}} little one',
        tropeGuardScopedTropes: { '["character","mira.png","one"]': 'Sudden convenient amnesia' },
    } };
const source = { locator: { avatar: 'mira.png', chat: 'one' } };
const snapshot = { agents: { hiddenIds: [] }, experimentalMacroEngine: false, source };
const environment = { names: { char: 'Mira' }, evaluate: text => text.replaceAll('{{char}}', 'Mira').replaceAll('{{user}}', 'Ari') };
const run = (records, options = {}) => prepareCompanionFeedback([options.agent ?? agent], [], records, options.snapshot ?? snapshot,
    environment, [], 'normal', options.excluded ?? new Set()).extensions;

test('the ban list reaches the first reply even with companion notes switched off', () => {
    const [entry] = run([{ chat_metadata: {} }, { is_user: true, mes: 'I enter.' }]);
    assert.equal(entry.key, 'inchat_agent_companion_guard');
    assert.match(entry.content, /^\[Trope Guard - auxiliary notes\]/);
    assert.match(entry.content, /\[Trope Guard - tropes to avoid\]/);
    assert.match(entry.content, /- Possessive growling\n- Mira calling Ari little one\n- Sudden convenient amnesia/);
});

test('the latest Trope Guard note follows the ban list', () => {
    const host = { mes: 'A reply.', extra: { inChatAgentCompanionResults: { guard: { status: 'done', content: '**Verdict:** Close\n**Fresh pivots:** Let her laugh.' } } } };
    const [entry] = run([{ chat_metadata: {} }, host, { is_user: true, mes: 'Next.' }]);
    const ban = entry.content.indexOf('[Trope Guard - tropes to avoid]');
    const note = entry.content.indexOf('**Verdict:** Close');
    assert.ok(ban >= 0 && note > ban);
});

test('an opening note reaches the first reply', () => {
    const metadata = { chat_metadata: { inChatAgentPlotCompassOpeningNotes: { guard: { status: 'done', content: '**Verdict:** Clear\n**At risk:** Amnesia' } } } };
    assert.match(run([metadata, { is_user: true, mes: 'I enter.' }])[0].content, /At risk:\*\* Amnesia/);
});

test('a switched-off scope drops its tropes', () => {
    const settings = { ...agent.settings, tropeGuardEnabled: { global: false } };
    const [entry] = run([{ chat_metadata: {} }, { is_user: true, mes: 'I enter.' }], { agent: { ...agent, settings } });
    assert.doesNotMatch(entry.content, /Possessive growling/);
    assert.match(entry.content, /Sudden convenient amnesia/);
});

test('hidden or excluded Trope Guard adds nothing to the main prompt', () => {
    const records = [{ chat_metadata: {} }, { is_user: true, mes: 'I enter.' }];
    assert.equal(run(records, { snapshot: { ...snapshot, agents: { hiddenIds: ['guard'] } } }).length, 0);
    assert.equal(run(records, { excluded: new Set(['guard']) }).length, 0);
});

test('an empty list with no note adds nothing', () => {
    assert.equal(run([{ chat_metadata: {} }, { is_user: true, mes: 'I enter.' }], { agent: { ...agent, settings: {} } }).length, 0);
});
