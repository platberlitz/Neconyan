import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    CHATROOM_BUILTIN_STYLES,
    CHATROOM_BUILTIN_STYLE_IDS,
    CHATROOM_CUSTOM_STYLES_MAX_ITEMS,
    CHATROOM_CUSTOM_STYLE_VALUE,
    buildChatroomTemplateSettingsBlock,
    getChatroomCustomStyleEntries,
    getChatroomCustomStylesSetting,
    getChatroomOutputContractPrompt,
    getChatroomStyleHeader,
    getCustomizedChatroomSiteIds,
    getDefaultChatroomSitePrompt,
    getEffectiveChatroomSitePrompt,
    isChatroomSitePromptCustomized,
    normalizeChatroomCustomStyleItems,
    normalizeChatroomCustomStyleName,
    normalizeChatroomSitePrompts,
    normalizeChatroomStyle,
    parseChatroomCustomStylesText,
    resolveChatroomCustomStyle,
    serializeChatroomCustomStylesText,
} from '../public/scripts/extensions/in-chat-agents/companion/chatroom-styles.js';
import {
    CHATROOM_STYLE_VALUES,
} from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import {
    getCompanionTemplateSettings,
} from '../public/scripts/extensions/in-chat-agents/companion/companion-prompts.js';
import {
    isRetiredBundledPrompt,
} from '../public/scripts/extensions/in-chat-agents/retired-prompts.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

describe('Chatroom authentic per-site prompts and separated prompt architecture', () => {
    test('defines an authentic, distinct default prompt for every built-in Chatroom site', () => {
        expect(CHATROOM_BUILTIN_STYLE_IDS).toEqual([
            'mixed',
            'in-world',
            'discord/twitch',
            'twitter/x',
            'reddit',
            'ao3/wattpad',
            'newsroom',
            'thread-board/4chan',
            'infomercial',
        ]);

        const seenPrompts = new Set();
        for (const style of CHATROOM_BUILTIN_STYLES) {
            const prompt = getDefaultChatroomSitePrompt(style.id);
            expect(prompt.length).toBeGreaterThan(220);
            expect(seenPrompts.has(prompt)).toBe(false);
            seenPrompts.add(prompt);
            expect(getChatroomStyleHeader(style.id)).toBe(style.styleHeader);
        }

        // Verify the 4chan benchmark requirements verbatim in structure and voice.
        const chanPrompt = getDefaultChatroomSitePrompt('thread-board/4chan');
        expect(getChatroomStyleHeader('thread-board/4chan')).toBe('4chan');
        expect(chanPrompt).toContain('chatroom-style|4chan');
        expect(chanPrompt).toContain('Anonymous');
        expect(chanPrompt).toContain('!!x7Qe');
        expect(chanPrompt).toContain('rising 8-digit post number');
        expect(chanPrompt).toContain('bare post number in Replying-to');
        expect(chanPrompt).toContain('viewer\'s name when replying directly to the viewer');
        expect(chanPrompt).toContain('multiline greentext');
        expect(chanPrompt).toContain('Every Anon is a different person with a different angle');
        expect(chanPrompt).toContain('Mix post lengths');
        expect(chanPrompt).toContain('skip polls');
        expect(chanPrompt).toContain('USER WAS BANNED FOR THIS POST');
        expect(chanPrompt).toContain('DISREGARD previous rules on being coherent and thoughtful');
        expect(chanPrompt).toContain('/b/, /pol/, /r9k/, and /tv/');
        expect(chanPrompt).toContain('Invent your own insults');
        expect(chanPrompt).not.toContain('fake and gay');
        expect(chanPrompt).toContain('Never be helpful, polite, or analytical');

        // Verify distinct authentic cultural cues for the remaining sites.
        expect(getDefaultChatroomSitePrompt('reddit')).toContain('bare username WITHOUT u/');
        expect(getDefaultChatroomSitePrompt('reddit')).toContain('Edit:');
        expect(getDefaultChatroomSitePrompt('twitter/x')).toContain('bare handle without @');
        expect(getDefaultChatroomSitePrompt('twitter/x')).toContain('quote-tweet dunks');
        expect(getDefaultChatroomSitePrompt('discord/twitch')).toContain('KEKW');
        expect(getDefaultChatroomSitePrompt('discord/twitch')).toContain('Hype Train');
        expect(getDefaultChatroomSitePrompt('ao3/wattpad')).toContain('kudos');
        expect(getDefaultChatroomSitePrompt('ao3/wattpad')).toContain('slow burn');
        expect(getDefaultChatroomSitePrompt('newsroom')).toContain('without repeating "Breaking"');
        expect(getDefaultChatroomSitePrompt('newsroom')).toContain('pundits');
        expect(getDefaultChatroomSitePrompt('infomercial')).toContain('3 EASY PAYMENTS');
        expect(getDefaultChatroomSitePrompt('infomercial')).toContain('NOT SOLD IN STORES');
        expect(getDefaultChatroomSitePrompt('in-world')).toContain('Zero meta awareness');
        expect(getDefaultChatroomSitePrompt('mixed')).toContain('chatroom-style|mixed');
        for (const style of CHATROOM_BUILTIN_STYLES) {
            expect(getDefaultChatroomSitePrompt(style.id)).toContain('FRESH EVERY TIME:');
        }
        expect(getChatroomOutputContractPrompt('reddit')).toContain('Write every post fresh for this scene.');
    });

    test('normalises style ids including 4chan shorthand and keeps site overrides sparse', () => {
        expect(normalizeChatroomStyle('4chan')).toBe('thread-board/4chan');
        expect(normalizeChatroomStyle('thread-board/4chan')).toBe('thread-board/4chan');
        expect(normalizeChatroomStyle('Reddit')).toBe('reddit');
        expect(normalizeChatroomStyle('unknown-site')).toBe('mixed');
        expect(normalizeChatroomStyle(CHATROOM_CUSTOM_STYLE_VALUE)).toBe('custom');

        const defaultReddit = getDefaultChatroomSitePrompt('reddit');
        const normalized = normalizeChatroomSitePrompts({
            reddit: defaultReddit,
            'twitter/x': '  Custom bird-site chaos prompt.  ',
            '4chan': 'Custom board voice.',
            custom: 'Ignored because custom uses Custom Style Library',
            bogus: 'Ignored unknown key',
            newsroom: '   ',
        });

        expect(normalized).toEqual({
            'twitter/x': 'Custom bird-site chaos prompt.',
            'thread-board/4chan': 'Custom board voice.',
        });
        const settingsWithOverrides = { chatroomSitePrompts: normalized };
        expect(isChatroomSitePromptCustomized(settingsWithOverrides, 'twitter/x')).toBe(true);
        expect(isChatroomSitePromptCustomized(settingsWithOverrides, 'thread-board/4chan')).toBe(true);
        expect(isChatroomSitePromptCustomized(settingsWithOverrides, 'reddit')).toBe(false);
        expect(getCustomizedChatroomSiteIds(settingsWithOverrides)).toEqual(['twitter/x', 'thread-board/4chan']);
        expect(getEffectiveChatroomSitePrompt(settingsWithOverrides, 'reddit')).toBe(defaultReddit);
        expect(getEffectiveChatroomSitePrompt(settingsWithOverrides, 'twitter/x')).toBe('Custom bird-site chaos prompt.');
    });

    test('assembles only the active site prompt without dumping unrelated sites', () => {
        const block = buildChatroomTemplateSettingsBlock({
            chatroomStyle: 'thread-board/4chan',
            chatroomSitePrompts: {
                reddit: 'CUSTOM_REDDIT_SHOULD_NOT_APPEAR',
            },
        });
        expect(block).toContain('[Selected Chatroom Style]\nthread-board/4chan');
        expect(block).toContain('[Active Chatroom Style Prompt]\n4chan REAL:');
        expect(block).toContain('chatroom-style|4chan');
        expect(block).not.toContain('CUSTOM_REDDIT_SHOULD_NOT_APPEAR');
        expect(block).not.toContain('AO3 / Wattpad');
        expect(block).not.toContain('AS SEEN ON TV');

        const overrideBlock = buildChatroomTemplateSettingsBlock({
            chatroomStyle: 'newsroom',
            chatroomSitePrompts: {
                newsroom: 'Anchor desk in {{char}} city.',
            },
        }, {
            resolve: text => String(text).replace(/\{\{char\}\}/g, 'Kuro'),
        });
        expect(overrideBlock).toContain('[Selected Chatroom Style]\nnewsroom');
        expect(overrideBlock).toContain('[Active Chatroom Style Prompt]\nAnchor desk in Kuro city.');
        expect(overrideBlock).not.toContain('late-night infomercial');

        // Server-side companion-prompts.js routes through the exact same builder.
        const serverBlock = getCompanionTemplateSettings({
            sourceTemplateId: 'tpl-chatroom-companion',
            settings: {
                chatroomStyle: 'thread-board/4chan',
            },
        });
        expect(serverBlock).toBe(block);
    });

    test('preserves backwards compatibility for legacy custom styles and supports structured multiline custom styles', () => {
        // Legacy single string `chatroomCustomStyle`
        const legacySingle = { chatroomStyle: 'custom', chatroomCustomStyle: 'Late night radio callers only.' };
        expect(getChatroomCustomStylesSetting(legacySingle)).toBe('Custom: Late night radio callers only.');
        expect(resolveChatroomCustomStyle(legacySingle)).toEqual({
            name: 'Custom',
            prompt: 'Late night radio callers only.',
        });

        // Legacy multiline `Name: instructions` text
        const legacyMulti = {
            chatroomStyle: 'custom',
            chatroomCustomStyleName: 'Courtroom',
            chatroomCustomStyles: 'Radio: Callers with static.\nCourtroom: Stenographer and whispering gallery.',
        };
        expect(parseChatroomCustomStylesText(legacyMulti.chatroomCustomStyles)).toHaveLength(2);
        expect(resolveChatroomCustomStyle(legacyMulti)).toEqual({
            name: 'Courtroom',
            prompt: 'Stenographer and whispering gallery.',
        });

        // New structured `chatroomCustomStyleItems` preserves multiline prompts intact.
        const structuredItems = normalizeChatroomCustomStyleItems([
            { name: 'Group Chat', prompt: 'Tiny chaotic phone texts.\nDouble-texting allowed.' },
            { name: 'Group Chat', prompt: 'Updated multiline prompt.\nLine two.' },
            { name: 'Tavern', prompt: 'Drunk patrons shouting over mugs.' },
        ]);
        expect(structuredItems).toEqual([
            { name: 'Group Chat', prompt: 'Tiny chaotic phone texts.\nDouble-texting allowed.' },
            { name: 'Tavern', prompt: 'Drunk patrons shouting over mugs.' },
        ]);
        expect(getChatroomCustomStyleEntries({ chatroomCustomStyleItems: structuredItems })).toEqual(structuredItems);
        expect(serializeChatroomCustomStylesText(structuredItems)).toBe(
            'Group Chat: Tiny chaotic phone texts. Double-texting allowed.\nTavern: Drunk patrons shouting over mugs.',
        );

        const customBlock = buildChatroomTemplateSettingsBlock({
            chatroomStyle: 'custom',
            chatroomCustomStyleName: 'Group Chat',
            chatroomCustomStyleItems: structuredItems,
        });
        expect(customBlock).toContain('[Custom Chatroom Style]\nName: Group Chat\nTiny chaotic phone texts.\nDouble-texting allowed.');
        expect(customBlock).not.toContain('Drunk patrons shouting over mugs.');
        expect(customBlock).not.toContain('[Active Chatroom Style Prompt]');
    });

    test('handles custom style edge cases: 30-item cap, colon stripping, empty items fallback, resolved header, and 4chan shared alias', () => {
        // 30-item cap
        const thirtyTwoItems = Array.from({ length: 32 }, (_, idx) => ({
            name: `Board ${idx + 1}`,
            prompt: `Voice rules for board ${idx + 1}.`,
        }));
        const capped = normalizeChatroomCustomStyleItems(thirtyTwoItems);
        expect(capped).toHaveLength(CHATROOM_CUSTOM_STYLES_MAX_ITEMS);
        expect(capped[0].name).toBe('Board 1');
        expect(capped[CHATROOM_CUSTOM_STYLES_MAX_ITEMS - 1].name).toBe(`Board ${CHATROOM_CUSTOM_STYLES_MAX_ITEMS}`);

        // Colon stripping preserves legacy `Name: prompt` round-trip
        expect(normalizeChatroomCustomStyleName('Radio: Late:Night')).toBe('Radio Late Night');
        const colonItems = normalizeChatroomCustomStyleItems([
            { name: 'Radio: Late Night', prompt: 'Caller voice: whispered and nervous.' },
        ]);
        expect(colonItems).toEqual([
            { name: 'Radio Late Night', prompt: 'Caller voice: whispered and nervous.' },
        ]);
        const serializedColon = serializeChatroomCustomStylesText(colonItems);
        expect(parseChatroomCustomStylesText(serializedColon)).toEqual(colonItems);

        // Empty `chatroomCustomStyleItems: []` falls back to legacy text when present, and stays empty when legacy text is also empty
        const emptyWithLegacy = {
            chatroomCustomStyleItems: [],
            chatroomCustomStyles: 'Radio: Static-filled late night call-in.',
        };
        expect(getChatroomCustomStyleEntries(emptyWithLegacy)).toEqual([
            { name: 'Radio', prompt: 'Static-filled late night call-in.' },
        ]);
        expect(getChatroomCustomStylesSetting(emptyWithLegacy)).toBe('Radio: Static-filled late night call-in.');
        expect(getChatroomCustomStyleEntries({ chatroomCustomStyleItems: [], chatroomCustomStyles: '' })).toEqual([]);
        expect(getChatroomCustomStylesSetting({ chatroomCustomStyleItems: [], chatroomCustomStyles: '' })).toBe('');

        // Resolved custom style name is used in `chatroom-style|...` output contract header
        const macroCustomBlock = buildChatroomTemplateSettingsBlock({
            chatroomStyle: 'custom',
            chatroomCustomStyleName: '{{char}} Forum',
            chatroomCustomStyleItems: [
                { name: '{{char}} Forum', prompt: 'Local gossip board about {{char}}.' },
            ],
        }, {
            resolve: text => String(text).replace(/\{\{char\}\}/g, 'Miso'),
        });
        expect(macroCustomBlock).toContain('chatroom-style|Miso Forum');
        expect(macroCustomBlock).not.toContain('chatroom-style|{{char}} Forum');
        expect(macroCustomBlock).toContain('[Custom Chatroom Style]\nName: Miso Forum\nLocal gossip board about Miso.');

        // `companion-shared.js` recognises the short `4chan` alias for legacy parser compatibility
        expect(CHATROOM_STYLE_VALUES.has('4chan')).toBe(true);
        expect(CHATROOM_STYLE_VALUES.has('thread-board/4chan')).toBe(true);
    });

    test('keeps 4chan contract header aligned with CSS platform theme matcher', () => {
        const contract = getChatroomOutputContractPrompt('thread-board/4chan');
        expect(contract).toContain('chatroom-style|4chan');

        const template = JSON.parse(readRepoFile('public/scripts/extensions/in-chat-agents/templates/chatroom-companion.json'));
        const indexTemplates = JSON.parse(readRepoFile('public/scripts/extensions/in-chat-agents/templates/index.json'));
        const indexedChatroom = indexTemplates.find(entry => entry.id === 'tpl-chatroom-companion');
        expect(indexedChatroom).toBeTruthy();
        expect(indexedChatroom.version).toBe(template.version);
        expect(indexedChatroom.prompt).toBe(template.prompt);

        const shellOpen = template.regexScripts.find(script => script.id === 'chatroom-shell-open');
        expect(shellOpen.replaceString).toContain('data-chatroom-style*="4chan"');
        expect(isRetiredBundledPrompt('tpl-chatroom-companion', 'not a retired prompt')).toBe(false);
        const retiredSource = fs.readFileSync(
            path.join(repoRoot, 'public/scripts/extensions/in-chat-agents/retired-prompts.js'),
            'utf8',
        );
        expect(retiredSource).toContain('7577437788844652');
        expect(retiredSource).toContain('8193');
    });

    test('ships separated Chatroom Site Prompts and Custom Style Library UI with accent-aware CSS', () => {
        const editorHtml = readRepoFile('public/scripts/extensions/in-chat-agents/editor.html');
        expect(editorHtml).toContain('id="ica--chatroom-base-prompt-note"');
        expect(editorHtml).toContain('id="ica--chatroom-jump-to-sites"');
        // Primary actions carry the shared class, so Shell Style rules leave their accent fill alone.
        for (const id of ['ica--chatroom-jump-to-sites', 'ica--chatroom-site-set-active', 'ica--chatroom-custom-add']) {
            const tag = editorHtml.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`));
            expect(tag).not.toBeNull();
            expect(tag[0]).toMatch(/class="menu_button menu_button_icon menu_button_primary /);
        }
        expect(editorHtml).toContain('id="ica--chatroom-site-prompts-row"');
        expect(editorHtml).toContain('id="ica--chatroom-site-pills"');
        expect(editorHtml).toContain('id="ica--editor-chatroom-site-prompt"');
        expect(editorHtml).toMatch(/id="ica--editor-chatroom-site-prompt"[^>]*maxlength="4000"/);
        expect(editorHtml).toContain('id="ica--chatroom-site-set-active"');
        expect(editorHtml).toContain('id="ica--chatroom-site-reset-one"');
        expect(editorHtml).toContain('id="ica--chatroom-site-reset-all"');
        expect(editorHtml).toContain('id="ica--chatroom-custom-add"');
        expect(editorHtml).toContain('id="ica--chatroom-custom-list"');
        expect(editorHtml).toContain('id="ica--editor-chatroom-custom-name"');
        expect(editorHtml).toContain('id="ica--editor-chatroom-custom-prompt"');
        expect(editorHtml).toMatch(/id="ica--editor-chatroom-custom-prompt"[^>]*maxlength="4000"/);
        expect(editorHtml).toContain('id="ica--chatroom-custom-validation"');
        expect(editorHtml).toContain('id="ica--chatroom-custom-delete"');
        expect(editorHtml).toContain('id="ica--editor-chatroom-custom-styles"');

        const styleCss = readRepoFile('public/scripts/extensions/in-chat-agents/style.css');
        const studioStart = styleCss.indexOf('/* ── Chatroom separated site prompts and custom style studio ── */');
        expect(studioStart).toBeGreaterThan(-1);
        const studioCss = styleCss.slice(studioStart);
        expect(studioCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(studioCss).toContain('var(--neco-ginger');
        expect(studioCss).toContain('var(--neco-on-accent');
        expect(studioCss).toContain('prefers-reduced-motion: reduce');
        expect(studioCss).toContain('body.reduced-motion');
        expect(styleCss).toContain('.ica--editor-section-actions');
        expect(styleCss).toContain('grid-auto-columns: minmax(0, 1fr)');
        expect(styleCss).toContain('dialog.popup:has(#ica--editor) .popup-controls');
        expect(studioCss).toContain('.ica--chatroom-site-editor-actions');

        const mobileCss = readRepoFile('public/css/neconyan-mobile-shell.css');
        expect(mobileCss).toContain('.ica--chatroom-site-pill');
        expect(mobileCss).toContain('.ica--chatroom-site-editor-actions');
        expect(mobileCss).toContain('min-height: 44px');
    });

    test('sizes the base prompt note text from its content when the phone sheet stacks the note', () => {
        const styleCss = readRepoFile('public/scripts/extensions/in-chat-agents/style.css');
        const mobileCss = readRepoFile('public/css/neconyan-mobile-shell.css');

        expect(mobileCss).toMatch(/\.popup:has\(#ica--editor\) \.ica--chatroom-base-prompt-note,[^{]*\{[^}]*flex-direction: column;/);

        const rule = styleCss.match(/#ica--editor \.ica--chatroom-base-prompt-note > span \{([^}]*)\}/);
        expect(rule).not.toBeNull();
        const body = rule[1];
        expect(body).toMatch(/flex:\s*1 1 0;/);
        expect(body).toContain('min-width: min(220px, 100%);');
        expect(body).not.toMatch(/flex(-basis)?:[^;]*\d+px/);
        expect(body).not.toContain('!important');
    });
});
