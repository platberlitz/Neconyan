import { button, h, sectionTitle } from '../ui.js';
import { roleLabel, stanceLabel } from '../shared/labels.js';

// Section 14.11: up to three members fight beside the player, up to three wait at camp.
export const PARTY_ACTIVE_MAX = 3;

function memberLine(member) {
    const hpMax = Number(member.hpMax) || 0;
    const hp = Number.isFinite(member.hp) ? member.hp : hpMax;
    const parts = [roleLabel(member.role), `Health ${hp} of ${hpMax}`, `Loyalty ${Number(member.loyalty) || 0}`];
    const injuries = (member.injuries || []).length;
    if (injuries) parts.push(injuries === 1 ? '1 injury' : `${injuries} injuries`);
    return parts.join(' · ');
}

function powerLine(member) {
    return (member.powers || []).map(power => power.name).filter(Boolean).join(', ');
}

function memberRow(member, extra = null) {
    const powers = powerLine(member);
    return h('li', { class: 'bk-party-member', dataset: { memberId: member.id, bkGm: member.gm ? 'true' : 'false' } }, [
        h('strong', { text: member.name, 'data-i18n-ignore': 'true' }),
        h('span', { class: 'bk-quiet', text: memberLine(member) }),
        powers ? h('span', { class: 'bk-quiet bk-party-powers', text: `Powers: ${powers}` }) : null,
        extra,
    ]);
}

// The side panel: who fights beside you and who waits at camp.
export function partyPanel(party) {
    const active = party?.active || [];
    const reserve = party?.reserve || [];
    if (!active.length && !reserve.length) return null;
    return h('section', { class: 'bk-party', 'aria-label': 'Your party' }, [
        sectionTitle('Your party'),
        active.length
            ? h('ul', { class: 'bk-party-list', 'aria-label': 'Fighting beside you' }, active.map(member => memberRow(member, h('span', {
                class: 'bk-quiet',
                text: `Stance: ${stanceLabel(member.stance)}`,
            }))))
            : h('p', { class: 'bk-quiet', text: 'Nobody fights beside you right now.' }),
        reserve.length
            ? h('div', { class: 'bk-party-camp' }, [
                h('strong', { text: 'At camp' }),
                h('ul', { class: 'bk-party-list', 'aria-label': 'At camp' }, reserve.map(member => memberRow(member))),
            ])
            : null,
    ]);
}

// The act break picker: each member is either fighting or at camp.
export function partyPicker(party, { onParty }) {
    const members = [...(party?.active || []), ...(party?.reserve || [])];
    if (!members.length) return null;
    const start = (party.active || []).map(member => member.id);
    let fighting = [...start];
    const note = h('p', { class: 'bk-quiet bk-party-note', role: 'status' });
    const keep = button('Keep this party', { variant: 'primary', iconName: 'fa-user-check', className: 'bk-party-keep', disabled: true });
    const toggles = new Map();

    function refresh() {
        for (const [id, toggle] of toggles) {
            const on = fighting.includes(id);
            toggle.setAttribute('aria-pressed', String(on));
            toggle.querySelector('span').textContent = on ? 'Fighting' : 'At camp';
            toggle.disabled = !on && fighting.length >= PARTY_ACTIVE_MAX;
        }
        const same = fighting.length === start.length && fighting.every(id => start.includes(id));
        keep.disabled = same;
        note.textContent = `${fighting.length} of ${PARTY_ACTIVE_MAX} fighting.${fighting.length >= PARTY_ACTIVE_MAX ? ' Send someone to camp to bring another along.' : ''}`;
    }

    const rows = members.map(member => {
        const toggle = button('Fighting', {
            variant: 'menu',
            className: 'bk-party-toggle',
            'aria-label': `${member.name}: fighting or at camp`,
            onclick: () => {
                fighting = fighting.includes(member.id)
                    ? fighting.filter(id => id !== member.id)
                    : [...fighting, member.id];
                refresh();
            },
        });
        toggles.set(member.id, toggle);
        return memberRow(member, toggle);
    });

    keep.addEventListener('click', () => {
        keep.disabled = true;
        Promise.resolve(onParty([...fighting])).finally(refresh);
    });
    refresh();
    return h('div', { class: 'bk-party-picker' }, [
        h('p', { class: 'bk-quiet', text: 'Choose who fights beside you in the next act. The rest wait at camp.' }),
        h('ul', { class: 'bk-party-list', 'aria-label': 'Party' }, rows),
        note,
        h('div', { class: 'bk-party-actions' }, [keep]),
    ]);
}
