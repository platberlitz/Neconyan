import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(path.join(repoRoot, file), 'utf8').replace(/\r\n/g, '\n');

const indexHtml = read('public/index.html');
const chatWritingCss = read('public/css/neconyan-chat-writing.css');
const motionTest = read('tests/ui-motion-css-compliance.test.js');

const DRAWERS = [
    { marker: '<div id="ChatCharactersSection"', title: 'Chat &amp; messages', groups: ['Sending', 'Replies', 'Chat window', 'Messages'] },
    { marker: '<div id="CharacterHandlingSection"', title: 'Characters', groups: ['Character list', 'Importing'] },
    { marker: '<div id="sb-character-prompts-drawer"', title: 'Character prompts', groups: ['Prompts'] },
    { marker: '<div id="AutoSwipeContinueSection"', title: 'Auto-swipe &amp; auto-continue', groups: ['Auto-swipe', 'Auto-continue'] },
    { marker: '<div name="AutoCompleteToggle"', title: 'Autocomplete', groups: ['When it shows', 'Choosing', 'Look'] },
    { marker: '<div id="ChatFineTuningSection"', title: 'Tools', groups: ['Tools'] },
    { marker: '<div id="sb-prompt-context-drawer"', title: 'Prompt context', groups: ['Prompt context'] },
    { marker: '<div id="sb-developer-drawer"', title: 'Developer', groups: ['Developer'] },
    { marker: '<div id="sb-reply-sliders-drawer"', title: 'Reply sliders', groups: ['Settings and sliders'] },
    { marker: '<div id="sb-reply-display-drawer"', title: 'Reply streaming', groups: ['Where replies are written', 'Drawing replies'] },
    { marker: '<div id="MovingUISection"', title: 'Movable panels', groups: ['Moving panels', 'Layouts'] },
];

const CONTROL_IDS = [
    'send_on_enter', 'continue_on_send', 'quick_continue', 'quick_impersonate', 'restore_user_input',
    'auto_focus_chat_input', 'enable_auto_select_input', 'enable_md_hotkeys', 'reply_generation_location', 'smooth_streaming', 'smooth_streaming_no_think',
    'smooth_streaming_speed', 'stream_fade_in', 'streaming_fps', 'streaming_fps_counter', 'play_message_sound',
    'audio_message_sound', 'play_sound_unfocused', 'swipes-checkbox', 'gestures-checkbox', 'image_overswipe',
    'auto_scroll_chat_to_bottom', 'chat_truncation', 'chat_truncation_counter', 'show_group_chat_queue',
    'pin_styles', 'auto-load-chat-checkbox', 'chat-links-checkbox', 'auto_label_chat', 'auto_label_chat_threshold', 'auto_save_msg_edits',
    'confirm_message_delete', 'auto_fix_generated_markdown', 'allow_name2_display', 'allow_name1_display',
    'encode_tags', 'forbid_external_media', 'allow_card_scripts', 'aux_field', 'fuzzy_search_checkbox',
    'show_card_avatar_urls', 'spoiler_free_mode', 'tag_import_setting', 'world_import_dialog',
    'never_resize_avatars', 'background_thumbnails_animation', 'prefer_character_prompt',
    'prefer_character_jailbreak', 'example_messages_behavior', 'disable_group_trimming', 'auto_swipe',
    'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold',
    'auto_continue_enabled', 'auto_continue_allow_chat_completions', 'auto_continue_target_length',
    'stscript_autocomplete_state', 'stscript_autocomplete_autoHide', 'stscript_autocomplete_showInAllMacroFields',
    'stscript_matching', 'stscript_autocomplete_select', 'stscript_autocomplete_style',
    'stscript_autocomplete_font_scale', 'stscript_autocomplete_font_scale_counter',
    'stscript_autocomplete_width_left', 'stscript_autocomplete_width_right', 'reload_chat', 'data_maid_button',
    'debug_menu', 'ooc_context_depth', 'html_context_depth', 'experimental_macro_engine', 'console_log_prompts',
    'request_token_probabilities', 'relaxed_api_urls', 'stscript_parser_flag_strict_escaping',
    'stscript_parser_flag_replace_getvar', 'movingUImode', 'movingUIreset', 'movingUIOffscreenWarning',
    'movingUIOffscreenReset', 'movingUIPresets', 'movingui-preset-save-button', 'aggressive_dom_unload',
    'aggressive_dom_window_size', 'aggressive_dom_window_size_counter', 'toastr_position', 'push_notifications',
    'prompt-images-account', 'prompt-images-review', 'hotswapEnabled', 'bogus_folders', 'zoomed_avatar_magnification',
    'sb_auto_close_inline_drawers', 'enableZenSliders', 'enableLabMode',
];

function sliceBetween(startMarker, endMarker) {
    const start = indexHtml.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    const end = indexHtml.indexOf(endMarker, start + startMarker.length);
    expect(end).toBeGreaterThan(start);
    return indexHtml.slice(start, end);
}

function getDrawerChunks() {
    const starts = DRAWERS.map(drawer => {
        const start = indexHtml.indexOf(drawer.marker);
        expect(start).toBeGreaterThan(-1);
        return start;
    });
    const end = indexHtml.indexOf('<div name="IOSWebKitStreamingToggles"', starts.at(-1));
    expect(end).toBeGreaterThan(starts.at(-1));
    return DRAWERS.map((drawer, index) => ({ ...drawer, chunk: indexHtml.slice(starts[index], starts[index + 1] ?? end) }));
}

describe('Chat, Advanced and Privacy & alerts settings layout', () => {
    test('splits the settings into titled drawers of grouped cards with a one-line intro', () => {
        for (const drawer of getDrawerChunks()) {
            expect(drawer.chunk).toMatch(/class="inline-drawer wide100p flexFlowColumn sb-settings-subdrawer nn-settings-cards(?: sb-desktop-setting)?"/);
            expect(drawer.chunk).toContain(`<span>${drawer.title}</span>`);
            expect(drawer.chunk).toMatch(/<p class="nn-vt-intro"[^>]*>[^<]+<\/p>/);
            const groups = drawer.chunk.split('<section class="nn-vt-group"').slice(1);
            expect(groups.map(group => group.match(/class="nn-vt-group-title">([^<]+)<\/h4>/)?.[1])).toEqual(drawer.groups);
            for (const group of groups) {
                expect(group).toMatch(/<p class="nn-vt-group-hint">[^<]+<\/p>/);
            }
        }
    });

    test('keeps every control id exactly once so existing settings code still binds', () => {
        for (const id of CONTROL_IDS) {
            expect(indexHtml.split(`id="${id}"`).length - 1).toBe(1);
        }
        expect(indexHtml).not.toContain('id="power-user-option-checkboxes"');
        expect(indexHtml).not.toContain('id="ChatMessageHandlingSection"');
    });

    test('every switch row shows a name and a visible description, with the switch last', () => {
        const chunks = getDrawerChunks().map(drawer => drawer.chunk).join('');
        const rows = [...chunks.matchAll(/<label (?:id="[^"]+" )?for="([^"]+)" class="checkbox_label nn-vt-row[^"]*">([\s\S]*?)<\/label>/g)];
        expect(rows.length).toBeGreaterThan(40);
        for (const [, id, body] of rows) {
            expect(body).toMatch(/<small class="nn-vt-name"[^>]*>[^<]+<\/small>/);
            expect(body).toMatch(/<span class="nn-vt-desc"[^>]*>(?:<span data-i18n="[^"]*">)?[^<]+/);
            expect(body.trim().endsWith(`<input id="${id}" type="checkbox" />`)).toBe(true);
        }
    });

    test('moves alerts, privacy and per-character switches to where people look for them', () => {
        const notifications = sliceBetween('<div id="sb-notifications-drawer"', '<div id="sb-privacy-drawer"');
        const privacy = sliceBetween('<div id="sb-privacy-drawer"', '<div name="AggressiveDomUnloadToggles"');
        expect(notifications).toContain('data-settings-tab="privacy-alerts"');
        expect(privacy).toContain('data-settings-tab="privacy-alerts"');
        for (const id of ['push_notifications', 'play_message_sound', 'play_sound_unfocused', 'audio_message_sound', 'toastr_position']) {
            expect(notifications).toContain(`id="${id}"`);
        }
        expect(notifications).toContain('>Pop-up position</small>');
        expect(notifications).toContain('>Top centre</option>');
        expect(notifications).not.toMatch(/Top Center|Notifications:/);
        for (const id of ['prompt-images-account', 'prompt-images-review', 'forbid_external_media', 'allow_card_scripts']) {
            expect(privacy).toContain(`id="${id}"`);
        }
        const characterList = sliceBetween('<div id="CharacterHandlingSection"', '<div id="sb-character-prompts-drawer"').split('<section class="nn-vt-group"')[1];
        for (const id of ['spoiler_free_mode', 'hotswapEnabled', 'bogus_folders', 'zoomed_avatar_magnification']) {
            expect(characterList).toContain(`id="${id}"`);
        }
        expect(characterList).toContain('class="nn-vt-action tags_view"');
        const window = getDrawerChunks()[0].chunk.split('<section class="nn-vt-group"')[3];
        expect(window.indexOf('id="chat_truncation"')).toBeLessThan(window.indexOf('id="aggressive_dom_unload"'));
        expect(window.indexOf('id="aggressive_dom_unload"')).toBeLessThan(window.indexOf('id="aggressive_dom_window_size"'));
        const replies = getDrawerChunks()[0].chunk.split('<section class="nn-vt-group"')[2];
        for (const id of ['reply_generation_location', 'stream_fade_in', 'streaming_fps', 'play_message_sound']) {
            expect(replies).not.toContain(`id="${id}"`);
        }
        const backgrounds = sliceBetween('<div id="Backgrounds"', 'id="bg_tabs"');
        expect(backgrounds).toContain('id="background_thumbnails_animation"');
    });

    test('ships its styles in a deferred, accent-aware sheet', () => {
        expect(indexHtml).toMatch(/<link href="css\/neconyan-chat-writing\.css\?v=[^"]+" rel="preload" as="style" data-sb-deferred-style data-sb-media="all">/);
        expect(motionTest).toContain('new URL(\'../public/css/neconyan-chat-writing.css\', import.meta.url)');
        expect(chatWritingCss).toContain('var(--neco-ginger,');
        expect(chatWritingCss).not.toMatch(/#[0-9a-f]{3,8}\b(?![\w-])/i);
        expect(chatWritingCss).toContain('prefers-reduced-motion');
    });

    test('offers MovingUI layout presets that never move the chat', () => {
        const contentIndex = JSON.parse(read('default/content/index.json'));
        const presetFiles = contentIndex.filter(item => item.type === 'moving_ui').map(item => item.filename);
        expect(presetFiles).toEqual([
            'presets/moving-ui/Default.json',
            'presets/moving-ui/Pop-outs on the Right.json',
            'presets/moving-ui/Writing Desk.json',
            'presets/moving-ui/Centred Card.json',
            'presets/moving-ui/Compact Corner.json',
        ]);
        for (const file of presetFiles.slice(1)) {
            const preset = JSON.parse(read(`default/content/${file}`));
            expect(path.basename(file, '.json')).toBe(preset.name);
            expect(Object.keys(preset.movingUIState).sort()).toEqual(['cfgConfig', 'floatingPrompt', 'logprobsViewer']);
        }
    });

    test('offers a saved browser or server reply location with the browser as the default', () => {
        const powerUserJs = read('public/scripts/power-user.js');
        const routingJs = read('public/scripts/browser-reply-routing.js');
        const defaults = JSON.parse(read('default/content/settings.json'));

        expect(indexHtml).toMatch(/<select id="reply_generation_location" class="text_pole">/);
        expect(indexHtml).toContain('>In the browser (recommended)</option>');
        expect(indexHtml).toContain('>On the server</option>');
        expect(defaults.power_user.reply_generation_location).toBe('browser');
        expect(powerUserJs).toContain('reply_generation_location: \'browser\',');
        expect(powerUserJs).toContain('power_user.reply_generation_location = power_user.reply_generation_location === \'server\' ? \'server\' : \'browser\';');
        expect(powerUserJs).toContain('$(\'#reply_generation_location\').val(power_user.reply_generation_location);');
        expect(powerUserJs).toContain('power_user.reply_generation_location = $(this).val() === \'server\' ? \'server\' : \'browser\';');
        expect(routingJs).toContain('return value === \'server\' ? \'server\' : \'browser\';');
    });

    test('names chats automatically by default after six messages, with an adjustable count nested under the switch', () => {
        const powerUserJs = read('public/scripts/power-user.js');
        const defaults = JSON.parse(read('default/content/settings.json'));
        const window = getDrawerChunks()[0].chunk.split('<section class="nn-vt-group"')[3];

        expect(window).toContain('id="nn-cw-window-title"');
        expect(window).toMatch(/<label for="auto_label_chat" class="checkbox_label nn-vt-row nn-cw-parent">[\s\S]*?<\/label>\s*<div class="nn-vt-nest">\s*<div class="nn-cw-field">\s*<label for="auto_label_chat_threshold"/);
        expect(window).toContain('<input id="auto_label_chat_threshold" name="auto_label_chat_threshold" type="number" min="1" max="100" step="1" value="6" class="text_pole nn-cw-number" />');
        expect(window).toContain('the greeting included');
        expect(defaults.power_user.auto_label_chat).toBe(true);
        expect(defaults.power_user.auto_label_chat_threshold).toBe(6);
        expect(powerUserJs).toContain('auto_label_chat: true,');
        expect(powerUserJs).toContain('auto_label_chat_threshold: CHAT_AUTO_NAME_DEFAULT_THRESHOLD,');
        // Older settings without the key, or with a broken count, still name chats at six messages.
        expect(powerUserJs).toContain('power_user.auto_label_chat = power_user.auto_label_chat !== false;');
        expect(powerUserJs).toContain('power_user.auto_label_chat_threshold = normalizeChatAutoNameThreshold(power_user.auto_label_chat_threshold);');
        expect(powerUserJs).toContain('$(\'#auto_label_chat_threshold\').val(power_user.auto_label_chat_threshold).prop(\'disabled\', !power_user.auto_label_chat);');
        expect(powerUserJs).toContain('$(\'#auto_label_chat_threshold\').prop(\'disabled\', !power_user.auto_label_chat);');
    });

    test('wires the auto_focus_chat_input toggle across power-user settings and chat-open entry points', () => {
        const powerUserJs = read('public/scripts/power-user.js');
        const scriptJs = read('public/script.js');
        const welcomeJs = read('public/scripts/welcome-screen.js');
        const tabsJs = read('public/scripts/neconyan-tabs.js');
        const conversationChromeJs = read('public/scripts/neconyan-conversation/chrome.js');
        const conversationPickersJs = read('public/scripts/neconyan-conversation/pickers.js');
        const chatArchiveUiJs = read('public/scripts/extensions/neconyan-chats-archive/src/ui.js');

        expect(powerUserJs).toContain('auto_focus_chat_input: true,');
        expect(powerUserJs).toContain('$(\'#auto_focus_chat_input\').prop(\'checked\', power_user.auto_focus_chat_input !== false);');
        expect(powerUserJs).toContain('power_user.auto_focus_chat_input = !!$(this).prop(\'checked\');');
        expect(scriptJs).toContain('if (!exactChat && power_user.auto_focus_chat_input !== false)');
        expect(scriptJs).toContain('document.getElementById(\'sb-bottom-chat-picker\')');
        expect(welcomeJs).toContain('power_user?.auto_focus_chat_input === false');
        expect(tabsJs).toContain('power_user?.auto_focus_chat_input !== false');
        expect(conversationChromeJs).toContain('power_user?.auto_focus_chat_input !== false');
        expect(conversationPickersJs).toContain('power_user?.auto_focus_chat_input !== false');
        expect(chatArchiveUiJs).toContain('ctx.powerUserSettings?.auto_focus_chat_input !== false');
    });
});
