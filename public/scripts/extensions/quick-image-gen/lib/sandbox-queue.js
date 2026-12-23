export const SANDBOX_QUEUE_LIMIT = 50;

const isWaiting = job => job.state === "queued";
const isUnfinished = job => job.state === "queued" || job.state === "running";

// Runs jobs one at a time. A job is started at most once: after a failure or a stop it is never
// run again by the queue, because a second request can be charged again.
export function createSandboxQueue({ runJob, onChange = () => {}, onSettled = () => {}, limit = SANDBOX_QUEUE_LIMIT }) {
    let jobs = [];
    let current = null;
    let paused = false;
    let nextId = 1;
    let nextGroup = 1;

    const changed = () => onChange();

    function create(job, group) {
        return {
            ...job, id: nextId++, group, state: "queued", entries: [], failures: [], error: null,
            progress: null, status: "", startedAt: 0, endedAt: 0,
        };
    }

    // Settings copies hold keys and input pictures, so a finished job lets go of them.
    function finish(job, state, error = null) {
        job.state = state;
        job.error = error;
        job.status = "";
        job.endedAt = Date.now();
        job.settings = null;
        const finished = jobs.filter(item => !isUnfinished(item));
        const surplus = new Set(finished.slice(0, Math.max(0, finished.length - limit)));
        if (surplus.size) jobs = jobs.filter(item => !surplus.has(item));
    }

    function next() {
        return jobs.find(job => isWaiting(job) && job.group) || (paused ? null : jobs.find(isWaiting)) || null;
    }

    async function pump() {
        if (current) return;
        const job = next();
        if (!job) return;
        const controller = new AbortController();
        current = { job, controller };
        job.state = "running";
        job.startedAt = Date.now();
        changed();
        try {
            const result = await runJob(job, {
                signal: controller.signal,
                onProgress: progress => { if (job.state === "running") { job.progress = progress; changed(); } },
                onStatus: status => { if (job.state === "running") { job.status = status; changed(); } },
                onEntries: entries => { job.entries.push(...entries); changed(); },
            });
            job.failures = result?.failures || [];
            if (job.state === "running") finish(job, "done");
        } catch (error) {
            if (job.state === "running") finish(job, "failed", error);
        }
        current = null;
        onSettled(job);
        changed();
        void pump();
    }

    function cancelJob(job) {
        if (!job || !isUnfinished(job)) return false;
        const running = current?.job === job;
        finish(job, "cancelled");
        if (running) current.controller.abort(new DOMException("Stopped in the Image Sandbox", "AbortError"));
        return true;
    }

    return {
        list: () => jobs.slice(),
        isPaused: () => paused && jobs.some(isWaiting),
        // True while a picture asked for with Generate is still to come, or a queued one is running.
        isBusy: () => jobs.some(job => job.state === "running" || (isWaiting(job) && job.group)),
        waiting: () => jobs.filter(isWaiting).length,
        // Runs these jobs now, ahead of anything waiting in the queue.
        start(items) {
            const group = nextGroup++;
            const created = items.map(item => create(item, group));
            jobs = [...jobs, ...created];
            changed();
            void pump();
            return created;
        },
        add(items) {
            const room = Math.max(0, limit - jobs.filter(isUnfinished).length);
            const created = items.slice(0, room).map(item => create(item, 0));
            jobs = [...jobs, ...created];
            if (created.length) {
                changed();
                void pump();
            }
            return created;
        },
        cancel(id) {
            const stopped = cancelJob(jobs.find(job => job.id === id));
            if (stopped) changed();
            return stopped;
        },
        // Stops what is being drawn, with the rest of its group, and holds back the jobs behind it.
        stop() {
            const group = current?.job.group || 0;
            const targets = jobs.filter(job => job === current?.job || (group && job.group === group) || (!current && job.group));
            const stopped = targets.filter(cancelJob).length;
            if (jobs.some(isWaiting)) paused = true;
            changed();
            return stopped;
        },
        stopAll() {
            const stopped = jobs.filter(cancelJob).length;
            paused = false;
            changed();
            return stopped;
        },
        resume() {
            paused = false;
            changed();
            void pump();
        },
        remove(id) {
            jobs = jobs.filter(job => job.id !== id || isUnfinished(job));
            changed();
        },
        clearFinished() {
            jobs = jobs.filter(isUnfinished);
            changed();
        },
    };
}
