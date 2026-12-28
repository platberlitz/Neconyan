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

/** The facts a build holds, each with its canonical id and text. */
export function factsOf(build) {
    const raw = Array.isArray(build.parts.facts?.value) ? build.parts.facts.value : [];
    const taken = new Set(raw.map(fact => (typeof fact === 'object' ? fact?.id : null)).filter(Boolean));
    let n = 0;
    return raw.map(fact => {
        if (typeof fact !== 'string') return fact;
        do n += 1; while (taken.has(`fact-${n}`));
        taken.add(`fact-${n}`);
        return { id: `fact-${n}`, text: fact };
    }).filter(fact => said(fact?.text));
}

const sharedRoute = route => !route || route === 'common';

function requiredFacts(when, out = new Set()) {
    if (!when || typeof when !== 'object') return out;
    if (said(when.fact)) out.add(when.fact);
    if (said(when.carried)) out.add(when.carried);
    if (Array.isArray(when.all)) for (const item of when.all) requiredFacts(item, out);
    return out;
}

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
        const sceneRequires = requiredFacts(scene.when);
        const branches = new Map();
        const guaranteed = new Set();
        for (const talk of talks) {
            const ids = revealIds(talk.effects);
            const req = requiredFacts(talk.when);
            branches.set(`line:${talk.id}`, { reveals: ids, requires: req });
            if (!scene.when && required.has(talk.id) && !talk.when && !talk.check) {
                for (const id of ids) guaranteed.add(id);
            }
        }
        for (const decision of scene.decisions ?? []) {
            const decReq = requiredFacts(decision.when);
            const opts = decision.options ?? [];
            const sets = opts.map(opt => {
                const ids = revealIds(opt.effects);
                const req = new Set(decReq);
                requiredFacts(opt.when, req);
                branches.set(`${decision.id}:${opt.id}`, { reveals: ids, requires: req });
                return ids;
            });
            if (!scene.when && !decision.when && sets.length > 0 && opts.every(opt => !opt.when && !opt.check)) {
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
        byScene.set(scene.id, { all, guaranteed, conditional, branches, sceneRequires });
    }
    return { scenes, byScene, ever };
}

/**
 * For a scene: the facts guaranteed before it starts (plus any required by its own `when`),
 * the optional earlier clues not guaranteed yet, the facts still hidden or unearned,
 * and the open facts the game never reveals by mechanic.
 * @returns {(scene: object) => {known: string[], conditional: string[], later: string[], open: string[]}}
 */
export function factsBy(build) {
    const knowledge = sceneKnowledge(build);
    return scene => {
        const info = knowledge(scene);
        return {
            known: info.opening.known,
            conditional: info.opening.unearned,
            later: [...info.opening.unearned, ...info.opening.hidden],
            open: info.open,
        };
    };
}

/**
 * Branch-by-branch knowledge for writing and checking a scene: separates facts
 * guaranteed before the scene, optional earlier clues not guaranteed yet,
 * branch-specific requirements and reveals, and facts still hidden in each part.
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
        const current = byScene.get(scene.id) ?? { all: new Set(), guaranteed: new Set(), conditional: new Set(), branches: new Map(), sceneRequires: new Set() };
        const openingKnown = new Set([...beforeKnown, ...current.sceneRequires]);
        const openingUnearned = new Set([...beforeConditional].filter(id => !openingKnown.has(id)));
        const openingAllowed = new Set([...openingKnown, ...openingUnearned]);
        const closingKnown = new Set([...openingKnown, ...current.guaranteed]);
        const closingUnearned = new Set([...beforeConditional, ...current.conditional].filter(id => !closingKnown.has(id)));
        const closingAllowed = new Set([...closingKnown, ...closingUnearned]);
        const relevantIds = new Set([...openingKnown, ...openingUnearned, ...current.all]);
        for (const entry of current.branches.values()) {
            for (const id of entry.requires) relevantIds.add(id);
        }
        const relevant = facts.filter(fact => relevantIds.has(fact.id)).map(fact => ({ id: fact.id, text: fact.text }));
        return {
            beforeKnown: texts(beforeKnown),
            beforeConditional: texts(beforeConditional),
            open,
            relevant,
            opening: {
                known: texts(openingKnown),
                unearned: texts(openingUnearned),
                hidden: hiddenFrom(openingAllowed),
            },
            branch(key) {
                const entry = current.branches.get(key) ?? { reveals: new Set(), requires: new Set() };
                const knownHere = new Set([...openingKnown, ...entry.requires]);
                const revealedHere = entry.reveals;
                const allowedHere = new Set([...knownHere, ...revealedHere]);
                const unearnedHere = new Set([...beforeConditional].filter(id => !allowedHere.has(id)));
                const coveredHere = new Set([...allowedHere, ...unearnedHere]);
                return {
                    known: texts(knownHere),
                    required: texts(entry.requires),
                    revealedHere: texts(revealedHere),
                    unearned: texts(unearnedHere),
                    hidden: hiddenFrom(coveredHere),
                };
            },
            closing: {
                known: texts(closingKnown),
                conditional: texts(closingUnearned),
                unearned: texts(closingUnearned),
                hidden: hiddenFrom(closingAllowed),
            },
        };
    };
}
