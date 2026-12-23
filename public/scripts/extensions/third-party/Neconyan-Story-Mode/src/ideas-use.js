/**
 * Putting an idea to work. These are the only actions on the Ideas tab that touch the story, and
 * each one runs only after the writer picks it.
 */
import * as api from './api.js';
import { addBeat } from './beats.js';
import { addEntry, anchorRevision, newEntryId } from './binder.js';
import { clipBytes } from './cast-model.js';
import { changeIdeas } from './ideas.js';
import { addIdeas, CHOSEN, IDEA_LIMITS, ideaName, ideaText, likeDiscarded, listIdeas, newIdea, recordUse } from './ideas-model.js';
import { renderAll } from './manuscript.js';
import { assertCurrentSource, captureSource } from './state-contract.js';
import { closePane } from './studio.js';
import { getDirectionText, setDirectionText } from './ui.js';

const BEAT_CHARACTERS = 600;
const NOT_SAVED = 'That wasn\'t saved. Check your connection and try again.';
const NEEDS_PASSAGE = 'Write a first passage, then this has somewhere to go.';

/** What an idea says, as it goes into a direction, a rule or a beat. */
export function wordsOf(idea) {
    return idea.text.startsWith(idea.title) ? idea.text : [idea.title, idea.text].filter(Boolean).join('\n');
}

/** The passage the story had reached, or null before the first one. */
export function anchorNow() {
    const index = api.lastIndex();
    return index >= 0 ? index : null;
}

/** Keeps a suggestion from elsewhere, such as a direction card, as an open idea. */
export function keepIdea({ title = '', text = '' }) {
    const anchor = anchorNow();
    return changeIdeas((ideas) => {
        const idea = newIdea({ kind: 'alternative', source: 'model', title: clipBytes(String(title), IDEA_LIMITS.titleBytes), text: ideaText(text), anchor });
        return idea ? addIdeas(ideas, [{ ...idea, ...(likeDiscarded(ideas, idea) ? { likeDiscarded: true } : {}) }]) : ideas;
    }, { rebase: true });
}

/** The ways to use an idea in the order they are offered. `effect` says what each one does. */
export function waysToUse(idea) {
    const empty = api.lastIndex() < 0 ? NEEDS_PASSAGE : '';
    const long = wordsOf(idea).length > BEAT_CHARACTERS;
    return [
        { id: 'chapter', label: 'Add to outline as a chapter', effect: 'A chapter heading with this title. Continue doesn\'t send it. The Workshop can see your outline.', blocked: empty },
        { id: 'scene', label: 'Add to outline as a scene', effect: 'A scene heading with this title. Continue doesn\'t send it. The Workshop can see your outline.', blocked: empty },
        { id: 'beat', label: 'Make it a beat', effect: long ? 'This one steers the next Continue. A beat holds the first 600 characters.' : 'This one steers the next Continue.', blocked: empty },
        { id: 'direction', label: 'Set as the next direction', effect: 'Fills the Direction box for you to read and change. It\'s used once.', blocked: '' },
        { id: 'rules', label: 'Add to story rules', effect: 'Sent with every passage of this story from now on. You\'ll see the exact text first.', blocked: '' },
        { id: 'workshop', label: 'Send to Workshop', effect: 'Puts the idea in a Workshop message. It goes to the Workshop\'s model when you press Send there.', blocked: api.isBlankStory() ? 'Workshop needs a story with a character for now.' : '' },
    ];
}

async function saveMeta(patch) {
    if (await api.updateStoryMeta(patch) === false) throw new Error(NOT_SAVED);
    renderAll();
}

function addHeading(idea, kind) {
    const anchor = api.lastIndex();
    const outline = api.getStoryMeta()?.outline ?? [];
    const parent = kind === 'scene' ? [...outline].reverse().find((entry) => entry.kind === 'chapter' && entry.anchor <= anchor)?.id ?? null : null;
    const rev = anchorRevision(api.messageAt(anchor)?.mes);
    return saveMeta({ outline: addEntry(outline, { id: newEntryId(kind), kind, title: ideaName(idea, IDEA_LIMITS.titleBytes), anchor, parent, rev }) });
}

/** What the story's rules would gain, exactly as it is saved. */
export const ruleText = (idea) => wordsOf(idea).trim();

const DONE = Object.freeze({
    chapter: 'It\'s a chapter in your outline.',
    scene: 'It\'s a scene in your outline.',
    beat: 'It\'s a beat now. The next Continue follows it.',
    direction: 'It\'s in the Direction box. Read it through, then press Continue.',
    rules: 'It\'s in this story\'s rules. Change or remove it in Meownuscript\'s settings.',
    workshop: 'It\'s in the Workshop\'s message box.',
});

/** Does one of `waysToUse`, then notes it on the idea. Resolves to what to tell the writer. */
export async function useIdea(idea, way, { sendIdeaToWorkshop } = {}) {
    const source = captureSource(api.ctx());
    const blocked = waysToUse(idea).find((item) => item.id === way)?.blocked;
    if (blocked) throw new Error(blocked);
    if (way === 'chapter' || way === 'scene') await addHeading(idea, way);
    else if (way === 'beat') await saveMeta({ beats: addBeat(api.getStoryMeta()?.beats ?? [], { text: wordsOf(idea), anchor: api.lastIndex() }) });
    else if (way === 'rules') {
        const text = [api.getStoryRules(), ruleText(idea)].filter(Boolean).join('\n\n');
        if (await api.setStoryRules(text) === false) throw new Error(NOT_SAVED);
    } else if (way === 'workshop') await sendIdeaToWorkshop(wordsOf(idea));
    else if (way === 'direction') {
        const typed = getDirectionText().trim();
        const words = wordsOf(idea);
        if (!setDirectionText(typed.includes(words) ? typed : [typed, words].filter(Boolean).join('\n'))) throw new Error('The Direction box isn\'t open. Open the story\'s writing bar, then try again.');
    }
    assertCurrentSource(source, api.ctx());
    try {
        await changeIdeas((ideas) => recordUse(ideas, idea.id, way), { rebase: true });
    } catch (error) {
        console.warn('[Story Mode] The use of an idea could not be noted', error);
        return `${DONE[way]} It couldn't be noted on the idea.`;
    } finally {
        // The Direction box is behind the Inspector on a phone.
        if (way === 'direction' && window.matchMedia('(max-width: 768px)').matches) {
            closePane('right');
            setDirectionText(getDirectionText());
        }
    }
    return DONE[way];
}

/** The chosen foundations as the Story Wizard's answers, or null when none are chosen. */
export function wizardAnswers(ideas) {
    const chosen = listIdeas(ideas, CHOSEN).filter((idea) => idea.topic);
    if (!chosen.length) return null;
    const about = (...topics) => topics.flatMap((topic) => chosen.filter((idea) => idea.topic === topic)).map(wordsOf).join('\n\n');
    return Object.fromEntries(Object.entries({
        premise: about('premise', 'goals', 'conflict'),
        tone: about('genre'),
        outline: about('arcs', 'endings'),
    }).filter(([, text]) => text));
}
