// Model work from the builder's bar (plan 1.6, 1.7, 3.7): the primary button, 'Save a version', progress,
// Stop, 'Carry on', failed parts and the check's findings. Jobs run on the server; this follows
// GET /builds/:id/job, so a reload finds them again, and reads the build after every step.

import { button, h } from '../ui.js';
import { reasonClause } from '../components/storyteller.js';
import { buildPath } from './api-builder.js';
import { connected, fallbacks, openModelSheet, settingsLink } from './models.js';

const ASK_FIRST_KEY = 'neconyan:boxes-and-kitties:builder-ask-first';
export const PART_NAMES = Object.freeze({
    premise: 'the premise', core: 'the chapters', cast: 'the cast', places: 'the places', loot: 'the loot', calamities: 'the complications',
    finale: 'the finale', endings: 'the endings', facts: 'the facts', ally: 'the starting ally', encounters: 'the encounters',
    bestiary: 'the creatures', puzzles: 'the leads', bible: 'the Bible', opening: 'the opening', keepsakes: 'the keepsakes',
});
const SETTLED = ['completed', 'failed', 'interrupted', 'cancelled', 'conflict'];
const LABELS = { stop: ['Stop', 'fa-stop'], lookup: ['Retry', 'fa-rotate'], connect: ['Connect a model first', 'fa-plug'], carry: ['Carry on', 'fa-play'], questions: ['Ask me questions', 'fa-comments'], write: ['Write the campaign', 'fa-feather'], review: ['Check the campaign', 'fa-list-check'], play: ['Play', 'fa-dice-d20'] };
const CLAUSES = { needs_premise: 'the premise has to be written first', needs_facts: 'the facts have to be written first', waiting: 'a part it builds on was not written', needs_hearing: 'no scene has a hearing yet', laid_out_by_hand: 'the chapters around it were laid out by hand', too_many_suggestions: 'there are already too many waiting suggestions', unchanged: 'the model changed nothing in this part' };
const FIRST_TRY = { context_too_small: 'Choose a model with a larger context for this step, or attach fewer lorebooks.', no_connection: 'Connect a model, then try again.', needs_hearing: 'Add a testimony on the Puzzles tab.', laid_out_by_hand: 'Open Kamige Maker and write it there.', too_many_suggestions: 'Use or discard a waiting suggestion, then try again.', unchanged: 'Say more plainly what should change, then ask again.' };
const NOTHING_FOUND = 'The check found nothing that needs a change.';
const UNSAVED_RUN = 'Your last changes are not saved yet, so the model did not start. Try again in a moment.';
const cleanDetail = detail => {
    const t = String(detail ?? '').trim();
    return !t || /^the reply could not be used(?::|$)/i.test(t) || /^[\w.-]+:[\w.-]+(?:,\s*[\w.-]+:[\w.-]+)*$/.test(t) ? '' : t;
};
const why = item => CLAUSES[item.reason] || reasonClause(item.reason, cleanDetail(item.detail));
// The names are translated one by one, so the page's language joins them.
const joinNames = list => {
    const lang = globalThis.document?.documentElement?.lang;
    return new Intl.ListFormat(!lang || lang.startsWith('en') ? 'en-GB' : lang).format(list);
};
const capFirst = t => (t ? t[0].toUpperCase() + t.slice(1) : '');

/** Sentences for one line, each its own text node: the page is translated a whole node at a time. */
const sentences = list => list.filter(Boolean).map((text, at) => (at ? ` ${text}` : text));

/** Why a step gave nothing, with the first thing to try, as sentences. */
export function failText(item, say) {
    const c = why(item);
    return sentences([
        item.phase === 'polish' ? `Not polished: ${c}.`
            : item.action === 'revise' ? `No suggestion: ${c}.`
                : item.action === 'sample-opening' ? say?.noSample?.(c) ?? `No sample opening: ${c}.` : `Not written: ${c}.`,
        item.hint || FIRST_TRY[item.reason],
    ]);
}

/** 'About 12 requests, 1 with thinking', from the server's plan. */
export function requestLine({ requests: asked, thinking } = {}) {
    if (!asked) return '';
    if (asked === 1) return thinking ? 'About 1 request, 1 with thinking' : 'About 1 request';
    return thinking ? `About ${asked} requests, ${thinking} with thinking` : `About ${asked} requests`;
}

/** The progress line, said per step and never per token. */
export function progressLine(job, gm, shell, known = { ...PART_NAMES, ...shell?.NAMES }) {
    const { running = [], thinking, done, total, resumed } = job?.progress ?? {};
    const list = joinNames([...new Set(running.map(part => known[part]).filter(Boolean))]);
    if (!job?.progress) return 'Starting...';
    if (running.includes('ask')) return `${gm || 'The Game Master'} is putting the questions in their own words...`;
    if (job.action === 'questions') return thinking ? 'Thinking about what to ask...' : 'Writing the questions...';
    if (job.action === 'revise') return `Writing a suggestion for ${known[job.parts?.[0]] || 'this part'}...`;
    if (shell) return shell.progress(job, list);
    if (job.action === 'review') return thinking ? 'Thinking about the whole campaign...' : 'Checking the campaign...';
    if (job.action === 'sample-opening') return 'Writing a sample opening...';
    if (resumed) return `Carrying on with ${list || 'the campaign'}: ${done} of ${total} remaining parts done`;
    if (!list) return `Writing the campaign: ${done} of ${total} parts done`;
    return thinking && running.includes('core') ? `Thinking about ${list}: ${done} of ${total} parts done` : `Writing ${list}: ${done} of ${total} parts done`;
}

const unpolished = result => result.failed?.some(f => f.phase === 'polish');

/** What a finished or stopped job says in the bar, as sentences. */
export function resultLine({ result = {}, status, run } = {}, say) {
    if (status === 'cancelled') return ['Stopped. Everything already written stays.'];
    if (status === 'interrupted') return ['The server restarted while writing. What was finished is kept.'];
    const [written, found] = [result.written?.length ?? 0, result.findings?.length];
    const review = status === 'completed' && result.complete !== false && result.findings && (found
        ? result.stale
            ? found === 1 ? 'The check found 1 thing to look at from an earlier draft.' : `The check found ${found} things to look at from an earlier draft.`
            : found === 1 ? 'The check found 1 thing to look at.' : `The check found ${found} things to look at.`
        : result.stale ? 'The draft changed while the check ran. Check again to be sure.' : NOTHING_FOUND);
    return sentences([{
        write: status === 'failed' && !written && unpolished(result) ? '' : written === 1 ? 'Wrote 1 part.' : `Wrote ${written} parts.`,
        questions: result.questions && `${result.questions} questions are waiting on the Questions tab.`,
        review,
        revise: result.proposal && 'A suggestion is waiting on the part.',
        'sample-opening': result.proposal && (say?.sampleDone || 'A sample opening is waiting on the Opening card.'),
    }[run?.action], result.polished?.length && 'The polished wording is waiting as a suggestion on each part.', result.round && run?.action !== 'questions' && 'New questions are waiting on the Questions tab.',
    result.notes?.some(item => item.startsWith('source_trimmed')) && 'Your model had no room for some of the card. Its situation and your opening were sent; example talk or other openings were left out.']);
}

/** What went wrong, for the alert line. */
export function failLine({ result, status, reason, run } = {}, say, names = PART_NAMES) {
    const failed = result?.failed ?? [];
    if (status !== 'failed') return '';
    if (!failed.length) return `That did not finish: ${reasonClause(reason)}. Try again.`;
    const parts = [...new Set(failed.map(item => names?.[item.part]).filter(Boolean))];
    const c = why(failed[0]);
    const [one] = parts.length === 1 ? parts : [];
    const what = {
        questions: `The questions were not written: ${c}.`,
        review: `The check did not finish: ${c}.`,
        revise: one ? `The suggestion for ${one} was not written: ${c}.` : `The suggestion was not written: ${c}.`,
        'sample-opening': say?.sampleFailed?.(c) ?? `The sample opening was not written: ${c}.`,
    }[run?.action];
    if (what) return what;
    if (failed.every(f => f.phase === 'polish')) return one ? `Polishing ${one} did not finish: ${c}.` : parts.length ? `Polishing did not finish for ${joinNames(parts)}: ${c}.` : `Polishing did not finish: ${c}.`;
    if (one) return `Writing ${one} did not finish: ${c}.`;
    if (parts.length) return `Writing ${parts.length} parts did not finish: ${joinNames(parts)}; ${c}.`;
    return failed.length === 1 ? `One part was not written: ${c}.` : `Writing ${failed.length} parts did not finish: ${c}.`;
}

export function attachJobs(ctx, { root, bar }) {
    const { state, signal, shell } = ctx;
    const say = shell?.SAY;
    const names = Object.fromEntries(Object.entries({ ...PART_NAMES, ...shell?.NAMES }).map(([part, name]) => [part, ctx.translate?.(name) ?? name]));
    const call = (method, path, body, extra) => Promise.resolve().then(() => ctx.api.call(method, path, body, undefined, extra));
    const own = (method, suffix, body) => call(method, buildPath(state.id, suffix), body);
    const ticketCall = (done, verb) => call('POST', `/generations/${encodeURIComponent(done.operationId)}/${verb}`, {});
    const wait = ms => new Promise(done => {
        const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); done(); };
        const timer = setTimeout(end, ms);
        signal.addEventListener('abort', end);
    });
    const { refused, finish } = ctx.target ?? {};
    let ticket = null, job = null, carry = null, busy = false, findings = null, findingsRev = null, findingsIncomplete = false, clean = null, plan = null, planKey = '', lost = null;
    let playNext = Boolean(finish), stopping = null, lookupFailed = false, followRun = 0;
    let cardRefusal = refused;
    let discovering = Boolean(state.id);
    const failures = {};
    const watchers = new Set();
    try { ctx.askFirst ??= globalThis.localStorage?.getItem(ASK_FIRST_KEY) !== 'off'; } catch { ctx.askFirst = true; }
    const line = kind => h('p', { class: `bk-bld-bar-note ${kind}`, role: kind.includes('error') ? 'alert' : 'status' });
    const [note, progress, alert] = [line('bk-quiet'), line('bk-quiet bk-bld-progress'), line('bk-error bk-bld-job-alert')];
    const version = button('Save a version', { iconName: 'fa-bookmark', className: 'bk-bld-version', dataset: { bkSimpleHide: 'true' }, onclick: () => void saveVersion() });
    const primary = button('', { variant: 'primary', iconName: 'fa-feather', className: 'bk-bld-primary', onclick: () => void press() });
    const box = h('section', { class: 'bk-bld-findings', 'aria-label': shell?.NEEDS || 'Check the campaign', hidden: true });
    bar.before(note, progress, alert);
    bar.append(version, primary);
    root.querySelector('.bk-bld-panel')?.before(box);
    shell?.tell(ctx, box);
    const emptyParts = () => shell?.needsWords(state) ?? Object.keys(state.build.parts ?? {}).filter(part => state.chip(part) === 'empty' && !(part === 'ally' && state.value('premise')?.genre === 'open-table'));
    const reread = () => Promise.resolve().then(() => ctx.builderApi.read(state.id)).then(answer => state.adopt(answer?.build, answer) ?? answer?.build, () => null);
    const shout = (error, text) => {
        // An earlier clean check does not stand beside a newer failure.
        if (shell && findings && !findings.length) {
            clearFindings();
            box.hidden = true;
        }
        alert.textContent = !(error instanceof TypeError) && error?.message || text;
        lost = error?.code === 'cast_selection_missing' && state.answer;
    };
    /** Typing is saved first; `text` says what waits when that did not work. */
    const saved = async text => {
        await state.flush();
        if (state.dirty) shout(null, state.conflict ? state.message : text);
        return !state.dirty;
    };

    /** Each line leads to the place that needs work. */
    function showProblems(list) {
        const problems = shell?.problems(ctx, list);
        if (!problems) return;
        alert.textContent = '';
        box.replaceChildren(...problems);
        box.hidden = false;
        box.setAttribute('aria-label', shell.NEEDS);
        box.querySelector('button')?.focus();
    }

    function mode() {
        if (job) return 'stop';
        if (lookupFailed) return 'lookup';
        // Without a model a kamige is made by hand, and Play says what is missing.
        if (shell && (state.build.sealed || !connected(ctx.settings?.()))) return 'play';
        // Every part written: 'Play' needs no model ('Check the campaign' is in Fine-tuning).
        if (!carry && ctx.onPlay && !emptyParts().length) return 'play';
        if (!connected(ctx.settings?.())) return 'connect';
        if (carry) return 'carry';
        if (ctx.askFirst && !state.interview()?.rounds?.length) return 'questions';
        return emptyParts().length ? 'write' : 'review';
    }

    function draw() {
        // What was wrong with the invited characters has been put right.
        if (lost && state.answer !== lost && !state.answer?.castMissingNote) lost = alert.textContent = '';
        const now = mode();
        const runs = ['questions', 'write', 'review'].includes(now);
        // 'About 12 requests' before anything is sent, from the saved build, asked again when the work would differ.
        const saved = state.build;
        const key = JSON.stringify([now, saved.id, Object.values(saved.parts ?? {}).map(record => record.status + record.locked), saved.interview?.rounds?.length, saved.setup?.gm, state.answer?.toWrite, ctx.settings?.()?.values?.builder?.thinking]);
        [primary.lastChild.textContent, primary.firstChild.className] = [say?.[now] || LABELS[now][0], `fa-solid ${LABELS[now][1]}`];
        primary.dataset.bkMode = now;
        primary.disabled = busy || discovering || stopping || (now === 'stop' && !ticket);
        progress.textContent = job ? progressLine(job, [...(ctx.gms?.house ?? []), ...(ctx.gms?.custom ?? [])].find(gm => gm.id === state.setup()?.gm)?.displayName, shell, names) : runs ? requestLine(plan ?? {}) : '';
        if (discovering || job || !runs || key === planKey || !state.id || state.dirty) return;
        planKey = key;
        plan = null;
        void own('POST', '/estimate', { action: now }).then(answer => answer?.plan, () => null).then(next => {
            if (planKey !== key) return;
            plan = next;
            draw();
        });
    }

    const clearFindings = () => {
        findings = findingsRev = null;
        findingsIncomplete = false;
        clean?.remove();
        clean = null;
    };
    // The game's own sentence (`fixed`) is translated; a name before it and a model's words are not.
    const told = ({ fixed, ...item }, key) => {
        const end = fixed?.[key] ?? '';
        return [h('span', { 'data-i18n-ignore': 'true', text: item[key].slice(0, item[key].length - end.length) }), end];
    };
    function drawFindings() {
        const outdated = findingsRev !== null && (findingsRev !== state.build.revision || state.dirty);
        if (findings && !findings.length && (outdated || findingsIncomplete)) clearFindings();
        box.hidden = !findings;
        if (shell) box.setAttribute('aria-label', 'What the check found');
        if (!findings) return;
        const qual = findingsIncomplete ? 'Incomplete check; some parts were not checked.' : outdated ? 'From an earlier draft; check again when ready.' : '';
        box.replaceChildren(
            h('div', { class: 'bk-bld-findings-head' }, [
                h('h3', { class: 'bk-bld-card-title', text: 'What the check found' }),
                button('Close', { iconName: 'fa-xmark', className: 'bk-bld-findings-close', onclick: () => { clearFindings(); changed(); } }),
            ]),
            ...(qual ? [h('p', { class: 'bk-quiet', text: qual })] : []),
            findings.length ? h('ul', { class: 'bk-bld-findings-list' }, findings.map(item => h('li', { class: 'bk-bld-finding', dataset: { bkFinding: item.part } }, [
                h('p', { class: 'bk-bld-item-title', text: capFirst(names[item.part] || item.part) }),
                h('p', {}, told(item, 'issue')),
                h('p', { class: 'bk-quiet' }, told(item, 'suggestion')),
                // 'Ask for this change': the part's tab, its card, the change box filled in.
                // What the game itself found is put right by hand, at its place.
                item.exact ? shell.lead(ctx, { part: item.part, id: item.at }) : button('Ask for this change', { iconName: 'fa-pen', className: 'bk-bld-finding-ask', onclick: () => {
                    ctx.pendingChange = { part: item.part, instruction: item.suggestion || item.issue };
                    void ctx.select(Object.keys(ctx.tabParts).find(id => ctx.tabParts[id].includes(item.part)));
                } }),
            ]))) : h('p', { class: 'bk-quiet', text: 'Everything fits together. Nothing was changed.' }),
        );
    }

    function changed() {
        draw();
        if (!cardRefusal) drawFindings();
        watchers.forEach(watcher => watcher());
    }

    async function start(request) {
        if (job || busy) return;
        busy = true;
        alert.textContent = note.textContent = '';
        draw();
        let answer = null;
        try { answer = await request(); } catch (error) {
            // Something is already being written for this build: follow it, with Stop.
            answer = error?.body?.job ? { job: error.body.job } : null;
            shout(error, 'That did not start. Check your connection, then try again.');
        }
        busy = false;
        if (answer?.job || answer?.replay) return follow(answer.generation, answer.job);
        playNext = false;
        if (answer) await reread();
        changed();
    }

    async function follow(next, live) {
        const run = ++followRun;
        const following = () => run === followRun && !signal.aborted;
        ticket = next ?? ticket;
        job = live ?? { action: next?.run?.action };
        carry = null;
        state.recover = reread;
        changed();
        for (let delay = 0, seen = ''; following(); delay = 1500) {
            await wait(delay);
            if (!following()) return;
            const view = await own('GET', '/job').catch(() => undefined);
            if (!following()) return;
            const list = view?.generations ?? [];
            const found = list.find(item => item.operationId === ticket?.operationId) ?? list.find(item => item.jobId === view?.job?.jobId) ?? list[0];
            if (view?.job) {
                [job, ticket] = [view.job, found ?? ticket];
                if (JSON.stringify(job.progress) !== seen) await reread();
                seen = JSON.stringify(job.progress);
                draw();
            } else if (view !== undefined && (!found || SETTLED.includes(found.status))) {
                ticket = found ?? ticket;
                break;
            }
        }
        if (!following()) return;
        await reread();
        if (!following()) return;
        finishFollowing(ticket);
    }

    function finishFollowing(done) {
        state.recover = job = null;
        settle(done, true);
    }

    function settle(done, fresh) {
        stopping = null;
        if (done?.status === 'cancelled') playNext = false;
        const { result = {}, run } = done ?? {};
        const cleared = [...(result.written ?? []), ...(result.polished ?? []), ...(result.suggested ?? []), result.proposal?.part, ...(result.proposals ?? []).map(p => p?.part)].filter(Boolean);
        for (const part of cleared) delete failures[part];
        if (run?.action === 'sample-opening' && result.proposal) delete failures.opening;
        for (const item of [...(result.failed ?? []), ...(result.waiting ?? []).map(part => ({ part, reason: 'waiting' }))]) {
            if (fresh || !names[item.part] || (shell ? shell.toWrite(state).includes(item.part) : state.chip(item.part) === 'empty') || (item.phase === 'polish' && state.build.polish?.parts?.[item.part])) failures[item.part] = { ...item, action: run?.action };
        }
        if (run?.action === 'review') {
            const ok = done?.status === 'completed' && result.complete !== false && !result.failed?.length;
            const rev = result.reviewedRevision ?? null;
            const cur = !result.stale && rev === state.build.revision && !state.dirty;
            if (result.findings && (result.findings.length || (ok && cur))) [findings, findingsRev, findingsIncomplete] = [result.findings, rev, !ok];
            else clearFindings();
        } else if (findings && !findings.length) clearFindings();
        const failedPolish = done?.status === 'failed' && done.retryable && unpolished(result);
        carry = (['cancelled', 'interrupted'].includes(done?.status) || failedPolish) && done.retryable ? done : null;
        const shown = run?.action === 'review' ? { ...done, result: { ...result, stale: Boolean(result.stale || result.reviewedRevision !== state.build.revision || state.dirty) } } : done;
        if (fresh || carry) {
            note.replaceChildren(...resultLine(shown, say));
            clean = note.textContent === NOTHING_FOUND ? note.firstChild : null;
        }
        if (fresh || failedPolish) [alert.textContent, ctx.jobs.arrived] = [failLine(done, say, names), result.proposal?.id];
        changed();
        if (playNext) {
            if (!run?.finish) return finishAndPlay();
            playNext = false;
            if (done.status === 'completed' && !result.failed?.length) return void play();
        }
        if (fresh && cardRefusal) refuse(cardRefusal);
    }

    function run(action, extra = {}) {
        if (discovering || lookupFailed || stopping) return;
        if (!connected(ctx.settings?.())) return connect();
        return start(async () => {
            if (!await saved(UNSAVED_RUN)) return null;
            if (!state.id) throw new Error('Write a brief first, then try again.');
            for (const key of action === 'write' ? extra.parts ?? Object.keys(failures) : action === 'sample-opening' ? [action, 'opening'] : [extra.parts?.[0] ?? action]) delete failures[key];
            if (action === 'review' || (findings && !findings.length)) clearFindings();
            const body = { revision: state.build.revision, action, ...extra };
            const key = `bk.build.${Date.now().toString(36)}.${Math.round(performance.now() * 1e3).toString(36)}`;
            for (let tries = 0; ; tries += 1) {
                // A dropped request goes again under the same key and joins the same job.
                try { return await call('POST', buildPath(state.id, '/run'), body, { 'X-BK-Submission': key }); } catch (error) {
                    if (!(error instanceof TypeError) || tries > 2 || signal.aborted) throw error;
                    await wait(800 * (tries + 1));
                }
            }
        });
    }

    function press() {
        if (discovering || stopping) return;
        const [now, stopped] = [mode(), carry];
        if (now === 'lookup') return discover();
        if (now === 'stop') {
            if (!ticket) return;
            playNext = false;
            const requested = stopping = ticket;
            draw();
            return ticketCall(requested, 'stop').then(answer => {
                const generation = answer?.generation;
                if (signal.aborted || stopping !== requested || !SETTLED.includes(generation?.status) || ticket?.operationId !== generation.operationId) return;
                // Stop returns the final ticket itself; it need not wait for another status read.
                followRun += 1;
                finishFollowing(generation);
                void reread();
            }, error => {
                if (stopping === requested) shout(error, 'Stop did not reach the server. Try again.');
            }).finally(() => {
                if (stopping !== requested) return;
                stopping = null;
                draw();
            });
        }
        if (now === 'connect') return connect();
        if (now === 'play') return play();
        if (now !== 'carry') return run(now);
        return start(async () => {
            if (!await saved(UNSAVED_RUN)) return null;
            carry = null;
            return ticketCall(stopped, 'retry').then(answer => {
                if (!answer?.job) note.textContent = 'Everything asked for is already written.';
                return answer?.job ? { ...answer, generation: answer.generation ?? stopped } : answer;
            }, error => {
                carry = stopped;
                throw error;
            });
        });
    }

    async function play() {
        cardRefusal = null;
        busy = true;
        alert.textContent = '';
        draw();
        // The account may still hold the older words, and a story would start from those.
        const ready = await saved('Your last changes are not saved yet, so the story did not start. Try again in a moment.');
        if (shell) box.hidden = true;
        if (ready) await Promise.resolve(state.id && ctx.onPlay(state.id)).catch(refuse);
        busy = false;
        draw();
    }

    function finishAndPlay() {
        if (stopping) return;
        cardRefusal = null;
        if (!connected(ctx.settings?.())) {
            playNext = false;
            changed();
            return connect();
        }
        playNext = true;
        if (!job && !discovering && !lookupFailed) return run('write', { finish: true });
    }

    /** Why the story did not start, and what to do next. */
    function refuse(error) {
        shout(error, 'This build could not be played. Try again.');
        const { problems, unfinished } = error?.body ?? {};
        (unfinished ? offerRest : showProblems)(problems);
    }

    /** A kamige with parts missing can have them written into it, and then it plays. */
    function offerRest(problems) {
        box.replaceChildren();
        if (!state.build.sealed) showProblems(problems);
        const answer = (text, work, options) => button(text, { ...options, onclick: () => {
            box.hidden = true;
            alert.textContent = '';
            work();
        } });
        box.append(h('div', { class: 'bk-scn-album', role: 'group', 'aria-label': 'Write what is missing?' }, [
            h('strong', { text: 'Write what is missing?' }),
            h('p', { text: 'A version is saved first. The missing parts are then written into this kamige itself, and what is already written stays word for word.' }),
            h('p', { text: 'Writing can take several minutes. You can leave this page and press Play again later.' }),
            h('div', { dataset: { bkPair: 'true' } }, [
                answer('Write the rest and play', finishAndPlay, { variant: 'primary', className: 'bk-bld-rest' }),
                answer('Cancel', () => primary.focus()),
            ]),
        ]));
        box.hidden = false;
        box.querySelector('.bk-bld-rest').focus();
    }

    function connect() {
        const link = settingsLink(ctx, draw);
        return openModelSheet({ api: ctx.api, link, extra: shell?.models(state), returnFocus: primary, onFallbacks: fallbacks(ctx.api, link) });
    }

    async function saveVersion() {
        version.disabled = true;
        note.textContent = '';
        try {
            if (await saved('Your last changes are not saved yet, so no version was saved. Try again in a moment.')) {
                const made = state.id && await ctx.builderApi.saveVersion(state.id);
                if (made) ctx.versions?.();
                note.textContent = made ? `Saved a version: ${made.version?.name || 'this build'}.` : 'Write something first, then save a version.';
            }
        } catch (error) {
            note.textContent = error?.message || 'The version could not be saved. Try again.';
        }
        version.disabled = false;
    }

    ctx.jobs = {
        run, failText: item => failText(item, say),
        get busy() { return Boolean(job || busy || discovering || lookupFailed); },
        failure: part => failures[part],
        partState: part => job?.progress?.parts?.[part],
        /** Adopts the build returned. An unlock never waits: unsaved words may need it. */
        async act(method, suffix, body, unlock) {
            if (!(await saved('Your last changes are not saved yet, so that change did not go through. Try again in a moment.') || unlock && !state.conflict) || !state.id) return false;
            alert.textContent = note.textContent = '';
            try {
                const answer = await own(method, suffix, body?.(state.build.revision));
                state.adopt(answer?.build, answer);
                if (unlock) void state.flush();
                return true;
            } catch (error) {
                return shout(error, 'That did not go through. Try again.') ?? false;
            }
        },
        setAskFirst(on) {
            ctx.askFirst = on;
            try { globalThis.localStorage?.setItem(ASK_FIRST_KEY, on ? 'on' : 'off'); } catch { /* Private browsing: the choice lasts this visit. */ }
            draw();
        },
        watch: watcher => watchers.add(watcher) && (() => watchers.delete(watcher)),
    };
    state.subscribe(() => { draw(); if (findings && !cardRefusal) drawFindings(); });
    draw();
    // Play on a card was refused, or a surprise was just drawn.
    if (cardRefusal) refuse(cardRefusal);
    // Check for existing work before acting on a pending request to write and play.
    async function discover() {
        if (lookupFailed) alert.textContent = '';
        discovering = true;
        draw();
        let view;
        try {
            view = await own('GET', '/job');
        } catch (error) {
            if (signal.aborted) return;
            discovering = false;
            lookupFailed = true;
            shout(error, 'The writing status could not be checked. Try again.');
            changed();
            return;
        }
        if (signal.aborted) return;
        discovering = lookupFailed = false;
        const list = view?.generations ?? [];
        if (view?.job) {
            const current = list.find(item => item.jobId === view.job.jobId) ?? list[0];
            if (current?.run?.finish && (cardRefusal || playNext)) {
                cardRefusal = null;
                playNext = true;
                alert.textContent = '';
                box.hidden = true;
            }
            return follow(current, view.job);
        }
        if (playNext) return finishAndPlay();
        if (SETTLED.includes(list[0]?.status)) settle(list[0], false);
        else changed();
        if (cardRefusal) refuse(cardRefusal);
    }
    if (state.id) void discover();
    return ctx.jobs;
}
