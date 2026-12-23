/**
 * Opens a Story Bundle as a new story that belongs to no character, with its people, ideas, outline, beats,
 * lorebook, archive and prompt blocks. The file and every story already here stay as they are.
 *
 * A bundle leaves out system notes and empty passages, so its passages take new places in the new story, and
 * everything that points at a passage by number has to follow. `storyFromBundle` does that without the host.
 */
import { newWorldInfoEntryTemplate } from '../../../../world-info-entry.js';
import * as api from './api.js';
import { confirmPopup } from './archive.js';
import { anchorRevision } from './binder.js';
import { castProblem, describePerson, normaliseCast, PRESENCE_OFF, renderCastEntry } from './cast-model.js';
import { bundleSummary, readBundleFile } from './export.js';
import { CHOSEN, ideasProblem } from './ideas-model.js';
import { isDefaultPromptConfig } from './prompt-blocks.js';
import { importBlankStory } from './standalone.js';

/** Bundles written by older versions cut a lorebook entry here. */
const OLD_LORE_CHARS = 20000;
const LIBRARIAN_LISTS = ['contradictions', 'suggestions', 'timelineEvents', 'activity', 'activityLog'];

/** The passages in reading order, and where each old passage number went. */
function placePassages(manuscript) {
    const texts = [];
    const moved = new Map();
    for (const chapter of manuscript.chapters) {
        for (const scene of chapter.scenes) {
            for (const passage of scene.passages) {
                // A damaged file can use a number twice; the first passage keeps it.
                if (!moved.has(passage.index)) moved.set(passage.index, texts.length);
                texts.push(passage.text);
            }
        }
    }
    const order = [...moved].sort(([first], [second]) => first - second);
    return {
        texts,
        exact: (index) => moved.get(index) ?? null,
        atOrAfter: (index) => order.find(([old]) => old >= index)?.[1] ?? null,
        atOrBefore: (index) => order.findLast(([old]) => old <= index)?.[1] ?? null,
        countBefore: (index) => order.filter(([old]) => old < index).length,
    };
}

function moveOutline(outline, places) {
    return outline.flatMap((entry) => {
        const anchor = places.atOrAfter(entry.anchor);
        return anchor === null ? [] : [{ ...entry, anchor, rev: anchorRevision(places.texts[anchor]) }];
    });
}

function moveBeats(beats, places) {
    return beats.map((beat) => ({
        ...beat,
        anchor: places.atOrBefore(beat.anchor) ?? 0,
        written: beat.written === null ? null : places.exact(beat.written),
    }));
}

function moveLibrarian(librarian, places) {
    const state = { ...librarian };
    const last = state.lastAnalyzedMesId;
    state.lastAnalyzedMesId = Number.isInteger(last) ? places.atOrBefore(last) : null;
    state.passageRevisions = Object.fromEntries(Object.entries(state.passageRevisions ?? {})
        .map(([index, revision]) => [places.exact(Number(index)), revision])
        .filter(([index]) => index !== null));
    for (const key of LIBRARIAN_LISTS) {
        if (!Array.isArray(state[key])) continue;
        state[key] = state[key].map((item) => {
            const next = { ...item };
            const mesId = places.exact(next.mesId);
            if (mesId === null) delete next.mesId;
            else next.mesId = mesId;
            if (Array.isArray(next.sourceMesIds)) next.sourceMesIds = next.sourceMesIds.map(places.exact).filter((index) => index !== null);
            return next;
        });
    }
    return state;
}

/** A person's own entry comes along in the lorebook too. Only an exact copy is left out, so nothing handwritten is lost. */
function isPersonsEntry(entry, person) {
    if (entry.title !== person.name) return false;
    const text = describePerson(person).replaceAll('\r\n', '\n');
    return entry.content === text || entry.content === text.slice(0, OLD_LORE_CHARS);
}

function buildLorebook(lore, people) {
    const entries = {};
    let uid = 0;
    const add = (fields) => {
        entries[uid] = { uid, ...structuredClone(newWorldInfoEntryTemplate), ...fields };
        return uid++;
    };
    for (const person of people) person.loreUid = add(renderCastEntry(person));
    for (const entry of lore) {
        if (people.some((person) => isPersonsEntry(entry, person))) continue;
        add({
            key: entry.keys,
            keysecondary: entry.secondaryKeys,
            comment: entry.title,
            content: entry.content,
            constant: entry.constant,
            disable: entry.disabled,
        });
    }
    return { entries };
}

/** What the server needs to make a new story out of a bundle that `parseStoryBundle` has read. */
export function storyFromBundle(bundle, now = new Date()) {
    const places = placePassages(bundle.manuscript);
    const people = normaliseCast(bundle.cast).people;
    const lorebook = buildLorebook(bundle.lore, people);
    const story = {
        enabled: true,
        outline: moveOutline(bundle.outline, places),
        beats: moveBeats(bundle.beats, places),
    };
    if (people.length) story.cast = { version: 1, people };
    if (!isDefaultPromptConfig(bundle.promptBlocks)) story.promptConfig = bundle.promptBlocks;
    const state = {
        archive: bundle.archive.map((entry) => ({ ...entry, originalIndex: places.countBefore(entry.originalIndex) })),
        librarian: moveLibrarian(bundle.librarian, places),
    };
    if (bundle.ideas) {
        state.ideas = {
            version: 1,
            items: bundle.ideas.items.map((idea) => ({ ...idea, anchor: idea.anchor === null ? null : places.exact(idea.anchor) })),
        };
    }
    const date = now.toISOString();
    return {
        title: bundle.title,
        metadata: { story_mode: story },
        passages: places.texts.map((mes) => ({ name: 'Narrator', is_user: false, is_system: false, send_date: date, mes, extra: {} })),
        lorebook,
        state,
    };
}

const count = (number, one, many) => `${number.toLocaleString()} ${number === 1 ? one : many}`;

/** The question asked before anything is made: what is in the file, and whether it holds private parts. */
export function openingQuestion(bundle) {
    const { title, words, promptBlocks } = bundleSummary(bundle);
    const people = bundle.cast?.people ?? [];
    const ideas = bundle.ideas?.items ?? [];
    const parts = [count(words, 'word', 'words')];
    if (people.length) parts.push(count(people.length, 'person', 'people'));
    if (ideas.length) parts.push(count(ideas.length, 'idea', 'ideas'));
    if (promptBlocks) parts.push(count(promptBlocks, 'prompt block', 'prompt blocks'));
    const lines = [`Open '${title}' as a new story? It holds ${parts.join(', ')}. Your other stories stay as they are.`];
    if (promptBlocks) lines.push('Its prompt blocks are used in this story only.');
    const hasPrivate = people.some((person) => person.privateNotes || person.presence === PRESENCE_OFF)
        || ideas.some((idea) => idea.status !== CHOSEN);
    if (hasPrivate) lines.push('This file also holds private parts, such as Private notes, people switched Off or ideas that were not chosen.');
    return lines.join(' ');
}

function failure(error) {
    if (error?.unknown) return 'The connection dropped before the story was confirmed. Look under Your stories before you try again.';
    if (error?.status === 413 && (!error.code || error.code === 'STORY_TOO_LARGE')) return 'This story is larger than one story can be here, so it was not opened. The file is unchanged.';
    return error?.code ? error.message : 'The story could not be opened. Nothing was changed. Try again.';
}

/**
 * Reads a chosen file, asks, and makes the new story. Resolves the story, or null when none was made.
 * `onUncertain` runs when no answer came back, so the story may be on the server after all.
 */
export async function openStoryBundle(file, { onUncertain } = {}) {
    let bundle;
    try {
        bundle = await readBundleFile(file);
    } catch (error) {
        console.error('[Story Mode] the Story Bundle could not be read', error);
        api.toast('error', error?.message || 'This file is not a Story Bundle.');
        return null;
    }
    const problem = castProblem(bundle.cast) || ideasProblem(bundle.ideas);
    if (problem) {
        api.toast('error', 'This file\'s cast or ideas are larger than a story can hold, so it was not opened.');
        return null;
    }
    if (!await confirmPopup(openingQuestion(bundle))) return null;
    try {
        return await importBlankStory(storyFromBundle(bundle));
    } catch (error) {
        console.error('[Story Mode] the Story Bundle could not be opened', error);
        api.toast('error', failure(error));
        if (error?.unknown) onUncertain?.();
        return null;
    }
}
