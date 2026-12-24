// What the player can know by a scene. The step that writes a script and the
// check that reads it both ask here, so they agree on what is still a secret.

const said = text => typeof text === 'string' && text.trim().length > 0;

function* within(value) {
    if (!value || typeof value !== 'object') return;
    yield value;
    for (const entry of Object.values(value)) yield* within(entry);
}

function revealIds(value) {
    const found = new Set();
    for (const entry of within(value)) {
        if (entry.type === 'fact.reveal' && said(entry.id)) found.add(entry.id);
        if (typeof entry.reveals === 'string' && said(entry.reveals)) found.add(entry.reveals);
    }
    return found;
}

/** The facts a build holds, each with its text. */
export const factsOf = build => (build.parts.facts?.value ?? []).map(fact => (typeof fact === 'string' ? { text: fact } : fact)).filter(fact => said(fact?.text));

const sharedRoute = route => !route || route === 'common';

function sceneRevealMap(build) {
    const { scenes } = build.parts.scenes.value;
    const { testimonies = [], deductions = [] } = build.parts.testimonies.value ?? {};
    const byScene = new Map();
    const ever = new Set();
    for (const scene of scenes) {
        const talks = build.parts.talks.value?.[scene.id] ?? [];
        const hearing = testimonies.find(one => one.id === scene.testimony) ?? null;
        const deduction = deductions.find(one => one.id === scene.deduction) ?? null;
        const required = new Set(scene.required ?? []);
        const branches = new Map();
        const guaranteed = new Set();
        for (const talk of talks) {
            const ids = revealIds(talk.effects);
            branches.set(`line:${talk.id}`, ids);
            if (!scene.when && required.has(talk.id) && !talk.when && !talk.check) {
                for (const id of ids) guaranteed.add(id);
            }
        }
        for (const decision of scene.decisions ?? []) {
            const opts = decision.options ?? [];
            const sets = opts.map(opt => {
                const ids = revealIds(opt.effects);
                branches.set(`${decision.id}:${opt.id}`, ids);
                return ids;
            });
            if (!scene.when && !decision.when && sets.length > 0) {
                for (const id of sets[0]) {
                    if (sets.every(set => set.has(id))) guaranteed.add(id);
                }
            }
        }
        if (!scene.when && hearing?.rewards) {
            for (const id of revealIds(hearing.rewards)) guaranteed.add(id);
        }
        const all = revealIds([scene, talks, hearing, deduction]);
        const conditional = new Set([...all].filter(id => !guaranteed.has(id)));
        for (const id of all) ever.add(id);
        byScene.set(scene.id, { all, guaranteed, conditional, branches });
    }
    return { scenes, byScene, ever };
}

/**
 * For a scene: the facts found by its end, the ones a later scene brings out,
 * and the ones the game itself never brings out, which may come up any time.
 * @returns {(scene: object) => {known: string[], later: string[], open: string[]}}
 */
export function factsBy(build) {
    const { scenes, byScene, ever } = sceneRevealMap(build);
    const facts = factsOf(build);
    return scene => {
        const at = scenes.findIndex(one => one.id === scene.id);
        const heard = new Set(scenes.slice(0, at + 1).filter(one => sharedRoute(one.route) || one.route === scene.route).flatMap(one => [...(byScene.get(one.id)?.all ?? [])]));
        const pick = test => facts.filter(test).map(fact => fact.text);
        return { known: pick(fact => heard.has(fact.id)), later: pick(fact => ever.has(fact.id) && !heard.has(fact.id)), open: pick(fact => !ever.has(fact.id)) };
    };
}

/**
 * Branch-by-branch knowledge for checking a written scene: separates facts
 * guaranteed before the scene, facts only conditionally learned earlier, facts
 * revealed inside a specific follow-up branch, and facts still hidden in each part.
 */
export function sceneKnowledge(build) {
    const { scenes, byScene, ever } = sceneRevealMap(build);
    const facts = factsOf(build);
    const texts = ids => facts.filter(fact => ids.has(fact.id)).map(fact => fact.text);
    const hiddenFrom = allowed => facts.filter(fact => ever.has(fact.id) && !allowed.has(fact.id)).map(fact => fact.text);
    const open = facts.filter(fact => !ever.has(fact.id)).map(fact => fact.text);
    return scene => {
        const at = scenes.findIndex(one => one.id === scene.id);
        const prior = scenes.slice(0, Math.max(0, at)).filter(one => sharedRoute(one.route) || one.route === scene.route);
        const beforeKnown = new Set(prior.flatMap(one => [...(byScene.get(one.id)?.guaranteed ?? [])]));
        const beforeConditional = new Set(prior.flatMap(one => [...(byScene.get(one.id)?.all ?? [])]).filter(id => !beforeKnown.has(id)));
        const beforeAllowed = new Set([...beforeKnown, ...beforeConditional]);
        const current = byScene.get(scene.id) ?? { all: new Set(), guaranteed: new Set(), conditional: new Set(), branches: new Map() };
        const closingKnown = new Set([...beforeKnown, ...current.guaranteed]);
        const closingConditional = new Set([...beforeConditional, ...current.conditional].filter(id => !closingKnown.has(id)));
        const closingAllowed = new Set([...closingKnown, ...closingConditional]);
        return {
            beforeKnown: texts(beforeKnown),
            beforeConditional: texts(beforeConditional),
            open,
            opening: {
                hidden: hiddenFrom(beforeAllowed),
            },
            branch(key) {
                const here = current.branches.get(key) ?? new Set();
                const allowed = new Set([...beforeAllowed, ...here]);
                return {
                    revealedHere: texts(here),
                    hidden: hiddenFrom(allowed),
                };
            },
            closing: {
                known: texts(closingKnown),
                conditional: texts(closingConditional),
                hidden: hiddenFrom(closingAllowed),
            },
        };
    };
}
