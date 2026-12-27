import { setImageSource } from '../../loaded-images.js';
import { fitBust } from '../components/actor.js';
import { mountMore } from '../components/kamige-more.js';
import { meterIcon, meterTrack } from '../components/meter-track.js';
import { resolveActorArt } from '../shared/actor-art.js';
import { button, h, icon } from '../ui.js';

const DRIFT = Object.freeze({
    warming: 'Warming',
    cooling: 'Cooling',
    holding: 'Holding',
    settled: 'Settled',
    churning: 'Churning',
    'falling-out': 'Falling out',
});
const SEEN_KEY = 'bk-bonds-seen';
/** As long as the chip's own animation. */
const CHIP_MS = 4200;
const simple = () => document.documentElement.classList.contains('neconyan-simple-mode');
const signed = amount => (amount > 0 ? `+${amount}` : `−${Math.abs(amount)}`);

/** The name people use: the one in quotes when there is one, as in Tobias 'Toby' Penhallow. */
const shortName = name => name.match(/['‘"“]([^'’"”]+)['’"”]\s/)?.[1] ?? name.split(' ')[0];

/** Why somebody's story cannot be followed yet (`brief`: only that it cannot), or null when it can, or when they have not been met. */
export function closedStory({ cast }, { npc, closed }, brief = false) {
    const names = [npc, ...closed ?? []].map(id => cast.find(entry => entry.id === id)?.name).filter(Boolean).map(shortName);
    if (!closed || names.length <= closed.length) return null;
    const [name, ...others] = names;
    if (brief) return `${name}'s own story is closed this time.`;
    return `${name}'s own story is closed this time. It opens in a later telling, once you've finished one of these stories: ${others.join(', ')}.`;
}

/**
 * The Bonds page of a kamige, with its tab, its switch in the desktop bar, and
 * what the story shows when a bond moves: a chip, the reason, a stage card.
 * @param {{element: HTMLElement, topbar: HTMLElement, folio: HTMLElement, host: HTMLElement, tabs: HTMLElement[],
 *   setTab: (id: string) => void, view: () => object, api: object, update: (view: object) => void,
 *   cue: (name: string) => void, say: (text: string) => void}} table
 */
export function mountBonds({ element, topbar, folio, host, tabs, setTab, view, api, update, cue, say }) {
    const kamige = () => view().state.kamige;
    const page = h('section', { class: 'bk-bonds', 'aria-label': 'Bonds' });
    const tab = h('button', {
        type: 'button', class: 'bk-tab', role: 'tab', 'aria-selected': 'false', dataset: { bkTab: 'bonds' }, onclick: () => setTab('bonds'),
    }, [icon('fa-heart'), h('span', { text: 'Bonds' }), h('i', { class: 'bk-room-dot', 'aria-hidden': 'true' })]);
    const switches = [['story', 'Story', 'fa-book-open'], ['bonds', 'Bonds', 'fa-heart']].map(([id, label, iconName]) =>
        button(label, { variant: 'menu', iconName, className: 'bk-bonds-switch-btn', dataset: { bkOpens: id }, onclick: () => setTab(id) }));
    const bar = h('div', { class: 'bk-bonds-switch', role: 'group', 'aria-label': 'Story or Bonds' }, switches);
    switches[1].append(h('i', { class: 'bk-room-dot', 'aria-hidden': 'true' }));
    const why = h('p', { class: 'bk-bond-why', hidden: true });
    const foot = h('div', { class: 'bk-pager-bar' });
    page.append(foot);
    folio.append(page);
    const more = mountMore(page, element, folio);
    topbar.insertBefore(bar, topbar.lastElementChild);
    tabs[0].parentNode.insertBefore(tab, tabs[1]);
    tabs.splice(1, 0, tab);
    host.insertBefore(why, host.querySelector('.bk-reader'));

    let chosen = null;
    let ring = null;
    let waiting = [];
    let card = null;
    let chip = null;
    let chipTimer = 0;
    let whyTurn = null;
    let drawn = null;
    let told = { turn: kamige().changes?.turn ?? null, count: kamige().changes?.list.length ?? 0 };

    const isOpen = () => element.dataset.bkTab === 'bonds';
    // Everybody met so far: `npcs` holds only the people in the open scene.
    const known = npc => [...view().state.cast, view().state.avatar].find(entry => entry?.id === npc)?.name;
    const nameOf = npc => known(npc) || 'Somebody';
    const firstName = npc => shortName(nameOf(npc));
    const meterOf = change => (change.npc ? kamige().bonds.find(bond => bond.npc === change.npc)?.meters : kamige().meters)
        ?.find(meter => meter.id === change.meter);

    function seen(mark) {
        let turns = {};
        try {
            turns = JSON.parse(localStorage.getItem(SEEN_KEY)) ?? {};
            if (mark !== undefined && turns[view().id] !== mark) {
                delete turns[view().id];
                turns[view().id] = mark;
                localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(Object.entries(turns).slice(-40))));
            }
        } catch { /* Without storage the dot simply comes back after a reload. */ }
        return turns[view().id] ?? null;
    }

    function portrait(npc, className) {
        const name = nameOf(npc);
        const art = resolveActorArt(view(), { id: npc, npcId: npc, name });
        const holder = h('span', { class: `bk-bond-face ${className}`, 'aria-hidden': 'true' });
        if (!art?.url) {
            holder.append(h('span', { class: 'bk-bond-monogram', text: known(npc) ? art?.monogram || name.slice(0, 1) : '?' }));
            return holder;
        }
        const img = h('img', { alt: '', decoding: 'async' });
        holder.append(img);
        setImageSource(img, art.url);
        fitBust(img, holder, art.url, art.focal);
        return holder;
    }

    const movedBy = (npc, meter) => (ring?.list ?? []).filter(change => change.npc === npc && change.meter === meter)
        .reduce((sum, change) => sum + change.amount, 0);
    const tracks = (npc, meters) => meters.map(meter => meterTrack(meter, movedBy(npc, meter.id)));
    const fact = (label, content) => h('div', { class: 'bk-bond-fact' }, [h('dt', { text: label }), h('dd', {}, content)]);
    const words = list => (list.length
        ? list.map(word => h('span', { class: 'bk-bond-tag', text: word }))
        : [h('span', { class: 'bk-quiet', text: 'Still a mystery' })]);

    function momentText({ title, answer, heart }) {
        if (heart) return `'${heart}', during '${title}'`;
        return answer ? `In '${title}' you chose: ${answer}` : `In '${title}'`;
    }

    function followed({ npc, title }) {
        if (title) return `You are following '${title}'.`;
        return npc ? `You are following ${firstName(npc)}'s story.` : 'You are following your own story.';
    }

    function bondCard(bond) {
        const shut = closedStory(view().state, bond);
        const drift = [DRIFT[bond.drift], bond.complicated ? 'Complicated' : '', bond.condition].filter(Boolean).join(' · ');
        return h('article', { class: 'bk-bond-card', dataset: { bkChosen: String(bond.npc === chosen) }, 'aria-label': nameOf(bond.npc) }, [
            h('div', { class: 'bk-bond-head' }, [
                portrait(bond.npc, 'bk-bond-portrait'),
                h('div', { class: 'bk-bond-who' }, [
                    h('div', { class: 'bk-heading bk-bond-name', role: 'heading', 'aria-level': '3', text: nameOf(bond.npc) }),
                    bond.routeType ? h('p', { class: 'bk-quiet', text: bond.routeType }) : null,
                    bond.stage ? h('p', { class: 'bk-bond-stage', text: bond.stage.label }) : null,
                    bond.stage ? h('p', { class: 'bk-bond-drift', text: drift }) : null,
                ].filter(Boolean)),
            ]),
            shut ? h('p', { class: 'bk-quiet bk-bond-closed', text: shut }) : null,
            h('div', { class: 'bk-bond-meters' }, tracks(bond.npc, bond.meters)),
            h('dl', { class: 'bk-bond-facts' }, [
                fact('Likes', words(bond.likes)),
                fact('Dislikes', words(bond.dislikes)),
                bond.last ? fact('Last moment', [h('span', { text: momentText(bond.last) })]) : null,
                bond.clue ? fact('What might move them', [h('span', { text: bond.clue })]) : null,
            ].filter(Boolean)),
        ].filter(Boolean));
    }

    function exactSwitch() {
        const box = h('input', { type: 'checkbox', class: 'bk-accept-box', dataset: { bkHold: 'exact' }, checked: view().state.table?.exactMeters === true });
        box.addEventListener('change', async () => {
            try {
                update((await api.putTable(view().id, { seq: view().state.seq, exactMeters: box.checked })).view);
            } catch {
                box.checked = !box.checked;
                say('That setting could not be saved. Try again.');
            }
        });
        return h('label', { class: 'bk-bonds-exact' }, [box, h('span', { text: 'Show exact numbers' })]);
    }

    function draw() {
        const { bonds, meters, route } = kamige();
        if (!bonds.some(bond => bond.npc === chosen)) chosen = bonds[0]?.npc ?? null;
        const held = page.contains(document.activeElement) ? document.activeElement.dataset.bkHold : null;
        const people = h('div', { class: 'bk-bond-people', role: 'group', 'aria-label': 'Choose a person' }, bonds.map(({ npc }) => h('button', {
            type: 'button', class: 'bk-bond-pick', 'aria-pressed': String(npc === chosen), dataset: { bkHold: npc }, onclick: () => { chosen = npc; draw(); },
        }, [portrait(npc, 'bk-bond-mini'), h('span', { text: firstName(npc) })])));
        page.replaceChildren(...[
            route ? h('p', { class: 'bk-bonds-route', text: followed(route) }) : null,
            meters.length ? h('div', { class: 'bk-bonds-band', role: 'group', 'aria-label': 'Story meters' }, tracks(null, meters)) : null,
            bonds.length > 1 ? people : null,
            h('div', { class: 'bk-bond-cards' }, bonds.map(bondCard)),
            simple() || (!bonds.length && !meters.length) ? null : exactSwitch(),
            foot,
        ].filter(Boolean));
        if (held) [...page.querySelectorAll('[data-bk-hold]')].find(node => node.dataset.bkHold === held)?.focus({ preventScroll: true });
    }

    /** All the page shows. A view that changes none of it leaves the page alone, so a press on it still counts. */
    function shown() {
        const { bonds, meters, route } = kamige();
        const people = bonds.map(({ npc }) => [nameOf(npc), resolveActorArt(view(), { id: npc, npcId: npc, name: nameOf(npc) })?.url]);
        return JSON.stringify([bonds, meters, route, ring, people, view().state.table?.exactMeters, simple()]);
    }

    /** The tab was opened or left, or a new view came. */
    function sync() {
        const changes = kamige().changes;
        const open = isOpen();
        if (!open) ring = null;
        else if (changes && seen() !== changes.turn) ring = changes;
        const fresh = !open && Boolean(changes) && seen() !== changes.turn;
        if (open && changes) seen(changes.turn);
        for (const node of [tab, switches[1]]) {
            node.dataset.bkUnread = String(fresh);
            node.setAttribute('aria-label', fresh ? 'Bonds, something has changed' : 'Bonds');
        }
        switches.forEach(node => {
            const chosen = (node.dataset.bkOpens === 'bonds') === open;
            node.setAttribute('aria-pressed', String(chosen));
            // Shell Styles repaint all but primary buttons.
            node.classList.toggle('menu_button_primary', chosen);
        });
        const now = open ? shown() : '';
        if (now === drawn) return;
        drawn = now;
        if (open) draw();
        else page.replaceChildren();
    }

    function reasons(list) {
        return list.filter(change => !change.to).map(change => {
            const text = change.like ? `Liked: ${change.like}.`
                : change.dislike ? `Disliked: ${change.dislike}.`
                    : `${meterOf(change)?.name ?? 'Meter'} ${signed(change.amount)}.`;
            return { npc: change.npc, text, first: !change.meter };
        }).sort((a, b) => Number(b.first) - Number(a.first));
    }

    function tell(list) {
        const lines = reasons(list);
        const moves = list.filter(change => change.meter && meterOf(change));
        chip?.remove();
        if (moves.length) {
            chip = h('div', { class: 'bk-bond-chip', 'aria-hidden': 'true' }, moves.map(change =>
                h('span', {}, [meterIcon(meterOf(change)), h('span', { text: `${meterOf(change).name} ${signed(change.amount)}` })])));
            host.append(chip);
            clearTimeout(chipTimer);
            chipTimer = setTimeout(() => chip.remove(), CHIP_MS);
        }
        if (!lines.length) return;
        const groups = [...new Set(lines.map(line => line.npc))].map(npc =>
            [npc ? `${firstName(npc)}:` : '', ...lines.filter(line => line.npc === npc).map(line => line.text)].filter(Boolean).join(' '));
        why.textContent = groups.join(' ');
        why.hidden = false;
        whyTurn = view().state.turn;
        say(why.textContent);
    }

    function nextCard() {
        const change = waiting.shift();
        if (!change) return;
        const close = () => {
            card?.remove();
            card = null;
            if (waiting.length) nextCard();
            else element.querySelector('.bk-plaque:not([disabled])')?.focus({ preventScroll: true });
        };
        const go = button('Continue', { variant: 'primary', onclick: close });
        const heading = `${change.from.label}, now ${change.to.label}`;
        card = h('div', {
            class: 'bk-stagecard',
            role: 'dialog',
            'aria-labelledby': 'bk-stagecard-title',
            onkeydown: event => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                close();
            },
        }, [
            h('div', { class: 'bk-stagecard-body' }, [
                portrait(change.npc, 'bk-bond-portrait'),
                h('div', {}, [
                    h('p', { class: 'bk-quiet', text: nameOf(change.npc) }),
                    h('h2', { class: 'bk-heading', id: 'bk-stagecard-title', text: heading }),
                    change.scene ? h('p', { class: 'bk-quiet', text: change.scene }) : null,
                ].filter(Boolean)),
            ]),
            go,
        ]);
        element.append(card);
        element.style.setProperty('--bk-card', `${card.offsetHeight}px`);
        cue('bond');
        say(`${nameOf(change.npc)}. ${heading}.`);
        go.focus({ preventScroll: true });
    }

    sync();

    return {
        sync,
        /** Tells nothing while a turn is on its way. */
        refresh(busy) {
            sync();
            if (busy) return;
            const { changes } = kamige();
            const list = changes?.list ?? [];
            const fresh = !changes ? [] : changes.turn === told.turn ? list.slice(told.count) : list;
            told = { turn: changes?.turn ?? null, count: list.length };
            if (whyTurn !== null && view().state.turn > whyTurn) {
                why.hidden = true;
                whyTurn = null;
            }
            if (!fresh.length) return;
            tell(fresh);
            waiting.push(...fresh.filter(change => change.to));
            if (!card) nextCard();
        },
        destroy() {
            more.destroy();
            clearTimeout(chipTimer);
            chip?.remove();
            card?.remove();
            waiting = [];
        },
    };
}
