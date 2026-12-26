import { isCampaignId } from './shared/ids.js';

const BASE = '/api/boxes-and-kitties';

export class BkRequestError extends Error {
    constructor(status, code, message, body = {}) {
        super(message || 'Something went wrong.');
        this.name = 'BkRequestError';
        this.status = status;
        this.code = code || 'request_failed';
        this.body = body;
        this.data = body;
    }
}

let tokenPromise = null;

// The session token is stable, so the host's copy stays valid.
function csrfToken(refresh = false) {
    if (refresh || !tokenPromise) {
        tokenPromise = fetch('/csrf-token', { cache: 'no-store', credentials: 'same-origin' })
            .then(response => (response.ok ? response.json() : null))
            .then(data => String(data?.token || ''))
            .catch(() => '');
    }
    return tokenPromise;
}

async function invalidToken(response) {
    if (response.status !== 403) return false;
    try {
        const text = await response.clone().text();
        return /invalid csrf token/i.test(text);
    } catch {
        return false;
    }
}

function campaignPath(id, suffix = '') {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That campaign id is not valid.');
    return `/campaigns/${id}${suffix}`;
}

const SCENARIO_ID = /^(?:[a-z2-7]{20}|[a-z0-9-]{3,48})$/;

function scenarioPath(id, suffix = '') {
    if (!SCENARIO_ID.test(String(id))) throw new BkRequestError(400, 'bad_id', 'That scenario id is not valid.');
    return `/scenarios/${id}${suffix}`;
}

function draftPath(id, suffix = '') {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That setup id is not valid.');
    return `/drafts/${id}${suffix}`;
}

// A persona id is its avatar file name; the server checks it again.
function personaPath(id) {
    const value = String(id ?? '');
    if (!/^[^/\\]{1,255}\.(png|jpe?g|webp)$/i.test(value) || value.startsWith('.')) {
        throw new BkRequestError(400, 'bad_persona', 'That persona id is not valid.');
    }
    return `/personas/${encodeURIComponent(value)}`;
}

function notePath(id) {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That note id is not valid.');
    return `/notes/${id}`;
}

function uiProfilePath(id, suffix = '') {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That look id is not valid.');
    return `/ui-profiles/${id}${suffix}`;
}

function archivePath(id, suffix = '') {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That campaign id is not valid.');
    return `/archive/${id}${suffix}`;
}

function castSelectionPath(id, suffix = '') {
    if (!isCampaignId(id)) throw new BkRequestError(400, 'bad_id', 'That cast selection id is not valid.');
    return `/cast-selections/${id}${suffix}`;
}

function queryString(params = {}) {
    const entries = Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== null && String(value) !== '');
    if (!entries.length) return '';
    return `?${entries.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&')}`;
}

export function createApi({ signal, kind } = {}) {
    // Lists hold one kind of game: campaigns, or kamige when that mode is open.
    const ofKind = mark => (kind?.() ? `${mark}kind=${kind()}` : '');
    async function send(method, path, body, refresh = false, base = BASE, stop, extra = {}) {
        const token = await csrfToken(refresh);
        const file = body instanceof Blob;
        const type = file ? (/^audio\//.test(body.type) ? body.type : 'application/octet-stream') : 'application/json';
        const init = {
            method,
            headers: { 'Content-Type': type, 'X-CSRF-Token': token, ...extra },
            signal: stop === null ? undefined : (stop ?? signal),
            cache: 'no-store',
            credentials: 'same-origin',
        };
        if (body !== undefined) init.body = file ? body : JSON.stringify(body);
        return fetch(`${base}${path}`, init);
    }

    async function request(method, path, body, base = BASE, stop, extra) {
        let response = await send(method, path, body, false, base, stop, extra);
        if (await invalidToken(response)) response = await send(method, path, body, true, base, stop, extra);
        let data = null;
        let parseError = null;
        const empty = response.status === 204 || response.headers?.get?.('content-length') === '0';
        if (!empty) {
            try {
                data = await response.json();
            } catch (error) {
                parseError = error;
            }
        }
        if (!response.ok) {
            // One sentence to a line, so that each can be said in the page's language.
            if (data?.error === 'cast_selection_missing') {
                const { localizeMessage } = await import('../i18n.js');
                data.message = data.message.split('\n').map(line => localizeMessage(line)).join(' ');
            }
            throw new BkRequestError(response.status, data?.error, data?.message, data || {});
        }
        if (parseError) {
            throw new TypeError(`Could not read JSON from ${method} ${path}.`, { cause: parseError });
        }
        return data;
    }

    // Long story requests go through the lazy follower, which resends a dropped
    // request with the same key and watches the server's job.
    const long = (path, body, aux, stop = signal) => import('./generation-follow.js').then(m => m.submit(api, path, body, aux, stop));

    const api = Object.freeze({
        call: (method, path, body, stop, extra) => request(method, path, body, BASE, stop, extra),
        overview: () => request('GET', `/overview${ofKind('?')}`),
        rules: () => request('GET', '/rules'),
        settings: () => request('GET', '/settings'),
        putSettings: (revision, patch) => request('PUT', '/settings', { revision, patch }),
        putUi: (revision, ui) => request('PUT', '/ui', { revision, ui }),
        resetUi: (revision, group) => request('POST', '/ui/reset', group ? { revision, group } : { revision }),
        uiProfiles: () => request('GET', '/ui-profiles'),
        createUiProfile: (name, ui) => request('POST', '/ui-profiles', { name, ui }),
        updateUiProfile: (id, body) => request('PUT', uiProfilePath(id), body),
        duplicateUiProfile: (id, name) => request('POST', uiProfilePath(id, '/copy'), name ? { name } : {}),
        deleteUiProfile: id => request('DELETE', uiProfilePath(id)),
        importUiProfile: file => request('POST', '/ui-profiles/import', file),
        uiProfile: id => request('GET', uiProfilePath(id, '/export')),
        uiProfileExportUrl: id => `${BASE}${uiProfilePath(id, '/export')}`,
        campaignLook: id => request('GET', campaignPath(id, '/look')),
        putCampaignLook: (id, ui) => request('PUT', campaignPath(id, '/look'), { ui }),
        campaignColours: (id, params = {}) => request('GET', campaignPath(id, `/colours${queryString(params)}`)),
        putCampaignColours: (id, body) => request('PUT', campaignPath(id, '/colours'), body),
        begin: body => long('/begin', body),
        genres: () => request('GET', '/genres'),
        scenarios: () => request('GET', `/scenarios${ofKind('?')}`),
        scenario: id => request('GET', scenarioPath(id)),
        createScenario: scenario => request('POST', '/scenarios', { scenario }),
        putScenario: (id, revision, scenario) => request('PUT', scenarioPath(id), { revision, scenario }),
        deleteScenario: id => request('DELETE', scenarioPath(id)),
        copyScenario: id => request('POST', scenarioPath(id, '/copy')),
        importScenario: scenario => request('POST', '/scenarios/import', scenario),
        scenarioExportUrl: id => `${BASE}${scenarioPath(id, '/export')}`,
        createDraft: body => long('/drafts', body),
        draft: id => request('GET', draftPath(id)),
        requestWorld: (id, body) => long(draftPath(id, '/world'), body),
        beginDraft: (id, body) => long(draftPath(id, '/begin'), body),
        rerollSurprise: (id, body) => long(draftPath(id, '/surprise'), body),
        compilePowers: (id, body) => long(draftPath(id, '/powers/compile'), body),
        powers: id => request('GET', draftPath(id, '/powers')),
        putPowers: (id, body) => request('PUT', draftPath(id, '/powers'), body),
        campaign: id => request('GET', campaignPath(id)),
        putTable: (id, body) => request('PUT', campaignPath(id, '/table'), body),
        turns: (id, limit = 20, before = 0) => request('GET', campaignPath(id, `/turns?limit=${Number(limit) || 20}${before ? `&before=${before}` : ''}`)),
        choose: (id, body) => long(campaignPath(id, '/choose'), body),
        sayCheck: (id, body) => request('POST', campaignPath(id, '/say-check'), body),
        reroll: (id, body) => long(campaignPath(id, '/reroll'), body),
        advance: (id, body) => long(campaignPath(id, '/advance'), body),
        party: (id, body) => request('POST', campaignPath(id, '/party'), body),
        battle: id => request('GET', campaignPath(id, '/battle')),
        forfeit: (id, body) => long(campaignPath(id, '/forfeit'), body),
        resume: (id, body) => long(campaignPath(id, '/resume'), body),
        retryOpening: id => long(campaignPath(id, '/retry-opening'), {}),
        retryBattleNarration: (id, body = {}) => long(campaignPath(id, '/battle/retry-narration'), body),
        skipNarration: id => request('POST', campaignPath(id, '/skip-narration'), {}),
        draftStorySummary: (id, stop) => long(campaignPath(id, '/story-summary/draft'), {}, true, stop),
        acceptStorySummary: (id, body) => request('POST', campaignPath(id, '/story-summary'), body),
        removeCampaign: (id, body) => request('DELETE', campaignPath(id), body),
        campaignSave: id => request('GET', campaignPath(id, '/save')),
        saveCampaignOnce: (id, body) => request('POST', campaignPath(id, '/save'), body),
        loadCampaignFromSave: (id, body) => request('POST', campaignPath(id, '/load'), body),
        activateCampaign: (id, body) => request('POST', campaignPath(id, '/activate'), body),
        castLibrary: (params = {}) => request('GET', `/cast-library${queryString(params)}`),
        createCastSelection: (body = {}) => request('POST', '/cast-selections', body),
        castSelection: id => request('GET', castSelectionPath(id)),
        updateCastSelection: (id, body) => request('PUT', castSelectionPath(id), body),
        deleteCastSelection: id => request('DELETE', castSelectionPath(id)),
        freezeCastSelection: (id, body = {}) => request('POST', castSelectionPath(id, '/freeze'), body),
        campaignCast: (id, params = {}) => request('GET', campaignPath(id, `/cast${queryString(params)}`)),
        setCampaignCastPriority: (id, body) => request('PUT', campaignPath(id, '/cast/priority'), body),
        avatarThumbnailUrl: avatar => `${BASE}/avatar-thumbnail/${encodeURIComponent(String(avatar || ''))}?preset=mobile`,
        gms: () => request('GET', '/gms'),
        gm: id => request('GET', `/gms/${encodeURIComponent(String(id))}`),
        adaptGm: avatar => long('/gms', { avatar: String(avatar) }),
        personas: () => request('GET', '/personas'),
        persona: id => request('GET', personaPath(id)),
        suggestCharacter: (body, stop) => long('/personas/suggest', body, true, stop),
        generateField: (body, stop) => long('/setup/generate-field', body, true, stop),
        notes: () => request('GET', '/notes'),
        createNote: body => request('POST', '/notes', body),
        deleteNote: id => request('DELETE', notePath(id)),
        // The account's characters, minus the built-in assistant and Home cards.
        characters: async () => {
            const list = await request('POST', '/all', {}, '/api/characters');
            return (Array.isArray(list) ? list : [])
                .filter(card => typeof card?.avatar === 'string' && /\.png$/i.test(card.avatar))
                .filter(card => !card.data?.extensions?.neconyan_assistant && !card.data?.extensions?.neconyan_home_character)
                .map(card => ({ avatar: card.avatar, name: String(card.name || card.data?.name || card.avatar) }))
                .sort((a, b) => a.name.localeCompare(b.name));
        },
        archive: (cursor = 0) => request('GET', `/archive?limit=50&cursor=${cursor}${ofKind('&')}`),
        chronicle: id => request('GET', archivePath(id)),
        restartArchivedCampaign: (id, body) => request('POST', archivePath(id, '/restart'), body),
        artPacks: () => request('GET', '/art/packs'),
        downloadArtPack: chapter => request('POST', `/art/packs/${encodeURIComponent(String(chapter))}/download`, {}),
        deleteArtPack: chapter => request('DELETE', `/art/packs/${encodeURIComponent(String(chapter))}`),
        qigStatus: () => request('GET', '/art/qig/status'),
        campaignAssets: id => request('GET', campaignPath(id, '/assets')),
        campaignArtJobs: id => request('GET', campaignPath(id, '/assets/jobs')),
        cancelCampaignArtJob: (id, jobId) => request('POST', campaignPath(id, `/assets/jobs/${encodeURIComponent(String(jobId))}/cancel`), {}),
        generateCampaignAsset: (id, body) => request('POST', campaignPath(id, '/assets/generate'), body),
        uploadCampaignAsset: (id, body) => request('POST', campaignPath(id, '/assets/upload'), body),
        cutoutCampaignAsset: (id, assetId) => request('POST', campaignPath(id, `/assets/${encodeURIComponent(String(assetId))}/cutout`), {}),
        assignCampaignAsset: (id, body) => request('PATCH', campaignPath(id, '/assets/assign'), body),
        deleteCampaignAsset: (id, assetId) => request('DELETE', campaignPath(id, `/assets/${encodeURIComponent(String(assetId))}`)),
        workshop: (campaign, q) => request('GET', `/workshop${queryString({ campaign, q })}`),
        workshopJobs: campaign => request('GET', `/workshop/jobs${queryString({ campaign })}`),
        workshopDo: (verb, body) => request('POST', `/workshop/${verb}`, body),
        workshopExport: (q, check) => check ? request('GET', `/workshop/export${queryString({ ...q, check: 1 })}`) : `${BASE}/workshop/export${queryString(q)}`,
        audio: (method, path, body) => request(method, path, body),
        lorebooks: () => request('GET', '/lorebooks'),
        webSearch: () => request('GET', '/web-search'),
        exportUrl: (id, format) => `${BASE}${archivePath(id, `/export?format=${format === 'text' ? 'text' : 'json'}`)}`,
        streamUrl: (id, after = null) => `${BASE}${campaignPath(id, '/stream')}${Number.isInteger(after) && after > 0 ? `?after=${after}` : ''}`,
    });
    return api;
}
