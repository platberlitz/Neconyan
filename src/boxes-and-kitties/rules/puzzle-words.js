// Stock words for puzzle leads (bk.puzzle/1): the hints, the line shown once
// a step is done, and the Answer hint. The Answer is always composed here
// from the step's trigger, never written by a model, so it is always right.

const clip = (text, max) => {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length <= max ? value : value.slice(0, max).replace(/\s+\S*$/, '').trim();
};

/** The display names a puzzle carries for its people, places, items and objects. */
export function puzzleNames(def) {
    const items = Object.fromEntries((def?.items ?? []).map(item => [item.key, item.name]));
    const objects = Object.fromEntries((def?.objects ?? []).map(entry => [entry.id, entry.name]));
    const people = Object.values(def?.labels?.npcs ?? {}).map(name => String(name).split(/\s+/)[0].toLowerCase());
    return {
        npc: id => def?.labels?.npcs?.[id] ?? id ?? 'them',
        place: id => def?.labels?.places?.[id] ?? id ?? 'there',
        item: key => items[key] ?? key ?? 'it',
        object: id => objects[id] ?? id ?? 'it',
        people: new Set(people),
    };
}

// 'Keeper's last tide log' reads as 'the keeper's last tide log' mid-sentence;
// a name such as 'Ada's lamp' or 'Saint Ailsa's bell' keeps its capitals.
function lowerIn(names) {
    return text => {
        const value = String(text ?? '');
        const first = (/^[A-Za-z]+/.exec(value)?.[0] ?? '').toLowerCase();
        if (!/^[A-Z][a-z]/.test(value) || /\s[A-Z]/.test(value) || names.people.has(first)) return value;
        return value[0].toLowerCase() + value.slice(1);
    };
}

/** The exact move a step needs, in one plain sentence. */
export function answerText(def, step) {
    const names = puzzleNames(def);
    const lower = lowerIn(names);
    const trigger = step?.trigger ?? {};
    const item = `the ${lower(names.item(trigger.item))}`;
    switch (trigger.type) {
        case 'arrive': return clip(`Go to ${names.place(trigger.site)} and look around.`, 200);
        case 'show': return clip(`Show ${item} to ${names.npc(trigger.npc)}.`, 200);
        case 'give': return clip(`Give ${item} to ${names.npc(trigger.npc)}.`, 200);
        case 'use-on': return clip(`Use ${item} on the ${lower(names.object(trigger.object))}.`, 200);
        case 'combine': return clip(`Combine ${item} with the ${lower(names.item(trigger.withItem))}.`, 200);
        case 'line': return clip(`Ask ${names.npc(trigger.npc)} about ${String(trigger.topic ?? 'it').replace(/-/g, ' ')}.`, 200);
        default: return 'Keep looking.';
    }
}

/** The Nudge (where to look) and the Pointer (what kind of thing is needed). */
export function stockHints(def, step) {
    const names = puzzleNames(def);
    const lower = lowerIn(names);
    const trigger = step?.trigger ?? {};
    switch (trigger.type) {
        case 'arrive':
            return [clip(`Something at ${names.place(trigger.site)} is worth a closer look.`, 200), clip(`Go to ${names.place(trigger.site)} and search it.`, 200)];
        case 'show':
            return [clip(`${names.npc(trigger.npc)} wants to see something before helping.`, 200), clip(`Find something that proves your case to ${names.npc(trigger.npc)}.`, 200)];
        case 'give':
            return [clip(`${names.npc(trigger.npc)} could be won over with the right thing.`, 200), clip(`Something you carry would mean a lot to ${names.npc(trigger.npc)}.`, 200)];
        case 'use-on':
            return [clip(`The ${lower(names.object(trigger.object))} will not give way to force alone.`, 200), clip(`Something you found fits the ${lower(names.object(trigger.object))}.`, 200)];
        case 'combine':
            return ['Two things you carry belong together.', 'Try putting the pieces you found together.'];
        case 'line':
            return [clip(`${names.npc(trigger.npc)} knows more than they have said.`, 200), clip(`Ask ${names.npc(trigger.npc)} the right question.`, 200)];
        default:
            return ['Keep your eyes open.', 'Look again at what you carry.'];
    }
}

/** What the Leads list says once a step is done. */
export function stockReveal(def, step) {
    const names = puzzleNames(def);
    const lower = lowerIn(names);
    const trigger = step?.trigger ?? {};
    const made = (step?.effects ?? []).filter(effect => effect?.type === 'item.add').map(effect => lower(effect.item?.name));
    switch (trigger.type) {
        case 'arrive':
            return clip(made.length ? `At ${names.place(trigger.site)} you found ${made.map(name => `the ${name}`).join(' and ')}.` : `You looked around ${names.place(trigger.site)}.`, 200);
        case 'show': return clip(`${names.npc(trigger.npc)} saw the ${lower(names.item(trigger.item))} and believed you.`, 200);
        case 'give': return clip(`${names.npc(trigger.npc)} took the ${lower(names.item(trigger.item))}.`, 200);
        case 'use-on': return clip(`The ${lower(names.item(trigger.item))} worked on the ${lower(names.object(trigger.object))}.`, 200);
        case 'combine': return clip(`You made the ${made[0] ?? 'pieces'} from what you carried.`, 200);
        case 'line': return clip(`${names.npc(trigger.npc)} told you what they knew.`, 200);
        default: return 'Done.';
    }
}
