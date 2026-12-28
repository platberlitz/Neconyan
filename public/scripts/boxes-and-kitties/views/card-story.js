// 'Make from a character': one card from the player's library becomes an ordinary build. The page
// shows the choices and what is left out; the card itself is only read on the server.

import { createBuilderApi } from '../builder/api-builder.js';
import { button, h, heading, icon, sectionTitle } from '../ui.js';

const PAGE = 48;
const NO_OPENING = 'none';
const KAMIGE_ROOM = 2;
/** What the server takes in one go, the first character included. */
const MOST = 40;

const ROOM_WORDS = 'A kamige has room for two invited characters, or one when your Game Master is somebody to bond with.';

const note = text => h('p', { class: 'bk-quiet bk-bld-note', text });
const named = text => h('span', { 'data-i18n-ignore': '', text });

/** One radio button or switch in a row as tall as a finger. */
function choiceRow({ type = 'checkbox', name, value, checked, disabled, onchange }, words) {
    return h('label', { class: 'bk-accept' }, [
        h('input', { type, name, value, checked, disabled, class: 'bk-accept-box', onchange }),
        h('span', { class: 'bk-card-story-words' }, words),
    ]);
}

/**
 * @param {object} options
 * @param {object} options.api the mode's request helper
 * @param {'campaign'|'kamige'} options.kind what the card is made into
 * @param {string|null} options.card the card's file name when the player has already chosen it in the library
 * @param {string} options.language the language stories are written in, in words
 * @param {(id: string) => Promise<void>} options.onMade opens the build that was made
 * @param {() => void} options.onClose
 */
export function createCardStory({ api, kind = 'campaign', card = null, language = '', signal, onMade, onClose }) {
    const kamige = kind === 'kamige';
    const routes = createBuilderApi(api);
    let sheet = null;
    /** What the sheet on screen was read with, and what the player has asked for since. */
    let choice = null;
    let wanted = null;
    let asked = 0;
    let listed = 0;
    let cursor = null;
    let timer = 0;
    let making = false;
    let made = null;
    /** Who else comes along, as { avatar, name }, and whether the list on screen is there to add somebody. */
    let others = [];
    let adding = false;
    const room = kamige ? KAMIGE_ROOM : MOST;

    const title = heading('Make from a character', 2, 'bk-heading bk-bld-title');
    title.tabIndex = -1;
    const pickStatus = h('p', { class: 'bk-quiet bk-bld-note', role: 'status' });
    const barStatus = h('p', { class: 'bk-bld-bar-note', role: 'status' });
    const search = h('input', {
        type: 'search',
        class: 'text_pole bk-input bk-cast-picker-search',
        placeholder: 'Find a character',
        'aria-label': 'Find a character',
        autocomplete: 'off',
        oninput: () => {
            clearTimeout(timer);
            timer = setTimeout(() => void load(), 200);
        },
    });
    const list = h('div', { class: 'bk-cast-picker-list', role: 'list' });
    const more = button('Show more', { className: 'bk-cast-picker-more', hidden: true, onclick: () => void load(cursor) });
    const wholeGroup = h('select', { class: 'text_pole bk-input', 'aria-label': 'Bring a whole group', hidden: true, onchange: () => bringGroup() });
    const picker = h('div', { class: 'bk-bld-section' }, [wholeGroup, search, pickStatus, list, more]);
    const along = h('div', { class: 'bk-card-story-along' });
    const choices = h('div', { class: 'bk-card-story-side' });
    const brings = h('div', { class: 'bk-card-story-side bk-card-story-brings' });
    const page = h('div', { class: 'bk-bld-split', hidden: true }, [choices, brings]);
    const makeButton = button('Make the build', { variant: 'primary', className: 'bk-card-story-make', onclick: () => void make() });
    const bar = h('div', { class: 'bk-bld-bar', hidden: true }, [barStatus, h('div', { class: 'bk-bld-bar-buttons' }, [makeButton])]);
    const back = button('Back', { iconName: 'fa-arrow-left', className: 'bk-back bk-bld-back', onclick: () => goBack() });

    const element = h('section', { class: 'bk-bld bk-card-story', 'aria-label': 'Make from a character' }, [
        h('header', { class: 'bk-bld-head' }, [
            back,
            h('div', { class: 'bk-bld-titles' }, [h('p', { class: 'bk-bld-kicker', text: kamige ? 'Kamige™ Maker' : 'Campaign Builder' }), title]),
        ]),
        picker, page, bar,
    ]);

    const say = text => { (page.hidden ? pickStatus : barStatus).textContent = text; };
    const failed = (error, fallback) => say(error?.message || fallback);

    function picture(avatar) {
        const fallback = h('span', { class: 'bk-cast-picker-avatar-fallback', 'aria-hidden': 'true' }, [icon('fa-user')]);
        const image = h('img', { class: 'bk-cast-picker-avatar', src: api.avatarThumbnailUrl(avatar), alt: '', loading: 'lazy' });
        image.addEventListener('error', () => {
            image.remove();
            fallback.classList.add('is-shown');
        });
        return h('span', { class: 'bk-cast-picker-avatar-wrap' }, [image, fallback]);
    }

    async function load(from = null) {
        const turn = ++listed;
        if (!from) say('Looking for your characters…');
        more.disabled = true;
        try {
            const answer = await api.castLibrary({ q: search.value.trim() || undefined, cursor: from || undefined, limit: PAGE });
            if (turn !== listed || signal?.aborted) return;
            const rows = answer.items.map(item => h('div', { class: 'bk-cast-picker-row', role: 'listitem' }, [
                h('button', { type: 'button', class: 'bk-cast-picker-option', onclick: () => (adding ? add([item]) : void open(item.avatar)) }, [
                    picture(item.avatar),
                    h('span', { class: 'bk-cast-picker-copy' }, [h('span', { class: 'bk-cast-picker-name', 'data-i18n-ignore': '', text: item.name })]),
                ]),
            ]));
            if (from) list.append(...rows);
            else list.replaceChildren(...rows);
            cursor = answer.next || null;
            more.hidden = !cursor;
            say(list.children.length ? '' : search.value.trim() ? 'No character has that name.' : 'There are no characters in your library yet.');
        } catch (error) {
            if (turn === listed) failed(error, 'Your characters could not be listed.');
        } finally {
            if (turn === listed) more.disabled = false;
        }
    }

    function goBack() {
        if (adding) showSheet();
        else if (sheet && sheet.card !== card) showPicker();
        else onClose();
    }

    /** The list of characters: to choose the first one, or to add one more to the sheet. */
    function showPicker(another = false) {
        asked++;
        adding = another;
        if (!another) sheet = made = null;
        title.textContent = another ? 'Who else comes along' : 'Make from a character';
        page.hidden = bar.hidden = true;
        picker.hidden = false;
        say('');
        const groups = another ? library().groups.filter(group => members(group).length) : [];
        wholeGroup.hidden = !groups.length;
        wholeGroup.replaceChildren(h('option', { value: '', text: 'Bring a whole group' }), ...groups.map(group => h('option', { value: String(group.id), 'data-i18n-ignore': '', text: group.name })));
        if (!list.children.length) void load();
        title.focus({ preventScroll: true });
    }

    function showSheet() {
        adding = false;
        title.textContent = 'Make from a character';
        say('');
        picker.hidden = true;
        page.hidden = bar.hidden = false;
        draw();
        element.scrollIntoView?.({ block: 'start' });
        title.focus({ preventScroll: true });
    }

    /** The player's groups and characters, as the rest of the app holds them. */
    function library() {
        const { groups = [], characters = [] } = globalThis.SillyTavern?.getContext?.() ?? {};
        return { groups, characters };
    }

    /** Who a group would add: the members the library still has, without anybody chosen already. */
    function members(group) {
        const { characters } = library();
        return (group.members ?? [])
            .filter(avatar => avatar !== sheet.card && !others.some(other => other.avatar === avatar))
            .map(avatar => characters.find(item => item?.avatar === avatar)).filter(Boolean);
    }

    function bringGroup() {
        const group = library().groups.find(item => String(item.id) === wholeGroup.value);
        wholeGroup.value = '';
        if (group) add(members(group));
    }

    function add(items) {
        const next = items.filter(item => item.avatar !== sheet.card && !others.some(other => other.avatar === item.avatar));
        if (!next.length) return void say('That character is coming along already.');
        if (1 + others.length + next.length > room) return void say(kamige ? ROOM_WORDS : 'That is more characters than a story can start with.');
        others = [...others, ...next.map(({ avatar, name }) => ({ avatar, name }))];
        showSheet();
    }

    async function leave(avatar) {
        others = others.filter(other => other.avatar !== avatar);
        draw();
        along.querySelector('.bk-card-story-add')?.focus({ preventScroll: true });
        // An opening written for several characters goes with the last of the others.
        if (others.length || !wanted.opening.startsWith('group-')) return;
        await change({ opening: sheet.openings[0]?.id ?? NO_OPENING });
        draw();
    }

    const read = ({ opening, embedded, books }, avatar) => routes.cardSource(avatar, { opening, embedded, books });

    async function open(avatar) {
        const turn = ++asked;
        const first = { avatar, role: 'character', bond: false, embedded: true, books: null };
        say('Reading the card…');
        try {
            const answer = await read(first, avatar);
            if (turn !== asked || signal?.aborted) return;
            sheet = answer;
            choice = wanted = { ...first, role: sheet.roles[0], opening: sheet.opening };
        } catch (error) {
            if (turn !== asked) return;
            // Refused from the library: the list comes up, with the reason above it.
            if (!list.children.length) await load();
            if (turn === asked) failed(error, 'That character card could not be read.');
            return;
        }
        others = [];
        showSheet();
    }

    /** A choice that changes which lore fits is read again; the switch goes back when that fails. */
    async function change(patch) {
        const turn = ++asked;
        wanted = { ...wanted, ...patch };
        makeButton.disabled = true;
        try {
            const answer = await read(wanted, wanted.avatar);
            if (turn !== asked) return;
            sheet = answer;
            choice = wanted;
            say('');
            drawBrings();
        } catch (error) {
            if (turn !== asked) return;
            wanted = choice;
            draw();
            failed(error, 'That could not be changed.');
        }
        makeButton.disabled = false;
    }

    function group(label, rows, role = 'group') {
        return h('div', { class: 'bk-bld-section', role, 'aria-label': label }, [sectionTitle(label), ...rows]);
    }

    function draw() {
        const opening = (value, words) => choiceRow({ type: 'radio', name: 'bk-card-opening', value, checked: choice.opening === value, onchange: () => void change({ opening: value }) }, words);
        const part = (value, label, role, bond = false) => choiceRow({
            type: 'radio', name: 'bk-card-role', value, checked: choice.role === role && choice.bond === bond,
            onchange: () => {
                choice = { ...choice, role, bond };
                wanted = { ...wanted, role, bond };
                drawBrings();
            },
        }, [h('span', { text: label })]);
        const used = () => wanted.books ?? sheet.books.map(book => book.name);
        const count = entries => h('span', { class: 'bk-quiet', text: entries === 1 ? '1 entry' : `${entries} entries` });
        const books = [
            sheet.embedded ? choiceRow({ checked: choice.embedded, value: 'embedded', onchange: event => void change({ embedded: event.target.checked }) }, [h('span', { text: 'Inside the card' }), count(sheet.embedded.entries)]) : null,
            ...sheet.books.map(book => choiceRow({
                checked: book.used, value: book.name,
                onchange: event => void change({ books: event.target.checked ? [...used(), book.name] : used().filter(name => name !== book.name) }),
            }, [named(book.name), count(book.entries)])),
        ].filter(Boolean);
        const has = role => sheet.roles.includes(role);
        choices.replaceChildren(
            h('div', { class: 'bk-card-story-who' }, [
                picture(sheet.card),
                h('div', { class: 'bk-card-story-words' }, [
                    h('strong', { 'data-i18n-ignore': '', text: sheet.name }),
                    sheet.nickname ? h('span', { class: 'bk-quiet', 'data-i18n-ignore': '', text: sheet.nickname }) : null,
                ].filter(Boolean)),
            ]),
            group('Opening', [
                ...[...sheet.openings, ...(others.length ? sheet.groupOpenings : [])].map(item => opening(item.id, [named(item.words)])),
                opening(NO_OPENING, [h('span', { text: 'No fixed opening' })]),
            ], 'radiogroup'),
            group('Lorebooks', books.length ? books : [note('This card has no lorebook.')]),
            group('The character is', [
                has('character') ? part('beside', 'A main character beside you', 'character') : null,
                has('character') && kamige && sheet.bondable ? part('bond', 'Someone to bond with', 'character', true) : null,
                has('world') ? part('world', 'The world only', 'world') : null,
            ].filter(Boolean), 'radiogroup'),
            along,
        );
        drawAlong();
        drawBrings();
    }

    function drawAlong() {
        along.replaceChildren(group('Who else comes along', [
            ...others.map(({ avatar, name }) => h('div', { class: 'bk-card-story-other' }, [
                picture(avatar),
                h('span', { class: 'bk-card-story-words', 'data-i18n-ignore': '', text: name }),
                button('Take out', { className: 'bk-card-story-out', onclick: () => void leave(avatar) }),
            ])),
            // The room in a kamige is said once it is full, the camp once a campaign has more than can fight.
            kamige && 1 + others.length >= room ? note(ROOM_WORDS) : null,
            !kamige && 1 + others.length > 3 ? note('In battle, 3 fight alongside you while the rest wait at camp.') : null,
            1 + others.length < room ? button('Add a character', { iconName: 'fa-user-plus', className: 'bk-card-story-add', onclick: () => showPicker(true) }) : null,
        ].filter(Boolean)));
    }

    /** Where the lore goes once the story is being played, which depends on who is invited. */
    function loreInPlay() {
        if (!sheet.lore.entries && !sheet.embedded) return null;
        if (choice.role === 'world') return sheet.embedded && choice.embedded ? 'The lorebook inside the card is only read while the story is written, because the character does not come along.' : null;
        if (sheet.embedded && !choice.embedded) return 'The lorebook inside the card is left out while writing. It still travels with the character in play.';
        return 'All of the lore still travels in play.';
    }

    function drawBrings() {
        // The world of a story brings nobody along.
        along.hidden = choice.role === 'world';
        const lines = [
            sheet.genre ? h('p', { class: 'bk-bld-note' }, [h('span', { text: 'First genre:' }), ' ', h('span', { text: sheet.genre.label })]) : null,
            sheet.cast.length > 1 ? note('Several people share this card. They come along together, as one character.') : null,
            sheet.lore.notice ? note(sheet.lore.notice) : null,
            loreInPlay() ? note(loreInPlay()) : null,
            language ? h('p', { class: 'bk-quiet bk-bld-note' }, [h('span', { text: 'Your stories are written in:' }), ' ', h('span', { text: language })]) : null,
            ...sheet.notices.map(note),
            note('No model is asked yet. You can change everything in the next step.'),
        ];
        brings.replaceChildren(...[
            group('What the card brings', lines.filter(Boolean)),
            sheet.notUsed.length ? group('Not used', [
                h('ul', { class: 'bk-card-story-unused' }, sheet.notUsed.map(item => h('li', { text: item.label }))),
                note('These steer a chat or speak to whoever downloads the card, so the story leaves them out.'),
            ]) : null,
        ].filter(Boolean));
    }

    async function make() {
        if (making) return;
        making = true;
        makeButton.disabled = true;
        // Held still, so that the build is the one on screen.
        choices.inert = true;
        say('Making the build…');
        try {
            made ??= (await routes.fromCard({
                card: sheet.card,
                kind,
                opening: choice.opening,
                role: choice.role,
                embedded: choice.embedded,
                ...(sheet.books.length ? { books: sheet.books.filter(book => book.used).map(book => book.name) } : {}),
                ...(choice.bond ? { bond: true } : {}),
                ...(others.length ? { others: others.map(other => other.avatar) } : {}),
            })).build.id;
            await onMade(made);
        } catch (error) {
            failed(error, 'The build could not be made.');
            // One that was made and did not open is opened by the next press, not made twice.
            choices.inert = Boolean(made);
        } finally {
            making = false;
            makeButton.disabled = false;
        }
    }

    if (card) void open(card);
    else void load();
    return element;
}
