import { t } from '../i18n.js';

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
    if (kind === 'conversation-dm') return t`Your DM with ${label}`;
    if (kind === 'conversation-group') return t`The group DM '${label}'`;
    return label;
}

export function formatSize(bytes) {
    const size = Math.max(0, Number(bytes) || 0);
    if (size < 1000) return `${size} B`;
    if (size < 999_500) return `${Math.round(size / 1000)} KB`;
    if (size < 999_950_000) return `${(size / 1e6).toFixed(1)} MB`;
    return `${(size / 1e9).toFixed(1)} GB`;
}

export const timerName = days => days === null ? t`Never` : days === 1 ? t`1 day` : t`${days} days`;

function deletedAgo(deletedAt, now) {
    const days = Math.floor((now - deletedAt) / DAY);
    if (days < 1) return t`deleted today`;
    return days === 1 ? t`deleted yesterday` : t`deleted ${days} days ago`;
}

/** Counts to the end of the timer, not to the end of the last day's notice, so an item never goes sooner than this says. */
function timeLeft(row, now) {
    if (row.leavesAt === null || row.leavesAt === undefined) return '';
    if (row.dueSince !== null) return t`deleted for good tomorrow`;
    const days = Math.max(1, Math.ceil((row.leavesAt - DAY - now) / DAY));
    return days === 1 ? t`1 day left` : t`${days} days left`;
}

/** 'Character · 14 chats · 3.2 MB · deleted 2 days ago · 28 days left' */
export function rowDetails(row, now = Date.now()) {
    const { chats = 0, messages = 0 } = row.counts ?? {};
    return [
        kindName(row.kind),
        ['character', 'group'].includes(row.kind) && chats ? (chats === 1 ? t`1 chat` : t`${chats} chats`) : '',
        messages ? (messages === 1 ? t`1 message` : t`${messages} messages`) : '',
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
            case 'notebook-links': return count === 1 ? t`1 link from your notes was not re-made.` : t`${count} links from your notes were not re-made.`;
            case 'lorebook-links-dropped': return t`Its old links were not re-made, because they may belong to the lorebook that has its name now.`;
            case 'link-taken': return t`The link from ${name} was not put back, because it uses another lorebook now or could not be saved.`;
            case 'conversation-links': return t`Its links to Conversations were not re-made. Choose the persona there again.`;
            case 'conversation-merged': return t`You have a newer Conversation here, so the old one was added to it as extra branches. The newer settings were kept.`;
            case 'reminders-dropped': return count === 1 ? t`1 reminder was dropped because its time had passed.` : t`${count} reminders were dropped because their time had passed.`;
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
    if (chats && hasTags) return chats === 1 ? t`${label} is back, with 1 chat and its tags.` : t`${label} is back, with ${chats} chats and its tags.`;
    if (chats) return chats === 1 ? t`${label} is back, with 1 chat.` : t`${label} is back, with ${chats} chats.`;
    return hasTags ? t`${label} is back, with its tags.` : t`${label} is back.`;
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
    character: count => [t`Delete ${count} characters for good?`, t`${count} characters deleted for good.`],
    group: count => [t`Delete ${count} groups for good?`, t`${count} groups deleted for good.`],
    chat: count => [t`Delete ${count} chats for good?`, t`${count} chats deleted for good.`],
    preset: count => [t`Delete ${count} presets for good?`, t`${count} presets deleted for good.`],
    background: count => [t`Delete ${count} backgrounds for good?`, t`${count} backgrounds deleted for good.`],
    agent: count => [t`Delete ${count} Agents for good?`, t`${count} Agents deleted for good.`],
};

/** `chats` is how many go too, true when the number is not known, or false when they are kept. */
function characterLoss(many, chats) {
    if (many) return chats ? t`It removes the characters, their chats and their Time Machine versions.` : t`It removes the characters and their Time Machine versions. Their chats are kept.`;
    if (chats === false) return t`It removes the character and its Time Machine versions. Its chats are kept.`;
    if (chats === true) return t`It removes the character, its chats and its Time Machine versions.`;
    if (!chats) return t`It removes the character and its Time Machine versions.`;
    return chats > 1 ? t`It removes the character, ${chats} chats and its Time Machine versions.` : t`It removes the character, 1 chat and its Time Machine versions.`;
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
