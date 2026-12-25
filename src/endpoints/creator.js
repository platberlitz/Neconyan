import express from 'express';
import { roleplayAccountBase, roleplayAccountStamp, roleplayError, roleplayLease, withRoleplayAccount } from '../roleplay-store.js';
import { listCreatorDrafts, getCreatorDraft, saveCreatorDraft, packedCreatorItem } from '../creator/store.js';
import { creatorCharacterSource, creatorBookSource } from '../creator/resources.js';
import { publishCreatorDraft, getCreatorReceipt, getCreatorPublication, acknowledgeCreatorPublication, recoverCreatorPublication, discardCreatorDraft } from '../creator/publish.js';
import { previewCreatorMacros } from '../creator/macro-preview.js';
import { readAssistantPersona } from '../scratchpad/prompt.js';
import { acceptCreatorGeneration, creatorGenerationStatus } from '../creator/generation.js';
import { creatorWebPlan, creatorWebMaterial, creatorWebResult, creatorWebState, parseCreatorWebPlan, runCreatorWebRound } from '../creator/web-search.js';
import { readWebSearchLocked, updateWebSearchLocked, webSearchState, webSearchStateLocked } from '../scratchpad/web-search.js';
import { researchPlannerMessages } from '../scratchpad/web-research.js';
import { webSearchQuery } from '../scratchpad/web-search-record.js';
import { uiText } from '../../public/scripts/ui-text.js';

export const router = express.Router();

for (const [path, handler] of [['/generate', acceptCreatorGeneration], ['/generation', creatorGenerationStatus]]) {
    router.post(path, (request, response) => {
        try {
            const base = roleplayAccountBase(request.user?.directories);
            if (!base || base.owner !== request.user?.profile?.handle || request.get('X-Neconyan-Account') !== base.owner) throw roleplayError('CREATOR_ACCOUNT', 'The account changed. Reopen Catelier.', 409);
            response.json({ owner: base.owner, ...handler(base, request.body ?? {}) });
        } catch (error) {
            response.status(error.status || 500).json({ code: error.code || 'CREATOR_FAILED', message: error.status ? error.message : uiText('Catelier could not save this server request.') });
        }
    });
}

function requestBase(request) {
    const base = roleplayAccountBase(request.user?.directories);
    const owner = request.get('X-Neconyan-Account');
    if (!base || base.owner !== request.user?.profile?.handle || (owner !== undefined && owner !== base.owner)) throw roleplayError('CREATOR_ACCOUNT', uiText('The account changed. Reload Catelier before continuing.'), 409);
    return base;
}

function failRequest(response, error) {
    const status = error.status || 500;
    response.status(status).json({ code: error.code || 'CREATOR_FAILED', message: status >= 500 ? uiText('Catelier could not finish this request. Your local draft is still available.') : error.message });
}

function route(handler) {
    return (request, response) => {
        try {
            const base = requestBase(request);
            const result = withRoleplayAccount(base, roleplayAccountStamp(base), lease => handler(lease, request.body ?? {}, request));
            response.json({ owner: base.owner, ...result });
        } catch (error) {
            failRequest(response, error);
        }
    };
}

router.post('/list', route(lease => ({ drafts: listCreatorDrafts(lease) })));
router.post('/collaborators', route(() => ({ assistants: ['miso', 'taro', 'nori'].map(id => readAssistantPersona(id)) })));
router.post('/get', route((lease, body) => {
    const item = getCreatorDraft(lease, body.id);
    const publication = getCreatorPublication(lease, body.id);
    return { ...(body.packed ? packedCreatorItem(item) : item), publication: publication?.acknowledged ? null : publication };
}));
// The browser already holds the draft it saved, so only the new revision travels back.
router.post('/save', route((lease, body) => {
    const { revision, updatedAt } = saveCreatorDraft(lease, body.draft, body.expectedRevision, { saveId: body.saveId, unconfirmed: body.unconfirmed });
    return { revision, updatedAt };
}));
router.post('/delete', route((lease, body) => discardCreatorDraft(lease, body)));
router.post('/character', route((lease, body) => creatorCharacterSource(lease, body.avatar)));
router.post('/book', route((lease, body) => {
    const { name, data, revision } = creatorBookSource(lease, body.name);
    return { name, data, revision };
}));
router.post('/publish', route((lease, body) => publishCreatorDraft(lease, body)));
router.post('/acknowledge', route((lease, body) => acknowledgeCreatorPublication(lease, body)));
router.post('/recover', route((lease, body) => {
    const item = recoverCreatorPublication(lease, body);
    return body.packed ? packedCreatorItem(item) : item;
}));
router.post('/receipt', route((lease, body) => {
    const publication = body.id ? getCreatorPublication(lease, body.id) : null;
    const operationId = publication?.expectedRevision === body.expectedRevision && publication?.copy === body.copy ? publication.operationId : body.operationId;
    return getCreatorReceipt(lease, operationId);
}));

// Web search is configured once per account and shared with Scratchpad. Keys never leave the server.
router.post('/web-search', route(lease => webSearchStateLocked(lease)));
router.post('/web-search/update', route((lease, body, request) => {
    updateWebSearchLocked(lease, body.webSearch, body.expectedRevision, { admin: request.user?.profile?.admin === true });
    return webSearchState(readWebSearchLocked(lease), roleplayLease(lease).scope.directories);
}));
// A browser reply plans its queries with the model, but the queries themselves run here, behind the same
// outbound rules as Scratchpad. Only the query text leaves this server. The account lease covers reading the
// saved provider; the search itself runs after the lease is released, because it waits on the network.
router.post('/web-search/round', async (request, response) => {
    try {
        const base = requestBase(request);
        const body = request.body ?? {};
        const text = String(body.text ?? '');
        const owner = { owner: base.owner };
        if (!webSearchQuery(text)) {
            response.json({ ...owner, stop: true, ok: false, error: uiText('Nothing to search for.'), searched: [], results: [], sources: [] });
            return;
        }
        let prepared;
        try {
            prepared = withRoleplayAccount(base, roleplayAccountStamp(base), lease => creatorWebPlan(lease, { text, brief: body.brief }));
        } catch (error) {
            if (error?.code !== 'SCRATCHPAD_WEB_SEARCH_UNCONFIGURED') throw error;
            throw roleplayError(error.code, uiText('Set up web search first. The provider is shared with Scratchpad.'), error.status);
        }
        const state = creatorWebState(body);
        if (typeof body.reply !== 'string') {
            response.json({ ...owner, stop: false, messages: researchPlannerMessages(prepared.plan, state) });
            return;
        }
        const outcome = await runCreatorWebRound(prepared.plan, state, parseCreatorWebPlan(body.reply), { directories: prepared.directories, allowPrivate: request.user?.profile?.admin === true });
        const result = creatorWebResult(prepared.plan, outcome);
        response.json({ ...owner, stop: outcome.stop, searched: outcome.searched, results: outcome.results, ...result, ...creatorWebMaterial(prepared.plan, result) });
    } catch (error) {
        failRequest(response, error);
    }
});

router.post('/macro-preview', async (request, response) => {
    try {
        const owner = request.user?.profile?.handle;
        if (!owner || request.get('X-Neconyan-Account') !== owner) throw roleplayError('CREATOR_ACCOUNT', uiText('The account changed. Reopen Catelier.'), 409);
        const result = await previewCreatorMacros(request.body ?? {});
        response.json({ owner, ...result });
    } catch (error) {
        response.status(error.status || 500).json({ code: error.code || 'CREATOR_FAILED', message: error.status ? error.message : uiText('The macro preview could not finish.') });
    }
});
