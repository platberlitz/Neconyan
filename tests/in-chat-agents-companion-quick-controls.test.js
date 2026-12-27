import { describe, test, expect, jest, beforeAll } from '@jest/globals';

let agents = [];
const excluded = new Set();
let currentLocale = 'en';
let translations = {};
let quick;

beforeAll(async () => {
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
        getCurrentLocale: () => currentLocale,
        localizeMessage: text => String(text ?? ''),
        t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
        translate: (text, key = null) => translations[key || text] ?? text,
    }));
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
        isCompanionPromptExcluded: id => excluded.has(id),
        setCompanionPromptExcluded: jest.fn(),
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

    test('links read in the current language, with names as typed and the connected mark still set', () => {
        const odd = companion('b', 'Bet${0}a <b>');
        const gamma = companion('c', 'Gamma');
        const alpha = companion('a', 'Alpha', { dependencies: ['b'], contextRecipientAgentIds: ['b', 'c'], batchAgentIds: ['c'] });
        agents = [alpha, odd, gamma];
        translations = {
            'scoped.agents.link_runs_after': 'Erst danach: ${0}',
            'scoped.agents.link_sends_notes': '${0} liest mit',
            'scoped.agents.link_shares_request': 'Zusammen mit ${0}',
            'Runs after': 'wrong', 'Sends notes to': 'wrong', 'Shares one request with': 'wrong',
            'Not connected': 'Allein', 'No other companions yet': 'Niemand da', 'Note history is off': 'Kein Verlauf',
        };
        try {
            const words = 'Erst danach: Bet${0}a <b> · 2 liest mit · Zusammen mit Gamma';
            expect(quick.describeCompanionLinks(alpha, [odd, gamma])).toBe(words);
            expect(quick.describeCompanionLinks(gamma, [odd])).toBe('Allein');
            expect(quick.describeCompanionLinks(gamma, [])).toBe('Niemand da');
            // The paused line names the links, but not that there is nobody to link.
            expect(quick.describePausedCompanionSummary(alpha, [odd, gamma])).toBe(`Kein Verlauf · ${words}`);
            expect(quick.describePausedCompanionSummary(gamma, [odd])).toBe('Kein Verlauf · Allein');
            expect(quick.describePausedCompanionSummary(gamma, [])).toBe('Kein Verlauf');

            const running = quick.buildCompanionQuickControlsHtml(alpha, { scope: 'card', enabled: true });
            expect(running).toContain('<small data-i18n-ignore>Erst danach: Bet${0}a &lt;b&gt; · 2 liest mit · Zusammen mit Gamma</small>');
            expect(running).toContain('data-connected="true"');
            expect(quick.buildCompanionQuickControlsHtml(gamma, { scope: 'card', enabled: true })).not.toContain('data-connected');
        } finally {
            translations = {};
        }
    });

    test('drawing the controls again gives the same markup and the same help ids', () => {
        agents = [companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 4 }), companion('b', 'Beta')];
        // The companion panel patches itself by comparing markup. A fresh help id on every draw made every
        // section look changed, so each one was replaced and the grip being dragged was thrown away.
        const draw = (agent, scope) => quick.buildCompanionQuickControlsHtml(agent, { scope });
        for (const scope of ['card', 'panel', 'dashboard']) {
            const first = draw(agents[0], scope);
            expect(draw(agents[0], scope)).toBe(first);
            expect(first).toContain(`id="ica--prompt-help-${scope}-a-exclude"`);
            expect(draw(companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 4 }), scope)).toBe(first);
        }
        // One agent on two surfaces, or two agents on one surface, never share a tooltip id.
        expect(draw(agents[0], 'panel')).not.toBe(draw(agents[0], 'card'));
        expect(draw(agents[1], 'panel')).not.toBe(draw(agents[0], 'panel'));
        expect(draw(agents[1], 'panel')).toContain('id="ica--prompt-help-panel-b-exclude"');
        const ids = [...draw(agents[0], 'panel').matchAll(/id="(ica--prompt-help-[^"]+)"/g)].map(match => match[1]);
        expect(ids.length).toBeGreaterThan(0);
        expect(new Set(ids).size).toBe(ids.length);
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

    test('the block depth shortcut renders with history enabled', () => {
        const disabled = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: false, chatHistoryInsertDepth: 5 }));
        expect(disabled).not.toContain('data-quick-insert-depth');
        const saved = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: true, chatHistoryInsertDepth: 5 }));
        expect(saved).toContain('data-quick-insert-depth');
        expect(saved).toContain('value="5"');
        const blank = quick.buildCompanionQuickControlsHtml(companion('a', 'Alpha', { includeInChatHistory: true }));
        expect(blank).toMatch(/<span>Block depth<\/span>\s*<input[^>]+data-quick-insert-depth/);
        expect(blank).toContain('placeholder="Auto"');
    });

    test.each(['', '1', '2', '21'])('the standalone notes label precedes its accessible history input with value "%s"', value => {
        const agent = quick.applyCompanionQuickChange(companion('a', 'Alpha'), { kind: 'depth', value });
        const html = quick.buildCompanionQuickControlsHtml(agent);
        expect(html).toMatch(/<span>How many history notes<\/span>\s*(?:<span aria-hidden="true">Latest<\/span>\s*)?<input type="number"[^>]+data-quick-depth/);
        expect(html).toContain(`min="1" step="1" inputmode="numeric" placeholder="All" value="${value}" data-quick-depth`);
        expect(quick.describePausedCompanionSummary(agent, [])).toBe(`Note history sent to the main chat model: ${value ? 'Latest ' + value : 'All'}`);
        expect(quick.describePausedCompanionSummary(companion('a', 'Alpha'), [])).toBe('Note history is off');
    });

    test('folds paused companion cards into a quiet 1-line summary and expands them when enabled', () => {
        agents = [
            companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 3, dependencies: ['b'] }),
            companion('b', 'Beta'),
        ];
        const paused = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card', enabled: false });
        expect(paused).toContain('ica--companion-quick--paused');
        expect(paused).toContain('data-companion-quick-paused="true"');
        expect(paused).toContain('Note history sent to the main chat model: Latest 3 · Runs after Beta');
        expect(paused).not.toContain('data-quick-keep');
        expect(paused).not.toContain('ica--companion-quick-links');

        const active = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card', enabled: true });
        expect(active).not.toContain('ica--companion-quick--paused');
        expect(active).toContain('data-quick-keep');
        expect(active).toContain('ica--companion-quick-links');
    });

    test('exclusion leaves independently saved history and current notes visible and disabled', () => {
        const agent = companion('tracker', 'Tracker', {
            includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 4, chatHistoryInsertDepth: 2,
            feedback: { enabled: false, depth: 3 },
        }, { category: 'tracker' });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'exclude', checked: true })).toEqual({ excluded: true });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'feedback', checked: true }).companion.feedback).toEqual({ enabled: true, depth: 3 });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'feedbackDepth', value: '10' }).companion.feedback).toEqual({ enabled: false, depth: 10 });
        expect(quick.applyCompanionQuickChange(agent, { kind: 'feedbackDepth', value: '11' })).toBeNull();
        excluded.add(agent.id);
        try {
            const html = quick.buildCompanionQuickControlsHtml(agent);
            expect(html).toContain('data-quick-exclude checked>');
            expect(html).toContain('Nothing is sent to the main chat model');
            expect(html).toContain('Send tracker history');
            expect(html).toContain('data-quick-keep checked disabled');
            expect(html).toContain('value="4" data-quick-depth disabled');
            expect(html).toContain('<span aria-hidden="true">Latest</span>');
            expect(html).toContain('value="2" data-quick-insert-depth disabled');
            expect(html).toContain('data-quick-feedback disabled');
            expect(html).toContain('value="3" data-quick-feedback-depth disabled');
            expect(quick.describePausedCompanionSummary(agent, [])).toBe('Nothing is sent to the main chat model');
        } finally {
            excluded.delete(agent.id);
        }
    });

    test('shows All without overwriting a saved or edited bounded count', () => {
        const input = { value: '4', addEventListener: jest.fn() };
        const all = { checked: true };
        const latest = { hidden: false };
        const count = quick.prepareCompanionHistoryCount(input, all, latest);
        const rememberInput = input.addEventListener.mock.calls[0][1];

        count.sync();
        expect(latest.hidden).toBe(true);
        expect(input.value).toBe('');
        expect(count.read()).toBe('4');
        all.checked = false;
        count.sync();
        expect(latest.hidden).toBe(false);
        expect(input.value).toBe('4');
        input.value = '7';
        rememberInput();
        all.checked = true;
        count.sync();
        expect(input.value).toBe('');
        expect(count.read()).toBe('7');
        count.write(5);
        expect(count.read()).toBe('5');
        all.checked = false;
        count.sync();
        expect(input.value).toBe('5');
    });

    test('the panel remembers its prompt disclosure by companion without opening Connections or saving settings', () => {
        const alpha = companion('panel-alpha', 'Alpha', { includeInChatHistory: true, chatHistoryDepth: 5 });
        const beta = companion('panel-beta', 'Beta');
        agents = [alpha, beta];
        const settings = '[data-quick-prompt-settings]';
        const connections = '.ica--companion-quick-links';
        const nativeDetails = global.HTMLDetailsElement;
        class Details {
            constructor(agentId, selector, open) {
                this.agentId = agentId;
                this.selector = selector;
                this.open = open;
            }
            matches(selector) { return this.selector === selector; }
            closest() { return { getAttribute: () => this.agentId }; }
            querySelector() { return null; }
        }
        const listeners = new Map();
        const root = { dataset: {}, addEventListener: (name, handler) => listeners.set(name, handler) };
        const save = jest.fn();
        const refreshPromptControls = jest.fn();
        const panelHtml = agent => quick.buildCompanionQuickControlsHtml(agent, { scope: 'panel' });
        const promptDisclosure = /<details[^>]+data-quick-prompt-settings(?: open)?>/;
        const readDisclosure = agent => panelHtml(agent).match(promptDisclosure)?.[0];

        global.HTMLDetailsElement = Details;
        try {
            quick.bindCompanionQuickControls(root, { scope: 'panel', save, refreshPromptControls });
            expect(readDisclosure(alpha)).toMatch(/data-quick-prompt-settings>$/);
            expect(panelHtml(alpha)).toContain('aria-label="Sent to the main chat model">Sent to the main chat model</summary>');
            expect(quick.buildCompanionQuickControlsHtml(alpha)).not.toContain('data-quick-prompt-settings');
            expect(quick.buildCompanionQuickControlsHtml(alpha, { scope: 'dashboard' })).not.toContain('data-quick-prompt-settings');

            listeners.get('toggle')({ target: new Details(alpha.id, settings, true) });
            expect(readDisclosure(alpha)).toMatch(/data-quick-prompt-settings open>$/);
            expect(readDisclosure(beta)).toMatch(/data-quick-prompt-settings>$/);
            expect(quick.isCompanionLinksOpen('panel', alpha.id)).toBe(false);

            listeners.get('toggle')({ target: new Details(alpha.id, connections, true) });
            listeners.get('toggle')({ target: new Details(alpha.id, settings, false) });
            expect(readDisclosure(alpha)).toMatch(/data-quick-prompt-settings>$/);
            expect(quick.isCompanionLinksOpen('panel', alpha.id)).toBe(true);
            expect(alpha.companion.chatHistoryDepth).toBe(5);
            expect(save).not.toHaveBeenCalled();
            expect(refreshPromptControls).not.toHaveBeenCalled();
        } finally {
            quick.setCompanionLinksOpen('panel', alpha.id, false);
            if (nativeDetails) global.HTMLDetailsElement = nativeDetails;
            else delete global.HTMLDetailsElement;
        }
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

    test('describePausedCompanionSummary pluralises note history counts per active locale', () => {
        const one = companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 1 });
        const five = companion('a', 'Alpha', { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryDepth: 5 });
        try {
            expect(quick.describePausedCompanionSummary(one, [])).toBe('Note history sent to the main chat model: Latest 1');
            expect(quick.describePausedCompanionSummary(five, [])).toBe('Note history sent to the main chat model: Latest 5');

            currentLocale = 'fr-fr';
            translations = {
                'Note history sent to the main chat model: ${0}': 'Historique des notes dans le prompt : ${0}',
                'scoped.count.ica_latest_notes_one': 'La dernière (${0})',
                'scoped.count.ica_latest_notes_other': 'Les ${0} dernières',
            };
            expect(quick.describePausedCompanionSummary(one, [])).toBe('Historique des notes dans le prompt : La dernière (1)');
            expect(quick.describePausedCompanionSummary(five, [])).toBe('Historique des notes dans le prompt : Les 5 dernières');

            currentLocale = 'de-de';
            translations = {
                'Note history sent to the main chat model: ${0}': 'Notizverlauf im Prompt: ${0}',
                'scoped.count.ica_latest_notes_one': 'Die neueste Notiz (${0})',
                'scoped.count.ica_latest_notes_other': 'Die neuesten ${0} Notizen',
            };
            expect(quick.describePausedCompanionSummary(one, [])).toBe('Notizverlauf im Prompt: Die neueste Notiz (1)');
            expect(quick.describePausedCompanionSummary(five, [])).toBe('Notizverlauf im Prompt: Die neuesten 5 Notizen');
        } finally {
            currentLocale = 'en';
            translations = {};
        }
    });

    test('wraps Sent to the main chat model in a framed group and marks paused rows', () => {
        agents = [companion('a', 'Alpha', { includeInChatHistory: true, chatHistoryDepth: 3, feedback: { enabled: true, depth: 2 } })];
        const activeCard = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card' });
        expect(activeCard).toContain('class="ica--companion-prompt-group" role="group" aria-label="Sent to the main chat model"');
        expect(activeCard).toContain('<div class="ica--companion-prompt-header"><strong>Sent to the main chat model</strong></div>');
        expect(activeCard).toContain('class="ica--companion-quick-history ica--companion-quick-history--exclude"');
        expect(activeCard).toContain('class="ica--companion-quick-history ica--companion-quick-history--group"');
        expect(activeCard).not.toContain('data-prompt-disabled="true"');

        excluded.add('a');
        try {
            const pausedCard = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'card' });
            expect(pausedCard).toContain('class="ica--companion-prompt-group" role="group" aria-label="Sent to the main chat model"');
            expect(pausedCard.match(/data-prompt-disabled="true"/g)).toHaveLength(2);

            const pausedPanel = quick.buildCompanionQuickControlsHtml(agents[0], { scope: 'panel' });
            expect(pausedPanel).toContain('data-quick-prompt-settings>');
            expect(pausedPanel.match(/data-prompt-disabled="true"/g)).toHaveLength(2);
        } finally {
            excluded.delete('a');
        }
    });
});
