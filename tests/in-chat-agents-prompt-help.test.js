import { describe, test, expect, jest, beforeAll } from '@jest/globals';
import fs from 'node:fs';

let translations = {};
let help;
let quick;

beforeAll(async () => {
    await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
        getCurrentLocale: () => 'en',
        localizeMessage: text => String(text ?? ''),
        t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
        translate: (text, key = null) => translations[key || text] ?? text,
    }));
    await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
        escapeHtml: value => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;'),
    }));
    await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
        getAgents: () => [],
        getCompanionConfig: () => ({}),
        isCompanionAgent: agent => agent?.execution === 'companion',
        isCompanionPromptExcluded: () => false,
        setCompanionPromptExcluded: jest.fn(),
    }));
    help = await import('../public/scripts/extensions/in-chat-agents/companion/prompt-help.js');
    quick = await import('../public/scripts/extensions/in-chat-agents/companion/companion-quick-controls.js');
});

const KEYS = ['exclude', 'paused', 'history', 'historyCount', 'all', 'feedback', 'feedbackDepth', 'placement', 'insertDepth', 'hiddenHost'];

describe('prompt help text', () => {
    test('every setting under "Sent to the main chat model" has an explanation, and unknown keys have none', () => {
        for (const key of KEYS) {
            expect(String(help.getPromptHelpText(key, { category: 'companion' })).trim()).not.toBe('');
        }
        expect(help.getPromptHelpText('nope')).toBe('');
        expect(help.getPromptHelpText('history')).not.toBe('');
    });

    test('excluding a companion says what still works, and Dice Roller has no notes to keep', () => {
        expect(help.getPromptHelpText('exclude', { category: 'companion' })).toBe(
            'The main chat model gets nothing from this companion while this is on. Other companions linked under Connections can still read its notes. '
            + 'This companion can still run, remember its notes and show them where you chose.',
        );
        expect(help.getPromptHelpText('exclude', { id: 'tpl-dice-roller-companion', category: 'companion' })).toContain('You can still roll and see the results.');
        expect(help.getPromptExclusionFollowUp({ category: 'companion' })).toBe('This companion can still run, remember its notes and show them where you chose.');
        expect(quick.getCompanionPromptExclusionHelp({ category: 'companion' })).toBe(help.getPromptExclusionFollowUp({ category: 'companion' }));
    });

    test('the paused line, the tracker note and the block note follow the state they describe', () => {
        expect(help.getPromptHelpText('paused')).toMatch(/^While this is on, the main chat model gets nothing from this companion\./);
        expect(help.getPromptHelpText('feedback', { category: 'companion' })).not.toContain('Converting a tracker to a companion turns this on.');
        expect(help.getPromptHelpText('feedback', { category: 'tracker' })).toContain('Converting a tracker to a companion turns this on.');
        const guidance = 'This companion sends its guidance even with this off.';
        expect(help.getPromptHelpText('feedback', { category: 'companion' })).not.toContain(guidance);
        expect(help.getPromptHelpText('feedback', { sourceTemplateId: 'tpl-plot-compass-companion' })).toContain(guidance);
        expect(help.getPromptHelpText('feedback', { sourceTemplateId: 'tpl-trope-guard-companion' })).toContain(guidance);
        const blockNote = 'The block uses the settings under What it changes. A Block depth replaces its Position and Depth.';
        expect(help.getPromptHelpText('placement')).not.toContain(blockNote);
        expect(help.getPromptHelpText('placement', {}, { block: true })).toContain(blockNote);
        expect(help.getPromptHelpText('insertDepth')).toContain('Leave it blank to use Position and Depth under What it changes.');
    });

    test('each explanation names the main chat model, and none claims a change waits for the next note here', () => {
        for (const key of ['exclude', 'paused', 'history', 'historyCount', 'all', 'feedback']) {
            expect(help.getPromptHelpText(key)).toContain('main chat model');
        }
        // Saving rewrites the notes already in the open chat (syncCompanionChatHistoryConfig).
        for (const key of ['historyCount', 'hiddenHost']) {
            expect(help.getPromptHelpText(key)).toContain('applies to this chat straight away');
        }
        const card = quick.buildCompanionQuickControlsHtml({ id: 'a', name: 'Alpha', execution: 'companion', companion: {} }, { scope: 'card' });
        expect(card).toContain('This is the model that writes your replies. To share notes with other companions, use Connections.');
    });

    test('a blank How many history notes is offered as all only on the companion card and panel', () => {
        const opening = 'How many saved notes the main chat model gets, counting back from the newest.';
        const later = 'Once saved, a change applies to this chat straight away and to other chats after the companion’s next note there.';
        // Quick settings and the editor keep the saved number when the field is cleared.
        expect(help.getPromptHelpText('historyCount')).toBe(`${opening} ${later}`);
        expect(help.getPromptHelpText('historyCount')).not.toContain('Leave it blank to send all of them.');
        // There, clearing the field turns it into all notes.
        expect(help.getPromptHelpText('historyCount', {}, { compact: true })).toBe(`${opening} Leave it blank to send all of them. ${later}`);
        const card = quick.buildCompanionQuickControlsHtml(
            { id: 'a', name: 'Alpha', execution: 'companion', companion: { includeInChatHistory: true } },
            { scope: 'card' },
        );
        expect(card).toContain('Leave it blank to send all of them.');
    });

    test('explanations go through the translator', () => {
        translations = { 'Send the newest notes': 'Aktuelle Notizen einbeziehen' };
        try {
            expect(help.getPromptHelpLabel('Send the newest notes')).toBe('Aktuelle Notizen einbeziehen: more information');
        } finally {
            translations = {};
        }
    });
});

describe('prompt help markup', () => {
    test('one button and one tooltip, named after the setting, starting closed', () => {
        const html = help.buildPromptHelpHtml({ label: 'How many history notes', text: 'Choose all <completed> notes.' });
        expect(html).toContain('<button type="button" class="ica--prompt-help-btn" aria-label="How many history notes: more information"');
        expect(html).toMatch(/aria-describedby="(ica--prompt-help-How-many-history-notes)" aria-controls="\1" aria-expanded="false" data-prompt-help><\/button>/);
        expect(html).toContain('<span class="ica--prompt-help-tip" id="ica--prompt-help-How-many-history-notes"');
        // The text sits in a body of its own, so the body can scroll without cutting off the box's arrow.
        expect(html).toContain('role="tooltip" popover="manual" hidden data-i18n-ignore><span class="ica--prompt-help-tip-body">Choose all &lt;completed&gt; notes.</span></span>');
        expect(help.buildPromptHelpHtml({ label: 'A', text: 'a', id: 'tip-a' })).toContain('id="tip-a" role="tooltip"');
        expect(help.buildPromptHelpHtml({ label: 'A', text: ['one', '', 'two'] })).toContain('class="ica--prompt-help-tip-body">one two</span>');
    });

    test('a tooltip id names its surface, its agent and its line, and changes for none of them twice', () => {
        const panel = help.promptHelpId('panel', 'a', 'exclude');
        expect(panel).toBe('ica--prompt-help-panel-a-exclude');
        expect(help.promptHelpId('panel', 'a', 'exclude')).toBe(panel);
        // The card, the panel and the dashboard can show one agent at the same time without sharing an id.
        expect(help.promptHelpId('card', 'a', 'exclude')).not.toBe(panel);
        expect(help.promptHelpId('dashboard', 'a', 'exclude')).not.toBe(panel);
        expect(help.promptHelpId('panel', 'b', 'exclude')).not.toBe(panel);
        expect(help.promptHelpId('panel', 'a', 'paused')).not.toBe(panel);
        // Spaces and selector punctuation become dashes, so the id stays plain in markup.
        expect(help.promptHelpId('quick settings', 'agent one/two', 'history count')).toBe('ica--prompt-help-quick-settings-agent-one-two-history-count');
        expect(help.promptHelpId('panel', undefined, '')).toBe('ica--prompt-help-panel--');
    });

    test('the same help drawn again has the same id, with or without an explicit one', () => {
        const first = help.buildPromptHelpHtml({ label: 'How many history notes', text: 'Choose all <completed> notes.' });
        const again = help.buildPromptHelpHtml({ label: 'How many history notes', text: 'Choose all <completed> notes.' });
        expect(again).toBe(first);
        expect(first).toContain('id="ica--prompt-help-How-many-history-notes"');
        // A companion panel compares its markup with what it was drawn from, so the ids must repeat.
        const agent = { id: 'a', name: 'Alpha', execution: 'companion', companion: { includeInChatHistory: true, feedback: { enabled: true } } };
        const card = quick.buildCompanionQuickControlsHtml(agent, { scope: 'card' });
        expect(quick.buildCompanionQuickControlsHtml(agent, { scope: 'card' })).toBe(card);
        const panel = quick.buildCompanionQuickControlsHtml(agent, { scope: 'panel' });
        expect(panel).toContain('id="ica--prompt-help-panel-a-exclude"');
        expect(panel).not.toContain('ica--prompt-help-card-a-');
        expect(card).toContain('id="ica--prompt-help-card-a-exclude"');
    });

    test('every help button in a string is usable by assistive technology', () => {
        const html = quick.buildCompanionQuickControlsHtml(
            { id: 'a', name: 'Alpha', execution: 'companion', companion: { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryPlacement: 'block', feedback: { enabled: true, depth: 2 } } },
            { scope: 'card' },
        );
        const buttons = [...html.matchAll(/<button[^>]*class="ica--prompt-help-btn"[^>]*>/g)].map(match => match[0]);
        expect(buttons.length).toBeGreaterThanOrEqual(5);
        expect(html).toContain('data-prompt-help></button>');
        for (const button of buttons) {
            expect(button).toMatch(/aria-label="[^"]+: more information"/);
            expect(button).toMatch(/aria-describedby="ica--prompt-help-card-a-[A-Za-z]+"/);
            // The button says which tooltip it opens, and that is the tooltip that describes it.
            expect(button).toMatch(/aria-describedby="(ica--prompt-help-card-a-[A-Za-z]+)" aria-controls="\1"/);
            expect(button).toContain('type="button"');
        }
        // Every tooltip has its own id, so a control never points at another line's explanation.
        const ids = [...html.matchAll(/id="(ica--prompt-help-[^"]+)"/g)].map(match => match[1]);
        expect(new Set(ids).size).toBe(ids.length);
        for (const button of buttons) {
            expect(ids).toContain(button.match(/aria-controls="([^"]+)"/)[1]);
        }
        expect(html).not.toContain(' title="');
    });

    test('every card label shares one line with its own button, so the button never drops below it', () => {
        const agent = { id: 'a', name: 'Alpha', execution: 'companion', companion: { includeInChatHistory: true, includeAllChatHistory: false, chatHistoryPlacement: 'block', chatHistoryInsertDepth: 4, feedback: { enabled: true, depth: 2 } } };
        const html = quick.buildCompanionQuickControlsHtml(agent, { scope: 'card' });
        const panel = quick.buildCompanionQuickControlsHtml(agent, { scope: 'panel' });
        for (const built of [html, panel]) {
            // Each line opens with its label or note, and holds one button after it.
            const marker = '<span class="ica--prompt-line">';
            const lines = [];
            for (let at = built.indexOf(marker); at !== -1; at = built.indexOf(marker, at + marker.length)) {
                let depth = 0;
                const spans = /<span\b|<\/span>/g;
                spans.lastIndex = at;
                for (let match = spans.exec(built); match; match = spans.exec(built)) {
                    depth += match[0] === '</span>' ? -1 : 1;
                    if (depth === 0) {
                        lines.push(built.slice(at, match.index + match[0].length));
                        break;
                    }
                }
            }
            // History is off in this setup, so the block depth pair is not built; the other five are.
            const buttons = [...built.matchAll(/class="ica--prompt-help-btn"/g)].length;
            expect(buttons).toBeGreaterThanOrEqual(5);
            expect(lines).toHaveLength(buttons);
            for (const line of lines) {
                expect(line.match(/class="ica--prompt-help-btn"/g)).toHaveLength(1);
                const labelAt = line.search(/<(label|small)\b/);
                expect(line.slice(marker.length, labelAt)).toMatch(/^\s*$/);
                expect(line.indexOf('<span class="ica--prompt-help">')).toBeGreaterThan(labelAt);
            }
        }
        // The paused note takes a line of its own, under the switch it explains.
        const source = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/companion-quick-controls.js', import.meta.url), 'utf8');
        expect(source).toContain('<span class="ica--prompt-line"><small>Nothing is sent to the main chat model</small>${promptHelp(\'paused\', \'Nothing is sent to the main chat model\')}</span>');
    });

    test('the phone rules keep each button a disc at the end of its line', () => {
        const css = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8');
        /** The declarations of the rule that starts with `selector`. */
        const declarations = selector => css.slice(css.indexOf(selector)).match(/\{([^}]*)\}/)[1];
        const line = declarations('.ica--prompt-line {');
        expect(line).toContain('flex-wrap: nowrap');
        expect(declarations('.ica--prompt-line > :first-child {')).toMatch(/flex: 1 1 auto;\s+min-width: 0;/);
        // The phone theme rounds buttons through this variable, and gives every button in the settings
        // drawer, the editor and the dashboard a 44px box; the disc answers both without `!important`.
        expect(declarations('.ica--prompt-help-btn {')).toContain('--neconyan-control-radius: 999px;');
        const disc = declarations(':is(#ica--settings, #ica--editor, .ica--cdash) .ica--prompt-help .ica--prompt-help-btn {');
        expect(disc).toMatch(/width: 22px;\s+height: 22px;\s+min-width: 22px;\s+min-height: 22px;\s+padding: 0;/);
        expect(disc).not.toContain('!important');
        // A button's hit area reaches 5px around it on desktop and 11px on a phone: a line is at least as tall
        // as that, and a line of the editor that stacks its field keeps its button clear of the line above.
        expect(line).toContain('min-height: 32px');
        expect(declarations('.ica--prompt-line {\n        min-height')).toContain('min-height: 44px');
        expect(declarations('#ica--editor .ica--prompt-line--stack {')).toContain('padding-top: 5px');
        expect(declarations('    #ica--editor .ica--prompt-line--stack {')).toContain('padding-top: 11px');
    });

    test('the editor\'s own help buttons are wired the same way', () => {
        const editor = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/editor.html', import.meta.url), 'utf8');
        // One wrapper: the button, then its tip, whose text sits in a body of its own.
        // The outer match takes the tip's and the wrapper's closing tags, so each part ends with the body's own.
        const wraps = [...editor.matchAll(/<span class="ica--prompt-help">(.*)<\/span><\/span>/g)].map(match => match[1]);
        expect(wraps.length).toBe(10);
        for (const wrap of wraps) {
            const describedBy = wrap.match(/<button[^>]*aria-describedby="([^"]+)"[^>]*>/)?.[1];
            expect(describedBy).toMatch(/^ica--companion-[a-z-]+-help$/);
            expect(wrap).toContain(`aria-describedby="${describedBy}" aria-controls="${describedBy}" aria-expanded="false"`);
            expect(wrap).toContain('data-prompt-help-label="');
            expect(wrap).toMatch(/^<button type="button" [^>]*><\/button><span class="ica--prompt-help-tip" [^>]*><span class="ica--prompt-help-tip-body">[^<]+<\/span>$/);
            // Each tip starts closed and carries the key its text is refreshed from.
            expect(wrap).toContain(`<span class="ica--prompt-help-tip" id="${describedBy}" role="tooltip" popover="manual" hidden data-i18n-ignore data-prompt-help-key="`);
        }
        // A cleared How many history notes keeps the saved number here, so it is never offered as all.
        expect(wraps.find(wrap => wrap.includes('id="ica--companion-history-count-help"'))).not.toContain('Leave it blank to send all of them.');
    });

    test('Escape focuses the button before it closes the tooltip, so a tooltip opened by a hover stays closed', () => {
        const source = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/prompt-help.js', import.meta.url), 'utf8');
        const handlers = [...source.matchAll(/function on(?:Document)?Keydown\(event\) \{([\s\S]*?)\n\}/g)].map(match => match[1]);
        expect(handlers.length).toBe(2);
        for (const body of handlers) {
            const focus = body.indexOf('btn.focus({ preventScroll: true });');
            // Focusing a button that was only hovered opens its tooltip, so the close has to come last.
            expect(focus).toBeGreaterThan(body.indexOf('event.stopPropagation();'));
            expect(body.lastIndexOf('closePromptHelp();')).toBeGreaterThan(focus);
        }
    });

    test('Sent to the main chat model stacks full-width prompt lines, trims mobile paper radius, and clears disabled brightness filter', () => {
        const css = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/style.css', import.meta.url), 'utf8');
        const neconyanCss = fs.readFileSync(new URL('../public/css/neconyan.css', import.meta.url), 'utf8');
        const mobileShellCss = fs.readFileSync(new URL('../public/css/neconyan-mobile-shell.css', import.meta.url), 'utf8');
        const declarations = selector => css.slice(css.indexOf(selector)).match(/\{([^}]*)\}/)[1];

        expect(declarations('.ica--companion-prompt-settings.ica--advanced-options > summary {')).toContain('list-style: none');
        expect(declarations('.ica--companion-prompt-settings.ica--advanced-options > summary {')).toContain('user-select: none');
        expect(declarations('.ica--companion-prompt-settings.ica--advanced-options > summary::-webkit-details-marker {')).toContain('display: none');
        expect(declarations('.ica--companion-quick-history > .ica--prompt-line {')).toContain('width: 100%');
        expect(declarations('.ica--companion-quick-depth input.text_pole {')).toContain('--neconyan-control-radius: 7px');
        expect(declarations('.ica--companion-quick-depth input.text_pole {')).toContain('text-align: center');
        expect(declarations('.ica--companion-quick-history--group[data-prompt-disabled=\'true\'] input:disabled {')).toContain('filter: none');
        expect(neconyanCss).not.toContain('.ica--companion-quick-history');
        expect(mobileShellCss).not.toContain('.ica--companion-quick-history');
    });
});
