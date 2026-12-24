import express from 'express';
import { commitMemoryCreation, mewmoryContextLocked, mewmoryRecordLocked, reviewMemoryCreation, saveMewmoryCorrection } from '../scratchpad/mewmory.js';
import { getJob } from '../jobs/store.js';
import { requireAdminMiddleware } from '../users.js';
import { collectAccountEvidence, collectAdminEvidence } from '../scratchpad/evidence.js';
import { readLastPrompt } from '../scratchpad/last-prompts.js';
import {
    activateSession,
    branchSession,
    clearSession,
    createSession,
    findSession,
    deleteMessage,
    keepComparedReply,
    deleteSession,
    markProposal,
    markSavedChangeUndone,
    mutateBucket,
    normaliseSource,
    projectPending,
    publicBucket,
    readBucketLocked,
    recordSavedChange,
    requireId,
    scratchpadAccountBase,
    swipeMessage,
    updateCleanupLocked,
    updateMessage,
    updateSession,
    withScratchpad,
} from '../scratchpad/store.js';
import { SCRATCHPAD_JOB_TYPE, acceptScratchpadReply, normaliseCapabilities } from '../scratchpad/jobs.js';
import { readScratchpadPreview, subscribeScratchpadPreview } from '../scratchpad/preview.js';
import { buildScratchpadSystemPrompt } from '../scratchpad/prompt.js';
import { assistantFeedbackTone, feedbackToneInstructions, feedbackToneLabel } from '../scratchpad/feedback-tone.js';
import { readInstructionsLocked, updateInstructionsLocked } from '../scratchpad/instructions.js';
import { readQuickPromptsLocked, updateQuickPromptsLocked } from '../scratchpad/quick-prompts.js';
import { readContextSetupsLocked, updateContextSetupsLocked } from '../scratchpad/context-setups.js';
import { readFoundSessionLocked, searchSessionsLocked } from '../scratchpad/search.js';
import { assistantPortrait, deleteAssistantLocked, readAssistantCardLocked, readAssistantsLocked, refreshSessionAssistants, resolveAssistant, saveAssistantLocked } from '../scratchpad/assistants.js';
import { normaliseAssistantProfile } from '../scratchpad/assistant-profiles.js';
import { notebookContextLocked, withNotebookPreparation, prepareNotebookProposalLocked, decideNotebookProposalLocked,
    projectNotebookProposalsLocked, notifyScratchpadNotebookResult } from '../scratchpad/notebooks.js';
import { acceptScratchpadImage, readScratchpadImageAvailability, prepareScratchpadAvatarReview, saveScratchpadPersonaAvatar } from '../scratchpad/images.js';
import { captureImageTargetsLocked, capturePersonaTargetLocked } from '../scratchpad/image-targets.js';
import { updateWebSearchLocked, webSearchState, webSearchStateLocked } from '../scratchpad/web-search.js';
import { removeScratchpadGalleryImagesLocked, scratchpadGalleryLocked } from '../scratchpad/image-gallery.js';
import { portableSettings } from '../../public/scripts/scratchpad/portable-settings.js';
import { countMessageTokens } from '../generation/message-token-counts.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const router = express.Router();

router.post('/images/gallery', (request, response) => {
    try {
        response.json({ images: withScratchpad(scratchpadAccountBase(request), scratchpadGalleryLocked) });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/images/gallery/remove', (request, response) => {
    try {
        const removed = withScratchpad(scratchpadAccountBase(request), lease => removeScratchpadGalleryImagesLocked(lease, request.body?.ids));
        response.json({ removed });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/images/persona-avatar', async (request, response) => {
    try {
        response.json(await saveScratchpadPersonaAvatar(scratchpadAccountBase(request), request.body ?? {}));
    } catch (error) {
        sendError(response, error);
    }
});

const TERMINAL = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'conflict']);

function sendError(response, error) {
    if (response.headersSent) return;
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500 && status !== 503) console.warn('Scratchpad request failed:', error);
    response.status(status).json({
        status,
        code: error?.code || 'SCRATCHPAD_FAILED',
        message: status >= 500 && status !== 503 && !error?.code?.startsWith?.('SCRATCHPAD_') ? uiText('Scratchpad could not finish that request.') : (error?.message || uiText('Scratchpad could not finish that request.')),
    });
}

/** Run one change against the chat's Scratchpad and answer with the saved state. */
function change(request, response, operation) {
    try {
        const base = scratchpadAccountBase(request);
        const source = normaliseSource(request.body?.source);
        const bucket = mutateBucket(base, source, (bucket, lease) => {
            projectPending(bucket, id => getJob(base.directories, id));
            operation(bucket, request.body ?? {}, lease);
            return bucket;
        });
        response.json({ bucket: publicBucket(bucket) });
    } catch (error) {
        sendError(response, error);
    }
}

router.post('/message/swipe', (request, response) => change(request, response, (bucket, body, lease) => {
    swipeMessage(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'), body.index);
    projectNotebookProposalsLocked(lease, bucket);
}));

router.post('/bucket', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const source = normaliseSource(request.body?.source);
        const bucket = withScratchpad(base, lease => projectNotebookProposalsLocked(lease, readBucketLocked(lease, source)));
        response.json({ bucket: publicBucket(projectPending(bucket, id => getJob(base.directories, id))) });
    } catch (error) {
        sendError(response, error);
    }
});

function sessionSettings(lease, input, assistant) {
    const settings = { ...input };
    const library = readAssistantsLocked(lease);
    const snapshots = { ...settings.assistants };
    for (const id of [assistant, ...(settings.participants ?? [])]) {
        const profile = resolveAssistant(library, id, snapshots);
        if (profile) snapshots[id] = profile;
    }
    return { ...settings, assistants: snapshots };
}

router.post('/session/create', (request, response) => change(request, response, (bucket, body, lease) => {
    const previous = bucket.sessions.find(item => item.id === bucket.activeSessionId);
    const session = createSession(bucket, { assistant: body.assistant, gender: body.gender, name: body.name, temporary: body.temporary,
        settings: sessionSettings(lease, { assistants: previous?.settings.assistants, ...body.settings }, body.assistant) });
    // New sessions inherit the previous session's copies; drop the ones the library can supply again, so copies do not pile up towards the session limit.
    const saved = new Set(readAssistantsLocked(lease).assistants.map(item => item.id));
    const used = new Set([session.assistant, ...session.settings.participants]);
    for (const id of Object.keys(session.settings.assistants)) {
        if (saved.has(id) && !used.has(id)) delete session.settings.assistants[id];
    }
}));

router.post('/assistants', (request, response) => {
    try {
        response.json({ library: withScratchpad(scratchpadAccountBase(request), readAssistantsLocked) });
    } catch (error) { sendError(response, error); }
});

router.post('/assistants/save', async (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        let input = { ...request.body?.assistant };
        if (request.body?.card) {
            const card = withScratchpad(base, lease => readAssistantCardLocked(lease, request.body.card));
            input = { ...card.profile, avatar: await assistantPortrait(card.bytes) };
        } else {
            // Validate encoded size and MIME before decoding any browser-supplied picture.
            normaliseAssistantProfile({ ...input, id: input.id || 'assistant_000000000000000000000000' });
            if (input.avatar) input.avatar = await assistantPortrait(Buffer.from(input.avatar.split(',')[1], 'base64'));
        }
        response.json(withScratchpad(base, lease => saveAssistantLocked(lease, input, request.body?.expectedRevision)));
    } catch (error) { sendError(response, error); }
});

router.post('/assistants/delete', (request, response) => {
    try {
        response.json(withScratchpad(scratchpadAccountBase(request), lease => deleteAssistantLocked(lease, request.body?.id, request.body?.expectedRevision)));
    } catch (error) { sendError(response, error); }
});

router.post('/instructions', (request, response) => {
    try {
        const instructions = withScratchpad(scratchpadAccountBase(request), readInstructionsLocked);
        response.json({ instructions });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/instructions/update', (request, response) => {
    try {
        const instructions = withScratchpad(scratchpadAccountBase(request), lease =>
            updateInstructionsLocked(lease, request.body?.instructions, request.body?.expectedRevision));
        response.json({ instructions });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/quick-prompts', (request, response) => {
    try {
        const quickPrompts = withScratchpad(scratchpadAccountBase(request), readQuickPromptsLocked);
        response.json({ quickPrompts });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/quick-prompts/update', (request, response) => {
    try {
        const quickPrompts = withScratchpad(scratchpadAccountBase(request), lease =>
            updateQuickPromptsLocked(lease, request.body?.prompts, request.body?.expectedRevision));
        response.json({ quickPrompts });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/context-setups', (request, response) => {
    try {
        const contextSetups = withScratchpad(scratchpadAccountBase(request), readContextSetupsLocked);
        response.json({ contextSetups });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/context-setups/update', (request, response) => {
    try {
        const contextSetups = withScratchpad(scratchpadAccountBase(request), lease =>
            updateContextSetupsLocked(lease, request.body?.setups, request.body?.expectedRevision));
        response.json({ contextSetups });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/web-search', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        response.json(withScratchpad(base, lease => webSearchStateLocked(lease)));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/web-search/update', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const config = withScratchpad(base, lease => updateWebSearchLocked(lease, request.body?.webSearch,
            request.body?.expectedRevision, { admin: request.user?.profile?.admin === true }));
        response.json(webSearchState(config, base.directories));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/prompt', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const body = request.body ?? {};
        const source = body.source || body.sessionId ? normaliseSource(body.source) : null;
        const imageAvailability = readScratchpadImageAvailability(base);
        const participants = Array.isArray(body.participants) ? body.participants.slice(0, 3) : [];
        const { targets, profiles, persona, sharedLorebook, sharedLorebookCount, toneSettings } = withScratchpad(base, lease => {
            const bucket = source ? readBucketLocked(lease, source) : null;
            const session = body.sessionId ? findSession(bucket, requireId(body.sessionId, 'session')) : null;
            const library = readAssistantsLocked(lease);
            return {
                targets: bucket && imageAvailability.image ? captureImageTargetsLocked(lease, bucket.source, body.targets, { shared: session?.settings.include.card !== false }) : [],
                profiles: Object.fromEntries([body.assistant, ...participants].map(id => [id, resolveAssistant(library, id, session?.settings.assistants)])),
                persona: bucket ? capturePersonaTargetLocked(lease, source, body.capabilities?.persona, session?.settings.include.persona !== false) : null,
                sharedLorebook: source?.kind !== 'general' || Boolean(session?.settings.lorebooks.length),
                sharedLorebookCount: source?.kind === 'general' ? session?.settings.lorebooks.length ?? 0 : 0,
                toneSettings: session?.settings ?? { feedbackTone: body.feedbackTone, assistantTones: body.assistantTones },
            };
        });
        const prompt = buildScratchpadSystemPrompt({ assistant: body.assistant, gender: body.gender,
            persona: profiles[body.assistant], assistantNames: Object.fromEntries(Object.entries(profiles).map(([id, profile]) => [id, profile?.name])),
            sourceKind: source?.kind, generalLoreCount: sharedLorebookCount, userName: body.names?.user, characterName: body.names?.character,
            // The share list follows the live switches, so it is added at send time and never saved into a custom prompt.
            capabilities: { ...normaliseCapabilities(body.capabilities, source?.kind, source ?? {}), shareable: undefined, shareDepth: undefined, notebook: body.capabilities?.notebook === true,
                lore: body.capabilities?.lore === true && source?.kind !== 'notebook' && sharedLorebook,
                persona,
                image: imageAvailability.image && body.capabilities?.image === true, avatar: imageAvailability.image && body.capabilities?.image === true && targets.length > 0 },
            participants, randomReply: body.randomReply === true });
        // The editor shows only the editable prompt; the tone is added after it at send time.
        const tone = assistantFeedbackTone(toneSettings, body.assistant);
        response.json({ ...prompt, tone: { id: tone, label: feedbackToneLabel(tone),
            text: feedbackToneInstructions(tone, { assistant: body.assistant, name: prompt.persona.name, userName: body.names?.user || 'User' }) } });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/session/import', (request, response) => change(request, response, (bucket, body, lease) => {
    const session = body.session && typeof body.session === 'object' ? body.session : {};
    const imported = createSession(bucket, { assistant: session.assistant, gender: session.gender, name: session.name, pinnedNote: session.pinnedNote,
        settings: portableSettings(session.settings), messages: Array.isArray(session.messages) ? session.messages : [] }, { inheritSettings: false });
    refreshSessionAssistants(imported, readAssistantsLocked(lease));
}));

router.post('/search', (request, response) => {
    try {
        response.json(withScratchpad(scratchpadAccountBase(request), lease => searchSessionsLocked(lease, request.body?.query)));
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/search/copy', (request, response) => change(request, response, (bucket, body, lease) => {
    const found = readFoundSessionLocked(lease, body.list, requireId(body.sessionId, 'session'));
    const copied = createSession(bucket, { ...found, settings: portableSettings(found.settings) }, { inheritSettings: false });
    refreshSessionAssistants(copied, readAssistantsLocked(lease));
}));

router.post('/session/branch', (request, response) => change(request, response, (bucket, body, lease) => {
    const { session } = branchSession(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'));
    refreshSessionAssistants(session, readAssistantsLocked(lease));
}));

router.post('/session/update', (request, response) => change(request, response, (bucket, body, lease) => {
    const session = findSession(bucket, requireId(body.sessionId, 'session'));
    const changes = { ...body.changes };
    const refresh = changes.settings !== undefined || changes.assistant !== undefined;
    if (refresh) changes.settings = sessionSettings(lease, { ...session.settings, ...changes.settings }, changes.assistant ?? session.assistant);
    updateSession(bucket, session.id, changes);
    if (refresh) refreshSessionAssistants(session, readAssistantsLocked(lease));
}));

router.post('/session/delete', (request, response) => change(request, response, (bucket, body) => {
    deleteSession(bucket, requireId(body.sessionId, 'session'));
}));

router.post('/cleanup', (request, response) => change(request, response, (bucket, body, lease) => {
    updateCleanupLocked(lease, body.cleanup);
}));

router.post('/session/activate', (request, response) => change(request, response, (bucket, body) => {
    activateSession(bucket, requireId(body.sessionId, 'session'));
}));

router.post('/session/clear', (request, response) => change(request, response, (bucket, body) => {
    clearSession(bucket, requireId(body.sessionId, 'session'));
}));

router.post('/message/update', async (request, response) => {
    const tokenCount = typeof request.body?.text === 'string' ? await countMessageTokens(request.body.text) : undefined;
    change(request, response, (bucket, body) => {
        updateMessage(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'), body.text, { tokenCount });
    });
});

router.post('/message/delete', (request, response) => change(request, response, (bucket, body) => {
    deleteMessage(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'));
}));

router.post('/message/keep-compared', (request, response) => change(request, response, (bucket, body) => {
    keepComparedReply(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'));
}));

router.post('/proposal/mark', (request, response) => change(request, response, (bucket, body) => {
    markProposal(bucket, requireId(body.sessionId, 'session'), requireId(body.messageId, 'message'), body.index, body.state ?? null);
}));

router.post('/history/record', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const source = normaliseSource(request.body?.source);
        let entry = null;
        const bucket = mutateBucket(base, source, bucket => {
            projectPending(bucket, id => getJob(base.directories, id));
            entry = recordSavedChange(bucket, request.body?.entry ?? {}, { markApplied: request.body?.markApplied !== false });
            return bucket;
        });
        response.json({ bucket: publicBucket(bucket), entry });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/history/undo', (request, response) => change(request, response, (bucket, body) => {
    markSavedChangeUndone(bucket, body.entryId);
}));

router.post('/evidence', async (request, response) => {
    try {
        response.json(await collectAccountEvidence(scratchpadAccountBase(request)));
    } catch (error) { sendError(response, error); }
});

router.post('/last-prompt', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const source = normaliseSource(request.body?.source);
        const story = source.kind === 'conversation' ? source.key.startsWith('conversation:')
            : source.kind === 'roleplay' && !source.key.startsWith('conversation:');
        const keys = story ? [source.key, source.legacyKey].filter(Boolean) : [];
        response.json({ prompt: keys.length ? readLastPrompt(base.directories, keys) : null });
    } catch (error) { sendError(response, error); }
});

router.post('/evidence/admin', requireAdminMiddleware, (request, response) => {
    try {
        scratchpadAccountBase(request);
        response.json(collectAdminEvidence());
    } catch (error) { sendError(response, error); }
});

router.post('/mewmory/context', (request, response) => {
    try {
        const body = request.body ?? {};
        const source = normaliseSource(body.source);
        const context = withScratchpad(scratchpadAccountBase(request), lease => {
            const bucket = readBucketLocked(lease, source);
            const settings = body.sessionId ? findSession(bucket, requireId(body.sessionId, 'session')).settings : {};
            return mewmoryContextLocked(lease, source, settings);
        });
        response.json(context);
    } catch (error) { sendError(response, error); }
});

function memorySessionSettings(lease, source, sessionId) {
    return findSession(readBucketLocked(lease, source), requireId(sessionId, 'session')).settings;
}

for (const action of ['review', 'save', 'undo']) {
    router.post('/mewmory/create/' + action, (request, response) => {
        try {
            const body = request.body ?? {};
            const source = normaliseSource(body.source);
            const result = withScratchpad(scratchpadAccountBase(request), lease => {
                const session = findSession(readBucketLocked(lease, source), requireId(body.sessionId, 'session'));
                return action === 'review' ? reviewMemoryCreation(lease, source, session, body)
                    : { record: commitMemoryCreation(lease, source, session, body, { undo: action === 'undo' }) };
            });
            response.json(result);
        } catch (error) { sendError(response, error); }
    });
}

router.post('/mewmory/record', (request, response) => {
    try {
        const body = request.body ?? {};
        const source = normaliseSource(body.source);
        const record = withScratchpad(scratchpadAccountBase(request), lease => {
            const { id, kind, version, text, status, revision } = mewmoryRecordLocked(lease, source, memorySessionSettings(lease, source, body.sessionId), String(body.recordId ?? ''));
            return { id, kind, version, text, status, revision };
        });
        response.json(record);
    } catch (error) { sendError(response, error); }
});

router.post('/mewmory/correct', (request, response) => {
    try {
        const body = request.body ?? {};
        const source = normaliseSource(body.source);
        const base = scratchpadAccountBase(request);
        const record = saveMewmoryCorrection(operation => withScratchpad(base, operation), source,
            lease => memorySessionSettings(lease, source, body.sessionId), String(body.recordId ?? ''), body.correction);
        response.json({ record });
    } catch (error) { sendError(response, error); }
});

router.post('/notes/context', async (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const body = request.body ?? {};
        const source = normaliseSource(body.source);
        const context = await withNotebookPreparation(base, lease => {
            const bucket = readBucketLocked(lease, source);
            const settings = body.sessionId ? findSession(bucket, requireId(body.sessionId, 'session')).settings : { notes: [] };
            return notebookContextLocked(lease, settings);
        });
        response.json(context);
    } catch (error) { sendError(response, error); }
});

for (const decision of [false, true]) {
    router.post(decision ? '/notes/decide' : '/notes/proposal', async (request, response) => {
        try {
            const base = scratchpadAccountBase(request);
            const body = request.body ?? {};
            const source = normaliseSource(body.source);
            requireId(body.sessionId, 'session');
            requireId(body.messageId, 'message');
            const result = await withNotebookPreparation(base, lease => decision
                ? decideNotebookProposalLocked(lease, source, body, { kind: 'user', handle: base.owner })
                : prepareNotebookProposalLocked(lease, source, body));
            notifyScratchpadNotebookResult(base, result);
            response.json({ ...result, bucket: publicBucket(result.bucket) });
        } catch (error) { sendError(response, error); }
    });
}

router.post('/send', async (request, response) => {
    try {
        const { created, job, bucket } = await acceptScratchpadReply(request, request.body ?? {});
        response.status(created ? 202 : 200).json({ job, bucket });
    } catch (error) {
        sendError(response, error);
    }
});

router.post('/images/availability', (request, response) => {
    try { response.json(readScratchpadImageAvailability(scratchpadAccountBase(request))); } catch (error) { sendError(response, error); }
});

router.post('/images/generate', async (request, response) => {
    try {
        const result = await acceptScratchpadImage(request, request.body ?? {});
        response.status(result.created ? 202 : 200).json(result);
    } catch (error) { sendError(response, error); }
});

router.post('/images/avatar-review', async (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        response.json(await prepareScratchpadAvatarReview(base, normaliseSource(request.body?.source), request.body ?? {}));
    } catch (error) { sendError(response, error); }
});

router.get('/preview/:id', (request, response) => {
    try {
        const base = scratchpadAccountBase(request);
        const job = getJob(base.directories, String(request.params.id || ''));
        if (!job || job.owner !== base.owner || job.type !== SCRATCHPAD_JOB_TYPE) return response.sendStatus(404);
        response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        response.flushHeaders();
        const send = value => {
            if (response.destroyed || response.writableEnded) return;
            if (response.writableLength > 1024 * 1024) { response.end(); return; }
            try { response.write(`data: ${JSON.stringify(value)}\n\n`); } catch { response.end(); }
        };
        let nextPreview = null;
        let previewTimer = null;
        const flush = () => {
            clearTimeout(previewTimer);
            previewTimer = null;
            if (nextPreview) send({ preview: nextPreview });
            nextPreview = null;
        };
        const unsubscribe = subscribeScratchpadPreview(base.owner, job.id, preview => {
            nextPreview = preview;
            if (!previewTimer) previewTimer = setTimeout(flush, 50);
        });
        send({ preview: readScratchpadPreview(base.owner, job.id) ?? { stage: job.state === 'running' ? 'generating' : 'queued', text: '', reasoning: '' } });
        const check = () => {
            try {
                const current = getJob(base.directories, job.id);
                if (!current || TERMINAL.has(current.state)) {
                    flush();
                    send({ state: current?.state ?? 'missing', error: current?.error?.message ?? null });
                    response.end();
                } else {
                    response.write(': keepalive\n\n');
                }
            } catch {
                response.end();
            }
        };
        const timer = setInterval(check, 1000);
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            clearInterval(timer); clearTimeout(previewTimer); unsubscribe();
        };
        request.once('aborted', cleanup);
        response.once('finish', cleanup);
        response.once('close', cleanup);
        check();
    } catch (error) {
        sendError(response, error);
    }
});
