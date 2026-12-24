// What the player can know by a scene. The step that writes a script and the
// check that reads it both ask here, so they agree on what is still a secret.

const said = text => typeof text === 'string' && text.trim().length > 0;

function* within(value) {
    if (!value || typeof value !== 'object') return;
    yield value;
    for (const entry of Object.values(value)) yield* within(entry);
}

/** The facts a build holds, each with its text. */
export const factsOf = build => (build.parts.facts?.value ?? []).map(fact => (typeof fact === 'string' ? { text: fact } : fact)).filter(fact => said(fact?.text));

/**
 * For a scene: the facts found by its end, the ones a later scene brings out,
 * and the ones the game itself never brings out, which may come up any time.
 * @returns {(scene: object) => {known: string[], later: string[], open: string[]}}
 */
export function factsBy(build) {
    const { scenes } = build.parts.scenes.value;
    const { testimonies = [], deductions = [] } = build.parts.testimonies.value ?? {};
    const facts = factsOf(build);
    const reveals = new Map(scenes.map(scene => {
        const found = new Set();
        const holds = [scene, build.parts.talks.value?.[scene.id], testimonies.find(one => one.id === scene.testimony), deductions.find(one => one.id === scene.deduction)];
        for (const entry of within(holds)) {
            if (entry.type === 'fact.reveal') found.add(entry.id);
            if (typeof entry.reveals === 'string') found.add(entry.reveals);
        }
        return [scene.id, found];
    }));
    const ever = new Set([...reveals.values()].flatMap(found => [...found]));
    const shared = route => !route || route === 'common';
    return scene => {
        const at = scenes.findIndex(one => one.id === scene.id);
        const heard = new Set(scenes.slice(0, at + 1).filter(one => shared(one.route) || one.route === scene.route).flatMap(one => [...reveals.get(one.id)]));
        const pick = test => facts.filter(test).map(fact => fact.text);
        return { known: pick(fact => heard.has(fact.id)), later: pick(fact => ever.has(fact.id) && !heard.has(fact.id)), open: pick(fact => !ever.has(fact.id)) };
    };
}
