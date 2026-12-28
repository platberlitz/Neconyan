import { append, button, h, icon } from '../ui.js';
import { beatsForLines } from '../shared/beats.js';
import { renderBubble } from '../components/bubble.js';
import { plaque } from '../components/plaque.js';
import { chipName, endedLine, patienceLabel, talkVerb } from '../shared/talk-labels.js';

const ITEM_KINDS = new Set(['show', 'give']);
const tag = (text, tone) => h('span', { class: 'bk-talk-tag', dataset: tone ? { bkTone: tone } : undefined, text });
const talkTo = (name, chip) => [
    icon('fa-comments'),
    h('span', { class: 'bk-talk-verb', text: talkVerb(chip) }),
    h('strong', { class: 'bk-talk-who', 'data-i18n-ignore': 'true', text: name }),
    chip?.talk?.new ? tag('New', 'new') : null,
];

// A talk at the table: a picked line shows at once, its reply pending.
export function createTalk(ctx) {
    const bubbleBeats = new WeakMap();
    let pending = null;
    let said = '';
    let held = null;
    let lost = null;
    let focusKey = '';
    let suppressNextReplyAnnounce = false;
    let setKey = '';
    let waited;
    const closeKey = last => last?.npc + last?.lines?.length;
    const view = () => ctx.getView();
    const live = () => view().state.adventure?.talk || null;
    const writing = () => view().state.adventure?.writing;

    function row(talks, locked, choose) {
        const chips = talks.map(chip => {
            const node = h('button', {
                type: 'button',
                class: 'bk-talk-chip',
                dataset: { choiceId: chip.id },
                disabled: locked,
                onclick: () => {
                    for (const other of chips) other.disabled = true;
                    node.dataset.bkState = 'chosen';
                    choose(chip);
                },
            }, talkTo(chipName(chip), chip));
            return node;
        });
        return h('div', { class: 'bk-talk-row', role: 'group', 'aria-label': 'Talk' }, chips);
    }

    const pips = (left, max, gone) => h('span', { class: 'bk-talk-patience' }, [
        h('span', { class: 'bk-talk-label', text: 'Patience' }),
        h('span', { class: 'bk-talk-pips', role: 'img', 'aria-label': patienceLabel(left, max) }, Array.from({ length: Math.max(max, left) }, (_, i) => h('span', {
            dataset: { bkOn: String(i < left), ...(gone && i >= gone.from && i < gone.to ? { bkLost: 'true' } : {}) },
        }))),
    ]);
    const head = (name, patience) => h('div', { class: 'bk-talk-head' }, [...talkTo(name), patience]);

    function log(npc, { kind, label, spoken, reply }, { waitIntent = false } = {}) {
        const item = ITEM_KINDS.has(kind);
        const raw = spoken || label || '';
        const box = h('div', { class: 'bk-talk-log', 'data-i18n-ignore': 'true' }, [
            item && raw ? h('p', { class: 'bk-talk-act' }, [icon('fa-box-open'), h('span', { text: raw })]) : null,
            !item && waitIntent && raw ? h('p', { class: 'bk-talk-act' }, [icon('fa-comment-dots'), h('span', { text: raw })]) : null,
            ...beatsForLines(reply ? [{ tag: 'say', speaker: npc, text: reply }] : [], '', view(), { spoken: (item || waitIntent) ? '' : raw })
                .map(beat => {
                    const bubble = renderBubble(beat, { kittyless: ctx.kittyless, compact: true });
                    bubbleBeats.set(bubble, beat);
                    return bubble;
                }),
        ]);
        // A reply mixes words and their own quotes, so it reads as written.
        const quote = box.querySelector('.bk-say');
        if (quote) quote.textContent = reply;
        return box;
    }

    // A checked line is an ordinary plaque with its odds; the others say no number.
    function line(choice, state) {
        const onclick = () => send({ choiceId: choice.id }, { kind: choice.kind, label: choice.text, chosen: choice.id });
        const node = Number.isInteger(choice.target) ? plaque(choice, { state, onChoose: onclick }) : h('button', {
            type: 'button',
            class: 'bk-plaque',
            dataset: { bkState: state, bkKind: choice.kind, choiceId: choice.id },
            disabled: state !== 'rest',
            onclick,
        }, [h('span', { class: 'bk-seal' }, [icon('fa-comment')]), h('span', { class: 'bk-plaque-text', text: choice.text }), h('span', { class: 'bk-plaque-meta' })]);
        node.classList.add('bk-talk-line');
        node.querySelector('.bk-plaque-text').setAttribute('data-i18n-ignore', 'true');
        append(node.querySelector('.bk-plaque-meta'), [choice.kind === 'banter' && tag('Banter'), choice.line?.new && tag('New', 'new')]);
        return node;
    }

    async function send(body, words) {
        const state = view().state;
        if (pending || state.phase !== 'awaiting-choice') return null;
        const prevSaid = said;
        said = words.label;
        pending = words;
        ctx.cue('choose');
        ctx.refresh();
        const result = await ctx.send({ seq: state.seq, ...body });
        if (result?.ruling?.check) await ctx.roll(result.ruling);
        pending = null;
        if (!result?.state) {
            said = prevSaid;
            suppressNextReplyAnnounce = true;
        } else if (words.kind === 'typed') {
            // Emptied before the redraw below, which may be the last one.
            ctx.composer?.()?.sent(body.say ? { speech: body.say } : null);
        }
        const told = result?.dialogue;
        if (result?.state) ctx.apply(result.state);
        const last = view().state.adventure?.lastTalk;
        const late = told?.writing && told.ended;
        const landed = late && !writing() && last?.lines?.at(-1)?.reply;
        if (late && !landed) waited = closeKey(last);
        ctx.refresh();
        const name = (live() || last)?.name || '';
        if (told) ctx.say([told.reply?.text || landed, told.ended && endedLine(told.ended, name)].filter(Boolean).join(' '));
        return result;
    }

    const show = npc => ctx.showItem(npc, item => {
        said = item;
        pending = { kind: 'show', label: item };
        ctx.refresh();
        return out => {
            pending = null;
            if (out?.state) ctx.apply(out.state);
            ctx.refresh();
        };
    });

    function ended(last) {
        focusKey = '';
        ctx.focus(null);
        if (!last?.npc) return null;
        const name = last.name || last.npc;
        const entry = last.lines?.at(-1);
        const gone = last.reason === 'patience' && held?.npc === last.npc ? held : null;
        const reply = !writing() && entry?.reply;
        const writeOn = Boolean(view().state?.table?.writeForPlayer || (view().state?.table?.personaMode && view().state.table.personaMode !== 'off'));
        const isVerbatim = Boolean(/"[^"]{2,}"|\u201c[^\u201d]{2,}\u201d/.test(entry?.spoken || entry?.label || entry?.typed || ''));
        const waitIntent = Boolean(entry && writeOn && !isVerbatim && entry.kind !== 'leave' && !ITEM_KINDS.has(entry.kind) && !entry.spoken);
        if (!reply) waited = closeKey(last);
        else if (waited === closeKey(last)) waited = ctx.say(reply);
        return h('div', { class: 'bk-talk', dataset: { bkEnded: last.reason || 'left' } }, [
            head(name, gone && pips(0, gone.max, { from: 0, to: Math.max(1, gone.patience) })),
            entry && log(last.npc, { ...entry, spoken: entry.spoken || '', label: entry.label || entry.typed || said, reply }, { waitIntent }),
            h('p', { class: 'bk-talk-end', role: 'status', text: endedLine(last.reason, name) }),
        ]);
    }

    function render(freeFocused = false) {
        const state = view().state;
        const talk = live();
        if (state.mode !== 'dialogue' || !talk) return ended(state.adventure?.lastTalk);
        if (held?.npc === talk.npc && talk.patience < held.patience) lost = { from: talk.patience, to: held.patience, exchange: talk.exchange };
        held = { npc: talk.npc, patience: talk.patience, max: talk.max };
        const name = talk.name || talk.npc;
        const last = pending || talk.lines?.at(-1);
        const offered = state.choices?.offered || [];
        const leave = offered.find(choice => choice.kind === 'leave');
        const locked = Boolean(pending);
        const wait = pending || writing();
        const reply = wait ? '' : last?.reply || '';
        const writeOn = Boolean(state.table?.writeForPlayer || (state.table?.personaMode && state.table.personaMode !== 'off'));
        const isVerbatim = Boolean(pending?.verbatim || /"[^"]{2,}"|\u201c[^\u201d]{2,}\u201d/.test(last?.spoken || last?.label || last?.typed || ''));
        const waitIntent = Boolean(last && writeOn && !isVerbatim && last?.kind !== 'leave' && !ITEM_KINDS.has(last?.kind) && !last?.spoken);
        const replyExpr = wait ? '' : (talk.reply?.expression || last?.expression || '');
        const nextFocusKey = `${talk.npc}|${reply}|${replyExpr}`;
        if (focusKey !== nextFocusKey) {
            if (reply && focusKey && !pending && !suppressNextReplyAnnounce) ctx.say(reply);
            if (!pending) suppressNextReplyAnnounce = false;
            focusKey = nextFocusKey;
            ctx.focus(beatsForLines([{ tag: 'say', speaker: talk.npc, ...(replyExpr ? { expression: replyExpr } : {}), text: reply || name }], '', view())[0] || null);
        }
        const node = h('div', { class: 'bk-talk', dataset: { bkPending: String(locked) } }, [
            head(name, pips(talk.patience, talk.max, lost?.exchange === talk.exchange && lost)),
            last && log(talk.npc, { ...last, spoken: last.spoken || '', label: last.label || last.typed || said, reply }, { waitIntent }),
            wait && h('p', { class: 'bk-talk-wait', role: 'status' }, [
                h('strong', { 'data-i18n-ignore': 'true', text: name }),
                h('span', { text: 'Thinking' }),
                h('span', { class: 'bk-talk-dots', 'aria-hidden': 'true' }, [h('i'), h('i'), h('i')]),
            ]),
            h('div', { class: 'bk-plaques bk-talk-lines', role: 'group', 'aria-label': 'Lines' }, offered
                .filter(choice => choice.kind !== 'leave')
                .slice(0, 4)
                .map(choice => line(choice, pending?.chosen === choice.id ? 'chosen' : locked ? 'locked' : 'rest'))),
            h('div', { class: 'bk-talk-actions' }, [
                button('Show an item', { className: 'bk-talk-show', iconName: 'fa-box-open', disabled: locked || !(state.sheet?.inventory?.length || state.adventure?.pockets?.length), onclick: () => show(talk.npc) }),
                button('Leave', { className: 'bk-talk-leave', iconName: 'fa-door-open', disabled: locked || !leave, onclick: () => send({ choiceId: leave.id }, { kind: 'leave', label: leave.text, chosen: leave.id }) }),
            ]),
            h('div', { class: 'bk-reroll-row bk-talk-own' }, ctx.controls(locked).filter(Boolean)),
        ]);
        const fresh = !locked && String(state.seq) !== setKey;
        if (fresh) setKey = String(state.seq);
        if (freeFocused || fresh) {
            queueMicrotask(() => {
                if (freeFocused) node.querySelector('#bk-free-action-input')?.focus({ preventScroll: true });
                else if (document.activeElement === document.body) node.querySelector('.bk-talk-line:not([disabled])')?.focus({ preventScroll: true });
            });
        }
        return node;
    }

    async function typed(text) {
        const cleaned = String(text ?? '').trim();
        if (!cleaned) return false;
        const composer = ctx.composer?.();
        const taken = typeof composer?.takeSpeech === 'function' ? composer.takeSpeech() : { ok: true, spoken: null };
        if (!taken.ok) {
            ctx.say(taken.reason);
            return false;
        }
        const body = { freeAction: cleaned };
        if (taken.spoken) body.say = taken.spoken;
        const label = taken.spoken ? `${cleaned} "${taken.spoken}"` : cleaned;
        const result = await send(body, { kind: 'typed', label, verbatim: Boolean(taken.spoken) });
        return Boolean(result?.state);
    }

    async function speak(line) {
        const cleaned = String(line ?? '').trim();
        if (!cleaned) return false;
        const result = await send({ say: cleaned }, { kind: 'typed', label: cleaned, verbatim: true });
        return Boolean(result?.state);
    }

    function pages(node) {
        if (!node) return null;
        const transcript = [...(node.querySelector('.bk-talk-log')?.children || [])].map(part => {
            const beat = bubbleBeats.get(part);
            return {
                kind: 'talk',
                label: beat?.speakerName || 'Conversation',
                beat,
                verbatim: beat?.role !== 'player',
                node: h('div', { class: 'bk-page-inner bk-talk-log', 'data-i18n-ignore': 'true' }, [part]),
            };
        });
        node.querySelector('.bk-talk-log')?.remove();
        const lines = node.querySelector('.bk-talk-lines');
        const wait = node.querySelector('.bk-talk-wait');
        const actions = node.querySelector('.bk-talk-actions');
        const own = node.querySelector('.bk-talk-own');
        const offers = [...(lines?.querySelectorAll(':scope > .bk-talk-line') || [])];
        const controls = [];
        if (offers.length) {
            // A pair of choices leaves room for the face and the page controls.
            const header = node.querySelector('.bk-talk-head');
            for (let i = 2; i < offers.length; i += 2) {
                const next = lines.cloneNode(false);
                next.append(...offers.slice(i, i + 2));
                controls.push(h('div', { class: 'bk-talk' }, [header.cloneNode(true), next]));
            }
            const tail = h('div', { class: 'bk-talk' }, [header.cloneNode(true), actions, own].filter(Boolean));
            controls.push(tail);
        }
        if (wait) transcript.push({ kind: 'talk', label: 'Thinking', node: h('div', { class: 'bk-page-inner' }, [wait]) });
        const key = JSON.stringify(transcript.map(page => page.node.textContent));
        return {
            transcript, key,
            controls: controls.map(control => ({
                kind: 'choices',
                label: 'Choices',
                className: 'bk-page--choices',
                node: h('div', { class: 'bk-page-inner bk-page-choices' }, [h('section', { class: 'bk-choices', 'aria-label': 'Choices' }, [control])]),
            })),
        };
    }

    return {
        row,
        render,
        pages,
        typed,
        speak,
    };
}
