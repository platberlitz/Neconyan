import { h, icon } from '../ui.js';

const ICONS = {
    heart: 'fa-heart', shield: 'fa-shield-cat', eye: 'fa-eye', star: 'fa-star', flame: 'fa-fire', moon: 'fa-moon',
    leaf: 'fa-seedling', key: 'fa-key', bell: 'fa-bell', crown: 'fa-crown', drop: 'fa-droplet', paw: 'fa-paw',
};
const SEGMENTS = 5;

export const meterIcon = meter => icon(ICONS[meter?.icon] || 'fa-star');

/**
 * One meter: its icon and name, five segments that fill in halves, and a word
 * for the level, so that the track is never the only sign.
 * @param {{name: string, icon: string, fifths: number, level: string, value?: number}} meter
 * @param {number} [moved] how far it just moved, which rings the segment that changed
 */
export function meterTrack(meter, moved = 0) {
    const ringed = moved > 0 ? Math.ceil(meter.fifths) - 1 : moved < 0 ? Math.min(SEGMENTS - 1, Math.floor(meter.fifths)) : -1;
    return h('div', { class: 'bk-meter' }, [
        meterIcon(meter),
        h('span', { class: 'bk-meter-name', text: meter.name }),
        h('span', { class: 'bk-meter-track', 'aria-hidden': 'true' }, Array.from({ length: SEGMENTS }, (_, index) => {
            const part = meter.fifths - index;
            return h('i', { dataset: { bkFill: part >= 1 ? 'full' : part > 0 ? 'half' : 'none', bkMoved: String(index === ringed) } });
        })),
        h('span', { class: 'bk-meter-level', text: Number.isInteger(meter.value) ? `${meter.level} (${meter.value})` : meter.level }),
    ]);
}
