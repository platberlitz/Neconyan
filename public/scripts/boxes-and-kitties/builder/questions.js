// The Questions tab (plan 1.5, 3.13): character checks first, always plain; each round headed by who
// asked it, the greeting and the Game Master's wording with 'In plain words' beneath; chips, 'Skip',
// and answered questions in a list of their own. Answers are optional and nothing here blocks writing.

import { button, h, sectionTitle } from '../ui.js';
import { reasonClause } from '../components/storyteller.js';
import { spriteUrl } from '../shared/gm-face.js';
import { syncMeterNamesFromInterview } from '../shared/meter-names.js';
import { note } from './fields.js';
import { settings as kamigeFormSettings, setBrief } from './kamige-form.js';

const NO_GM = 'Pick a Game Master and they will ask the questions.';
const TRAITS = Object.freeze({ name: 'Name', looks: 'Looks', personality: 'Personality', history: 'History', relationships: 'Relationships', speech: 'How they talk', abilities: 'Abilities' });
const byId = (list, id) => list?.find(item => item.id === id);
const ignored = (tag, text, extra = {}) => h(tag, { ...extra, 'data-i18n-ignore': 'true', text });

const checkKey = c => c && JSON.stringify([c.id, c.subject?.kind, c.subject?.key, c.subject?.cardHash ?? null, c.trait, c.asWritten, c.proposed]);

/** The player's answers and decisions over newer rounds and checks, so a round a job added is never lost. */
export function answersOver(fresh, mine) {
    if (!fresh || !mine) return mine ?? fresh;
    return {
        ...fresh,
        rounds: fresh.rounds.map(round => ({ ...round, questions: round.questions.map(question => {
            const own = byId(byId(mine.rounds, round.id)?.questions, question.id);
            return own ? { ...question, answer: own.answer, skipped: own.skipped } : question;
        }) })),
        characterChecks: fresh.characterChecks.map(check => {
            const own = byId(mine.characterChecks, check.id);
            return { ...check, decision: checkKey(check) === checkKey(own) ? own.decision ?? check.decision : check.decision };
        }),
    };
}

/** 'Beau could not ask these: the model took too long. They are in plain words.' */
export const voiceNote = round => `${round.askedBy?.displayName || 'The Game Master'} could not ask these: ${reasonClause(round.voiceFailed)}. They are in plain words.`;

export function renderTab(_id, ctx) {
    const { state } = ctx;
    state.rebase = answersOver;
    const element = h('div', { class: 'bk-bld-questions' });
    // A question shown as waiting stays there while the tab is open, so typing never moves it.
    const shownOpen = new Set();
    let shape = '';
    const syncMeterNames = (next, before) => {
        if (!ctx.shell && !state.brief()?.kamige) return;
        const meters = kamigeFormSettings(state)?.meters;
        const synced = syncMeterNamesFromInterview(meters, next, before, { onlyChanged: true });
        if (synced.changed) setBrief(state, { meters: synced.meters });
    };
    const change = fn => {
        const before = JSON.parse(JSON.stringify(state.interview()));
        const next = JSON.parse(JSON.stringify(before));
        fn(next);
        state.editInterview(next);
        syncMeterNames(next, before);
    };

    function questionCard(round, question) {
        const key = `${round.id}/${question.id}`;
        const id = `bk-bld-q-${round.id}-${question.id}`;
        const answer = h('textarea', { class: 'text_pole bk-input bk-scn-textarea', rows: '2', maxlength: '2000', 'aria-labelledby': id });
        const skip = button('Skip', { className: 'bk-bld-skip', 'aria-pressed': String(question.skipped === true) });
        const set = (patch, skipped = false) => {
            skip.setAttribute('aria-pressed', String(skipped));
            change(next => Object.assign(byId(byId(next.rounds, round.id)?.questions, question.id) ?? {}, patch, { skipped }));
        };
        answer.value = question.answer ?? '';
        answer.addEventListener('input', () => set({ answer: answer.value }));
        skip.addEventListener('click', () => set({}, skip.getAttribute('aria-pressed') !== 'true'));
        // A chip fills the box and leaves focus on the chip, so a phone keeps its keyboard closed.
        const chips = (question.suggestions ?? []).map(text => ignored('button', text, { type: 'button', class: 'bk-bld-pick', onclick: () => {
            answer.value = text;
            set({ answer: text });
        } }));
        return h('div', { class: 'bk-bld-question', dataset: { bkQuestion: key } }, [
            ignored('p', question.voiced || question.plain, { class: 'bk-bld-q', id }),
            question.voiced ? h('details', { class: 'bk-bld-plain' }, [h('summary', { text: 'In plain words' }), ignored('p', question.plain)]) : null,
            chips.length ? h('div', { class: 'bk-bld-chips', role: 'group', 'aria-label': 'Suggested answers' }, chips) : null,
            answer,
            skip,
        ]);
    }

    function roundHead(round) {
        const gm = [...(ctx.gms?.house ?? []), ...(ctx.gms?.custom ?? [])].find(item => item.id === round.askedBy?.gmId);
        const src = gm && spriteUrl(gm.portrait || gm.sprites?.neutral);
        return h('div', { class: 'bk-bld-asker' }, [
            src ? h('img', { class: 'bk-bld-asker-portrait', src, alt: '', decoding: 'async' }) : null,
            h('div', { class: 'bk-bld-asker-text' }, [
                h('p', { class: 'bk-bld-item-title' }, round.askedBy ? ['Asked by ', ignored('span', round.askedBy.displayName)] : ['In plain words']),
                round.step === 'questions' ? null : note(ctx.shell?.SAY.raised || 'Raised while the campaign was being written.'),
                round.greeting ? ignored('p', round.greeting, { class: 'bk-bld-greeting' }) : null,
                round.voiceFailed ? note(voiceNote(round)) : null,
            ]),
        ]);
    }

    function checkCard(check) {
        const choices = [['keep', 'Keep as written'], ['allow', ctx.shell?.SAY.allow || 'Allow for this campaign']].map(([value, text]) => h('button', {
            type: 'button', class: 'bk-studio-segment', 'aria-pressed': String((check.decision ?? 'keep') === value), dataset: { bkDecision: value }, text, onclick: () => {
                for (const node of choices) node.setAttribute('aria-pressed', String(node.dataset.bkDecision === value));
                change(next => Object.assign(byId(next.characterChecks, check.id) ?? {}, { decision: value }));
            },
        }));
        const quote = (label, text) => h('p', { class: 'bk-bld-asis' }, [h('strong', { text: label }), ' ', ignored('span', text)]);
        return h('div', { class: 'bk-bld-question bk-bld-check', dataset: { bkCheck: check.id } }, [
            h('p', { class: 'bk-bld-q' }, [ignored('span', String(check.subject?.key ?? '').replace(/\.(png|jpe?g|webp)$/i, '')), ' ', h('span', { class: 'bk-badge', text: TRAITS[check.trait] || check.trait })]),
            quote('As written:', check.asWritten),
            quote('Proposed:', check.proposed),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Character check' }, choices),
        ]);
    }

    function draw() {
        const { rounds = [], characterChecks: every = [] } = state.interview() ?? {};
        // A kamige asks about its Game Master only while they can be bonded with.
        const gmBonded = !ctx.shell || (state.setup()?.gmInStory && state.brief().kamige?.bonded?.includes('npc-gm-avatar'));
        const characterChecks = every.filter(check => gmBonded || check.subject?.kind !== 'gm');
        const [failure, busy] = [ctx.jobs?.failure('questions'), Boolean(ctx.jobs?.busy)];
        const next = JSON.stringify([rounds.map(r => [r.id, r.greeting, r.voiceFailed, r.questions.map(q => q.voiced)]), characterChecks.map(c => [checkKey(c), c.decision]), state.setup()?.gm, failure, busy]);
        if (next === shape) return;
        shape = next;
        const focused = globalThis.document?.activeElement?.closest?.('[data-bk-question]')?.dataset.bkQuestion;
        const done = [];
        const open = [...rounds].reverse().map(round => {
            const waiting = round.questions.filter(question => {
                const key = `${round.id}/${question.id}`;
                if (shownOpen.has(key) || !(question.skipped || String(question.answer ?? '').trim())) return shownOpen.add(key);
                done.push(questionCard(round, question));
            });
            return waiting.length ? h('section', { class: 'bk-bld-round', dataset: { bkRound: round.id } }, [roundHead(round), ...waiting.map(question => questionCard(round, question))]) : null;
        });
        element.replaceChildren(...[
            state.setup()?.gm ? null : h('div', { class: 'bk-bld-section bk-bld-nogm' }, [note(NO_GM), button('Pick a Game Master', { iconName: 'fa-hat-wizard', className: 'bk-bld-pick-gm', onclick: () => {
                ctx.focusGm = true;
                void ctx.select('brief');
            } })]),
            characterChecks.length ? h('section', { class: 'bk-bld-section' }, [sectionTitle('Character checks'), note('Always in plain words. Your library card is never changed.'), ...characterChecks.map(checkCard)]) : null,
            ...open,
            done.length ? h('details', { class: 'bk-setup-extra bk-bld-answered' }, [h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: 'Answered' }), h('span', { class: 'bk-setup-cast-badge', text: String(done.length) })]), h('div', { class: 'bk-setup-extra-body' }, done)]) : null,
            rounds.length || characterChecks.length ? null : note(ctx.shell?.SAY.noQuestions || 'No questions yet. Answers are optional: you can write the campaign at any time.'),
            failure ? h('p', { class: 'bk-error' }, ctx.jobs.failText(failure)) : null,
            h('div', { class: 'bk-bld-list-foot' }, [button(rounds.length ? 'Ask more questions' : 'Ask me questions', { iconName: 'fa-comments', className: 'bk-bld-ask', disabled: busy, onclick: () => void ctx.jobs?.run('questions') })]),
        ].filter(Boolean));
        if (focused) element.querySelector(`[data-bk-question='${focused}'] textarea`)?.focus({ preventScroll: true });
    }

    const unsubscribe = state.subscribe(draw);
    const unwatch = ctx.jobs?.watch(draw);
    draw();
    return { element, dispose: () => [unsubscribe(), unwatch?.()] };
}
