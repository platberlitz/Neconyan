import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

let getToolPage;
let getToolPageKey;
let getToolTourSteps;
let parseToolTourCopy;

beforeAll(async () => {
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
        t: (strings, ...values) => Array.isArray(strings) && !strings.raw
            ? strings[0]
            : strings.reduce((joined, part, index) => joined + part + (index < values.length ? values[index] : ''), ''),
    }));
    await jest.unstable_mockModule('../public/scripts/util/AccountStorage.js', () => ({ accountStorage: { getItem: jest.fn(), setItem: jest.fn() } }));
    await jest.unstable_mockModule('../public/scripts/neconyan-assistant-art.js', () => ({ getAssistantIconSrc: name => `${name}.png` }));
    ({ getToolPage, getToolPageKey, getToolTourSteps, parseToolTourCopy } = await import('../public/scripts/neconyan-tool-tour.js'));
});

describe('full-page tools', () => {
    test('Formatting tours reasoning and reply controls independently of the Text Completion system prompt', () => {
        const hidden = new Set(['#sb-af-instruct', '#sb-af-sysprompt']);
        const steps = getToolTourSteps('formatting', { isShown: step => step.targets.some(selector => !hidden.has(selector)) });
        expect(steps.map(step => step.id)).toEqual(['welcome', 'notice', 'context', 'reasoning', 'replies', 'prefill',
            'prefill-presets', 'prefill-template', 'prefill-history', 'prefill-verification', 'prefill-generator', 'done']);
        expect(steps.find(step => step.id === 'reasoning').targets).toEqual(['#sb-af-reasoning']);
        expect(steps.find(step => step.id === 'replies').targets).toEqual(['#sb-af-replies']);
        expect(steps.find(step => step.id === 'prefill').targets).toEqual(['#sb-af-prefill']);
    });

    test('Pawthfinder has a page led by Taro', () => {
        const page = getToolPage('pathfinder');
        expect(page.key).toBe('pathfinder');
        expect(page.assistant).toBe('taro');
        expect(page.name).toBe('Pawthfinder');
        expect(getToolPageKey('PATHFINDER')).toBe('pathfinder');
        expect(getToolPage('not-a-page')).toBeNull();
    });

    test('the Pawthfinder tour walks the page in order and skips hidden pipeline settings', () => {
        const all = getToolTourSteps('pathfinder', { isShown: () => true }).map(step => step.id);
        expect(all[0]).toBe('welcome');
        expect(all.at(-1)).toBe('done');
        expect(all).toEqual(expect.arrayContaining(['status', 'switch', 'lorebooks', 'mode', 'pipeline', 'summaries', 'tools', 'diagnostics']));
        const withoutPipeline = getToolTourSteps('pathfinder', { isShown: () => false }).map(step => step.id);
        expect(withoutPipeline).not.toContain('pipeline');
        expect(withoutPipeline).toContain('mode');
    });

    test('an empty lorebook library changes the lorebook step', () => {
        const [lorebooks] = getToolTourSteps('pathfinder', { isShown: () => true, empty: true }).filter(step => step.id === 'lorebooks');
        expect(lorebooks.body).toContain('You have no lorebooks yet');
    });

    test('tour copy keeps paragraphs and bold runs', () => {
        expect(parseToolTourCopy('One **two**.\nThree')).toEqual([
            [{ text: 'One ', bold: false }, { text: 'two', bold: true }, { text: '.', bold: false }],
            [{ text: 'Three', bold: false }],
        ]);
    });
});

describe('Pawthfinder opens as a page instead of a popup', () => {
    const shell = read('../public/scripts/neconyan-tabs.js');
    const agents = read('../public/scripts/extensions/in-chat-agents/index.js');

    test('the shell exposes openIncludedTool and lights the matching rail item', () => {
        expect(shell).toContain('openIncludedTool: openNeconyanIncludedToolPage');
        expect(shell).toMatch(/NECONYAN_TOOL_PAGE_ROUTES = Object\.freeze\(\{\s*pathfinder: 'pathfinder'/);
        expect(shell).toContain('\'included-tool\': getIncludedToolRailRoute()');
    });

    test('the page sheet loads with the Included tool tab', () => {
        expect(shell).toMatch(/'right:included-tool': \[\s*\{ href: 'css\/neconyan-tool-pages\.css\?v=[^']+', id: 'deferred-tool-pages-css' \},\s*\]/);
        expect(shell).toContain('import(\'./neconyan-tool-tour.js\')');
    });

    test('every Pawthfinder entry point routes through the shell page', () => {
        const editor = agents.slice(agents.indexOf('async function openPathfinderEditor'));
        expect(editor.indexOf('NeconyanShell?.openIncludedTool?.(\'pathfinder\')')).toBeGreaterThan(-1);
        expect(editor.indexOf('NeconyanShell?.openIncludedTool?.(\'pathfinder\')')).toBeLessThan(editor.indexOf('new Popup('));
    });

    test('the tour card is never treated as a click-away target', () => {
        expect(read('../public/script.js')).toContain('\'#neconyan-tool-tour\'');
    });

    test('the page stylesheet uses tokens and guards motion', () => {
        const cssUrl = new URL('../public/css/neconyan-tool-pages.css', import.meta.url);
        expect(existsSync(cssUrl)).toBe(true);
        const css = readFileSync(cssUrl, 'utf8');
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
        expect(css).toContain('[data-tool-page=\'pathfinder\'] .pf--settings');
        expect(css).not.toMatch(/!important/);
    });
});

describe('Quick Image Gen opens as a page led by Nori', () => {
    const shell = read('../public/scripts/neconyan-tabs.js');
    const rail = read('../public/scripts/welcome-screen.js');
    const css = read('../public/css/neconyan-tool-pages.css');

    test('Nori leads a tour that opens each settings section before showing it', () => {
        const page = getToolPage('quick-image-gen');
        expect(page.assistant).toBe('nori');
        expect(page.name).toBe('Quick Image Gen');
        const steps = getToolTourSteps('quick-image-gen', { isShown: () => true });
        expect(steps.map(step => step.id)).toEqual(expect.arrayContaining(['actions', 'status', 'prompt', 'source', 'more', 'provider', 'automation', 'done']));
        expect(steps.find(step => step.id === 'provider').open).toEqual(['#qig-tab-provider']);
        expect(steps.find(step => step.id === 'prompting').open).toEqual(['#qig-tab-prompting']);
        expect(steps.find(step => step.id === 'context').open).toEqual(['#qig-tab-context']);
        expect(steps.find(step => step.id === 'automation').open).toEqual(['#qig-tab-automation']);
    });

    test('the rail item and the tool definition both open the page', () => {
        expect(shell).toContain('{ id: \'quick-image-gen\', label: \'Quick Image Gen\', icon: \'fa-image\', actions: [\'settings\'], unit: \'#qig-settings\' }');
        expect(shell).toMatch(/NECONYAN_TOOL_PAGE_ROUTES = Object\.freeze\(\{[^}]*'quick-image-gen': 'quick-image-gen'/);
        expect(rail).toContain('shell?.openIncludedTool?.(\'quick-image-gen\')');
    });

    test('the page drops the duplicate drawer title and uses Neconyan colours', () => {
        expect(css).toContain('[data-tool-page=\'quick-image-gen\'] #qig-settings > .inline-drawer > .inline-drawer-header');
        expect(css).toContain('--qig-accent: var(--neco-ginger);');
    });
});

describe('Character Expressions opens as a page led by Miso', () => {
    const shell = read('../public/scripts/neconyan-tabs.js');
    const rail = read('../public/scripts/welcome-screen.js');
    const css = read('../public/css/neconyan-tool-pages.css');
    const settings = read('../public/scripts/extensions/expressions/settings.html');

    test('Miso leads a tour that skips steps for hidden classifier options', () => {
        const page = getToolPage('expressions');
        expect(page.assistant).toBe('miso');
        expect(page.name).toBe('Character Expressions');
        expect(page.emptyWhen).toContain('#open_chat_expressions');
        const all = getToolTourSteps('expressions', { isShown: () => true }).map(step => step.id);
        expect(all).toEqual(['welcome', 'sprites', 'classifier', 'agent', 'prompt', 'translate', 'choices', 'done']);
        const visible = getToolTourSteps('expressions', { isShown: () => false }).map(step => step.id);
        expect(visible).not.toContain('agent');
        expect(visible).not.toContain('prompt');
    });

    test('the rail item and the tool definition both open the page', () => {
        expect(shell).toContain('{ id: \'expressions\', label: \'Character Expressions\', icon: \'fa-masks-theater\', actions: [\'settings\'], unit: \'#expressions_container\' }');
        expect(shell).toMatch(/NECONYAN_TOOL_PAGE_ROUTES = Object\.freeze\(\{[^}]*expressions: 'expressions'/);
        expect(rail).toMatch(/case 'expressions':\s*case 'regex':\s*if \(shell\?\.openIncludedTool\?\.\(route\)\) break;/);
    });

    test('settings are grouped into three titled sections and the page hides the drawer title', () => {
        for (const section of ['classifier', 'behaviour', 'sprites']) {
            expect(settings).toContain(`expression_section expression_section_${section}`);
        }
        expect(css).toContain('[data-tool-page=\'expressions\'] .expression_settings > .inline-drawer > .inline-drawer-header');
        expect(css).not.toContain('[data-tool-page=\'expressions\'] #image_list');
    });
});

describe('Regexes opens as a page led by Taro', () => {
    const shell = read('../public/scripts/neconyan-tabs.js');
    const css = read('../public/css/neconyan-tool-pages.css');
    const dropdown = read('../public/scripts/extensions/regex/dropdown.html');
    const manifest = JSON.parse(read('../public/scripts/extensions/regex/manifest.json'));

    test('Taro walks the toolbar, the editor helpers and every script list', () => {
        const page = getToolPage('regex');
        expect(page.assistant).toBe('taro');
        expect(page.name).toBe('Regexes');
        const steps = getToolTourSteps('regex', { isShown: () => true });
        expect(steps.map(step => step.id)).toEqual(['welcome', 'draft', 'new', 'editor', 'filter', 'bulk', 'global', 'preset', 'scoped', 'presets', 'done']);
        expect(steps.find(step => step.id === 'editor').body).toContain('Start from a recipe');
        expect(steps.find(step => step.id === 'draft').targets).toEqual(['.regex_ai_page']);
        expect(steps.find(step => step.id === 'draft').body).toContain('**Connections** page');
    });

    test('the rail item and the tool definition both open the page under one name', () => {
        expect(shell).toContain('{ id: \'regex\', label: \'Regexes\', icon: \'fa-code\', actions: [\'settings\'], unit: \'#regex_container\' }');
        expect(shell).toMatch(/NECONYAN_TOOL_PAGE_ROUTES = Object\.freeze\(\{[^}]*regex: 'regex'/);
        expect(manifest.display_name).toBe('Regexes');
    });

    test('the page has a script search box and shows each list as a card', () => {
        expect(dropdown).toContain('id="regex_script_filter"');
        expect(dropdown).toContain('regex_toolbar');
        expect(css).toContain('[data-tool-page=\'regex\'] .regex_settings > .inline-drawer > .inline-drawer-header');
        expect(css).toContain('#global_scripts_block');
    });

    test('the page leads with drafting a rule through a connection profile, and keeps presets last', () => {
        const draftCard = dropdown.indexOf('class="regex_ai_page"');
        expect(draftCard).toBeGreaterThan(-1);
        expect(draftCard).toBeLessThan(dropdown.indexOf('regex_toolbar'));
        expect(dropdown).toContain('id="regex_ai_page_profile"');
        expect(dropdown).toContain('id="regex_ai_page_run"');
        for (const scope of ['global', 'preset', 'scoped']) {
            expect(dropdown).toContain(`data-regex-scope="${scope}"`);
        }
        expect(dropdown.indexOf('id="regex_presets_block"')).toBeGreaterThan(dropdown.indexOf('id="scoped_scripts_block"'));
        for (const id of ['open_regex_editor', 'open_preset_editor', 'open_scoped_editor', 'import_regex', 'regex_bulk_edit', 'open_regex_debugger', 'saved_regex_scripts', 'saved_preset_scripts', 'saved_scoped_scripts']) {
            expect(dropdown).toContain(`id="${id}"`);
        }
        expect(css).toContain('.regex_ai_page');
    });
});

describe('settings pages open as Neconyan pages with an assistant tour', () => {
    const shell = read('../public/scripts/neconyan-tabs.js');
    const rail = read('../public/scripts/welcome-screen.js');
    const css = read('../public/css/neconyan-tool-pages.css');
    const pages = {
        connections: 'nori',
        presets: 'nori',
        sampling: 'nori',
        formatting: 'taro',
        mewmory: 'taro',
        persona: 'miso',
        'character-library': 'nori',
        'group-library': 'miso',
        'character-import': 'taro',
        'character-creator': 'nori',
        'dialogue-colors': 'miso',
        background: 'miso',
        server: 'taro',
        'console-logs': 'taro',
        agents: 'taro',
        'macro-enhanced': 'nori',
    };

    test('every page has an intro, an invite and a tour that starts and ends on the page chrome', () => {
        for (const [key, assistant] of Object.entries(pages)) {
            const page = getToolPage(key);
            expect(page.assistant).toBe(assistant);
            expect(page.kicker).toBeTruthy();
            expect(page.description).toBeTruthy();
            expect(page.invite).toBeTruthy();
            const steps = getToolTourSteps(key, { isShown: () => true });
            expect(steps[0].targets).toContain('.neconyan-tool-page-intro');
            expect(steps.at(-1).targets).toContain('.neconyan-tool-tour-button');
            expect(steps.length).toBeGreaterThan(3);
        }
    });

    test('the shell maps each settings tab to its page and mounts it whenever a tab opens', () => {
        for (const [tab, key] of [['left:api', 'connections'], ['left:presets', 'presets'], ['left:sampling', 'sampling'], ['left:advanced-formatting', 'formatting'], ['left:mewmory', 'mewmory'], ['left:agents', 'agents'], ['right:background', 'background'], ['right:server', 'server'], ['right:console-logs', 'console-logs']]) {
            expect(shell).toContain(`'${tab}': '${key}'`);
        }
        expect(shell).toMatch(/activeTab\.onActivate\?\.\(\);\s*syncNeconyanNativeShellPage\(shellKey, tabId\);/);
        expect(shell).toContain('mountNeconyanNativePage(\'persona\', document.getElementById(\'sb_character_persona_panel\'))');
        for (const tab of ['left:api', 'left:presets', 'left:sampling', 'left:mewmory', 'left:agents', 'right:background', 'right:server', 'right:console-logs']) {
            expect(shell).toMatch(new RegExp(`'${tab}': \\[\\s*\\{ href: 'css/neconyan-tool-pages\\.css`));
        }
    });

    test('the Dialogue Colors extension id resolves to its page and the rail item lights up', () => {
        expect(getToolPageKey('third-party/sillytavern-character-colors')).toBe('dialogue-colors');
        expect(shell).toMatch(/NECONYAN_TOOL_PAGE_ROUTES = Object\.freeze\(\{[^}]*'sillytavern-character-colors': 'dialogue-colors'/);
        expect(rail).toContain('shell?.openIncludedTool?.(\'sillytavern-character-colors\')');
        expect(css).toContain('[data-tool-page=\'dialogue-colors\'] #dc-panel-toggle');
    });

    test('Macro Enhanced resolves its bundled id and opens each workbench tab in the tour', () => {
        expect(getToolPageKey('third-party/MacroEnhanced')).toBe('macro-enhanced');
        expect(getToolPageKey('MacroEnhanced')).toBe('macro-enhanced');
        const steps = getToolTourSteps('macro-enhanced', { isShown: () => true });
        for (const tab of ['playground', 'reference', 'macros', 'chat', 'setup']) {
            expect(steps.find(step => step.id === tab).tab).toBe(`[data-me-tab="${tab}"]`);
        }
        expect(getToolTourSteps('macro-enhanced', { isShown: () => false }).map(step => step.id))
            .toEqual(['welcome', 'boundary', 'done']);
    });

    test('the persona tour switches the phone Browse and Edit tabs instead of skipping steps', () => {
        const steps = getToolTourSteps('persona', { isShown: () => true });
        expect(steps.find(step => step.id === 'list').tab).toBe('#persona_workspace_tab_browse');
        expect(steps.find(step => step.id === 'description').tab).toBe('#persona_workspace_tab_edit');
    });

    test('the Character menu tabs mount Nori, Miso and Taro tours on their own panels', () => {
        expect(shell).toMatch(/NN_CHARACTER_NATIVE_PAGES = Object\.freeze\(\{\s*characters: 'character-library',\s*groups: 'group-library',\s*persona: 'persona',\s*import: 'character-import',\s*creator: 'character-creator',?\s*\}\)/);
        expect(shell).toContain('mountNeconyanNativePage(nativePage, document.getElementById(\'sb_character_import_panel\'))');
        expect(shell).toContain('mountNeconyanNativePage(nativePage, document.getElementById(\'sb_character_creator_panel\'))');
        expect(shell).toContain('mountNeconyanNativePage(nativePage, document.getElementById(\'rm_characters_block\'))');
        expect(shell).toContain('if (heading.dataset.toolPage !== key) return;');
        expect(getToolTourSteps('character-library', { isShown: () => true }).map(step => step.id))
            .toEqual(['welcome', 'search', 'create', 'archive', 'view', 'bulk', 'cards', 'filters', 'done']);
        expect(getToolTourSteps('group-library', { isShown: () => true }).map(step => step.id))
            .toEqual(['welcome', 'create', 'search', 'bulk', 'list', 'filters', 'done']);
        expect(getToolTourSteps('character-import', { isShown: () => true }).map(step => step.id))
            .toEqual(['welcome', 'file', 'url', 'online', 'done']);
        expect(getToolTourSteps('character-import', { isShown: () => false }).map(step => step.id)).not.toContain('online');
        expect(getToolTourSteps('character-creator', { isShown: () => true }).map(step => step.id))
            .toEqual(['welcome', 'start', 'drafts', 'library', 'sections', 'dossier', 'convert', 'instructions', 'save', 'done']);
        expect(getToolTourSteps('character-creator', { isShown: () => false }).map(step => step.id))
            .toEqual(['welcome', 'done']);
        for (const key of ['character-library', 'group-library']) {
            const empty = getToolTourSteps(key, { isShown: () => true, empty: true }).find(step => ['cards', 'list'].includes(step.id));
            expect(empty.body).toContain('Create ');
        }
    });

    test('a tour on a shared Character panel ends when the tab changes, and skips the spacer in a clipped panel', () => {
        const source = read('../public/scripts/neconyan-tool-tour.js');
        expect(source).toContain('(hostKey !== undefined && hostKey !== tour.key)');
        expect(source).toContain('/^(hidden|clip)$/.test(getComputedStyle(tour.root).overflowY)');
    });

    test('Mewmory changes its first step when no Roleplay chat is open', () => {
        expect(getToolPage('mewmory').emptyWhen).toContain('data-mewmory-no-chat');
        expect(read('../public/scripts/mewmory/ui.js')).toContain('dataset.mewmoryNoChat');
        const [scope] = getToolTourSteps('mewmory', { isShown: () => true, empty: true }).filter(step => step.id === 'scope');
        const { emptyBody } = getToolPage('mewmory').steps.find(step => step.id === 'scope');
        expect(emptyBody).toBeTruthy();
        expect(scope.body).toBe(emptyBody);
    });

    test('Mewmory has its stylesheet before the panel first paints', () => {
        const html = read('../public/index.html');
        const link = html.match(/<link id="mewmory-css" href="(css\/mewmory\.css\?v=[^"]+)" rel="preload" as="style" data-sb-deferred-style data-sb-media="all">/);
        expect(link).not.toBeNull();
        const source = read('../public/scripts/mewmory/ui.js');
        expect(source).toContain(`style.href = '${link[1]}';`);
        const mount = source.slice(source.indexOf('export async function mountMewmory'));
        expect(mount.indexOf('await loadMewmoryStyles()')).toBeGreaterThan(-1);
        expect(mount.indexOf('await loadMewmoryStyles()')).toBeLessThan(mount.indexOf('render()'));
    });

    test('Mewmory walks through Settings even without a saved chat or visible settings pane', () => {
        const steps = getToolTourSteps('mewmory', { isShown: () => false, empty: true });
        for (const id of ['settings', 'roles', 'connection', 'privacy', 'limits', 'embeddings', 'updates', 'budgets', 'save']) {
            const step = steps.find(item => item.id === id);
            expect(step?.tab).toBe('#mewmory-tab-settings');
            expect(step.body.length).toBeGreaterThan(150);
        }
        expect(steps.find(step => step.id === 'connection').open).toEqual(['#mewmory-settings-models > summary', '#mewmory-role-extractor']);
        expect(steps.find(step => step.id === 'embeddings').open).toEqual(['#mewmory-settings-models > summary', '#mewmory-role-embedding']);
        for (const id of ['settings', 'updates', 'budgets']) expect(steps.find(step => step.id === id).open).toBe('#mewmory-settings-automatic > summary');
        for (const id of ['roles', 'privacy']) expect(steps.find(step => step.id === id).open).toBe('#mewmory-settings-models > summary');
        expect(steps.find(step => step.id === 'save').body).toContain('does not edit settings');
        expect(steps.find(step => step.id === 'save').body).toContain('Settings save automatically');
        const source = read('../public/scripts/neconyan-tool-tour.js');
        expect(source).toContain('new MutationObserver(refreshTourTarget)');
        expect(source).toContain('\'mewmory-tab-settings\': \'settings\'');
        expect(source).toContain('!event.isTrusted');
    });

    test('native shell pages and tool pages mount the blurb below the title and keep invitations in the page', () => {
        expect(shell).toContain('header.append(closeButton, eyebrow, title, headerIntro, subtitle, shellDescription)');
        expect(shell).toContain('mountToolPage(key, heading, host, headerHeading)');
        expect(shell).toContain('mountToolPage(mounted ? tool.id : \'\', heading, host, shell?.headerIntro)');
        expect(shell).toContain('if (headerHeading && headerHeading.dataset.toolPage !== key) return');
        expect(read('../public/css/neconyan.css')).toContain('.sb-shell-header:has(.neconyan-page-intro-header) > :is(.sb-shell-subtitle, .sb-shell-description) { display: none; }');
        expect(css).toContain('#left-nav-panel[data-neconyan-native-page=\'connections\'] .neconyan-model-provider-stack');
    });

    test('a tool page without its own blurb keeps the Settings blurb out of its phone header', () => {
        expect(read('../public/css/neconyan-mobile-shell.css')).toContain('body.neconyan #user-settings-block.openDrawer[data-sb-active-tab=\'included-tool\'] .sb-shell-header .sb-shell-description { display: none; }');
    });

    test('the Calico top-right paw sits behind the first full-width card in settings panels', () => {
        expect(read('../public/css/neconyan-calico.css')).toContain(':root[data-neconyan-palette=\'calico\'] body.neconyan .sb-shell-panel-scroller { background-position: right 18px top 18px, 92% 24%, left 4px bottom 18px, 76% 97%, 0 0; }');
    });

    test('the Tour chip and the collapsed blurb stay one line tall but keep a 44px touch area', () => {
        const chip = css.match(/\n\.neconyan-tool-page-intro \.neconyan-tool-tour-button \{([^}]*)\}/)?.[1] ?? '';
        expect(chip).toContain('min-height: 28px;');
        expect(chip).toContain('white-space: nowrap;');
        expect(css).toMatch(/> \.neconyan-tool-tour-button \{\s*min-height: 28px;\s*min-block-size: 28px;/);
        expect(css).toMatch(/> \.neconyan-page-intro-toggle \{[^}]*min-height: 28px;/);
        const touch = css.slice(css.indexOf('@media (pointer: coarse)'));
        expect(touch).toContain('.neconyan-tool-page-intro > :is(.neconyan-tool-tour-button, .neconyan-page-intro-toggle)::before');
        expect(touch).toContain('top: min(0px, calc((100% - 44px) / 2));');
        expect(read('../public/css/neconyan-notes.css')).toContain('#neconyan-notes .neconyan-tool-page-intro > :is(.neconyan-page-intro-toggle, .neconyan-tool-tour-button) {\n    min-height: 28px;');
    });

    test('the phone tour card cannot be dragged sideways', () => {
        const css = read('../public/css/neconyan-tool-pages.css');
        const card = css.match(/#neconyan-tool-tour\.neconyan-tool-tour \{([^}]*)\}/)?.[1] ?? '';
        expect(card).toContain('overflow: auto;');
        expect(card).toContain('overflow-x: clip;');
        const phone = css.slice(css.lastIndexOf('@media (max-width: 768px)'));
        const actions = phone.match(/\.neconyan-tool-tour-actions \{([^}]*)\}/)?.[1] ?? '';
        expect(actions).toContain('bottom: -14px;');
        expect(actions).toContain('margin: 0 -14px -14px;');
        expect(actions).toContain('padding: 8px 14px 14px;');
    });

    test('Nori explains presets without pressing save, import or delete and skips unavailable controls', () => {
        const steps = getToolTourSteps('presets');
        expect(steps.map(step => step.id)).toEqual(['welcome', 'choose', 'save', 'copy', 'files', 'parameters', 'linking', 'prompts', 'done']);
        expect(getToolTourSteps('presets', { isShown: () => false }).map(step => step.id)).toEqual(['welcome', 'choose', 'done']);
        expect(steps.find(step => step.id === 'choose').targets).toEqual(expect.arrayContaining(['#sb-openai-preset-picker-button', '#sb-settings_preset_textgenerationwebui-picker-button', '#sb-settings_preset_novel-picker-button', '#sb-settings_preset-picker-button']));
        expect(steps.find(step => step.id === 'prompts').tab).toBe('#openai-tab-btn-prompts');
        expect(steps.find(step => step.id === 'parameters').tab).toBe('#openai-tab-btn-parameters');
        expect(steps.find(step => step.id === 'linking')).toMatchObject({ targets: ['#sb-openai-preset-linking'], tab: '#openai-tab-btn-parameters' });
        expect(steps.filter(step => step.open).map(step => [step.id, step.open])).toEqual([['files', '#respective-presets-block .sb-preset-more-toggle']]);
        expect(steps[0].body).toContain('won\'t change, save or delete');
        expect(steps.find(step => step.id === 'copy').body).toContain('keep the original preset unchanged');
        expect(steps.find(step => step.id === 'linking').body).toContain('Leave it off');
    });
});

describe('Agents page tour led by Taro', () => {
    const source = read('../public/scripts/neconyan-tool-tour.js');

    test('walks the page, the agent editor and the shared defaults in order', () => {
        const ids = getToolTourSteps('agents', { isShown: () => true }).map(step => step.id);
        expect(ids).toEqual(['welcome', 'overview', 'create', 'taro-guide', 'setups', 'more-tools', 'filters', 'card', 'card-actions',
            'editor-basics', 'editor-conditions', 'editor-before', 'editor-reply', 'editor-companion', 'editor-instructions',
            'editor-regex', 'editor-save', 'connections', 'rhythm', 'context', 'pawthfinder', 'glossary', 'done']);
        expect(getToolPage('agents').assistant).toBe('taro');
    });

    test('explains Run together, Run one at a time, and One prompt with cache guidance', () => {
        const steps = getToolTourSteps('agents', { isShown: () => true });
        const guideStep = steps.find(step => step.id === 'taro-guide');
        const rhythmStep = steps.find(step => step.id === 'rhythm');

        expect(guideStep.body).toContain('One prompt');
        expect(guideStep.body).toContain('Run together');
        expect(guideStep.body).toContain('Run one at a time');
        expect(guideStep.body).toContain('most cache-friendly');

        expect(rhythmStep.title).toBe('Together, one at a time, or one prompt');
        expect(rhythmStep.body).toContain('One prompt');
        expect(rhythmStep.body).toContain('Run together');
        expect(rhythmStep.body).toContain('Run one at a time');
        expect(rhythmStep.body).toContain('most cache-friendly');
        expect(rhythmStep.hint).toContain('One prompt');
    });

    test('editor steps run inside the agent editor dialog, opened from a card or the create button', () => {
        const page = getToolPage('agents');
        expect(page.dialogs.editor).toMatchObject({ root: '#ica--editor', close: '.popup-button-cancel', sectionSelect: '#ica--editor-section-select' });
        expect(page.dialogs.editor.openers).toEqual(['#ica--agentList .ica--agent-card .ica--btn-edit', '#ica--addAgent']);
        const editorSteps = page.steps.filter(step => step.dialog === 'editor').map(step => step.id);
        expect(editorSteps).toEqual(['editor-basics', 'editor-conditions', 'editor-before', 'editor-reply',
            'editor-companion', 'editor-instructions', 'editor-regex', 'editor-save']);
    });

    test('the tour moves its card into the modal, follows the phone section menu and closes the editor without saving', () => {
        expect(source).toContain('dialog.append(tour.card);');
        expect(source).toContain('select.dispatchEvent(new Event(\'change\', { bubbles: true }));');
        expect(source).toMatch(/function closeTourDialog\(\)[\s\S]*?findShown\(dialog, config\?\.close \?\? ''\)\?\.click\(\);/);
        expect(source).toContain('attributeFilter: [\'closing\', \'open\']');
        expect(source).toContain('findShown(dialog, \'.popup-controls\')');
        expect(source).toContain('window.innerHeight - controls.getBoundingClientRect().top');
        expect(source).toMatch(/export function endToolTour[\s\S]*?closeTourDialog\(\);/);
    });
});

describe('Notebooks opens as a page led by Miso', () => {
    const source = read('../public/scripts/neconyan-tool-tour.js');
    const notesApp = read('../public/scripts/notebooks/notes-app.js');
    const notesPanels = read('../public/scripts/notebooks/notes-panels.js');
    const css = read('../public/css/neconyan-notes.css');

    test('the page exists, answers to notebooks and starts and ends on the page chrome', () => {
        const page = getToolPage('notes');
        expect(page.assistant).toBe('miso');
        expect(page.name).toBe('Notebooks');
        expect(getToolPageKey('notebooks')).toBe('notes');
        expect(getToolPageKey('Notes')).toBe('notes');
        expect(page.kicker).toBeTruthy();
        expect(page.description).toBeTruthy();
        expect(page.invite).toBeTruthy();
        const steps = getToolTourSteps('notes', { isShown: () => true });
        expect(steps.map(step => step.id)).toEqual(['welcome', 'notebooks', 'create', 'find', 'editor', 'views', 'links', 'details', 'ai', 'tools', 'layout', 'done']);
        expect(steps[0].targets).toContain('.neconyan-tool-page-intro');
        expect(steps.at(-1).targets).toContain('.neconyan-tool-tour-button');
    });

    test('without a notebook the tour keeps the notebook step and changes its copy', () => {
        expect(getToolPage('notes').emptyWhen).toBe('.notes-nav-empty');
        expect(notesApp).toContain('class: \'notes-hint notes-nav-empty\'');
        const steps = getToolTourSteps('notes', { isShown: () => false, empty: true });
        expect(steps.map(step => step.id)).toEqual(['welcome', 'notebooks', 'done']);
        const { emptyBody } = getToolPage('notes').steps.find(step => step.id === 'notebooks');
        expect(emptyBody).toBeTruthy();
        expect(steps[1].body).toBe(emptyBody);
    });

    test('phone steps switch the Notebooks, Note and Details panes instead of skipping', () => {
        const steps = getToolTourSteps('notes', { isShown: () => true });
        const paneOf = id => steps.find(step => step.id === id).tab;
        for (const id of ['notebooks', 'create', 'find', 'tools']) expect(paneOf(id)).toBe('.notes-pane-tabs [data-pane="nav"]');
        for (const id of ['editor', 'views', 'links']) expect(paneOf(id)).toBe('.notes-pane-tabs [data-pane="note"]');
        for (const id of ['details', 'ai']) expect(paneOf(id)).toBe('.notes-pane-tabs [data-pane="details"]');
        expect(steps.find(step => step.id === 'ai').open).toEqual(['.notes-pane-tabs [data-pane="details"]', '.notes-detail-tabs [data-tab="ai"]']);
        expect(notesApp).toContain('tab.dataset.pane = pane;');
        expect(notesPanels).toContain('choice.dataset.tab = id;');
    });

    test('the Notes app mounts the tour on its own root and re-finds targets after the panes rebuild', () => {
        expect(notesApp).toContain('tour.mountToolPage(TOUR_PAGE_KEY, elements.intro, elements.root)');
        expect(notesApp).toContain('TOUR_PAGE_KEY = \'notes\'');
        expect(getToolPage('notes').rebuilds).toBe(true);
        expect(source).toContain('if (page.key === \'mewmory\' || page.rebuilds) {');
        expect(css).toMatch(/\.notes-app \{[^}]*overflow: hidden;/);
    });

    test('tour steps only ever press tabs and mobile disclosures, never save, delete or import controls', () => {
        const disclosures = new Set(['notebook-options', 'note-tools', 'help'].map(panel => `[aria-controls="notes-mobile-${panel}"]`));
        for (const step of getToolPage('notes').steps) {
            const opens = [].concat(step.open ?? []).concat(step.tab ?? []);
            for (const selector of opens) {
                expect(disclosures.has(selector) || /^\.notes-(pane|detail)-tabs \[data-(pane|tab)="[a-z]+"\]$/.test(selector)).toBe(true);
            }
        }
    });
});

describe('included tool panel intro cleanup and race safety', () => {
    const createDeferred = () => {
        let resolve;
        const promise = new Promise(done => {
            resolve = done;
        });
        return { promise, resolve };
    };

    const createStubElement = (tag, options = {}) => {
        const element = {
            tagName: tag.toUpperCase(),
            parentNode: null,
            children: [],
            className: options.className ?? '',
            dataset: {},
            hidden: false,
            textContent: options.text ?? '',
            scrollTop: 0,
            attrs: options.attrs ?? {},
            append(...nodes) {
                for (const node of nodes) {
                    if (!node) continue;
                    node.remove?.();
                    node.parentNode = element;
                    element.children.push(node);
                }
            },
            remove() {
                if (!element.parentNode) return;
                element.parentNode.children = element.parentNode.children.filter(child => child !== element);
                element.parentNode = null;
            },
            replaceChildren(...nodes) {
                for (const child of element.children) {
                    child.parentNode = null;
                }
                element.children = [];
                element.append(...nodes);
            },
            matches(selector) {
                if (!selector.startsWith('.')) return false;
                return String(element.className).split(/\s+/).includes(selector.slice(1));
            },
            querySelector(selector) {
                for (const child of element.children) {
                    if (child.matches(selector)) return child;
                    const nested = child.querySelector(selector);
                    if (nested) return nested;
                }
                return null;
            },
            addEventListener() {},
        };
        return element;
    };

    const createIncludedToolHarness = () => {
        const source = read('../public/scripts/neconyan-tabs.js').replace(/\r\n/g, '\n');
        const match = source.match(/^function buildIncludedToolPanel\(\) \{[\s\S]*?\n\}/m);
        expect(match).not.toBeNull();

        const shell = {
            root: createStubElement('div'),
            headerTitle: createStubElement('h2'),
            headerIntro: createStubElement('div', { className: 'neconyan-shell-page-intro' }),
            tabs: new Map([['included-tool', { label: 'Included tool' }]]),
        };
        let selectedTool = null;
        const endToolTour = jest.fn();
        const getKey = toolId => ({
            'third-party/MacroEnhanced': 'macro-enhanced',
            'quick-image-gen': 'quick-image-gen',
            regex: 'regex',
        }[toolId] ?? '');
        const mountToolPage = jest.fn((toolId, headingEl, _hostEl, headerIntroEl) => {
            headingEl.querySelector('.neconyan-tool-page-intro')?.remove();
            headingEl.querySelector('.neconyan-tool-tour-invite')?.remove();
            headerIntroEl?.replaceChildren();
            if (headerIntroEl) headerIntroEl.dataset.toolPage = '';
            if (toolId === 'third-party/MacroEnhanced') {
                headingEl.append(createStubElement('div', { className: 'neconyan-tool-page-intro' }));
            } else if (toolId === 'quick-image-gen' || toolId === 'regex') {
                headerIntroEl?.append(createStubElement('div', { className: 'neconyan-tool-page-intro' }));
                if (headerIntroEl) headerIntroEl.dataset.toolPage = toolId;
                headingEl.append(createStubElement('div', { className: 'neconyan-tool-tour-invite' }));
            }
        });
        const tourApi = {
            getToolPageKey: getKey,
            mountToolPage,
            endToolTour,
        };
        const waitForNeconyanNativeReady = jest.fn(async probe => Boolean(probe()));
        const withNeconyanToolTour = jest.fn(callback => callback(tourApi));

        const sandbox = {
            createShellPanel: ({ id }) => ({
                id,
                scroller: createStubElement('div'),
                searchRoot: null,
                onActivate: null,
                onDeactivate: null,
            }),
            createElement: createStubElement,
            getShellState: key => (key === 'right' ? shell : null),
            getSelectedIncludedTool: () => selectedTool,
            neconyanIncludedToolRestore: null,
            waitForNeconyanNativeReady,
            withNeconyanToolTour,
            neconyanToolTourModule: { endToolTour },
            openNeconyanNativeManage: jest.fn(),
            setInlineDrawerExpanded: jest.fn(),
            NeconyanExtensions: {
                restoreMountedUnits: jest.fn(),
                mountUnit: jest.fn((_label, contentEl, toolId) => {
                    if (toolId === 'neconyan-chats-archive') return false;
                    contentEl.append(createStubElement('div'));
                    return true;
                }),
            },
            NeconyanAgents: {
                mountPathfinderSettings: jest.fn(() => true),
            },
        };
        vm.createContext(sandbox);
        vm.runInContext(`${match[0]}\nthis.panelBundle = buildIncludedToolPanel();`, sandbox);

        const host = sandbox.panelBundle.scroller.children[0];
        const heading = host.children[0];
        return {
            panelBundle: sandbox.panelBundle,
            shell,
            host,
            heading,
            sandbox,
            endToolTour,
            mountToolPage,
            tourApi,
            waitForNeconyanNativeReady,
            withNeconyanToolTour,
            setSelectedTool: tool => {
                selectedTool = tool;
            },
        };
    };

    test('clears previous compact intro, header intro, tour invite, keys, and active tour before waitForNeconyanNativeReady resolves', async () => {
        const harness = createIncludedToolHarness();
        const { panelBundle, shell, host, heading, endToolTour, waitForNeconyanNativeReady, setSelectedTool } = harness;

        setSelectedTool({ id: 'third-party/MacroEnhanced', label: 'Macro Enhanced', present: true, unit: '#me-settings-drawer' });
        await panelBundle.onActivate();
        expect(heading.querySelector('.neconyan-tool-page-intro')).not.toBeNull();
        expect(host.dataset.toolPage).toBe('macro-enhanced');
        expect(shell.root.dataset.toolPage).toBe('macro-enhanced');

        endToolTour.mockClear();
        const pendingMacro = createDeferred();
        waitForNeconyanNativeReady.mockImplementationOnce(() => pendingMacro.promise);
        setSelectedTool({ id: 'neconyan-chats-archive', label: 'Chat Archive', present: true, unit: '' });
        const archiveActivation1 = panelBundle.onActivate();

        expect(heading.querySelector('.neconyan-tool-page-intro')).toBeNull();
        expect(host.dataset.toolPage).toBe('');
        expect(shell.root.dataset.toolPage).toBe('');
        expect(endToolTour).toHaveBeenCalledWith({ restoreFocus: false });

        pendingMacro.resolve(false);
        await archiveActivation1;

        setSelectedTool({ id: 'quick-image-gen', label: 'Quick Image Gen', present: true, unit: '#qig-settings' });
        await panelBundle.onActivate();
        expect(heading.querySelector('.neconyan-tool-tour-invite')).not.toBeNull();
        expect(shell.headerIntro.children).toHaveLength(1);
        expect(shell.headerIntro.dataset.toolPage).toBe('quick-image-gen');

        endToolTour.mockClear();
        const pendingQig = createDeferred();
        waitForNeconyanNativeReady.mockImplementationOnce(() => pendingQig.promise);
        setSelectedTool({ id: 'neconyan-chats-archive', label: 'Chat Archive', present: true, unit: '' });
        const archiveActivation2 = panelBundle.onActivate();

        expect(heading.querySelector('.neconyan-tool-tour-invite')).toBeNull();
        expect(shell.headerIntro.children).toHaveLength(0);
        expect(shell.headerIntro.dataset.toolPage).toBe('');
        expect(host.dataset.toolPage).toBe('');
        expect(shell.root.dataset.toolPage).toBe('');
        expect(endToolTour).toHaveBeenCalledWith({ restoreFocus: false });

        pendingQig.resolve(false);
        await archiveActivation2;
    });

    test('clears previous intro, header intro, keys, and active tour when selected tool is unavailable', async () => {
        const harness = createIncludedToolHarness();
        const { panelBundle, shell, host, heading, endToolTour, setSelectedTool } = harness;

        setSelectedTool({ id: 'quick-image-gen', label: 'Quick Image Gen', present: true, unit: '#qig-settings' });
        await panelBundle.onActivate();
        expect(heading.querySelector('.neconyan-tool-tour-invite')).not.toBeNull();
        expect(shell.headerIntro.children).toHaveLength(1);

        endToolTour.mockClear();
        setSelectedTool(null);
        await panelBundle.onActivate();

        expect(heading.querySelector('.neconyan-tool-page-intro')).toBeNull();
        expect(heading.querySelector('.neconyan-tool-tour-invite')).toBeNull();
        expect(shell.headerIntro.children).toHaveLength(0);
        expect(shell.headerIntro.dataset.toolPage).toBe('');
        expect(host.dataset.toolPage).toBe('');
        expect(shell.root.dataset.toolPage).toBe('');
        expect(endToolTour).toHaveBeenCalledWith({ restoreFocus: false });
    });

    test('ignores stale waitForNeconyanNativeReady and deferred withNeconyanToolTour callbacks after switching or deactivation', async () => {
        const harness = createIncludedToolHarness();
        const { panelBundle, shell, host, mountToolPage, tourApi, waitForNeconyanNativeReady, withNeconyanToolTour, setSelectedTool } = harness;

        const staleReady = createDeferred();
        waitForNeconyanNativeReady.mockImplementationOnce(() => staleReady.promise);
        setSelectedTool({ id: 'third-party/MacroEnhanced', label: 'Macro Enhanced', present: true, unit: '#me-settings-drawer' });
        const staleActivation = panelBundle.onActivate();

        setSelectedTool({ id: 'regex', label: 'Regexes', present: true, unit: '#regex_container' });
        await panelBundle.onActivate();
        expect(host.dataset.toolPage).toBe('regex');
        expect(mountToolPage).toHaveBeenCalledTimes(1);
        expect(mountToolPage).toHaveBeenCalledWith('regex', expect.anything(), host, shell.headerIntro);

        mountToolPage.mockClear();
        staleReady.resolve(true);
        await staleActivation;
        expect(mountToolPage).not.toHaveBeenCalled();
        expect(host.dataset.toolPage).toBe('regex');
        expect(shell.root.dataset.toolPage).toBe('regex');
        expect(shell.headerIntro.dataset.toolPage).toBe('regex');

        const queuedTourCallbacks = [];
        withNeconyanToolTour.mockImplementation(callback => {
            queuedTourCallbacks.push(callback);
        });
        mountToolPage.mockClear();

        setSelectedTool({ id: 'third-party/MacroEnhanced', label: 'Macro Enhanced', present: true, unit: '#me-settings-drawer' });
        await panelBundle.onActivate();
        setSelectedTool({ id: 'regex', label: 'Regexes', present: true, unit: '#regex_container' });
        await panelBundle.onActivate();

        queuedTourCallbacks[0](tourApi);
        expect(mountToolPage).not.toHaveBeenCalled();
        expect(host.dataset.toolPage).toBe('');

        queuedTourCallbacks[1](tourApi);
        expect(mountToolPage).toHaveBeenCalledTimes(1);
        expect(host.dataset.toolPage).toBe('regex');

        mountToolPage.mockClear();
        setSelectedTool({ id: 'quick-image-gen', label: 'Quick Image Gen', present: true, unit: '#qig-settings' });
        await panelBundle.onActivate();
        panelBundle.onDeactivate();
        queuedTourCallbacks[2](tourApi);
        expect(mountToolPage).not.toHaveBeenCalled();
        expect(host.dataset.toolPage).toBe('');
        expect(shell.root.dataset.toolPage).toBe('');
        expect(shell.headerIntro.dataset.toolPage).toBe('');
    });

    test('onDeactivate clears intro, invite, keys, and active tour synchronously without triggering lazy tour import', async () => {
        const harness = createIncludedToolHarness();
        const { panelBundle, shell, host, heading, sandbox, endToolTour, withNeconyanToolTour, setSelectedTool } = harness;

        setSelectedTool({ id: 'quick-image-gen', label: 'Quick Image Gen', present: true, unit: '#qig-settings' });
        await panelBundle.onActivate();
        expect(heading.querySelector('.neconyan-tool-tour-invite')).not.toBeNull();
        expect(shell.headerIntro.children).toHaveLength(1);

        endToolTour.mockClear();
        withNeconyanToolTour.mockClear();
        panelBundle.onDeactivate();

        expect(heading.querySelector('.neconyan-tool-page-intro')).toBeNull();
        expect(heading.querySelector('.neconyan-tool-tour-invite')).toBeNull();
        expect(shell.headerIntro.children).toHaveLength(0);
        expect(shell.headerIntro.dataset.toolPage).toBe('');
        expect(host.dataset.toolPage).toBe('');
        expect(shell.root.dataset.toolPage).toBe('');
        expect(endToolTour).toHaveBeenCalledWith({ restoreFocus: false });
        expect(withNeconyanToolTour).not.toHaveBeenCalled();

        sandbox.neconyanToolTourModule = null;
        expect(() => panelBundle.onDeactivate()).not.toThrow();
        expect(withNeconyanToolTour).not.toHaveBeenCalled();
    });
});
