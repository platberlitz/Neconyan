import { getCurrentLocale, t, translate } from './i18n.js';
import { formatLocaleNumber, formatLocaleSlots } from './localization-format.js';

const CARD_ID = 'group_member_card';
const PHONE_QUERY = '(max-width: 768px)';

let actions = null;
let openAvatar = '';
let anchorElement = null;

/** Ordinal for the queue line: 1st, 2nd, 3rd, 4th. */
export function speakingOrdinal(position) {
    const n = Math.max(1, Number(position) || 1);
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
}

/** The place in the queue as it stands in a caption: '2nd' in English, a plain number in every other language. */
export function speakingPlace(position) {
    const locale = getCurrentLocale();
    return /^en\b/i.test(locale) ? speakingOrdinal(position) : formatLocaleNumber(position, locale);
}

/** Joins names as 'A', 'A and B' or 'A, B and C'. */
function joinNames(names) {
    if (names.length < 2) return names[0] || '';
    return formatLocaleSlots(translate('${0} and ${1}', 'scoped.dialogue_colors.name_pair'), names.slice(0, -1).join(', '), names.at(-1));
}

/**
 * Text shown on the member card for one member.
 * @param {{ name: string, muted?: boolean, away?: boolean, narrator?: boolean, queuePosition?: number, queueNames?: string[], chattiness?: number|null, whispered?: boolean }} model
 */
export function describeGroupMemberCard(model) {
    const parts = [model.away ? t`Away` : translate('Here', 'scoped.group.here')];
    if (model.muted) parts.push(translate('Muted', 'scoped.group.member_muted'));
    if (model.narrator) parts.push(t`Narrator / GM`);
    if (model.queuePosition) parts.push(formatLocaleSlots(translate('speaks ${0}', 'scoped.group.speaks_position'), speakingPlace(model.queuePosition)));
    if (Number.isFinite(model.chattiness)) parts.push(t`Chattiness ${Math.round(model.chattiness)}%`);
    let hint = '';
    if (model.muted) hint = t`Muted: unmute to let them speak.`;
    else if (model.away) hint = t`Away: bring them back to let them speak.`;
    else if (model.queuePosition && (model.queueNames?.length || 0) > 1) hint = t`Speak now runs your queue in order: ${joinNames(model.queueNames)}.`;
    return { status: parts.join(' · '), hint, blocked: Boolean(model.muted || model.away) };
}

function cardButton(id, icon, label, classes = '') {
    const button = $('<button type="button" class="menu_button menu_button_icon group_member_card_button"></button>').addClass(classes);
    if (id) button.attr('id', id);
    return button.append($('<i aria-hidden="true"></i>').addClass(`fa-solid ${icon}`), $('<span></span>').text(label));
}

function buildCard() {
    const card = $(`<div id="${CARD_ID}" class="group_member_card" role="dialog" aria-modal="false" aria-labelledby="group_member_card_name"></div>`);
    const head = $('<div class="group_member_card_head"></div>').append(
        $('<img class="group_member_card_avatar" alt="" decoding="async">'),
        $('<div class="group_member_card_title"></div>').append(
            $('<div id="group_member_card_name" role="heading" aria-level="2" data-i18n-ignore></div>'),
            $('<small class="group_member_card_status" data-i18n-ignore></small>'),
        ),
        $('<button type="button" class="menu_button group_member_card_close" data-card-action="close"></button>')
            .attr({ title: t`Close`, 'aria-label': t`Close` })
            .append('<i class="fa-solid fa-xmark" aria-hidden="true"></i>'),
    );
    const primary = $('<div class="group_member_card_row group_member_card_pair"></div>').append(
        cardButton('group_speaker_now', 'fa-comment-dots', t`Speak now`, 'menu_button_primary').attr('data-card-action', 'speak'),
        cardButton('group_member_card_next', 'fa-check', t`Speaks next`).attr('data-card-action', 'next'),
    );
    const hint = $('<small class="group_member_card_hint displayNone" aria-live="polite" data-i18n-ignore></small>');
    const tools = $('<div class="group_member_card_row group_member_card_tools"></div>').append(
        cardButton('', 'fa-user-secret', translate('Whisper', 'scoped.group.whisper_to_member')).attr('data-card-action', 'whisper'),
        cardButton('', 'fa-moon', t`Away`).attr('data-card-action', 'away'),
        cardButton('', 'fa-volume-xmark', translate('Mute', 'scoped.group.mute_member')).attr('data-card-action', 'mute'),
        cardButton('', 'fa-ellipsis', t`More`).attr('data-card-action', 'more'),
    );
    return card.append(head, primary, hint, tools);
}

function isPhone() {
    return Boolean(window.matchMedia?.(PHONE_QUERY).matches);
}

function placeCard(card) {
    const bar = document.getElementById('group_speaker_controls');
    if (!bar) return;
    if (isPhone()) {
        card.removeClass('is-popover').css('--group-member-card-left', '');
        if (card[0].nextElementSibling !== bar) card.insertBefore(bar);
        return;
    }
    card.addClass('is-popover');
    if (card[0].parentElement !== bar) bar.prepend(card[0]);
    const width = card[0].offsetWidth || 408;
    const barWidth = bar.clientWidth;
    const anchor = anchorElement?.isConnected ? anchorElement : null;
    const centre = anchor ? anchor.offsetLeft + (anchor.offsetWidth / 2) : width / 2;
    const left = Math.max(0, Math.min(barWidth - width, Math.round(centre - (width / 2))));
    card[0].style.setProperty('--group-member-card-left', `${left}px`);
}

function renderCard() {
    const card = $(`#${CARD_ID}`);
    if (!card.length || !openAvatar || !actions) return;
    const model = actions.getModel(openAvatar);
    if (!model) {
        closeGroupMemberCard({ restoreFocus: false });
        return;
    }
    const text = describeGroupMemberCard(model);
    card.attr('data-avatar', openAvatar);
    card.find('.group_member_card_avatar').attr('src', model.thumb || '');
    card.find('#group_member_card_name').text(model.name);
    card.find('.group_member_card_status').text(text.status);
    card.find('.group_member_card_hint').text(text.hint).toggleClass('displayNone', !text.hint);
    card.find('[data-card-action="speak"]').prop('disabled', text.blocked).attr('title', t`${model.name} speaks now`);
    card.find('[data-card-action="next"]').prop('disabled', text.blocked).attr('aria-pressed', String(Boolean(model.queuePosition)))
        .find('i').toggleClass('displayNone', !model.queuePosition);
    card.find('[data-card-action="whisper"]').prop('disabled', text.blocked).attr('aria-pressed', String(Boolean(model.whispered)));
    card.find('[data-card-action="away"]').attr('aria-pressed', String(Boolean(model.away)))
        .find('span').text(model.away ? t`Bring back` : t`Away`);
    card.find('[data-card-action="mute"]').attr('aria-pressed', String(Boolean(model.muted)))
        .find('span').text(model.muted ? translate('Muted', 'scoped.group.member_muted') : translate('Mute', 'scoped.group.mute_member'));
    placeCard(card);
}

export function getOpenGroupMemberCardAvatar() {
    return openAvatar;
}

export function openGroupMemberCard(avatar, anchor = null) {
    if (!actions || !avatar) return;
    openAvatar = avatar;
    anchorElement = anchor;
    let card = $(`#${CARD_ID}`);
    if (!card.length) card = buildCard();
    placeCard(card);
    renderCard();
    actions.onChange?.(openAvatar);
}

export function closeGroupMemberCard({ restoreFocus = false } = {}) {
    const avatar = openAvatar;
    if (!avatar && !$(`#${CARD_ID}`).length) return;
    openAvatar = '';
    const anchor = anchorElement;
    anchorElement = null;
    $(`#${CARD_ID}`).remove();
    actions?.onChange?.('');
    if (restoreFocus && anchor?.isConnected) anchor.focus();
}

/** Redraws the open card after the group, queue or scene changed. */
export function refreshGroupMemberCard() {
    if (openAvatar) renderCard();
}

/**
 * @param {{ getModel: (avatar: string) => object|null, speakNow: Function, toggleNext: Function, whisper: Function, away: Function, mute: Function, more: Function, onChange?: Function }} handlers
 */
export function initGroupMemberCard(handlers) {
    if (actions) return;
    actions = handlers;
    $(document).on('click', `#${CARD_ID} [data-card-action]`, async function (event) {
        event.preventDefault();
        const avatar = openAvatar;
        const action = this.dataset.cardAction;
        if (!avatar || this.disabled) return;
        if (action === 'close') {
            closeGroupMemberCard({ restoreFocus: true });
            return;
        }
        if (action === 'speak' || action === 'more') closeGroupMemberCard();
        await actions[action === 'speak' ? 'speakNow' : action === 'next' ? 'toggleNext' : action]?.(avatar);
        refreshGroupMemberCard();
    });
    $(document).on('keydown', `#${CARD_ID}`, event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeGroupMemberCard({ restoreFocus: true });
    });
    $(document).on('input', '#send_textarea', () => closeGroupMemberCard());
    $(document).on('pointerdown', '#chat', () => closeGroupMemberCard());
    window.matchMedia?.(PHONE_QUERY).addEventListener?.('change', () => refreshGroupMemberCard());
}
