import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepoFile = relativePath => readFileSync(path.join(repoRoot, relativePath), 'utf8');
const settingsSource = readRepoFile('public/scripts/extensions/in-chat-agents/settings.html');
const editorSource = readRepoFile('public/scripts/extensions/in-chat-agents/editor.html');
const indexSource = readRepoFile('public/scripts/extensions/in-chat-agents/index.js');
const styleSource = readRepoFile('public/scripts/extensions/in-chat-agents/style.css');
const dashboardSource = readRepoFile('public/scripts/extensions/in-chat-agents/companion/companion-dashboard.js');

describe('in-chat agents workspace redesign', () => {
    test('keeps unique editor IDs and preserves conditional panel targets', () => {
        const tags = editorSource.match(/<[^>]+>/g) || [];
        const ids = [];
        for (const tag of tags) {
            const attributes = [...tag.matchAll(/\sid="([^"]+)"/g)];
            expect(attributes.length).toBeLessThanOrEqual(1);
            ids.push(...attributes.map(match => match[1]));
        }
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ['ica--companion-view', 'ica--tracker-builder-view', 'ica--when-view']) {
            expect(ids).toContain(id);
        }
    });

    test('keeps the workbench discoverable while separating management from defaults', () => {
        expect(settingsSource).toContain('data-ica-view="manage"');
        expect(settingsSource).toContain('data-ica-view="connections"');
        expect(settingsSource).toContain('data-workspace-view="manage"');
        expect(settingsSource).toContain('data-workspace-view="connections"');
        expect(settingsSource).toContain('id="ica--agent-count"');
        expect(settingsSource).toContain('id="ica--enabled-count"');
        expect(settingsSource).toContain('id="ica--companion-count"');
        expect(settingsSource).toContain('id="ica--globalEnabled"');
        expect(settingsSource).toContain('id="ica--moreTools"');
        const moreTools = settingsSource.slice(settingsSource.indexOf('id="ica--moreTools"'), settingsSource.indexOf('</details>', settingsSource.indexOf('id="ica--moreTools"')));
        for (const id of ['ica--setupSelect', 'ica--setupSave', 'ica--setupLoad', 'ica--setupDelete', 'ica--setupStatus', 'ica--fixTrackers']) {
            expect(moreTools).toContain(`id="${id}"`);
        }
        expect(settingsSource).toContain('id="ica--workspaceSelect"');
        expect(settingsSource).not.toContain('id="ica--agentViewSelect"');
        expect(editorSource).toContain('id="ica--editor-section-select"');
        expect(settingsSource).toContain('class="ica--workspace-tabs" role="tablist" aria-orientation="horizontal" aria-label="Agent workspace views"');
        expect(indexSource).toContain('settingsRoot.addEventListener(\'sb:reveal-search-target\'');
        expect(indexSource).toContain('setAgentWorkspaceView(viewPanel.dataset.icaView, { focus: false })');
        expect(indexSource).toContain('overviewBar.hidden = nextView !== \'manage\';');
        expect(indexSource).toContain('hasBrokenTrackersInCurrentChat()');
        expect(indexSource).toContain('tab.setAttribute(\'tabindex\', active ? \'0\' : \'-1\');');
        expect(indexSource).toContain('event.key === \'ArrowRight\'');
        expect(indexSource).toContain('event.key === \'ArrowLeft\'');
        expect(indexSource).toContain('event.key === \'Home\'');
    });

    test('renders pinned agents through the same sortable rows as every other filter', () => {
        expect(indexSource).toContain('if (tab === \'quick\') return Boolean(agent.favorite);');
        expect(indexSource).toContain('agents = agents.filter(agent => agentMatchesAgentListView(agent, activeTab));');
        expect(indexSource).toContain('setupCategorySortable(items[0]);');
        expect(indexSource).not.toContain('const showQuickSection');
        expect(indexSource).not.toContain('ica--quick-grid');
        expect(indexSource).toContain('ica--card-primary-actions');
        expect(indexSource).toContain('More actions');
        expect(indexSource).toContain('card.find(\'.ica--card-secondary\').on(\'click\', event => event.stopPropagation());');
        expect(indexSource).toContain('$(this).attr(\'tabindex\', isActive ? \'0\' : \'-1\');');
    });

    test('keeps every editor field in a visible information architecture wrapper', () => {
        expect(editorSource).toContain('id="ica--editor-tabs"');
        expect(editorSource).toContain('id="ica--editor-title"');
        expect(editorSource).toContain('data-editor-tab="basics"');
        expect(editorSource).toContain('data-editor-tab="instructions"');
        expect(editorSource).toContain('data-editor-tab="when"');
        expect(editorSource).toContain('data-editor-tab="reply"');
        expect(editorSource).toContain('data-editor-tab="companion"');
        expect(editorSource).toContain('data-editor-tab="regex"');
        for (const view of ['basics', 'instructions', 'when', 'reply', 'regex', 'companion']) {
            expect(editorSource).toContain(`data-editor-view="${view}"`);
        }

        for (const id of [
            'ica--editor-name',
            'ica--editor-prompt',
            'ica--editor-phase',
            'ica--editor-execution',
            'ica--editor-companion-batchAgentIds',
            'ica--editor-companion-contextRecipientAgentIds',
            'ica--editor-companion-dependencies',
            'ica--editor-pre-mode',
            'ica--editor-pp-promptEnabled',
            'ica--editor-probability',
            'ica--regex-list',
        ]) {
            expect(editorSource).toContain(`id="${id}"`);
        }

        expect(indexSource).toContain('this.id === \'ica--companion-view\'');
        expect(indexSource).toContain('visible = activeEditorView === \'companion\' && companionExecution;');
        expect(indexSource).toContain('this.id === \'ica--tracker-builder-view\'');
        expect(indexSource).toContain('this.id === \'ica--when-view\'');
        expect(indexSource).toContain('visible = activeEditorView === \'basics\' && availability.tracker;');
        expect(indexSource).toContain('visible = activeEditorView === \'reply\' && availability.placement;');
        expect(indexSource).toContain('const changesAvailable = availability.reply || availability.placement;');
        expect(indexSource).toContain('if (!changesAvailable && activeEditorView === \'reply\')');
        expect(indexSource).toContain('let activeEditorView = \'basics\';');
        expect(indexSource).not.toContain('companionExecution && [\'when\', \'reply\'].includes(activeEditorView)');
        expect(indexSource).toContain('editorEl.find(\'#ica--editor-tabs\').on(\'click\', \'[data-editor-tab]\'');
        expect(indexSource).toContain('editorEl.find(\'#ica--editor-tabs\').on(\'keydown\', \'[data-editor-tab]\'');
    });

    test('groups the editor by what the agent does, when it runs and what it changes', () => {
        const tabLabels = [...editorSource.matchAll(/data-editor-tab="([a-z]+)"[^>]*>([^<]+)</g)].map(match => [match[1], match[2]]);
        expect(tabLabels).toEqual([
            ['basics', 'What it does'],
            ['when', 'When it runs'],
            ['reply', 'What it changes'],
            ['companion', 'Companion notes'],
            ['instructions', 'Model'],
            ['regex', 'Regex'],
        ]);
        const basics = editorSource.slice(editorSource.indexOf('id="ica--editor-panel-basics"'), editorSource.indexOf('id="ica--editor-panel-instructions"'));
        expect(basics).toContain('id="ica--editor-prompt"');
        expect(basics).toContain('id="ica--editor-execution-help"');
        expect(basics).toContain('id="ica--tracker-builder-view" class="ica--editor-view-section" role="tabpanel" aria-labelledby="ica--editor-tab-basics" data-editor-view="basics"');
        const when = editorSource.slice(editorSource.indexOf('id="ica--editor-panel-when"'));
        expect(when).toContain('id="ica--editor-phase"');
        expect(when).toContain('id="ica--editor-phase-help"');
        expect(indexSource).toContain('function updateEditorChoiceHelp(companionExecution)');
        expect(indexSource).toMatch(/needsPrompt[\s\S]*?activeEditorView = 'basics';\n\s*syncEditorViewSections\(\);\n\s*editorEl\.find\('#ica--editor-prompt'\)\.trigger\('focus'\);/);
        for (const group of ['How it runs', 'What this companion reads', 'Sent to the main chat model', 'Companion output &amp; limits', 'Context sources and previous notes', 'Connections to other companions']) {
            expect(editorSource).toContain(group);
        }
        expect(styleSource).not.toContain('#ica--editor-section-select { width: 100%; min-height: 44px; }');
    });

    test('uses labelled primary row actions and a compact secondary disclosure', () => {
        expect(indexSource).toContain('<span>${applyLabel}</span>');
        expect(indexSource).toContain('<span>Quick settings</span>');
        expect(indexSource).toContain('class="ica--card-secondary"');
        expect(styleSource).toContain('.ica--card-primary-actions .ica--btn-run');
        expect(styleSource).toContain('.ica--card-secondary-actions');
        expect(styleSource).toContain('.ica--card-actions .ica--card-btn:not(:has(> i:only-child))');
    });

    test('keeps card actions in one desktop row and Quick settings above Edit on phones', () => {
        const cards = getFunction('renderAgentList');
        const primary = cards.slice(cards.indexOf('<div class="ica--card-primary-actions">'), cards.indexOf('<details class="ica--card-secondary">'));
        const secondary = cards.slice(cards.indexOf('<details class="ica--card-secondary">'), cards.indexOf('</details>', cards.indexOf('<details class="ica--card-secondary">')));
        const run = primary.match(/<button\b[^>]*\bica--btn-run\b[^>]*>[\s\S]*?<\/button>/)?.[0];
        const settings = primary.match(/<button\b[^>]*\bica--btn-settings\b[^>]*>[\s\S]*?<\/button>/)?.[0];
        const edit = primary.match(/<button\b[^>]*\bica--btn-edit\b[^>]*>[\s\S]*?<\/button>/)?.[0];
        expect(run).toContain('<span>${applyLabel}</span>');
        expect(run).toContain('aria-label="${escapeHtml(applyAria)}"');
        expect(settings).toContain('<span>Quick settings</span>');
        expect(edit).toContain('<span>${escapeHtml(translate(\'Edit\'))}</span>');
        expect(edit).toContain('aria-label="${escapeHtml(t`Edit ${agent.name}`)}"');
        expect(primary).toContain('ica--card-settings-actions');
        expect(primary.indexOf('ica--btn-run')).toBeLessThan(primary.indexOf('ica--btn-settings'));
        expect(primary.indexOf('ica--btn-settings')).toBeLessThan(primary.indexOf('ica--btn-edit'));
        expect(primary).not.toContain('ica--btn-history');
        const summary = indexSource.slice(indexSource.indexOf('function buildAgentQuickSummary('), indexSource.indexOf('function getAgentCardPhaseLabel('));
        expect(summary).toContain('const injectsBeforeReply = agent.phase === \'pre\' || agent.phase === \'both\';');
        expect(secondary).not.toContain('ica--btn-settings');
        expect(styleSource).toMatch(/\.ica--card-settings-actions\s*\{[^}]*display:\s*contents;/);
        expect(styleSource).toMatch(/\.ica--card-actions\s*\{[^}]*flex-wrap:\s*wrap;[^}]*justify-content:\s*start;/);
        expect(indexSource).not.toContain('void openQuickSettings([agent.id]);');
        expect(indexSource).toContain('onOpenEditor: single ? id => openEditor(id) : null');
        expect(indexSource).toContain('large: !window.matchMedia?.(\'(max-width: 768px)\').matches,');
        expect(styleSource).toContain('dialog.popup.wide_dialogue_popup:has(#ica--editor) {');
        const quickSettingsSource = readRepoFile('public/scripts/extensions/in-chat-agents/quick-settings.js');
        expect(quickSettingsSource).toContain('text: \'Open full editor\'');
        expect(quickSettingsSource).toContain('if (result === OPEN_EDITOR) await onOpenEditor(first.id);');
        const mobileShell = readRepoFile('public/css/neconyan-mobile-shell.css');
        expect(mobileShell).toContain('grid-template-areas: \'run settings\' \'more edit\';');
        expect(mobileShell).toContain('body.neconyan #ica--settings .ica--card-primary-actions { display: contents; }');
        expect(mobileShell).not.toContain('.ica--card-primary-actions .ica--btn-edit');
        expect(mobileShell).toContain('body.neconyan #ica--settings .ica--card-secondary-actions { left: 0; right: auto; }');
    });

    test('puts kept notes and companion connections on cards, the bulk bar and the Companion panel', () => {
        expect(indexSource).toContain('${companionExecution ? buildCompanionQuickControlsHtml(agent, { enabled: agentEnabled, displayAgentName }) : \'\'}');
        expect(indexSource).toContain('bindCompanionQuickControls(document.getElementById(\'ica--agentList\'), {');
        const panelSource = readRepoFile('public/scripts/extensions/in-chat-agents/companion/companion-panel.js');
        expect(panelSource).toContain('buildCompanionQuickControlsHtml(state.agent, { scope: \'panel\', displayAgentName: panelHooks?.displayAgentName })');
        expect(panelSource).toContain('bindCompanionQuickControls($(\'#ica--tracker-panel\')[0], {');
        expect(settingsSource).toContain('id="ica--bulkHistoryDepth"');
        expect(settingsSource).toContain('id="ica--bulkHistoryOff"');
        expect(styleSource).toContain('.ica--companion-quick-depth input.text_pole {');
    });

    test('keeps More tools above the filters, inside the panel, and in the page flow on phones', () => {
        const toolsRule = styleSource.slice(styleSource.indexOf('.ica--more-tools {'), styleSource.indexOf('}', styleSource.indexOf('.ica--more-tools {')));
        const menuRule = styleSource.slice(styleSource.indexOf('.ica--more-tools-menu {'), styleSource.indexOf('}', styleSource.indexOf('.ica--more-tools-menu {')));
        expect(toolsRule).toContain('margin-left: auto;');
        expect(menuRule).toContain('z-index: 11;');
        const mobileShell = readRepoFile('public/css/neconyan-mobile-shell.css');
        expect(mobileShell).toContain('body.neconyan #ica--settings .ica--more-tools-menu { position: static;');
    });

    test('gives companion activity the same labelled action language', () => {
        expect(dashboardSource).toContain('Companion activity</div>');
        expect(dashboardSource).toContain('label: \'Run all\'');
        expect(dashboardSource).toContain('label: \'Run automatic\'');
        expect(dashboardSource).toContain('label: \'Run failed again\'');
        expect(readRepoFile('public/scripts/extensions/in-chat-agents/companion/companion-panel.js')).toContain('label: \'Run all\'');
        const rowRenderer = /^function buildRowActionHtml\([\s\S]*?^}/m.exec(dashboardSource)?.[0] ?? '';
        const runtime = vm.createContext({
            dashboardSaving: false,
            escapeHtml: value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        });
        const renderRowAction = vm.runInContext(`${rowRenderer}\nbuildRowActionHtml`, runtime);
        for (const localized of [false, true]) {
            const markup = renderRowAction('run', 'fa-play', 'Run <note> & review', { ariaLabel: 'Run <note>', localized });
            expect(markup).toContain('data-action="run"');
            expect(markup).toContain('aria-label="Run &lt;note&gt;"');
            const protection = localized ? ' data-i18n-ignore' : '';
            expect(markup).toContain(`<span${protection}>Run &lt;note&gt; &amp; review</span></button>`);
        }
        expect(dashboardSource).toContain('buildRowActionHtml(\'run\', \'fa-play\', \'Run\'');
        expect(dashboardSource).toContain('buildRowActionHtml(\'edit\', \'fa-pen-to-square\', \'Edit\'');
        expect(dashboardSource).toContain('Latest results');
    });

    test('keeps companion card buttons inside the card border on phones', () => {
        const phoneBlock = styleSource.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/)[0];
        // The base `.ica--companion-actions` rule sits later in this sheet, so the phone rule
        // carries the extra class that outranks it.
        expect(phoneBlock).toContain('.ica--companion-summary .ica--companion-actions,');
        expect(phoneBlock).toContain('#chat .ica--companion-summary .ica--companion-actions {');
        expect(phoneBlock).toMatch(/#chat \.ica--companion-summary \.ica--companion-actions \{[^}]*flex-wrap:\s*wrap;/);
        expect(phoneBlock).toMatch(/#chat \.ica--companion-summary \.ica--companion-actions \{[^}]*gap:\s*8px;/);
        expect(phoneBlock).toMatch(/#chat \.ica--companion-summary \.ica--companion-actions \{[^}]*max-width:\s*100%;/);
        expect(phoneBlock).toMatch(/#chat \.ica--companion-summary \.ica--companion-actions \.ica--companion-action \{[^}]*width:\s*36px;/);
        expect(phoneBlock).toMatch(/#chat \.ica--companion-summary \.ica--companion-actions \.ica--companion-action::before \{[^}]*inset:\s*-4px;/);
    });

    test('marks custom starter kit names and descriptions with data-i18n-ignore while leaving built-in kits translatable', () => {
        expect(indexSource).toContain('<strong${group.builtin ? \'\' : \' data-i18n-ignore\'}>${escapeHtml(group.name)}</strong>');
        expect(indexSource).toContain('<div class="ica--group-card-desc"${group.builtin ? \'\' : \' data-i18n-ignore\'}>${escapeHtml(group.description)}</div>');
    });

    test('renders starter-kit agent counts through scoped keys with data-i18n-ignore', () => {
        const start = indexSource.indexOf('async function renderTemplateLibraryPanel(');
        const end = indexSource.indexOf('function buildTemplateCard(', start);
        const browserSource = indexSource.slice(start, end);
        expect(browserSource).toContain('translate(\'${0} agent\', \'scoped.ica.kit_agent_one\')');
        expect(browserSource).toContain('translate(\'${0} agents\', \'scoped.ica.kit_agent_many\')');
        expect(browserSource).toContain('<span class="ica--card-pill" data-i18n-ignore>${escapeHtml(countLabel)}</span>');
        expect(browserSource).not.toContain('<span class="ica--card-pill">${count} agents</span>');
    });

    test('keeps starter-kit count pills on one line without breaking base card pill wrapping', () => {
        const groupCardRule = styleSource.match(/\n\.ica--group-card \{[^}]*\}/)?.[0] ?? '';
        const headerStrongRule = styleSource.match(/\n\.ica--group-card-header strong \{[^}]*\}/)?.[0] ?? '';
        const headerPillRule = styleSource.match(/\n\.ica--group-card-header \.ica--card-pill \{[^}]*\}/)?.[0] ?? '';
        const basePillRules = [...styleSource.matchAll(/\n\.ica--card-pill \{[^}]*\}/g)].map(match => match[0]);

        expect(groupCardRule).toMatch(/min-width:\s*0;/);
        expect(headerStrongRule).toMatch(/min-width:\s*0;/);
        expect(headerStrongRule).toMatch(/overflow-wrap:\s*anywhere;/);
        expect(headerPillRule).toMatch(/flex-shrink:\s*0;/);
        expect(headerPillRule).toMatch(/white-space:\s*nowrap;/);
        expect(basePillRules.length).toBeGreaterThan(0);
        for (const rule of basePillRules) {
            expect(rule).not.toMatch(/white-space:\s*nowrap/);
        }
        expect(indexSource).toContain('<div class="ica--group-card-header">');
        expect(indexSource).toContain('<strong${group.builtin ? \'\' : \' data-i18n-ignore\'}>${escapeHtml(group.name)}</strong>');
        expect(indexSource).toContain('<span class="ica--card-pill" data-i18n-ignore>${escapeHtml(countLabel)}</span>');
    });

    test('promotes Library to a top-level workspace tab with horizontal phone category pills and Switched on default', () => {
        expect(indexSource).toContain('const AGENT_WORKSPACE_VIEWS = [\'manage\', \'library\', \'connections\'];');
        expect(settingsSource).toContain('data-workspace-view="manage"');
        expect(settingsSource).toContain('data-workspace-view="library"');
        expect(settingsSource).toContain('data-workspace-view="connections"');
        expect(settingsSource).toContain('id="ica--panel-library"');
        expect(settingsSource).toContain('id="ica--libraryMount"');
        expect(settingsSource).not.toContain('id="ica--templates"');
        expect(settingsSource).toMatch(/id="ica--panel-library"[\s\S]*id="ica--askTaro"[\s\S]*id="ica--taroGuide"/);
        expect(indexSource).not.toContain('ica--template-category-select');
        expect(indexSource).toContain('return candidates.some(agent => isAgentEnabledForCurrentScope(agent)) ? \'on\' : \'all\';');
        expect(indexSource).toContain('const isFreshProfile = autoSeededTemplateIds.size === 0;');
        // The Library filter row shares the My agents classes, so its swipe rail comes from the sibling's rule.
        expect(indexSource).toContain('ica--template-filter-bar ica--manage-nav');
        expect(indexSource).toContain('ica--template-pill-row ica--agent-tabs');
        expect(indexSource).toContain('ica--template-pill ica--agent-tab');
        expect(styleSource).toMatch(/#ica--settings \.ica--manage-nav \.ica--agent-tabs \{[^}]*touch-action: pan-x;/);
        expect(styleSource).toContain('touch-action: pan-x;');
        expect(styleSource).not.toContain('.ica--template-category-select');
    });

    test('keeps cards calm with 2-line description clamp, accent-aware primary buttons, Mewmory pill switches, and update-only version badges', () => {
        expect(indexSource).toContain('const versionBadgeHtml = hasTemplateUpdate(agent)');
        expect(styleSource).toMatch(/\.ica--card-desc\s*\{[^}]*display:\s*-webkit-box;[^}]*-webkit-line-clamp:\s*2;/);
        expect(styleSource).not.toMatch(/\.ica--card-desc\s*\{[^}]*display:\s*block;/);
        expect(styleSource).not.toContain('--neco-charcoal');
        expect(styleSource).not.toContain('--neco-action-gradient');
        expect(styleSource).toMatch(/#ica--settings \.ica--action-primary\s*\{[^}]*--neco-ginger[^}]*--neco-on-accent/s);
        expect(styleSource).toMatch(/\.ica--card-toggle\s*\{[^}]*width:\s*2\.5rem;[^}]*height:\s*1\.45rem;/);
        expect(styleSource).toMatch(/\.ica--card-toggle\.is-on::after[\s\S]*?\{[^}]*translate:\s*1\.02rem -50%;/);
        expect(styleSource).toContain('body.reduced-motion .ica--card-toggle,');
    });
});

const getFunction = name => indexSource.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0];

describe('agent workbench state', () => {
    test('keeps Stop and the master switch outside either view panel', () => {
        const persistentHeader = settingsSource.slice(0, settingsSource.indexOf('<section class="ica--view-panel"'));
        expect(persistentHeader).toContain('id="ica--cancelGeneration"');
        expect(persistentHeader).toContain('id="ica--globalEnabled"');
        expect(persistentHeader).toContain('id="ica--run-status"');
    });

    test('wraps Stop agent onto a new line instead of past the panel edge on phones', () => {
        const rule = styleSource.match(/\n\.ica--overview-actions \{[^}]*\}/)[0];
        expect(rule).toMatch(/flex:\s*0 1 auto;/);
        expect(rule).toMatch(/flex-wrap:\s*wrap;/);
        expect(rule).toMatch(/min-width:\s*0;/);
        expect(rule).toMatch(/max-width:\s*100%;/);
    });

    test('keeps companion feedback placement and tracker controls reachable without empty reply pages', () => {
        const runtime = vm.createContext({});
        vm.runInContext(getFunction('getEditorSectionAvailability'), runtime);
        const availability = runtime.getEditorSectionAvailability;
        expect(availability({ companion: false, phase: 'pre', category: 'custom', feedback: false }))
            .toMatchObject({ before: true, reply: false, placement: true });
        expect(availability({ companion: false, phase: 'post', category: 'custom', feedback: false }))
            .toMatchObject({ before: false, reply: true, placement: false });
        expect(availability({ companion: true, phase: 'post', category: 'tracker', feedback: true }))
            .toMatchObject({ before: false, reply: false, placement: true, tracker: true });
        expect(availability({ companion: true, phase: 'post', category: 'companion', feedback: false }))
            .toMatchObject({ before: false, reply: false, placement: false });
    });

    test('reports active work even while future runs are paused', () => {
        const elements = new Map();
        const state = { active: true, enabled: false };
        const runtime = vm.createContext({
            document: { querySelectorAll: () => [], querySelector: selector => {
                if (!elements.has(selector)) elements.set(selector, { textContent: '' });
                return elements.get(selector);
            } },
            isAgentEnabledForCurrentScope: agent => agent.enabled,
            isCompanionAgent: agent => agent.execution === 'companion',
            getLastAssistantMessageIndex: () => 0,
            getCurrentChatId: () => 'chat',
            lastManualRunFeedback: null,
            agentLibraryLoading: false,
            agentLibraryReady: true,
            isAgentGenerationActive: () => state.active,
            areAgentsGloballyEnabled: () => state.enabled,
            getGlobalSettings: () => ({ enabled: state.enabled, separateRecentChats: false }),
            getAgentChatScopeLabel: () => 'Individual chats',
            t: (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), ''),
            updatePathfinderStatusLine() {},
        });
        vm.runInContext(getFunction('updateAgentOverview'), runtime);
        const agents = [{ enabled: true, execution: 'companion' }];
        runtime.updateAgentOverview(agents);
        expect(elements.get('#ica--run-status').textContent).toBe('Running; future runs paused');
        expect(elements.get('#ica--scope-description').textContent).toContain('all chats');
        state.active = false;
        runtime.updateAgentOverview(agents);
        expect(elements.get('#ica--run-status').textContent).toBe('Agents paused');
        state.enabled = true;
        runtime.updateAgentOverview(agents);
        expect(elements.get('#ica--run-status').textContent).toBe('Ready for the next reply');
    });

    test('says the library is loading instead of showing an empty workspace', () => {
        const elements = new Map();
        const runtime = vm.createContext({
            document: { querySelectorAll: () => [], querySelector: selector => {
                if (!elements.has(selector)) elements.set(selector, { textContent: '' });
                return elements.get(selector);
            } },
            isAgentEnabledForCurrentScope: agent => agent.enabled,
            isCompanionAgent: () => false,
            getLastAssistantMessageIndex: () => -1,
            lastManualRunFeedback: null,
            agentLibraryLoading: true,
            agentLibraryReady: false,
            isAgentGenerationActive: () => false,
            areAgentsGloballyEnabled: () => true,
            getGlobalSettings: () => ({ enabled: true, separateRecentChats: false }),
            getAgentChatScopeLabel: () => 'Individual chats',
            t: (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), ''),
            updatePathfinderStatusLine() {},
        });
        vm.runInContext(getFunction('updateAgentOverview'), runtime);
        runtime.updateAgentOverview([]);
        expect(elements.get('#ica--run-status').textContent).toBe('Loading your agents...');
        runtime.agentLibraryLoading = false;
        runtime.agentLibraryReady = true;
        runtime.updateAgentOverview([]);
        expect(elements.get('#ica--run-status').textContent).toBe('No automatic agents enabled');
        expect(readFileSync(new URL('../public/scripts/extensions/in-chat-agents/settings.html', import.meta.url), 'utf8'))
            .toContain('<strong id="ica--run-status" role="status">Loading your agents...</strong>');
    });

    test('companion panel cards skip painting while far off-screen', () => {
        const rule = styleSource.match(/^\.ica--tpanel-agent \{[^}]*\}/m)?.[0] ?? '';
        expect(rule).toContain('content-visibility: auto;');
        expect(rule).toMatch(/contain-intrinsic-size: auto \d+px;/);
        const hydratedRule = styleSource.match(/^\.ica--tpanel-agent\.is-hydrated \{[^}]*\}/m)?.[0] ?? '';
        expect(hydratedRule).toContain('content-visibility: visible;');
    });

    test('closed companion panel uses display none instead of inherited visibility', () => {
        const rule = styleSource.match(/^\.ica--tpanel:not\(\.is-open\) \{[^}]*\}/m)?.[0] ?? '';
        expect(rule).toContain('display: none;');
        expect(rule).not.toContain('visibility:');
        expect(rule).not.toContain('pointer-events:');
    });

    test('the master switch persists off even when recovery blocks Agent execution', () => {
        const settings = { enabled: true };
        const messages = [];
        const labels = [];
        const button = { toggleClass() {}, attr() {}, find: () => ({ text: value => labels.push(value) }) };
        const runtime = vm.createContext({
            t: strings => strings.join(''),
            $: () => button,
            getGlobalSettings: () => settings,
            areAgentsGloballyEnabled: () => false,
            setGlobalSettings: update => Object.assign(settings, update),
            persistExtensionState() {}, cancelPathfinderSummary() {}, updateAgentOverview() {},
            syncToolAgentRegistrations() {}, updateFixTrackersButtonVisibility() {}, updateCompanionButtonVisibility() {},
            refreshCompanionPanel() {}, refreshCompanionCards() {},
            updateRerunAgentsButtonVisibility() {},
            toastr: { info: text => messages.push(['info', text]), warning: text => messages.push(['warning', text]) },
        });
        vm.runInContext([getFunction('updateGlobalAgentToggle'), getFunction('toggleGlobalAgents')].join('\n'), runtime);
        runtime.updateGlobalAgentToggle();
        expect(labels.at(-1)).toBe('Agents On');
        runtime.toggleGlobalAgents();
        expect(settings.enabled).toBe(false);
        expect(labels.at(-1)).toBe('Agents Off');
        expect(messages.at(-1)).toEqual(['info', 'In-Chat Agents disabled.']);
        runtime.toggleGlobalAgents();
        expect(settings.enabled).toBe(true);
        expect(labels.at(-1)).toBe('Agents On');
        expect(messages.at(-1)[0]).toBe('warning');
    });
});


test('manual runs expose failure, cancellation, and completion without leaking results across chats', async () => {
    let chatId = 'one';
    let owner = 'calico.png';
    const runtime = vm.createContext({
        getCurrentChatId: () => chatId,
        getContext: () => ({ characterId: 0, characters: [{ avatar: owner }] }),
        chat: [{}],
        getAgentGenerationCancelRevision: () => 0,
        lastManualRunFeedback: null,
        updateAgentOverview() {},
        localizeMessage: text => String(text ?? ''),
        shownError: error => String(error?.message ?? error),
    });
    const source = indexSource.match(/^async function runAgentWithFeedback\([\s\S]*?^}/m)[0];
    vm.runInContext([getFunction('getAgentWorkspaceIdentity'), getFunction('isCurrentAgentWorkspace'), source].join('\n'), runtime);
    const agent = { name: 'Scene notes' };
    await runtime.runAgentWithFeedback(agent, async () => ({ status: 'error', error: 'Provider unavailable' }));
    expect(runtime.lastManualRunFeedback.text).toContain('Failed: Scene notes. Provider unavailable');
    await runtime.runAgentWithFeedback(agent, async () => ({ text: 'draft', changed: false, promptRuns: [{ status: 'error', error: 'Composer provider failed' }] }));
    expect(runtime.lastManualRunFeedback.text).toContain('Failed: Scene notes. Composer provider failed');
    await runtime.runAgentWithFeedback(agent, async () => ({ status: 'cancelled' }));
    expect(runtime.lastManualRunFeedback.text).toBe('Stopped: Scene notes.');
    await runtime.runAgentWithFeedback(agent, async () => ({ status: 'done' }));
    expect(runtime.lastManualRunFeedback.text).toBe('Finished: Scene notes.');
    await runtime.runAgentWithFeedback(agent, async () => { chatId = 'two'; return { status: 'done' }; });
    expect(runtime.lastManualRunFeedback).toBeNull();
    await runtime.runAgentWithFeedback(agent, async () => { owner = 'other-character.png'; return { status: 'done' }; });
    expect(runtime.lastManualRunFeedback).toBeNull();
});


test('new generation clears the previous manual result', () => {
    const runtime = vm.createContext({
        lastManualRunFeedback: { text: 'Finished: previous agent.' },
        updateCancelGenerationButton() {}, updateAgentGenerationSendControls() {}, updateAgentTokenCounter() {}, updateAgentOverview() {},
    });
    vm.runInContext(getFunction('refreshGenerationUi'), runtime);
    runtime.refreshGenerationUi(true);
    runtime.refreshGenerationUi(false);
    expect(runtime.lastManualRunFeedback).toBeNull();
});

test('Pawthfinder opens its own panel, folds secondary settings, and uses stable tour targets', () => {
    expect(settingsSource).toContain('Open Pawthfinder');
    expect(settingsSource).toContain('id="ica--pathfinderStatus"');
    expect(settingsSource).toContain('Enable Pawthfinder');
    expect(indexSource).toContain('function getPathfinderStatusText()');
    expect(indexSource).not.toContain('Add the Pawthfinder agent from Browse library to use it.');
    expect(indexSource).not.toContain('Switch it on in the agent list or in Open Pawthfinder.');
    expect(settingsSource).not.toContain('Detailed Pawthfinder controls are in Extensions.');
    expect(indexSource).not.toContain('PATHFINDER_EXTENSIONS_HOST_ID');
    expect(indexSource).not.toContain('openPathfinderExtensionsDrawer');
    expect(indexSource).not.toContain('schedulePathfinderExtensionsMount');
    expect(indexSource).toContain('openPathfinder: (...args)');
    expect(indexSource).toContain('mountPathfinderSettings: (...args)');
    expect(settingsSource).toContain('<section id="ica--connection-group" class="ica--settings-group"');
    for (const foldId of ['ica--execution-group', 'ica--cleanup-group', 'ica--prefill-group', 'ica--context-group', 'ica--pathfinder-group']) {
        expect(settingsSource).toContain(`<details id="${foldId}" class="ica--settings-group ica--settings-fold`);
        expect(settingsSource).not.toContain(`<details id="${foldId}" open`);
    }
    const tourSource = readRepoFile('public/scripts/neconyan-tool-tour.js');
    expect(tourSource).not.toContain('#ica--panel-connections .ica--settings-group:nth-of-type(');
    expect(tourSource).toContain('#ica--connection-group');
    expect(tourSource).toContain('open: \'#ica--execution-group > summary\'');
    expect(tourSource).toContain('open: \'#ica--context-group > summary\'');
    expect(tourSource).toContain('open: \'#ica--pathfinder-group > summary\'');
    const pathfinderSettingsHtml = readRepoFile('public/scripts/extensions/in-chat-agents/pathfinder-settings.html');
    expect(pathfinderSettingsHtml).not.toContain('same switch as the Pawthfinder card in the Agents list');
    expect(styleSource).toContain('.ica--settings-groups {\n    display: grid;\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n    gap: 10px;\n    align-items: start;\n}');
    expect(styleSource).toContain('#ica--settings .ica--settings-group > * { flex: 0 0 auto; }');
});

test('the template library filter bar never paints a background over the panel fill', () => {
    // The bar sits inside the workspace panel, which already paints the theme fill. A page-canvas
    // fill shows as a dark rectangle in tinted themes, and a second panel fill stacks translucency.
    const source = styleSource.replace(/\/\*[\s\S]*?\*\//g, '');
    const paints = [];
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = match[1].trim();
        if (!selector.split(',').some(part => part.trim().endsWith('.ica--template-filter-bar'))) continue;
        for (const declaration of match[2].split(';')) {
            const [property, value] = declaration.split(':').map(part => part.trim());
            if (property !== 'background' && property !== 'background-color' && property !== 'background-image') continue;
            paints.push({ selector, value });
        }
    }
    expect(paints.length).toBeGreaterThanOrEqual(1);
    for (const { selector, value } of paints) {
        expect({ selector, value }).toEqual({ selector, value: 'transparent' });
    }
});

test('the Library filter bar sticks below the workspace tabs and the page is the only scroller', () => {
    const source = styleSource.replace(/\/\*[\s\S]*?\*\//g, '');
    // The list is no longer its own scroll box, so nothing on it may scroll or cap its height.
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = match[1].trim();
        if (!selector.split(',').some(part => /\.ica--template-browser$/.test(part.trim()))) continue;
        expect({ selector, declarations: match[2].match(/(?:^|;)\s*(?:overflow[\w-]*|max-height)\s*:/g) }).toEqual({ selector, declarations: null });
    }
    expect(styleSource).toContain('top: calc(var(--ica--workspace-nav-height, 52px) + 8px);');
    expect(indexSource).toContain('\'--ica--workspace-nav-height\'');
});

test('the Library category pills have no styles of their own and added cards are not dimmed', () => {
    const source = styleSource.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/\.ica--template-pill(?![-\w])/);
    for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/\.ica--template-card--added/.test(match[1])) continue;
        expect({ selector: match[1].trim(), dims: /(?:^|;)\s*(?:opacity|filter)\s*:/.test(match[2]) }).toEqual({ selector: match[1].trim(), dims: false });
    }
});

test('composer post passes preserve provider failure metadata without changing draft text', async () => {
    const runner = readRepoFile('public/scripts/extensions/in-chat-agents/agent-runner.js');
    const source = runner.match(/^export async function runSingleAgentPostPassesOnText\([\s\S]*?^}/m)[0].replace('export ', '');
    const runtime = vm.createContext({
        agentGenerationCancelRevision: 0,
        runPromptTransformAgentsForText: jest.fn(async () => ({ text: 'draft', changed: false, promptRuns: [{ status: 'error', error: 'Provider unavailable' }] })),
        isAgentRuntimeAllowed: () => true,
        getAgentRegexScripts: () => [],
    });
    vm.runInContext(source, runtime);
    const result = await runtime.runSingleAgentPostPassesOnText({ prompt: 'Edit this' }, 'draft', 'impersonate');
    expect(result.text).toBe('draft');
    expect(result.changed).toBe(false);
    expect(result.promptRuns).toEqual([{ status: 'error', error: 'Provider unavailable' }]);
    expect(runtime.runPromptTransformAgentsForText.mock.calls[0][3]).toMatchObject({ executionMode: 'sequential' });
});

describe('ensureDefaultBundledAgents seeding for existing and new accounts', () => {
    const extractDecl = pattern => indexSource.match(pattern)[0];
    const seedBundle = [
        extractDecl(/^const DEFAULT_BUNDLED_TEMPLATE_IDS = new Set\(\[[\s\S]*?^\]\);/m),
        extractDecl(/^const EXISTING_ACCOUNT_AUTO_SEED_TEMPLATE_IDS = new Set\(\[[\s\S]*?^\]\);/m),
        extractDecl(/^const INTERNAL_BUNDLED_TEMPLATE_IDS = new Set\(\[[\s\S]*?^\]\);/m),
        extractDecl(/^function getDefaultBundledTemplates\(\) \{[\s\S]*?^\}/m),
        extractDecl(/^async function ensureDefaultBundledAgents\(\) \{[\s\S]*?^\}/m),
    ].join('\n\n');

    const sampleTemplates = [
        { id: 'tpl-trope-guard-companion', name: 'Trope Guard', enabled: false },
        { id: 'tpl-plot-compass-companion', name: 'Plot Compass', enabled: false },
        { id: 'tpl-proofreader', name: 'Proofreader', enabled: false },
        { id: 'tpl-pathfinder', name: 'Pawthfinder', enabled: false },
        { id: 'tpl-visual-map-companion', name: 'Visual Map', enabled: false },
    ];

    function createSeedRuntime({ autoSeeded = [], existingAgents = [] } = {}) {
        const saved = [...existingAgents];
        const autoSeededTemplateIds = new Set(autoSeeded);
        const persistExtensionState = jest.fn();
        const saveAgent = jest.fn(async agent => {
            saved.push(agent);
        });
        const runtime = vm.createContext({
            templates: sampleTemplates,
            autoSeededTemplateIds,
            buildAgentFromTemplate: template => ({ ...template, sourceTemplateId: template.id }),
            addDefaultPathfinderTools: jest.fn(),
            hasMatchingAgentSnapshot: snapshot => saved.some(agent => agent.sourceTemplateId === snapshot.sourceTemplateId),
            saveAgent,
            persistExtensionState,
        });
        vm.runInContext(seedBundle, runtime);
        return { runtime, saved, autoSeededTemplateIds, saveAgent, persistExtensionState };
    }

    test('seeds Trope Guard once for existing accounts without adding unrelated starter templates, and respects later deletion', async () => {
        const { runtime, saved, autoSeededTemplateIds, saveAgent, persistExtensionState } = createSeedRuntime({
            autoSeeded: ['tpl-proofreader', 'tpl-pathfinder'],
            existingAgents: [{ sourceTemplateId: 'tpl-pathfinder', name: 'Pawthfinder', enabled: false }],
        });

        await runtime.ensureDefaultBundledAgents();

        expect(saveAgent).toHaveBeenCalledTimes(1);
        expect(saved.map(agent => agent.sourceTemplateId)).toEqual(['tpl-pathfinder', 'tpl-trope-guard-companion']);
        expect(saved.find(agent => agent.sourceTemplateId === 'tpl-trope-guard-companion')?.enabled).toBe(false);
        expect(autoSeededTemplateIds.has('tpl-trope-guard-companion')).toBe(true);
        expect(autoSeededTemplateIds.has('tpl-plot-compass-companion')).toBe(false);
        expect(persistExtensionState).toHaveBeenCalledTimes(1);

        // Deleting Trope Guard later must keep it deleted on subsequent startup runs.
        saved.splice(saved.findIndex(agent => agent.sourceTemplateId === 'tpl-trope-guard-companion'), 1);
        saveAgent.mockClear();
        persistExtensionState.mockClear();

        await runtime.ensureDefaultBundledAgents();

        expect(saveAgent).not.toHaveBeenCalled();
        expect(saved.map(agent => agent.sourceTemplateId)).toEqual(['tpl-pathfinder']);
        expect(persistExtensionState).not.toHaveBeenCalled();
    });

    test('does not duplicate Trope Guard on existing accounts that already installed it from the Library', async () => {
        const { runtime, saved, autoSeededTemplateIds, saveAgent, persistExtensionState } = createSeedRuntime({
            autoSeeded: ['tpl-proofreader', 'tpl-pathfinder'],
            existingAgents: [
                { sourceTemplateId: 'tpl-pathfinder', name: 'Pawthfinder', enabled: false },
                { sourceTemplateId: 'tpl-trope-guard-companion', name: 'Trope Guard', enabled: true },
            ],
        });

        await runtime.ensureDefaultBundledAgents();

        expect(saveAgent).not.toHaveBeenCalled();
        expect(saved.filter(agent => agent.sourceTemplateId === 'tpl-trope-guard-companion')).toHaveLength(1);
        expect(saved.find(agent => agent.sourceTemplateId === 'tpl-trope-guard-companion')?.enabled).toBe(true);
        expect(autoSeededTemplateIds.has('tpl-trope-guard-companion')).toBe(true);
        expect(persistExtensionState).toHaveBeenCalledTimes(1);
    });

    test('still seeds every default template plus Pawthfinder on a fresh account', async () => {
        const { runtime, saved, autoSeededTemplateIds, persistExtensionState } = createSeedRuntime();

        await runtime.ensureDefaultBundledAgents();

        expect(saved.map(agent => agent.sourceTemplateId)).toEqual([
            'tpl-trope-guard-companion',
            'tpl-plot-compass-companion',
            'tpl-proofreader',
            'tpl-pathfinder',
        ]);
        expect([...autoSeededTemplateIds]).toEqual([
            'tpl-trope-guard-companion',
            'tpl-plot-compass-companion',
            'tpl-proofreader',
            'tpl-pathfinder',
        ]);
        expect(persistExtensionState).toHaveBeenCalledTimes(1);
    });
});
