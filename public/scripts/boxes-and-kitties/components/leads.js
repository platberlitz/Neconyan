import { button, h, icon } from '../ui.js';
import { HINT_ERRORS, HINT_ORDER, LEVELS, hintBlock, priceLabel } from '../shared/lead-labels.js';
import { hint as postHint, requestId } from '../api-play.js';

const text = (className, value) => h('span', { class: className, text: value, 'data-i18n-ignore': 'true' });

export function createLeads({ api, onRefetch, say = () => {}, onInspect } = {}) {
    const node = h('div', { class: 'bk-leads' });
    const opened = new Set();
    const seen = new Set();
    let view = null, clue = '', confirm = '', timer = 0, busy = '', notice = null;
    const stop = () => {
        confirm = '';
        clearTimeout(timer);
        document.removeEventListener('pointerdown', outside, true);
    };
    const cancel = () => { if (confirm) { stop(); render(); } };
    function outside(event) {
        if (!event.target?.closest?.('[data-bk-confirm]')) cancel();
    }

    async function buy(lead) {
        stop();
        busy = lead.id;
        notice = null;
        render();
        try {
            const out = await postHint(api, view.id, { seq: view.state.seq, requestId: requestId(), puzzleId: lead.id });
            if (out?.result?.text) say(`${LEVELS[out.result.level]}: ${out.result.text}`);
        } catch (error) {
            notice = { id: lead.id, text: HINT_ERRORS[error?.code] || 'That did not work. Try again.' };
            say(notice.text);
        }
        busy = '';
        render();
        await onRefetch?.();
    }

    // A free hint shows at once; one with a price waits for a second press.
    function ask(lead) {
        if (busy) return;
        if (lead.nextHint.free || confirm === lead.id) return void buy(lead);
        stop();
        confirm = lead.id;
        notice = null;
        timer = setTimeout(cancel, 6000);
        document.addEventListener('pointerdown', outside, true);
        render();
        node.querySelector('[data-bk-confirm]')?.focus();
    }

    function entry(lead) {
        const block = lead.solved ? '' : hintBlock(lead, view.state);
        const asking = confirm === lead.id;
        const hints = lead.hints.flatMap(step => step.texts.map((value, i) => h('li', {}, [h('strong', { text: LEVELS[HINT_ORDER[i]] }), text('', value)])));
        return h('details', {
            class: 'bk-lead',
            dataset: { bkLead: lead.id, bkSolved: String(lead.solved) },
            open: opened.has(lead.id),
            ontoggle: event => (event.currentTarget.open ? opened.add(lead.id) : opened.delete(lead.id)),
        }, [
            h('summary', { class: 'bk-lead-head' }, [
                text('bk-lead-title', lead.title),
                lead.solved ? h('span', { class: 'bk-lead-solved' }, [icon('fa-circle-check'), h('span', { text: 'Solved' })]) : null,
            ]),
            h('p', { class: 'bk-lead-goal' }, [text('', lead.goal)]),
            lead.done.length ? h('ul', { class: 'bk-lead-done' }, lead.done.map(step => h('li', {}, [icon('fa-check'), text('', step.text)]))) : null,
            hints.length ? h('ul', { class: 'bk-lead-hints' }, hints) : null,
            notice?.id === lead.id ? h('p', { class: 'bk-lead-notice', role: 'status', text: notice.text }) : null,
            lead.solved ? null : h('div', { class: 'bk-lead-ask' }, [
                h('p', { class: 'bk-lead-price', text: block || priceLabel(lead.nextHint) }),
                button(asking ? 'Press again to pay' : 'Ask for a hint', { className: 'bk-lead-ask-btn', iconName: 'fa-lightbulb', disabled: !!(block || busy), dataset: asking ? { bkConfirm: 'true' } : null, onclick: () => ask(lead) }),
            ]),
            clue === lead.id && onInspect ? button('Inspect clue', { className: 'bk-lead-clue', iconName: 'fa-link', onclick: () => onInspect(lead.id) }) : null,
        ]);
    }

    function render() {
        const list = view?.state?.adventure?.leads || [];
        for (const lead of list) {
            if (!seen.has(lead.id) && !lead.solved) opened.add(lead.id);
            seen.add(lead.id);
        }
        if (confirm && !list.some(lead => lead.id === confirm && lead.nextHint && !lead.solved)) stop();
        const active = node.contains(document.activeElement) ? document.activeElement : null;
        const at = active?.closest('[data-bk-lead]')?.dataset.bkLead;
        node.replaceChildren(...list.map(entry));
        if (at) node.querySelector(`[data-bk-lead="${CSS.escape(at)}"] ${active.matches('summary') ? 'summary' : 'button'}`)?.focus();
    }

    return {
        node,
        update(next, linked) {
            view = next || view;
            clue = linked || '';
            render();
        },
        open(id) {
            opened.add(id);
            render();
            const head = node.querySelector(`[data-bk-lead="${CSS.escape(id)}"] summary`);
            head?.scrollIntoView?.({ block: 'start' });
            head?.focus();
        },
        destroy() {
            stop();
            node.replaceChildren();
        },
    };
}
