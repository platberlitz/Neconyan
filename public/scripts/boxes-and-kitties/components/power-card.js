import { h, icon } from '../ui.js';
import {
    cardGroup,
    cardIcon,
    cooldownLine,
    drawbackWords,
    exitLine,
    harmRangeText,
    inertReason,
    isExitCard,
} from '../shared/battle-labels.js';
import { bandLabel, statusLabel } from '../shared/core-labels.js';

function powerSeals(power, resource) {
    const seals = [];
    if (Number(power.cost) > 0) {
        seals.push(h('span', { class: 'bk-power-seal', title: `Costs ${power.cost} of your ${resource?.label || 'resource'}` }, [icon('fa-bolt'), h('span', { text: String(power.cost) })]));
    }
    seals.push(h('span', { class: 'bk-power-seal', title: Number(power.cooldown) > 0 ? `Rests ${power.cooldown} rounds after use` : 'No cooldown' }, [
        icon(Number(power.cooldown) > 0 ? 'fa-hourglass-half' : 'fa-check'),
        Number(power.cooldown) > 0 ? h('span', { text: String(power.cooldown) }) : null,
    ]));
    return h('span', { class: 'bk-power-seals' }, seals);
}

function swapSealIcon(node, name) {
    const glyph = node.querySelector('.bk-seal i');
    if (!glyph || !name) return;
    glyph.className = `fa-solid ${name}`;
}

// Section 8.20.3: the same plaque, dressed for what the card does.
export function decorateCard(node, choice, { powers = [], battle = null } = {}) {
    const card = choice.card || {};
    const frame = battle?.frame || 'fight';
    node.dataset.bkGroup = cardGroup(card);
    swapSealIcon(node, cardIcon(card, frame));
    const names = Object.fromEntries((battle?.actors || []).map(actor => [actor.id, actor.name]));
    const pc = (battle?.actors || []).find(actor => actor.kind === 'pc');
    const notes = [];
    const range = harmRangeText(card.harmRange, frame);
    if (range) notes.push(h('span', { class: 'bk-card-note bk-card-harm', text: range }));
    if (card.type === 'power') {
        node.classList.add('bk-power');
        const power = powers.find(entry => entry.id === card.powerId);
        if (power) {
            node.append(powerSeals(power, pc?.resource));
            const drawback = drawbackWords(power);
            if (drawback) notes.push(h('span', { class: 'bk-power-drawback', text: drawback }));
        }
    } else if (card.type === 'combo') {
        node.classList.add('bk-combo');
        const by = names[card.memberId] || 'your ally';
        node.append(h('span', { class: 'bk-combo-mark', 'aria-hidden': 'true' }, [icon('fa-link'), h('span', { class: 'bk-combo-crest', text: by.charAt(0) })]));
        if (card.setup) notes.push(h('span', { class: 'bk-card-note', text: `Uses ${by}'s ${statusLabel(card.setup)}` }));
    } else if (card.type === 'coordinate' && card.memberId) {
        notes.push(h('span', { class: 'bk-card-note', text: `Sets up ${names[card.memberId] || 'an ally'}` }));
    } else if (isExitCard(card)) {
        node.classList.add('bk-exit');
        notes.push(h('span', { class: 'bk-card-note', text: exitLine(card, frame) }));
    }
    if (notes.length) node.append(h('span', { class: 'bk-card-notes' }, notes));
    return node;
}

// A power the player owns that this round's deck left out: listed, hatched and inert, with the reason.
export function inertPower(power, battle) {
    const pc = (battle?.actors || []).find(actor => actor.kind === 'pc');
    const reason = inertReason(power, pc, battle?.frame);
    return h('div', {
        class: 'bk-power-inert',
        role: 'note',
        'aria-label': `${power.name}: ${reason}`,
        dataset: { bkGroup: 'powers', powerId: power.id },
    }, [
        icon('fa-wand-sparkles'),
        h('span', { class: 'bk-power-inert-name', 'data-i18n-ignore': 'true', text: power.name }),
        h('span', { class: 'bk-quiet', text: [reason, power.band ? bandLabel(power.band) : ''].filter(Boolean).join(' · ') }),
    ]);
}

export function cooldownList(pc, powers = []) {
    const entries = Object.entries(pc?.cooldowns || {}).filter(([, rounds]) => Number(rounds) > 0);
    if (!entries.length) return null;
    const byId = Object.fromEntries(powers.map(power => [power.id, power.name]));
    return h('ul', { class: 'bk-cooldowns', 'aria-label': 'Resting powers' }, entries.map(([id, rounds]) => h('li', {}, [
        icon('fa-hourglass-half'),
        h('span', { text: `${byId[id] || 'A power'}: ${cooldownLine(rounds)}` }),
    ])));
}
