import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
    characterMatchesName,
    getCharacterChatName,
    getCharacterDisplayName,
    getCharacterNames,
    getCharacterNickname,
    normalizeCharacterNickname,
} from '../public/scripts/character-names.js';
import {
    acceptCreatorProposal,
    createCreatorDraft,
    creatorCardV3,
    creatorProposal,
    renderCreatorFacts,
    setCreatorField,
    validateCreatorDraft,
} from '../public/scripts/creator/model.js';
import { creatorPublicationCard } from '../public/scripts/creator/embedded-book.js';
import { buildCreatorPortraitPrompt } from '../public/scripts/creator/portrait-prompt.js';
import { creatorWritingSteps } from '../public/scripts/creator/conversion.js';
import {
    getCharacterMentionHandles,
    getCharacterSearchText,
    getSpeakerPrefixMatch,
    isCharacterMentionedInText,
} from '../public/scripts/neconyan-conversation/partners-utils.js';
import { foldSearchText } from '../public/scripts/util/fuzzy-search.js';
import { buildPrivateCard, buildPublicCard } from '../public/scripts/extensions/third-party/Neconyan-BotSearcher/server/janny-browser.js';
import { formatCompanionExtraCharacterCard } from '../public/scripts/extensions/in-chat-agents/companion/companion-prompts.js';
import { buildGroupCardsText, captureGroupCards } from '../public/scripts/extensions/in-chat-agents/agent-context-macros.js';

describe('character-names shared helpers', () => {
    it('resolves display name, nickname, and {{char}} chat name with seamless fallback', () => {
        const withNickname = {
            name: 'Kris | The One Who Purrs',
            data: { name: 'Kris | The One Who Purrs', nickname: '  Kris  ' },
        };
        expect(getCharacterDisplayName(withNickname)).toBe('Kris | The One Who Purrs');
        expect(getCharacterNickname(withNickname)).toBe('Kris');
        expect(getCharacterChatName(withNickname)).toBe('Kris');
        expect(getCharacterNames(withNickname)).toEqual(['Kris | The One Who Purrs', 'Kris']);
        expect(characterMatchesName(withNickname, 'Kris')).toBe(true);
        expect(characterMatchesName(withNickname, 'Kris | The One Who Purrs')).toBe(true);
        expect(characterMatchesName(withNickname, 'kris', { caseInsensitive: true })).toBe(true);
        expect(characterMatchesName(withNickname, 'kris')).toBe(false);
        expect(characterMatchesName(withNickname, 'Someone Else')).toBe(false);

        const withoutNickname = {
            name: 'Miso',
            data: { name: 'Miso', nickname: '   ' },
        };
        expect(getCharacterDisplayName(withoutNickname)).toBe('Miso');
        expect(getCharacterNickname(withoutNickname)).toBe('');
        expect(getCharacterChatName(withoutNickname)).toBe('Miso');
        expect(getCharacterNames(withoutNickname)).toEqual(['Miso']);
        expect(normalizeCharacterNickname('  Kris \t ')).toBe('Kris');
        expect(normalizeCharacterNickname('   ')).toBe('');
        expect(normalizeCharacterNickname(null)).toBe('');
    });
});

describe('Catelier Character name ({{char}}) model and V3 round-trip', () => {
    it('stores optional nickname on data.nickname without mirroring onto root or breaking older drafts', () => {
        const legacyCard = creatorCardV3({ data: { name: 'Legacy Cat', description: 'Soft.' } });
        expect(legacyCard.data.nickname).toBeUndefined();
        const legacyDraft = createCreatorDraft({ id: 'draft-legacy', card: legacyCard });
        expect(validateCreatorDraft(legacyDraft).card.data.name).toBe('Legacy Cat');

        const withNick = setCreatorField(legacyDraft, 'nickname', '  Kris  ');
        expect(withNick.card.data.nickname).toBe('  Kris  ');
        expect(withNick.card.nickname).toBeUndefined();
        expect(validateCreatorDraft(withNick).card.data.nickname).toBe('  Kris  ');

        const published = creatorPublicationCard(withNick);
        expect(published.data.name).toBe('Legacy Cat');
        expect(published.data.nickname).toBe('Kris');
        expect(published.nickname).toBeUndefined();

        const cleared = setCreatorField(withNick, 'nickname', '   ');
        expect(cleared.card.data.nickname).toBeUndefined();
        expect(creatorPublicationCard(cleared).data.nickname).toBeUndefined();
    });

    it('uses Character name ({{char}}) in Purachina facts output', () => {
        const draft = createCreatorDraft({
            id: 'draft-kris',
            card: creatorCardV3({
                data: {
                    name: 'Kris | The One Who Purrs',
                    nickname: 'Kris',
                    description: 'Warm and sleepy.',
                },
            }),
        });
        draft.facts.push({
            id: 'f1',
            section: 'traits',
            text: 'affectionate',
            visibility: 'card',
            status: 'decided',
        });
        const rendered = renderCreatorFacts(draft, 'plist');
        expect(rendered.fields.description).toContain('Kris\'s traits: affectionate');
        expect(rendered.fields.description).not.toContain('The One Who Purrs');
    });

    it('clearing the Character name also clears the root-level copy older cards carry', () => {
        const legacy = { name: 'Kris | The One Who Purrs', nickname: ' Kris ', data: { name: 'Kris | The One Who Purrs', description: 'Warm.' } };
        const draft = createCreatorDraft({ id: 'draft-root-nickname', card: legacy });
        expect(draft.card.data.nickname).toBe('Kris');
        expect(draft.card.nickname).toBe('Kris');

        const renamed = setCreatorField(draft, 'nickname', 'Krissy');
        expect([renamed.card.data.nickname, renamed.card.nickname]).toEqual(['Krissy', 'Krissy']);

        for (const cleared of [
            setCreatorField(draft, 'nickname', '  '),
            acceptCreatorProposal(draft, creatorProposal(draft, { nickname: '' }, 'Clear')),
        ]) {
            expect(cleared.card.data.nickname).toBeUndefined();
            expect(Object.hasOwn(cleared.card, 'nickname')).toBe(false);
            expect(getCharacterChatName(cleared.card)).toBe('Kris | The One Who Purrs');
            for (const card of [creatorPublicationCard(cleared), creatorPublicationCard(cleared, { ccv3: true })]) {
                expect(Object.hasOwn(card, 'nickname')).toBe(false);
                expect(getCharacterChatName(card)).toBe('Kris | The One Who Purrs');
            }
        }

        const blank = creatorCardV3({ ...legacy, data: { ...legacy.data, nickname: ' ' } });
        expect(Object.hasOwn(blank, 'nickname')).toBe(false);
        expect(Object.hasOwn(blank.data, 'nickname')).toBe(false);
    });

    it('names the portrait by its Character name and labels Character name conversion steps', () => {
        const draft = createCreatorDraft({
            id: 'draft-portrait',
            card: creatorCardV3({ data: { name: 'Kris | The One Who Purrs', nickname: 'Kris', description: 'A ginger cat.' } }),
        });
        expect(buildCreatorPortraitPrompt(draft)).toContain('Name:\nKris\n');
        expect(buildCreatorPortraitPrompt(draft)).not.toContain('The One Who Purrs');
        expect(creatorWritingSteps(draft, ['name', 'nickname']).map(step => step.label)).toEqual(['Display name', 'Character name ({{char}})']);
    });
});

describe('Conversation mention handles and speaker prefixes', () => {
    const kris = {
        name: 'Kris | The One Who Purrs',
        data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' },
    };

    it('matches both Character name and Display name in mentions and speaker prefixes', () => {
        expect(getCharacterMentionHandles(kris)).toContain('@Kris');
        expect(isCharacterMentionedInText(kris, 'Hey Kris, want tea?')).toBe(true);
        expect(isCharacterMentionedInText(kris, 'Calling Kris | The One Who Purrs now')).toBe(true);
        expect(getSpeakerPrefixMatch('Kris: *purrs*', [kris])).toEqual({ speaker: kris, text: '*purrs*' });
        expect(getSpeakerPrefixMatch('Kris | The One Who Purrs: *purrs*', [kris])).toEqual({ speaker: kris, text: '*purrs*' });
    });

    it('lets Conversation pickers find a card by either name', () => {
        const searchText = getCharacterSearchText({
            name: 'Amélie | The One Who Purrs',
            data: { name: 'Amélie | The One Who Purrs', nickname: 'Mochi' },
        });
        for (const query of ['mochi', 'MOCHI', 'amelie', 'the one who']) {
            expect(searchText.includes(foldSearchText(query).trim())).toBe(true);
        }
        expect(searchText.includes(foldSearchText('purrs mochi'))).toBe(false);
        expect(getCharacterSearchText(null, 'Character')).toBe('character');

        // Every picker row that a search box filters reads this text.
        const read = file => fs.readFileSync(path.resolve(process.cwd(), '..', file), 'utf8');
        const pickers = read('public/scripts/neconyan-conversation/pickers.js');
        expect(pickers.match(/data-search-name="\$\{escapeHtmlAttribute\(getCharacterSearchText\(character, name\)\)\}"/g)).toHaveLength(2);
        expect(pickers).toContain('row.dataset.charName = getCharacterSearchText(character, name);');
        expect(read('public/scripts/neconyan-conversation/timeline-render.js'))
            .toContain('data-char-name="${escapeHtmlAttribute(getCharacterSearchText(character, charName))}"');
    });
});

describe('JanitorAI / JannyAI BotSearcher card import', () => {
    it('maps distinct chat_name onto data.nickname in buildPublicCard and omits when equal', () => {
        const distinct = buildPublicCard({
            name: 'Kris | The One Who Purrs',
            chat_name: '  Kris  ',
            showdefinition: true,
            personality: 'Purrs softly.',
            first_message: 'Hello, {{user}}.',
        });
        expect(distinct.data.name).toBe('Kris | The One Who Purrs');
        expect(distinct.data.nickname).toBe('Kris');

        const same = buildPublicCard({
            name: 'Kris',
            chat_name: 'Kris',
            showdefinition: true,
            personality: 'Purrs softly.',
        });
        expect(same.data.name).toBe('Kris');
        expect(same.data.nickname).toBeUndefined();
    });

    it('maps distinct chat_name onto data.nickname in buildPrivateCard', () => {
        const payload = {
            messages: [
                { role: 'system', content: '<KrisPersona>Warm ginger cat.</KrisPersona>' },
                { role: 'assistant', content: 'Purr.' },
            ],
        };
        const result = buildPrivateCard(payload, {
            name: 'Kris | The One Who Purrs',
            chat_name: 'Kris',
        }, {});
        expect(result.data.name).toBe('Kris | The One Who Purrs');
        expect(result.data.nickname).toBe('Kris');
    });

    it('trims padded listing names before comparing them with chat_name', () => {
        const publicCard = buildPublicCard({
            name: '  Kris  ',
            chat_name: 'Kris',
            showdefinition: true,
            personality: 'Purrs softly.',
        });
        expect(publicCard.data.name).toBe('Kris');
        expect(publicCard.data.nickname).toBeUndefined();
        expect(buildPublicCard({ name: '   ', showdefinition: true, personality: 'Purrs.' }).data.name).toBe('Unnamed');

        const payload = {
            messages: [
                { role: 'system', content: '<KrisPersona>Warm ginger cat.</KrisPersona>' },
                { role: 'assistant', content: 'Purr.' },
            ],
        };
        const privateCard = buildPrivateCard(payload, { name: ' Kris\n', chat_name: 'Kris' }, {});
        expect(privateCard.data.name).toBe('Kris');
        expect(privateCard.data.nickname).toBeUndefined();

        const blank = buildPrivateCard(payload, { name: '  ', chat_name: 'Kris' }, {});
        expect(blank.data.name.trim()).toBe(blank.data.name);
        expect(blank.data.name).not.toBe('');
    });
});

describe('Macro group name resolution', () => {
    it('uses getCharacterChatName in MacroEnvBuilder.getGroupValue', () => {
        const source = fs.readFileSync(
            path.resolve(process.cwd(), '../public/scripts/macros/engine/MacroEnvBuilder.js'),
            'utf8',
        );
        const start = source.indexOf('function getGroupValue(');
        expect(start).toBeGreaterThan(-1);

        const members = [
            { avatar: 'kris.png', name: 'Kris | The One Who Purrs', data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' } },
            { avatar: 'miso.png', name: 'Miso', data: { name: 'Miso' } },
        ];
        const ctx = {
            selected_group: 'g1',
            groups: [{ id: 'g1', members: ['kris.png', 'miso.png'], disabled_members: [] }],
            characters: members,
            getCharacterChatName,
            getGroupValue: null,
        };
        vm.runInNewContext(`${source.slice(start)}\nthis.getGroupValue = getGroupValue;`, ctx);
        expect(ctx.getGroupValue({}, { includeMuted: true })).toBe('Kris, Miso');
        expect(ctx.getGroupValue({}, { currentChar: 'Kris', filterOutChar: true })).toBe('Miso');
    });
});

describe('Chat import speaker name', () => {
    it('stamps imported character chats with the Character name, not the Display name', async () => {
        const source = fs.readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');
        const start = source.indexOf('$(\'#chat_import_file, #sb_character_chat_import_file\').on(\'change\'');
        const end = source.indexOf('\n    $(\'#rm_button_group_chats\')', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);

        class HTMLInputElement {
            constructor(id) {
                this.id = id;
                this.files = [{ name: 'old-chat.jsonl', size: 10 }];
                this.value = 'old-chat.jsonl';
            }
        }
        class HTMLFormElement {}
        class FormData {
            constructor() { this.values = new Map(); }
            set(key, value) { this.values.set(key, value); }
        }
        const sent = [];
        const ctx = {
            HTMLInputElement,
            HTMLFormElement,
            FormData,
            document: {
                getElementById: id => id === 'form_import_chat' ? new HTMLFormElement() : { checked: false },
            },
            characters: [{
                avatar: 'kris.png',
                name: 'Kris | The One Who Purrs',
                data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' },
            }],
            name1: 'User',
            getCharacterChatName,
            captureChatImportTarget: async () => ({ characterId: 0, avatar: 'kris.png' }),
            readGroupChatFile: async () => null,
            importCharacterChat: async (formData) => {
                sent.push(Object.fromEntries(formData.values));
                return ['imported-chat'];
            },
            importGroupChat: async () => { throw new Error('not a group import'); },
            isCurrentChatImportTarget: () => false,
            displayPastChats: async () => {},
            toastr: { error: message => { throw new Error(message); }, warning: () => {}, success: () => {} },
            t: (strings, ...values) => String.raw({ raw: strings }, ...values),
            console,
            handler: null,
        };
        ctx.$ = () => ({ on: (_event, handler) => { ctx.handler = handler; } });
        vm.runInNewContext(source.slice(start, end), ctx);

        await ctx.handler({ target: new HTMLInputElement('chat_import_file') });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ file_type: 'jsonl', user_name: 'User', character_name: 'Kris' });
    });
});

describe('Conversation games pal prompt', () => {
    it('asks for the pal\'s move under Character names and keeps Display names on the panel', async () => {
        const source = fs.readFileSync(
            path.resolve(process.cwd(), '../public/scripts/neconyan-conversation/games/index.js'),
            'utf8',
        );
        const slice = (from, to) => {
            const start = source.indexOf(from);
            const end = source.indexOf(to, start);
            expect(start).toBeGreaterThan(-1);
            expect(end).toBeGreaterThan(start);
            return source.slice(start, end);
        };
        const participants = [
            { avatar: 'kris.png', name: 'Kris | The One Who Purrs', data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' } },
            { avatar: 'miso.png', name: 'Miso', data: { name: 'Miso' } },
        ];
        const asked = [];
        const ctx = {
            app: { busy: false, turnToken: 0 },
            getCharacterChatName,
            getCurrentCharAvatar: () => 'kris.png',
            getConversationGroupIdForAvatar: () => '',
            getConversationPersonaId: () => '',
            getActiveConversationBranch: () => ({ id: 'main', createdAt: 1 }),
            getSettings: () => ({}),
            getConversationParticipants: () => participants,
            getParticipantNamesForDisplay: list => list.map(item => item.name),
            getConversationPersonaName: () => 'User',
            requestPalMove: async options => { asked.push(options); return null; },
            refreshChangedRecord: () => true,
            render: () => {},
            warn: error => { throw error; },
            resolveTarget: null,
            palTurn: null,
        };
        vm.runInNewContext(`${slice('function resolveTarget(', '\nfunction contextKeyOf(')}
${slice('async function palTurn(', '\nfunction resumePalTurn(')}
this.resolveTarget = resolveTarget;
this.palTurn = palTurn;`, ctx);

        const target = ctx.resolveTarget();
        expect(target.names).toEqual(['Kris | The One Who Purrs', 'Miso']);
        ctx.app.target = target;
        ctx.app.rules = { name: 'Chess' };
        ctx.app.record = { state: {}, difficulty: 'normal' };
        await ctx.palTurn();
        expect(asked).toHaveLength(1);
        expect(asked[0].palNames).toEqual(['Kris', 'Miso']);
        expect(asked[0].userName).toBe('User');
    });
});

describe('Reopening the selected character', () => {
    it('refreshes {{char}} to the Character name saved since the chat opened', async () => {
        const source = fs.readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');
        const start = source.indexOf('export async function selectCharacterById(');
        const end = source.indexOf('\nfunction getBackBlock(', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);

        const calls = [];
        const ctx = {
            characters: [{
                avatar: 'kris.png',
                name: 'Kris | The One Who Purrs',
                data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' },
            }],
            this_chid: 0,
            selected_group: null,
            is_group_generating: false,
            name2: 'Kris | The One Who Purrs',
            getCharacterChatName,
            setCharacterName: value => { ctx.name2 = value; },
            flushCharacterSaveDebounced: async () => true,
            unshallowCharacter: async () => {},
            select_selected_character: () => calls.push(['select', ctx.name2]),
            syncCharacterMenuActiveEntity: () => {},
            scrollReopenedChatToBottom: async () => {},
            selectCharacterById: null,
        };
        vm.runInNewContext(`${source.slice(start + 'export '.length, end)}\nthis.selectCharacterById = selectCharacterById;`, ctx);

        await expect(ctx.selectCharacterById(0)).resolves.toBe(true);
        expect(ctx.name2).toBe('Kris');
        expect(calls).toEqual([['select', 'Kris']]);
    });
});

describe('Renaming a character', () => {
    function renameRuntime(renamedCard) {
        const source = fs.readFileSync(path.resolve(process.cwd(), '../public/script.js'), 'utf8');
        const start = source.indexOf('export async function renameCharacter(');
        const end = source.indexOf('\nexport function saveChatDebounced(', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);

        const calls = [];
        const savedChats = [];
        const ctx = {
            characters: [{ avatar: 'old.png', name: 'Old Name', data: { name: 'Old Name' } }],
            this_chid: 0,
            selected_group: null,
            active_character: null,
            world_info: {},
            extension_settings: { note: {} },
            event_types: { CHARACTER_RENAMED: 'renamed', CHARACTER_RENAMED_IN_PAST_CHAT: 'renamed-past' },
            system_message_types: { NARRATOR: 'narrator' },
            POPUP_TYPE: { INPUT: 'input' },
            POPUP_RESULT: { AFFIRMATIVE: 1 },
            t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (values[index] ?? ''), ''),
            toastr: { info: () => {}, warning: () => {}, error: () => {}, success: message => calls.push(['success', message]) },
            Popup: { show: { confirm: async () => { calls.push(['confirm']); return 1; }, text: async () => {} } },
            fetch: async () => ({ ok: true, json: async () => ({ avatar: renamedCard.avatar }) }),
            getRequestHeaders: () => ({}),
            getCharaFilename: (_, { manualAvatarKey }) => manualAvatarKey.replace(/\.png$/, ''),
            renameTagKey: () => {},
            saveSettingsDebounced: () => {},
            eventSource: { emit: async () => {} },
            setCharacterId: value => { ctx.this_chid = value; },
            claimChatOpenRequest: () => ({ isLatest: () => true }),
            markChatOpenRequests: () => ({ claimedSince: () => false }),
            noteRenamedCharacter() {},
            getCharacters: async () => { ctx.characters = [renamedCard]; },
            selectCharacterById: async id => { ctx.this_chid = id; },
            delay: async () => {},
            getCharacterNickname,
            renameGroupMember: async (oldAvatar, newAvatar, newName, options) => calls.push(['group', newName, options]),
            relinkCastMembers: async (oldAvatar, newAvatar) => calls.push(['cast', oldAvatar, newAvatar]),
            reloadCurrentChat: async () => {},
            getPastCharacterChats: async () => {
                calls.push(['past chats']);
                return [{ file_name: 'Old Name - 1.jsonl' }];
            },
            loadRoleplayChat: async () => ({
                evidence: {},
                records: [
                    { user_name: 'User', character_name: 'Old Name', chat_metadata: {} },
                    { name: 'User', is_user: true, mes: 'Hi' },
                    { name: 'Old Name', is_user: false, mes: 'Hello' },
                    { name: 'Narrator', is_user: false, mes: 'Rain.', extra: { type: 'narrator' } },
                ],
            }),
            beginRoleplaySave: () => 'token',
            uuidv4: () => 'op',
            saveRoleplayChatRequest: async (token, body) => { savedChats.push(body.chat); return { ok: true }; },
            finishRoleplaySave: async () => {},
            console: { log: (...args) => calls.push(['log', ...args]), error: () => {} },
            location: { reload: () => calls.push(['reload']) },
            renameCharacter: null,
        };
        vm.runInNewContext(`${source.slice(start + 'export '.length, end)}\nthis.renameCharacter = renameCharacter;`, ctx);
        return { ctx, calls, savedChats };
    }

    it('keeps past messages under the Character name when only the Display name changes', async () => {
        const { ctx, calls, savedChats } = renameRuntime({
            avatar: 'new.png',
            name: 'Kris | The One Who Purrs',
            data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' },
        });

        await expect(ctx.renameCharacter('Kris | The One Who Purrs')).resolves.toBe(true);
        expect(calls).toEqual([
            ['group', 'Kris | The One Who Purrs', { preserveMessageName: true }],
            ['cast', 'old.png', 'new.png'],
            ['success', 'Character renamed!'],
        ]);
        expect(savedChats).toEqual([]);
    });

    it('renames past solo messages, but not the chat header, user or narrator, when the card has no Character name', async () => {
        const { ctx, calls, savedChats } = renameRuntime({ avatar: 'new.png', name: 'New Name', data: { name: 'New Name' } });

        await expect(ctx.renameCharacter('New Name')).resolves.toBe(true);
        expect(calls).toEqual([
            ['group', 'New Name', { preserveMessageName: false }],
            ['cast', 'old.png', 'new.png'],
            ['confirm'],
            ['past chats'],
            ['success', 'Character renamed and past chats updated!'],
        ]);
        expect(savedChats).toEqual([[
            { user_name: 'User', character_name: 'Old Name', chat_metadata: {} },
            { name: 'User', is_user: true, mes: 'Hi' },
            { name: 'New Name', is_user: false, mes: 'Hello' },
            { name: 'Narrator', is_user: false, mes: 'Rain.', extra: { type: 'narrator' } },
        ]]);
    });
});

describe('In-Chat Agents and Companions character name resolution', () => {
    it('uses Character name ({{char}}) in {{group-cards}} and Companion extra character cards', () => {
        const krisCard = {
            avatar: 'kris.png',
            name: 'Kris | The One Who Purrs',
            data: {
                name: 'Kris | The One Who Purrs',
                nickname: 'Kris',
                description: '{{char}} purrs loudly.',
            },
        };
        const captured = captureGroupCards([{ card: krisCard, muted: false }]);
        expect(captured[0].name).toBe('Kris');
        const groupCardsText = buildGroupCardsText(captured, 'Player');
        expect(groupCardsText).toContain('<character name="Kris">');
        expect(groupCardsText).toContain('Kris purrs loudly.');
        expect(groupCardsText).not.toContain('The One Who Purrs');

        const companionCard = formatCompanionExtraCharacterCard(krisCard);
        expect(companionCard).toContain('Name: Kris');
        expect(companionCard).not.toContain('Name: Kris | The One Who Purrs');
    });

    it('matches both Display name and Character name in getCompanionPortraitCharacter', () => {
        const source = fs.readFileSync(
            path.resolve(process.cwd(), '../public/scripts/extensions/in-chat-agents/companion/companion-ui.js'),
            'utf8',
        );
        const start = source.indexOf('function getCompanionPortraitCharacter(');
        const end = source.indexOf('\nexport function formatCompanionContent(', start);
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);

        const kris = {
            avatar: 'kris.png',
            name: 'Kris | The One Who Purrs',
            data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' },
        };
        const miso = {
            avatar: 'miso.png',
            name: 'Miso',
            data: { name: 'Miso' },
        };
        const ctx = {
            characters: [miso, kris],
            this_chid: 0,
            characterMatchesName,
            getCompanionPortraitCharacter: null,
        };
        vm.runInNewContext(`${source.slice(start, end)}\nthis.getCompanionPortraitCharacter = getCompanionPortraitCharacter;`, ctx);
        expect(ctx.getCompanionPortraitCharacter({ name: 'Kris' })).toBe(kris);
        expect(ctx.getCompanionPortraitCharacter({ name: 'Kris | The One Who Purrs' })).toBe(kris);
        expect(ctx.getCompanionPortraitCharacter({ name: 'Miso' })).toBe(miso);
    });
});
