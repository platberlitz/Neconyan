/**
 * What the Time Machine and the Litterbox tell each other: which subjects wait there, and which were
 * deleted for good, so their versions go too.
 */
import { removeTargets } from './store.js';

const ROOT = '/api/litterbox';

async function ask(route, body = {}) {
    const response = await fetch(`${ROOT}/${route}`, {
        method: 'POST',
        headers: SillyTavern.getContext().getRequestHeaders(),
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new Error(`The Litterbox answered with status ${response.status}.`);
    }
    return response.json();
}

const keyOf = ({ kind, target }) => `${kind}/${target}`;

/** Without an answer nothing counts as kept or purged, so the Time Machine works as it does on its own. */
export async function readLitterbox() {
    try {
        const { targets = [], purged = [] } = await ask('targets');
        const held = new Set(targets.map(keyOf));
        return { holds: row => held.has(keyOf(row)), purged };
    } catch (error) {
        console.warn('[Time Machine] could not ask the Litterbox', error);
        return { holds: () => false, purged: [] };
    }
}

async function tidy() {
    const litterbox = await readLitterbox();
    try {
        const settled = litterbox.purged.filter(line => !litterbox.holds(line));
        // A name that is in use again keeps its versions: they are now the history of what holds it.
        const { removed, done } = await removeTargets(settled.filter(line => !line.live));
        const told = [...settled.filter(line => line.live), ...done];
        if (told.length > 0) {
            await ask('purged-targets/ack', { targets: told });
        }
        return { ...litterbox, removed };
    } catch (error) {
        // The list stays on the server, so the next look takes it up again.
        console.warn('[Time Machine] could not tidy up after the Litterbox', error);
        return { ...litterbox, removed: 0 };
    }
}

let last = Promise.resolve();

/** Removes the versions of everything deleted for good since the last look. One look at a time; never rejects. */
export function tidyAfterLitterbox() {
    last = last.then(tidy);
    return last;
}
