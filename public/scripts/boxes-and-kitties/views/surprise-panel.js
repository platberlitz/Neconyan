import { MERGE_NOTE, fillProfileSelect, reasonClause, usesSingleMessage } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';
import { button, h } from '../ui.js';

const POLL_MS = 700;
const PROFILE_KEY = 'neconyan:boxes-and-kitties:surprise-profile:v1';
const PROFILE_ID = /^[\w-]{1,128}$/;

function storedProfile() {
    try {
        const id = localStorage.getItem(PROFILE_KEY) || '';
        return PROFILE_ID.test(id) ? id : '';
    } catch {
        return '';
    }
}

function storeProfile(id) {
    try {
        if (id) localStorage.setItem(PROFILE_KEY, id);
        else localStorage.removeItem(PROFILE_KEY);
    } catch { /* private mode keeps it for this visit only */ }
}

const OPTIONS = Object.freeze([
    { id: 'gm', label: 'Also surprise me with the Game Master' },
    { id: 'tier', label: 'Pick the difficulty for me' },
    { id: 'ironcat', label: 'Ironcat may be picked' },
]);

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Surprise Me draws a sealed scenario; the card shows only title, pitch, genre and length.
// A brief asks the model for that world; it never falls back silently.
export function createSurprisePanel({ genres = [], api, onCard, setStatus, describe, context, settings = null, slot = null, signal = null }) {
    const ticked = new Set();
    const options = { gm: false, tier: false, ironcat: false };
    let profileId = storedProfile();

    // Surprise Me's own connection profile, kept on this device; the account's
    // Storyteller and roleplay chat profiles stay as they are.
    const profile = h('select', {
        id: 'bk-srp-profile',
        class: 'text_pole bk-input',
        'data-bk-surprise-profile': '',
        onchange: () => {
            profileId = profile.value.startsWith('profile:') ? profile.value.slice('profile:'.length) : '';
            storeProfile(profileId);
            drawProfile();
        },
    });
    const mergeNote = h('p', { class: 'bk-quiet', 'data-bk-merge-note': '', text: MERGE_NOTE, hidden: true });

    function drawProfile() {
        const storyteller = settings?.()?.storyteller || null;
        const current = profileId ? `profile:${profileId}` : '';
        fillProfileSelect(profile, current, storyteller, { allowEmpty: true, emptyText: 'Same as scenario prep model', exclude: new Set(['active']) });
        mergeNote.hidden = !usesSingleMessage(current, storyteller);
    }
    let draftId = '';
    let revision = 0;
    let view = null;
    let draws = 0;
    let drawing = false;
    let workingCard = null;

    const result = h('div', { class: 'bk-srp-result', 'aria-live': 'polite' });
    const drawButton = button('Surprise me', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-srp-draw', onclick: () => void draw() });

    const brief = h('textarea', {
        id: 'bk-srp-brief',
        class: 'text_pole bk-input bk-scn-textarea',
        rows: 3,
        maxlength: 2000,
        placeholder: 'A harbour mystery set in Genshin Impact\'s Liyue during Lantern Rite…',
        'data-bk-surprise-instructions': '',
        oninput: () => { modeField.hidden = !brief.value.trim(); },
    });
    const mode = h('select', { id: 'bk-srp-mode', class: 'text_pole bk-input', 'data-bk-surprise-genre': '' }, [
        h('option', { value: 'custom', text: 'Any / Custom world' }),
        h('option', { value: 'random', text: 'Random genre' }),
    ]);
    const modeField = h('div', { class: 'bk-field', hidden: true }, [
        h('label', { class: 'bk-field-label', for: 'bk-srp-mode', text: 'Genre for your brief' }),
        mode,
    ]);

    const genreTicks = genres.map(genre => h('label', { class: 'bk-srp-tick' }, [
        h('input', {
            type: 'checkbox',
            class: 'bk-srp-box',
            'data-bk-srp-genre': genre.id,
            onchange: event => {
                if (event.target.checked) ticked.add(genre.id);
                else ticked.delete(genre.id);
            },
        }),
        h('span', { text: genre.label }),
    ]));

    const optionBoxes = new Map();
    const optionTicks = OPTIONS.map(option => {
        const box = h('input', {
            type: 'checkbox',
            class: 'bk-srp-box',
            'data-bk-srp-option': option.id,
            disabled: option.id === 'ironcat' ? true : null,
            onchange: event => {
                options[option.id] = event.target.checked;
                if (option.id === 'tier') {
                    const ironcat = optionBoxes.get('ironcat');
                    ironcat.disabled = !event.target.checked;
                    if (!event.target.checked) {
                        ironcat.checked = false;
                        options.ironcat = false;
                    }
                }
            },
        });
        optionBoxes.set(option.id, box);
        return h('label', { class: 'bk-srp-tick' }, [box, h('span', { text: option.label })]);
    });

    function picked(stock) {
        const base = { genres: [...ticked], gm: options.gm, tier: options.tier, ironcat: options.tier && options.ironcat, profileId: profileId || null };
        const instructions = brief.value.trim();
        if (!instructions) return base;
        return { ...base, instructions, random: mode.value === 'random', stock: Boolean(stock), setup: context?.() || {} };
    }

    function card() {
        const draft = view?.draft;
        if (!draft?.surprise?.ready || !draft.scenario?.title) return null;
        const picks = draft.surprise.picks || {};
        return {
            id: `surprise-${draft.id}`,
            source: 'surprise',
            draftId: draft.id,
            revision: draft.revision,
            title: draft.scenario.title,
            pitch: draft.scenario.pitch,
            genre: draft.scenario.genre,
            secondaryGenre: draft.scenario.secondaryGenre || '',
            length: draft.scenario.length,
            recommendedTier: picks.tier || draft.scenario.recommendedTier,
            content: draft.scenario.content || null,
            art: draft.art || null,
            picks,
            locks: { genre: true, tier: Boolean(picks.tier), length: false },
        };
    }

    function render() {
        const ready = card();
        drawProfile();
        drawButton.querySelector('span')?.replaceChildren(draftId ? 'Surprise me again' : 'Surprise me');
        drawButton.disabled = drawing;
        if (drawing && !ready) {
            workingCard ??= createWorkingCard({ label: 'Drawing a surprise...', compact: true, className: 'bk-srp-pending' });
            result.replaceChildren(workingCard.element);
            return;
        }
        if (workingCard) {
            workingCard.destroy();
            workingCard = null;
        }
        const notice = view?.draft?.surprise?.notice;
        const failed = !drawing && view?.draft?.surprise?.failed;
        if (failed) {
            result.replaceChildren(h('div', { class: 'bk-srp-failed' }, [
                h('p', { class: 'bk-error', role: 'alert', text: `Your surprise could not be written: ${reasonClause(failed.reason, failed.detail)}. Your brief is kept.` }),
                h('div', { class: 'bk-srp-actions' }, [
                    button('Retry', { iconName: 'fa-rotate-right', className: 'bk-srp-retry', onclick: () => void draw() }),
                    button('Use an offline adventure', { iconName: 'fa-box-open', className: 'bk-srp-stock', onclick: () => void draw(true) }),
                ]),
            ]));
            return;
        }
        if (!ready) {
            result.replaceChildren(h('p', { class: 'bk-quiet bk-scn-empty', text: 'Tick genres to narrow it down, or leave them all clear for anything.' }));
            return;
        }
        result.replaceChildren(h('div', { class: 'bk-scn-card bk-srp-card', dataset: { scenarioId: ready.id, bkSource: 'surprise' } }, [
            h('div', { class: 'bk-scn-pick bk-srp-sealed', style: describe?.hue(ready.genre) }, [
                h('span', { class: 'bk-scn-art', 'aria-hidden': 'true' }, [describe?.art(ready.genre, ready)]),
                h('span', { class: 'bk-scn-body' }, [
                    h('strong', { class: 'bk-scn-title', 'data-i18n-ignore': 'true', text: ready.title }),
                    h('span', { class: 'bk-scn-meta', text: describe?.meta(ready) || '' }),
                    ready.pitch ? h('span', { class: 'bk-scn-pitch', 'data-i18n-ignore': 'true', text: ready.pitch }) : null,
                    h('span', { class: 'bk-scn-note', text: 'The rest stays sealed until you begin.' }),
                    notice ? h('span', { class: 'bk-scn-note', text: `Named by the house template: ${reasonClause(notice.reason, notice.detail)}.` }) : null,
                ]),
            ]),
        ]));
    }

    async function start(stock) {
        const body = { surprise: picked(stock) };
        if (draftId) {
            try {
                return await api.rerollSurprise(draftId, { revision, ...body.surprise });
            } catch (error) {
                if (error?.code === 'draft_changed') {
                    const fresh = await api.draft(draftId);
                    return api.rerollSurprise(draftId, { revision: fresh.draft.revision, ...body.surprise });
                }
                if (error?.code !== 'unknown_draft') throw error;
            }
        }
        return api.createDraft(body);
    }

    async function draw(stock) {
        if (drawing) return;
        drawing = true;
        draws += 1;
        const mine = draws;
        onCard?.(null);
        render();
        try {
            let next = await start(stock);
            draftId = next.draft.id;
            revision = next.draft.revision;
            for (let ticket = next.generation, idle = 0; !next.draft.surprise?.ready && !next.draft.surprise?.failed;) {
                if (ticket) await (await import('../generation-follow.js')).followGeneration(api, ticket, { signal });
                else await wait(POLL_MS);
                ticket = null;
                if (mine !== draws || !result.isConnected || signal?.aborted) return;
                try {
                    next = await api.draft(draftId);
                } catch (error) {
                    if (error?.name === 'AbortError' || signal?.aborted || [401, 403, 404].includes(error?.status) || error?.code === 'unknown_draft') throw error;
                }
                idle = next.job ? 0 : idle + 1;
                if (idle > 3) throw new Error('The surprise could not be drawn. Try again.');
            }
            if (mine !== draws) return;
            view = next;
            revision = next.draft.revision;
            setStatus?.('');
        } catch (error) {
            view = null;
            setStatus?.(error?.message || 'The surprise could not be drawn. Try again.');
        } finally {
            if (mine === draws) {
                drawing = false;
                render();
                onCard?.(card());
            }
        }
    }

    render();

    const element = h('div', { class: 'bk-srp' }, [
        h('div', { class: 'bk-field' }, [
            h('label', { class: 'bk-field-label', for: 'bk-srp-brief', text: 'What kind of world, fandom or premise do you want?' }),
            brief,
            h('span', { class: 'bk-quiet', text: 'Optional. Leave it empty for a classic surprise from the genre tables.' }),
        ]),
        modeField,
        h('div', { class: 'bk-field' }, [
            h('label', { class: 'bk-field-label', for: 'bk-srp-profile', text: 'Connection profile' }),
            profile,
            h('span', { class: 'bk-quiet', text: 'Surprise Me and Surprise me again use this saved connection. Your chat connection is left as it is.' }),
            mergeNote,
        ]),
        slot,
        h('fieldset', { class: 'bk-srp-set' }, [
            h('legend', { class: 'bk-field-label', text: 'Surprise me within these genres' }),
            h('div', { class: 'bk-srp-ticks' }, genreTicks),
        ]),
        h('fieldset', { class: 'bk-srp-set' }, [
            h('legend', { class: 'bk-field-label', text: 'Also let the surprise choose' }),
            h('div', { class: 'bk-srp-ticks' }, optionTicks),
        ]),
        h('div', { class: 'bk-srp-actions' }, [drawButton]),
        result,
    ]);

    return { element, card, refreshArt: render };
}
