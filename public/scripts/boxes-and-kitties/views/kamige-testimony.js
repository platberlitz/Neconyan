import { button, h, icon, sectionTitle } from '../ui.js';
import { present as postPresent, hint as postHint, requestId } from '../api-play.js';
import { presentPicker } from '../components/present-picker.js';
import { HINT_ERRORS, HINT_ORDER, LEVELS, hintBlock, priceLabel } from '../shared/lead-labels.js';

/** What just happened, in words. The server has already decided it. */
const OUTCOMES = Object.freeze({
    contradiction: 'That does not fit what they said. Their account breaks.',
    'no-match': 'That proves nothing against this statement. You lose one patience.',
    paused: 'Your patience ran out, and it costs you 1 Resolve. You can open the hearing again.',
    failed: 'That was your last try.',
    right: 'Yes. That is the answer.',
    wrong: 'That does not answer it. You lose one try.',
});

const VERDICTS = Object.freeze({
    'testimony:solved': 'Their account is broken',
    'testimony:forced': 'They told you in the end',
    'testimony:failed': 'The hearing is lost',
    'deduction:solved': 'You worked it out',
    'deduction:failed': 'You did not work it out',
});

const words = (className, text) => h('p', { class: className, text, 'data-i18n-ignore': 'true' });

function pips(label, now, max) {
    return h('span', { class: 'bk-hearing-pips', role: 'img', 'aria-label': `${label}: ${now} of ${max}` }, [
        h('span', { class: 'bk-hearing-pips-label', text: label }),
        ...Array.from({ length: max }, (_, index) => h('span', { class: 'bk-hearing-pip', dataset: { bkSpent: String(index >= now) } })),
    ]);
}

/** Everything the player could show, in the same order each time, so the list gives nothing away. */
function evidenceGroups(state, people) {
    const items = [...(state.sheet?.inventory || []), ...(state.adventure?.pockets || [])].filter(item => item.key);
    return [
        { label: 'Items', icon: 'fa-box-open', entries: items.map(item => ({ kind: 'item', id: item.key, name: item.name })) },
        { label: 'Journal', icon: 'fa-book-open', entries: (state.revealedFacts || []).map(fact => ({ kind: 'fact', id: fact.id, name: fact.text })) },
        { label: 'People', icon: 'fa-users', entries: (people || []).map(person => ({ kind: 'npc', id: person.id, name: person.name })) },
    ];
}

/**
 * A hearing or a question on the Choices page. It keeps its own place (the
 * statement in view, the open picker), because a wrong Present changes no card
 * and so does not redraw the page.
 * @param {object} table
 * @param {() => object} table.view the newest view
 * @param {(run: () => Promise<any>) => Promise<any>} table.intent runs one request while the table is busy
 * @param {(view: object) => void} table.update
 */
export function createHearing({ api, view, intent, update, cue, say }) {
    const node = h('section', { class: 'bk-hearing' });
    let presses = new Map();
    let at = '';
    let picking = false;
    let busy = false;
    let notice = '';
    let noticeTurn = null;
    let flourish = false;
    let subject = '';
    let drawn = '';

    const parts = () => view().state.kamige || {};
    const open = () => parts().testimony?.open === true;

    function send(run, after) {
        busy = true;
        notice = '';
        flourish = false;
        return intent(async () => {
            const { state } = view();
            try {
                return await run({ seq: state.seq, requestId: requestId() });
            } catch (error) {
                notice = HINT_ERRORS[error?.code] || error?.message || 'That did not go through. Try again.';
                throw error;
            }
        }).then(answer => {
            busy = false;
            if (answer) after(answer);
            noticeTurn = view().state.turn;
            refresh(true);
        });
    }

    function present(evidence) {
        const statement = open() ? { statement: at } : {};
        return send(body => postPresent(api, view().id, { ...body, ...statement, evidence }), ({ result, state }) => {
            picking = false;
            notice = OUTCOMES[result.result] || '';
            flourish = result.result === 'contradiction' || result.result === 'right';
            cue(flourish ? 'contradiction' : 'item-refuse');
            say([notice, result.text].filter(Boolean).join(' '));
            update({ ...view(), state });
        }).then(() => {
            // The picker is taller than the hearing, so its page may be left scrolled past the outcome.
            const page = node.closest('.bk-page');
            if (page) page.scrollTop = 0;
            (node.querySelector('.bk-hearing-present:not([disabled])') || node.querySelector('.bk-hearing-number[aria-current]'))?.focus({ preventScroll: true });
        });
    }

    function hintBox(hints) {
        if (!hints) return null;
        const block = hints.next ? hintBlock({ nextHint: hints.next, hints: [{ texts: hints.texts }] }, view().state) : '';
        const priced = hints.next?.costs?.length > 0;
        let asked = false;
        const label = text => { ask.querySelector('span').textContent = text; };
        const ask = hints.next ? button('Ask for a hint', {
            iconName: 'fa-lightbulb',
            className: 'bk-hearing-hint',
            disabled: Boolean(block || busy),
            // A hint with a price waits for a second press.
            onclick: () => {
                if (priced && !asked) {
                    asked = true;
                    return label('Press again to pay');
                }
                asked = false;
                return void send(body => postHint(api, view().id, { ...body, puzzleId: hints.id }), ({ result, state }) => {
                    say(`${LEVELS[result.level]}: ${result.text}`);
                    update({ ...view(), state });
                });
            },
            onblur: () => {
                if (!asked) return;
                asked = false;
                label('Ask for a hint');
            },
        }) : null;
        return h('div', { class: 'bk-hearing-hints' }, [
            hints.texts.length ? h('ul', {}, hints.texts.map((text, index) => h('li', {}, [
                h('strong', { text: LEVELS[HINT_ORDER[index]] }), h('span', { text, 'data-i18n-ignore': 'true' }),
            ]))) : null,
            ask,
            hints.next ? h('span', { class: 'bk-hearing-price', text: block || priceLabel(hints.next) }) : null,
        ].filter(Boolean));
    }

    const picker = (title, confirmLabel, people) => presentPicker({
        title,
        confirmLabel,
        groups: evidenceGroups(view().state, people),
        onPresent: present,
        onClose: () => {
            picking = false;
            refresh(true);
            node.querySelector('.bk-hearing-present')?.focus();
        },
    });

    const showButton = (label, done = false) => button(label, {
        variant: 'primary',
        iconName: 'fa-scale-balanced',
        className: 'bk-hearing-present',
        disabled: busy || done,
        onclick: () => {
            picking = true;
            notice = '';
            flourish = false;
            refresh(true);
            node.querySelector('.bk-present-option')?.focus();
        },
    });

    function hearing({ title, warning, patience, statements, said, hints }) {
        const current = statements.find(entry => entry.id === at) || statements[0];
        at = current.id;
        const press = presses.get(at);
        const answer = said?.statement === at && said.text ? said.text : '';
        const reply = answer && said.how === 'press' ? answer : current.pressed;
        const reveal = answer && said.how === 'contradiction' ? answer : current.broken;
        return [
            h('div', { class: 'bk-hearing-head' }, [sectionTitle(title), pips('Patience', patience.now, patience.max)]),
            warning ? h('p', { class: 'bk-hearing-warning', text: warning }) : null,
            h('div', { class: 'bk-hearing-numbers', role: 'group', 'aria-label': 'Statements' }, statements.map(entry => h('button', {
                type: 'button',
                class: 'bk-hearing-number',
                'aria-label': entry.broken
                    ? `Statement ${entry.number}, broken`
                    : entry.marked ? `Statement ${entry.number}, weak point` : (entry.pressed ? `Statement ${entry.number}, pressed` : `Statement ${entry.number}`),
                'aria-current': entry.id === at ? 'true' : null,
                dataset: { bkStatement: entry.id, bkBroken: String(Boolean(entry.broken)), bkMarked: String(Boolean(entry.marked && !entry.broken)) },
                onclick: () => {
                    at = entry.id;
                    picking = false;
                    notice = '';
                    flourish = false;
                    refresh(true);
                    node.querySelector('.bk-hearing-number[aria-current]')?.focus();
                },
            }, [h('span', { text: String(entry.number) }), entry.broken ? icon('fa-check') : null].filter(Boolean)))),
            notice ? h('p', { class: 'bk-hearing-notice', text: notice }) : null,
            h('blockquote', { class: 'bk-hearing-statement', dataset: { bkBroken: String(Boolean(current.broken)) } }, [
                words('bk-hearing-text', current.text),
                current.marked && !current.broken ? h('p', { class: 'bk-hearing-marked', text: 'Weak point. Something you hold does not fit this.' }) : null,
                reveal ? h('p', { class: 'bk-hearing-broken', text: 'Broken' }) : null,
                reveal ? words('bk-hearing-more', reveal) : null,
                reply ? words('bk-hearing-more', reply) : null,
                answer && said.how === 'no-match' ? words('bk-hearing-more', answer) : null,
            ].filter(Boolean)),
            ...(picking ? [picker(`Show something against statement ${current.number}`, 'Present')] : [
                h('div', { class: 'bk-hearing-actions' }, [
                    button('Press', { iconName: 'fa-comment', className: 'bk-hearing-press', disabled: busy || !press || press.disabled, onclick: () => press.click() }),
                    showButton('Present', Boolean(current.broken)),
                ]),
                hintBox(hints),
            ]),
        ];
    }

    function question({ question: asked, left, max, people, hints }) {
        return [
            h('div', { class: 'bk-hearing-head' }, [sectionTitle(asked), pips('Tries', left, max)]),
            notice ? h('p', { class: 'bk-hearing-notice', text: notice }) : null,
            ...(picking ? [picker(asked, 'Give this answer', people)] : [h('div', { class: 'bk-hearing-actions' }, [showButton('Answer')]), hintBox(hints)]),
        ];
    }

    function verdict({ kind, title, reason, text }) {
        return [
            h('div', { class: 'bk-hearing-head' }, [sectionTitle(VERDICTS[`${kind}:${reason}`] || title)]),
            h('p', { class: 'bk-hearing-about', text: title, 'data-i18n-ignore': 'true' }),
            text ? words('bk-hearing-more', text) : null,
        ];
    }

    /** Draws again when what the server says of the hearing has changed, or when asked to. */
    function refresh(force = false) {
        const { testimony, deduction, verdict: over } = parts();
        const now = JSON.stringify([testimony, deduction, over]);
        if (!force && now === drawn) return;
        // An outcome is news for its own turn only, never for the scene after it.
        if (notice && noticeTurn !== null && noticeTurn !== view().state.turn) {
            notice = '';
            flourish = false;
        }
        const about = open() ? testimony.title : deduction?.question || '';
        if (about !== subject) {
            // The last word on one hearing does not stand over the next.
            if (about) {
                notice = '';
                flourish = false;
            }
            subject = about;
            at = '';
            picking = false;
        }
        drawn = now;
        node.dataset.bkFlourish = String(flourish);
        const asked = view().state.phase === 'awaiting-choice';
        const content = open() ? hearing(testimony) : asked && deduction ? question(deduction) : over ? verdict(over)
            : [
                notice ? h('p', { class: 'bk-hearing-notice', text: notice }) : null,
                testimony?.warning ? h('p', { class: 'bk-hearing-warning', text: testimony.warning }) : null,
            ];
        node.replaceChildren(...content.filter(Boolean));
    }

    return {
        /** The hearing's part of the page, or null when the scene has none to show. */
        draw({ primary, nodes }) {
            presses = new Map(primary.flatMap((choice, index) => {
                const card = nodes[index];
                return choice.kind === 'press' ? [[choice.press, card.matches('.bk-plaque') ? card : card.querySelector('.bk-plaque')]] : [];
            }));
            refresh(true);
            return node.firstChild ? node : null;
        },
        /** True while the hearing or a question heads the page by itself. */
        leads: () => open() || Boolean(parts().deduction),
        refresh: () => refresh(),
    };
}
