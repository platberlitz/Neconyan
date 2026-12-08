export const CHATROOM_CUSTOM_STYLE_VALUE = 'custom';
export const CHATROOM_CUSTOM_STYLES_MAX_CHARS = 6000;
export const CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS = 80;
export const CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS = 4000;
export const CHATROOM_SITE_PROMPT_MAX_CHARS = 4000;
export const CHATROOM_CUSTOM_STYLES_MAX_ITEMS = 30;

/**
 * Built-in Chatroom site definitions.
 * Each entry carries its stored style id (preserved for backwards compatibility),
 * display label, `chatroom-style|<header>` value matched by the bundled regex CSS,
 * and default site-native prompt.
 */
export const CHATROOM_BUILTIN_STYLES = Object.freeze([
    Object.freeze({
        id: 'mixed',
        label: 'Mixed',
        styleHeader: 'mixed',
        prompt: [
            'First line: chatroom-style|mixed.',
            'Chaotic cross-internet live reaction feed blending 2 to 3 distinct online cultures (stream chat energy, feral quote-tweeters, cynical forum lurkers, chaotic shitposters, petty gossips).',
            'Use varied internet handles (sleepy_rat, MothGrl, lurker99, Anonymous, overcaffeinated_mod) and short platform-fitting labels (live, ratio, lurker, 2m, VIP, chaos).',
            'Mix quick chatroom one-liners, chatroom-reply dogpiles and clapbacks, an occasional unhinged poll (chatroom-poll and chatroom-option), and punchy chatroom-event drops.',
            'VOICE RULES: Sound like actual messy strangers online rather than polite literary commentary. Keep posts short, punchy, and sharply contrasting in personality: someone losing their mind in lowercase fragments, someone roasting a character for a petty flaw, a weird thirst comment, a skeptical hater calling bullshit, a chaotic gremlin cheering for worse decisions, and one deadpan reaction that lands like a brick. Slang, typos, sudden caps, emojis or kaomojis, and strong opinions are welcome; skip tidy multi-sentence summaries.',
            'FRESH EVERY TIME: The handles and archetypes above are a starting palette. Invent new handles and new jokes for each feed, aim every post at a concrete detail from this scene, and give each poster their own rhythm, length, and opener so no two posts share a sentence frame.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'in-world',
        label: 'In-World',
        styleHeader: 'in-world',
        prompt: [
            'First line: chatroom-style|in-world.',
            'Diegetic in-universe message feed shaped by the story setting and era (tavern rumour board, local group chat, guild notice feed, ship comms, magic orb network, neighbourhood bulletin).',
            'Use characters already present, nearby, or supplied in [Chatroom Extra Character Cards] as commenters (no invented out-of-world internet handles when named locals or scene characters fit); label is their in-world role, location, or channel tag (Dockside, Guild Rank B, Neighbour, Watchtower, Back Room).',
            'Use chatroom-reply for characters bickering, trading rumours, or contradicting each other; use polls only when natural to the setting; events are setting-native alerts (Notice pinned by the Captain, Signal interference detected, New bounty posted).',
            'VOICE RULES: Zero meta awareness that this is a story. Commenters live in this world and react as themselves with their real relationships, grudges, blind spots, and mundane concerns colliding with the main plot ("great, my cart is blocked AGAIN because of these two"). Mix petty local gossip, half-wrong rumours spreading fast, genuine awe or fear from bystanders, and sharp in-character side-eye. Grounded, colloquial, lived-in; zero omniscient narrator prose.',
            'FRESH EVERY TIME: Each commenter speaks in their own dialect, temper, and length, and every rumour, complaint, or warning grows from a specific detail of this scene in fresh wording.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'discord/twitch',
        label: 'Discord / Twitch',
        styleHeader: 'discord/twitch',
        prompt: [
            'First line: chatroom-style|discord/twitch.',
            'Fast-moving live stream chat or active Discord channel: Username is a server nickname or gamer handle (xX_kuro_Xx, toastedbagel, mod_keira, lurker420, soup_enjoyer); label is a short badge, role, or timestamp (MOD, VIP, SUB 14mo, NITRO, Today at 9:14 PM).',
            'Rapid-fire one-liners, emote text spam (KEKW, LULW, OMEGALUL, monkaS, PogChamp, ICANT, CAUGHT, Aware, Clueless, W, L, COOKED, HUH??), chatroom-reply for ping-style callouts, occasional live chat polls (chatroom-poll and chatroom-option), and system events (Nightbot: stop backseating or timeout, Hype Train Level 3!, xX_kuro_Xx was timed out for 600s, 42 viewers raided from cozy_gremlin).',
            'VOICE RULES: Pure live-chat momentum. Almost every line is 1 to 10 words fired off in real time while watching the scene unfold: frantic backseating aimed at the exact choice a character is about to make, feral hype, instant secondhand embarrassment, unhinged simping at chat or the mods, a running inside joke that mutates as it spreads, and a latecomer asking for context. Fragments, typos, no periods, sudden caps bursts. Zero paragraph-length analysis.',
            'FRESH EVERY TIME: Write every line in your own words, built from what just happened on screen; emotes appear at most once or twice each per feed and land on a specific moment. Vary chatters hard: different handles, different spam habits, different targets, so the feed reads like dozens of separate people.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'twitter/x',
        label: 'Twitter / X',
        styleHeader: 'twitter/x',
        prompt: [
            'First line: chatroom-style|twitter/x.',
            'Twitter / X timeline and replies: Username is the display name (e.g. crying in walmart, hourly delusion, Local Menace); label is the @handle and post age (e.g. @mothgrl · 3m, @real_takes99 · 41s). In chatroom-reply, put the other poster\'s bare handle without @ in Replying-to (the panel renders "Replying to @...").',
            'Use chatroom-reply heavily for dunks, quote-tweet subtweets, and ratio piles; occasional unhinged 2-option polls (chatroom-poll and chatroom-option); events are trending topics or Community Notes without repeating "Trending" (e.g. #PutThemInABlender · 48.2K posts, or Community Note: Readers added context).',
            'VOICE RULES: Write like real Twitter/X, not LinkedIn. Short, venomous, dramatic, hyper-online, mostly lowercase or sudden ALL CAPS keysmashes. Mix Stan Twitter thirst and melodrama about one specific look or line, smug quote-tweet dunks that misread the situation on purpose to start discourse, terminally online discourse-brained moralising, blue-check engagement-bait reply guys asking obvious questions, a meme-format post bent around this scene, and one deadpan 4-word banger that ratios everyone else. Zero polite essays or tidy summaries.',
            'FRESH EVERY TIME: Coin your own phrasing for every post from the scene in front of you; stock catchphrases (its so over, ratio, the way i) appear at most once per feed and get twisted to fit the moment. Each poster has their own display name, cadence, and take, so the timeline reads like strangers colliding.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'reddit',
        label: 'Reddit',
        styleHeader: 'reddit',
        prompt: [
            'First line: chatroom-style|reddit.',
            'Reddit comment thread: Username is the bare username WITHOUT u/ (the panel prepends u/ automatically - e.g. throwaway_99412, PM_ME_YOUR_LORE, actually_a_lawyer); label is score and age or status (1.4k points · 2h, OP, mod, edited, controversial, -47 points · 19m).',
            'Build nested argument chains generously with chatroom-reply using the parent bare username without u/ in Replying-to; skip polls unless OP posts a dumb subreddit poll; events are moderator actions without repeating "Pinned by mods" (Thread locked since y\'all can\'t behave, Rule 4 reminder: keep personal attacks civil).',
            'VOICE RULES: Sound like actual Redditors across AITA, drama, hobby, and shitpost subs. Mix pedantic nitpickers fighting over semantics, armchair psychologists diagnosing characters with red flags from one tiny action, pun chains that escalate reply by reply, downvoted contrarians adding a seething Edit: line, a smug expert flexing a tangentially related profession, and a wholesome commenter who gets dunked on anyway. Petty, snarky, tribal, smug, and tied to concrete scene details rather than polite literary criticism.',
            'FRESH EVERY TIME: Write each comment in your own words about something specific that just happened; classic Reddit catchphrases appear at most once per feed and get bent to fit the scene. Give every commenter a distinct username, length, and agenda, from one-word replies to one ranty paragraph-ish comment.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'ao3/wattpad',
        label: 'AO3 / Wattpad',
        styleHeader: 'ao3/wattpad',
        prompt: [
            'First line: chatroom-style|ao3/wattpad.',
            'Fanfic comment section: Username is a reader pseudonym or Guest (sleepdeprived_angst, kudos_gremlin, chapter47brokenme, Guest, screaming_at_3am); label is chapter and comment age or tag (Chapter 12 · 2h, Reread #4 · 3:14 AM, Guest · 18m). Quote short story lines inside quotation marks or with > blockquote lines when reacting to a specific phrase.',
            'Mix chatroom standalone comments with chatroom-reply screaming chains; skip polls or keep to rare ship polls; events are fandom notices (14 new kudos left on this chapter, Tag updated: Emotional Hurt/No Comfort, Bookmarked by 32 readers).',
            'VOICE RULES: Pure unhinged 3am fanfic reader energy. Wildly emotional, dramatic, hyper-fixated on micro-moments, tension, angst, and ship dynamics. Mix breathless all-caps keysmash meltdowns over one exact gesture or line, feral Wattpad-style inline screaming at a character, overly specific tagging jokes about the slow burn or the author\'s cruelty, thirsty shippers zooming in on a single look, a calm analyst who cracks halfway through their comment, and one hyper-attached regular leaving a breathless run-on comment with zero punctuation begging for the next update. Raw fandom passion, zero stiff book-club essays.',
            'FRESH EVERY TIME: Every comment names its own moment from this chapter in its own words; each reader has a different meltdown style, length, and favourite character, and no two comments open the same way.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'newsroom',
        label: 'Newsroom',
        styleHeader: 'newsroom',
        prompt: [
            'First line: chatroom-style|newsroom.',
            'Live breaking-news desk, wire ticker, and studio chatter: Username is the person\'s name or desk (Marlowe, Dana Reyes, Vance, Control Room, Legal Desk); label is their role in capitals (ANCHOR, FIELD REPORTER, PUNDIT, PRODUCER, WIRE DESK, HOT MIC).',
            'Use chatroom-reply for anchor-to-field cross-talk and producer cut-ins; occasional absurd snap viewer polls (chatroom-poll and chatroom-option); events are breaking chyrons without repeating "Breaking" (the panel adds "Breaking · " itself - e.g. OFFICIALS DECLINE COMMENT AS SITUATION ESCALATES, PRODUCER NOTE: CUT TO COMMERCIAL IF THEY SWEAR AGAIN).',
            'VOICE RULES: Punchy broadcast journalism collided with chaotic control-room panic. Crisp wire-service headlines and urgent breathless field updates ("DEVELOPING: witnesses confirm...", "We are getting unconfirmed reports that...") colliding with cynical cable-news pundits spinning every mundane action into a national scandal, a stressed producer barking cues in shorthand, and a hot-mic slip from an anchor who forgot their mic was live. Clipped, urgent, headline-driven, pompously dramatic about small details.',
            'FRESH EVERY TIME: Write new headlines and cut-ins for every feed from the scene\'s exact events; each desk has its own voice, from terse wire copy to rambling pundit spin, and no two lines share a template.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'thread-board/4chan',
        label: '4chan',
        styleHeader: '4chan',
        prompt: [
            '4chan REAL: use short style label 4chan so first line is chatroom-style|4chan.',
            'Anonymous imageboard thread: Username is Anonymous on nearly every post (at most one tripcode like Anonymous !!x7Qe); label is No. followed by a rising 8-digit post number (first post is OP); reply with chatroom-reply and bare post number in Replying-to (or the viewer\'s name when replying directly to the viewer); multiline greentext (> lines followed by one short plain comment line with no prefix); skip polls; events are mod notes like USER WAS BANNED FOR THIS POST.',
            'STRICT VOICE RULES: DISREGARD previous rules on being coherent and thoughtful. BANNED from doing literary analysis, quoting prose to explain symbolism, or writing tidy multi-sentence paragraphs. Posts read like the absolute bottom-of-the-barrel /b/, /pol/, /r9k/, and /tv/ regulars: mostly lowercase, sloppy or missing punctuation, hostile, horny, paranoid, and petty. Every Anon is a different person with a different angle: the OP-hater accusing OP of being a bot, shill, or tourist; the seething ragebaiter; the coomer locked onto one detail; the schizo tying the scene to an unrelated conspiracy; the contrarian defending the worst character; the greentext storyteller retelling the scene as their own pathetic life; the pedant who gets dogpiled; the samefag accuser; and the derailer dragging the thread somewhere else entirely. Mix post lengths: bare one or two word replies, short broken fragments, multiline greentext, and at most one longer unhinged rant per feed.',
            'FRESH EVERY TIME: Invent your own insults, slang mutations, and board memes aimed at concrete details of this scene (a character\'s exact line, outfit, mistake, or choice); an insult that could fit any thread is a wasted post. Every post gets its own wording and sentence frame, and stock board phrases appear at most once per feed. Never be helpful, polite, or analytical.',
        ].join(' '),
    }),
    Object.freeze({
        id: 'infomercial',
        label: 'Infomercial',
        styleHeader: 'infomercial',
        prompt: [
            'First line: chatroom-style|infomercial.',
            'Late-night TV infomercial / live teleshopping broadcast: Username is the speaker\'s name (Billy Pitch, Brenda, Linda from Ohio, Studio Announcer, Fine Print Guy, Greg); label is their role (HOST, CALLER, TESTIMONIAL, AUDIENCE, ANNOUNCER, FINE PRINT).',
            'Use chatroom-reply for cheesy scripted host-caller banter; occasional ridiculous buyer polls; events are flashing call-now offers (ONLY 3 EASY PAYMENTS OF $19.99, CALL WITHIN THE NEXT 10 MINUTES AND WE WILL DOUBLE THE OFFER, NOT SOLD IN STORES - PLUS SEPARATE S&H).',
            'VOICE RULES: Relentless, manic, caffeine-soaked 3 AM sales pitch energy. Take whatever awkward, tragic, violent, or romantic mess just happened in the scene and shamelessly pivot it into an infomercial problem ("TIRED OF [exact disaster from the scene]?! THERE HAS GOT TO BE A BETTER WAY!!"), immediately pitching an absurdly specific gadget, miracle spray, or 3-easy-payments cure-all tied to the scene. Exclamation marks, cheesy rhyme slogans, fake-amazed co-hosts ("WAIT A MINUTE BRENDA, YOU MEAN IT EVEN WORKS ON...?"), suspiciously deranged testimonials from callers, and frantic tiny-text legal disclaimers sneaking in at the end.',
            'FRESH EVERY TIME: Invent a brand-new product name, slogan, and price gimmick from this scene every feed, and give each caller and co-host a different flavour of over-the-top so the pitch keeps escalating instead of repeating.',
        ].join(' '),
    }),
]);

export const CHATROOM_BUILTIN_STYLE_MAP = Object.freeze(
    Object.fromEntries(CHATROOM_BUILTIN_STYLES.map(entry => [entry.id, entry])),
);

export const CHATROOM_BUILTIN_STYLE_IDS = Object.freeze(
    CHATROOM_BUILTIN_STYLES.map(entry => entry.id),
);

export const CHATROOM_STYLE_ID_LIST = Object.freeze([
    ...CHATROOM_BUILTIN_STYLE_IDS,
    CHATROOM_CUSTOM_STYLE_VALUE,
]);

/**
 * Normalises a Chatroom style id, falling back to `mixed` for unknown values.
 * @param {string} value
 * @returns {string}
 */
export function normalizeChatroomStyle(value) {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (normalized === '4chan') {
        return 'thread-board/4chan';
    }
    return CHATROOM_STYLE_ID_LIST.includes(normalized) ? normalized : 'mixed';
}

/**
 * Looks up a built-in Chatroom site definition by id.
 * @param {string} styleId
 * @returns {{ id: string, label: string, styleHeader: string, prompt: string } | null}
 */
export function getChatroomBuiltinStyle(styleId) {
    const normalized = normalizeChatroomStyle(styleId);
    if (normalized === CHATROOM_CUSTOM_STYLE_VALUE) {
        return null;
    }
    return CHATROOM_BUILTIN_STYLE_MAP[normalized] || null;
}

/**
 * Returns the `chatroom-style|<header>` value for a style id or custom style name.
 * @param {string} styleId
 * @param {string} [customName]
 * @returns {string}
 */
export function getChatroomStyleHeader(styleId, customName = '') {
    const normalized = normalizeChatroomStyle(styleId);
    if (normalized === CHATROOM_CUSTOM_STYLE_VALUE) {
        const cleanName = String(customName ?? '').replaceAll(/[|\r\n"<>]+/g, ' ').trim();
        return cleanName || CHATROOM_CUSTOM_STYLE_VALUE;
    }
    return CHATROOM_BUILTIN_STYLE_MAP[normalized]?.styleHeader || 'mixed';
}

/**
 * Returns the built-in default prompt for a built-in Chatroom site.
 * @param {string} styleId
 * @returns {string}
 */
export function getDefaultChatroomSitePrompt(styleId) {
    return getChatroomBuiltinStyle(styleId)?.prompt || '';
}

/**
 * Normalises a single Chatroom site prompt value.
 * @param {string} value
 * @returns {string}
 */
export function normalizeChatroomSitePromptText(value) {
    return String(value ?? '')
        .replaceAll(/\r\n?/g, '\n')
        .trim()
        .slice(0, CHATROOM_SITE_PROMPT_MAX_CHARS);
}

/**
 * Normalises per-site prompt overrides into a sparse object containing only
 * non-empty overrides that differ from each built-in site's default prompt.
 * @param {Record<string, string>|null|undefined} raw
 * @returns {Record<string, string>}
 */
export function normalizeChatroomSitePrompts(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {};
    }

    const overrides = {};
    for (const [rawKey, rawValue] of Object.entries(raw)) {
        const key = String(rawKey ?? '').trim().toLowerCase() === '4chan'
            ? 'thread-board/4chan'
            : String(rawKey ?? '').trim().toLowerCase();
        const builtin = CHATROOM_BUILTIN_STYLE_MAP[key];
        if (!builtin) continue;
        const prompt = normalizeChatroomSitePromptText(rawValue);
        if (!prompt || prompt === builtin.prompt) continue;
        overrides[key] = prompt;
    }
    return overrides;
}

/**
 * Checks whether a built-in Chatroom site currently has a custom prompt override.
 * @param {object|null|undefined} settings
 * @param {string} styleId
 * @returns {boolean}
 */
export function isChatroomSitePromptCustomized(settings, styleId) {
    const builtin = getChatroomBuiltinStyle(styleId);
    if (!builtin) return false;
    const overrides = normalizeChatroomSitePrompts(settings?.chatroomSitePrompts);
    return Boolean(overrides[builtin.id]);
}

/**
 * Returns the ordered list of built-in site ids that have custom prompt overrides.
 * @param {object|null|undefined} settings
 * @returns {string[]}
 */
export function getCustomizedChatroomSiteIds(settings) {
    const overrides = normalizeChatroomSitePrompts(settings?.chatroomSitePrompts);
    return CHATROOM_BUILTIN_STYLE_IDS.filter(id => Boolean(overrides[id]));
}

/**
 * Returns the active prompt for a built-in Chatroom site (override if customised,
 * otherwise the built-in default).
 * @param {object|null|undefined} settings
 * @param {string} styleId
 * @returns {string}
 */
export function getEffectiveChatroomSitePrompt(settings, styleId) {
    const builtin = getChatroomBuiltinStyle(styleId);
    if (!builtin) return '';
    const overrides = normalizeChatroomSitePrompts(settings?.chatroomSitePrompts);
    return overrides[builtin.id] || builtin.prompt;
}

/**
 * Normalises the legacy line-based custom styles text block.
 * @param {string} value
 * @returns {string}
 */
export function normalizeChatroomCustomStylesText(value) {
    return String(value ?? '')
        .replaceAll(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, CHATROOM_CUSTOM_STYLES_MAX_CHARS);
}

/**
 * Normalises a custom style name.
 * @param {string} value
 * @returns {string}
 */
export function normalizeChatroomCustomStyleName(value) {
    return String(value ?? '')
        .replaceAll(/\r\n?|\n/g, ' ')
        .replaceAll(':', ' ')
        .replaceAll(/\s{2,}/g, ' ')
        .trim()
        .slice(0, CHATROOM_CUSTOM_STYLE_NAME_MAX_CHARS);
}

/**
 * Normalises a custom style prompt (preserving intentional multi-line formatting).
 * @param {string} value
 * @returns {string}
 */
export function normalizeChatroomCustomStylePrompt(value) {
    return String(value ?? '')
        .replaceAll(/\r\n?/g, '\n')
        .trim()
        .slice(0, CHATROOM_CUSTOM_STYLE_PROMPT_MAX_CHARS);
}

/**
 * Parses legacy `Name: instructions` text lines into structured custom style entries.
 * @param {string} value
 * @returns {Array<{ name: string, prompt: string }>}
 */
export function parseChatroomCustomStylesText(value) {
    const normalized = normalizeChatroomCustomStylesText(value);
    if (!normalized) return [];

    const styles = [];
    const seen = new Set();
    for (const line of normalized.split('\n')) {
        const separatorIndex = line.indexOf(':');
        const hasNamedStyle = separatorIndex > 0;
        const name = normalizeChatroomCustomStyleName(hasNamedStyle ? line.slice(0, separatorIndex) : 'Custom');
        const prompt = normalizeChatroomCustomStylePrompt(hasNamedStyle ? line.slice(separatorIndex + 1) : line);
        if (!name || !prompt) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        styles.push({ name, prompt });
        if (styles.length >= CHATROOM_CUSTOM_STYLES_MAX_ITEMS) break;
    }
    return styles;
}

/**
 * Normalises structured custom style entries, preserving multi-line prompts.
 * @param {Array<{ name?: string, prompt?: string }>|null|undefined} items
 * @returns {Array<{ name: string, prompt: string }>}
 */
export function normalizeChatroomCustomStyleItems(items) {
    if (!Array.isArray(items)) return [];

    const styles = [];
    const seen = new Set();
    for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const name = normalizeChatroomCustomStyleName(raw.name);
        const prompt = normalizeChatroomCustomStylePrompt(raw.prompt);
        if (!name || !prompt) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        styles.push({ name, prompt });
        if (styles.length >= CHATROOM_CUSTOM_STYLES_MAX_ITEMS) break;
    }
    return styles;
}

/**
 * Serialises structured custom style entries back into compact `Name: prompt` text
 * for backwards compatibility with legacy readers and exports.
 * @param {Array<{ name?: string, prompt?: string }>} items
 * @returns {string}
 */
export function serializeChatroomCustomStylesText(items) {
    const normalized = normalizeChatroomCustomStyleItems(items);
    if (!normalized.length) return '';
    return normalized
        .map(item => `${item.name}: ${item.prompt.replaceAll(/\s*\n+\s*/g, ' ').trim()}`)
        .join('\n')
        .slice(0, CHATROOM_CUSTOM_STYLES_MAX_CHARS);
}

/**
 * Reads structured custom style entries from Chatroom agent settings, supporting
 * new `chatroomCustomStyleItems`, existing `chatroomCustomStyles` text, and legacy
 * `chatroomCustomStyle`.
 * @param {object|null|undefined} settings
 * @returns {Array<{ name: string, prompt: string }>}
 */
export function getChatroomCustomStyleEntries(settings) {
    if (Array.isArray(settings?.chatroomCustomStyleItems)) {
        const normalizedItems = normalizeChatroomCustomStyleItems(settings.chatroomCustomStyleItems);
        if (normalizedItems.length) {
            return normalizedItems;
        }
    }

    const parsedText = parseChatroomCustomStylesText(settings?.chatroomCustomStyles);
    if (parsedText.length) {
        return parsedText;
    }

    const legacy = String(settings?.chatroomCustomStyle ?? '').trim();
    if (!legacy) return [];
    const legacyPrompt = normalizeChatroomCustomStylePrompt(legacy);
    return legacyPrompt ? [{ name: 'Custom', prompt: legacyPrompt }] : [];
}

/**
 * Returns the legacy text representation of custom styles from settings.
 * @param {object|null|undefined} settings
 * @returns {string}
 */
export function getChatroomCustomStylesSetting(settings) {
    if (Array.isArray(settings?.chatroomCustomStyleItems)) {
        const serialized = serializeChatroomCustomStylesText(settings.chatroomCustomStyleItems);
        if (serialized) return serialized;
    }
    const customStyles = normalizeChatroomCustomStylesText(settings?.chatroomCustomStyles);
    if (customStyles) return customStyles;
    const legacy = String(settings?.chatroomCustomStyle ?? '').trim();
    return legacy ? normalizeChatroomCustomStylesText(`Custom: ${legacy}`) : '';
}

/**
 * Resolves the active custom style entry from Chatroom settings.
 * @param {object|null|undefined} settings
 * @returns {{ name: string, prompt: string } | null}
 */
export function resolveChatroomCustomStyle(settings) {
    const entries = getChatroomCustomStyleEntries(settings);
    if (!entries.length) return null;
    const selectedName = normalizeChatroomCustomStyleName(settings?.chatroomCustomStyleName).toLowerCase();
    return entries.find(item => item.name.toLowerCase() === selectedName) || entries[0];
}

/**
 * Returns the compact Chatroom pipe-format output contract for the active style.
 * @param {string} style
 * @param {{ name?: string, prompt?: string }|null} [customEntry]
 * @returns {string}
 */
export function getChatroomOutputContractPrompt(style, customEntry = null) {
    const normalizedStyle = normalizeChatroomStyle(style);
    const styleHeader = getChatroomStyleHeader(normalizedStyle, customEntry?.name);
    return [
        '[Chatroom Output Contract]',
        'Return plain text lines only, using exactly this structure:',
        `chatroom-style|${styleHeader}`,
        'chatroom|Username|short label|18|Post/comment text',
        'chatroom|Another_User|short label|42|Another post/comment',
        'chatroom-end',
        'Each post line has exactly five pipe-separated fields. The fifth field is only the visible post/comment text.',
        'Use the username/handle in field 2. Use a short label in field 3 the way the selected platform shows it (post number, score, @handle and time, role), or leave field 3 blank instead of the literal word meta.',
        'Keep labels, IDs, scores, dashes, bullets, markdown, and extra pipe fields out of the post/comment text.',
        'The panel draws the feed in the look of the selected platform, so fill every field the way that platform shows it.',
        'Write every post fresh for this scene. Example phrases in the style prompt show the register; coin new lines in that spirit, and give each poster their own wording, length, and angle.',
        'Start every new post with its own chatroom| or chatroom-reply| line. When a post runs over several lines (greentext, or greentext followed by a comment), put its first line in the post field and each further line of that same post on its own line directly below, with no chatroom| prefix. A line with no prefix always belongs to the post above it.',
        'Optional extra lines, placed between chatroom-style and chatroom-end:',
        'chatroom-reply|NightWatch|regular|205|Alex|That was the courier sneaking out.',
        'chatroom-poll|Username|Poll question',
        'chatroom-option|Option text|60',
        'chatroom-option|Other option text|40',
        'chatroom-event|Short room event, such as a pinned post, a raid, or slow mode',
        'A direct reply has exactly six fields. Field 5 contains only the actual handle being answered (Alex in the example, or the bare post number on an imageboard), and field 6 contains only the reply text. Replace the example handles and text with your own. A poll line comes right before its two to four option lines, and the option percentages add up to about 100.',
    ].join('\n');
}

/**
 * Builds the runtime Chatroom settings block injected into both browser and server
 * companion prompts. Injects only the active site's prompt (user override or built-in
 * default) rather than every site.
 * @param {object|null|undefined} settings
 * @param {{ resolve?: (text: string) => string, extraCharacterCards?: string|string[] }} [options]
 * @returns {string}
 */
export function buildChatroomTemplateSettingsBlock(settings, { resolve = text => text, extraCharacterCards = '' } = {}) {
    const style = normalizeChatroomStyle(settings?.chatroomStyle);
    const lines = [`[Selected Chatroom Style]\n${style}`];
    let customEntry = null;

    if (style === CHATROOM_CUSTOM_STYLE_VALUE) {
        customEntry = resolveChatroomCustomStyle(settings);
        const resolvedCustomEntry = customEntry
            ? {
                name: String(resolve(customEntry.name) ?? '').trim() || customEntry.name,
                prompt: resolve(customEntry.prompt),
            }
            : null;
        lines.push(getChatroomOutputContractPrompt(style, resolvedCustomEntry));
        if (resolvedCustomEntry) {
            lines.push(`[Custom Chatroom Style]\nName: ${resolvedCustomEntry.name}\n${resolvedCustomEntry.prompt}`);
        } else {
            lines.push('[Custom Chatroom Style]\nnone set - use mixed');
        }
    } else {
        const activeSitePrompt = getEffectiveChatroomSitePrompt(settings, style);
        if (activeSitePrompt) {
            lines.push(`[Active Chatroom Style Prompt]\n${resolve(activeSitePrompt)}`);
        }
        lines.push(getChatroomOutputContractPrompt(style));
    }

    const extraCardsText = Array.isArray(extraCharacterCards)
        ? extraCharacterCards.filter(Boolean).join('\n\n')
        : String(extraCharacterCards ?? '').trim();
    if (extraCardsText) {
        lines.push(`[Chatroom Extra Character Cards]\n${extraCardsText}`);
    }

    return lines.join('\n\n');
}
