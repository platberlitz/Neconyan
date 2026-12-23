// Copying people out of another story. The other story is only read, never opened or written.
// Loaded the first time someone presses Copy from another story.

import { t } from '../../../../i18n.js';
import * as api from './api.js';
import { addPeople, readCast } from './cast.js';
import { normaliseCast, PRESENCE_OFF, sameName } from './cast-model.js';
import { button, h } from './dom.js';
import { listBlankCasts, openStory } from './standalone.js';
import { timelineSource } from './timelines.js';

/** Each chat has to be read to find its people, so only the newest ones are. */
const CHATS_READ = 200;

const count = (number) => (number === 1 ? t`1 person` : t`${number} people`);

async function chatCasts() {
    const context = api.ctx();
    const response = await fetch('/api/chats/recent', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ max: CHATS_READ, metadata: true }),
    });
    if (!response.ok) throw new Error(`The chats could not be read (${response.status}).`);
    const chats = await response.json();
    const openAvatar = context.groupId ? '' : context.characters?.[context.characterId]?.avatar;
    return (Array.isArray(chats) ? chats : []).flatMap((info) => {
        const { id, title } = timelineSource(info);
        const here = info.group ? String(info.group) === String(context.groupId ?? '') : info.avatar === openAvatar;
        if (here && !openStory() && String(id) === String(context.chatId)) return [];
        const owner = info.group
            ? context.groups?.find((group) => String(group.id) === String(info.group))?.name
            : context.characters?.find((character) => character?.avatar === info.avatar)?.name;
        return [{ title, owner: owner ?? '', people: normaliseCast(info.chat_metadata?.story_mode?.cast).people }];
    });
}

async function blankCasts() {
    const open = openStory();
    return (await listBlankCasts()).filter(({ id }) => id !== open?.id)
        .map(({ title, people }) => ({ title, owner: '', people: normaliseCast({ version: 1, people }).people }));
}

export async function drawCastCopy(host, { isCurrent, say, failure, onCopied }) {
    host.replaceChildren(h('p', 'sbstory-codex-note', 'Looking through your other stories...', { role: 'status' }));
    const answers = await Promise.allSettled([blankCasts(), chatCasts()]);
    if (!isCurrent()) return;
    const failed = answers.filter(({ status }) => status === 'rejected');
    for (const { reason } of failed) console.warn('[Story Mode] Some stories could not be listed', reason);
    if (failed.length === answers.length) throw failed[0].reason;
    const stories = answers.flatMap(({ value }) => value ?? []).filter(({ people }) => people.length);

    const drawStories = (back = null) => {
        const list = h('div', 'sbstory-cast-cards');
        const picks = stories.map((story) => {
            const pick = button('', { className: 'sbstory-cast-card sbstory-cast-story', onClick: () => drawPeople(story) });
            const words = h('span', 'sbstory-cast-story-words');
            words.append(
                h('span', 'sbstory-cast-story-title', story.title, { 'data-i18n-ignore': '' }),
                h('span', 'sbstory-cast-label', [story.owner, count(story.people.length)].filter(Boolean).join(' - '), { 'data-i18n-ignore': '' }),
            );
            pick.replaceChildren(words);
            pick.title = t`See the people in ${story.title}`;
            pick.setAttribute('aria-label', pick.title);
            return pick;
        });
        list.append(...picks);
        const notes = [];
        if (failed.length) notes.push(h('p', 'sbstory-codex-note', 'Some of your stories didn\'t load, so this list isn\'t whole.', { role: 'status' }));
        if (!stories.length) notes.push(h('p', 'sbstory-codex-note', 'None of your other stories has a cast yet.', { role: 'status' }));
        host.replaceChildren(...(stories.length ? [h('p', 'sbstory-codex-note', 'Pick the story to copy from.')] : []), ...notes, list);
        (picks[stories.indexOf(back)] ?? picks[0])?.focus();
    };

    const drawPeople = (story) => {
        const cast = readCast();
        const rows = story.people.map((person) => {
            const known = cast.people.some((item) => sameName(item, person.name));
            const tick = h('input', 'sbstory-cast-draft-tick', '', { type: 'checkbox' });
            tick.checked = !known;
            tick.disabled = known;
            const words = h('span', 'sbstory-cast-draft-text');
            words.append(h('strong', 'sbstory-codex-row-title', person.name, { 'data-i18n-ignore': '' }));
            if (person.role) words.append(' ', h('span', 'sbstory-cast-role', person.role, { 'data-i18n-ignore': '' }));
            const label = known ? 'Already in this cast' : person.presence === PRESENCE_OFF ? 'Off' : '';
            if (label) words.append(' ', h('span', 'sbstory-cast-label', label));
            const row = h('label', 'sbstory-cast-draft');
            row.append(tick, words);
            return { person, tick, row };
        });
        const ticked = () => rows.filter(({ tick }) => tick.checked).map(({ person }) => person);
        const copyButton = button('', { variant: 'primary', className: 'sbstory-cast-copy-people', onClick: () => copyPeople() });
        const back = button('Back to the stories', { className: 'sbstory-cast-copy-back', onClick: () => drawStories(story) });
        const refresh = () => {
            const number = ticked().length;
            const words = number ? t`Copy ${count(number)}` : t`Copy`;
            copyButton.querySelector('.sbstory-chip-label').textContent = words;
            copyButton.title = words;
            copyButton.setAttribute('aria-label', words);
            copyButton.disabled = !number;
        };
        const copyPeople = async () => {
            const people = ticked();
            const controls = [copyButton, back, ...rows.map(({ tick }) => tick)];
            const wasDisabled = controls.map((control) => control.disabled);
            for (const control of controls) control.disabled = true;
            try {
                await addPeople(people);
                if (isCurrent()) onCopied(t`Copied ${count(people.length)} from ${story.title}.`);
            } catch (error) {
                if (!isCurrent()) return;
                controls.forEach((control, index) => { control.disabled = wasDisabled[index]; });
                say(failure(error));
                copyButton.focus();
            }
        };
        for (const { tick } of rows) tick.addEventListener('change', refresh);
        refresh();
        const heading = h('h5', 'sbstory-cast-copy-title', story.title, { tabindex: '-1', 'data-i18n-ignore': '' });
        const foot = h('div', 'sbstory-cast-tools');
        foot.append(copyButton, back);
        const note = rows.every(({ tick }) => tick.disabled)
            ? 'Everyone in that story is already in this cast.'
            : 'These are copies, private notes included. The other story isn\'t changed.';
        host.replaceChildren(heading, h('p', 'sbstory-codex-note', note), ...rows.map(({ row }) => row), foot);
        heading.focus();
    };

    drawStories();
}
