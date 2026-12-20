// Special-moment pictures: when the table draws a moment (a hug, a farewell),
// the picture fills the stage in place of the separate sprites. The sprites
// come back as soon as the player goes back to the scene, the next turn
// starts, a fight begins or the picture cannot load.

import { button, h } from '../ui.js';

const seenKey = campaignId => `bk-moment-seen:${campaignId}`;

function readSeen(campaignId) {
    try { return localStorage.getItem(seenKey(campaignId)) || ''; } catch { return ''; }
}

function writeSeen(campaignId, key) {
    try { localStorage.setItem(seenKey(campaignId), key); } catch { /* private mode: it just shows again */ }
}

export function createMomentStage({ stage, campaignId, announce = () => {} }) {
    let shown = '';
    let figure = null;
    let seen = readSeen(campaignId);

    function restore() {
        figure?.remove();
        figure = null;
        shown = '';
        delete stage.dataset.bkMoment;
    }

    function back() {
        writeSeen(campaignId, shown);
        seen = shown;
        restore();
        announce('Back to the scene.');
    }

    function show(moment) {
        restore();
        shown = moment.key;
        const art = h('img', { class: 'bk-moment-art', alt: moment.caption, decoding: 'async' });
        const close = button('Back to the scene', { variant: 'primary', iconName: 'fa-arrow-left', className: 'bk-moment-back', onclick: back });
        figure = h('figure', { class: 'bk-moment', dataset: { bkMomentKind: moment.kind }, hidden: true }, [
            art,
            h('figcaption', { class: 'bk-moment-caption' }, [h('span', { class: 'bk-moment-title', text: moment.caption }), close]),
        ]);
        stage.append(figure);
        const key = moment.key;
        // Sprites stay until the picture has really arrived.
        art.addEventListener('load', () => {
            if (shown !== key || !figure) return;
            figure.hidden = false;
            stage.dataset.bkMoment = 'on';
            announce(`${moment.caption}: a picture of this moment.`);
        }, { once: true });
        art.addEventListener('error', () => { if (shown === key) restore(); }, { once: true });
        art.src = moment.url;
    }

    return {
        update(view) {
            const moment = view?.moment;
            const live = moment?.status === 'ready' && moment.url && moment.key !== seen
                && view.state?.mode !== 'battle' && view.state?.status === 'active';
            if (!live) {
                if (shown) restore();
                return;
            }
            if (moment.key !== shown) show(moment);
        },
        destroy: restore,
    };
}
