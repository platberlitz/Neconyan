// A campaign build's Bible, keepsakes and opening direction in play (plan
// 1.6, 3.5, milestone M11). The Bible and keepsakes are frozen into the campaign at Begin as story notes and carry
// no rules: Bible entries (factions, history, customs) reach scene prompts
// through the same lore retrieval as an attached lorebook, without any World
// Info book being made or changed; keepsakes are story notes on the
// character sheet and in every narration prompt, never inventory, so no
// rules table reads them and every roll stays as it would be without them.
// The opening direction guides the first scene the Game Master writes. Pure: the caller hands in the reader for the attached lorebooks.

/** The name Bible entries travel under in lore retrieval. It is never a World Info book. */
export const BIBLE_BOOK = 'Campaign Bible';
const NAMED = /^named:(.{1,100})$/s;

/** The Bible entries a campaign keeps: written ones only, as the build holds them. */
export function campaignBible(entries) {
    return (Array.isArray(entries) ? entries : [])
        .filter(entry => typeof entry?.text === 'string' && entry.text.trim())
        .map(entry => ({ id: entry.id, title: entry.title ?? '', kind: entry.kind ?? 'other', keys: [...(entry.keys ?? [])], text: entry.text }));
}

/** What an invited character's card says: the same text the builder's writers read. */
export function cardSays(member) {
    return [member?.description, member?.personality, member?.voiceSample].filter(text => typeof text === 'string' && text.trim()).join('\n\n');
}

/**
 * Keepsakes with their carrier named, for one campaign: the player's
 * character, the starting ally, or an invited character who is in this
 * campaign (by card, or by the name an imported build carried). A keepsake
 * whose carrier is not in the campaign is left out, and so is one for an
 * invited character whose card does not already say they carry it.
 * @param {{owner: string, name: string, about: string}[]} keepsakes
 * @param {{player: string, ally?: string|null, members?: {key?: string, avatar?: string, name?: string}[]}} carriers
 */
export function campaignKeepsakes(keepsakes, { player, ally = null, members = [], gm = null, gmSource = null, linkedPeople = [] }) {
    return (Array.isArray(keepsakes) ? keepsakes : []).flatMap(item => {
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        if (!name) return [];
        if (item.owner === 'player' || item.owner === 'ally') {
            const owner = item.owner === 'player' ? player : ally;
            return owner ? [{ owner, mine: item.owner === 'player', name, about: item.about ?? '' }] : [];
        }
        const named = NAMED.exec(String(item.owner ?? ''))?.[1]?.trim().toLowerCase();
        const linked = linkedPeople.find(person => item.owner === person.id || item.owner === person.houseFace || named === person.name.toLowerCase());
        if (linked) return [{ owner: linked.name, mine: false, name, about: item.about ?? '' }];
        if (item.owner === 'npc-gm-avatar' || item.owner === gm?.id) {
            const source = gmSource?.fields ?? gmSource ?? {};
            const text = [source.description, source.personality, source.scenario, source.first_mes, source.mes_example, source.creator_notes].filter(Boolean).join('\n\n').toLowerCase();
            return gm?.name && text.includes(name.toLowerCase()) ? [{ owner: gm.name, mine: false, name, about: item.about ?? '' }] : [];
        }
        const member = (members ?? []).find(entry => (named
            ? String(entry?.name ?? '').trim().toLowerCase() === named
            : entry?.id === item.owner || entry?.key === item.owner || entry?.avatar === item.owner));
        if (!member?.name || !cardSays(member).toLowerCase().includes(name.toLowerCase())) return [];
        return [{ owner: member.name, mine: false, name, about: item.about ?? '' }];
    });
}

/** A keepsake owner as an export file names it: an invited character by card name only (plan 2.6). */
export function ownerByName(owner, names) {
    if (owner === 'player' || owner === 'ally' || NAMED.test(String(owner ?? ''))) return owner;
    return `named:${names.get(owner) ?? String(owner ?? '').replace(/\.png$/i, '')}`.slice(0, 106);
}

export const NAMED_OWNER = NAMED;

/** Bible entries as lorebook entries: each wakes on its keywords, or on its title when it has none. */
export function bibleLoreEntries(bible, book = BIBLE_BOOK) {
    return campaignBible(bible).map((entry, index) => ({
        uid: index,
        world: book,
        key: entry.keys.length ? entry.keys : [entry.title].filter(Boolean),
        keysecondary: [],
        comment: entry.title,
        content: [entry.title, entry.text].filter(Boolean).join('\n'),
        constant: false,
        disable: false,
        selective: false,
        order: 100,
        position: 0,
    }));
}

/**
 * What lore retrieval reads for a campaign with a Bible: its attached books
 * as usual, plus the Bible's entries, under the one token budget. The Bible
 * is never written anywhere: it only joins the entries already read.
 * @param {(books: string[]) => Promise<{books: object, entries: object[], missing: string[]}>} load reads attached lorebooks
 * @returns {Promise<{loreConfig: object, preloaded: object}|null>} null when the campaign has no Bible
 */
export async function bibleLore(bible, loreConfig, load) {
    const books = [...(loreConfig?.books ?? [])];
    // A lorebook of the player's own with the same name keeps it.
    const book = books.includes(BIBLE_BOOK) ? `${BIBLE_BOOK} (build)` : BIBLE_BOOK;
    const entries = bibleLoreEntries(bible, book);
    if (!entries.length) return null;
    const loaded = books.length ? await load(books) : { books: Object.create(null), entries: [], missing: [] };
    return {
        loreConfig: { books: [...books, book], pathfinder: Boolean(loreConfig?.pathfinder) },
        preloaded: { ...loaded, entries: [...loaded.entries, ...entries] },
    };
}

/** The opening direction a campaign keeps from its build: written words only, as the build holds them. */
export function campaignOpeningDirection(direction) {
    return typeof direction === 'string' && direction.trim() ? direction.trim() : null;
}

/**
 * The line the opening step's ruling carries for a campaign begun from a
 * build with an opening direction: guidance for the Game Master, never text
 * to copy, and never a rule. Null for every other campaign.
 */
export function openingDirectionNote(campaign) {
    const direction = campaignOpeningDirection(campaign?.openingDirection);
    return direction ? `The campaign build's direction for this opening (guidance, not text to copy): ${direction}` : null;
}

/** One Scenario Note listing the keepsakes, for every narration prompt; empty when there are none. */
export function keepsakeNote(keepsakes) {
    const items = Array.isArray(keepsakes) ? keepsakes : [];
    if (!items.length) return null;
    return {
        name: 'Keepsakes',
        text: [
            'Things carried from the start, for the story only: they give no bonus and change no roll.',
            ...items.map(item => [`${item.name}, carried by ${item.owner}.`, item.about].filter(Boolean).join(' ')),
        ].join('\n'),
    };
}
