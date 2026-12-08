import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    addCastMember,
    castLinkCandidates,
    castMemberStatus,
    editCastValue,
    formatCastAliases,
    linkCastMember,
    moveCastMember,
    parseCastAliases,
    readCastDraft,
    removeCastMember,
    unlinkCastMember,
} from '../public/scripts/character-cast-editor.js';
import { CLASSIC_CAST_SAVE_DELAY, createClassicCastEditor } from '../public/scripts/character-cast-classic.js';
import { creatorPublicationCard } from '../public/scripts/creator/embedded-book.js';
import { createCreatorDraft, editCreatorDraft } from '../public/scripts/creator/model.js';

const KEY = 'neconyan_cast';

const solo = (avatar, name, nickname) => ({
    avatar,
    name,
    data: { name, ...(nickname ? { nickname } : {}), extensions: {} },
});

const castCard = (avatar, name, cast) => ({
    avatar,
    name,
    data: { name, extensions: cast ? { [KEY]: cast } : {} },
});

const library = () => [
    castCard('Duo.png', 'Kaveh & Alhaitham', { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }] }),
    solo('Kaveh.png', 'Kaveh'),
    solo('Alhaitham.png', 'Alhaitham', 'Haitham'),
    solo('Nahida.png', 'Lesser Lord Kusanali', 'Nahida'),
];

/** A stand-in for mountCastEditor that records the host the controller hands it. */
function fakeMount() {
    const calls = { host: null, render: 0, close: 0 };
    const mount = (root, host) => {
        calls.host = host;
        return { render: () => { calls.render += 1; }, close: () => { calls.close += 1; } };
    };
    return { calls, mount };
}

describe('cast draft helpers', () => {
    test('reads stored casts as editable rows and ignores newer versions', () => {
        expect(readCastDraft({ version: 1, members: [{ name: ' Kaveh ', avatar: 'Kaveh.png', aliases: ['K', ''] }, 'junk', { name: '' }] })).toEqual([
            { name: ' Kaveh ', avatar: 'Kaveh.png', aliases: ['K'] },
            { name: '', avatar: null, aliases: [] },
        ]);
        expect(readCastDraft({ version: 99, members: [{ name: 'Future' }] })).toEqual([]);
        expect(readCastDraft(null)).toEqual([]);
    });

    test('edits a copy, keeps blank rows while editing and drops the cast when nobody is left', () => {
        const stored = { version: 1, members: [{ name: 'Kaveh', avatar: null }] };
        const next = editCastValue(stored, members => addCastMember(members, ''));
        expect(next).toEqual({ version: 1, members: [{ name: 'Kaveh', avatar: null }, { name: '', avatar: null }] });
        expect(stored.members).toHaveLength(1);
        expect(editCastValue(next, members => members.splice(0))).toBeNull();
    });

    test('parses comma-separated aliases, without repeats and at most four', () => {
        expect(parseCastAliases(' Haitham, haitham ,, Scribe, Al, Hai, Extra')).toEqual(['Haitham', 'Scribe', 'Al', 'Hai']);
        expect(formatCastAliases(['Haitham', 'Scribe'])).toBe('Haitham, Scribe');
        expect(formatCastAliases(undefined)).toBe('');
    });

    test('adds up to eight members, moves, removes and unlinks them', () => {
        const members = [];
        for (let index = 0; index < 8; index++) expect(addCastMember(members, `Member ${index + 1}`)).toBe(true);
        expect(addCastMember(members, 'Ninth')).toBe(false);
        expect(members).toHaveLength(8);
        expect(moveCastMember(members, 1, -1)).toBe(true);
        expect(members.slice(0, 2).map(member => member.name)).toEqual(['Member 2', 'Member 1']);
        expect(moveCastMember(members, 0, -1)).toBe(false);
        expect(moveCastMember(members, 7, 1)).toBe(false);
        expect(removeCastMember(members, 0)).toBe(true);
        expect(members[0].name).toBe('Member 1');
        expect(removeCastMember(members, 20)).toBe(false);
        members[0].avatar = 'Member.png';
        expect(unlinkCastMember(members, 0)).toBe(true);
        expect(members[0].avatar).toBeNull();
    });

    test('linking fills a blank name from the solo card chat name and keeps a typed one', () => {
        const members = [{ name: '', avatar: null, aliases: [] }, { name: 'Al-Haitham', avatar: null, aliases: [] }];
        expect(linkCastMember(members, 0, solo('Alhaitham.png', 'Alhaitham', 'Haitham'))).toBe(true);
        expect(members[0]).toEqual({ name: 'Haitham', avatar: 'Alhaitham.png', aliases: [] });
        expect(linkCastMember(members, 1, solo('Alhaitham.png', 'Alhaitham'))).toBe(true);
        expect(members[1].name).toBe('Al-Haitham');
        expect(linkCastMember(members, 1, null)).toBe(false);
    });

    test('reports linked, missing, matched-by-name and unlinked members', () => {
        const cards = library();
        expect(castMemberStatus({ name: 'Kaveh', avatar: 'Kaveh.png' }, cards)).toEqual({ state: 'linked', card: cards[1] });
        expect(castMemberStatus({ name: 'Kaveh', avatar: 'Gone.png' }, cards)).toEqual({ state: 'missing', card: null });
        expect(castMemberStatus({ name: 'haitham', avatar: null }, cards)).toEqual({ state: 'matched', card: cards[2] });
        expect(castMemberStatus({ name: 'Tighnari', avatar: null }, cards)).toEqual({ state: 'none', card: null });
        expect(castMemberStatus({ name: '  ', avatar: null }, cards)).toEqual({ state: 'none', card: null });
    });

    test('link candidates leave out the card being edited and search display and chat names', () => {
        const cards = library();
        expect(castLinkCandidates(cards, 'Duo.png').map(card => card.avatar)).toEqual(['Alhaitham.png', 'Kaveh.png', 'Nahida.png']);
        expect(castLinkCandidates(cards, 'Duo.png', 'nahi').map(card => card.avatar)).toEqual(['Nahida.png']);
        expect(castLinkCandidates(cards, 'Duo.png', 'kaveh').map(card => card.avatar)).toEqual(['Kaveh.png']);
        expect(castLinkCandidates(cards, null, 'kaveh').map(card => card.avatar)).toEqual(['Kaveh.png', 'Duo.png']);
    });
});

describe('Classic Character Editor cast', () => {
    let characters;
    let createSave;
    let writeField;

    beforeEach(() => {
        jest.useFakeTimers();
        characters = library();
        createSave = { extensions: {} };
        writeField = jest.fn(async () => {});
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    let focusInside;

    function classic() {
        const { calls, mount } = fakeMount();
        focusInside = false;
        const editor = createClassicCastEditor({
            root: /** @type {any} */ ({ contains: () => focusInside }),
            getCharacters: () => characters,
            getCreateSave: () => createSave,
            getCardName: () => 'Kaveh & Alhaitham',
            thumbnail: avatar => `/thumb/${avatar}`,
            writeField,
            unsetValue: '__@@UNSET@@__',
            mount,
        });
        return { editor, calls };
    }

    test('shows the open card and hands its name and avatar to the editor', () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        expect(calls.render).toBe(1);
        expect(calls.host.scope).toBe('classic');
        expect(calls.host.read()).toEqual({
            value: { version: 1, members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }] },
            cardName: 'Kaveh & Alhaitham',
            selfAvatar: 'Duo.png',
        });
        expect(calls.host.thumbnail('Kaveh.png')).toBe('/thumb/Kaveh.png');
    });

    test('saves half a second after the last change, normalised for the card', async () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        expect(calls.host.change(members => addCastMember(members, 'Alhaitham'))).toBe(true);
        calls.host.change(members => { members[1].aliases = ['Haitham']; });
        calls.host.change(members => addCastMember(members, ''));
        jest.advanceTimersByTime(CLASSIC_CAST_SAVE_DELAY - 1);
        expect(writeField).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        await editor.flush();
        expect(writeField).toHaveBeenCalledTimes(1);
        expect(writeField).toHaveBeenCalledWith(0, KEY, {
            version: 1,
            members: [{ name: 'Kaveh', avatar: 'Kaveh.png' }, { name: 'Alhaitham', avatar: null, aliases: ['Haitham'] }],
        });
    });

    test('typing in a name or alias field goes through the same debounced save', async () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        const listeners = {};
        const input = {
            value: '',
            classList: { contains: () => false },
            addEventListener: (type, listener) => { listeners[type] = listener; },
        };
        calls.host.bindText(input, (members, value) => { members[0].aliases = parseCastAliases(value); });
        input.value = 'Kav, Architect';
        listeners.input();
        listeners.change();
        await editor.flush();
        expect(writeField).toHaveBeenCalledWith(0, KEY, {
            version: 1,
            members: [{ name: 'Kaveh', avatar: 'Kaveh.png', aliases: ['Kav', 'Architect'] }],
        });
    });

    test('switching cards writes the pending cast to the card it was made on', async () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        calls.host.change(members => addCastMember(members, 'Alhaitham'));
        // The library order changes before the save runs; the avatar still finds the right card.
        characters.unshift(solo('New.png', 'Newcomer'));
        editor.showCard(2);
        await editor.flush();
        expect(writeField).toHaveBeenCalledTimes(1);
        expect(writeField.mock.calls[0][0]).toBe(1);
        expect(writeField.mock.calls[0][2].members.map(member => member.name)).toEqual(['Kaveh', 'Alhaitham']);
        expect(calls.host.read()).toEqual({ value: null, cardName: 'Kaveh & Alhaitham', selfAvatar: 'Kaveh.png' });
        jest.advanceTimersByTime(CLASSIC_CAST_SAVE_DELAY * 2);
        expect(writeField).toHaveBeenCalledTimes(1);
    });

    test('removing everyone clears the field and a self link is never saved', async () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        calls.host.change(members => { members[0].avatar = 'Duo.png'; addCastMember(members, 'Alhaitham'); });
        await editor.flush();
        expect(writeField).toHaveBeenLastCalledWith(0, KEY, { version: 1, members: [{ name: 'Kaveh', avatar: null }, { name: 'Alhaitham', avatar: null }] });
        calls.host.change(members => members.splice(0));
        await editor.flush();
        expect(writeField).toHaveBeenLastCalledWith(0, KEY, '__@@UNSET@@__');
    });

    test('a new card keeps its cast in the create form extensions', () => {
        const { editor, calls } = classic();
        editor.showCreate();
        expect(calls.host.read().selfAvatar).toBeNull();
        calls.host.change(members => { addCastMember(members, 'Kaveh'); addCastMember(members, 'Alhaitham'); });
        expect(createSave.extensions[KEY]).toEqual({ version: 1, members: [{ name: 'Kaveh', avatar: null }, { name: 'Alhaitham', avatar: null }] });
        calls.host.change(members => members.splice(0));
        expect(createSave.extensions).not.toHaveProperty(KEY);
        jest.runAllTimers();
        expect(writeField).not.toHaveBeenCalled();
    });

    test('reselecting the open card keeps blank rows and leaves a focused row alone', async () => {
        const { editor, calls } = classic();
        editor.showCard(0);
        calls.host.change(members => addCastMember(members, ''));
        await editor.flush();
        // The saved copy has no blank row, as the server would store it.
        characters[0].data.extensions[KEY] = writeField.mock.calls[0][2];
        focusInside = true;
        const renders = calls.render;
        editor.showCard(0);
        expect(calls.render).toBe(renders);
        expect(calls.close).toBe(1);
        expect(calls.host.read().value.members.map(member => member.name)).toEqual(['Kaveh', '']);
        focusInside = false;
        editor.showCard(0);
        expect(calls.render).toBe(renders + 1);
        expect(calls.host.read().value.members).toHaveLength(2);
        // A cast changed somewhere else replaces the rows.
        characters[0].data.extensions[KEY] = { version: 1, members: [{ name: 'Tighnari', avatar: null }] };
        focusInside = true;
        editor.showCard(0);
        expect(calls.host.read().value.members.map(member => member.name)).toEqual(['Tighnari']);
    });

    test('nothing is edited before a card or the create form is shown', () => {
        const { calls } = classic();
        expect(calls.host.change(members => addCastMember(members, 'Kaveh'))).toBe(false);
    });
});

describe('Catelier cast', () => {
    let renderCreatorCast;
    let applyCreatorCastEdit;
    const commitTextInput = jest.fn();

    beforeAll(async () => {
        jest.unstable_mockModule('../public/script.js', () => ({
            characters: library(),
            getThumbnailUrl: (type, avatar) => `/thumbnail?type=${type}&file=${avatar}`,
        }));
        jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ translate: text => text }));
        jest.unstable_mockModule('../public/scripts/creator/fields.js', () => ({
            commitTextInput,
            element: (tag, className) => ({ tag, className, isConnected: true, querySelector: () => null }),
        }));
        ({ renderCreatorCast, applyCreatorCastEdit } = await import('../public/scripts/creator/cast.js'));
    });

    function workspace(card) {
        const session = { draft: createCreatorDraft({ id: 'duo', card, avatar: 'Duo.png' }) };
        const space = {
            session,
            refused: false,
            edit: jest.fn((operation) => {
                if (space.refused) return false;
                session.draft = editCreatorDraft(session.draft, operation);
                return true;
            }),
        };
        return space;
    }

    const duo = () => ({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Kaveh & Alhaitham', extensions: {} } });

    test('structural edits redraw the draft and read it at the time they run', () => {
        const space = workspace(duo());
        const main = { append: jest.fn() };
        let host;
        const root = renderCreatorCast(space, main, null, (node, given) => { host = given; return { render() {}, close() {} }; });
        expect(main.append).toHaveBeenCalledWith(root);
        expect(host.scope).toBe('catelier');
        expect(host.read()).toEqual({ value: null, cardName: 'Kaveh & Alhaitham', selfAvatar: 'Duo.png' });
        expect(host.change(members => { addCastMember(members, 'Kaveh'); addCastMember(members, ''); })).toBe(true);
        expect(space.edit).toHaveBeenLastCalledWith(expect.any(Function), true);
        expect(host.read().value).toEqual({ version: 1, members: [{ name: 'Kaveh', avatar: null }, { name: '', avatar: null }] });
        space.session.draft = editCreatorDraft(space.session.draft, next => { next.card.data.name = 'Kaveh + Tighnari'; });
        expect(host.read().cardName).toBe('Kaveh + Tighnari');
        expect(host.characters().map(card => card.avatar)).toContain('Kaveh.png');
        expect(host.thumbnail('Kaveh.png')).toBe('/thumbnail?type=avatar&file=Kaveh.png');
    });

    test('names and aliases commit through commitTextInput and report a refused edit', () => {
        const space = workspace(duo());
        let host;
        renderCreatorCast(space, { append() {} }, null, (node, given) => { host = given; return { render() {}, close() {} }; });
        host.change(members => addCastMember(members, ''));
        const input = { id: 'nn-cast-catelier-name-0' };
        commitTextInput.mockClear();
        host.bindText(input, (members, value) => { members[0].name = value; });
        expect(commitTextInput).toHaveBeenCalledWith(input, expect.any(Function));
        const commit = commitTextInput.mock.calls[0][1];
        expect(commit('Alhaitham')).toBe(true);
        expect(space.edit).toHaveBeenLastCalledWith(expect.any(Function));
        expect(space.session.draft.card.data.extensions[KEY].members[0].name).toBe('Alhaitham');
        space.refused = true;
        expect(commit('Haitham')).toBe(false);
        expect(space.session.draft.card.data.extensions[KEY].members[0].name).toBe('Alhaitham');
    });

    test('an empty cast leaves no key in the draft', () => {
        const draft = { card: { data: {} } };
        applyCreatorCastEdit(draft, members => addCastMember(members, 'Kaveh'));
        expect(draft.card.data.extensions[KEY]).toEqual({ version: 1, members: [{ name: 'Kaveh', avatar: null }] });
        applyCreatorCastEdit(draft, members => members.splice(0));
        expect(draft.card.data.extensions).toEqual({});
    });
});

describe('Catelier publication', () => {
    test('drops blank rows and self links, and keeps a cast from a newer version as it is', () => {
        const draft = createCreatorDraft({ id: 'duo', avatar: 'Duo.png', card: { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Kaveh & Alhaitham', extensions: {} } } });
        const edited = editCreatorDraft(draft, next => {
            next.card.data.extensions[KEY] = { version: 1, members: [{ name: 'Kaveh', avatar: 'Duo.png' }, { name: '', avatar: null }, { name: 'Alhaitham', avatar: 'Alhaitham.png', aliases: ['Haitham'] }] };
        });
        expect(creatorPublicationCard(edited).data.extensions[KEY]).toEqual({
            version: 1,
            members: [{ name: 'Kaveh', avatar: null }, { name: 'Alhaitham', avatar: 'Alhaitham.png', aliases: ['Haitham'] }],
        });
        const blank = editCreatorDraft(draft, next => { next.card.data.extensions[KEY] = { version: 1, members: [{ name: ' ', avatar: null }] }; });
        expect(creatorPublicationCard(blank).data.extensions).not.toHaveProperty(KEY);
        const future = { version: 2, members: [{ name: 'Future', avatar: null }], extra: true };
        const newer = editCreatorDraft(draft, next => { next.card.data.extensions[KEY] = future; });
        expect(creatorPublicationCard(newer).data.extensions[KEY]).toEqual(future);
    });
});
