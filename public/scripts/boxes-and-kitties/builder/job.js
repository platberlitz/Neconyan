// Model work from the builder's bar (plan 1.6, 3.7): the primary button, 'Save a version', progress,
// Stop, 'Carry on' and failed parts. Jobs run on the server; this follows
// GET /builds/:id/job, so a reload finds them again, and reads the build after every step.

import { button, h } from '../ui.js';
import { reasonClause } from '../components/storyteller.js';
import { buildPath } from './api-builder.js';
import { connected, fallbacks, openModelSheet, settingsLink } from './models.js';

export const ASK_FIRST_KEY = 'neconyan:boxes-and-kitties:builder-ask-first';
export const PART_NAMES = Object.freeze({
    premise: 'the premise', core: 'the chapters', cast: 'the cast', places: 'the places', loot: 'the loot', calamities: 'the complications',
    finale: 'the finale', endings: 'the endings', facts: 'the facts', ally: 'the starting ally', encounters: 'the encounters',
    bestiary: 'the creatures', puzzles: 'the leads', bible: 'the Bible', opening: 'the opening', keepsakes: 'the keepsakes',
});
const SETTLED = ['completed', 'failed', 'interrupted', 'cancelled', 'conflict'];
const LABELS = { stop: ['Stop', 'fa-stop'], connect: ['Connect a model first', 'fa-plug'], carry: ['Carry on', 'fa-play'], questions: ['Ask me questions', 'fa-comments'], write: ['Write the campaign', 'fa-feather'] };
const CLAUSES = { needs_premise: 'the premise has to be written first', waiting: 'a part it builds on was not written' };
const FIRST_TRY = { context_too_small: 'Choose a model with a larger context for this step, or attach fewer lorebooks.', no_connection: 'Connect a model, then try again.' };
const why = item => CLAUSES[item.reason] || reasonClause(item.reason, item.detail);

/** Why a step gave nothing, with the first thing to try. */
export const failText = item => [`Not written: ${why(item)}.`, item.hint || FIRST_TRY[item.reason]].filter(Boolean).join(' ');

/** 'About 12 requests, 1 with thinking', from the server's plan. */
export function requestLine({ requests: asked, thinking } = {}) {
    if (!asked) return '';
    if (asked === 1) return thinking ? 'About 1 request, 1 with thinking' : 'About 1 request';
    return thinking ? `About ${asked} requests, ${thinking} with thinking` : `About ${asked} requests`;
}

/** The progress line, said per step and never per token. */
export function progressLine(job, gm) {
    const { running = [], thinking, done, total } = job?.progress ?? {};
    const names = running.filter(part => PART_NAMES[part]).map(part => PART_NAMES[part]);
    const list = names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ');
    if (!job?.progress) return 'Starting...';
    if (running.includes('ask')) return `${gm || 'The Game Master'} is putting the questions in their own words...`;
    if (job.action === 'questions') return thinking ? 'Thinking about what to ask...' : 'Writing the questions...';
    if (!list) return `Writing the campaign: ${done} of ${total} parts done`;
    return thinking && running.includes('core') ? `Thinking about ${list}: ${done} of ${total} parts done` : `Writing ${list}: ${done} of ${total} parts done`;
}

/** What a finished or stopped job says in the bar. */
export function resultLine({ result = {}, status, run } = {}) {
    if (status === 'cancelled') return 'Stopped. Everything already written stays.';
    if (status === 'interrupted') return 'The server restarted while writing. What was finished is kept.';
    const written = result.written?.length ?? 0;
    return [{
        write: written === 1 ? 'Wrote 1 part.' : `Wrote ${written} parts.`,
        questions: result.questions && `${result.questions} questions are waiting on the Questions tab.`,
    }[run?.action], result.round && run?.action !== 'questions' && 'New questions are waiting on the Questions tab.'].filter(Boolean).join(' ');
}

/** What went wrong, for the alert line. */
export function failLine({ result, status, reason, run } = {}) {
    const failed = result?.failed ?? [];
    if (status !== 'failed') return '';
    if (!failed.length) return `That did not finish: ${reasonClause(reason)}. Try again.`;
    const what = { questions: 'The questions were not written' }[run?.action];
    return `${what || (failed.length === 1 ? 'One part was not written' : `${failed.length} parts were not written`)}: ${why(failed[0])}.`;
}

export function attachJobs(ctx, { root, bar }) {
    const { state, signal } = ctx;
    const call = (method, path, body, extra) => Promise.resolve().then(() => ctx.api.call(method, path, body, undefined, extra));
    const own = (method, suffix, body) => call(method, buildPath(state.id, suffix), body);
    const ticketCall = (done, verb) => call('POST', `/generations/${encodeURIComponent(done.operationId)}/${verb}`, {});
    const wait = ms => new Promise(done => {
        const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); done(); };
        const timer = setTimeout(end, ms);
        signal.addEventListener('abort', end);
    });
    let ticket = null, job = null, carry = null, busy = false, plan = null, planKey = '';
    const failures = {};
    const watchers = new Set();
    try { ctx.askFirst ??= globalThis.localStorage?.getItem(ASK_FIRST_KEY) !== 'off'; } catch { ctx.askFirst = true; }
    const line = kind => h('p', { class: `bk-bld-bar-note ${kind}`, role: kind.includes('error') ? 'alert' : 'status' });
    const [note, progress, alert] = [line('bk-quiet'), line('bk-quiet bk-bld-progress'), line('bk-error bk-bld-job-alert')];
    const version = button('Save a version', { iconName: 'fa-bookmark', className: 'bk-bld-version', dataset: { bkSimpleHide: 'true' }, onclick: () => void saveVersion() });
    const primary = button('', { variant: 'primary', iconName: 'fa-feather', className: 'bk-bld-primary', onclick: () => void press() });
    bar.before(note, progress, alert);
    bar.append(version, primary);
    const reread = () => Promise.resolve().then(() => ctx.builderApi.read(state.id)).then(answer => state.adopt(answer?.build) ?? answer?.build, () => null);
    const shout = (error, text) => { alert.textContent = error?.message || text; };

    function mode() {
        if (job) return 'stop';
        if (!connected(ctx.settings?.())) return 'connect';
        if (carry) return 'carry';
        if (ctx.askFirst && !state.interview()?.rounds?.length) return 'questions';
        return 'write';
    }

    function draw() {
        const now = mode();
        const runs = ['questions', 'write'].includes(now);
        // 'About 12 requests' before anything is sent, from the saved build, asked again when the work would differ.
        const saved = state.build;
        const key = JSON.stringify([now, saved.id, Object.values(saved.parts ?? {}).map(record => record.status + record.locked), saved.interview?.rounds?.length, saved.setup?.gm, ctx.settings?.()?.values?.builder?.thinking]);
        [primary.lastChild.textContent, primary.firstChild.className] = [LABELS[now][0], `fa-solid ${LABELS[now][1]}`];
        primary.dataset.bkMode = now;
        primary.disabled = busy;
        progress.textContent = job ? progressLine(job, [...(ctx.gms?.house ?? []), ...(ctx.gms?.custom ?? [])].find(gm => gm.id === state.setup()?.gm)?.displayName) : runs ? requestLine(plan ?? {}) : '';
        if (job || !runs || key === planKey || !state.id || state.dirty) return;
        planKey = key;
        plan = null;
        void own('POST', '/estimate', { action: now }).then(answer => answer?.plan, () => null).then(next => {
            if (planKey !== key) return;
            plan = next;
            draw();
        });
    }

    function changed() {
        draw();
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
        if (answer) await reread();
        changed();
    }

    async function follow(next, live) {
        ticket = next ?? ticket;
        job = live ?? { action: next?.run?.action };
        carry = null;
        state.recover = reread;
        changed();
        for (let delay = 0, seen = ''; !signal.aborted; delay = 1500) {
            await wait(delay);
            const view = signal.aborted ? null : await own('GET', '/job').catch(() => undefined);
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
        if (signal.aborted) return;
        await reread();
        state.recover = job = null;
        settle(ticket, true);
    }

    function settle(done, fresh) {
        const { result = {}, run } = done ?? {};
        for (const item of [...(result.failed ?? []), ...(result.waiting ?? []).map(part => ({ part, reason: 'waiting' }))]) {
            if (fresh || !PART_NAMES[item.part] || state.chip(item.part) === 'empty') failures[item.part] = { ...item, action: run?.action };
        }
        carry = ['cancelled', 'interrupted'].includes(done?.status) && done.retryable ? done : null;
        if (fresh || carry) note.textContent = resultLine(done);
        if (fresh) alert.textContent = failLine(done);
        changed();
    }

    function run(action, extra = {}) {
        if (!connected(ctx.settings?.())) return connect();
        return start(async () => {
            await state.flush();
            if (state.conflict) return null;
            if (!state.id) throw new Error('Write a brief first, then try again.');
            for (const key of action === 'write' ? extra.parts ?? Object.keys(failures) : [action]) delete failures[key];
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
        const [now, stopped] = [mode(), carry];
        if (now === 'stop') return ticket && ticketCall(ticket, 'stop').catch(error => shout(error, 'Stop did not reach the server. Try again.'));
        if (now === 'connect') return connect();
        if (now !== 'carry') return run(now);
        carry = null;
        return start(() => ticketCall(stopped, 'retry').then(answer => {
            if (!answer?.job) note.textContent = 'Everything asked for is already written.';
            return answer?.job ? { ...answer, generation: answer.generation ?? stopped } : answer;
        }, error => {
            carry = stopped;
            throw error;
        }));
    }

    function connect() {
        const link = settingsLink(ctx, draw);
        return openModelSheet({ api: ctx.api, link, returnFocus: primary, onFallbacks: fallbacks(ctx.api, link) });
    }

    async function saveVersion() {
        version.disabled = true;
        note.textContent = '';
        try {
            await state.flush();
            const made = state.id && !state.conflict ? await ctx.builderApi.saveVersion(state.id) : null;
            if (!state.conflict) note.textContent = made ? `Saved a version: ${made.version?.name || 'this build'}.` : 'Write something first, then save a version.';
        } catch (error) {
            note.textContent = error?.message || 'The version could not be saved. Try again.';
        }
        version.disabled = false;
    }

    ctx.jobs = {
        run, failText,
        get busy() { return Boolean(job || busy); },
        failure: part => failures[part],
        partState: part => job?.progress?.parts?.[part],
        setAskFirst(on) {
            ctx.askFirst = on;
            try { globalThis.localStorage?.setItem(ASK_FIRST_KEY, on ? 'on' : 'off'); } catch { /* Private browsing: the choice lasts this visit. */ }
            draw();
        },
        watch: watcher => watchers.add(watcher) && (() => watchers.delete(watcher)),
    };
    state.subscribe(draw);
    draw();
    // A job started earlier, on this screen or another, is found again.
    if (state.id) {
        void own('GET', '/job').then(view => {
            const list = view?.generations ?? [];
            if (signal.aborted) return;
            if (view?.job) return follow(list.find(item => item.jobId === view.job.jobId) ?? list[0], view.job);
            if (SETTLED.includes(list[0]?.status)) settle(list[0], false);
        }, () => {});
    }
    return ctx.jobs;
}
