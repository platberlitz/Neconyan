// These literals have been inventoried in the pinned stock and generated replacement
// templates. Their key space is separate from chat, agent names and picker captions.
// Fallback retains the exact case, punctuation and HTML entity spelling of the template.

// Everyday words, so they are captions on the Quest Log card only.
const questLog = 'cc9799b4-d028-4092-a340-062a62dd4292';
const labels = {
    "goal": (translate, scriptId) => scriptId === questLog ? translate('Goal', 'scoped.regex_display.quest_goal') : null,
    "done": (translate, scriptId) => scriptId === questLog ? translate('Done', 'scoped.regex_display.quest_done') : null,
    "left": (translate, scriptId) => scriptId === questLog ? translate('Left', 'scoped.regex_display.quest_left') : null,
    "outcome": (translate, scriptId) => scriptId === questLog ? translate('Outcome', 'scoped.regex_display.quest_outcome') : null,
    "from": (translate, scriptId) => scriptId === questLog ? translate('From', 'scoped.regex_display.quest_from') : null,
    "active": (translate, scriptId) => scriptId === questLog ? translate('Active', 'scoped.regex_display.quest_active') : null,
    "finished": (translate, scriptId) => scriptId === questLog ? translate('Finished', 'scoped.regex_display.quest_finished') : null,
    "failed": (translate, scriptId) => scriptId === questLog ? translate('Failed', 'scoped.regex_display.quest_failed') : null,
    "context": translate => translate("Context", 'scoped.regex_display.context'),
    "world": translate => translate("World", 'scoped.regex_display.world'),
    "severity": translate => translate("Severity", 'scoped.regex_display.severity'),
    "note": translate => translate("Note", 'scoped.regex_display.note'),
    "also know": translate => translate("Also Know", 'scoped.regex_display.also-know'),
    "source": translate => translate("Source", 'scoped.regex_display.source'),
    "perception": translate => translate("Perception", 'scoped.regex_display.perception'),
    "direction": translate => translate("Direction", 'scoped.regex_display.direction'),
    "cause": translate => translate("Cause", 'scoped.regex_display.cause'),
    "description": translate => translate("Description", 'scoped.regex_display.description'),
    "basics": translate => translate("Basics", 'scoped.regex_display.basics'),
    "appearance": translate => translate("Appearance", 'scoped.regex_display.appearance'),
    "personality": translate => translate("Personality", 'scoped.regex_display.personality'),
    "background": translate => translate("Background", 'scoped.regex_display.background'),
    "relationships": translate => translate("Relationships", 'scoped.regex_display.relationships'),
    "history": translate => translate("History", 'scoped.regex_display.history'),
    "ties": translate => translate("Ties", 'scoped.regex_display.ties'),
    "relationship": translate => translate("Relationship", 'scoped.regex_display.relationship'),
    "to": translate => translate("to", 'scoped.regex_display.to'),
    "what will you do?": translate => translate("What will you do?", 'scoped.regex_display.what-will-you-do'),
    "choose": translate => translate("Choose", 'scoped.regex_display.choose'),
    "choose your next action": translate => translate("Choose your next action", 'scoped.regex_display.choose-your-next-action'),
    "choose the next direction": translate => translate("Choose the next direction", 'scoped.regex_display.choose-the-next-direction'),
    "parallel": translate => translate("Parallel", 'scoped.regex_display.parallel'),
    "off-screen": translate => translate("Off-Screen", 'scoped.regex_display.off-screen'),
    "scene 1": translate => translate("Scene 1", 'scoped.regex_display.scene-1'),
    "scene 2": translate => translate("Scene 2", 'scoped.regex_display.scene-2'),
    "scene 3": translate => translate("Scene 3", 'scoped.regex_display.scene-3'),
    "route": translate => translate("Route", 'scoped.regex_display.route'),
    "route progress": translate => translate("Route Progress", 'scoped.regex_display.route-progress'),
    "heart": translate => translate("Heart", 'scoped.regex_display.heart'),
    "trust": translate => translate("Trust", 'scoped.regex_display.trust'),
    "wants": translate => translate("Wants", 'scoped.regex_display.wants'),
    "guard": translate => translate("Guard", 'scoped.regex_display.guard'),
    "likes": translate => translate("Likes", 'scoped.regex_display.likes'),
    "dislikes": translate => translate("Dislikes", 'scoped.regex_display.dislikes'),
    "tell": translate => translate("Tell", 'scoped.regex_display.tell'),
    "unsaid": translate => translate("Unsaid", 'scoped.regex_display.unsaid'),
    "tap to read": translate => translate("tap to read", 'scoped.regex_display.tap-to-read'),
    "keepsake memory": translate => translate("Keepsake Memory", 'scoped.regex_display.keepsake-memory'),
    "would say yes to": translate => translate("Would Say Yes To", 'scoped.regex_display.would-say-yes-to'),
    "turning point": translate => translate("Turning Point", 'scoped.regex_display.turning-point'),
    "next threshold": translate => translate("Next Threshold", 'scoped.regex_display.next-threshold'),
    "affection": translate => translate("Affection", 'scoped.regex_display.affection'),
    "condition": translate => translate("Condition", 'scoped.regex_display.condition'),
    "change": translate => translate("Change", 'scoped.regex_display.change'),
    "chatroom": translate => translate("Chatroom", 'scoped.regex_display.chatroom'),
    "style": translate => translate("Style", 'scoped.regex_display.style'),
    "live": translate => translate("Live", 'scoped.regex_display.live'),
    "replying to": translate => translate("replying to", 'scoped.regex_display.replying-to'),
    "you": translate => translate("you", 'scoped.regex_display.you'),
    "poll": translate => translate("Poll", 'scoped.regex_display.poll'),
    "by": translate => translate("by", 'scoped.regex_display.by'),
    "tap an option to vote": translate => translate("tap an option to vote", 'scoped.regex_display.tap-an-option-to-vote'),
    "put this vote in the chatroom reply box": translate => translate("Put this vote in the chatroom reply box", 'scoped.regex_display.put-this-vote-in-the-chatroom-reply-box'),
    "position map": translate => translate("Position map", 'scoped.regex_display.position-map'),
    "in scene": translate => translate("In scene", 'scoped.regex_display.in-scene'),
    "nearby": translate => translate("Nearby", 'scoped.regex_display.nearby'),
    "away": translate => translate("Away", 'scoped.regex_display.away'),
    "recent moves": translate => translate("Recent moves", 'scoped.regex_display.recent-moves'),
    "unknown": translate => translate("Unknown", 'scoped.regex_display.unknown'),
    "scene wardrobe": translate => translate("Scene wardrobe", 'scoped.regex_display.scene-wardrobe'),
    "visual map": translate => translate("Visual map", 'scoped.regex_display.visual-map'),
    "trail": translate => translate("Trail", 'scoped.regex_display.trail'),
    "you are here": translate => translate("You are here", 'scoped.regex_display.you-are-here'),
    "character": translate => translate("Character", 'scoped.regex_display.character'),
    "far away": translate => translate("Far away", 'scoped.regex_display.far-away'),
    "vitals": translate => translate("Vitals", 'scoped.regex_display.vitals'),
    "critical": (translate, scriptId) => scriptId === 'memory-shard-tag-critical'
        ? translate('Critical', 'scoped.regex_display.memory_critical')
        : translate('Critical', 'scoped.regex_display.critical'),
    "low": translate => translate("Low", 'scoped.regex_display.low'),
    "fair": translate => translate("Fair", 'scoped.regex_display.fair'),
    "good": translate => translate("Good", 'scoped.regex_display.good'),
    "no vitals to show yet": translate => translate("No vitals to show yet", 'scoped.regex_display.no-vitals-to-show-yet'),
    "plot compass": translate => translate("Plot Compass", 'scoped.regex_display.plot-compass'),
    "story bearings": translate => translate("Story Bearings", 'scoped.regex_display.story-bearings'),
    "where we are": translate => translate("Where we are", 'scoped.regex_display.where-we-are'),
    "possible developments": translate => translate("Possible developments", 'scoped.regex_display.possible-developments'),
    "next move": translate => translate("Next move", 'scoped.regex_display.next-move'),
    "consolidated chronicle": translate => translate("Consolidated Chronicle", 'scoped.regex_display.consolidated-chronicle'),
    "master memory shard": translate => translate("Master Memory Shard", 'scoped.regex_display.master-memory-shard'),
    "story chronicle": translate => translate("Story Chronicle", 'scoped.regex_display.story-chronicle'),
    "memory shard": translate => translate("Memory Shard", 'scoped.regex_display.memory-shard'),
    "major": translate => translate("Major", 'scoped.regex_display.major'),
    "moderate": translate => translate("Moderate", 'scoped.regex_display.moderate'),
    "full stat block": translate => translate("Full Stat Block", 'scoped.regex_display.full-stat-block'),
    "level up report": translate => translate("Level Up Report", 'scoped.regex_display.level-up-report'),
    "level up confirmed": translate => translate("Level Up Confirmed", 'scoped.regex_display.level-up-confirmed'),
    "progress": translate => translate("Progress", 'scoped.regex_display.progress'),
    "motif": translate => translate("Motif", 'scoped.regex_display.motif'),
    "return": translate => translate("return", 'scoped.regex_display.return'),
    "unfurl": translate => translate("unfurl", 'scoped.regex_display.unfurl'),
    "accrued meaning": translate => translate("Accrued Meaning", 'scoped.regex_display.accrued-meaning'),
    "where seen": translate => translate("Where seen", 'scoped.regex_display.where-seen'),
    "thin place": translate => translate("Thin Place", 'scoped.regex_display.thin-place'),
    "pass through": translate => translate("pass through", 'scoped.regex_display.pass-through'),
    "what leaks through": translate => translate("What Leaks Through", 'scoped.regex_display.what-leaks-through'),
    "omen": translate => translate("Omen", 'scoped.regex_display.omen'),
    "divine": translate => translate("divine", 'scoped.regex_display.divine'),
    "the reading": translate => translate("The Reading", 'scoped.regex_display.the-reading'),
    "portent": translate => translate("Portent", 'scoped.regex_display.portent'),
    "thread": translate => translate("Thread", 'scoped.regex_display.thread'),
    "trace": translate => translate("trace", 'scoped.regex_display.trace'),
    "the bond’s form": translate => translate("The Bond’s Form", 'scoped.regex_display.the-bonds-form'),
    "pull": translate => translate("Pull", 'scoped.regex_display.pull'),
    "the clock is lying": translate => translate("The Clock Is Lying", 'scoped.regex_display.the-clock-is-lying'),
    "what clocks claim": translate => translate("what clocks claim", 'scoped.regex_display.what-clocks-claim'),
    "what is true": translate => translate("what is true", 'scoped.regex_display.what-is-true'),
    "effects": translate => translate("Effects", 'scoped.regex_display.effects'),
    "appraise": translate => translate("appraise", 'scoped.regex_display.appraise'),
    "current disposition": translate => translate("Current Disposition", 'scoped.regex_display.current-disposition'),
    "provenance": translate => translate("Provenance", 'scoped.regex_display.provenance'),
    "affliction": translate => translate("Affliction", 'scoped.regex_display.affliction'),
    "diagnose": translate => translate("diagnose", 'scoped.regex_display.diagnose'),
    "the condition": translate => translate("The Condition", 'scoped.regex_display.the-condition'),
    "course": translate => translate("Course", 'scoped.regex_display.course'),
    "owed to the strange": translate => translate("Owed to the Strange", 'scoped.regex_display.owed-to-the-strange'),
    "audit": translate => translate("audit", 'scoped.regex_display.audit'),
    "what is owed": translate => translate("What Is Owed", 'scoped.regex_display.what-is-owed'),
    "terms": translate => translate("Terms", 'scoped.regex_display.terms'),
    "rumor": translate => translate("Rumor", 'scoped.regex_display.rumor'),
    "overhear": translate => translate("overhear", 'scoped.regex_display.overhear'),
    "as currently told": translate => translate("As Currently Told", 'scoped.regex_display.as-currently-told'),
    "drift": translate => translate("Drift", 'scoped.regex_display.drift'),
    "the department of small miracles": translate => translate("The Department of Small Miracles", 'scoped.regex_display.the-department-of-small-miracles'),
    "bureau of notable impossibilities · form 88-b · filed in triplicate": translate => translate("Bureau of Notable Impossibilities · Form 88-B · filed in triplicate", 'scoped.regex_display.bureau-of-notable-impossibilities-form-88-b-filed-in-triplicate'),
    "certificate of miracle": translate => translate("Certificate of Miracle", 'scoped.regex_display.certificate-of-miracle'),
    "this is to certify that the occurrence known as": translate => translate("This is to certify that the occurrence known as", 'scoped.regex_display.this-is-to-certify-that-the-occurrence-known-as'),
    "is hereby entered in the register as": translate => translate("is hereby entered in the Register as", 'scoped.regex_display.is-hereby-entered-in-the-register-as'),
    "in recognition of": translate => translate("in recognition of", 'scoped.regex_display.in-recognition-of'),
    "clerk’s remarks": translate => translate("Clerk’s remarks", 'scoped.regex_display.clerks-remarks'),
    "clerk of small miracles": translate => translate("Clerk of Small Miracles", 'scoped.regex_display.clerk-of-small-miracles'),
    "certified": translate => translate("Certified", 'scoped.regex_display.certified'),
    "no appeals on wednesdays": translate => translate("no appeals on Wednesdays", 'scoped.regex_display.no-appeals-on-wednesdays'),
    "retain counterfoil": translate => translate("Retain Counterfoil", 'scoped.regex_display.retain-counterfoil'),
    "office hours unknowable": translate => translate("Office Hours Unknowable", 'scoped.regex_display.office-hours-unknowable'),
    "thought cabinet": translate => translate("Thought Cabinet", 'scoped.regex_display.thought-cabinet'),
    "open drawer": translate => translate("open drawer", 'scoped.regex_display.open-drawer'),
    "tenancy report": translate => translate("Tenancy Report", 'scoped.regex_display.tenancy-report'),
    "furniture may shift in transit": translate => translate("Furniture may shift in transit", 'scoped.regex_display.furniture-may-shift-in-transit'),
    "the committee has the floor": translate => translate("the committee has the floor", 'scoped.regex_display.the-committee-has-the-floor'),
    "minutes were taken, then lost": translate => translate("Minutes were taken, then lost", 'scoped.regex_display.minutes-were-taken-then-lost'),
    "the becoming": translate => translate("The Becoming", 'scoped.regex_display.the-becoming'),
    "try it on": translate => translate("try it on", 'scoped.regex_display.try-it-on'),
    "evidence": translate => translate("Evidence", 'scoped.regex_display.evidence'),
    "the coat remembers every shoulder": translate => translate("The coat remembers every shoulder", 'scoped.regex_display.the-coat-remembers-every-shoulder'),
    "the corridor": translate => translate("The Corridor", 'scoped.regex_display.the-corridor'),
    "the hallway offers": translate => translate("the hallway offers", 'scoped.regex_display.the-hallway-offers'),
    "one is ajar": translate => translate("one is ajar", 'scoped.regex_display.one-is-ajar'),
    "the almanac": translate => translate("The Almanac", 'scoped.regex_display.the-almanac'),
    "records office copy": translate => translate("records office copy", 'scoped.regex_display.records-office-copy'),
    "compiled by the clerk · disputes take the usual form": translate => translate("Compiled by the clerk · disputes take the usual form", 'scoped.regex_display.compiled-by-the-clerk-disputes-take-the-usual-form'),
    "a season turns": translate => translate("A Season Turns", 'scoped.regex_display.a-season-turns'),
    "the world adjusts its opinion": translate => translate("The world adjusts its opinion", 'scoped.regex_display.the-world-adjusts-its-opinion'),
    "meanwhile": translate => translate("Meanwhile", 'scoped.regex_display.meanwhile'),
    "peer": translate => translate("peer", 'scoped.regex_display.peer'),
    "impossibly": translate => translate("Impossibly", 'scoped.regex_display.impossibly'),
    "the four winds": translate => translate("The Four Winds", 'scoped.regex_display.the-four-winds'),
    "choose a weather": translate => translate("choose a weather", 'scoped.regex_display.choose-a-weather'),
    "north": translate => translate("North", 'scoped.regex_display.north'),
    "south": translate => translate("South", 'scoped.regex_display.south'),
    "east": translate => translate("East", 'scoped.regex_display.east'),
    "west": translate => translate("West", 'scoped.regex_display.west'),
    "census record": translate => translate("Census Record", 'scoped.regex_display.census-record'),
    "resident": translate => translate("Resident", 'scoped.regex_display.resident'),
    "filed": translate => translate("filed", 'scoped.regex_display.filed'),
    "identity": translate => translate("Identity", 'scoped.regex_display.identity'),
    "strangeness": translate => translate("Strangeness", 'scoped.regex_display.strangeness'),
    "manner": translate => translate("Manner", 'scoped.regex_display.manner'),
    "the census is never wrong · corrections are filed as weather": translate => translate("The census is never wrong · corrections are filed as weather", 'scoped.regex_display.the-census-is-never-wrong-corrections-are-filed-as-weather'),
    "lodger": translate => translate("Lodger", 'scoped.regex_display.lodger'),
    "filed, provisionally": translate => translate("filed, provisionally", 'scoped.regex_display.filed-provisionally'),
    "passerby": translate => translate("Passerby", 'scoped.regex_display.passerby'),
    "noted in passing": translate => translate("noted in passing", 'scoped.regex_display.noted-in-passing'),
    "who": translate => translate("Who", 'scoped.regex_display.who'),
    "seen": translate => translate("Seen", 'scoped.regex_display.seen'),
    "reclassification": translate => translate("Reclassification", 'scoped.regex_display.reclassification'),
    "approved": translate => translate("Approved", 'scoped.regex_display.approved'),
    "objections may be raised at the office, which does not exist": translate => translate("Objections may be raised at the office, which does not exist", 'scoped.regex_display.objections-may-be-raised-at-the-office-which-does-not-exist'),
    "sighting": translate => translate("Sighting", 'scoped.regex_display.sighting'),
    "record amended": translate => translate("Record Amended", 'scoped.regex_display.record-amended'),
    "initialed, illegibly": translate => translate("initialed, illegibly", 'scoped.regex_display.initialed-illegibly'),
};

const spellings = [...Object.keys(labels), "the bond's form", "clerk's remarks", 'clerk&apos;s remarks'];
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternatives = spellings.sort((a, b) => b.length - a.length).map(escapePattern).join('|');
// Prefer full frames and keep any surrounding glyphs, punctuation and captures intact.
const displayLabelPattern = new RegExp(alternatives, 'giu');

export function localizeDisplayLabel(source, translate, scriptId) {
    const key = source.toLowerCase().replace(/&apos;|'/g, '’');
    if (!Object.hasOwn(labels, key)) return source;
    const result = labels[key]((english, id) => {
        const localized = translate(english, id);
        return localized === english || typeof localized !== 'string' ? source : localized;
    }, scriptId);
    return result ?? source;
}

const voidElements = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const rawElements = new Set(['script', 'style', 'iframe', 'textarea']);

// Pair complete macros, including nested ones. An unmatched opener in user
// text must not swallow the next card's tags or captions.
function macroEnds(markup) {
    if (!markup.includes('{{')) return null;
    const ends = new Map();
    const opens = [];
    for (const match of markup.matchAll(/\{\{|\}\}/g)) {
        if (match[0] === '{{') opens.push(match.index);
        else if (opens.length) ends.set(opens.pop(), match.index + 2);
    }
    return ends;
}

// The host renders Markdown after projection. Only paired code delimiters hide
// tags here. Cache failed searches so repeated literal openers stay inexpensive.
function markdownCodeEnd(markup, token, missing) {
    const delimiter = token[0];
    const after = token.index + delimiter.length;
    const closingEnd = (key, pattern) => {
        if (missing.has(key)) return 0;
        pattern.lastIndex = after;
        if (pattern.exec(markup)) return pattern.lastIndex;
        missing.add(key);
        return 0;
    };
    const linePrefix = markup.slice(Math.max(0, token.index - 4), token.index);
    if (delimiter.length >= 3 && /(?:^|[\r\n]) {0,3}$/.test(linePrefix)) {
        const closingFence = new RegExp('^ {0,3}' + delimiter[0] + '{' + delimiter.length + ',}[ \\t]*\\r?$', 'gm');
        const end = closingEnd('fence:' + delimiter, closingFence);
        if (end) return end;
    }
    if (delimiter[0] !== '`') return 0;
    return closingEnd(delimiter, new RegExp('[^`]' + delimiter + '(?!`)', 'g'));
}

function* textRanges(text, offset, macros, leftEdge = true, rightEdge = true) {
    const placeholders = /\{\{|\$<(?:[^<>\s]+>)?|\$\d+/g;
    let start = 0;
    let token;
    while ((token = placeholders.exec(text))) {
        if (start < token.index) yield { start: offset + start, end: offset + token.index, leftEdge: leftEdge && !start, rightEdge: false };
        if (token[0] === '{{' && macros?.has(offset + token.index)) {
            placeholders.lastIndex = macros.get(offset + token.index) - offset;
        }
        start = placeholders.lastIndex;
    }
    if (start < text.length) yield { start: offset + start, end: offset + text.length, leftEdge: leftEdge && !start, rightEdge };
}

function* accessibleAttributes(tag, offset, macros) {
    // Consume every attribute and its whole value, including quotes and '>' in data.
    const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const match of tag.matchAll(attributes)) {
        if (!/^(?:title|aria-label)$/i.test(match[1])) continue;
        const value = match[2] ?? match[3] ?? match[4];
        if (!value) continue;
        const quoted = match[4] === undefined;
        const end = offset + match.index + match[0].length - Number(quoted);
        yield* textRanges(value, end - value.length, macros);
    }
}

export function* displayTextRanges(markup) {
    const tokens = /`+|~{3,}|<!--|<!|<\?|\{\{|\$<(?:[^<>\s]+>)?|<(\/?)([a-z][^\s/>]*)/gi;
    const tagTail = /(?:[^"'>]|"[^"]*"|'[^']*')*>/y;
    const macros = macroEnds(markup);
    const stack = [];
    const missingDelimiters = new Set();
    let leftEdge = true;
    let literalDepth = 0;
    let start = 0;
    let token;
    while ((token = tokens.exec(markup))) {
        if (token[0] === '{{' || token[0].startsWith('$<')) {
            tokens.lastIndex = macros?.get(token.index) ?? tokens.lastIndex;
            continue;
        }
        if (token[0][0] === '`' || token[0][0] === '~') {
            const end = !literalDepth && markdownCodeEnd(markup, token, missingDelimiters);
            if (!end) continue;
            if (stack.length) yield* textRanges(markup.slice(start, token.index), start, macros, leftEdge, false);
            start = tokens.lastIndex = end;
            leftEdge = false;
            continue;
        }
        if (stack.length && !literalDepth) yield* textRanges(markup.slice(start, token.index), start, macros, leftEdge);
        leftEdge = true;
        if (token[0] === '<!--') {
            const close = markup.indexOf('-->', tokens.lastIndex);
            tokens.lastIndex = close < 0 ? markup.length : close + 3;
        } else {
            const tailStart = tokens.lastIndex;
            tagTail.lastIndex = tailStart;
            const tail = tagTail.exec(markup)?.[0];
            if (!tail) return;
            tokens.lastIndex = tagTail.lastIndex;
            const name = token[2]?.toLowerCase();
            if (name && token[1]) {
                const open = stack.lastIndexOf(name);
                if (open >= 0) stack.length = open;
                if (literalDepth > stack.length) literalDepth = 0;
            } else if (name) {
                if (!literalDepth) yield* accessibleAttributes(tail, tailStart, macros);
                if (rawElements.has(name)) {
                    const close = new RegExp('</' + name + '(?=[\\s/>])[^>]*>', 'gi');
                    close.lastIndex = tokens.lastIndex;
                    tokens.lastIndex = close.exec(markup) ? close.lastIndex : markup.length;
                } else if (!voidElements.has(name)) {
                    stack.push(name);
                    if (!literalDepth && (name === 'code' || name === 'pre')) literalDepth = stack.length;
                }
            }
        }
        start = tokens.lastIndex;
    }
    if (stack.length && !literalDepth) yield* textRanges(markup.slice(start), start, macros, leftEdge);
}

export function hasCaptionBoundaries(markup, start, end, range) {
    if (markup[start - 1] === '(' && markup[end] === ')' && start > range.start && end < range.end) {
        start--;
        end++;
    } else if (end < range.end && markup[end] === ':') {
        end++;
    }
    return ((start === range.start && range.leftEdge) || /\s/.test(markup.charAt(start - 1)))
        && ((end === range.end && range.rightEdge) || /\s/.test(markup.charAt(end)));
}

export function mapDisplayLabels(markup, map) {
    let result = '';
    let copied = 0;
    for (const range of displayTextRanges(markup)) {
        const text = markup.slice(range.start, range.end);
        for (const match of text.matchAll(displayLabelPattern)) {
            const start = range.start + match.index;
            const end = start + match[0].length;
            if (!hasCaptionBoundaries(markup, start, end, range)) continue;
            result += markup.slice(copied, start) + map(match[0]);
            copied = end;
        }
    }
    return result + markup.slice(copied);
}

// A verified rule may carry an earlier caption in a capture even when its own
// catalogue word occurs in a working token. Keep this coarse signal build-only.
const proofCandidatePattern = new RegExp('(?:^|[^\\p{L}\\p{M}\\p{N}])(?:' + alternatives + ')(?![\\p{L}\\p{M}\\p{N}])', 'iu');
export function hasDisplayProofCandidate(markup) {
    for (const { start, end } of displayTextRanges(markup)) {
        if (proofCandidatePattern.test(markup.slice(start, end))) return true;
    }
    return false;
}
