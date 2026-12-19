// Immutable wardrobe catalogue for the three House Game Masters across all
// sixteen bundled genres, plus the fourteen-slot expression fallback contract
// and unlocked custom-draft wardrobe genre cue scorer. Kept separate from
// gm-packs.js so HOUSE_GMS, voice sheets, and packHash stay untouched.

export const HOUSE_GM_IDS = Object.freeze(['beau', 'bella', 'mecha-kris']);

export const GM_NORMAL_EXPRESSIONS = Object.freeze([
    'neutral',
    'pleased',
    'worried',
    'grim',
    'smug',
    'flustered',
    'shocked',
    'wince',
    'laughing',
    'thinking',
    'proud',
    'mourning',
]);

export const GM_COMBAT_EXPRESSIONS = Object.freeze([
    'combat-ready',
    'combat-struck',
]);

export const GM_EXPRESSION_SLOTS = Object.freeze([
    ...GM_NORMAL_EXPRESSIONS,
    ...GM_COMBAT_EXPRESSIONS,
]);

export const GM_EXPRESSION_ALIASES = Object.freeze({
    dramatic: 'shocked',
    mischievous: 'smug',
    battle: 'combat-ready',
});

// Single-pass fallback order strictly inside the elected outfit family.
// A missing slot inside a genre family resolves to another face from that
// same family, never to classic base art.
export const GM_EXPRESSION_FALLBACK_ORDER = Object.freeze({
    neutral: Object.freeze(['neutral']),
    pleased: Object.freeze(['pleased', 'laughing', 'proud', 'smug', 'neutral']),
    smug: Object.freeze(['smug', 'proud', 'pleased', 'laughing', 'neutral']),
    flustered: Object.freeze(['flustered', 'worried', 'shocked', 'wince', 'neutral']),
    worried: Object.freeze(['worried', 'wince', 'shocked', 'grim', 'neutral']),
    shocked: Object.freeze(['shocked', 'worried', 'flustered', 'wince', 'grim', 'neutral']),
    wince: Object.freeze(['wince', 'worried', 'grim', 'neutral']),
    grim: Object.freeze(['grim', 'mourning', 'worried', 'neutral']),
    laughing: Object.freeze(['laughing', 'pleased', 'smug', 'proud', 'neutral']),
    thinking: Object.freeze(['thinking', 'neutral']),
    proud: Object.freeze(['proud', 'smug', 'pleased', 'neutral']),
    mourning: Object.freeze(['mourning', 'grim', 'worried', 'neutral']),
    'combat-ready': Object.freeze(['combat-ready', 'grim', 'proud', 'neutral']),
    'combat-struck': Object.freeze(['combat-struck', 'wince', 'grim', 'worried', 'combat-ready', 'neutral']),
});

export const HOUSE_GM_BASE_WEARING = Object.freeze({
    beau: 'a dark tailored butler coat and waistcoat over a crisp white shirt, slightly crooked dark bow tie, dark trousers, polished shoes, and a single white right glove',
    bella: 'a crisp dark household jacket and tailored skirt or trousers over a white blouse with a neat dark ribbon at the collar, and a single white right glove',
    'mecha-kris': 'a compact bronze-and-slate android chassis with oversized dark-green glasses, a glowing cyan neck seam, and visible glowing cyan cooling rib fans',
});

// Image prompts only. Mecha-Kris's outfits say nothing about his body or face,
// so a prompt without a reference image needs this to draw him as himself.
// Taken from his Home card and the approved classic sprite.
export const HOUSE_GM_LOOK = Object.freeze({
    'mecha-kris': 'Mecha-Kris is a man (he/him): a short, very chubby young adult male android about 147 cm tall, with a soft flat male chest, a pudgy belly, wide hips and thick thighs. His face is warm medium-brown human skin with soft boyish features and a small heart-shaped birthmark on his forehead, framed by messy shoulder-length black hair in loose clumps with long bangs and huge dark-green rounded rectangular glasses. Below the face he is a machine: a bronze mechanical neck with four glowing cyan light bars, smooth warm-brown synthetic skin with visible articulated joints at the wrists and elbows, bronze mechanical hands with tiny cyan-lit knuckles, glowing cyan cooling fans in vents along his ribs, and mechanical ankles.',
});

const HOUSE_GM_CLASSIC_CLOTHES = Object.freeze({
    'mecha-kris': 'a baggy forest-green pullover hoodie with the sleeves pushed up, loose charcoal trousers cropped above his mechanical ankles, and chunky dark-green trainers',
});

function entry(wearing, opts = {}) {
    return Object.freeze({
        wearing,
        aliasBase: opts.aliasBase === true,
    });
}

// Sixteen bundled genres x three House GMs. Cosy Mystery aliases Beau and
// Bella to their classic household attire while Mecha-Kris gets a village knit.
export const HOUSE_GM_GENRE_WARDROBE = Object.freeze({
    'cosmic-horror': Object.freeze({
        beau: entry('a weathered sea-slate 1920s wool greatcoat over a dark fisherman knit jumper, dark wool trousers, laced boots, and a single white right glove'),
        bella: entry('a structured charcoal-ink 1920s wool capelet coat with a silver crescent-and-compass collar pin, dark tailored trousers, laced boots, and a single white right glove'),
        'mecha-kris': entry('a cropped forest-green fisherman knit jumper, dark wool trousers, sturdy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'cosy-mystery': Object.freeze({
        beau: entry(HOUSE_GM_BASE_WEARING.beau, { aliasBase: true }),
        bella: entry(HOUSE_GM_BASE_WEARING.bella, { aliasBase: true }),
        'mecha-kris': entry('a cropped warm sage-green chunky cable-knit cardigan over a cream short-collar blouse with a brass collar pin, dark trousers, sturdy shoes, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    cyberpunk: Object.freeze({
        beau: entry('a graphite-charcoal cyberpunk rain shell jacket with a slanted cyan zipper, dark techwear cargo trousers, street boots, and a single white cyber-tactical right glove'),
        bella: entry('a matte-black tailored cyberpunk storm coat with a smoked shoulder yoke and turquoise light strips, dark technical trousers, mid-calf boots, and a single white right glove'),
        'mecha-kris': entry('a cropped forest-green cyberpunk tactical hoodie with amber cable tabs, dark techwear trousers, insulated trainers, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'dark-fantasy': Object.freeze({
        beau: entry('a charcoal-iron brigandine vest over a dark slate tunic with a scarred steel shoulder pauldron, dark trousers, worn boots, and a single white right glove'),
        bella: entry('an obsidian-black belted inquisitor longcoat with tarnished-silver shoulder plates and collar clasp, dark trousers, tall armoured boots, and a single white right glove'),
        'mecha-kris': entry('a cropped dark iron-grey quilted surcoat with a lowered dark-pine hood, dark trousers, heavy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'gothic-horror': Object.freeze({
        beau: entry('a charcoal-black Victorian frock coat with dark crimson-oxblood velvet cuffs, dark waistcoat, tailored trousers, polished boots, and a single white right glove'),
        bella: entry('a high-collared jet-black Victorian mourning coat-dress with a silver filigree throat brooch, dark pleated skirt over boots, and a single white right glove'),
        'mecha-kris': entry('a cropped dark pine-velvet Victorian spencer jacket over a cream jabot collar, dark trousers, laced boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'heist-caper': Object.freeze({
        beau: entry('a petrol-blue tailored cropped dinner jacket with black satin peak lapels over an open-collar black shirt, dark trousers, dress shoes, and a single white right glove'),
        bella: entry('an ivory-cream double-breasted tailored trouser suit with black satin peak lapels, sleek heels, and a single white right glove'),
        'mecha-kris': entry('a cropped glossy emerald-green satin bomber jacket with black ribbed trim, dark tailored trousers, sleek trainers, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'high-fantasy': Object.freeze({
        beau: entry('a midnight-navy and antique-gold heraldic doublet with a single gold-trimmed shoulder mantle, dark breeches, tall leather boots, and a single white right glove'),
        bella: entry('an ivory and forest-teal court-mage surcoat with gold trim and shoulder clasps, dark trousers, tall boots, and a single white right glove'),
        'mecha-kris': entry('a cropped moss-green quilted gambeson with antique-gold edging, dark utility trousers, sturdy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'noir-detective': Object.freeze({
        beau: entry('a rumpled warm tobacco-brown 1940s double-breasted trench coat over a cream dress shirt and loose tie, dark trousers, dress shoes, and a single white right glove'),
        bella: entry('a tailored cool slate-grey belted 1940s trench coat with dark horn buttons and crisp storm flaps, dark trousers, heeled oxfords, and a single white right glove'),
        'mecha-kris': entry('a cropped olive-drab 1940s waterproof macintosh jacket, dark trousers, sturdy shoes, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'pirate-seas': Object.freeze({
        beau: entry('a salt-weathered navy captain frock coat over an ivory linen shirt and dark crimson-rust waist sash, dark breeches, tall sea boots, and a single white right glove'),
        bella: entry('a tailored charcoal-black and antique-gold privateer officer coat with an ivory stock cravat, dark trousers, tall sea boots, and a single white right glove'),
        'mecha-kris': entry('a cropped weathered sea-green canvas deckhand jacket over a striped jersey top, dark deck trousers, sturdy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'post-apocalypse': Object.freeze({
        beau: entry('a patched charcoal-brown leather field jacket with an olive canvas shoulder strap, dark utility trousers, scuffed boots, and a single white right glove'),
        bella: entry('a dark olive-slate belted tactical duster coat with crisp shoulder tabs, dark field trousers, rugged boots, and a single white right glove'),
        'mecha-kris': entry('a cropped olive-drab salvaged utility vest with amber hazard trim, dark patched trousers, heavy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'space-opera': Object.freeze({
        beau: entry('a cobalt-navy starship officer tunic with silver-cyan piping and chest insignia, dark dress trousers, tall flight boots, and a single white right glove'),
        bella: entry('a crisp white and obsidian-black fleet commander high-collar tunic with silver trim, dark trousers, sleek boots, and a single white right glove'),
        'mecha-kris': entry('a cropped dark teal starship flight jacket with amber mission patches, dark flight trousers, sturdy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    steampunk: Object.freeze({
        beau: entry('a russet-brown leather-trimmed waistcoat over a rolled-sleeve ivory shirt with a brass-buckled harness and goggles, dark trousers, laced boots, and a single white right glove'),
        bella: entry('a dark navy-indigo and burnished-brass double-breasted airship tailcoat with a high cream collar, dark riding trousers, tall boots, and a single white right glove'),
        'mecha-kris': entry('a cropped dark olive-leather mechanic bolero jacket with brass rivets, dark utility trousers, sturdy boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'survival-wilderness': Object.freeze({
        beau: entry('a forest-pine waxed canvas field parka with lowered hood over a warm knit layer, dark field trousers, hiking boots, and a single white right glove'),
        bella: entry('a tailored dark charcoal-bark weatherproof explorer field jacket, dark outdoor trousers, rugged boots, and a single white right glove'),
        'mecha-kris': entry('a cropped warm moss-green insulated puffer vest over a dark thermal top, dark outdoor trousers, hiking boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'urban-fantasy': Object.freeze({
        beau: entry('a deep ink-indigo denim biker jacket over a dark charcoal henley tee with a silver crescent pin, dark trousers, laced boots, and a single white right glove'),
        bella: entry('a structured dark oxblood-plum tailored longline city blazer over a dark blouse, dark trousers, ankle boots, and a single white right glove'),
        'mecha-kris': entry('a cropped ivy-green varsity jacket with dark slate sleeves and cream-and-gold knit trim, dark trousers, street trainers, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    'weird-west': Object.freeze({
        beau: entry('a dusty tan canvas frontier duster coat over a dark slate vest and turquoise bolo tie, dark riding trousers, western boots, and a single white right glove'),
        bella: entry('a jet-black tailored western riding jacket with ivory piping, dark riding trousers, polished western boots, and a single white right glove'),
        'mecha-kris': entry('a cropped sage-green suede frontier vest with antique-brass studs over a cream shirt, dark trousers, western boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
    wuxia: Object.freeze({
        beau: entry('a flowing slate-blue and off-white martial scholar cross-collar robe with a dark waist sash, dark trousers, cloth martial boots, and a single white right glove'),
        bella: entry('a crisp white and deep jade-teal high-collar martial robe with silver cloud-scroll trim and dark silk sash, dark martial boots, and a single white right glove'),
        'mecha-kris': entry('a cropped deep jade-green short martial vest with antique-gold frog clasps, dark martial trousers, cloth boots, exposed bronze mechanical neck and forearms, and glowing cyan rib fans'),
    }),
});

export const GENRE_WARDROBE_KEYS = Object.freeze(Object.keys(HOUSE_GM_GENRE_WARDROBE));

// Curated public setting cues used only for unlocked custom drafts when
// scoring a player-authored title and pitch.
export const GENRE_WARDROBE_CUES = Object.freeze({
    'cosmic-horror': Object.freeze(['eldritch', 'lighthouse', 'arkham', 'innsmouth', 'cult', 'abyss', 'non-euclidean', 'tidepool', '1920s']),
    'cosy-mystery': Object.freeze(['village', 'parish', 'teahouse', 'manor', 'vicar', 'bakehouse', 'cottage', 'tea room', 'garden party']),
    cyberpunk: Object.freeze(['neon', 'chrome', 'megacorp', 'cyberware', 'netrunner', 'arcology', 'alleyway', 'synth', 'hacker', 'deck']),
    'dark-fantasy': Object.freeze(['ashen', 'blight', 'inquisitor', 'cursed', 'witch hunter', 'ossuary', 'blood moon', 'grimdark', 'catacomb']),
    'gothic-horror': Object.freeze(['victorian', 'vampire', 'cathedral', 'crypt', 'candlelit', 'gaslight', 'abbey', 'haunted manor', 'fogbound']),
    'heist-caper': Object.freeze(['vault', 'gala', 'heist', 'casino', 'con artist', 'forger', 'black tie', 'museum', 'jewel thief']),
    'high-fantasy': Object.freeze(['kingdom', 'dragon', 'citadel', 'paladin', 'elven', 'sorcerer', 'tavern', 'quest', 'archmage']),
    'noir-detective': Object.freeze(['detective', 'precinct', 'trenchcoat', 'private eye', 'jazz club', '1940s', 'femme fatale', 'alley', 'dame']),
    'pirate-seas': Object.freeze(['pirate', 'galleon', 'privateer', 'buccaneer', 'archipelago', 'cutlass', 'corsair', 'shipwreck', 'brigantine']),
    'post-apocalypse': Object.freeze(['wasteland', 'scavenger', 'bunker', 'fallout', 'raider', 'ruined highway', 'radiation', 'scrapyard', 'convoy']),
    'space-opera': Object.freeze(['starship', 'orbital', 'nebula', 'galactic', 'armada', 'hyperdrive', 'starport', 'colony', 'admiral']),
    steampunk: Object.freeze(['airship', 'clockwork', 'brass', 'dirigible', 'aether', 'steamworks', 'boiler', 'foundry', 'automaton']),
    'survival-wilderness': Object.freeze(['wilderness', 'frostbite', 'tundra', 'backcountry', 'blizzard', 'expedition', 'campfire', 'ridge', 'taiga']),
    'urban-fantasy': Object.freeze(['subway', 'arcane district', 'midnight city', 'warded', 'hidden market', 'fae court', 'neon ward', 'rooftop']),
    'weird-west': Object.freeze(['frontier', 'saloon', 'sheriff', 'canyon', 'six-shooter', 'ghost town', 'stagecoach', 'outlaw', 'mesa']),
    wuxia: Object.freeze(['jianghu', 'sect', 'martial', 'jade court', 'bamboo', 'inner qi', 'swordsman', 'pavilion', 'scroll']),
});

export function isHouseGmIdentity(gmOrId) {
    if (typeof gmOrId === 'string') return HOUSE_GM_IDS.includes(gmOrId.trim().toLowerCase());
    if (!gmOrId || typeof gmOrId !== 'object') return false;
    if (gmOrId.kind && gmOrId.kind !== 'bundled' && gmOrId.kind !== 'house') return false;
    const id = String(gmOrId.id ?? '').trim().toLowerCase();
    return HOUSE_GM_IDS.includes(id);
}

export function normaliseGmExpression(expression) {
    const raw = String(expression ?? '').trim().toLowerCase();
    if (!raw) return 'neutral';
    const mapped = GM_EXPRESSION_ALIASES[raw] ?? raw;
    return GM_EXPRESSION_SLOTS.includes(mapped) ? mapped : 'neutral';
}

export function houseGmBaseWearing(gmId) {
    return isHouseGmIdentity(gmId) ? HOUSE_GM_BASE_WEARING[gmId] : null;
}

// What an image prompt says a house GM looks like in one outfit, or null
// when the GM keeps the older wearing-only description.
export function houseGmPromptLook(gmId, genreKey = '') {
    const look = isHouseGmIdentity(gmId) ? HOUSE_GM_LOOK[gmId] : null;
    if (!look) return null;
    const wearing = (genreKey ? wardrobeEntryFor(gmId, genreKey)?.wearing : null) || HOUSE_GM_CLASSIC_CLOTHES[gmId];
    return `${look} He is wearing ${wearing}`;
}

export function wardrobeEntryFor(gmId, genreKey) {
    if (!isHouseGmIdentity(gmId)) return null;
    const row = HOUSE_GM_GENRE_WARDROBE[String(genreKey ?? '')];
    return row ? (row[gmId] ?? null) : null;
}

export function isClassicAliasOutfit(gmId, genreKey) {
    return wardrobeEntryFor(gmId, genreKey)?.aliasBase === true;
}

export function wardrobeCueForGenre(genreKey) {
    const key = String(genreKey ?? '');
    if (!HOUSE_GM_GENRE_WARDROBE[key]) return null;
    return {
        genre: key,
        beau: HOUSE_GM_GENRE_WARDROBE[key].beau.wearing,
        bella: HOUSE_GM_GENRE_WARDROBE[key].bella.wearing,
        'mecha-kris': HOUSE_GM_GENRE_WARDROBE[key]['mecha-kris'].wearing,
    };
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasPhrase(haystack, phrase) {
    const clean = String(phrase ?? '').trim().toLowerCase();
    if (!clean) return false;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(clean)}([^a-z0-9]|$)`, 'i');
    return re.test(haystack);
}

/**
 * Resolve the cosmetic wardrobe genre key for a campaign.
 * Bundled and locked scenarios always use their primary genre.
 * Unlocked custom drafts score the public player-authored title and pitch
 * (5 pts exact genre title/slug phrase, 3 pts per curated setting cue,
 * 1 pt per genre toneWord capped at 3). Winner needs >= 5 pts and >= 2 pts lead.
 */
export function resolveWardrobeGenre({ genre, locked = true, title = '', pitch = '', genres = null } = {}) {
    const fallback = HOUSE_GM_GENRE_WARDROBE[genre] ? genre : null;
    if (locked || !fallback) return fallback;
    const haystack = `${String(title ?? '')}\n${String(pitch ?? '')}`.toLowerCase();
    if (!haystack.trim()) return fallback;

    const genreList = Array.isArray(genres) ? genres : [];
    const byId = new Map(genreList.map(g => [g.id, g]));
    let bestId = null;
    let bestScore = 0;
    let secondScore = 0;

    for (const id of GENRE_WARDROBE_KEYS) {
        const meta = byId.get(id);
        let score = 0;
        const slugPhrase = id.replace(/-/g, ' ');
        const titlePhrase = meta?.title ? String(meta.title).toLowerCase() : '';
        if (hasPhrase(haystack, id) || hasPhrase(haystack, slugPhrase) || (titlePhrase && hasPhrase(haystack, titlePhrase))) {
            score += 5;
        }
        const cues = GENRE_WARDROBE_CUES[id] ?? [];
        for (const cue of cues) {
            if (hasPhrase(haystack, cue)) score += 3;
        }
        const toneWords = Array.isArray(meta?.toneWords) ? meta.toneWords : [];
        let tonePts = 0;
        for (const word of toneWords) {
            if (tonePts >= 3) break;
            if (hasPhrase(haystack, word)) {
                tonePts += 1;
                score += 1;
            }
        }
        if (score > bestScore) {
            secondScore = bestScore;
            bestScore = score;
            bestId = id;
        } else if (score > secondScore) {
            secondScore = score;
        }
    }

    if (bestId && bestScore >= 5 && (bestScore - secondScore) >= 2) {
        return bestId;
    }
    return fallback;
}
