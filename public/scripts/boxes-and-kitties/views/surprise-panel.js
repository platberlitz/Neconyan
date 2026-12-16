import { reasonClause } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';
import { button, h } from '../ui.js';

const POLL_MS = 700;
const POLL_LIMIT = 120;

const OPTIONS = Object.freeze([
    { id: 'gm', label: 'Also surprise me with the Game Master' },
    { id: 'tier', label: 'Pick the difficulty for me' },
    { id: 'ironcat', label: 'Ironcat may be picked' },
]);

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Surprise Me: the server draws a sealed scenario from seeded tables and the
 * player sees only its title, pitch, genre and length. Drawing again is free
 * until Begin. The card handed to the setup page carries the draft id, never
 * the premise.
 */
export function createSurprisePanel({ genres = [], api, onCard, setStatus, describe }) {
    const ticked = new Set();
    const options = { gm: false, tier: false, ironcat: false };
    let draftId = '';
    let revision = 0;
    let view = null;
    let draws = 0;
    let drawing = false;
    let workingCard = null;

    const result = h('div', { class: 'bk-srp-result', 'aria-live': 'polite' });
    const drawButton = button('Surprise me', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-srp-draw', onclick: () => void draw() });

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

    function picked() {
        return { genres: [...ticked], gm: options.gm, tier: options.tier, ironcat: options.tier && options.ironcat };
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

    async function start() {
        const body = { surprise: picked() };
        if (draftId) {
            try {
                return await api.rerollSurprise(draftId, { revision, ...picked() });
            } catch (error) {
                if (error?.code === 'draft_changed') {
                    const fresh = await api.draft(draftId);
                    return api.rerollSurprise(draftId, { revision: fresh.draft.revision, ...picked() });
                }
                if (error?.code !== 'unknown_draft') throw error;
            }
        }
        return api.createDraft(body);
    }

    async function draw() {
        if (drawing) return;
        drawing = true;
        draws += 1;
        const mine = draws;
        onCard?.(null);
        render();
        try {
            let next = await start();
            draftId = next.draft.id;
            revision = next.draft.revision;
            for (let polls = 0; !next.draft.surprise?.ready; polls += 1) {
                if (polls >= POLL_LIMIT) throw new Error('The surprise took too long. Try again.');
                await wait(POLL_MS);
                if (mine !== draws || !result.isConnected) return;
                next = await api.draft(draftId);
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
