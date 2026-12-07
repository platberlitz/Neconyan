/**
 * Prewriter: plans the next passage before the prose model writes it.
 *
 * The writer gives a direction, optionally answers two to four clarifying questions, then gets
 * an editable brief (short, normal or extensive). `Write from Brief` sends the brief to the
 * prose model as the one-off direction and clears it once the passage lands. The brief and the
 * writer's choices live in `chat_metadata.story_mode.prewriter`; nothing here touches settings.
 */
import { captureSource, assertCurrentSource } from './state-contract.js';
import * as api from './api.js';
import { button, h } from './dom.js';
import { summaryDigest } from './compaction.js';
import { parseJsonArray, renderTemplate, requestState, storyExcerpt, systemPromptFor } from './prompt-blocks.js';
import { ROLE_PREWRITER } from './routing.js';

export const BRIEF_LEVELS = Object.freeze(['short', 'normal', 'extensive']);
export const BRIEF_LEVEL_LABELS = Object.freeze({ short: 'Short', normal: 'Normal', extensive: 'Extensive' });
export const BRIEF_TEMPLATES = Object.freeze({ short: 'prewriterShort', normal: 'prewriterNormal', extensive: 'prewriterExtensive' });
export const BRIEF_LENGTHS = Object.freeze({ short: 250, normal: 600, extensive: 1100 });
export const MAX_BRIEF_CHARS = 4000;
export const MIN_QUESTIONS = 2;
export const MAX_QUESTIONS = 4;
export const MAX_SUGGESTIONS = 3;
/** Side requests keep the model's thinking budget; the prewriter is where it helps most. */
export const PREWRITER_REQUEST = Object.freeze({ role: ROLE_PREWRITER, preserveReasoningBudget: true });

const QUESTION_CHARS = 240;
const SUGGESTION_CHARS = 120;
const ANSWER_CHARS = 400;
const DIRECTION_CHARS = 1000;

function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clean(value, max) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
}

/** Model replies may carry reasoning or a code fence around the brief. */
export function cleanBrief(value) {
    return String(value ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/giu, '')
        .replace(/^```[a-z]*\n?|```$/giu, '')
        .replace(/\r\n?/gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim()
        .slice(0, MAX_BRIEF_CHARS);
}

export function normalizePrewriterMeta(raw) {
    const source = isPlain(raw) ? raw : {};
    const meta = {};
    const brief = cleanBrief(source.activeBrief);
    if (brief) meta.activeBrief = brief;
    if (BRIEF_LEVELS.includes(source.level) && source.level !== 'normal') meta.level = source.level;
    if (source.clarify === true) meta.clarify = true;
    if (source.guided === true) meta.guided = true;
    if (Number.isFinite(source.updatedAt)) meta.updatedAt = source.updatedAt;
    return meta;
}

export function getPrewriter() {
    const meta = normalizePrewriterMeta(api.getStudioMeta?.('prewriter'));
    return { activeBrief: '', level: 'normal', clarify: false, guided: false, ...meta };
}

/** Merges `patch` into the saved prewriter notes; empty values drop out. */
export async function savePrewriter(patch) {
    const next = normalizePrewriterMeta({ ...api.getStudioMeta?.('prewriter'), ...patch, updatedAt: Date.now() });
    const keys = Object.keys(next).filter((key) => key !== 'updatedAt');
    await api.setStudioMeta({ prewriter: keys.length ? next : null });
    return getPrewriter();
}

export function setActiveBrief(brief) {
    return savePrewriter({ activeBrief: cleanBrief(brief) });
}

export function clearActiveBrief() {
    return savePrewriter({ activeBrief: '' });
}

/** Summaries of compacted chapters first, then the end of the visible story. */
export function storyForPlanning(maxChars = 6000) {
    const digest = summaryDigest?.(Math.floor(maxChars / 3)) ?? '';
    const excerpt = storyExcerpt(maxChars - digest.length);
    return [digest && `Earlier chapters, summarised:\n${digest}`, excerpt].filter(Boolean).join('\n\n');
}

// ---------------------------------------------------------------- questions

export function normalizeQuestion(raw) {
    if (typeof raw === 'string') {
        const question = clean(raw, QUESTION_CHARS);
        return question ? { question, suggestions: [] } : null;
    }
    if (!isPlain(raw)) return null;
    const question = clean(raw.question ?? raw.q ?? raw.text ?? raw.prompt, QUESTION_CHARS);
    if (!question) return null;
    const list = Array.isArray(raw.suggestions) ? raw.suggestions : (Array.isArray(raw.options) ? raw.options : (Array.isArray(raw.answers) ? raw.answers : []));
    const suggestions = [...new Set(list.map((item) => clean(typeof item === 'string' ? item : item?.text ?? item?.label, SUGGESTION_CHARS)).filter(Boolean))];
    return { question, suggestions: suggestions.slice(0, MAX_SUGGESTIONS) };
}

/** Two to four questions from a reply, or an empty list when it has fewer than two. */
export function parseQuestions(reply) {
    const items = parseJsonArray(reply)
        ?? String(reply ?? '').split('\n').map((line) => line.match(/^\s*(?:\d+[.)]|[-*\u2022])\s+(.+\?)\s*$/u)?.[1]).filter(Boolean);
    const seen = new Set();
    const questions = [];
    for (const item of items) {
        const question = normalizeQuestion(item);
        const key = question?.question.toLowerCase();
        if (!question || seen.has(key)) continue;
        seen.add(key);
        questions.push(question);
        if (questions.length >= MAX_QUESTIONS) break;
    }
    return questions.length >= MIN_QUESTIONS ? questions : [];
}

export async function askClarifyingQuestions({ direction = '', count = 3, signal } = {}) {
    const state = requestState({ role: 'prewriter', direction });
    const reply = await api.runRoleRequest(PREWRITER_REQUEST.role, {
        kind: 'prewriter',
        systemPrompt: systemPromptFor('prewriter', state),
        prompt: renderTemplate('clarifyQuestions', {
            count: String(Math.min(MAX_QUESTIONS, Math.max(MIN_QUESTIONS, count))),
            direction: clean(direction, DIRECTION_CHARS),
            story: storyForPlanning(),
        }),
        responseLength: 500,
        signal,
    });
    return parseQuestions(reply);
}

/** The writer's answers as plain lines for the brief template; unanswered questions stay out. */
export function formatAnswers(questions = [], answers = []) {
    const lines = [];
    questions.forEach((item, index) => {
        const answer = clean(answers[index], ANSWER_CHARS);
        if (answer) lines.push(`- ${item.question} ${answer}`);
    });
    return lines.length ? `The writer's answers:\n${lines.join('\n')}` : '';
}

// ---------------------------------------------------------------- brief

export async function draftBrief({ direction = '', questions = [], answers = [], level, signal } = {}) {
    const source = captureSource(api.ctx());
    const chosen = BRIEF_LEVELS.includes(level) ? level : getPrewriter().level;
    const state = requestState({ role: 'prewriter', direction });
    const reply = await api.runRoleRequest(PREWRITER_REQUEST.role, {
        kind: 'prewriter',
        systemPrompt: systemPromptFor('prewriter', state),
        prompt: renderTemplate(BRIEF_TEMPLATES[chosen], {
            answers: formatAnswers(questions, answers),
            direction: clean(direction, DIRECTION_CHARS),
            story: storyForPlanning(),
        }),
        responseLength: BRIEF_LENGTHS[chosen],
        signal,
    });
    assertCurrentSource(source, api.ctx());
    signal?.throwIfAborted();
    const brief = cleanBrief(reply);
    if (!brief) throw new Error('The Prewriter sent back an empty brief. Try again or write one yourself.');
    await savePrewriter({ activeBrief: brief, level: chosen });
    return brief;
}

/** The direction a brief becomes for the prose model. */
export function briefDirection(brief) {
    const value = cleanBrief(brief);
    if (!value) return '';
    return renderTemplate('continue', { direction: value }) || value;
}

/**
 * Writes the next passage from the brief (the saved one unless `brief` is given), then clears the
 * saved brief once the passage arrives. Resolves to whether a passage was written.
 */
export async function writeFromBrief({ brief, ...options } = {}) {
    const source = captureSource(api.ctx());
    const value = cleanBrief(brief ?? getPrewriter().activeBrief);
    if (!value) throw new Error('Write or draft a brief first.');
    if (brief !== undefined && value !== getPrewriter().activeBrief) await setActiveBrief(value);
    assertCurrentSource(source, api.ctx());
    const success = await api.continueStory({ ...options, direction: briefDirection(value), kind: 'continue' });
    assertCurrentSource(source, api.ctx());
    if (success && getPrewriter().activeBrief === value) await clearActiveBrief();
    return success;
}

// ---------------------------------------------------------------- panel

/**
 * Renders the Prewriter panel. hooks.toast(kind, message) defaults to the Studio's toast;
 * hooks.direction() may seed the direction box. Returns a cleanup function.
 */
export function renderPrewriterPanel(container, hooks = {}) {
    if (!container) return () => {};
    const notify = hooks.toast ?? api.toast;
    let state = getPrewriter();
    let questions = [];
    let answers = [];
    let busy = false;
    let controller = null;
    let disposed = false;

    const root = h('div', 'sbstory-prewriter');

    const levels = h('div', 'sbstory-prewriter-levels', '', { role: 'group', 'aria-label': 'Brief length' });
    const levelButtons = BRIEF_LEVELS.map((level) => button(BRIEF_LEVEL_LABELS[level], {
        className: 'sbstory-prewriter-level',
        pressed: state.level === level,
        attrs: { 'data-sbstory-level': level },
        onClick: () => commit({ level }),
    }));
    levels.append(...levelButtons);

    const clarify = button('Clarify Before Writing', {
        className: 'sbstory-prewriter-clarify',
        pressed: state.clarify,
        title: 'Ask a few questions before drafting the brief',
        onClick: () => commit({ clarify: !state.clarify }),
    });

    const direction = h('textarea', 'text_pole sbstory-prewriter-direction', '', {
        rows: 2,
        maxlength: DIRECTION_CHARS,
        placeholder: 'What should happen next?',
        'aria-label': 'Direction for the brief',
    });
    direction.value = hooks.direction?.() ?? '';

    const draft = button('Draft brief', { className: 'sbstory-prewriter-draft', onClick: () => start() });
    const status = h('p', 'sbstory-prewriter-status', '', { 'aria-live': 'polite' });
    const questionList = h('div', 'sbstory-prewriter-questions');

    const brief = h('textarea', 'text_pole sbstory-prewriter-brief', '', {
        rows: 6,
        maxlength: MAX_BRIEF_CHARS,
        placeholder: 'Your brief appears here. You can edit it before writing.',
        'aria-label': 'Brief',
        'data-i18n-ignore': true,
    });
    brief.value = state.activeBrief;
    brief.addEventListener('change', () => commit({ activeBrief: brief.value }));
    brief.addEventListener('input', () => {
        write.disabled = busy || !brief.value.trim();
        discard.disabled = write.disabled;
    });

    const write = button('Write from Brief', { className: 'sbstory-prewriter-write', onClick: () => writeBrief() });
    const discard = button('Discard brief', { className: 'sbstory-prewriter-discard', onClick: () => commit({ activeBrief: '' }) });

    const options = h('div', 'sbstory-prewriter-options');
    options.append(levels, clarify);
    const actions = h('div', 'sbstory-prewriter-actions');
    actions.append(draft);
    const briefActions = h('div', 'sbstory-prewriter-brief-actions');
    briefActions.append(write, discard);
    root.append(options, direction, actions, status, questionList, brief, briefActions);
    container.replaceChildren(root);

    function draw() {
        levelButtons.forEach((node, index) => node.setAttribute('aria-pressed', String(state.level === BRIEF_LEVELS[index])));
        clarify.setAttribute('aria-pressed', String(state.clarify));
        draft.disabled = busy;
        write.disabled = busy || !brief.value.trim();
        discard.disabled = busy || !brief.value.trim();
        if (document.activeElement !== brief) brief.value = state.activeBrief;
        drawQuestions();
    }

    function drawQuestions() {
        if (!questions.length) {
            questionList.replaceChildren();
            return;
        }
        const cards = questions.map((item, index) => {
            const card = h('div', 'sbstory-prewriter-question');
            const input = h('input', 'text_pole sbstory-prewriter-answer', '', {
                type: 'text',
                maxlength: ANSWER_CHARS,
                placeholder: 'Your answer',
                'aria-label': item.question,
            });
            input.value = answers[index] ?? '';
            input.addEventListener('input', () => {
                answers[index] = input.value;
            });
            const chips = h('div', 'sbstory-prewriter-suggestions');
            chips.append(...item.suggestions.map((suggestion) => button(suggestion, {
                className: 'sbstory-prewriter-suggestion',
                pressed: answers[index] === suggestion,
                onClick: () => {
                    answers[index] = suggestion;
                    drawQuestions();
                },
            })));
            card.append(h('p', 'sbstory-prewriter-question-text', item.question), chips, input);
            return card;
        });
        const footer = h('div', 'sbstory-prewriter-question-actions');
        footer.append(
            button('Draft brief from answers', { className: 'sbstory-prewriter-answered', disabled: busy, onClick: () => compose() }),
            button('Skip & Write now', { className: 'sbstory-prewriter-skip', disabled: busy, onClick: () => skip() }),
        );
        questionList.replaceChildren(...cards, footer);
    }

    async function commit(patch) {
        if (disposed) return;
        try {
            state = await savePrewriter(patch);
        } catch (error) {
            notify('error', error?.message || 'The brief could not be saved.');
        }
        if (!disposed) draw();
    }

    async function run(label, task) {
        if (busy) return null;
        busy = true;
        controller = new AbortController();
        status.textContent = label;
        draw();
        try {
            return await task(controller.signal);
        } catch (error) {
            if (!disposed && error?.name !== 'AbortError') notify('error', error?.message || 'The Prewriter could not finish.');
            return null;
        } finally {
            busy = false;
            controller = null;
            if (!disposed) {
                status.textContent = '';
                draw();
            }
        }
    }

    async function start() {
        if (state.clarify) {
            const asked = await run('Thinking of questions\u2026', (signal) => askClarifyingQuestions({ direction: direction.value, signal }));
            if (disposed || asked === null) return;
            if (asked.length) {
                questions = asked;
                answers = [];
                draw();
                return;
            }
        }
        await compose();
    }

    async function compose() {
        const drafted = await run('Drafting the brief\u2026', (signal) => draftBrief({ direction: direction.value, questions, answers, level: state.level, signal }));
        if (disposed || drafted === null) return;
        questions = [];
        answers = [];
        state = getPrewriter();
        brief.value = state.activeBrief;
        draw();
    }

    async function skip() {
        questions = [];
        answers = [];
        const text = clean(direction.value, DIRECTION_CHARS);
        draw();
        try {
            await api.continueStory({ direction: text, kind: 'continue' });
        } catch (error) {
            notify('error', error?.message || 'The passage could not be written.');
        }
    }

    async function writeBrief() {
        const written = await run('Writing from the brief\u2026', () => writeFromBrief({ brief: brief.value }));
        if (disposed) return;
        if (written) {
            state = getPrewriter();
            brief.value = '';
            draw();
        }
    }

    draw();
    return () => {
        disposed = true;
        controller?.abort();
        root.remove();
    };
}
