/**
 * The Ideas tab's data rules: what an idea is, how much fits, how a model's reply becomes ideas
 * and what a shared file may carry. Pure helpers: no host, no DOM.
 */
import { clipBytes, utf8Bytes } from './cast-model.js';

/** UTF-8 sizes. `src/story-studio/idea-limits.js` holds the same numbers and refuses a save past them. */
export const IDEA_LIMITS = Object.freeze({
    ideas: 300,
    ideasBytes: 512 * 1024,
    titleBytes: 256,
    textBytes: 8 * 1024,
});

export const OPEN = 'open';
export const CHOSEN = 'chosen';
export const DISCARDED = 'discarded';
export const IDEA_LISTS = Object.freeze([OPEN, CHOSEN, DISCARDED]);
export const LIST_LABELS = Object.freeze({ [OPEN]: 'Open', [CHOSEN]: 'Chosen', [DISCARDED]: 'Discarded' });

export const TOPICS = Object.freeze([
    Object.freeze({ id: 'premise', label: 'Premise', hint: 'What the story is about, in a line or two.' }),
    Object.freeze({ id: 'genre', label: 'Genre and tone', hint: 'What kind of story it is and how it should feel.' }),
    Object.freeze({ id: 'goals', label: 'Goals', hint: 'What people want, and what you want from the story.' }),
    Object.freeze({ id: 'conflict', label: 'Conflict', hint: 'What stands in the way.' }),
    Object.freeze({ id: 'arcs', label: 'Arcs', hint: 'How people and things change.' }),
    Object.freeze({ id: 'endings', label: 'Endings', hint: 'Where it could all finish.' }),
]);
export const topicLabel = (id) => TOPICS.find((topic) => topic.id === id)?.label ?? '';

const KINDS = ['note', 'questions', 'alternative', 'whatif', 'development'];
export const IDEAS_FULL = 'Ideas are full. Delete some discarded ideas for good to make room.';
const MAX_QUESTIONS = 5;
const MAX_ALTERNATIVES = 4;

const isPlain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const string = (value) => (typeof value === 'string' ? value : '');
const oneLine = (value) => string(value).replace(/\s+/gu, ' ').trim();
const fold = (value) => oneLine(value).normalize('NFKC').toLocaleLowerCase();

function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return `i_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Text is kept whole: what no longer fits is reported by `ideasProblem`, never cut here. */
export function normaliseIdea(raw) {
    if (!isPlain(raw) || !string(raw.id)) return null;
    const idea = {
        ...raw,
        id: raw.id,
        kind: KINDS.includes(raw.kind) ? raw.kind : 'note',
        topic: topicLabel(raw.topic) ? raw.topic : '',
        title: oneLine(raw.title),
        text: string(raw.text).trim(),
        parentId: string(raw.parentId) || null,
        status: IDEA_LISTS.includes(raw.status) ? raw.status : OPEN,
        pinned: raw.pinned === true,
        source: raw.source === 'model' ? 'model' : 'me',
        premise: string(raw.premise).trim(),
        anchor: Number.isInteger(raw.anchor) && raw.anchor >= 0 ? raw.anchor : null,
        usedAs: (Array.isArray(raw.usedAs) ? raw.usedAs : []).filter((use) => string(use?.way)).map((use) => ({ way: use.way, at: Number(use.at) || 0 })),
        createdAt: Number(raw.createdAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
    };
    return idea.title || idea.text ? idea : null;
}

export function normaliseIdeas(raw) {
    const seen = new Set();
    const items = (isPlain(raw) && Array.isArray(raw.items) ? raw.items : []).map(normaliseIdea).filter((idea) => {
        if (!idea || seen.has(idea.id)) return false;
        seen.add(idea.id);
        return true;
    });
    return { ...(isPlain(raw) ? raw : {}), version: 1, items };
}

/** The name an idea goes by: its title, or the first line of its text. A discarded idea is sent by this name alone. */
export function ideaName(idea, bytes = 90) {
    const name = oneLine(idea?.title) || oneLine(string(idea?.text).trim().split(/[\r\n]/u, 1)[0]);
    const short = clipBytes(name, bytes);
    return short === name ? name : `${short.trimEnd()}\u2026`;
}

export function newIdea(values = {}, now = Date.now()) {
    return normaliseIdea({ ...values, id: newId(), usedAs: [], createdAt: now, updatedAt: now });
}

/** New ideas go to the front, in the order they were given. */
export function addIdeas(ideas, added) {
    return { ...ideas, items: [...added.filter(Boolean), ...ideas.items] };
}

export function updateIdea(ideas, id, patch, now = Date.now()) {
    return { ...ideas, items: ideas.items.map((idea) => (idea.id === id ? normaliseIdea({ ...idea, ...patch, id, updatedAt: now }) ?? idea : idea)) };
}

export function recordUse(ideas, id, way, now = Date.now()) {
    const idea = ideas.items.find((item) => item.id === id);
    return idea ? updateIdea(ideas, id, { usedAs: [...idea.usedAs, { way, at: now }] }, idea.updatedAt) : ideas;
}

/** Only a discarded idea can go for good. What was developed from it stays, on its own. */
export function deleteIdea(ideas, id) {
    if (ideas.items.find((idea) => idea.id === id)?.status !== DISCARDED) return ideas;
    return { ...ideas, items: ideas.items.filter((idea) => idea.id !== id).map((idea) => (idea.parentId === id ? { ...idea, parentId: null } : idea)) };
}

/** One list as it is shown: pinned first, then the writer's own order. */
export function listIdeas(ideas, status) {
    const list = ideas.items.filter((idea) => idea.status === status);
    return [...list.filter((idea) => idea.pinned), ...list.filter((idea) => !idea.pinned)];
}

/** One list with each fuller version under the idea it came from: `[{ idea, children }]`. */
export function nestIdeas(list) {
    const ids = new Set(list.map((idea) => idea.id));
    const nested = (idea) => idea.kind === 'development' && ids.has(idea.parentId) && idea.parentId !== idea.id;
    const top = list.filter((idea) => !nested(idea));
    const under = (id, seen) => list.filter((idea) => nested(idea) && idea.parentId === id && !seen.has(idea.id))
        .flatMap((idea) => [idea, ...under(idea.id, new Set([...seen, idea.id]))]);
    const out = top.map((idea) => ({ idea, children: under(idea.id, new Set([idea.id])) }));
    const shown = new Set(out.flatMap(({ idea, children }) => [idea.id, ...children.map((child) => child.id)]));
    return [...out, ...list.filter((idea) => !shown.has(idea.id)).map((idea) => ({ idea, children: [] }))];
}

/** Moves an idea past its neighbour among the ideas it is drawn beside. */
export function moveIdea(ideas, id, step) {
    const idea = ideas.items.find((item) => item.id === id);
    if (!idea) return ideas;
    const rows = nestIdeas(listIdeas(ideas, idea.status));
    const row = rows.find((item) => item.idea.id === id || item.children.some((child) => child.id === id));
    const beside = row.idea.id === id ? rows.map((item) => item.idea).filter((item) => item.pinned === idea.pinned) : row.children.filter((item) => item.parentId === idea.parentId && item.pinned === idea.pinned);
    const other = beside[beside.findIndex((item) => item.id === id) + step];
    if (!other) return ideas;
    const items = ideas.items.filter((item) => item.id !== id);
    items.splice(items.findIndex((item) => item.id === other.id) + (step > 0 ? 1 : 0), 0, idea);
    return { ...ideas, items };
}

export function ideasBytes(ideas) {
    return utf8Bytes(JSON.stringify(ideas) ?? '');
}

/** Why these ideas can't be saved, or ''. The server applies the same rules to the same bytes. */
export function ideasProblem(ideas) {
    const items = Array.isArray(ideas?.items) ? ideas.items : [];
    if (items.length > IDEA_LIMITS.ideas || ideasBytes(ideas) > IDEA_LIMITS.ideasBytes) return IDEAS_FULL;
    if (items.some((idea) => utf8Bytes(idea.title) > IDEA_LIMITS.titleBytes)) return 'That title is too long. Shorten it, then save again.';
    if (items.some((idea) => Math.max(utf8Bytes(idea.text), utf8Bytes(idea.premise)) > IDEA_LIMITS.textBytes)) return 'That idea is too long. Shorten it, then save again.';
    return '';
}

/** What a full box keeps after typing at `caret`: whatever no longer fits comes off the text just typed. */
export function limitText(limit, value, caret = value.length) {
    const used = utf8Bytes(value);
    if (used <= limit) return { value, caret, full: used === limit };
    const after = clipBytes(value.slice(caret), limit);
    const before = clipBytes(value.slice(0, caret), limit - utf8Bytes(after));
    return { value: before + after, caret: before.length, full: true };
}

/* Replies from a model */

const title = (value) => clipBytes(oneLine(value), IDEA_LIMITS.titleBytes);
export const ideaText = (value) => clipBytes(string(value).trim(), IDEA_LIMITS.textBytes);

/** The entries that say something, without repeats. */
function distinct(list, name, limit) {
    const seen = new Set();
    return list.filter((item) => {
        const key = fold(name(item));
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(0, limit);
}

/** Up to five questions, each with a few possible answers. */
export function pickQuestions(list) {
    return distinct(list, (item) => item?.question, MAX_QUESTIONS);
}

/** Up to four suggestions as `{ title, text }`. A reply that can't be read gives none, never made-up ones. */
export function pickAlternatives(list) {
    return distinct(list.map((item) => (typeof item === 'string' ? { title: '', text: ideaText(item) } : {
        title: title(item?.title ?? item?.name),
        text: ideaText(item?.text ?? item?.description),
    })), (item) => item.title || item.text, MAX_ALTERNATIVES);
}

/** 'What if the ferry never came back' once, however the writer began it. */
export function whatIfPremise(value) {
    return clipBytes(string(value).trim().replace(/^what\s+if\b[\s,:\u2026.]*/iu, ''), IDEA_LIMITS.textBytes);
}

export function whatIfTitle(premise) {
    return ideaName({ title: `What if ${whatIfPremise(premise)}` }, 120);
}

/** The writer's answers as one idea's text. Questions left blank stay out. */
export function answersText(questions, answers) {
    return questions.map((item, index) => {
        const answer = string(answers[index]).trim();
        return answer ? `${item.question}\n${answer}` : '';
    }).filter(Boolean).join('\n\n');
}

const SMALL_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'its', 'for', 'with', 'by', 'from', 'what', 'if']);
const words = (value) => new Set(fold(value).split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word && !SMALL_WORDS.has(word)));

function pairs(value) {
    const letters = Array.from(fold(value).replace(/[^\p{L}\p{M}\p{N}]+/gu, ''));
    return letters.slice(1).map((letter, index) => letters[index] + letter);
}

/** Whether two titles say nearly the same thing. Pairs of letters stand in for words in scripts without spaces. */
export function alike(first, second) {
    if (!fold(first) || !fold(second)) return false;
    if (fold(first) === fold(second)) return true;
    const one = words(first);
    const two = words(second);
    const shared = [...one].filter((word) => two.has(word)).length;
    if (shared >= 2 && shared / new Set([...one, ...two]).size >= 0.6) return true;
    const left = pairs(first);
    const right = pairs(second);
    if (left.length < 3 || right.length < 3) return false;
    const rest = [...right];
    const same = left.filter((pair) => {
        const at = rest.indexOf(pair);
        if (at >= 0) rest.splice(at, 1);
        return at >= 0;
    }).length;
    return (2 * same) / (left.length + right.length) >= 0.75;
}

export function likeDiscarded(ideas, suggestion) {
    const name = ideaName(suggestion, IDEA_LIMITS.titleBytes);
    return ideas.items.some((idea) => idea.status === DISCARDED && alike(ideaName(idea, IDEA_LIMITS.titleBytes), name));
}

/* Shared files */

/** The ideas a shared file may carry, or null when there are none. Only chosen ones, unless private parts were asked for. */
export function ideasForExport(ideas, { includePrivate = false } = {}) {
    const items = normaliseIdeas(ideas).items.filter((idea) => includePrivate || idea.status === CHOSEN);
    const ids = new Set(items.map((idea) => idea.id));
    const kept = items.map((idea) => {
        const out = {};
        for (const key of ['id', 'kind', 'topic', 'title', 'text', 'parentId', 'status', 'pinned', 'source', 'premise', 'anchor', 'usedAs', 'createdAt', 'updatedAt']) out[key] = idea[key];
        if (!ids.has(out.parentId)) out.parentId = null;
        return out;
    });
    return kept.length ? { version: 1, items: kept } : null;
}

export function hasUnchosenIdeas(ideas) {
    return normaliseIdeas(ideas).items.some((idea) => idea.status !== CHOSEN);
}
