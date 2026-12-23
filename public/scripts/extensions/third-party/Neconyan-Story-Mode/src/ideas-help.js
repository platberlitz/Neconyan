/**
 * Asking a model about ideas. `describeIdeasRequest` builds the whole request, and both the
 * 'Sends:' line and the call itself use what it returns, so the two can't disagree. Open and
 * discarded ideas stay out unless this one request asks for them, and people come from
 * `castForModel`, so Private notes and people switched Off never leave.
 */
import * as api from './api.js';
import { helpReady, NEEDS_MODEL, peopleForRequest } from './cast-help.js';
import { clipBytes, utf8Bytes } from './cast-model.js';
import { CHOSEN, DISCARDED, IDEA_LIMITS, ideaName, ideaText, listIdeas, OPEN, pickAlternatives, pickQuestions, topicLabel, whatIfPremise } from './ideas-model.js';
import { cleanBrief, normalizeQuestion, PREWRITER_REQUEST, storyForPlanning } from './prewriter.js';
import { parseJsonArray, renderTemplate, requestState, systemPromptFor } from './prompt-blocks.js';
import { assertCurrentSource, captureSource } from './state-contract.js';

export { helpReady, NEEDS_MODEL };

const IDEA_BYTES = 1600;
const LIST_BYTES = 12000;
const DISCARDED_BYTES = 4000;
const OUTLINE_BYTES = 3000;
const JSON_ONLY = 'Reply with a JSON array and nothing else.';

const TASKS = Object.freeze({
    'foundation-questions': ['Ask the writer 4 short questions that help them decide this part for themselves.', `${JSON_ONLY} Each item has "question" and "suggestions" (two or three short possible answers).`].join('\n'),
    'foundation-options': ['Suggest 4 clearly different ways this part could go. Keep to what the writer has already settled.', `${JSON_ONLY} Each item has "title" (two to seven words) and "text" (one to three sentences).`].join('\n'),
});

/** Each action's template, reply length and how its reply is read. */
const ACTIONS = Object.freeze({
    questions: { template: 'ideaQuestions', count: '4', responseLength: 900, read: readQuestions },
    alternatives: { template: 'ideaAlternatives', count: '4', responseLength: 900, read: readAlternatives },
    whatif: { template: 'ideaWhatIf', responseLength: 900, read: readText },
    develop: { template: 'ideaDevelop', responseLength: 1200, read: readText },
    'foundation-questions': { template: 'ideaFoundation', responseLength: 900, read: readQuestions },
    'foundation-options': { template: 'ideaFoundation', responseLength: 900, read: readAlternatives },
});
const NOTHING_FITS = 'The model sent back nothing that fits here. Try again.';

function readQuestions(reply) {
    return pickQuestions((parseJsonArray(reply) ?? []).map(normalizeQuestion));
}

function readAlternatives(reply) {
    return pickAlternatives(parseJsonArray(reply) ?? []);
}

function readText(reply) {
    return ideaText(cleanBrief(reply));
}

/** As many of `ideas` as fit, each written by `write`. */
function gather(ideas, write, limit) {
    const lines = [];
    let room = limit;
    for (const idea of ideas) {
        const line = write(idea);
        room -= utf8Bytes(line) + 1;
        if (room < 0) break;
        lines.push(line);
    }
    return lines;
}

const oneIdea = (idea) => {
    const topic = topicLabel(idea.topic);
    const body = [idea.premise && `What if: ${whatIfPremise(idea.premise)}`, idea.text].filter(Boolean).join('\n');
    return [topic && `${topic}:`, [idea.title, body].filter(Boolean).join('\n')].filter(Boolean).join(' ');
};
const briefIdea = (idea) => `- ${clipBytes(oneIdea(idea), IDEA_BYTES).trim()}`;
const titled = (heading, lines) => (lines.length ? `${heading}\n${lines.join('\n')}` : '');

function outlineText() {
    const entries = api.getStoryMeta()?.outline ?? [];
    const lines = gather(entries, (entry) => (entry.kind === 'scene' ? `  - Scene: ${entry.title}` : `- Chapter: ${entry.title}`), OUTLINE_BYTES);
    return titled('Outline so far:', lines);
}

/** What the writer has put under a foundation. A suggestion nobody has picked yet isn't theirs, so it waits. */
export function topicNotes(ideas, topic) {
    return [...listIdeas(ideas, CHOSEN), ...listIdeas(ideas, OPEN).filter((idea) => idea.source === 'me')].filter((idea) => idea.topic === topic);
}

/**
 * The request for one action, ready to send, with `parts` naming what is in it:
 * `[{ id, count, topic }]`. Reads the open story and changes nothing.
 */
export function describeIdeasRequest(action, { ideas, idea = null, premise = '', topic = '', includeOpen = false, includeDiscarded = false } = {}) {
    const { template, count = '' } = ACTIONS[action];
    const foundation = template === 'ideaFoundation';
    const parts = [];
    const add = (id, amount = 1, extra = {}) => {
        if (amount) parts.push({ id, count: amount, ...extra });
    };
    const vars = { count };

    if (foundation) {
        const notes = gather(topicNotes(ideas, topic), briefIdea, LIST_BYTES);
        Object.assign(vars, { topic: topicLabel(topic), task: TASKS[action], notes: titled('What the writer has so far for this part:', notes) });
        add('topic', 1, { topic });
        add('notes', notes.length);
        vars.story = api.ctx().chat?.length ? '' : 'None of the story is written yet.';
    } else {
        const story = storyForPlanning();
        const outline = outlineText();
        if (action === 'develop') {
            vars.idea = `The idea:\n${clipBytes(oneIdea(idea), IDEA_LIMITS.titleBytes + 2 * IDEA_LIMITS.textBytes)}`;
            add('idea');
        }
        if (action === 'whatif') {
            vars.premise = whatIfPremise(premise);
            add('premise');
        }
        vars.story = story ? `Story so far:\n${story}` : 'None of the story is written yet.';
        vars.outline = outline;
        add('story', story ? 1 : 0);
        add('outline', outline ? 1 : 0);
    }

    const people = peopleForRequest();
    vars.cast = people.text;
    add('cast', people.count);

    const said = new Set([idea?.id, ...(foundation ? topicNotes(ideas, topic).map((item) => item.id) : [])]);
    const chosen = gather(listIdeas(ideas, CHOSEN).filter((item) => !said.has(item.id) && (!foundation || item.topic)), briefIdea, LIST_BYTES);
    const open = includeOpen ? gather(listIdeas(ideas, OPEN).filter((item) => !said.has(item.id)), briefIdea, LIST_BYTES) : [];
    const discarded = includeDiscarded ? gather(listIdeas(ideas, DISCARDED).filter((item) => !said.has(item.id)), (item) => `- ${ideaName(item)}`, DISCARDED_BYTES) : [];
    vars.ideas = [
        titled(foundation ? 'Already settled for the other parts:' : 'Ideas the writer has chosen for this story:', chosen),
        titled('Ideas the writer is still weighing up:', open),
    ].filter(Boolean).join('\n\n');
    vars.discarded = titled('The writer has turned these down. Suggest something else:', discarded);
    add('chosen', chosen.length);
    add('open', open.length);
    add('discarded', discarded.length);

    return {
        systemPrompt: systemPromptFor('prewriter', requestState({ role: 'prewriter' })),
        prompt: renderTemplate(template, vars),
        parts,
    };
}

/**
 * Sends `request`, built by `describeIdeasRequest` for the same action. Resolves to questions,
 * suggestions or text, depending on the action. Nothing is saved here.
 */
export async function askForIdeas(action, request, { signal } = {}) {
    const { read, responseLength } = ACTIONS[action];
    const source = captureSource(api.ctx());
    const reply = await api.runRoleRequest(PREWRITER_REQUEST.role, {
        kind: 'prewriter',
        systemPrompt: request.systemPrompt,
        prompt: request.prompt,
        responseLength,
        signal,
    });
    assertCurrentSource(source, api.ctx());
    signal?.throwIfAborted();
    const result = read(reply);
    if (!result.length) throw new Error(NOTHING_FITS);
    return result;
}
