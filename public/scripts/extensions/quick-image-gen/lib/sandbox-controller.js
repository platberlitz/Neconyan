import { uiText } from "../../../ui-text.js";
import {
    buildSandboxSettings, createSandboxDraft, draftFromEntry, loadSandboxDraft, normalizeSandboxDraft,
    normalizeSandboxOverrides, persistSandboxDraft, readSandboxValues,
} from "./sandbox-state.js";
import { countVariationPlan, expandVariationPlan } from "./sandbox-plan.js";
import { createSandboxQueue } from "./sandbox-queue.js";

export const SANDBOX_RESULT_LIMIT = 50;
export const SANDBOX_IMAGE_LIMIT = 16;
const DRAFT_SAVE_DELAY = 500;

// Holds everything the Image Sandbox knows while its page opens and closes: the draft, the queue,
// this session's pictures and the input pictures. It never sees the live settings or a chat; the
// caller hands it copies through "deps".
export function createSandboxController(deps) {
    const {
        storage, getDraftKey, getBaseSettings, snapshotSettings, getModelKey, normalizeSettings,
        acceptsImages, addReferenceImage, execute, addToGallery, rememberPrompt, createSeed,
        listConfigurations, notifyFinished = () => {}, log = () => {},
    } = deps;
    const listeners = new Set();
    let draftKey = getDraftKey();
    let draft = loadSandboxDraft(storage, draftKey);
    let edited = false;
    let results = [];
    let images = [];
    let nextImageId = 1;
    let saveTimer = null;
    let mounted = false;
    let destroyed = false;

    const emit = kind => {
        for (const listener of [...listeners]) listener(kind);
    };

    const queue = createSandboxQueue({
        runJob,
        onChange: () => emit("queue"),
        onSettled: job => {
            if (destroyed || mounted || job.state === "cancelled" || queue.isBusy() || queue.waiting()) return;
            notifyFinished(job);
        },
    });

    async function runJob(job, hooks) {
        const { prompt, negative, settings, request, addToGallery: keepInGallery } = job;
        let remembered = false;
        return execute({ prompt, negative, settings, pixaiEdit: request.pixaiEdit || null }, {
            ...hooks,
            // Runs for each finished picture, so a later stop or failure cannot lose it.
            onEntries: entries => {
                if (destroyed || !entries.length) return;
                results = [...entries.map(entry => ({ entry, jobId: job.id, label: job.label, request })).reverse(), ...results]
                    .slice(0, SANDBOX_RESULT_LIMIT);
                hooks.onEntries(entries);
                emit("results");
                if (!remembered) {
                    remembered = true;
                    rememberPrompt(prompt, negative);
                }
                if (keepInGallery) {
                    Promise.resolve(addToGallery(entries)).catch(error => log(`Sandbox: could not add to the Gallery: ${error.message}`));
                }
            },
        });
    }

    // The account's storage key can arrive after the page opens. A saved draft is then loaded,
    // unless something was already typed.
    function adoptDraftKey() {
        const key = getDraftKey();
        if (!key || key === draftKey) return;
        draftKey = key;
        if (edited) return;
        draft = loadSandboxDraft(storage, key);
        emit("draft");
    }

    function flushDraft() {
        clearTimeout(saveTimer);
        saveTimer = null;
        adoptDraftKey();
        return edited && persistSandboxDraft(storage, draftKey, draft);
    }

    function updateDraft(patch) {
        adoptDraftKey();
        edited = true;
        draft = normalizeSandboxDraft({ ...draft, ...patch, open: { ...draft.open, ...patch.open } });
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flushDraft, DRAFT_SAVE_DELAY);
        emit("draft");
    }

    function currentRequest() {
        return {
            prompt: draft.prompt.trim(),
            negative: draft.negative.trim(),
            configurationId: draft.configurationId,
            overrides: { ...draft.overrides },
            images: images.map(image => image.source),
        };
    }

    // Settings for one request, without its input pictures. Always a new object.
    function resolveSettings({ prompt, negative, configurationId, overrides }) {
        const settings = buildSandboxSettings({ base: { ...getBaseSettings(configurationId) }, overrides, getModelKey, prompt, negative });
        normalizeSettings(settings);
        return settings;
    }

    function createJob(request, label = "") {
        if (!request.prompt) return { warning: uiText("Type a prompt first.") };
        const settings = snapshotSettings(resolveSettings(request));
        if (request.images.length && !request.pixaiEdit && acceptsImages(settings)) {
            for (const source of request.images) {
                const warning = addReferenceImage(settings, source);
                if (warning) return { warning };
            }
        }
        return {
            job: {
                prompt: request.prompt, negative: request.negative, settings, request, label, addToGallery: draft.addToGallery,
                provider: settings.provider, size: [settings.width, settings.height], count: settings.batchCount,
            },
        };
    }

    function submit(requests, method) {
        const jobs = [];
        for (const { request, label } of requests) {
            const { job, warning } = createJob(request, label);
            if (warning) return warning;
            jobs.push(job);
        }
        const created = queue[method](jobs);
        return created.length < jobs.length
            ? uiText("The queue is full. Wait for some pictures to finish, or remove a few.")
            : "";
    }

    function planVariations() {
        return { prompt: draft.prompt.trim(), axes: draft.axes, configurations: listConfigurations() };
    }

    function variationRequests() {
        const base = currentRequest();
        const { cells } = expandVariationPlan(planVariations());
        const sharedSeed = createSeed();
        return cells.map(cell => {
            const overrides = { ...base.overrides };
            if (cell.configurationId) {
                delete overrides.provider;
                delete overrides.model;
            }
            Object.assign(overrides, cell.overrides, { batchCount: 1 });
            const request = {
                ...base, prompt: cell.prompt.trim(), overrides,
                configurationId: cell.configurationId || base.configurationId,
            };
            // With a random seed every picture would differ anyway, so the whole run shares one.
            if (cell.overrides.seed === undefined) {
                const seed = Number(readSandboxValues(resolveSettings(request), getModelKey).seed);
                if (!(seed >= 0)) overrides.seed = sharedSeed;
            }
            return { request, label: cell.label };
        });
    }

    return {
        getState: () => ({
            draft,
            jobs: queue.list(),
            paused: queue.isPaused(),
            busy: queue.isBusy(),
            waiting: queue.waiting(),
            results,
            images,
        }),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        updateDraft,
        updateOverrides(patch) {
            const overrides = { ...draft.overrides, ...patch };
            for (const key of Object.keys(patch)) if (patch[key] === undefined) delete overrides[key];
            updateDraft({ overrides: normalizeSandboxOverrides(overrides) });
        },
        resetDraft: () => updateDraft({ ...createSandboxDraft(), tab: draft.tab, addToGallery: draft.addToGallery }),
        useEntry: entry => updateDraft(draftFromEntry(entry)),
        flushDraft,
        getEffectiveSettings: () => resolveSettings(currentRequest()),
        generate: () => (queue.isBusy() ? "" : submit([{ request: currentRequest() }], "start")),
        enqueue: (prompts = null) => submit(
            (prompts || [draft.prompt]).map(prompt => ({ request: { ...currentRequest(), prompt: prompt.trim() } })), "add"),
        editWithPixai: (pixaiEdit, prompt) => submit([{
            request: { ...currentRequest(), prompt: prompt.trim(), images: [], pixaiEdit },
        }], "start"),
        countVariations: () => countVariationPlan(planVariations()),
        runVariations: () => submit(variationRequests(), "start"),
        // The same request with a new seed.
        vary(entry) {
            const request = results.find(result => result.entry === entry)?.request;
            if (!request) return "";
            const overrides = { ...request.overrides, seed: createSeed(), batchCount: 1 };
            return submit([{ request: { ...request, overrides } }], queue.isBusy() ? "add" : "start");
        },
        // Built again from the request, so a corrected key or address is used.
        retry(id) {
            const job = queue.list().find(item => item.id === id);
            return job ? submit([{ request: job.request, label: job.label }], "add") : "";
        },
        stop: queue.stop,
        stopAll: queue.stopAll,
        resume: queue.resume,
        cancelJob: queue.cancel,
        removeJob: queue.remove,
        clearFinished: queue.clearFinished,
        // Returns how many pictures did not fit.
        addImages(items) {
            const accepted = items.slice(0, Math.max(0, SANDBOX_IMAGE_LIMIT - images.length));
            images = [...images, ...accepted.map(({ source, name }) => ({ id: nextImageId++, source, name: name || "" }))];
            emit("images");
            return items.length - accepted.length;
        },
        removeImage(id) {
            images = images.filter(image => image.id !== id);
            emit("images");
        },
        clearImages() {
            images = [];
            emit("images");
        },
        setMounted(value) {
            mounted = value;
            if (value) adoptDraftKey();
        },
        destroy() {
            if (destroyed) return;
            flushDraft();
            destroyed = true;
            listeners.clear();
            queue.stopAll();
        },
    };
}
