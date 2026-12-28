import { MERGE_NOTE, fillProfileSelect, reasonClause, usesSingleMessage } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';
import { putSettingsPatch } from '../components/settings-patch.js';
import { forgetDeviceSurprise, planSurpriseAdoption, readDeviceSurprise, surpriseChoice, surpriseValue } from '../shared/surprise-adopt.js';
import { button, h } from '../ui.js';

const POLL_MS = 700;
const PREP_TEXT = 'Same as scenario prep model';

const OPTIONS = Object.freeze([
    { id: 'gm', label: 'Also surprise me with the Game Master' },
    { id: 'tier', label: 'Pick the difficulty for me' },
    { id: 'ironcat', label: 'Ironcat may be picked' },
]);

function deviceStore() {
    try {
        return globalThis.localStorage;
    } catch {
        return null;
    }
}

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Surprise Me draws a sealed scenario; the card shows only title, pitch, genre and length.
// A brief asks the model for that world; it never falls back silently.
// onBuild opens a campaign build from these inputs ('Build it with me'), onKeep keeps a draw
// ('Keep this surprise'); `kept` lists the kept surprises under the card.
export function createSurprisePanel({ genres = [], api, onCard, setStatus, describe, context, settings = null, adopt = null, slot = null, signal = null, onBuild = null, onKeep = null, kept = null }) {
    const ticked = new Set();
    const options = { gm: false, tier: false, ironcat: false };
    let offer = null;
    let adopting = false;

    // Surprise Me's own connection profile, saved to the account; the account's
    // Storyteller and roleplay chat profiles stay as they are.
    const profile = h('select', {
        id: 'bk-srp-profile',
        class: 'text_pole bk-input',
        'data-bk-surprise-profile': '',
        onchange: () => saveChoice(surpriseChoice(profile.value)),
    });
    const mergeNote = h('p', { class: 'bk-quiet', 'data-bk-merge-note': '', text: MERGE_NOTE, hidden: true });
    const adoptNote = h('div', { role: 'status', 'data-bk-surprise-adopt': '', hidden: true });

    const nameOf = id => settings?.()?.storyteller?.profiles?.find(item => item.id === id)?.name || id;

    let saving = null;
    function saveChoice(choice) {
        saving = storeChoice(choice).finally(() => { saving = null; });
        return saving;
    }

    async function storeChoice(choice) {
        const saved = settings?.();
        if (!saved) return;
        profile.disabled = true;
        try {
            adopt?.(await putSettingsPatch(api, saved, { surpriseProfile: choice }));
            offer = null;
        } catch (error) {
            if (error?.data?.settings) adopt?.({ ...saved, ...error.data.settings });
            setStatus?.(error?.message || 'That setting could not be saved.');
        } finally {
            profile.disabled = false;
            drawProfile();
        }
    }

    // Once per device: an old choice kept here moves to an empty account, or is
    // offered on a notice when the account already holds a different one.
    async function adoptDevice() {
        const saved = settings?.();
        if (adopting || !saved?.storyteller) return;
        adopting = true;
        const device = readDeviceSurprise(deviceStore());
        if (device === null) return;
        const profileIds = (saved.storyteller.profiles || []).map(item => item.id);
        let plan = planSurpriseAdoption({ account: saved.values?.surpriseProfile ?? null, device, profileIds });
        if (plan.save) {
            try {
                adopt?.(await putSettingsPatch(api, saved, { surpriseProfile: plan.save }));
            } catch (error) {
                const fresh = error?.data?.settings;
                if (!fresh) return;
                adopt?.({ ...saved, ...fresh });
                plan = planSurpriseAdoption({ account: fresh.values?.surpriseProfile ?? null, device, profileIds });
            }
        }
        offer = plan.offer;
        forgetDeviceSurprise(deviceStore());
        drawProfile();
    }

    function drawProfile() {
        const saved = settings?.();
        const storyteller = saved?.storyteller || null;
        const account = saved?.values?.surpriseProfile ?? null;
        const current = surpriseValue(account);
        fillProfileSelect(profile, current, storyteller, { allowEmpty: true, emptyText: PREP_TEXT, exclude: new Set(['active']) });
        mergeNote.hidden = !usesSingleMessage(current, storyteller);
        adoptNote.hidden = !offer;
        adoptNote.replaceChildren();
        if (offer) {
            const used = account?.kind === 'profile' ? nameOf(account.profileId) : PREP_TEXT;
            const mine = nameOf(offer);
            adoptNote.append(
                h('p', { class: 'bk-quiet', text: `Surprise Me now uses the connection saved to your account: ${used}. This device used ${mine}.` }),
                button(`Use ${mine} on every device`, { variant: 'menu', className: 'bk-srp-adopt-use', onclick: () => saveChoice({ kind: 'profile', profileId: offer }) }),
            );
        }
        if (!adopting) void adoptDevice();
    }
    let draftId = '';
    let revision = 0;
    let view = null;
    let draws = 0;
    let drawing = false;
    let workingCard = null;

    const result = h('div', { class: 'bk-srp-result', 'aria-live': 'polite' });
    const drawButton = button('Surprise me', { variant: 'primary', iconName: 'fa-wand-magic-sparkles', className: 'bk-srp-draw', onclick: () => void draw() });
    // 'Build it with me' asks first whether the build shows what it writes.
    const buildRow = h('div', { class: 'bk-srp-build-row', 'aria-live': 'polite', hidden: true });
    const buildButton = onBuild ? button('Build it with me', { iconName: 'fa-cubes-stacked', className: 'bk-srp-build', 'aria-expanded': 'false', onclick: () => askBuild(buildRow.hidden) }) : null;
    let keptAt = '';

    function askBuild(open) {
        buildButton.setAttribute('aria-expanded', String(open));
        buildRow.hidden = !open;
        buildRow.replaceChildren(h('div', { dataset: { bkPair: 'true' } }, [
            button('See everything', { iconName: 'fa-eye', className: 'bk-srp-see', onclick: () => void buildWith(false) }),
            button('Keep the secrets sealed', { iconName: 'fa-lock', className: 'bk-srp-seal', onclick: () => void buildWith(true) }),
        ]));
    }

    async function buildWith(sealed) {
        buildRow.setAttribute('aria-busy', 'true');
        const text = brief.value.trim();
        try {
            await onBuild({ sealed, brief: { text, genres: [...ticked], mode: text && mode.value === 'random' ? 'pack' : 'auto' }, setup: await context?.() || {} });
            askBuild(false);
        } catch (error) {
            // The brief stays as typed, and Retry asks the same again.
            buildRow.replaceChildren(
                h('p', { class: 'bk-error', role: 'alert', text: [error?.message || 'The build could not start.', 'Your brief is kept.'].join(' ') }),
                h('div', { class: 'bk-srp-actions' }, [button('Retry', { iconName: 'fa-rotate-right', className: 'bk-srp-build-retry', onclick: () => void buildWith(sealed) })]),
            );
        } finally {
            buildRow.removeAttribute('aria-busy');
        }
    }

    async function keepDraw(at) {
        try {
            await onKeep(draftId);
            keptAt = at;
            setStatus?.('Kept. Find it under Kept surprises and in Mine.');
        } catch (error) {
            setStatus?.(error?.message || 'The surprise could not be kept. Try again.');
        }
        render();
    }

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

    async function picked(stock) {
        const base = { genres: [...ticked], gm: options.gm, tier: options.tier, ironcat: options.tier && options.ironcat, profileId: null };
        const instructions = brief.value.trim();
        const setup = await context?.() || {};
        if (!instructions) return base;
        return { ...base, instructions, random: mode.value === 'random', stock: Boolean(stock), setup };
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
                    view?.draft?.surprise?.connection === 'missing' ? h('span', { class: 'bk-scn-note', text: 'The saved Surprise Me connection is no longer available, so the scenario prep model was used.' }) : null,
                    notice ? h('span', { class: 'bk-scn-note', text: `Named by the house template: ${reasonClause(notice.reason, notice.detail)}.` }) : null,
                ]),
            ]),
            onKeep ? keepRow(`${ready.draftId}:${view.draft.surprise.roll}`) : null,
        ]));
    }

    function keepRow(at) {
        const done = keptAt === at;
        return h('div', { class: 'bk-scn-actions' }, [button(done ? 'Kept' : 'Keep this surprise', { iconName: 'fa-box-archive', className: 'bk-srp-keep', disabled: done, onclick: () => void keepDraw(at) })]);
    }

    async function start(stock) {
        // The job reads the account's connection, so a choice still saving lands first.
        await saving;
        const body = { surprise: await picked(stock) };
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
            h('span', { class: 'bk-quiet', text: 'Saved to your account, so every device uses it.' }),
            adoptNote,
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
        h('div', { class: 'bk-srp-actions' }, [drawButton, buildButton]),
        buildRow,
        result,
        kept,
    ]);

    return { element, card, refreshArt: render };
}
