/**
 * Errata Character Chat: talk with a story character inside the Workshop pane, locked to a
 * story point so the character knows only the passages and chapter summaries up to it.
 * It never switches the active chat; replies come through the Workshop role connection.
 */

import { hostIsIdle, sendRoleRequest } from './librarian.js';
import { createScopedSlice } from './scoped-slice.js';

export const ROLE_CHARACTER_CHAT = 'workshop';
export const CHARACTER_CHAT_LIMITS = Object.freeze({
    threads: 20,
    messages: 80,
    messageChars: 4000,
    nameChars: 80,
    traitChars: 2000,
    proseChars: 60000,
    summaryChars: 16000,
    historyChars: 24000,
    cutoffOptions: 200,
});
export const PERSONA_MODES = Object.freeze([
    Object.freeze({ id: 'stranger', label: 'Stranger' }),
    Object.freeze({ id: 'character', label: 'Story Character' }),
    Object.freeze({ id: 'custom', label: 'Custom' }),
]);
const PERSONA_IDS = PERSONA_MODES.map(item => item.id);
const MAX_TOKENS = 700;

function clean(value, max) {
    return String(value ?? '').replace(/\r\n?/gu, '\n').trim().slice(0, max);
}

function intOrNull(value) {
    if (value === null || value === undefined || value === '' || value === 'latest') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
}

function makeId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normaliseCharacter(value) {
    const name = clean(value?.name, CHARACTER_CHAT_LIMITS.nameChars);
    if (!name) return null;
    return { name, traits: clean(value?.traits ?? value?.description, CHARACTER_CHAT_LIMITS.traitChars), source: clean(value?.source, 40) || 'custom' };
}

export function normalisePersona(value) {
    const mode = PERSONA_IDS.includes(value?.mode) ? value.mode : 'stranger';
    if (mode === 'stranger') return { mode, name: '', traits: '' };
    return { mode, name: clean(value?.name, CHARACTER_CHAT_LIMITS.nameChars), traits: clean(value?.traits, CHARACTER_CHAT_LIMITS.traitChars) };
}

function normaliseMessage(value) {
    const text = clean(value?.text ?? value?.content, CHARACTER_CHAT_LIMITS.messageChars);
    if (!text) return null;
    const role = value?.role === 'user' ? 'user' : 'character';
    const through = value?.knownThroughMesId;
    return { id: clean(value?.id, 80) || makeId('msg'), role, text, at: Number(value?.at) || 0,
        ...(Number.isSafeInteger(through) && through >= -1 ? { knownThroughMesId: through } : {}) };
}

export function normaliseThread(value) {
    const character = normaliseCharacter(value?.character);
    if (!character) return null;
    const messages = (Array.isArray(value?.messages) ? value.messages : []).map(normaliseMessage).filter(Boolean).slice(-CHARACTER_CHAT_LIMITS.messages);
    return {
        id: clean(value?.id, 80) || makeId('chat'),
        character,
        persona: normalisePersona(value?.persona),
        cutoffMesId: intOrNull(value?.cutoffMesId),
        messages,
        createdAt: Number(value?.createdAt) || 0,
        updatedAt: Number(value?.updatedAt) || 0,
    };
}

export function emptyCharacterChats() {
    return { version: 1, activeId: null, threads: [] };
}

/** Bounded to 20 threads (most recently used kept) with 80 messages each. */
export function normaliseCharacterChats(value) {
    const threads = (Array.isArray(value?.threads) ? value.threads : []).map(normaliseThread).filter(Boolean);
    const seen = new Set();
    const unique = threads.filter(thread => !seen.has(thread.id) && seen.add(thread.id));
    const kept = unique.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, CHARACTER_CHAT_LIMITS.threads);
    const activeId = kept.some(thread => thread.id === value?.activeId) ? value.activeId : (kept[0]?.id ?? null);
    return { version: 1, activeId, threads: kept };
}

export function createThread({ character, persona, cutoffMesId = null, now = Date.now() } = {}) {
    return normaliseThread({ id: makeId('chat'), character, persona, cutoffMesId, messages: [], createdAt: now, updatedAt: now });
}

export function upsertThread(chats, thread) {
    const rest = chats.threads.filter(item => item.id !== thread.id);
    return normaliseCharacterChats({ activeId: thread.id, threads: [thread, ...rest] });
}

export function appendMessage(thread, role, text, now = Date.now(), knownThroughMesId = null) {
    const message = normaliseMessage({ role, text, at: now, knownThroughMesId });
    if (!message) return thread;
    return { ...thread, messages: [...thread.messages, message].slice(-CHARACTER_CHAT_LIMITS.messages), updatedAt: now };
}

/** Passages at or before the cutoff. `null` keeps every passage (the latest story point). */
export function slicePassagesAtCutoff(passages, cutoffMesId) {
    const cutoff = intOrNull(cutoffMesId);
    return (Array.isArray(passages) ? passages : []).filter(item => {
        const mesId = intOrNull(item?.mesId);
        if (mesId === null) return false;
        return cutoff === null || mesId <= cutoff;
    });
}

function summaryEnd(item) {
    return intOrNull(item?.mesId ?? item?.endMesId ?? item?.end ?? item?.until);
}

/** A turn can repeat earlier dialogue as well as the passages and summaries in its own prompt. */
function turnKnowledgeBound(thread, passages, summaries) {
    const cutoff = thread.cutoffMesId;
    let through = -1;
    for (const message of thread.messages) {
        const bound = message.knownThroughMesId ?? cutoff;
        if (!Number.isSafeInteger(bound)) return null;
        through = Math.max(through, bound);
    }
    for (const item of slicePassagesAtCutoff(passages, cutoff)) through = Math.max(through, Number(item.mesId));
    for (const item of Array.isArray(summaries) ? summaries : [summaries]) {
        const end = summaryEnd(item);
        if (cutoff !== null && (end === null || end > cutoff)) continue;
        if (end === null) return null;
        through = Math.max(through, end);
    }
    return through;
}

/** Chapter summaries that end at or before the cutoff. Summaries without a position are dropped once a cutoff is set. */
export function sliceSummariesAtCutoff(summaries, cutoffMesId) {
    const cutoff = intOrNull(cutoffMesId);
    if (typeof summaries === 'string') return cutoff === null ? [{ title: '', text: summaries }] : [];
    return (Array.isArray(summaries) ? summaries : []).filter(item => {
        if (typeof item === 'string') return cutoff === null;
        const end = summaryEnd(item);
        if (cutoff === null) return true;
        return end !== null && end <= cutoff;
    }).map(item => (typeof item === 'string' ? { title: '', text: item } : { title: clean(item.title, 120), text: clean(item.text ?? item.summary, CHARACTER_CHAT_LIMITS.summaryChars) }));
}

/** The story points a chat can be locked to: the latest passage, chapter anchors and single passages. */
export function cutoffOptions(passages, chapters = []) {
    const options = [{ value: 'latest', label: 'Latest passage' }];
    for (const chapter of Array.isArray(chapters) ? chapters : []) {
        const end = summaryEnd(chapter);
        if (end === null) continue;
        const title = clean(chapter.title, 80);
        options.push({ value: String(end), label: title ? `Up to ${title} (Passage #${end})` : `Up to Passage #${end}`, chapter: true });
    }
    const ids = slicePassagesAtCutoff(passages, null).map(item => intOrNull(item.mesId));
    const listed = new Set(options.map(item => item.value));
    for (const mesId of ids.reverse().slice(0, CHARACTER_CHAT_LIMITS.cutoffOptions)) {
        if (listed.has(String(mesId))) continue;
        listed.add(String(mesId));
        options.push({ value: String(mesId), label: `Up to Passage #${mesId}` });
    }
    return options;
}

function tail(text, max) {
    return text.length <= max ? text : text.slice(text.length - max);
}

function personaLine(persona) {
    if (persona.mode === 'stranger') return 'A stranger you have just met. You know nothing about them beyond what they tell you.';
    const name = persona.name || 'Someone';
    const who = persona.mode === 'character' ? `${name}, someone from the story.` : `${name}.`;
    return [who, persona.traits].filter(Boolean).join(' ');
}

/** The request for one character reply: system prompt with the story up to the cutoff, then the thread. */
export function buildCharacterChatMessages({ thread, passages = [], summaries = [], userText = '' } = {}) {
    const character = thread.character;
    const known = slicePassagesAtCutoff(passages, thread.cutoffMesId);
    const story = tail(known.map(item => `Passage #${item.mesId}${item.name ? ` (${item.name})` : ''}:\n${clean(item.text, CHARACTER_CHAT_LIMITS.proseChars)}`).join('\n\n'), CHARACTER_CHAT_LIMITS.proseChars);
    const earlier = sliceSummariesAtCutoff(summaries, thread.cutoffMesId).map(item => [item.title, item.text].filter(Boolean).join(': ')).join('\n');
    const lastId = known.length ? intOrNull(known[known.length - 1].mesId) : null;
    const point = thread.cutoffMesId === null ? 'the latest passage' : `Passage #${thread.cutoffMesId}`;
    const livePoint = [point, lastId !== null && thread.cutoffMesId === null ? `(Passage #${lastId})` : ''].filter(Boolean).join(' ');
    const system = [
        `You are ${character.name}, a character in a story. Speak as ${character.name} in first person, in their own voice, and stay in character for the whole conversation.`,
        character.traits ? `[Who you are]\n${character.traits}` : '',
        `[Who you are talking to]\n${personaLine(thread.persona)}`,
        earlier ? `[What happened in earlier chapters]\n${tail(earlier, CHARACTER_CHAT_LIMITS.summaryChars)}` : '',
        story ? `[The story so far, up to ${point}]\n${story}` : '',
        `You live at ${livePoint}. Everything you know ends there. Events after this point have not happened yet, so when asked about the future, answer with your hopes, fears and guesses as ${character.name}.`,
        'Reply with what you say and do, in plain prose, a few short paragraphs at most.',
    ].filter(Boolean).join('\n\n');
    const history = [];
    let used = 0;
    for (const message of [...thread.messages].reverse()) {
        used += message.text.length;
        if (used > CHARACTER_CHAT_LIMITS.historyChars) break;
        history.unshift({ role: message.role === 'user' ? 'user' : 'assistant', content: message.text });
    }
    const text = clean(userText, CHARACTER_CHAT_LIMITS.messageChars);
    if (text) history.push({ role: 'user', content: text });
    return { system, messages: history };
}

function replyText(text) {
    return String(text ?? '').replace(/^\s*```[a-z]*\n?|```\s*$/giu, '').trim();
}

// ---------------------------------------------------------------- jumping in from a passage

let openHandler = null;
let pendingCutoff;

/** Opens Character Chat locked at a passage. Queued until the Workshop pane is ready. */
export function openCharacterChatAtCutoff(mesId) {
    const cutoff = intOrNull(mesId);
    if (typeof openHandler === 'function') {
        openHandler(cutoff);
        return true;
    }
    pendingCutoff = cutoff;
    return false;
}

export function setCharacterChatOpener(handler) {
    openHandler = typeof handler === 'function' ? handler : null;
    if (openHandler && pendingCutoff !== undefined) {
        const cutoff = pendingCutoff;
        pendingCutoff = undefined;
        openHandler(cutoff);
    }
    return () => {
        if (openHandler === handler) openHandler = null;
    };
}

// ---------------------------------------------------------------- the pane

function el(doc, tag, className = '', text = '', attrs = {}) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    for (const [name, value] of Object.entries(attrs)) {
        if (value === false || value === null || value === undefined) continue;
        node.setAttribute(name, value === true ? '' : String(value));
    }
    return node;
}

function actionButton(doc, label, className, onClick, attrs = {}) {
    const node = el(doc, 'button', `menu_button sbstory-workshop-button sbstory-charchat-button ${className}`.trim(), label, { type: 'button', ...attrs });
    if (onClick) node.addEventListener('click', onClick);
    return node;
}

function field(doc, labelText, control, className) {
    const label = el(doc, 'label', `sbstory-charchat-field ${className}`.trim());
    label.append(el(doc, 'span', 'sbstory-charchat-label', labelText), control);
    return label;
}

function defaultCharacters(context) {
    const out = [];
    const add = (item) => {
        const character = normaliseCharacter(item);
        if (character && !out.some(entry => entry.name.toLowerCase() === character.name.toLowerCase())) out.push(character);
    };
    const card = context?.characterId != null ? context?.characters?.[context.characterId] : null;
    if (card) add({ name: card.name, traits: [card.description, card.personality].filter(Boolean).join('\n'), source: 'card' });
    for (const avatar of context?.groups?.find?.(group => String(group.id) === String(context?.groupId))?.members ?? []) {
        const member = context?.characters?.find?.(item => item.avatar === avatar);
        if (member) add({ name: member.name, traits: [member.description, member.personality].filter(Boolean).join('\n'), source: 'card' });
    }
    return out;
}

/**
 * The Character Chat controller. Hooks (all optional): `getContext()`, `document`, `fetch`,
 * `getRequestHeaders()`, `getStateIdentity()`, `getPassages()`, `getChapters()`,
 * `getSummariesBefore(mesId)`, `getCharacters()`, `checkPerson(person)` (the person as they are now, null when they are Off), `getRoleBinding(role)`, `getRoleTemperature(role)`,
 * `loadConnectionService()`, `isBusy()`, `toast(kind, text)`.
 */
export function createCharacterChat(deps = {}) {
    const self = {
        chats: emptyCharacterChats(),
        draft: { character: null, persona: normalisePersona({ mode: 'stranger' }), cutoffMesId: null },
        busy: false,
        error: '',
        notice: '',
        loadedFor: null,
        loading: null,
        controller: null,
        container: null,
        nodes: null,
    };
    const doc = () => deps.document ?? globalThis.document;
    const context = () => {
        try {
            return deps.getContext?.() ?? globalThis.SillyTavern?.getContext?.() ?? null;
        } catch {
            return null;
        }
    };
    const isActive = () => deps.isStoryActive?.() !== false;
    const store = createScopedSlice('characterChats', { getContext: context, getHeaders: headers, fetchImpl: deps.fetch, isActive });
    let record = null;
    let listed = [];
    async function headers() {
        if (deps.getRequestHeaders) return deps.getRequestHeaders();
        const ctx = context();
        if (typeof ctx?.getRequestHeaders === 'function') return ctx.getRequestHeaders();
        return { 'Content-Type': 'application/json' };
    }

    const active = () => self.chats.threads.find(thread => thread.id === self.chats.activeId) ?? null;
    const characters = () => {
        const merged = [...listed];
        for (const item of defaultCharacters(context())) {
            if (!merged.some(entry => entry.name.toLowerCase() === item.name.toLowerCase())) merged.push(item);
        }
        return merged;
    };
    async function passages() {
        if (deps.getPassages) return (await deps.getPassages()) ?? [];
        const chat = context()?.chat;
        return (Array.isArray(chat) ? chat : []).map((message, mesId) => ({ mesId, name: message?.name ?? '', text: message && !message.is_system ? String(message.mes ?? '') : '' })).filter(item => item.text.trim());
    }

    function reset() {
        self.controller?.abort();
        self.controller = null;
        self.busy = false;
        store.reset();
        record = null;
        listed = [];
        storyCache = [];
        self.chats = emptyCharacterChats();
        self.error = '';
        self.notice = '';
        self.draft = { character: null, persona: normalisePersona({ mode: 'stranger' }), cutoffMesId: null };
        self.loading = null;
        self.container?.replaceChildren();
    }

    async function load({ force = false } = {}) {
        if (force || !store.valid(record)) reset();
        if (!isActive()) return self.chats;
        if (record) return self.loading;
        const own = record = store.slot();
        own.source.signal.addEventListener('abort', () => { if (own === record) reset(); }, { once: true });
        self.loading = (async () => {
            try {
                // The optional lore and memory catalogue can change while a branch is opening.
                // Saved conversations and the host character remain available when that lookup fails.
                const peopleRequest = Promise.resolve().then(() => deps.getCharacters?.()).catch(() => []);
                const [stored, people, story] = await Promise.all([store.read(own), peopleRequest, passages()]);
                if (!store.valid(own)) return;
                listed = (Array.isArray(people) ? people : []).map(normaliseCharacter).filter(Boolean);
                storyCache = story;
                self.chats = normaliseCharacterChats(stored);
                const thread = active();
                if (thread) self.draft = { character: thread.character, persona: thread.persona, cutoffMesId: thread.cutoffMesId };
            } catch (error) {
                if (!store.valid(own)) return;
                own.blocked = true;
                self.error = `Character chats could not load. ${error.message}`;
            }
            paint();
            return self.chats;
        })();
        return self.loading;
    }

    const writable = () => store.valid(record) && record.revision && !record.blocked;
    async function persist(own = record) {
        try {
            await store.write(own, self.chats);
            return true;
        } catch (error) {
            if (store.valid(own)) {
                self.error = `This chat could not be saved. Copy your draft before refreshing. ${error.message}`;
                paint();
            }
            return false;
        }
    }

    /** The thread with the people in it as they are now. A thread keeps the traits it started with. */
    async function currentThread(thread) {
        if (!deps.checkPerson) return thread;
        const people = await Promise.all([thread.character, thread.persona.mode === 'stranger' ? null : thread.persona].map(person => person && deps.checkPerson(person)));
        if (!people[0]) throw new Error(`${thread.character.name} is Off in the Cast. Turn them on to talk with them.`);
        if (thread.persona.mode !== 'stranger' && !people[1]) throw new Error(`${thread.persona.name} is Off in the Cast. Pick someone else to be.`);
        return { ...thread, character: normaliseCharacter({ ...thread.character, ...people[0] }), persona: normalisePersona({ ...thread.persona, ...people[1] }) };
    }

    function updateActive(patch) {
        const thread = active();
        self.draft = { ...self.draft, ...patch };
        if (!thread || thread.messages.length) return;
        const next = normaliseThread({ ...thread, ...self.draft, updatedAt: thread.updatedAt });
        if (next) self.chats = upsertThread(self.chats, next);
    }

    function startThread({ cutoffMesId = self.draft.cutoffMesId } = {}) {
        const character = self.draft.character ? normaliseCharacter(self.draft.character) : (characters()[0] ?? null);
        if (!character) {
            self.error = 'Pick a character or type a name first.';
            paint();
            return null;
        }
        if (!writable()) return null;
        if (self.busy) stop();
        const thread = createThread({ character, persona: self.draft.persona, cutoffMesId });
        self.draft = { ...self.draft, character, cutoffMesId };
        self.chats = upsertThread(self.chats, thread);
        self.error = '';
        paint();
        void persist();
        return thread;
    }

    function openAtCutoff(mesId) {
        const cutoffMesId = intOrNull(mesId);
        self.draft = { ...self.draft, cutoffMesId };
        const thread = active();
        if (thread && !thread.messages.length) updateActive({ cutoffMesId });
        else if (self.draft.character ?? characters()[0]) startThread({ cutoffMesId });
        self.notice = cutoffMesId === null ? 'Locked to the latest passage.' : `Locked to Passage #${cutoffMesId}. Later passages stay hidden.`;
        paint();
        return cutoffMesId;
    }

    async function send(text) {
        const message = clean(text, CHARACTER_CHAT_LIMITS.messageChars);
        if (!message || self.busy) return null;
        let thread = active() ?? startThread();
        if (!thread) return null;
        if (deps.requireConnection) {
            const opened = record;
            try {
                await deps.requireConnection(ROLE_CHARACTER_CHAT);
            } catch (error) {
                self.notice = String(error?.message ?? error);
                paint();
                return null;
            }
            if (self.busy || record !== opened || active()?.id !== thread.id) return null;
        }
        const binding = deps.getRoleBinding?.(ROLE_CHARACTER_CHAT) ?? null;
        if (!binding?.connectionProfileId && !hostIsIdle({ doc: doc(), isBusy: deps.isBusy ?? null })) {
            self.notice = 'Wait for the story reply to finish, then send.';
            paint();
            return null;
        }
        if (!writable()) return null;
        const own = record;
        const controller = new AbortController();
        const valid = () => store.valid(own) && self.controller === controller && active()?.id === thread.id && !controller.signal.aborted;
        self.controller = controller;
        self.busy = true;
        self.error = '';
        self.notice = '';
        paint();
        try {
            const story = await passages();
            if (!valid()) return null;
            const summaries = (await deps.getSummariesBefore?.(thread.cutoffMesId ?? (story.length ? story[story.length - 1].mesId + 1 : 0))) ?? [];
            if (!valid()) return null;
            const now = await currentThread(thread);
            if (!valid()) return null;
            const request = buildCharacterChatMessages({ thread: now, passages: story, summaries, userText: message });
            const through = turnKnowledgeBound(thread, story, summaries);
            thread = appendMessage(thread, 'user', message, Date.now(), through);
            self.chats = upsertThread(self.chats, thread);
            const sentThread = active();
            if (!await persist(own) || !valid() || active() !== sentThread) return null;
            const reply = replyText(await sendRoleRequest({
                context: context(),
                getContext: context,
                role: ROLE_CHARACTER_CHAT,
                guard: valid,
                system: deps.buildRoleSystem?.(ROLE_CHARACTER_CHAT, request.system) ?? request.system,
                messages: request.messages,
                maxTokens: MAX_TOKENS,
                signal: controller.signal,
                binding,
                temperature: deps.getRoleTemperature?.(ROLE_CHARACTER_CHAT) ?? null,
                loadService: deps.loadConnectionService ?? (async () => (await import('../../../shared.js')).ConnectionManagerRequestService),
            }));
            if (!valid() || active() !== sentThread) return null;
            if (!reply) throw new Error('The reply came back empty. Try again.');
            const current = self.chats.threads.find(item => item.id === thread.id) ?? thread;
            self.chats = upsertThread(self.chats, appendMessage(current, 'character', reply, Date.now(), through));
            return await persist(own) && valid() ? reply : null;
        } catch (error) {
            if (!valid()) return null;
            self.error = String(error?.message ?? error);
            return null;
        } finally {
            if (store.valid(own) && self.controller === controller) {
                self.busy = false;
                self.controller = null;
                paint();
            }
        }
    }

    function stop() {
        self.controller?.abort();
        self.controller = null;
        self.busy = false;
        paint();
    }

    async function removeThread(id) {
        if (!writable()) return;
        if (self.busy) stop();
        self.chats = normaliseCharacterChats({ activeId: null, threads: self.chats.threads.filter(thread => thread.id !== id) });
        const thread = active();
        if (thread) self.draft = { character: thread.character, persona: thread.persona, cutoffMesId: thread.cutoffMesId };
        paint();
        await persist();
    }

    function selectThread(id) {
        if (!writable()) return;
        if (self.busy) stop();
        if (!self.chats.threads.some(thread => thread.id === id)) return;
        self.chats = { ...self.chats, activeId: id };
        const thread = active();
        self.draft = { character: thread.character, persona: thread.persona, cutoffMesId: thread.cutoffMesId };
        paint();
        void persist();
    }

    function setupSection(d, story) {
        const thread = active();
        const locked = Boolean(thread?.messages.length);
        const list = characters();
        const current = self.draft.character;
        const section = el(d, 'section', 'sbstory-charchat-setup');

        const pick = el(d, 'select', 'text_pole sbstory-charchat-character', '', { disabled: locked });
        for (const item of list) pick.append(el(d, 'option', '', item.name, { value: item.name, selected: current?.name === item.name }));
        const customListed = current && !list.some(item => item.name === current.name);
        pick.append(el(d, 'option', '', 'Someone else', { value: '__custom', selected: customListed || (!current && !list.length) }));
        pick.addEventListener('change', () => {
            if (pick.value === '__custom') updateActive({ character: { name: '', traits: '', source: 'custom' } });
            else updateActive({ character: list.find(item => item.name === pick.value) ?? null });
            paint();
        });
        section.append(field(d, 'Character', pick, 'sbstory-charchat-pick'));
        if (!locked && (pick.value === '__custom' || customListed)) {
            const name = el(d, 'input', 'text_pole sbstory-charchat-custom-name', '', { type: 'text', placeholder: 'Name', maxlength: CHARACTER_CHAT_LIMITS.nameChars });
            name.value = current?.name ?? '';
            const traits = el(d, 'textarea', 'text_pole sbstory-charchat-custom-traits', '', { rows: 2, placeholder: 'Traits, voice, what they want' });
            traits.value = current?.traits ?? '';
            const commit = () => updateActive({ character: normaliseCharacter({ name: name.value, traits: traits.value, source: 'custom' }) });
            name.addEventListener('change', commit);
            traits.addEventListener('change', commit);
            section.append(name, traits);
        }

        const personas = el(d, 'div', 'sbstory-charchat-personas sbstory-workshop-segmented', '', { role: 'group', 'aria-label': 'You talk as' });
        for (const mode of PERSONA_MODES) {
            const button = actionButton(d, mode.label, 'sbstory-charchat-persona', () => {
                updateActive({ persona: normalisePersona({ ...self.draft.persona, mode: mode.id }) });
                paint();
            }, { 'aria-pressed': String(self.draft.persona.mode === mode.id), 'data-mode': mode.id, disabled: locked });
            personas.append(button);
        }
        section.append(el(d, 'span', 'sbstory-charchat-label', 'You talk as'), personas);
        if (self.draft.persona.mode !== 'stranger' && !locked) {
            if (self.draft.persona.mode === 'character') {
                const who = el(d, 'select', 'text_pole sbstory-charchat-persona-pick');
                who.append(el(d, 'option', '', 'Pick a character', { value: '' }));
                for (const item of list) who.append(el(d, 'option', '', item.name, { value: item.name, selected: self.draft.persona.name === item.name }));
                who.addEventListener('change', () => {
                    const chosen = list.find(item => item.name === who.value);
                    updateActive({ persona: normalisePersona({ mode: 'character', name: chosen?.name ?? '', traits: chosen?.traits ?? '' }) });
                });
                section.append(who);
            } else {
                const name = el(d, 'input', 'text_pole sbstory-charchat-persona-name', '', { type: 'text', placeholder: 'Your name' });
                name.value = self.draft.persona.name;
                const traits = el(d, 'textarea', 'text_pole sbstory-charchat-persona-traits', '', { rows: 2, placeholder: 'Who you are to them' });
                traits.value = self.draft.persona.traits;
                const commit = () => updateActive({ persona: normalisePersona({ mode: 'custom', name: name.value, traits: traits.value }) });
                name.addEventListener('change', commit);
                traits.addEventListener('change', commit);
                section.append(name, traits);
            }
        }

        const cutoff = el(d, 'select', 'text_pole sbstory-charchat-cutoff', '', { disabled: locked });
        const value = self.draft.cutoffMesId === null ? 'latest' : String(self.draft.cutoffMesId);
        const options = cutoffOptions(story, deps.getChapters?.() ?? []);
        if (!options.some(option => option.value === value)) options.push({ value, label: `Up to Passage #${value}` });
        for (const option of options) cutoff.append(el(d, 'option', '', option.label, { value: option.value, selected: option.value === value }));
        cutoff.addEventListener('change', () => {
            updateActive({ cutoffMesId: intOrNull(cutoff.value) });
            paint();
        });
        section.append(field(d, 'Story point', cutoff, 'sbstory-charchat-point'));
        const name = (thread?.character ?? current)?.name || 'The character';
        section.append(el(d, 'p', 'sbstory-charchat-cutoff-note', self.draft.cutoffMesId === null
            ? `${name} knows the story up to the latest passage.`
            : `${name} knows the story up to Passage #${self.draft.cutoffMesId} and nothing after it.`));
        return section;
    }

    function threadBar(d) {
        const bar = el(d, 'div', 'sbstory-charchat-threads');
        if (self.chats.threads.length) {
            const select = el(d, 'select', 'text_pole sbstory-charchat-thread', '', { 'aria-label': 'Character chats' });
            for (const thread of self.chats.threads) {
                const where = thread.cutoffMesId === null ? 'latest' : `#${thread.cutoffMesId}`;
                select.append(el(d, 'option', '', `${thread.character.name} (${where}, ${thread.messages.length})`, { value: thread.id, selected: thread.id === self.chats.activeId }));
            }
            select.addEventListener('change', () => selectThread(select.value));
            bar.append(select);
        }
        bar.append(actionButton(d, 'New chat', 'sbstory-charchat-new', () => startThread()));
        if (active()) bar.append(actionButton(d, 'Delete', 'sbstory-charchat-delete', () => void removeThread(self.chats.activeId)));
        return bar;
    }

    function messageLog(d) {
        const log = el(d, 'div', 'sbstory-charchat-log', '', { role: 'log', 'aria-live': 'polite' });
        const thread = active();
        if (!thread?.messages.length) {
            log.append(el(d, 'p', 'sbstory-charchat-empty', 'Say hello to start. The character answers from inside the story.'));
            return log;
        }
        for (const message of thread.messages) {
            const item = el(d, 'div', `sbstory-charchat-message is-${message.role}`);
            item.append(el(d, 'strong', 'sbstory-charchat-speaker', message.role === 'user' ? (thread.persona.name || 'You') : thread.character.name));
            for (const paragraph of message.text.split(/\n{2,}/u)) item.append(el(d, 'p', '', paragraph));
            log.append(item);
        }
        if (self.busy) log.append(el(d, 'p', 'sbstory-charchat-typing', `${thread.character.name} is answering`));
        return log;
    }

    function composer(d) {
        const form = el(d, 'form', 'sbstory-charchat-form');
        const input = el(d, 'textarea', 'text_pole sbstory-charchat-input', '', { rows: 2, placeholder: 'Ask them anything', 'aria-label': 'Message' });
        const sendButton = self.busy
            ? actionButton(d, 'Stop', 'sbstory-charchat-stop', () => stop())
            : el(d, 'button', 'menu_button sbstory-workshop-button sbstory-charchat-send', 'Send', { type: 'submit' });
        form.addEventListener('submit', (event) => {
            event.preventDefault?.();
            const text = input.value;
            if (!writable() || !clean(text, CHARACTER_CHAT_LIMITS.messageChars)) return;
            input.value = '';
            void send(text);
        });
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                event.preventDefault?.();
                form.requestSubmit?.();
            }
        });
        form.append(input, sendButton);
        return form;
    }

    let storyCache = [];
    function paint() {
        const container = self.container;
        const d = doc();
        if (!container || !d) return;
        const root = el(d, 'div', 'sbstory-charchat');
        root.append(threadBar(d), setupSection(d, storyCache), messageLog(d), composer(d));
        const status = el(d, 'p', `sbstory-charchat-status${self.error ? ' is-error' : ''}`, self.error || self.notice, { role: 'status' });
        root.append(status);
        if (record?.blocked) root.append(actionButton(d, 'Refresh saved chats', 'sbstory-charchat-refresh', () => void load({ force: true })));
        container.replaceChildren(root);
    }

    async function render(container) {
        self.container = container ?? self.container;
        await load();
        if (store.valid(record)) paint();
        return self.container;
    }

    return {
        get chats() {
            return self.chats;
        },
        get draft() {
            return self.draft;
        },
        get busy() {
            return self.busy;
        },
        get error() {
            return self.error;
        },
        get notice() {
            return self.notice;
        },
        active,
        characters,
        reset,
        load,
        render,
        send,
        stop,
        startThread,
        selectThread,
        removeThread,
        openAtCutoff,
        setDraft: (patch) => {
            updateActive(patch);
            paint();
        },
    };
}
