// Shared deterministic fake-LLM responses for live choice generation in tests
// whose primary focus is narration, streaming, persistence or error handling.

export const MOCK_ORDINARY_CHOICES = [
    '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay',
    '2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout',
    '3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register',
    '4 | tinker | standard | low | time | loot | Test the rusted iron latch beside the cellar stairs',
].join('\n');

export const MOCK_SCENE_CHOICES = [
    '1 | notice | standard | medium | exposure | progress | Study the subtle cues around the room for an opening',
    '2 | stealth | standard | medium | exposure | progress | Slip closer to the edge of the scene without drawing eyes',
    '3 | lore | easy | low | time | info | Piece together what the setting reveals about the people here',
].join('\n');

let talkCounter = 0;

/**
 * Returns valid live-choice output when `request` is a live choice step
 * (`:choices`, `bk-live:`, `bk-reword:`), or `null` for all other steps.
 */
export function liveChoiceText(request) {
    const ns = String(request?.stepNamespace ?? '');
    if (!ns) return null;
    const isChoices = ns.includes('bk-live:')
        || ns.includes('bk-reword:')
        || ns.endsWith(':choices')
        || ns.endsWith(':choices:repair');
    if (!isChoices) return null;

    const promptText = (request?.messages ?? []).map(m => String(m?.content ?? '')).join('\n');

    if (ns.includes(':talk:')) {
        talkCounter += 1;
        const tag = talkCounter;
        const beats = [...promptText.matchAll(/^- id="([^"]+)"/gm)].map(m => m[1]);
        const items = beats.map((id, i) => ({
            id,
            kind: 'ask',
            text: `Press gently about topic ${i + 1} while watching their expression (${tag})`,
            gist: '',
        }));
        const fillers = [
            { id: 'new', kind: 'banter', text: `Trade a dry remark about how quiet this room has become (${tag})`, gist: 'They offer a thin, guarded smile and answer lightly.' },
            { id: 'new', kind: 'ask', text: `Ask what they noticed right before you stepped inside (${tag})`, gist: 'They recount the small detail they caught just moments ago.' },
            { id: 'new', kind: 'react', text: `Pause and weigh their tone before saying anything else (${tag})`, gist: 'They meet your gaze steadily and wait for your next question.' },
            { id: 'new', kind: 'follow', text: `Check whether anyone else knows what is happening here (${tag})`, gist: 'They glance toward the doorway before answering quietly.' },
        ];
        let f = 0;
        const target = Math.max(4, beats.length + 1); while (items.length < target) {
            items.push(fillers[f % fillers.length]);
            f += 1;
        }
        return JSON.stringify(items);
    }

    if (ns.includes('bk-reword:')) {
        const listStart = promptText.indexOf('while preserving each option');
        const listEnd = promptText.indexOf('Reply ONLY with numbered lines');
        const slice = listStart >= 0 && listEnd > listStart ? promptText.slice(listStart, listEnd) : promptText;
        const count = (slice.match(/^\d+\s+\|/gm) ?? []).length || 2;
        return Array.from({ length: count }, (_, i) => `${i + 1} | Take a freshly weighed approach to option ${i + 1} right now`).join('\n');
    }

    if (ns.includes(':scene:')) {
        return MOCK_SCENE_CHOICES;
    }

    return MOCK_ORDINARY_CHOICES;
}
