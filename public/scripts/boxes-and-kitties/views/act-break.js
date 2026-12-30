import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { clock } from '../components/clocks.js';
import { advanceLabel, skillLabel } from '../shared/labels.js';

const REST_MAX_SUPPLIES = 2;

function offerDetail(offer) {
    if (offer.training && Object.keys(offer.training).length) {
        return Object.entries(offer.training)
            .map(([skill, amount]) => `${skillLabel(skill)} +${Number(amount) || 0}`)
            .join(', ');
    }
    if (offer.maxHealth || offer.heal) {
        return [offer.maxHealth ? `Maximum Health +${offer.maxHealth}` : '', offer.heal ? `heal ${offer.heal}` : '']
            .filter(Boolean)
            .join(', ');
    }
    return '';
}

export function renderActBreak(view, { onAdvance, onParty, partyPicker }) {
    const state = view.state;
    const advance = state.advance || { act: state.act, offers: [] };
    const supplies = Math.max(0, Number(state.sheet?.supplies) || 0);
    const extra = Math.max(0, Number(advance.restExtraSupplies) || 0);
    const restLimit = Math.max(0, Math.min(REST_MAX_SUPPLIES, supplies - extra));
    let rest = 0;
    let picked = null;

    const restValue = h('strong', { class: 'bk-rest-value', text: '0' });
    const restCost = extra > 0 ? h('p', { class: 'bk-quiet bk-rest-cost' }) : null;
    const restLess = button('Less rest', { iconName: 'fa-minus', className: 'bk-rest-less', 'aria-label': 'Spend one less Supply on rest' });
    const restMore = button('More rest', { iconName: 'fa-plus', className: 'bk-rest-more', 'aria-label': 'Spend one more Supply on rest' });
    const go = button(state.kamige ? 'Begin the next chapter' : 'Begin the next act', { variant: 'primary', iconName: 'fa-book-open', className: 'bk-advance-go', disabled: true });

    function refresh() {
        restValue.textContent = String(rest);
        if (restCost) restCost.textContent = rest > 0 ? `Total cost: ${rest + extra} Supplies (${rest} rest + ${extra} scarcity).` : `Resting costs ${extra} extra Supplies here.`;
        restLess.disabled = rest <= 0;
        restMore.disabled = rest >= restLimit;
        go.disabled = !picked;
    }

    const offers = (advance.offers || []).map(offer => {
        const card = h('button', {
            type: 'button',
            class: 'bk-plaque bk-offer',
            role: 'radio',
            'aria-checked': 'false',
            dataset: { bkState: 'rest', advanceId: offer.id },
            onclick: () => {
                picked = offer.id;
                for (const other of offers) {
                    const chosen = other === card;
                    other.setAttribute('aria-checked', String(chosen));
                    other.dataset.bkState = chosen ? 'chosen' : 'rest';
                    const seal = other.querySelector('.bk-seal i');
                    seal.classList.toggle('fa-check', chosen);
                    seal.classList.toggle('fa-star', !chosen);
                }
                refresh();
            },
        }, [
            h('span', { class: 'bk-seal', dataset: { bkRisk: 'low' } }, [icon('fa-star')]),
            h('span', { class: 'bk-plaque-text', text: advanceLabel(offer.id) }),
            h('span', { class: 'bk-stakes', text: offerDetail(offer) }),
        ]);
        return card;
    });

    restLess.addEventListener('click', () => { rest = Math.max(0, rest - 1); refresh(); });
    restMore.addEventListener('click', () => { rest = Math.min(restLimit, rest + 1); refresh(); });
    go.addEventListener('click', () => {
        if (!picked) return;
        go.disabled = true;
        Promise.resolve(onAdvance({ advanceId: picked, rest })).finally(refresh);
    });

    refresh();

    const act = Number(advance.act ?? state.act) || 1;
    const title = state.kamige ? `End of Chapter ${act}` : `End of Act ${act}`;
    // A level gained at this act end heads the screen (plan 9.6): one screen, not two.
    const level = advance.level;
    const picker = state.kamige?.fights !== false && typeof onParty === 'function' && typeof partyPicker === 'function'
        ? partyPicker(state.party, { onParty })
        : null;
    return h('section', { class: 'bk-folio bk-act-break', 'aria-label': title }, [
        h('div', { class: 'bk-act-banner' }, [
            h('span', { class: 'bk-ornament', 'aria-hidden': 'true' }),
            heading(title, 2, 'bk-heading bk-act-title'),
            level ? h('p', { class: 'bk-act-level', text: [`Level ${level.level}`, ...(level.perks || []).map(perk => `New perk: ${perk.name}`)].join('. ') }) : null,
            h('p', { class: 'bk-quiet', text: 'Choose one advance before the story goes on.' }),
        ]),
        h('div', { class: 'bk-clocks bk-act-clocks' }, [
            clock('Doom', state.clocks?.doom, 'doom'),
            clock('Objective', state.clocks?.objective, 'objective'),
        ]),
        picker ? sectionTitle('Camp') : null,
        picker,
        sectionTitle('Advance'),
        h('div', { class: 'bk-plaques bk-offers', role: 'radiogroup', 'aria-label': 'Advance' }, offers),
        sectionTitle('Rest'),
        advance.chapterRecovery ? h('p', { class: 'bk-quiet', text: `You recover up to ${advance.chapterRecovery} Health when you begin the next chapter, without spending Supplies.` }) : null,
        restLimit
            ? h('div', { class: 'bk-rest' }, [
                h('p', { class: 'bk-quiet', text: extra > 0
                    ? `Spend up to ${restLimit} rest (plus ${extra} scarcity fee) to recover Health and Resolve. You have ${supplies}.`
                    : `Spend up to ${restLimit} Supplies to recover Health and Resolve. You have ${supplies}.` }),
                restCost,
                h('div', { class: 'bk-rest-row' }, [restLess, restValue, restMore]),
            ].filter(Boolean))
            : h('p', { class: 'bk-quiet', text: extra > 0 && supplies > 0
                ? `Resting needs at least ${1 + extra} Supplies here (${extra} scarcity fee). You have ${supplies}.`
                : 'No Supplies to spend on rest.' }),
        h('div', { class: 'bk-act-actions' }, [go]),
    ]);
}
