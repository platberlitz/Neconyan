import { characters, chat_metadata, updateChatMetadata, saveMetadata, getThumbnailUrlForViewport, eventSource, event_types, is_send_press } from '../script.js';
import { groups, is_group_generating, selected_group, updateGroupSpeakerControls } from './group-chats.js';
import { readGroupScene } from './group-chat-visibility.js';
import { t, translate } from './i18n.js';
import { getGroupMemberRole } from './group-chat-roles.js';

let initialised = false;
let sceneExpanded = false;

export function currentGroupScene() {
    const group = groups.find(item => item.id === selected_group);
    return group ? { group, scene: readGroupScene(chat_metadata, group.members) } : null;
}

export async function changeGroupScene(patch) {
    const current = currentGroupScene();
    if (!current) return;
    // A reply in progress already chose who speaks and who hears it.
    if (is_send_press || is_group_generating) {
        toastr.info(t`Wait for the current reply to finish.`);
        renderGroupScene();
        return;
    }
    updateChatMetadata({ group_scene: readGroupScene({ group_scene: { ...current.scene, ...patch } }, current.group.members) });
    renderGroupScene();
    updateGroupSpeakerControls();
    // Sprites leave and return with the members who step away.
    document.dispatchEvent(new CustomEvent('neconyan:group-scene-changed'));
    await saveMetadata();
}

/**
 * Whispers to a member, or stops whispering to them, keeping the other whisper targets.
 * @param {string} avatar Member avatar id
 */
export function toggleGroupWhisper(avatar) {
    const current = currentGroupScene();
    if (!current || !avatar) return;
    const whisper = current.scene.whisper_to;
    return changeGroupScene({ whisper_to: whisper.includes(avatar) ? whisper.filter(item => item !== avatar) : [...whisper, avatar] });
}

/**
 * Marks a member away, or brings them back into the scene.
 * @param {string} avatar Member avatar id
 */
export function toggleGroupAway(avatar) {
    const current = currentGroupScene();
    if (!current || !avatar) return;
    const away = current.scene.away;
    // A whisper to someone who steps out stays set, so sending is refused rather than going public.
    return changeGroupScene({ away: away.includes(avatar) ? away.filter(item => item !== avatar) : [...away, avatar] });
}

function memberChip(avatar, character, pressed) {
    const button = $('<button type="button" class="menu_button group_scene_chip"></button>')
        .attr({ 'data-avatar': avatar, 'aria-pressed': String(pressed) });
    button.append($('<img alt="" loading="lazy" decoding="async">').attr('src', getThumbnailUrlForViewport('avatar', avatar)));
    button.append($('<span class="group_scene_member_name" data-i18n-ignore></span>').text(character.name));
    return button;
}

export function renderGroupScene() {
    const strip = document.getElementById('group_scene_strip');
    if (!strip) return;
    const current = currentGroupScene();
    const inUse = Boolean(current && (current.scene.location || current.scene.away.length || current.scene.whisper_to.length || current.scene.heard_from));
    if (!current) sceneExpanded = false;
    // The drawer opens from the stage line and stays out of the way otherwise.
    strip.classList.toggle('displayNone', !current || !sceneExpanded);
    $('#group_scene_panel').toggleClass('displayNone', !sceneExpanded);
    $('#group_scene_toggle').attr('aria-expanded', String(sceneExpanded));
    $('#group_scene_open').attr('aria-expanded', String(sceneExpanded)).toggleClass('has-scene', inUse);
    $('#group_scene_open .group_stage_chevron').toggleClass('fa-chevron-up', !sceneExpanded).toggleClass('fa-chevron-down', sceneExpanded);
    if (!current) return;
    const { group, scene } = current;
    const present = group.members.length - scene.away.length;
    const summary = scene.location || t`Scene`;
    $('#group_scene_summary').text(`${summary} · ${t`${present} of ${group.members.length} present`}`);
    $('#group_scene_location').val(scene.location);
    $('#group_scene_start').val(scene.heard_from || '');
    if (scene.heard_from) $('#group_scene_fine_tuning').prop('open', true);
    const muted = group.disabled_members || [];
    const whisper = $('#group_scene_whisper').empty().append($('<option value=""></option>').text(t`To everyone`));
    const whisperChips = $('#group_scene_whisper_chips').empty();
    whisperChips.append($('<button type="button" class="menu_button group_scene_chip" data-whisper-everyone></button>')
        .attr('aria-pressed', String(!scene.whisper_to.length)).append($('<span></span>').text(t`Everyone`)));
    for (const avatar of group.members) {
        const character = characters.find(item => item.avatar === avatar);
        const name = character?.name || avatar;
        const unavailable = scene.away.includes(avatar) || muted.includes(avatar);
        whisper.append($('<option data-i18n-ignore></option>').val(avatar).text(t`Whisper to ${name}`).prop('disabled', unavailable));
        const whispered = scene.whisper_to.includes(avatar);
        // A recipient who stepped out stays listed while whispered to, so the whisper can be cleared.
        if (character && (!unavailable || whispered)) whisperChips.append(memberChip(avatar, character, whispered).attr('title', t`Whisper to ${name}`).toggleClass('is-away', unavailable));
    }
    whisper.val(scene.whisper_to[0] || '');
    $('#group_scene_all_here').prop('disabled', !scene.away.length).attr('aria-pressed', String(!scene.away.length));
    const list = $('#group_scene_members').empty();
    for (const avatar of group.members) {
        const character = characters.find(item => item.avatar === avatar);
        if (!character) continue;
        const isPresent = !scene.away.includes(avatar);
        const button = memberChip(avatar, character, isPresent).addClass('group_scene_member').toggleClass('is-away', !isPresent)
            .attr('title', isPresent ? t`Mark away` : t`Bring into the scene`);
        if (getGroupMemberRole(group, character) === 'narrator') {
            button.append($('<small class="group_scene_member_tag"></small>').text(t`Narrator / GM`));
        }
        if (scene.sees_all.includes(avatar)) {
            button.append($('<small class="group_scene_member_tag"></small>').text(t`Sees everything`));
        }
        if (scene.with_group?.includes(avatar)) {
            button.append($('<small class="group_scene_member_tag"></small>').text(t`With the group`));
        }
        if (muted.includes(avatar)) {
            button.append($('<small class="group_scene_member_tag"></small>').text(translate('Muted', 'scoped.group.member_muted')));
        }
        if (!isPresent) {
            button.append($('<small class="group_scene_member_tag"></small>').text(t`Away`));
        }
        list.append(button);
    }
}

export function isGroupSceneExpanded() {
    return sceneExpanded;
}

export function toggleGroupScene(expanded = !sceneExpanded) {
    sceneExpanded = Boolean(expanded);
    renderGroupScene();
    document.dispatchEvent(new CustomEvent('neconyan:group-scene-toggled', { detail: { expanded: sceneExpanded } }));
}

export function initGroupSceneControls() {
    if (initialised) return;
    initialised = true;
    $('#group_scene_toggle').on('click', () => {
        toggleGroupScene(false);
        $('#group_scene_open').trigger('focus');
    });
    $('#group_speaker_controls').on('click', '#group_scene_open', () => toggleGroupScene());
    $('#group_scene_strip').on('keydown', event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        toggleGroupScene(false);
        $('#group_scene_open').trigger('focus');
    });
    $('#group_scene_location').on('change', function () { void changeGroupScene({ location: this.value }); });
    $('#group_scene_start').on('change', function () {
        const start = Math.max(0, Math.floor(Number(this.value) || 0));
        void changeGroupScene({ heard_from: start });
    });
    $('#group_scene_whisper').on('change', function () { void changeGroupScene({ whisper_to: this.value ? [this.value] : [] }); });
    $('#group_scene_whisper_chips').on('click', 'button', function () {
        if (this.hasAttribute('data-whisper-everyone')) {
            void changeGroupScene({ whisper_to: [] });
            return;
        }
        void toggleGroupWhisper(this.dataset.avatar);
    });
    $('#group_scene_all_here').on('click', () => { void changeGroupScene({ away: [] }); });
    $('#group_scene_members').on('click', '[data-avatar]', function () { void toggleGroupAway(this.dataset.avatar); });
    eventSource.on(event_types.CHAT_CHANGED, () => {
        sceneExpanded = false;
        renderGroupScene();
    });
    renderGroupScene();
}
