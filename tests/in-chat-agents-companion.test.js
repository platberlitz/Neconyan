/* global globalThis */
import { describe, test, expect, jest, beforeEach } from '@jest/globals';
import fs from 'node:fs';

const templateDir = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);

function readTemplate(filename) {
    return JSON.parse(fs.readFileSync(new URL(filename, templateDir), 'utf8'));
}

function createEventSource() {
    const handlers = new Map();

    return {
        on: jest.fn((event, handler) => {
            const eventHandlers = handlers.get(event) ?? [];
            eventHandlers.push(handler);
            handlers.set(event, eventHandlers);
        }),
        emit: jest.fn(async (event, ...args) => {
            const eventHandlers = [...(handlers.get(event) ?? [])];
            for (const handler of eventHandlers) {
                await handler(...args);
            }
        }),
        removeListener: jest.fn(),
    };
}

describe('companion card ui', () => {
    let chat;
    let chatMetadata;
    let characters;
    let this_chid;
    let eventSource;
    let eventTypes;
    let agents;
    let sanitize;
    let encodeStyleTags;
    let decodeStyleTags;
    let jqueryObject;
    let powerUser;
    let batchReaderChange;
    let settleScroll;
    let isCompanionRunStoppableMock;
    let stopCompanionRunMock;
    let stopServerReplyCompanionMock;

    async function importCompanionUi() {
        jest.resetModules();
        await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
            getCurrentLocale: () => 'en',
            localizeMessage: text => String(text ?? ''),
            translate: text => text,
            t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
        }));
        isCompanionRunStoppableMock = jest.fn(() => true);
        stopCompanionRunMock = jest.fn(async () => true);
        stopServerReplyCompanionMock = jest.fn(async () => true);

        await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/companion/plot-compass-context.js', () => ({
            getPlotCompassIdentity: () => ({ avatar: 'character.png', chatId: 'chat-1' }),
        }));

        sanitize = jest.fn(html => String(html));
        encodeStyleTags = jest.fn(text => String(text).replaceAll(/<style>(.+?)<\/style>/gims, (_, match) => {
            return `<custom-style>${encodeURIComponent(match)}</custom-style>`;
        }));
        decodeStyleTags = jest.fn((text, { prefix } = {}) => String(text).replaceAll(/<custom-style>(.+?)<\/custom-style>/gms, (_, match) => {
            return `<style data-prefix="${prefix}">${decodeURIComponent(match)}</style>`;
        }));

        await jest.unstable_mockModule('../public/lib.js', () => ({
            DOMPurify: { sanitize },
            showdown: {
                Converter: class {
                    makeHtml(text) {
                        return `<md>${text}</md>`;
                    }
                },
            },
        }));

        await jest.unstable_mockModule('../public/scripts/chats.js', () => ({
            encodeStyleTags,
            decodeStyleTags,
            isExternalMediaAllowed: () => true,
        }));

        await jest.unstable_mockModule('../public/script.js', () => ({
            chat,
            chat_metadata: chatMetadata,
            characters,
            this_chid,
            changeMessageBelowReader: jest.fn((_element, mutate) => mutate()),
            changeMessagesBelowReader: (batchReaderChange = jest.fn((_elements, mutate) => mutate())),
            runWhenChatScrollSettles: (settleScroll = jest.fn(callback => callback())),
            saveChatDebounced: jest.fn(),
            substituteParams: jest.fn((value, options = {}) => String(value ?? '')
                .replaceAll('{{user}}', 'Traveler')
                .replaceAll('{{char}}', options.name2Override || 'Assistant')
                .replaceAll('{{original}}', options.original ?? '')),
            substituteParamsExtended: jest.fn(value => String(value ?? '')),
            getShortModelName: jest.fn(model => String(model ?? '').split('/').pop()),
        }));

        await jest.unstable_mockModule('../public/scripts/power-user.js', () => ({
            power_user: powerUser,
        }));

        await jest.unstable_mockModule('../public/scripts/events.js', () => ({
            eventSource,
            event_types: eventTypes,
        }));

        await jest.unstable_mockModule('../public/scripts/popup.js', () => ({
            Popup: class {},
            POPUP_TYPE: { CONFIRM: 1 },
            POPUP_RESULT: { AFFIRMATIVE: 1 },
        }));

        await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
            escapeHtml: jest.fn(value => String(value ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')),
            regexFromString: jest.fn(value => {
                const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
                return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
            }),
            uuidv4: jest.fn(() => 'test-uuid'),
        }));

        await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-store.js', () => ({
            areAgentsGloballyEnabled: jest.fn(() => true),
            getAgentById: jest.fn(id => agents.find(agent => agent.id === id)),
            getAgentRegexScripts: jest.fn(agent => Array.isArray(agent?.regexScripts) ? agent.regexScripts : []),
            getCompanionConfig: jest.fn(() => ({ displayMode: 'card' })),
            getEnabledAgents: jest.fn(() => [...agents]),
            isAgentHidden: jest.fn(() => false),
            isCompanionAgent: jest.fn(agent => agent?.execution === 'companion' || agent?.category === 'companion'),
            saveAgent: jest.fn(async (id, { update }) => {
                const agent = agents.find(agent => agent.id === id);
                Object.assign(agent, update(structuredClone(agent)));
            }),
        }));

        await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/agent-runner.js', () => ({
            captureMessageTargetState: jest.fn(message => ({ message, swipe: message?.swipe_id })),
            isMessageTargetCurrent: jest.fn((message, target) => message === target.message && message.swipe_id === target.swipe),
        }));

        await jest.unstable_mockModule('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js', () => ({
            COMPANION_RESULTS_UPDATED_EVENT: 'companion_results_updated',
            MAX_COMPANION_RESULT_CHARS: 65536,
            captureCompanionResultTarget: jest.fn(() => () => true),
            collectRecentCompanionResults: jest.fn(() => []),
            emitCompanionResultsUpdated: jest.fn(async () => {}),
            deleteCompanionResult: jest.fn(),
            getCompanionResults: jest.fn(message => message?.extra?.inChatAgentCompanionResults ?? {}),
            getDisplayedCompanionResults: jest.fn(message => message?.extra?.inChatAgentCompanionResults ?? {}),
            isCompanionRunStoppable: isCompanionRunStoppableMock,
            isServerReplyCompanionStopping: jest.fn(() => false),
            stopCompanionRun: stopCompanionRunMock,
            stopServerReplyCompanion: stopServerReplyCompanionMock,
            getLatestAssistantCompanionMessageIndex: jest.fn(() => chat.findLastIndex(message => message && !message.is_user && !message.is_system)),
            getLatestValidCompanionMessageIndex: jest.fn(() => Math.max(0, chat.length - 1)),
            runCompanionAgentOnMessage: jest.fn(async () => ({ status: 'done' })),
            runCompanionsOnMessage: jest.fn(async () => ({})),
            updateCompanionResult: jest.fn(),
        }));

        return await import('../public/scripts/extensions/in-chat-agents/companion/companion-ui.js');
    }

    beforeEach(() => {
        chat = [];
        chatMetadata = {};
        characters = [];
        this_chid = undefined;
        powerUser = { timestamp_model_name_short: false };
        eventSource = createEventSource();
        eventTypes = {
            CHAT_CHANGED: 'chat_changed',
            CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
            USER_MESSAGE_RENDERED: 'user_message_rendered',
            MESSAGE_UPDATED: 'message_updated',
            MESSAGE_EDITED: 'message_edited',
            MESSAGE_SWIPED: 'message_swiped',
            MESSAGE_DELETED: 'message_deleted',
            MORE_MESSAGES_LOADED: 'more_messages_loaded',
        };
        agents = [{
            id: 'companion-tracker',
            name: 'Status Companion',
            execution: 'companion',
            regexScripts: [{
                id: 'beautifier',
                scriptName: 'Status Card',
                findRegex: '/\\[STATUS\\|([^\\]]+)\\]/g',
                replaceString: '<div class="status">$1</div>',
                placement: [2],
                disabled: false,
                markdownOnly: true,
                promptOnly: false,
                substituteRegex: 0,
            }],
        }];
        globalThis.toastr = {
            info: jest.fn(),
            success: jest.fn(),
            warning: jest.fn(),
            error: jest.fn(),
        };
        globalThis.document = {
            addEventListener: jest.fn(),
            querySelector: jest.fn(() => null),
            querySelectorAll: jest.fn(() => []),
        };
        jqueryObject = {};
        Object.assign(jqueryObject, {
            on: jest.fn(() => jqueryObject),
            each: jest.fn(),
            find: jest.fn(() => jqueryObject),
            first: jest.fn(() => jqueryObject),
            toggle: jest.fn(),
            remove: jest.fn(),
            html: jest.fn(() => jqueryObject),
            after: jest.fn(),
            append: jest.fn(),
            closest: jest.fn(() => jqueryObject),
            attr: jest.fn(() => ''),
            length: 0,
        });
        globalThis.$ = jest.fn(() => jqueryObject);
    });

    test('applies the agent regex to markdown cards before conversion', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: 'Note start [STATUS|calm] end',
            format: 'markdown',
        }, { name: 'Aria' });

        expect(html).toBe('<md>Note start <div class="status">calm</div> end</md>');
        expect(sanitize).toHaveBeenCalled();
    });

    test('Trope Guard notes say when a reply was caught and rewritten, or why the rewrite failed', async () => {
        const { buildTropeGuardRewriteNotice } = await importCompanionUi();

        const rewritten = buildTropeGuardRewriteNotice({ tropeGuardRewrite: { status: 'rewritten', tropes: ['Possessive <growling>', 'Amnesia'] } });
        expect(rewritten).toContain('data-status="rewritten"');
        expect(rewritten).toContain('Caught and rewritten:');
        expect(rewritten).toContain('Possessive &lt;growling&gt;; Amnesia');

        const explained = buildTropeGuardRewriteNotice({ tropeGuardRewrite: { status: 'rewritten', tropes: ['Wall pins - she pins him; by the door'] } });
        expect(explained).toContain('<strong data-i18n-ignore>Wall pins</strong>');
        const saved = buildTropeGuardRewriteNotice({ tropeGuardRewrite: { status: 'rewritten', tropes: ['Enemies - lovers - they kiss'], names: ['Enemies - lovers'] } });
        expect(saved).toContain('<strong data-i18n-ignore>Enemies - lovers</strong>');

        const failed = buildTropeGuardRewriteNotice({ tropeGuardRewrite: { status: 'failed', tropes: ['Amnesia'], error: 'Provider offline' } });
        expect(failed).toContain('data-status="failed"');
        expect(failed).toContain('could not rewrite the reply, so the original is kept.');
        expect(failed).toContain('Provider offline');

        expect(buildTropeGuardRewriteNotice({ tropeGuardRewrite: { status: 'rewritten', tropes: [] } })).toContain('Caught a trope and rewrote the reply.');
        expect(buildTropeGuardRewriteNotice({ status: 'done' })).toBe('');
    });

    test('group notes say who heard them in British English, mark whispers Private and name who is away', async () => {
        characters.push({ avatar: 'juniper.png', name: 'Juniper' }, { avatar: 'miso.png', name: 'Miso' }, { avatar: 'bram.png', name: 'Bram' }, { avatar: 'odette.png', name: 'Odette' });
        const { buildCompanionHeardLine } = await importCompanionUi();

        expect(buildCompanionHeardLine({ by: ['juniper.png', 'miso.png', 'bram.png'], away: ['odette.png'] }))
            .toBe('<p class="ica--companion-heard"><span>Heard by <span data-i18n-ignore>Juniper, Miso and Bram</span></span><span aria-hidden="true"> · </span><span><span data-i18n-ignore>Odette</span> is away</span></p>');
        const whisper = buildCompanionHeardLine({ by: ['juniper.png'], away: ['odette.png', 'miso.png'], private: true });
        expect(whisper).toContain('<span class="ica--companion-private">Private</span>');
        expect(whisper).toContain('Odette and Miso</span> are away');
        expect(buildCompanionHeardLine(undefined)).toBe('');
    });

    // Inline companion cards keep regenerate, repair, edit, copy and delete; tagged agents may add one purpose-built action.
    // Hiding an agent lives in the companion panel; agent settings live behind Workspace.
    test('keeps inline card actions within the documented vocabulary', () => {
        const source = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/companion-ui.js', import.meta.url), 'utf8');

        expect(source).not.toContain('data-action="hide"');
        expect(source).not.toContain('data-action="settings"');
        expect(source).not.toContain('configureCompanionCardUi');
    });

    test('shows the lorebook action only on tagged inline cards', async () => {
        agents[0].tags = ['LoreBook'];
        const message = {
            is_user: false,
            is_system: false,
            name: 'Aria',
            extra: {
                inChatAgentCompanionResults: {
                    'companion-tracker': {
                        status: 'done',
                        content: '**Moon Well**\nThe well reflects tomorrow\'s sky.',
                        agentName: 'Lorebook Scout',
                        displayMode: 'card',
                    },
                },
            },
        };
        chat.push(message);
        const ui = await importCompanionUi();
        jqueryObject.length = 1;

        ui.renderCompanionResultsForMessage(0);
        expect(jqueryObject.html).toHaveBeenLastCalledWith(expect.stringContaining('data-action="send-to-lorebook"'));

        agents[0].tags = ['notes'];
        ui.renderCompanionResultsForMessage(0);
        expect(jqueryObject.html).toHaveBeenLastCalledWith(expect.not.stringContaining('data-action="send-to-lorebook"'));
    });

    test('shows the note model in the card header and follows Short Model Name', async () => {
        const result = {
            status: 'done',
            content: 'Saved tracker',
            agentName: 'Status Companion',
            displayMode: 'card',
            model: 'moonshot/kimi-k3',
            profileLabel: 'Notes profile',
        };
        const legacy = { status: 'done', content: 'Old note', agentName: 'Old Companion', displayMode: 'card', modelLabel: 'deepseek/deepseek-chat', profileLabel: 'Main model' };
        chat.push({ is_user: false, is_system: false, name: 'Aria', extra: { inChatAgentCompanionResults: { 'companion-tracker': result, 'old-companion': legacy } } });
        agents.push({ id: 'old-companion', name: 'Old Companion', execution: 'companion' });
        const ui = await importCompanionUi();
        jqueryObject.length = 1;

        ui.renderCompanionResultsForMessage(0);
        let html = jqueryObject.html.mock.calls.at(-1)[0];
        expect(html).toContain('>moonshot/kimi-k3 / Notes profile</span>');
        expect(html).toContain('>deepseek/deepseek-chat</span>');
        expect(html).not.toContain('Main model');

        powerUser.timestamp_model_name_short = true;
        ui.renderCompanionResultsForMessage(0);
        html = jqueryObject.html.mock.calls.at(-1)[0];
        expect(html).toContain('>kimi-k3 / Notes profile</span>');
        expect(html).toContain('title="moonshot/kimi-k3 / Notes profile"');
        expect(html).toContain('>deepseek-chat</span>');
    });

    test('adds a repair wrench beside the four existing note actions', async () => {
        const result = { status: 'done', content: 'Saved tracker', agentName: 'Status Companion', displayMode: 'card' };
        chat.push({ is_user: false, is_system: false, name: 'Aria', extra: { inChatAgentCompanionResults: { 'companion-tracker': result } } });
        const ui = await importCompanionUi();
        const store = await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
        jqueryObject.length = 1;

        ui.renderCompanionResultsForMessage(0);
        const html = jqueryObject.html.mock.calls.at(-1)[0];
        expect(html.match(/class="ica--companion-action(?: caution)?"/g)).toHaveLength(5);
        expect(html).toContain('data-action="fix"');
        expect(html).toContain('aria-label="Fix companion note"');
        expect(html).toContain('fa-solid fa-wrench');

        result.status = 'pending';
        ui.renderCompanionResultsForMessage(0);
        expect(jqueryObject.html.mock.calls.at(-1)[0]).toMatch(/data-action="fix"[^>]* disabled/);

        result.status = 'done';
        store.areAgentsGloballyEnabled.mockReturnValue(false);
        ui.renderCompanionResultsForMessage(0);
        expect(jqueryObject.html.mock.calls.at(-1)[0]).toMatch(/data-action="fix"[^>]* disabled/);

        agents.length = 0;
        ui.renderCompanionResultsForMessage(0);
        expect(jqueryObject.html.mock.calls.at(-1)[0]).not.toContain('data-action="fix"');
    });

    test('shows Stop on a writing note and keeps the other note actions greyed out in place', async () => {
        const result = { status: 'pending', content: '', agentName: 'Status Companion', displayMode: 'card' };
        chat.push({ is_user: false, is_system: false, name: 'Aria', extra: { inChatAgentCompanionResults: { 'companion-tracker': result } } });
        const ui = await importCompanionUi();
        jqueryObject.length = 1;
        const tag = (html, action) => html.match(new RegExp(`<button[^>]*data-action="${action}"[^>]*>`))?.[0] ?? '';

        ui.renderCompanionResultsForMessage(0);
        let html = jqueryObject.html.mock.calls.at(-1)[0];
        expect(html).toMatch(/data-action="stop"[^>]*><i class="fa-solid fa-stop"><\/i>/);
        expect(tag(html, 'stop')).not.toContain(' disabled');
        expect(html.indexOf('data-action="stop"')).toBeLessThan(html.indexOf('data-action="regenerate"'));
        for (const action of ['regenerate', 'fix', 'edit', 'copy', 'delete']) {
            expect(tag(html, action)).toContain(' disabled');
        }

        isCompanionRunStoppableMock.mockReturnValue(false);
        ui.renderCompanionResultsForMessage(0);
        expect(tag(jqueryObject.html.mock.calls.at(-1)[0], 'stop')).toContain(' disabled');

        result.status = 'done';
        result.content = 'Saved tracker';
        ui.renderCompanionResultsForMessage(0);
        html = jqueryObject.html.mock.calls.at(-1)[0];
        expect(html).not.toContain('data-action="stop"');
        for (const action of ['regenerate', 'fix', 'edit', 'copy', 'delete']) {
            expect(tag(html, action)).not.toContain(' disabled');
        }
    });

    test.each([false, true])('repairs only the clicked note and releases its button after failure=%s', async fail => {
        chat.push({
            name: 'Assistant', mes: 'Main reply stays intact', is_user: false, is_system: false,
            extra: { inChatAgentCompanionResults: { 'companion-tracker': { status: 'done', content: 'Saved tracker', agentName: 'Status Companion' } } },
        });
        const { initCompanionCardUi } = await importCompanionUi();
        const runner = await import('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const actionButton = { dataset: {} };
        const docElement = { on: jest.fn(() => docElement) };
        const mesElement = { attr: jest.fn(name => name === 'mesid' ? '0' : '') };
        const cardElement = { attr: jest.fn(name => name === 'data-agent-id' ? 'companion-tracker' : '') };
        const buttonElement = {
            attr: jest.fn(name => name === 'data-action' ? 'fix' : ''),
            closest: jest.fn(selector => selector === '.mes' ? mesElement : cardElement),
            prop: jest.fn(() => buttonElement),
        };
        globalThis.$ = jest.fn(arg => arg === globalThis.document ? docElement : arg === actionButton ? buttonElement : jqueryObject);
        let finish;
        runner.runCompanionAgentOnMessage.mockImplementation(() => new Promise((resolve, reject) => { finish = fail ? reject : resolve; }));
        initCompanionCardUi();
        const actionHandler = docElement.on.mock.calls.find(([, selector]) => selector === '.ica--companion-action, .ica--companion-control-action')[2];
        const event = { preventDefault: jest.fn(), stopPropagation: jest.fn(), currentTarget: actionButton };
        const running = actionHandler(event);
        const completion = running.then(value => ({ value }), error => ({ error: error.message }));

        expect(runner.runCompanionAgentOnMessage).toHaveBeenCalledWith('companion-tracker', 0, { repair: true });
        expect(buttonElement.prop).toHaveBeenCalledWith('disabled', true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
        await actionHandler(event);
        expect(runner.runCompanionAgentOnMessage).toHaveBeenCalledTimes(1);
        finish(fail ? new Error('Repair failed') : { status: 'done' });
        expect(await completion).toEqual({ value: undefined });
        expect(globalThis.toastr.error.mock.calls).toEqual(fail ? [['Repair failed']] : []);

        expect(buttonElement.prop).toHaveBeenLastCalledWith('disabled', false);
        expect(actionButton.dataset.icaBusy).toBeUndefined();
        expect(chat[0].mes).toBe('Main reply stays intact');
    });

    test('beautifies Chat Only transcript speaker turns before markdown conversion', async () => {
        const chatOnlyTemplate = readTemplate('chat-only-companion.json');
        agents.push({
            id: 'chat-only',
            name: 'Chat Only',
            sourceTemplateId: 'tpl-chat-only-companion',
            execution: 'companion',
            regexScripts: chatOnlyTemplate.regexScripts,
        });
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('chat-only', {
            content: [
                'You: What are you going to do to him?',
                'Kaveh: I\'m going to give him a piece of my mind!',
                'Or... actually, I might just grab his hand and physically move it away.',
                'Alhaitham: Options are varied. I could file a formal complaint.',
            ].join('\n'),
            format: 'markdown',
        }, { name: 'Assistant' });

        expect(html).toContain('ica--chatonly-turn');
        expect(html).toContain('ica--chatonly-speaker');
        expect(html).toContain('ica--chatonly-message');
        expect(html).toContain('white-space:pre-wrap');
        expect(html).toContain('Kaveh');
        expect(html).toContain('Or... actually, I might just grab his hand');
        expect(html).toContain('Alhaitham');
        expect(html).not.toContain('Kaveh: I\'m going');
        expect(html).not.toContain('Alhaitham: Options are varied');
        expect(sanitize).toHaveBeenCalled();
    });

    test('escapes regex output in text-format cards', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '[STATUS|calm]',
            format: 'text',
        }, { name: 'Aria' });

        expect(html).toContain('ica--companion-text');
        expect(html).toContain('&lt;div class=&quot;status&quot;&gt;calm&lt;/div&gt;');
        expect(html).not.toContain('<div class="status">');
    });

    test('sanitizes html-format cards after the regex pass', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '[STATUS|calm]',
            format: 'html',
        }, { name: 'Aria' });

        expect(html).toBe('<div class="status">calm</div>');
        expect(sanitize).toHaveBeenCalledWith('<div class="status">calm</div>', expect.anything());
    });

    test('adds the character file identity to tracker portraits in companion notes', async () => {
        characters = [{ name: 'Mimi', avatar: 'Creator-4fccd42c-4b4a-478b-a0d6-be7f54c7249a.png' }];
        this_chid = '0';
        const { formatCompanionContent } = await importCompanionUi();
        const portrait = '<span class="portrait" style="background:url(&quot;/thumbnail/portrait?name=Mimi&amp;char=Mimi&quot;)">M</span>';

        for (const [format, message] of [
            ['markdown', { name: 'Mimi', is_user: false, original_avatar: characters[0].avatar }],
            ['html', { name: 'Mimi', is_user: false, original_avatar: characters[0].avatar }],
            ['markdown', { name: 'Mimi', is_user: false }],
        ]) {
            const html = formatCompanionContent('companion-tracker', { content: portrait, format }, message);
            expect(html).toContain('avatar=Creator-4fccd42c-4b4a-478b-a0d6-be7f54c7249a.png');
        }
    });

    test('keeps the speaking card\'s Display name and {{char}} name in companion portraits', async () => {
        const songbird = { name: 'The Songbird', avatar: 'The Songbird.png', data: { nickname: 'Mira' } };
        characters = [{ name: 'Kris', avatar: 'Kris.png', data: { nickname: 'Kris' } }, songbird];
        this_chid = '0';
        const { formatCompanionContent } = await importCompanionUi();
        const portrait = name => `<span class="portrait" style="background:url(&quot;/thumbnail/portrait?name=${name}&amp;char={{char}}&quot;)">M</span>`;

        // The message carries the speaker's avatar, so the full card is found although another member is selected.
        const speaker = { name: songbird.name, is_user: false, original_avatar: songbird.avatar };
        for (const format of ['markdown', 'html']) {
            expect(formatCompanionContent('companion-tracker', { content: portrait('Mira'), format }, speaker))
                .toContain('?name=Mira&amp;char=The+Songbird&amp;avatar=The+Songbird.png&amp;nickname=Mira');
        }

        // An entry naming another single card in the library is bound to that card.
        const member = { name: 'Kris', is_user: false, original_avatar: 'Kris.png' };
        expect(formatCompanionContent('companion-tracker', { content: portrait('Mira'), format: 'markdown' }, member))
            .toContain('char=The+Songbird&amp;avatar=The+Songbird.png&amp;nickname=Mira');

        // A card that has since left the library still answers to the name saved on the message.
        const gone = formatCompanionContent('companion-tracker', { content: portrait('Old Name'), format: 'markdown' }, { name: 'Old Name', is_user: false, original_avatar: 'deleted.png' });
        expect(gone).toContain('char=Old+Name&amp;avatar=deleted.png');
        expect(gone).not.toContain('nickname=');
    });

    test('resolves companion output macros with the source message context', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '{{user}} noticed {{char}} said {{original}}',
            format: 'markdown',
        }, { name: 'Aria', mes: 'the door is open' });

        expect(html).toBe('<md>Traveler noticed Aria said the door is open</md>');
    });

    test('resolves escaped companion output macro delimiters before rendering', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: 'Objective: \\{\\{user\\}\\} ends up with &#123;&#123;char&#125;&#125;',
            format: 'markdown',
        }, { name: 'Aria', mes: 'the door is open' });

        expect(html).toBe('<md>Objective: Traveler ends up with Aria</md>');
    });

    test('keeps the active character macro when the source message is from the user', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '{{user}} asked {{char}} about {{original}}',
            format: 'markdown',
        }, { name: 'Traveler', is_user: true, mes: 'the hidden door' });

        expect(html).toBe('<md>Traveler asked Assistant about the hidden door</md>');
    });

    test('preserves style tags emitted by regex scripts in card bodies', async () => {
        agents[0].regexScripts = [{
            id: 'styled-card',
            scriptName: 'Styled Card',
            findRegex: '/\\[STYLE\\]/g',
            replaceString: '<style>.terminal { color: red; }</style><div class="terminal">stats</div>',
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            substituteRegex: 0,
        }];
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '[STYLE]',
            format: 'html',
        }, { name: 'Aria' });

        expect(html).toContain('<style data-prefix=".ica--companion-body ">');
        expect(html).toContain('.terminal { color: red; }');
        expect(html).toContain('<div class="terminal">stats</div>');
        expect(sanitize).toHaveBeenCalledWith(expect.stringContaining('<custom-style>'), expect.anything());
        expect(encodeStyleTags).toHaveBeenCalled();
        expect(decodeStyleTags).toHaveBeenCalledWith(expect.stringContaining('<custom-style>'), { prefix: '.ica--companion-body ' });
    });

    test('scopes panel bodies with the tracker panel CSS prefix', async () => {
        agents[0].regexScripts = [{
            id: 'styled-card',
            scriptName: 'Styled Card',
            findRegex: '/\\[STYLE\\]/g',
            replaceString: '<style>.terminal { color: red; }</style><div class="terminal">stats</div>',
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            substituteRegex: 0,
        }];
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('companion-tracker', {
            content: '[STYLE]',
            format: 'html',
        }, { name: 'Aria' }, '.ica--tpanel-agent-body ');

        expect(html).toContain('<style data-prefix=".ica--tpanel-agent-body ">');
        expect(decodeStyleTags).toHaveBeenCalledWith(expect.stringContaining('<custom-style>'), { prefix: '.ica--tpanel-agent-body ' });
    });

    test('normalizes markerless Chatroom pipe streams before rendering', async () => {
        const chatroomTemplate = readTemplate('chatroom-companion.json');
        agents.push({
            id: 'chatroom',
            name: 'Chatroom',
            sourceTemplateId: 'tpl-chatroom-companion',
            execution: 'companion',
            regexScripts: chatroomTemplate.regexScripts,
        });
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('chatroom', {
            content: 'mixed|mixed @Rover_Stan/user/18/omg she\'s so precious/so sweet @Rinascita_Historian/user/42/The contrast is wild/analytical @CatEarEnthusiast/user/92/Kris is a real one/hype',
            format: 'html',
        }, { name: 'Assistant' });

        expect(html).toContain('Chatroom');
        expect(html).toContain('STYLE: mixed');
        expect(html).toContain('Rover_Stan');
        expect(html).toContain('omg she\'s so precious');
        expect(html).toContain('Rinascita_Historian');
        expect(html).toContain('The contrast is wild');
        expect(html).toContain('CatEarEnthusiast');
        expect(html).toContain('Kris is a real one');
        expect(html).not.toContain('mixed|mixed @Rover_Stan/user/18/');
    });

    test('renders Plot Compass regex cards with scoped styles and leaves plain fallbacks intact', async () => {
        const plotCompassTemplate = readTemplate('plot-compass-companion.json');
        agents.push({
            id: 'plot-compass',
            name: 'Plot Compass',
            sourceTemplateId: 'tpl-plot-compass-companion',
            execution: 'companion',
            companion: { ...plotCompassTemplate.companion },
            regexScripts: plotCompassTemplate.regexScripts,
        });
        const { formatCompanionContent } = await importCompanionUi();

        const note = [
            '**Direction:** Keep {{user}} on the move.',
            '**Where we are:** {{char}} waits beneath the gantry.',
            '**Possible developments:**',
            '1. {{user}} opens the locker.',
            '2. {{char}} calls out from the catwalk.',
            '**Next move:** 2. Have {{char}} speak first.',
        ].join('\n');

        const html = formatCompanionContent('plot-compass', {
            content: note,
            format: 'markdown',
        }, { name: 'Mira' }, '.ica--tpanel-agent-body ');

        expect(html).toContain('<style data-prefix=".ica--tpanel-agent-body ">');
        expect(html).toContain('data-pc-card="1"');
        expect(html).toContain('class="pura-choice pc-opt"');
        expect(html).toContain('Traveler opens the locker.');
        expect(html).toContain('Mira calls out from the catwalk.');
        expect(html).not.toContain('{{user}}');
        expect(html).not.toContain('{{char}}');

        const plain = formatCompanionContent('plot-compass', {
            content: 'Bring a sealed letter into the scene.',
            format: 'markdown',
        }, { name: 'Mira' });
        expect(plain).toContain('Bring a sealed letter into the scene.');
        expect(plain).not.toContain('data-pc-card="1"');
    });

    test('cleans shifted Chatroom labels out of visible posts', async () => {
        const chatroomTemplate = readTemplate('chatroom-companion.json');
        agents.push({
            id: 'chatroom',
            name: 'Chatroom',
            sourceTemplateId: 'tpl-chatroom-companion',
            execution: 'companion',
            regexScripts: chatroomTemplate.regexScripts,
        });
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('chatroom', {
            content: [
                'chatroom-style|reddit',
                'chatroom|Laurus_Fan_99|meta|18|top comment|181|He\'s so pure!',
                'chatroom|Gale_Watcher|meta|42|reply|42|She looks exhausted.',
                'chatroom-end',
            ].join('\n'),
            format: 'html',
        }, { name: 'Assistant' });

        expect(html).toContain('Laurus_Fan_99');
        expect(html).toContain('Gale_Watcher');
        expect(html).toContain('top comment');
        expect(html).toContain('reply');
        expect(html).toContain('He\'s so pure!');
        expect(html).toContain('She looks exhausted.');
        expect(html).not.toContain('top comment|181|He\'s so pure!');
        expect(html).not.toContain('reply|42|She looks exhausted.');
    });

    test.each(['|', '/'])('renders a labelled Chatroom reply target before the comment (%s)', async separator => {
        const chatroomTemplate = readTemplate('chatroom-companion.json');
        agents.push({
            id: 'chatroom',
            name: 'Chatroom',
            sourceTemplateId: 'tpl-chatroom-companion',
            execution: 'companion',
            regexScripts: chatroomTemplate.regexScripts,
        });
        const { formatCompanionContent } = await importCompanionUi();
        const content = [
            'chatroom-style|reddit',
            `chatroom-reply|gravel_voice_truther|comment|18|Replying-to|fullerton_library${separator}the bed slat creaked "low" like it also remembers.`,
            'chatroom-end',
        ].join('\n');

        for (const stylePrefix of ['.ica--companion-body ', '.ica--tpanel-agent-body ']) {
            const html = formatCompanionContent('chatroom', { content, format: 'html' }, { name: 'Assistant' }, stylePrefix);
            expect(html).toMatch(/replying to <\/span><b class="(?:custom-)?chatroom-replyto-target"><span class="(?:custom-)?chatroom-replyto-at">@<\/span>fullerton_library<\/b>/);
            expect(html).toContain('the bed slat creaked "low" like it also remembers.');
            expect(html).not.toContain('@Replying-to');
            expect(html).not.toContain('fullerton_library/');
        }
    });

    test('renders content unchanged when the agent no longer exists', async () => {
        const { formatCompanionContent } = await importCompanionUi();

        const html = formatCompanionContent('deleted-agent', {
            content: '[STATUS|calm]',
            format: 'markdown',
        }, { name: 'Aria' });

        expect(html).toBe('<md>[STATUS|calm]</md>');
    });

    test('uses live display settings and falls back to saved settings for deleted agents', async () => {
        const { isHiddenCompanionResult } = await importCompanionUi();

        expect(isHiddenCompanionResult('companion-tracker', { displayMode: 'panel' })).toBe(false);
        expect(isHiddenCompanionResult('companion-tracker', { displayMode: 'hidden' })).toBe(false);
        expect(isHiddenCompanionResult('deleted-agent', { displayMode: 'panel' })).toBe(true);
        expect(isHiddenCompanionResult('companion-tracker', { displayMode: 'card' })).toBe(false);

        const store = await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
        store.getCompanionConfig.mockReturnValue({ displayMode: 'panel' });
        expect(isHiddenCompanionResult('companion-tracker', {})).toBe(true);
    });

    test('suppresses empty-output sentinel results for any companion', async () => {
        agents.push({
            id: 'message-inbox',
            name: 'Message Inbox',
            sourceTemplateId: 'tpl-message-inbox-companion',
            execution: 'companion',
        });
        const { formatCompanionContent, isHiddenCompanionResult, isSuppressedCompanionResult } = await importCompanionUi();
        const emptyResult = { content: ' phone-none ', format: 'html', displayMode: 'panel' };

        expect(isSuppressedCompanionResult('message-inbox', emptyResult)).toBe(true);
        expect(isHiddenCompanionResult('message-inbox', emptyResult)).toBe(true);
        expect(formatCompanionContent('message-inbox', emptyResult)).toBe('');

        // Suppression keys off the content, so a tracker sentinel goes silent the same way and a
        // custom agent opts in purely by teaching its prompt one of the sentinels.
        const quietTracker = { content: 'tracker-none', format: 'markdown', displayMode: 'panel' };
        expect(isSuppressedCompanionResult('companion-tracker', quietTracker)).toBe(true);
        expect(formatCompanionContent('companion-tracker', quietTracker)).toBe('');
        expect(isSuppressedCompanionResult('companion-tracker', emptyResult)).toBe(true);

        // Real output, and prose that merely mentions the token, still render.
        expect(isSuppressedCompanionResult('companion-tracker', { content: '[STATUS|Ava|Tired|MILD]\nnote: travel\n[/STATUS]' })).toBe(false);
        expect(isSuppressedCompanionResult('companion-tracker', { content: 'tracker-none was returned earlier' })).toBe(false);
        expect(isSuppressedCompanionResult('companion-tracker', { content: '' })).toBe(false);
    });

    test('cleans uuid suffixes from companion agent display names', async () => {
        const { cleanCompanionAgentName } = await importCompanionUi();

        expect(cleanCompanionAgentName('Scene Tracker 20345602-939a-44c2-8522-525fb7212b0e')).toBe('Scene Tracker');
        expect(cleanCompanionAgentName('Scene Tracker')).toBe('Scene Tracker');
        expect(cleanCompanionAgentName('')).toBe('Companion');
    });

    test('removes stale Dice Roller cards from every row except the newest assistant reply', async () => {
        const staleCard = { remove: jest.fn() };
        const staleNotes = { querySelector: jest.fn(() => null), remove: jest.fn() };
        const latestCard = { remove: jest.fn() };
        const staleRow = {
            getAttribute: jest.fn(() => '1'),
            querySelectorAll: jest.fn(() => [staleCard]),
            querySelector: jest.fn(() => staleNotes),
        };
        const latestRow = {
            getAttribute: jest.fn(() => '2'),
            querySelectorAll: jest.fn(() => [latestCard]),
            querySelector: jest.fn(() => null),
        };
        globalThis.document.querySelectorAll = jest.fn(() => [staleRow, latestRow]);
        globalThis.document.querySelector = jest.fn(() => staleCard);
        const { pruneDiceCardsExcept } = await importCompanionUi();

        pruneDiceCardsExcept(2);

        expect(staleCard.remove).toHaveBeenCalledTimes(1);
        expect(staleNotes.remove).toHaveBeenCalledTimes(1);
        expect(latestCard.remove).not.toHaveBeenCalled();
    });

    test('skips the Dice Roller row scan when no old card exists', async () => {
        globalThis.document.querySelector = jest.fn(() => null);
        globalThis.document.querySelectorAll = jest.fn(() => []);
        const { pruneDiceCardsExcept } = await importCompanionUi();

        pruneDiceCardsExcept(2);

        expect(globalThis.document.querySelectorAll).not.toHaveBeenCalled();
    });

    test('extracts clickable choice text without list enumeration', async () => {
        const { extractChoiceText } = await importCompanionUi();

        expect(extractChoiceText('1. Ask Alhaitham about the doorframe')).toBe('Ask Alhaitham about the doorframe');
        expect(extractChoiceText('- Leave the market quietly')).toBe('Leave the market quietly');
        expect(extractChoiceText('• Side with Kaveh')).toBe('Side with Kaveh');
        expect(extractChoiceText('B) Inspect   the\nwoodwork')).toBe('Inspect the woodwork');
        expect(extractChoiceText('Plain choice with no marker')).toBe('Plain choice with no marker');
        expect(extractChoiceText('   ')).toBe('');
    });

    test('sends Chat Only card input as private side-chat context', async () => {
        agents.push({
            id: 'chat-only',
            name: 'Chat Only',
            sourceTemplateId: 'tpl-chat-only-companion',
            execution: 'companion',
        });
        chat.push({
            name: 'Assistant',
            mes: 'reply',
            is_user: false,
            is_system: false,
            extra: {
                inChatAgentCompanionResults: {
                    'chat-only': { content: 'You: Hey\n\nMona: I can hear you.', agentName: 'Chat Only' },
                },
            },
        });
        const { initCompanionCardUi } = await importCompanionUi();
        const runner = await import('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const actionButton = {};
        const docElement = { on: jest.fn(() => docElement) };
        const mesElement = { attr: jest.fn(name => (name === 'mesid' ? '0' : '')) };
        const inputField = { val: jest.fn(value => (value === undefined ? 'Are you actually okay?' : inputField)), prop: jest.fn(() => inputField) };
        const cardElement = { attr: jest.fn(name => (name === 'data-agent-id' ? 'chat-only' : '')), find: jest.fn(() => inputField) };
        const buttonElement = {
            attr: jest.fn(name => (name === 'data-action' ? 'chat-only-send' : '')),
            closest: jest.fn(selector => (selector === '.mes' ? mesElement : cardElement)),
            prop: jest.fn(() => buttonElement),
        };
        globalThis.$ = jest.fn(arg => (arg === globalThis.document ? docElement : arg === actionButton ? buttonElement : {
            length: 0,
            each: jest.fn(),
            on: jest.fn(),
            toggle: jest.fn(),
        }));

        initCompanionCardUi();
        const actionHandler = docElement.on.mock.calls.find(([, selector]) => selector === '.ica--companion-action, .ica--companion-control-action')[2];
        await actionHandler({ preventDefault: jest.fn(), stopPropagation: jest.fn(), currentTarget: actionButton });

        expect(runner.runCompanionAgentOnMessage).toHaveBeenCalledWith('chat-only', 0, expect.objectContaining({
            pendingContent: expect.stringContaining('You: Are you actually okay?'),
            extraContextSections: [expect.objectContaining({
                title: 'Chat Only side chat',
                content: expect.stringContaining('Mona: I can hear you.'),
            })],
        }));
        expect(runner.runCompanionAgentOnMessage.mock.calls[0][2].extraContextSections[0].content).toContain('You: Are you actually okay?');
        expect(inputField.val).toHaveBeenCalledWith('');
        expect(inputField.prop).toHaveBeenCalledWith('disabled', true);
        expect(inputField.prop).toHaveBeenCalledWith('disabled', false);
        expect(buttonElement.prop).toHaveBeenCalledWith('disabled', true);
        expect(buttonElement.prop).toHaveBeenCalledWith('disabled', false);
    });

    test('sends Chatroom card reply with the current feed and merges the viewer post with direct replies', async () => {
        agents.push({
            id: 'chatroom',
            name: 'Chatroom',
            sourceTemplateId: 'tpl-chatroom-companion',
            execution: 'companion',
        });
        chat.push({
            name: 'Assistant',
            mes: 'reply',
            is_user: false,
            is_system: false,
            extra: {
                inChatAgentCompanionResults: {
                    chatroom: {
                        content: [
                            'chatroom-style|discord/twitch',
                            'chatroom|NightWatch|mod|150|Did anyone hear the latch?',
                            'chatroom|PixelMage|vip|265|Chat is moving too fast.',
                            'chatroom-end',
                        ].join('\n'),
                        agentName: 'Chatroom',
                    },
                },
            },
        });
        const { initCompanionCardUi, prefillChatroomPollVote } = await importCompanionUi();
        const runner = await import('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const actionButton = {};
        const docElement = { on: jest.fn(() => docElement) };
        const mesElement = { attr: jest.fn(name => (name === 'mesid' ? '0' : '')) };
        const inputField = { val: jest.fn(value => (value === undefined ? 'Check the south roof first!' : inputField)), prop: jest.fn(() => inputField) };
        const cardElement = { attr: jest.fn(name => (name === 'data-agent-id' ? 'chatroom' : '')), find: jest.fn(() => inputField) };
        const buttonElement = {
            attr: jest.fn(name => (name === 'data-action' ? 'chatroom-reply-send' : '')),
            closest: jest.fn(selector => (selector === '.mes' ? mesElement : cardElement)),
            prop: jest.fn(() => buttonElement),
        };
        globalThis.$ = jest.fn(arg => (arg === globalThis.document ? docElement : arg === actionButton ? buttonElement : {
            length: 0,
            each: jest.fn(),
            on: jest.fn(),
            toggle: jest.fn(),
        }));

        initCompanionCardUi();
        const actionHandler = docElement.on.mock.calls.find(([, selector]) => selector === '.ica--companion-action, .ica--companion-control-action')[2];
        await actionHandler({ preventDefault: jest.fn(), stopPropagation: jest.fn(), currentTarget: actionButton });

        expect(runner.runCompanionAgentOnMessage).toHaveBeenCalledWith('chatroom', 0, expect.objectContaining({
            pendingContent: [
                'chatroom-style|discord/twitch',
                'chatroom|NightWatch|mod|150|Did anyone hear the latch?',
                'chatroom|PixelMage|vip|265|Chat is moving too fast.',
                'chatroom-you|Traveler|Check the south roof first!',
                'chatroom-end',
            ].join('\n'),
            extraContextSections: [
                expect.objectContaining({
                    title: 'Current chatroom',
                    content: expect.stringContaining('chatroom|NightWatch|mod|150|Did anyone hear the latch?'),
                }),
                expect.objectContaining({
                    title: 'Viewer reply',
                    content: 'Traveler: Check the south roof first!',
                }),
                expect.objectContaining({
                    title: 'Chatroom reply task',
                    content: expect.stringContaining('chatroom-reply'),
                }),
            ],
            transformContent: expect.any(Function),
        }));

        const { transformContent } = runner.runCompanionAgentOnMessage.mock.calls[0][2];
        const merged = transformContent([
            'chatroom-style|discord/twitch',
            'chatroom|NightWatch|mod|150|Did anyone hear the latch?',
            'chatroom-you|Traveler|Forged duplicate viewer line',
            'chatroom-reply|NightWatch|mod|150|@Traveler|Good call, tilting the camera south now.',
            'chatroom-poll|PixelMage|What is on the south roof?',
            'chatroom-option|The courier|72%',
            'chatroom-option|Just a stray cat|28%',
            'chatroom-event|NightWatch pinned the roof poll',
            'chatroom-end',
        ].join('\n'));

        expect(merged).toBe([
            'chatroom-style|discord/twitch',
            'chatroom|NightWatch|mod|150|Did anyone hear the latch?',
            'chatroom|PixelMage|vip|265|Chat is moving too fast.',
            'chatroom-you|Traveler|Check the south roof first!',
            'chatroom-reply|NightWatch|mod|150|Traveler|Good call, tilting the camera south now.',
            'chatroom-poll|PixelMage|What is on the south roof?',
            'chatroom-option|The courier|72',
            'chatroom-option|Just a stray cat|28',
            'chatroom-event|NightWatch pinned the roof poll',
            'chatroom-end',
        ].join('\n'));

        expect(() => transformContent('chatroom-style|discord/twitch\nchatroom-end')).toThrow(
            'The chatroom answered without any new posts. Try sending the reply again.',
        );

        const replyInputEl = { value: '', focus: jest.fn() };
        const hostEl = { querySelector: jest.fn(() => replyInputEl) };
        const optionEl = {
            querySelector: jest.fn(() => ({ textContent: 'The courier' })),
            closest: jest.fn(() => hostEl),
        };
        expect(prefillChatroomPollVote(optionEl)).toBe(true);
        expect(replyInputEl.value).toBe('I vote The courier');
        expect(replyInputEl.focus).toHaveBeenCalled();
    });

    test('saves Plot Compass card objective before rerunning', async () => {
        const plotCompass = {
            id: 'plot-compass',
            name: 'Plot Compass',
            sourceTemplateId: 'tpl-plot-compass-companion',
            execution: 'companion',
            settings: { plotCompassObjective: 'Old objective' },
        };
        agents.push(plotCompass);
        chat.push({
            name: 'Assistant',
            mes: 'reply',
            is_user: false,
            is_system: false,
            extra: {
                inChatAgentCompanionResults: {
                    'plot-compass': { content: 'Plan', agentName: 'Plot Compass' },
                },
            },
        });
        const { initCompanionCardUi } = await importCompanionUi();
        const store = await import('../public/scripts/extensions/in-chat-agents/agent-store.js');
        const runner = await import('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const actionButton = {};
        const docElement = { on: jest.fn(() => docElement) };
        const mesElement = { attr: jest.fn(name => (name === 'mesid' ? '0' : '')) };
        const inputField = { val: jest.fn(value => (value === undefined ? 'Reach the tower' : inputField)), prop: jest.fn(() => inputField) };
        const cardElement = {
            0: { querySelectorAll: () => ['global', 'character', 'chat'].flatMap(scope => [
                { dataset: { role: 'plot-compass-objective', plotScope: scope, plotSavedValue: '' }, value: scope === 'global' ? 'Reach the tower' : `${scope} plan` },
                { dataset: { role: 'plot-compass-enabled', plotScope: scope, plotSavedValue: 'true' }, type: 'checkbox', checked: scope !== 'global' },
            ]), querySelector: () => null },
            attr: jest.fn(name => (name === 'data-agent-id' ? 'plot-compass' : '')), find: jest.fn(() => inputField),
        };
        const buttonElement = {
            attr: jest.fn(name => (name === 'data-action' ? 'plot-compass-save' : '')),
            closest: jest.fn(selector => (selector === '.mes' ? mesElement : cardElement)),
            prop: jest.fn(() => buttonElement),
        };
        globalThis.$ = jest.fn(arg => (arg === globalThis.document ? docElement : arg === actionButton ? buttonElement : {
            length: 0,
            each: jest.fn(),
            on: jest.fn(),
            toggle: jest.fn(),
        }));

        initCompanionCardUi();
        const actionHandler = docElement.on.mock.calls.find(([, selector]) => selector === '.ica--companion-action, .ica--companion-control-action')[2];
        await actionHandler({ preventDefault: jest.fn(), stopPropagation: jest.fn(), currentTarget: actionButton });

        expect(plotCompass.settings.plotCompassObjective).toBe('Reach the tower');
        expect(plotCompass.settings.plotCompassObjectives['["character","character.png"]']).toBe('character plan');
        expect(plotCompass.settings.plotCompassObjectives['["character","character.png","chat-1"]']).toBe('chat plan');
        expect(plotCompass.settings.plotCompassObjectiveEnabled.global).toBe(false);
        expect(store.saveAgent).toHaveBeenCalledWith('plot-compass', { update: expect.any(Function) });
        expect(runner.runCompanionAgentOnMessage).toHaveBeenCalledWith('plot-compass', 0);
        expect(globalThis.toastr.success).toHaveBeenCalledWith('Plot Objectives saved.');
    });

    test('registers re-render listeners for lazy loads, edits, and deletions', async () => {
        const { initCompanionCardUi } = await importCompanionUi();

        initCompanionCardUi();

        const registered = eventSource.on.mock.calls.map(([eventName]) => eventName);
        expect(registered).toEqual(expect.arrayContaining([
            'more_messages_loaded',
            'message_edited',
            'message_deleted',
            'companion_results_updated',
        ]));
    });

    // Drawing a card as <details open> fires 'toggle' by itself. Saving on that
    // rewrote the chat and made a running server reply reject itself.
    test('saves card collapse only when the open state really changes', async () => {
        chat.push({
            name: 'Assistant',
            mes: 'reply',
            is_user: false,
            is_system: false,
            extra: {
                inChatAgentCompanionResults: {
                    'companion-tracker': { status: 'done', content: 'Note', collapsed: false },
                },
            },
        });
        const { initCompanionCardUi } = await importCompanionUi();
        const runner = await import('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        const script = await import('../public/script.js');
        const mesElement = { attr: jest.fn(name => (name === 'mesid' ? '0' : '')) };
        const details = {
            open: true,
            classList: { contains: name => name === 'ica--companion-card' },
        };
        const cardElement = {
            attr: jest.fn(name => (name === 'data-agent-id' ? 'companion-tracker' : '')),
            closest: jest.fn(() => mesElement),
        };
        globalThis.$ = jest.fn(arg => (arg === details ? cardElement : jqueryObject));

        initCompanionCardUi();
        const toggleListener = globalThis.document.addEventListener.mock.calls
            .find(([eventName]) => eventName === 'toggle')[1];

        toggleListener({ target: details });
        expect(runner.updateCompanionResult).not.toHaveBeenCalled();
        expect(script.saveChatDebounced).not.toHaveBeenCalled();

        details.open = false;
        runner.updateCompanionResult.mockReturnValue({ collapsed: true });
        toggleListener({ target: details });
        expect(runner.updateCompanionResult).toHaveBeenCalledWith(chat[0], 'companion-tracker', { collapsed: true });
        expect(script.saveChatDebounced).toHaveBeenCalledTimes(1);
    });

    test('re-renders every remaining displayed message when one is deleted', async () => {
        const { initCompanionCardUi } = await importCompanionUi();
        chat.push(
            { name: 'Assistant', mes: 'first', is_user: false, is_system: false },
            { name: 'Assistant', mes: 'second', is_user: false, is_system: false },
        );
        globalThis.document.querySelectorAll.mockReturnValue([0, 1].map(index => ({ getAttribute: () => String(index) })));

        initCompanionCardUi();
        batchReaderChange.mockClear();
        globalThis.$.mockClear();

        await eventSource.emit('message_deleted', 5);

        const selectors = globalThis.$.mock.calls.map(([selector]) => selector);
        expect(selectors).toEqual(expect.arrayContaining(['.mes[mesid="0"]', '.mes[mesid="1"]']));
        expect(selectors).not.toContain('.mes[mesid="5"]');
        expect(batchReaderChange).toHaveBeenCalledTimes(1);
        expect(batchReaderChange.mock.calls[0][0]).toHaveLength(2);
    });

    test('waits for the reader to stop scrolling before redrawing every note', async () => {
        const { initCompanionCardUi } = await importCompanionUi();
        chat.push(
            { name: 'Assistant', mes: 'first', is_user: false, is_system: false },
            { name: 'Assistant', mes: 'second', is_user: false, is_system: false },
        );
        globalThis.document.querySelectorAll.mockReturnValue([0, 1].map(index => ({ getAttribute: () => String(index) })));

        initCompanionCardUi();
        batchReaderChange.mockClear();
        const pending = [];
        settleScroll.mockImplementation(callback => pending.push(callback));

        await eventSource.emit('companion_results_updated', {});
        await eventSource.emit('companion_results_updated', {});
        expect(settleScroll).toHaveBeenCalledTimes(1);
        expect(batchReaderChange).not.toHaveBeenCalled();

        pending.shift()();
        expect(batchReaderChange).toHaveBeenCalledTimes(1);

        await eventSource.emit('companion_results_updated', {});
        expect(settleScroll).toHaveBeenCalledTimes(2);
    });

    test('draws a single finished note straight away', async () => {
        const { initCompanionCardUi } = await importCompanionUi();
        chat.push({ name: 'Assistant', mes: 'reply', is_user: false, is_system: false });

        initCompanionCardUi();
        settleScroll.mockClear();

        await eventSource.emit('companion_results_updated', { messageIndex: 0 });
        expect(settleScroll).not.toHaveBeenCalled();
    });
});
