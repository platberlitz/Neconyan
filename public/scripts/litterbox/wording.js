import { getCurrentLocale, t, translate } from '../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';

const counted = (family, count, ...others) => formatInterfaceCount(family, count, { translate, getCurrentLocale }, ...others);
const DAY = 24 * 60 * 60 * 1000;

/** The filter buttons, in order. Kinds that read as one thing to the user share a button. */
export const LITTERBOX_FILTERS = Object.freeze([
    ['characters', 'Characters', ['character']],
    ['chats', 'Chats', ['chat', 'group-chat']],
    ['stories', 'Stories', ['story']],
    ['groups', 'Groups', ['group']],
    ['lorebooks', 'Lorebooks', ['lorebook']],
    ['presets', 'Presets', ['preset']],
    ['personas', 'Personas', ['persona']],
    ['backgrounds', 'Backgrounds', ['background']],
    ['conversations', 'Conversations', ['conversation-dm', 'conversation-group']],
    ['agents', 'Agents', ['agent']],
    ['kits', 'Starter kits', ['agent-group']],
]);

const ICONS = Object.freeze({
    character: 'fa-address-card', chat: 'fa-comment', 'group-chat': 'fa-comments', story: 'fa-feather-pointed', group: 'fa-users', lorebook: 'fa-book-atlas', preset: 'fa-sliders',
    persona: 'fa-face-smile', background: 'fa-panorama', 'conversation-dm': 'fa-message', 'conversation-group': 'fa-message', agent: 'fa-robot',
    'agent-group': 'fa-box-open', unreadable: 'fa-triangle-exclamation',
});
export const kindIcon = kind => ICONS[kind] ?? 'fa-file';

export function kindName(kind) {
    switch (kind) {
        case 'character': return t`Character`;
        case 'chat': return t`Chat`;
        case 'group-chat': return t`Group chat`;
        case 'story': return t`Blank story`;
        case 'group': return t`Group`;
        case 'lorebook': return t`Lorebook`;
        case 'preset': return t`Preset`;
        case 'persona': return t`Persona`;
        case 'background': return t`Background`;
        case 'conversation-dm': return t`Conversation`;
        case 'conversation-group': return t`Group Conversation`;
        case 'agent': return t`Agent`;
        case 'agent-group': return t`Starter kit`;
        default: return t`Unreadable item`;
    }
}

/** The item at the start of a sentence. A DM is named as one, so 'Alice moved' is never said of Alice's messages. */
export function itemName({ kind, label }) {
    if (!label) return kindName(kind);
    if (kind === 'conversation-dm') return formatLocaleSlots(translate('Your DM with ${0}', 'scoped.litterbox.your_dm'), label);
    if (kind === 'conversation-group') return formatLocaleSlots(translate('The group DM \'${0}\'', 'scoped.litterbox.group_dm'), label);
    return label;
}

export function formatSize(bytes) {
    const size = Math.max(0, Number(bytes) || 0);
    if (size < 1000) return `${size} B`;
    if (size < 999_500) return `${Math.round(size / 1000)} KB`;
    if (size < 999_950_000) return `${(size / 1e6).toFixed(1)} MB`;
    return `${(size / 1e9).toFixed(1)} GB`;
}

export const timerName = days => days === null ? translate('Never', 'scoped.litterbox.never') : counted('litterbox_days', days);

function deletedAgo(deletedAt, now) {
    const days = Math.floor((now - deletedAt) / DAY);
    if (days < 1) return t`deleted today`;
    return days === 1 ? t`deleted yesterday` : counted('litterbox_deleted_ago', days);
}

/** Counts to the end of the timer, not to the end of the last day's notice, so an item never goes sooner than this says. */
function timeLeft(row, now) {
    if (row.leavesAt === null || row.leavesAt === undefined) return '';
    if (row.dueSince !== null) return t`deleted for good tomorrow`;
    const days = Math.max(1, Math.ceil((row.leavesAt - DAY - now) / DAY));
    return counted('litterbox_days_left', days);
}

/** 'Character · 14 chats · 3.2 MB · deleted 2 days ago · 28 days left' */
export function rowDetails(row, now = Date.now()) {
    const { chats = 0, messages = 0 } = row.counts ?? {};
    return [
        kindName(row.kind),
        ['character', 'group'].includes(row.kind) && chats ? counted('litterbox_chats', chats) : '',
        messages ? counted('litterbox_messages', messages) : '',
        formatSize(row.bytes),
        row.deletedAt ? deletedAgo(row.deletedAt, now) : '',
        timeLeft(row, now),
    ].filter(Boolean).join(' · ');
}

/** One sentence for each thing a restore could not put back as it was. */
export function reportLines(answer) {
    const { label } = answer;
    return (answer.report ?? []).map(({ code, count, from, to, name }) => {
        switch (code) {
            case 'file-damaged': return name ? t`The kept copy of ${name} is damaged, so it was left out.` : t`One kept file is damaged, so it was left out.`;
            case 'file-newer': return t`A newer file was already in place, so it was kept.`;
            case 'chat-renamed': return t`The chat ${from} came back as ${to}, because that name is taken.`;
            case 'memory-newer': return t`The memories of ${name} were not restored because newer ones are in place.`;
            case 'scratchpad-newer': return t`Scratchpad sessions were not restored because ${name || label} already has newer ones.`;
            case 'notebook-links': return counted('litterbox_note_links', count);
            case 'lorebook-links-dropped': return t`Its old links were not re-made, because they may belong to the lorebook that has its name now.`;
            case 'link-taken': return t`The link from ${name} was not put back, because it uses another lorebook now or could not be saved.`;
            case 'conversation-links': return t`Its links to Conversations were not re-made. Choose the persona there again.`;
            case 'conversation-merged': return t`You have a newer Conversation here, so the old one was added to it as extra branches. The newer settings were kept.`;
            case 'reminders-dropped': return counted('litterbox_reminders_dropped', count);
            case 'already-in-library': return t`${label} was already in your library, so nothing changed.`;
            case 'agent-copy': return answer.kind === 'agent' ? t`Another ${label} is in your library, so this copy came back switched off.` : t`Another ${label} is in your library, and it was left as it is.`;
            case 'template-copy': return t`Your library also has a newer copy made from the same template.`;
            case 'story-lorebook-in-litterbox': return t`The lorebook ${name} is still in the Litterbox. Restore it to link this story again.`;
            case 'story-lorebook-missing': return t`The lorebook ${name} was deleted, so this story was restored without it.`;
            default: return '';
        }
    }).filter(Boolean);
}

/** What the toast says after a restore. */
export function restoredMessage(answer) {
    const { name, renamedFrom, counts = {}, linked = {}, partial } = answer;
    const label = itemName(answer);
    if (partial) return t`The chats are back under the ${label} you have now.`;
    if (renamedFrom) return t`${label} already exists, so this one came back as ${name}.`;
    const { chats = 0 } = counts;
    const hasTags = Array.isArray(linked.tags) && linked.tags.length > 0;
    if (chats && hasTags) return counted('litterbox_back_chats_tags', chats, label);
    if (chats) return counted('litterbox_back_chats', chats, label);
    const frame = hasTags ? translate('${0} is back, with its tags.', 'scoped.litterbox.back_tags') : translate('${0} is back.', 'scoped.litterbox.back');
    return formatLocaleSlots(frame, label);
}

/** 'Deleted together' only makes sense for neighbours, which one delete always leaves behind. */
export function groupRows(rows) {
    const groups = [];
    for (const row of rows) {
        const last = groups.at(-1);
        if (last && row.batch && last.batch === row.batch) last.rows.push(row);
        else groups.push({ batch: row.batch, rows: [row] });
    }
    return groups;
}

const MANY = {
    character: count => [counted('litterbox_ask_characters', count), counted('litterbox_gone_characters', count)],
    group: count => [counted('litterbox_ask_groups', count), counted('litterbox_gone_groups', count)],
    chat: count => [counted('litterbox_ask_chats', count), counted('litterbox_gone_chats', count)],
    preset: count => [counted('litterbox_ask_presets', count), counted('litterbox_gone_presets', count)],
    background: count => [counted('litterbox_ask_backgrounds', count), counted('litterbox_gone_backgrounds', count)],
    agent: count => [counted('litterbox_ask_agents', count), counted('litterbox_gone_agents', count)],
};

/** `chats` is how many go too, true when the number is not known, or false when they are kept. */
function characterLoss(many, chats) {
    if (many) return chats ? t`It removes the characters, their chats and their Time Machine versions.` : t`It removes the characters and their Time Machine versions. Their chats are kept.`;
    if (chats === false) return t`It removes the character and its Time Machine versions. Its chats are kept.`;
    if (chats === true) return t`It removes the character, its chats and its Time Machine versions.`;
    if (!chats) return t`It removes the character and its Time Machine versions.`;
    return counted('litterbox_loss_chats', chats);
}

function removesText(kind, many, chats, memories = null) {
    switch (kind) {
        case 'character': return characterLoss(many, chats);
        case 'group': return many ? t`It removes the groups and their chats. The characters in them are kept.` : t`It removes the group and its chats. The characters in it are kept.`;
        case 'chat': case 'group-chat': return many ? t`It removes every message in them.` : t`It removes every message in it.`;
        case 'story':
            if (memories === false) return t`It removes every passage, its outline, cast and ideas.`;
            if (memories === true) return t`It removes every passage, its outline, cast, ideas and its memories.`;
            return t`It removes every passage, its outline, cast, ideas and any memories it has.`;
        case 'lorebook': return t`It removes the lorebook, its entries and its Time Machine versions.`;
        case 'preset': return many ? t`It removes the presets and their Time Machine versions.` : t`It removes the preset and its Time Machine versions.`;
        case 'persona': return t`It removes the persona's image, description and settings.`;
        case 'background': return many ? t`It removes the images from your library.` : t`It removes the image from your library.`;
        case 'conversation-dm': return t`It removes the DM's messages, branches, memory summary and settings.`;
        case 'conversation-group': return t`It removes the messages and memory summaries in it.`;
        case 'agent': return many ? t`Results they already wrote in your chats stay.` : t`Results it already wrote in your chats stay.`;
        case 'agent-group': return t`Agents you already installed from it stay.`;
        default: return '';
    }
}

/** The words for deleting something for good: the question, what goes, where copies may remain, and what to say afterwards. */
export function lossOf({ kind, label = '', count = 1, chats = 0, memories = null, title = '', done = '' }) {
    const many = count > 1;
    const [manyTitle, manyDone] = many ? MANY[kind](count) : [];
    const name = label ? itemName({ kind, label }) : '';
    let question = manyTitle ?? (name ? t`Delete ${name} for good?` : t`Delete this for good?`);
    if (kind === 'conversation-dm' && label) question = t`Delete your DM with ${label} for good?`;
    if (kind === 'conversation-group' && label) question = t`Delete the group DM '${label}' for good?`;
    let copies = '';
    if (['group', 'chat', 'group-chat'].includes(kind) || (kind === 'character' && chats)) copies = 'chats';
    if (kind.startsWith('conversation-')) copies = 'settings';
    return { title: title || question, removes: removesText(kind, many, chats, memories), copies, done: done || (manyDone ?? (name ? t`${name} deleted for good.` : t`Deleted for good.`)), count };
}
