/**
 * The Ideas tab: Story foundations on top, a box to jot in, help from a model, and the three lists.
 * Boxes keep their own nodes between redraws, so a save arriving never disturbs what is being typed.
 */
import * as api from './api.js';
import { confirmPopup } from './archive.js';
import { onCastChange } from './cast.js';
import { button, h } from './dom.js';
import { draftStore } from './drafts.js';
import { changeIdeas, ideasConflicted, loadIdeas, onIdeasChange, readIdeas, reloadIdeas } from './ideas.js';
import {
    addIdeas, answersText, CHOSEN, deleteIdea, DISCARDED, IDEA_LIMITS, IDEA_LISTS, ideaName, IDEAS_FULL, ideasBytes, likeDiscarded,
    limitText, LIST_LABELS, listIdeas, moveIdea, nestIdeas, newIdea, OPEN, recordUse, topicLabel, TOPICS, updateIdea, whatIfPremise, whatIfTitle,
} from './ideas-model.js';
import { anchorNow, ruleText, useIdea, waysToUse, wizardAnswers } from './ideas-use.js';
import { captureSource, sourceIsCurrent } from './state-contract.js';
import { scopeOf } from './unsaved.js';
import { t } from '../../../../i18n.js';

const DRAFT = 'ideas';
const DRAFT_DELAY_MS = 300;
/** Room a reply may need: four suggestions, or one long text. */
const REPLY_IDEAS = 4;
const REPLY_BYTES = 24 * 1024;
const TICK_OPEN = 'Include my open ideas this time';
const TICK_DISCARDED = 'Include my discarded ideas this time, so they aren\'t suggested again';
const STORY_ASKS = Object.freeze([
    Object.freeze({ action: 'questions', label: 'Ask me questions', go: 'Ask me' }),
    Object.freeze({ action: 'alternatives', label: 'What could happen next?', go: 'Suggest some' }),
    Object.freeze({ action: 'whatif', label: 'What if...', go: 'Think it through' }),
]);
const TOPIC_ASKS = Object.freeze([
    Object.freeze({ action: 'foundation-questions', label: 'Ask me questions', go: 'Ask me' }),
    Object.freeze({ action: 'foundation-options', label: 'Suggest options', go: 'Suggest some' }),
]);
const DEVELOP = Object.freeze({ action: 'develop', label: 'Develop', go: 'Develop it' });
const USED = Object.freeze({
    chapter: (date) => t`Became a chapter heading on ${date}.`,
    scene: (date) => t`Became a scene heading on ${date}.`,
    beat: (date) => t`Became a beat on ${date}.`,
    direction: (date) => t`Set as the direction on ${date}.`,
    rules: (date) => t`Added to the story rules on ${date}.`,
    workshop: (date) => t`Sent to the Workshop on ${date}.`,
    wizard: (date) => t`Sent to the Story Wizard on ${date}.`,
});

let view = null;
let stops = [];
/** The request builder brings the prompt templates with it, so it loads after the tab is drawn. */
let help = null;

const failure = (error) => (error instanceof Error && error.message ? error.message : 'That didn\'t work. Try again.');
const note = (text = '', className = '', attrs = {}) => h('p', `sbstory-codex-note ${className}`.trim(), text, attrs);
const row = (className, ...nodes) => {
    const node = h('div', className);
    node.append(...nodes.filter(Boolean));
    return node;
};

/* Mounting */

export function renderIdeas(host, actions) {
    if (!stops.length) listen();
    if (view?.host === host && sourceIsCurrent(view.source, api.ctx())) {
        view.actions = actions;
        draw();
        return;
    }
    leave();
    const context = api.ctx();
    const mine = view = {
        host, actions, source: captureSource(context), scope: scopeOf(context), stop: new AbortController(), timer: 0,
        typed: emptyTyped(), boxes: new Map(), list: OPEN, foundations: !context.chat?.length, topic: '', openIdea: '', using: '', ruling: false,
        ask: null, error: '', status: note('', 'sbstory-ideas-status', { role: 'status' }), body: h('div', 'sbstory-ideas-body'),
    };
    const closing = { signal: mine.stop.signal };
    window.addEventListener('pagehide', () => { if (hasTyped(mine) && mine.scope) draftStore().putNow(mine.scope, DRAFT, mine.typed); }, closing);
    mine.source.signal?.addEventListener('abort', () => { if (view === mine) leave(); }, closing);
    host.replaceChildren(note('Park your what-ifs here. Nothing on this tab touches the story until you put it there.', 'sbstory-ideas-intro'), mine.status, mine.body);
    draw();
    void start(mine);
}

export function disposeIdeas() {
    for (const stop of stops) stop();
    stops = [];
    leave();
}

function listen() {
    const { eventSource, eventTypes } = api.ctx();
    const online = () => draw();
    if (eventTypes?.ONLINE_STATUS_CHANGED) {
        eventSource?.on(eventTypes.ONLINE_STATUS_CHANGED, online);
        stops.push(() => eventSource?.removeListener?.(eventTypes.ONLINE_STATUS_CHANGED, online));
    }
    stops.push(onIdeasChange(() => draw()), onCastChange(() => refreshSends()));
}

/** Lets go of the drawn story. What was typed stays in its local copy. */
function leave() {
    const mine = view;
    if (!mine) return;
    view = null;
    mine.ask?.request?.abort();
    clearTimeout(mine.timer);
    mine.stop.abort();
    if (hasTyped(mine)) keepDraft(mine);
}

async function start(mine) {
    void import('./ideas-help.js').then((module) => {
        help = module;
        if (view === mine) draw();
    }).catch((error) => console.warn('[Story Mode] Help with ideas did not load', error));
    await offerDraft(mine);
    await load(mine, loadIdeas);
    if (view === mine && mine.typed.edit && readIdeas()) {
        showEdited(mine);
        draw();
    }
}

/** Opens the idea being edited in its list. Words written for an idea that is gone go to the jot box. */
function showEdited(mine) {
    const { edit: values, jot } = mine.typed;
    const idea = readIdeas().items.find((item) => item.id === values.id);
    if (idea) {
        Object.assign(mine, { list: idea.status, openIdea: `list-${idea.id}` });
        return;
    }
    jot[''] = [jot[''], values.title, values.text].filter(Boolean).join('\n');
    mine.typed.edit = null;
    mine.boxes.delete('jot-any');
}

async function load(mine, read) {
    mine.error = '';
    try {
        await read();
    } catch (error) {
        if (view !== mine) return;
        mine.error = failure(error);
    }
    if (view === mine) draw();
}

function say(text) {
    if (view) view.status.textContent = text;
}

/** Saves one change and says what happened. Resolves to whether it was saved. */
async function change(apply, done = '', options = {}) {
    const mine = view;
    try {
        await changeIdeas(apply, options);
        if (view === mine) say(done);
        return true;
    } catch (error) {
        if (view === mine) {
            say(failure(error));
            draw();
        }
        return false;
    }
}

/* Text boxes, and their local copy */

function emptyTyped() {
    return { jot: {}, premise: '', edit: null, answers: null };
}

function hasTyped({ typed }) {
    return Boolean(Object.values(typed.jot).some((text) => text.trim()) || typed.premise.trim()
        || (typed.edit && (typed.edit.title !== typed.edit.base.title || typed.edit.text !== typed.edit.base.text))
        || typed.answers);
}

function keepSoon() {
    const mine = view;
    clearTimeout(mine.timer);
    mine.timer = setTimeout(() => {
        if (view === mine) keepDraft(mine);
    }, DRAFT_DELAY_MS);
}

function keepDraft(mine) {
    clearTimeout(mine.timer);
    if (!mine.scope) return;
    if (!hasTyped(mine)) {
        void draftStore().remove(mine.scope, DRAFT).catch((error) => console.warn('[Story Mode] An old ideas draft could not be removed', error));
        return;
    }
    draftStore().put(mine.scope, DRAFT, mine.typed).catch(() => {
        if (view === mine) say('Couldn\'t keep a local copy. Save before you leave this page.');
    });
}

/** Puts back what was being typed before a reload, in the boxes it was typed in. */
async function offerDraft(mine) {
    if (!mine.scope) return;
    const record = await draftStore().get(mine.scope, DRAFT).catch(() => null);
    const kept = record?.value;
    if (!kept || view !== mine || hasTyped(mine)) return;
    const text = (value) => (typeof value === 'string' ? value : '');
    for (const [topic, value] of Object.entries(kept.jot ?? {})) mine.typed.jot[topic] = text(value);
    mine.typed.premise = text(kept.premise);
    if (kept.edit?.id) {
        const base = { title: text(kept.edit.base?.title), text: text(kept.edit.base?.text) };
        mine.typed.edit = { id: kept.edit.id, title: text(kept.edit.title), text: text(kept.edit.text), base };
    }
    if (Array.isArray(kept.answers?.questions)) {
        mine.typed.answers = { topic: topicLabel(kept.answers.topic) ? kept.answers.topic : '', questions: kept.answers.questions, values: kept.answers.values ?? [] };
    }
    const topic = mine.typed.answers?.topic || Object.keys(mine.typed.jot).find((id) => topicLabel(id) && mine.typed.jot[id].trim());
    if (topic) Object.assign(mine, { foundations: true, topic });
    if (mine.typed.premise.trim()) openAsk(STORY_ASKS[2], {}, mine);
    if (hasTyped(mine)) {
        mine.boxes.clear();
        say('You left before saving. What you typed is back.');
    }
    draw();
}

/** One labelled box. The same key gives the same node back, with its text and caret. */
function box(key, { label, value = '', limit = IDEA_LIMITS.textBytes, single = false, placeholder = '', onInput }) {
    const kept = view.boxes.get(key);
    if (kept) return kept;
    const id = `sbstory-idea-box-${key}`;
    const full = note('', 'sbstory-ideas-full', { id: `${id}-full`, role: 'status' });
    const control = h(single ? 'input' : 'textarea', 'text_pole sbstory-ideas-input', '', { id, autocomplete: 'off', placeholder, 'aria-describedby': full.id, ...(single ? { type: 'text' } : { rows: '2' }) });
    control.value = value;
    const check = (event) => {
        if (event?.isComposing) return;
        const held = limitText(limit, control.value, control.selectionStart ?? control.value.length);
        if (held.value !== control.value) {
            control.value = held.value;
            control.setSelectionRange(held.caret, held.caret);
        }
        full.textContent = held.full ? 'This field is full.' : '';
        onInput(control.value);
        keepSoon();
    };
    control.addEventListener('input', check);
    control.addEventListener('compositionend', check);
    const words = h('label', 'sbstory-codex-field-label', label, { for: id });
    const node = row('sbstory-codex-field sbstory-ideas-field', words, control, full);
    const made = { node, control };
    view.boxes.set(key, made);
    return made;
}

const forget = (key) => view?.boxes.delete(key);

/* Drawing */

/** Draws the tab from what is known. Focus goes back to the control it was on. */
function draw() {
    const mine = view;
    if (!mine || !sourceIsCurrent(mine.source, api.ctx())) return;
    const active = mine.host.contains(document.activeElement) ? document.activeElement : null;
    const control = active?.dataset.sbstoryIdeaControl;
    const caret = active?.matches('textarea, input[type="text"]') ? [active.selectionStart, active.selectionEnd] : null;
    const ideas = readIdeas();
    mine.body.replaceChildren(...[mine.error && problem(), ideasConflicted() && conflict(), ideas && foundations(ideas), ideas && jotForm(''), ideas && asks(ideas), ideas && lists(ideas),
        !ideas && !mine.error && note('Getting your ideas...')].filter(Boolean));
    refreshSends();
    if (!active) return;
    const back = active.isConnected ? active : control && mine.body.querySelector(`[data-sbstory-idea-control="${CSS.escape(control)}"]`);
    if (!back || back === document.activeElement) return;
    back.focus({ preventScroll: true });
    if (caret) back.setSelectionRange(...caret);
}

const focusControl = (name) => view?.body.querySelector(`[data-sbstory-idea-control="${CSS.escape(name)}"]`)?.focus();

/** A button that can be found again after a redraw. */
function act(label, name, onClick, { title = '', disabled = false, variant = 'secondary', className = '', attrs = {}, pressed = null, icon = '' } = {}) {
    return button(label, { title, disabled, variant, className, pressed, icon, onClick, attrs: { 'data-sbstory-idea-control': name, ...attrs } });
}

function problem() {
    return row('sbstory-ideas-problem', note(view.error, '', { role: 'alert' }), act('Try again', 'retry', () => void load(view, reloadIdeas)));
}

function conflict() {
    return row('sbstory-ideas-problem', note('Another device saved ideas for this story. Reload them to carry on. What you\'re typing stays.'),
        act('Reload ideas', 'reload', () => void load(view, reloadIdeas).then(() => { say('These are the newest ideas.'); }), { variant: 'primary' }));
}

function foundations(ideas) {
    const open = view.foundations;
    const node = h('section', 'sbstory-ideas-foundations', '', { 'aria-label': 'Story foundations' });
    const heading = h('h4', 'sbstory-codex-heading');
    heading.append(act('Story foundations', 'foundations', () => { view.foundations = !view.foundations; draw(); }, {
        className: 'sbstory-ideas-toggle', variant: 'quiet', icon: open ? 'fa-chevron-down' : 'fa-chevron-right', attrs: { 'aria-expanded': String(open) },
    }));
    node.append(heading);
    if (!open) return node;
    node.append(note('Not ready to write? Start with what the story is about.'));
    for (const topic of TOPICS) node.append(topicRow(ideas, topic));
    const ready = Boolean(wizardAnswers(ideas));
    node.append(row('sbstory-ideas-wizard',
        act('Send chosen foundations to the Story Wizard', 'wizard', () => void sendToWizard(), { disabled: !ready, attrs: { 'aria-describedby': 'sbstory-ideas-wizard-note' } }),
        note(ready ? 'Opens the Wizard with these as your first answers. Nothing is saved to the story until you finish there.' : 'Choose a foundation first.', '', { id: 'sbstory-ideas-wizard-note' })));
    return node;
}

function topicRow(ideas, { id, label, hint }) {
    const open = view.topic === id;
    const mine = ideas.items.filter((idea) => idea.topic === id && idea.status !== DISCARDED);
    const node = h('div', 'sbstory-ideas-topic', '', { dataset: { sbstoryTopic: id } });
    const count = mine.length === 1 ? t`1 idea` : t`${mine.length} ideas`;
    node.append(row('sbstory-ideas-topic-top', act(label, `topic-${id}`, () => {
        view.topic = open ? '' : id;
        if (!view.ask?.request && view.ask?.topic) view.ask = null;
        draw();
    }, { className: 'sbstory-ideas-toggle', variant: 'quiet', icon: open ? 'fa-chevron-down' : 'fa-chevron-right', attrs: { 'aria-expanded': String(open) } }),
    h('span', 'sbstory-ideas-topic-hint', mine.length ? count : hint)));
    if (!open) return node;
    const inside = h('div', 'sbstory-ideas-topic-body');
    if (mine.length) inside.append(note(hint));
    const shown = [...listIdeas(ideas, CHOSEN), ...listIdeas(ideas, OPEN)].filter((idea) => idea.topic === id);
    inside.append(...shown.map((idea) => ideaRow(idea, `topic-${id}`)), jotForm(id), askTools(TOPIC_ASKS, { topic: id }));
    node.append(inside);
    return node;
}

function jotForm(topic) {
    const { node, control } = box(`jot-${topic || 'any'}`, {
        label: topic ? 'Your notes' : 'Jot an idea', value: view.typed.jot[topic] ?? '', placeholder: topic ? '' : 'What if the ferry never came back?',
        onInput: (value) => { view.typed.jot[topic] = value; },
    });
    control.dataset.sbstoryIdeaControl = `jot-${topic || 'any'}`;
    const form = h('form', 'sbstory-ideas-jot', '', { onsubmit: (event) => { event.preventDefault(); void jot(topic, control); } });
    form.append(node, act('Jot it down', `jot-save-${topic || 'any'}`, null, { variant: topic ? 'secondary' : 'primary', attrs: { type: 'submit' } }));
    return form;
}

async function jot(topic, control) {
    const text = control.value.trim();
    if (!text) {
        say('Write a few words first.');
        control.focus();
        return;
    }
    const mine = view;
    if (mine.jotting) return;
    mine.jotting = true;
    const saved = await change((ideas) => addIdeas(ideas, [newIdea({ text, topic, anchor: anchorNow() })]), 'Kept in Open.');
    mine.jotting = false;
    if (!saved || view !== mine) return;
    // Words typed while it was saving stay.
    if (control.value.trim() === text) control.value = mine.typed.jot[topic] = '';
    keepDraft(mine);
    control.focus();
}

/* Asking a model */

function asks() {
    const node = h('section', 'sbstory-ideas-asks', '', { 'aria-label': 'Get suggestions' });
    node.append(h('h4', 'sbstory-codex-heading', 'Get suggestions'), askTools(STORY_ASKS));
    return node;
}

const askKey = ({ action, idea = '', topic = '' }) => [action, idea || topic].filter(Boolean).join('-');

function openAsk(kind, target = {}, mine = view) {
    mine.ask = { ...kind, idea: target.idea ?? '', topic: target.topic ?? '', includeOpen: false, includeDiscarded: false, showing: false, request: null, note: '' };
}

/** The model buttons for one place, the form of the one that is open, and any questions waiting for answers. */
function askTools(kinds, target = {}) {
    const ready = Boolean(help?.helpReady());
    const topic = target.topic ?? '';
    const node = h('div', 'sbstory-ideas-ask');
    const noteId = `sbstory-ideas-model-${topic || target.idea || 'story'}`;
    const buttons = h('div', 'sbstory-ideas-tools');
    for (const kind of kinds) {
        const key = askKey({ action: kind.action, ...target });
        const open = view.ask && askKey(view.ask) === key;
        buttons.append(act(kind.label, `ask-${key}`, () => {
            if (view.ask?.request) {
                say('Wait for the suggestions, or press Stop.');
                return;
            }
            if (open) view.ask = null;
            else openAsk(kind, target);
            draw();
        }, { disabled: !ready && !open, attrs: { 'aria-expanded': String(Boolean(open)), 'aria-describedby': noteId } }));
    }
    node.append(buttons, note(help && !ready ? help.NEEDS_MODEL : '', '', { id: noteId }));
    const { ask, typed } = view;
    if (ask && kinds.some((kind) => kind.action === ask.action) && ask.topic === topic && ask.idea === (target.idea ?? '')) node.append(askForm(ask, ready));
    if (typed.answers && !target.idea && typed.answers.topic === topic) node.append(answersForm(typed.answers));
    return node;
}

function tick(ask, key, label) {
    const input = h('input', 'sbstory-ideas-tick', '', { type: 'checkbox', 'data-sbstory-idea-control': `tick-${key}` });
    input.checked = ask[key];
    input.disabled = Boolean(ask.request);
    input.addEventListener('change', () => {
        ask[key] = input.checked;
        refreshSends();
    });
    const node = h('label', 'sbstory-ideas-tick-row');
    node.append(input, h('span', '', label));
    return node;
}

function askForm(ask, ready) {
    const form = h('form', 'sbstory-ideas-form', '', { onsubmit: (event) => { event.preventDefault(); void runAsk(ask); } });
    if (ask.action === 'whatif') {
        const { node, control } = box('premise', { label: 'What if...', value: view.typed.premise, placeholder: 'the ferry never came back', onInput: (value) => { view.typed.premise = value; refreshSends(); } });
        control.dataset.sbstoryIdeaControl = 'premise';
        form.append(node);
    }
    ask.sends = h('span', 'sbstory-ideas-sends-text');
    ask.exact = h('pre', 'sbstory-ideas-exact', '', { id: 'sbstory-ideas-exact', tabindex: '0', 'aria-label': 'The exact text', 'data-i18n-ignore': '' });
    ask.exact.hidden = !ask.showing;
    const show = act(ask.showing ? 'Hide' : 'Show', 'show', () => { ask.showing = !ask.showing; draw(); }, {
        variant: 'quiet', title: ask.showing ? 'Hide the exact text' : 'Show the exact text', attrs: { 'aria-expanded': String(ask.showing), 'aria-controls': 'sbstory-ideas-exact' },
    });
    ask.go = act(ask.request ? 'Stop' : kindOf(ask).go, 'go', ask.request ? () => ask.request.abort() : null, {
        variant: ask.request ? 'secondary' : 'primary', disabled: !ready && !ask.request, attrs: { type: ask.request ? 'button' : 'submit' },
    });
    form.append(tick(ask, 'includeOpen', TICK_OPEN), tick(ask, 'includeDiscarded', TICK_DISCARDED), row('sbstory-ideas-sends', ask.sends, show), ask.exact, ask.go,
        note(ask.request ? 'Thinking...' : ask.note, 'sbstory-ideas-ask-note', { role: 'status' }));
    return form;
}

const kindOf = (ask) => [...STORY_ASKS, ...TOPIC_ASKS, DEVELOP].find((kind) => kind.action === ask.action);

const PARTS = Object.freeze({
    idea: () => t`this idea`,
    premise: () => t`your what-if`,
    topic: ({ topic }) => topicLabel(topic),
    notes: ({ count }) => (count === 1 ? t`1 of your notes` : t`${count} of your notes`),
    story: () => t`recent story`,
    outline: () => t`outline`,
    cast: ({ count }) => t`${count} cast`,
    chosen: ({ count }) => (count === 1 ? t`1 chosen idea` : t`${count} chosen ideas`),
    open: ({ count }) => (count === 1 ? t`1 open idea` : t`${count} open ideas`),
    discarded: ({ count }) => (count === 1 ? t`the title of 1 discarded idea` : t`the titles of ${count} discarded ideas`),
});

/** The request as it stands now, with its 'Sends:' line and exact text brought up to date. */
function describe(ask) {
    const ideas = readIdeas();
    if (!help || !ideas) return null;
    const idea = ask.idea ? ideas.items.find((item) => item.id === ask.idea) : null;
    if (ask.idea && !idea) return null;
    const request = help.describeIdeasRequest(ask.action, { ideas, idea, premise: view.typed.premise, topic: ask.topic, includeOpen: ask.includeOpen, includeDiscarded: ask.includeDiscarded });
    if (ask.sends) ask.sends.textContent = t`Sends: ${request.parts.map((part) => PARTS[part.id](part)).join(', ')}.`;
    if (ask.exact) ask.exact.textContent = `${request.systemPrompt}\n\n${request.prompt}`.trim();
    return request;
}

function refreshSends() {
    if (view?.ask && !view.ask.request && sourceIsCurrent(view.source, api.ctx())) describe(view.ask);
}

function hasRoom(ideas) {
    return ideas.items.length + REPLY_IDEAS <= IDEA_LIMITS.ideas && ideasBytes(ideas) + REPLY_BYTES <= IDEA_LIMITS.ideasBytes;
}

async function runAsk(ask) {
    const mine = view;
    if (ask.request) return;
    const premise = whatIfPremise(mine.typed.premise);
    if (ask.action === 'whatif' && !premise) {
        ask.note = 'Write your what-if first.';
        draw();
        focusControl('premise');
        return;
    }
    if (!hasRoom(readIdeas())) {
        ask.note = IDEAS_FULL;
        draw();
        return;
    }
    if (mine.typed.answers && ask.action.endsWith('questions')) {
        ask.note = 'Save or throw away your last answers first.';
        draw();
        return;
    }
    const request = describe(ask);
    if (!request) return;
    const typed = mine.typed.premise;
    const anchor = anchorNow();
    const stop = ask.request = new AbortController();
    ask.note = '';
    draw();
    let result = null;
    try {
        result = await help.askForIdeas(ask.action, request, { signal: stop.signal });
        if (view !== mine) return;
        await keepReply(ask, result, { premise, anchor });
    } catch (error) {
        ask.note = stop.signal.aborted ? 'Stopped.' : failure(error);
        result = null;
    }
    ask.request = null;
    if (view !== mine) return;
    if (result) {
        // The ticks belong to the request that has just gone.
        mine.ask = null;
        if (ask.action === 'whatif' && mine.typed.premise === typed) {
            mine.typed.premise = '';
            forget('premise');
            keepDraft(mine);
        }
    }
    draw();
    if (result && ask.action.endsWith('questions')) focusControl('answer-0');
}

/** Saves a reply as open ideas. Questions wait for the writer's answers instead. */
async function keepReply(ask, result, { premise, anchor }) {
    if (ask.action.endsWith('questions')) {
        view.typed.answers = { topic: ask.topic, questions: result, values: result.map(() => '') };
        for (const key of [...view.boxes.keys()].filter((name) => name.startsWith('answer-'))) forget(key);
        say('Answer the ones you like. Leave the rest blank.');
        return;
    }
    const mine = view;
    let count = 0;
    await changeIdeas((ideas) => {
        const parent = ideas.items.find((idea) => idea.id === ask.idea);
        const made = Array.isArray(result)
            ? result.map((item) => newIdea({ ...item, kind: 'alternative', source: 'model', topic: ask.topic, anchor }))
            : [ask.action === 'whatif'
                ? newIdea({ kind: 'whatif', source: 'model', title: whatIfTitle(premise), premise, text: result, anchor })
                : newIdea({ kind: 'development', source: 'model', title: parent?.title || ideaName(parent), text: result, topic: parent?.topic, parentId: parent?.id, anchor })];
        count = made.length;
        // What was developed from an idea is meant to resemble it.
        return addIdeas(ideas, made.map((idea) => (ask.action !== 'develop' && likeDiscarded(ideas, idea) ? { ...idea, likeDiscarded: true } : idea)));
    }, { rebase: true });
    if (view !== mine) return;
    mine.list = OPEN;
    say(count === 1 ? t`1 new idea in Open.` : t`${count} new ideas in Open.`);
}

function answersForm(answers) {
    const form = h('form', 'sbstory-ideas-answers', '', { onsubmit: (event) => { event.preventDefault(); void saveAnswers(answers); } });
    answers.questions.forEach((item, index) => {
        const { node, control } = box(`answer-${index}`, { label: item.question, value: answers.values[index] ?? '', limit: 1400, onInput: (value) => { answers.values[index] = value; } });
        control.dataset.sbstoryIdeaControl = `answer-${index}`;
        node.querySelector('label').dataset.i18nIgnore = '';
        form.append(node);
        const chips = h('div', 'sbstory-ideas-tools');
        for (const suggestion of item.suggestions ?? []) {
            chips.append(button(suggestion, { title: t`Use this answer: ${suggestion}`, className: 'sbstory-ideas-suggestion', attrs: { 'data-i18n-ignore': '' }, onClick: () => {
                control.value = [control.value.trim(), suggestion].filter(Boolean).join('\n');
                control.dispatchEvent(new Event('input'));
                control.focus();
            } }));
        }
        if (chips.childElementCount) form.append(chips);
    });
    form.append(row('sbstory-codex-form-actions',
        act('Throw away', 'answers-drop', () => { dropAnswers(); say(''); draw(); focusControl('jot-any'); }),
        act('Save as one idea', 'answers-save', null, { variant: 'primary', attrs: { type: 'submit' } })));
    return form;
}

function dropAnswers() {
    view.typed.answers = null;
    for (const key of [...view.boxes.keys()].filter((name) => name.startsWith('answer-'))) forget(key);
    keepDraft(view);
}

async function saveAnswers(answers) {
    const mine = view;
    const text = answersText(answers.questions, answers.values);
    if (!text) {
        say('Answer at least one first.');
        focusControl('answer-0');
        return;
    }
    if (mine.savingAnswers) return;
    mine.savingAnswers = true;
    const saved = await change((ideas) => addIdeas(ideas, [newIdea({ kind: 'questions', text, topic: answers.topic, anchor: anchorNow() })]), 'Kept in Open.');
    mine.savingAnswers = false;
    if (!saved || view !== mine) return;
    dropAnswers();
    draw();
    focusControl(`jot-${answers.topic || 'any'}`);
}

/* The lists */

function lists(ideas) {
    const node = h('section', 'sbstory-ideas-lists', '', { 'aria-label': 'Your ideas' });
    const tabs = h('div', 'sbstory-ideas-tabs', '', { role: 'group', 'aria-label': 'Which ideas to show' });
    for (const id of IDEA_LISTS) {
        const count = listIdeas(ideas, id).length;
        const tab = act(LIST_LABELS[id], `list-${id}`, () => { view.list = id; draw(); }, { pressed: view.list === id, className: 'sbstory-ideas-tab' });
        tab.append(h('span', 'sbstory-ideas-count', String(count)));
        tabs.append(tab);
    }
    node.append(h('h4', 'sbstory-codex-heading', 'Your ideas'), tabs);
    if (view.list === DISCARDED) node.append(note('No model hears about these unless you tick the box for one request.'));
    if (view.list === CHOSEN) node.append(note('These go with every request made on this tab. Continue doesn\'t send them.'));
    const rows = nestIdeas(listIdeas(ideas, view.list));
    for (const { idea, children } of rows) {
        const item = ideaRow(idea, 'list');
        for (const child of children) item.append(ideaRow(child, 'list', true));
        node.append(item);
    }
    if (!rows.length) node.append(note({ [OPEN]: 'Nothing here yet. Jot an idea to start.', [CHOSEN]: 'Nothing chosen yet.', [DISCARDED]: 'Nothing discarded.' }[view.list], 'sbstory-ideas-empty'));
    return node;
}

const day = (stamp) => new Date(stamp).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

function whereMade(idea) {
    if (idea.anchor === null) return t`Made on ${day(idea.createdAt)}, before the first passage.`;
    const chapter = (api.getStoryMeta()?.outline ?? []).filter((entry) => entry.kind === 'chapter' && entry.anchor <= idea.anchor).at(-1);
    return chapter ? t`Made on ${day(idea.createdAt)}, from around ${chapter.title}.` : t`Made on ${day(idea.createdAt)}, from around passage ${idea.anchor + 1}.`;
}

function ideaRow(idea, place, nested = false) {
    const key = `${place}-${idea.id}`;
    const open = view.openIdea === key;
    const name = ideaName(idea);
    const node = h('div', `sbstory-ideas-row${nested ? ' sbstory-ideas-nested' : ''}${open ? ' sbstory-ideas-open' : ''}`, '', { dataset: { sbstoryIdea: idea.id } });
    if (view.typed.edit?.id === idea.id && open) {
        node.append(editForm(view.typed.edit));
        return node;
    }
    const top = h('div', 'sbstory-codex-row-text');
    top.append(h('strong', 'sbstory-codex-row-title', name, { 'data-i18n-ignore': '' }));
    const body = idea.title || open ? idea.text : '';
    if (body && body !== name) top.append(h('p', 'sbstory-ideas-text', body, { 'data-i18n-ignore': '' }));
    const labels = [idea.pinned && 'Pinned', place === 'list' && topicLabel(idea.topic), place !== 'list' && idea.status === CHOSEN && LIST_LABELS[CHOSEN], idea.status === OPEN && idea.likeDiscarded && 'Like one you discarded'].filter(Boolean);
    if (labels.length) top.append(row('sbstory-ideas-labels', ...labels.map((label) => h('span', 'sbstory-cast-label', label))));
    node.append(top, quickActions(idea, key, open, name));
    if (open) node.append(...details(idea, key, name));
    return node;
}

function move(idea, status, done, key) {
    return change((ideas) => updateIdea(ideas, idea.id, { status, likeDiscarded: undefined }), done).then((saved) => {
        if (saved) focusControl(view?.body.querySelector(`[data-sbstory-idea-control="${CSS.escape(`more-${key}`)}"]`) ? `more-${key}` : `list-${view?.list}`);
    });
}

function quickActions(idea, key, open, name) {
    const node = h('div', 'sbstory-codex-row-actions');
    if (idea.status === OPEN) {
        node.append(act('Choose', `choose-${key}`, () => void move(idea, CHOSEN, 'It\'s in Chosen.', key), { title: t`Choose ${name}` }),
            act('Discard', `discard-${key}`, () => void move(idea, DISCARDED, 'It\'s in Discarded, in case you want it back.', key), { title: t`Discard the idea ${name}` }));
    } else if (idea.status === CHOSEN) {
        node.append(act('Use this idea', `use-${key}`, () => toggleUse(idea, key), { title: t`Use this idea: ${name}`, attrs: { 'aria-expanded': String(open && view.using === key) } }));
    } else {
        node.append(act('Restore', `restore-${key}`, () => void move(idea, OPEN, 'It\'s back in Open.', key), { title: t`Restore ${name}` }));
    }
    node.append(act(open ? 'Less' : 'More', `more-${key}`, () => {
        view.openIdea = open ? '' : key;
        view.using = '';
        view.ruling = false;
        if (!view.ask?.request && view.ask?.idea) view.ask = null;
        draw();
    }, { title: open ? t`Less about ${name}` : t`More about ${name}`, variant: 'quiet', attrs: { 'aria-expanded': String(open) } }));
    return node;
}

function toggleUse(idea, key) {
    view.using = view.using === key ? '' : key;
    view.openIdea = key;
    view.ruling = false;
    draw();
    focusControl(`use-${key}`);
}

function details(idea, key, name) {
    const parent = idea.parentId && readIdeas().items.find((item) => item.id === idea.parentId);
    const facts = [whereMade(idea), parent && t`Developed from ${ideaName(parent)}.`, ...idea.usedAs.map((use) => USED[use.way]?.(day(use.at)))].filter(Boolean);
    const tools = h('div', 'sbstory-ideas-tools');
    const out = [note(facts.join(' '), 'sbstory-ideas-facts'), tools];
    const patch = (values, done) => void change((ideas) => updateIdea(ideas, idea.id, values), done);
    if (idea.status !== CHOSEN) tools.append(act('Use this idea', `use-${key}`, () => toggleUse(idea, key), { title: t`Use this idea: ${name}`, attrs: { 'aria-expanded': String(view.using === key) } }));
    tools.append(
        act('Edit', `edit-${key}`, () => edit(idea, key), { title: t`Edit ${name}` }),
        act(idea.pinned ? 'Unpin' : 'Pin', `pin-${key}`, () => patch({ pinned: !idea.pinned }, idea.pinned ? 'Unpinned.' : 'Pinned to the top of its list.'), { title: idea.pinned ? t`Unpin ${name}` : t`Pin ${name}` }),
        act('Move up', `up-${key}`, () => void change((ideas) => moveIdea(ideas, idea.id, -1)), { title: t`Move ${name} up` }),
        act('Move down', `down-${key}`, () => void change((ideas) => moveIdea(ideas, idea.id, 1)), { title: t`Move ${name} down` }),
    );
    if (idea.status === CHOSEN) {
        tools.append(act('Back to Open', `reopen-${key}`, () => void move(idea, OPEN, 'It\'s back in Open.', key), { title: t`Put ${name} back in Open` }),
            act('Discard', `discard-${key}`, () => void move(idea, DISCARDED, 'It\'s in Discarded, in case you want it back.', key), { title: t`Discard the idea ${name}` }));
    }
    if (idea.status === DISCARDED) tools.append(act('Delete for good', `delete-${key}`, () => void remove(idea, name), { title: t`Delete ${name} for good` }));
    if (view.using === key) out.push(useList(idea, key));
    out.push(askTools([DEVELOP], { idea: idea.id }));
    return out;
}

async function remove(idea, name) {
    const mine = view;
    if (!await confirmPopup(t`Delete ${name} for good? It can't be undone.`) || view !== mine) return;
    if (await change((ideas) => deleteIdea(ideas, idea.id), 'Deleted for good.')) focusControl(`list-${mine.list}`);
}

/* Editing */

function edit(idea, key) {
    const { typed } = view;
    const unsaved = typed.edit && typed.edit.id !== idea.id && (typed.edit.title !== typed.edit.base.title || typed.edit.text !== typed.edit.base.text);
    if (unsaved) {
        say('You have changes in another idea. Save or cancel those first.');
        showEdited(view);
        draw();
        focusControl('edit-text');
        return;
    }
    const base = { title: idea.title, text: idea.text };
    typed.edit = { id: idea.id, ...base, base };
    view.openIdea = key;
    forget('edit-title');
    forget('edit-text');
    draw();
    focusControl('edit-text');
}

function editForm(values) {
    const form = h('form', 'sbstory-ideas-form', '', { onsubmit: (event) => { event.preventDefault(); void saveEdit(values); } });
    const heading = box('edit-title', { label: 'Title', value: values.title, limit: IDEA_LIMITS.titleBytes, single: true, onInput: (value) => { values.title = value; } });
    const text = box('edit-text', { label: 'Idea', value: values.text, onInput: (value) => { values.text = value; } });
    heading.control.dataset.sbstoryIdeaControl = 'edit-title';
    text.control.dataset.sbstoryIdeaControl = 'edit-text';
    form.append(heading.node, text.node, row('sbstory-codex-form-actions',
        act('Cancel', 'edit-cancel', () => closeEdit(values)),
        act('Save', 'edit-save', null, { variant: 'primary', attrs: { type: 'submit' } })));
    return form;
}

function closeEdit(values) {
    view.typed.edit = null;
    forget('edit-title');
    forget('edit-text');
    keepDraft(view);
    draw();
    view.body.querySelector(`[data-sbstory-idea="${CSS.escape(values.id)}"] [data-sbstory-idea-control^="edit-"]`)?.focus();
}

async function saveEdit(values) {
    const mine = view;
    if (!values.title.trim() && !values.text.trim()) {
        say('Write a few words first.');
        focusControl('edit-text');
        return;
    }
    if (mine.savingEdit) return;
    mine.savingEdit = true;
    const { title, text } = values;
    let gone = false;
    const saved = await change((ideas) => {
        gone = !ideas.items.some((idea) => idea.id === values.id);
        // An idea deleted elsewhere comes back as a new one, so the words are not lost.
        return gone ? addIdeas(ideas, [newIdea({ title, text, anchor: anchorNow() })]) : updateIdea(ideas, values.id, { title, text });
    }, 'Saved.');
    mine.savingEdit = false;
    if (saved && view === mine && mine.typed.edit === values) closeEdit(values);
}

/* Using an idea */

function useList(idea, key) {
    const node = h('div', 'sbstory-ideas-uses', '', { role: 'group', 'aria-label': 'Use this idea' });
    if (view.ruling) {
        node.append(note('This is the exact text that joins this story\'s rules. It\'s sent with every passage.'),
            h('pre', 'sbstory-ideas-exact', ruleText(idea), { 'data-i18n-ignore': '', tabindex: '0', 'aria-label': 'The exact text' }),
            row('sbstory-codex-form-actions',
                act('Cancel', `rules-cancel-${key}`, () => { view.ruling = false; draw(); focusControl(`way-rules-${key}`); }),
                act('Add to this story\'s rules', `rules-add-${key}`, () => void use(idea, 'rules', key), { variant: 'primary' })));
        return node;
    }
    for (const way of waysToUse(idea)) {
        const noteId = `sbstory-ideas-way-${key}-${way.id}`;
        node.append(row('sbstory-ideas-way',
            act(way.label, `way-${way.id}-${key}`, () => {
                if (way.id === 'rules') {
                    view.ruling = true;
                    draw();
                    focusControl(`rules-add-${key}`);
                } else void use(idea, way.id, key);
            }, { disabled: Boolean(way.blocked), attrs: { 'aria-describedby': noteId } }),
            note(way.blocked || way.effect, '', { id: noteId })));
    }
    return node;
}

async function use(idea, way, key) {
    const mine = view;
    if (mine.usingNow) return;
    mine.usingNow = true;
    try {
        const done = await useIdea(idea, way, mine.actions);
        if (view !== mine) return;
        mine.using = '';
        mine.ruling = false;
        say(done);
        draw();
        if (way !== 'direction' && way !== 'workshop') focusControl(`use-${key}`);
    } catch (error) {
        if (view === mine) say(failure(error));
    } finally {
        mine.usingNow = false;
    }
}

async function sendToWizard() {
    const mine = view;
    const answers = wizardAnswers(readIdeas());
    if (!answers) return;
    const sent = listIdeas(readIdeas(), CHOSEN).filter((idea) => idea.topic).map((idea) => idea.id);
    try {
        await mine.actions.openWizard({ answers });
    } catch (error) {
        if (view === mine) say(failure(error));
        return;
    }
    if (view === mine) await change((ideas) => sent.reduce((all, id) => recordUse(all, id, 'wizard'), ideas), 'They\'re in the Story Wizard.', { rebase: true });
}
