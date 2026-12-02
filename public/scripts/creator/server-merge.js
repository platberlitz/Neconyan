const STALE = 'This proposal changed while the server was writing. The saved server result is still available.';
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const copy = value => structuredClone(value);
const stale = () => { throw new Error(STALE); };
const changeFor = (proposal, field) => proposal?.changes?.find(change => change.field === field);
const progress = plan => ({ phase: plan?.phase, next: plan?.next, steps: plan?.steps });
const SPECIAL = new Set(['changes', 'plan', 'answers', 'questions', 'resolved']);

function pick(mine, old, written) {
    return !same(mine, old) && same(written, old) ? mine : written;
}

function mergeAfter(mine, old, written) {
    if (!Array.isArray(mine) || !Array.isArray(old) || !Array.isArray(written)) return same(written, old) ? mine : written;
    // Greetings are written a few at a time, so the author's edits to the others stay.
    return written.map((value, index) => index < old.length && index < mine.length && mine[index] !== old[index] && written[index] === old[index] ? mine[index] : value);
}

function mergeChange(mine, old, written) {
    const next = {};
    for (const key of new Set([...Object.keys(written), ...Object.keys(mine)])) {
        const value = key === 'after' ? mergeAfter(mine.after, old.after, written.after) : pick(mine[key], old[key], written[key]);
        if (value !== undefined) next[key] = copy(value);
    }
    return next;
}

function mergeChanges(current, before, written) {
    const changes = [];
    for (const change of written.changes ?? []) {
        const old = changeFor(before, change.field);
        const mine = changeFor(current, change.field);
        if (mine) {
            changes.push(old ? mergeChange(mine, old, change) : copy(change));
            continue;
        }
        // Accepted or removed while waiting: only text the server rewrote comes back for review.
        if (old && same(change, old)) continue;
        const restored = copy(change);
        if (old) {
            if (Object.hasOwn(current.plan?.before ?? {}, change.field)) restored.before = copy(current.plan.before[change.field]);
            delete restored.acceptedGreetings;
            delete restored.greetingBase;
        }
        changes.push(restored);
    }
    for (const mine of current.changes ?? []) {
        if (!changeFor(written, mine.field)) changes.push(copy(mine));
    }
    return changes;
}

function mergePlan(current, before, written) {
    if (!written.plan) return copy(current.plan);
    const plan = copy(written.plan);
    for (const key of ['before', 'accepted']) {
        for (const [field, value] of Object.entries(current.plan?.[key] ?? {})) {
            if (same(value, before.plan?.[key]?.[field])) continue;
            plan[key] ??= {};
            plan[key][field] = copy(value);
        }
    }
    return plan;
}

function mergeAnswers(current, before, written, resolved) {
    const settled = (question, answer) => resolved.some(item => item.question === question && item.answer === answer);
    if (same(current.answers, before.answers)) return written.answers === undefined ? undefined : copy(written.answers);
    return Object.fromEntries(Object.entries({ ...written.answers, ...current.answers }).filter(([question, answer]) => !settled(question, answer)));
}

/**
 * The server wrote from the proposal as it was when the request started. Answers, notes, edited
 * text and fields the author accepted while it worked stay on top of the server's result, just as
 * they do when Catelier writes in the browser.
 */
export function mergeCreatorServerProposal(current, before, written, { field = null, exact = false } = {}) {
    if (same(current, before)) return copy(written);
    if (exact || !before || current.id !== before.id || written.id !== before.id) stale();
    // Progress made anywhere else, such as an earlier import of this result, is never merged twice.
    if (!same(progress(current.plan), progress(before.plan))) stale();
    if (field && !same(changeFor(current, field), changeFor(before, field))) stale();
    const resolved = [...(written.resolved ?? [])];
    for (const item of current.resolved ?? []) {
        if (!(before.resolved ?? []).some(old => same(old, item)) && !resolved.some(old => same(old, item))) resolved.push(copy(item));
    }
    const answers = mergeAnswers(current, before, written, resolved);
    const pending = Object.entries(answers ?? {}).filter(([, answer]) => String(answer ?? '').trim()).map(([question]) => question);
    const questions = [...new Set([...(written.questions ?? []), ...pending.filter(question => (current.questions ?? []).includes(question))])]
        .filter(question => !resolved.some(item => item.question === question));
    const special = {
        changes: mergeChanges(current, before, written),
        plan: mergePlan(current, before, written),
        answers,
        questions: written.questions || questions.length ? questions : undefined,
        resolved: written.resolved || resolved.length ? resolved : undefined,
    };
    const merged = {};
    for (const key of new Set([...Object.keys(written), ...Object.keys(current)])) {
        const value = SPECIAL.has(key) ? special[key] : pick(current[key], before[key], written[key]);
        if (value !== undefined) merged[key] = copy(value);
    }
    return merged;
}
