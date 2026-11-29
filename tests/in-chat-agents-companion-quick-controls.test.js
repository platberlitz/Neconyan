import { describe, test, expect, jest, beforeAll } from '@jest/globals';

let agents = [];
let quick;

beforeAll(async () => {
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ translate: text => text }));
    await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
        escapeHtml: value => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;'),
    }));
    await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
        getAgents: () => agents,
        getCompanionConfig: agent => ({ includeInChatHistory: false, includeAllChatHistory: true, chatHistoryDepth: 1, dependencies: [], contextRecipientAgentIds: [], batchAgentIds: [], ...agent?.companion }),
        isCompanionAgent: agent => agent?.execution === 'companion',
    }));
    quick = await import('../public/scripts/extensions/in-chat-agents/companion/companion-quick-controls.js');
});

const companion = (id, name, companionConfig = {}, extra = {}) => ({ id, name, execution: 'companion', companion: companionConfig, ...extra });

describe('companion quick controls', () => {
    test('keeping notes switches chat history on and off', () => {
        const agent = companion('a', 'Alpha');
        expect(quick.applyCompanionQuickChange(agent, { kind: 'keep', checked: true }).companion.includeInChatHistory).toBe(true);
        expect(quick.applyCompanionQuickChange(agent, { kind: 'keep', checked: false }).companion.includeInChatHistory).toBe(false);
        expect(agent.companion).toEqual({});
    });

    test('a notes count keeps that many notes, blank keeps all, and bad values change nothing', () => {
        const agent = companion('a', 'Alpha');
        expect(quick.applyCompanionQuickChange(agent, { kind: 'depth', value: '3' }).companion).toMatchObject({ includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 3 });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'depth', value: ' ' }).companion).toMatchObject({ includeInChatHistory: true, includeAllChatHistory: true });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'depth', value: '0' })).toBeNull();
        expect(quick.applyCompanionQuickChange(agent, { kind: 'depth', value: '2.5' })).toBeNull();
    });

    test('a depth insertion switches kept notes to one block, blank clears it, and bad values change nothing', () => {
        const agent = companion('a', 'Alpha');
        expect(quick.applyCompanionQuickChange(agent, { kind: 'insertDepth', value: '3' }).companion).toMatchObject({ includeInChatHistory: true, chatHistoryPlacement: 'block', chatHistoryInsertDepth: 3 });
        expect(quick.applyCompanionQuickChange(companion('a', 'Alpha', { chatHistoryInsertDepth: 3 }), { kind: 'insertDepth', value: ' ' }).companion).toMatchObject({ chatHistoryInsertDepth: null });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'insertDepth', value: '0' }).companion).toMatchObject({ chatHistoryInsertDepth: 0 });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'insertDepth', value: '2.5' })).toBeNull();
        expect(quick.applyCompanionQuickChange(agent, { kind: 'insertDepth', value: '150' })).toBeNull();
        expect(quick.applyCompanionQuickChange(agent, { kind: 'insertDepth', value: '-1' })).toBeNull();
        expect(agent.companion).toEqual({});
    });

    test('linking replaces template references and keeps the matching switch in step', () => {
        const target = companion('b-copy', 'Beta', {}, { sourceTemplateId: 'b-template' });
        const agent = companion('a', 'Alpha', { contextRecipientAgentIds: ['b-template', 'c'], sendContextToCompanions: true });
        const linked = quick.applyCompanionQuickChange(agent, { kind: 'link', field: 'contextRecipientAgentIds', candidate: target, checked: true });
        expect(linked.companion.contextRecipientAgentIds).toEqual(['c', 'b-copy']);
        const unlinked = quick.applyCompanionQuickChange(companion('a', 'Alpha', { batchAgentIds: ['b-copy'], batch: true }), { kind: 'link', field: 'batchAgentIds', candidate: target, checked: false });
        expect(unlinked.companion).toMatchObject({ batchAgentIds: [], batch: false });
        const after = quick.applyCompanionQuickChange(agent, { kind: 'link', field: 'dependencies', candidate: target, checked: true });
        expect(after.companion).toMatchObject({ dependencies: ['b-copy'], waitForDependencies: true });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'link', field: 'unknown', candidate: target, checked: true })).toBeNull();
    });

    test('removing a dependency keeps waiting until the last link is cleared', () => {
        const target = companion('b-copy', 'Beta', {}, { sourceTemplateId: 'b-template' });
        const agent = companion('a', 'Alpha', { dependencies: ['b-template', 'b-copy', 'c'], waitForDependencies: true });
        const remaining = quick.applyCompanionQuickChange(agent, { kind: 'link', field: 'dependencies', candidate: target, checked: false });
        expect(remaining.companion).toMatchObject({ dependencies: ['c'], waitForDependencies: true });
        const cleared = quick.applyCompanionQuickChange(remaining, { kind: 'link', field: 'dependencies', candidate: companion('c', 'Gamma'), checked: false });
        expect(cleared.companion).toMatchObject({ dependencies: [], waitForDependencies: false });
        expect(agent.companion).toEqual({ dependencies: ['b-template', 'b-copy', 'c'], waitForDependencies: true });
    });

    test('describes links in plain words', () => {
        const beta = companion('b', 'Beta');
        const gamma = companion('c', 'Gamma');
        expect(quick.describeCompanionLinks(companion('a', 'Alpha', { dependencies: ['b'], contextRecipientAgentIds: ['b', 'c'] }), [beta, gamma])).toBe('Runs after Beta · Sends notes to 2');
        expect(quick.describeCompanionLinks(companion('a', 'Alpha'), [beta])).toBe('Not connected');
        expect(quick.describeCompanionLinks(companion('a', 'Alpha'), [])).toBe('No other companions yet');
    });

    test('builds controls only for companions and lists the other companions to connect', () => {
        agents = [companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 4, dependencies: ['b'] }), companion('b', 'Beta <b>'), { id: 'x', name: 'Plain', execution: 'inline' }];
        expect(quick.buildCompanionQuickControlsHtml(agents[2])).toBe('');
        quick.setCompanionLinksOpen('card', 'a', true);
        const html = quick.buildCompanionQuickControlsHtml(agents[0]);
        quick.setCompanionLinksOpen('card', 'a', false);
        expect(html).toContain('data-companion-quick="a"');
        expect(html).toContain('data-quick-keep');
        expect(html).toContain('value="4"');
        expect(html).toContain('data-quick-link="dependencies" data-candidate-id="b" checked');
        expect(html).toContain('Beta &lt;b&gt;');
        expect(html).not.toContain('data-candidate-id="x"');
        expect(html).toContain('More connection options');
    });

    test('the depth insertion control only renders when Keep in chat is enabled', () => {
        const disabled = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: false, chatHistoryInsertDepth: 5 }));
        expect(disabled).not.toContain('data-quick-insert-depth');
        const saved = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: true, chatHistoryInsertDepth: 5 }));
        expect(saved).toContain('data-quick-insert-depth');
        expect(saved).toContain('value="5"');
        const blank = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: true }));
        expect(blank).toContain('data-quick-insert-depth aria-label="Depth to insert kept notes for Alpha (blank uses the agent\'s fields)"');
        expect(blank).toContain('placeholder="Auto"');
    });

    test.each(['', '1', '2', '21'])('the standalone notes label precedes its accessible history input with value "%s"', value => {
        const agent = quick.applyCompanionQuickChange(companion('a', 'Alpha'), { kind: 'depth', value });
        const html = quick.buildCompanionQuickControlsHtml(agent);
        expect(html).toMatch(/<span data-i18n-ignore>Notes<\/span>\s*<input type="number"[^>]+data-quick-depth/);
        expect(html).toContain(`min="1" step="1" inputmode="numeric" placeholder="All" value="${value}" data-quick-depth aria-label="Notes to keep in chat history for Alpha (blank keeps all)"`);
        expect(quick.describePausedCompanionSummary(agent, [])).toBe(value ? 'Notes kept in chat: ' + value : 'Keep in chat: All');
        expect(quick.describePausedCompanionSummary(companion('a', 'Alpha'), [])).toBe('Not kept in chat');
    });

    test('folds paused companion cards into a quiet 1-line summary and expands them when enabled', () => {
        agents = [
            companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 3, dependencies: ['b'] }),
            companion('b', 'Beta'),
        ];
        const paused = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card', enabled: false });
        expect(paused).toContain('ica--companion-quick--paused');
        expect(paused).toContain('data-companion-quick-paused="true"');
        expect(paused).toContain('Notes kept in chat: 3 · Runs after Beta');
        expect(paused).not.toContain('data-quick-keep');
        expect(paused).not.toContain('ica--companion-quick-links');

        const active = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card', enabled: true });
        expect(active).not.toContain('ica--companion-quick--paused');
        expect(active).toContain('data-quick-keep');
        expect(active).toContain('ica--companion-quick-links');
    });

    test('a closed Connections panel leaves its checkbox groups out until it opens', () => {
        agents = [companion('a', 'Alpha', { dependencies: ['b'] }), companion('b', 'Beta'), companion('c', 'Gamma')];
        const html = quick.buildCompanionQuickControlsHtml(agents[0]);
        expect(html).toContain('data-quick-groups-pending');
        expect(html).not.toContain('data-quick-link=');
        expect(html).toContain('Runs after Beta');
        expect(html).toContain('More connection options');

        const groups = quick.buildCompanionQuickGroupsHtml(agents[0]);
        expect(groups.match(/data-quick-link=/g)).toHaveLength(6);
        expect(groups).toContain('data-quick-link="dependencies" data-candidate-id="b" checked');
        expect(groups).not.toContain('data-candidate-id="a"');
        expect(quick.buildCompanionQuickGroupsHtml(companion('solo', 'Solo'), [])).toContain('Make another agent a companion');
    });

    test('renders relationship tabs with connected counts, filter controls, and connected companions first', () => {
        agents = [
            companion('a', 'Alpha', { dependencies: ['z'], contextRecipientAgentIds: ['b', 'z'] }),
            companion('b', 'Beta'),
            companion('z', 'Zeta'),
        ];
        const defaultGroups = quick.buildCompanionQuickGroupsHtml(agents[0], undefined, { scope: 'card' });
        expect(defaultGroups).toContain('data-quick-tab="dependencies" aria-pressed="true"');
        expect(defaultGroups).toContain('data-quick-tab="contextRecipientAgentIds" aria-pressed="false"');
        expect(defaultGroups).toContain('data-quick-tab="batchAgentIds" aria-pressed="false"');
        expect(defaultGroups).toContain('data-quick-search');
        expect(defaultGroups).toContain('data-quick-selected-only');
        expect(defaultGroups).toContain('<fieldset class="ica--companion-quick-group" data-quick-group="dependencies">');
        expect(defaultGroups).toContain('<fieldset class="ica--companion-quick-group" data-quick-group="contextRecipientAgentIds" hidden>');

        const zetaIndex = defaultGroups.indexOf('data-quick-link="dependencies" data-candidate-id="z" checked');
        const betaIndex = defaultGroups.indexOf('data-quick-link="dependencies" data-candidate-id="b"');
        expect(zetaIndex).toBeGreaterThan(-1);
        expect(betaIndex).toBeGreaterThan(zetaIndex);

        quick.setActiveCompanionLinkField('card', 'a', 'contextRecipientAgentIds');
        expect(quick.getActiveCompanionLinkField('card', 'a')).toBe('contextRecipientAgentIds');
        const switchedGroups = quick.buildCompanionQuickGroupsHtml(agents[0], undefined, { scope: 'card' });
        expect(switchedGroups).toContain('data-quick-tab="contextRecipientAgentIds" aria-pressed="true"');
        expect(switchedGroups).toContain('<fieldset class="ica--companion-quick-group" data-quick-group="dependencies" hidden>');
        expect(switchedGroups).toContain('<fieldset class="ica--companion-quick-group" data-quick-group="contextRecipientAgentIds">');

        quick.setCompanionLinksOpen('card', 'a', false);
        expect(quick.getActiveCompanionLinkField('card', 'a')).toBe('dependencies');
    });
});
