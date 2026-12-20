/* global globalThis */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createStageEmotes, moodMark, EMOTE_COOLDOWN_MS, EMOTE_SHOW_MS } from '../public/scripts/boxes-and-kitties/components/emote.js';

function fakeNode(tag) {
    const vars = new Map();
    const attrs = new Map();
    const node = {
        tag,
        className: '',
        dataset: {},
        children: [],
        parentElement: null,
        hidden: false,
        offsetLeft: 0,
        offsetTop: 0,
        offsetWidth: 200,
        offsetHeight: 300,
        style: {
            setProperty: (name, value) => vars.set(name, String(value)),
            getPropertyValue: name => vars.get(name) || '',
        },
        setAttribute: (name, value) => attrs.set(name, String(value)),
        getAttribute: name => attrs.get(name) ?? null,
        append(...items) {
            for (const item of items) {
                item.parentElement = node;
                node.children.push(item);
            }
        },
        remove() {
            const parent = node.parentElement;
            if (!parent) return;
            parent.children.splice(parent.children.indexOf(node), 1);
            node.parentElement = null;
        },
    };
    return node;
}

globalThis.document = {
    createElement: tag => fakeNode(tag),
    createElementNS: (_ns, tag) => fakeNode(tag),
};

function stage() {
    const host = fakeNode('div');
    const primarySlot = fakeNode('div');
    const secondarySlot = fakeNode('div');
    host.append(primarySlot, secondarySlot);
    return { host, primarySlot, secondarySlot };
}

function harness() {
    let clock = 100000;
    const timers = [];
    const emotes = createStageEmotes(null, {
        now: () => clock,
        later: (fn, ms) => { const t = { fn, at: clock + ms }; timers.push(t); return t; },
        cancel: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    });
    return {
        emotes,
        tick(ms) {
            clock += ms;
            for (const t of [...timers]) {
                if (t.at <= clock) {
                    timers.splice(timers.indexOf(t), 1);
                    t.fn();
                }
            }
        },
    };
}

function actor(id, expression) {
    return { actorId: id, expression, portraitUrl: `/art/${id}.png` };
}

function snap(parts, cue, actors, extra = {}) {
    return {
        campaignId: 'c1',
        primarySlot: parts.primarySlot,
        secondarySlot: parts.secondarySlot,
        primaryActor: actors[0] || null,
        secondaryActor: actors[1] || null,
        cueKey: cue,
        isInitial: false,
        isHistory: false,
        isReplay: false,
        ...extra,
    };
}

const marks = host => host.children.filter(child => child.className === 'bk-emote');

test('moods map to a few original marks and the rest stay quiet', () => {
    assert.equal(moodMark('pleased'), 'bloom');
    assert.equal(moodMark('Laughing'), 'bloom');
    assert.equal(moodMark('mourning'), 'rain');
    assert.equal(moodMark('shocked'), 'burst');
    assert.equal(moodMark('neutral'), '');
    assert.equal(moodMark('thinking'), '');
    assert.equal(moodMark(undefined), '');
});

test('a speaker whose mood turns gets one mark beside the head, which clears itself', () => {
    const parts = stage();
    const { emotes, tick } = harness();
    parts.primarySlot.dataset.bkFocus = 'speaking';
    parts.primarySlot.style.setProperty('--bk-head-x', '100px');
    parts.primarySlot.style.setProperty('--bk-head-y', '40px');
    parts.primarySlot.style.setProperty('--bk-head-s', '60px');
    emotes.update(snap(parts, 'c1:1:0', [actor('beau', 'neutral')], { isInitial: true }));
    assert.equal(marks(parts.host).length, 0, 'the first look at the table is a baseline');
    emotes.update(snap(parts, 'c1:2:0', [actor('beau', 'pleased')]));
    const [mark] = marks(parts.host);
    assert.ok(mark, 'a flower for happiness');
    assert.equal(mark.dataset.bkMood, 'bloom');
    assert.equal(mark.getAttribute('aria-hidden'), 'true');
    assert.equal(mark.style.getPropertyValue('--bk-emote-x'), '121px');
    assert.equal(mark.style.getPropertyValue('--bk-emote-y'), '31px');
    emotes.update(snap(parts, 'c1:2:0', [actor('beau', 'pleased')]));
    assert.equal(marks(parts.host).length, 1, 'redrawing the same line adds nothing');
    tick(EMOTE_SHOW_MS);
    assert.equal(marks(parts.host).length, 0);
});

test('marks are sparse: same mood, listeners, history and the cooldown stay quiet', () => {
    const parts = stage();
    const { emotes, tick } = harness();
    parts.primarySlot.dataset.bkFocus = 'speaking';
    parts.secondarySlot.dataset.bkFocus = 'listening';
    emotes.update(snap(parts, 'c1:1:0', [actor('beau', 'mourning'), actor('ada', 'neutral')]));
    assert.equal(marks(parts.host)[0]?.dataset.bkMood, 'rain', 'rain for sadness');
    tick(EMOTE_SHOW_MS);
    emotes.update(snap(parts, 'c1:1:1', [actor('beau', 'mourning'), actor('ada', 'shocked')]));
    assert.equal(marks(parts.host).length, 0, 'the same mood again and a listener make no mark');
    emotes.update(snap(parts, 'c1:1:2', [actor('beau', 'pleased'), actor('ada', 'shocked')]));
    assert.equal(marks(parts.host).length, 0, 'a turn of mood inside the cooldown waits');
    tick(EMOTE_COOLDOWN_MS);
    emotes.update(snap(parts, 'c1:1:3', [actor('beau', 'shocked')], { isHistory: true }));
    assert.equal(marks(parts.host).length, 0, 'reading back through history makes no marks');
    emotes.update(snap(parts, 'c1:1:4', [actor('beau', 'worried')]));
    assert.equal(marks(parts.host)[0]?.dataset.bkMood, 'sweat');
});

test('a new line, a hidden slot or leaving the table removes the mark', () => {
    const parts = stage();
    const { emotes, tick } = harness();
    parts.secondarySlot.dataset.bkFocus = 'speaking';
    emotes.update(snap(parts, 'c1:1:0', [actor('beau', 'neutral'), actor('ada', 'grim')]));
    const [mark] = marks(parts.host);
    assert.equal(mark?.dataset.bkSide, 'end');
    emotes.update(snap(parts, 'c1:1:1', [actor('beau', 'neutral'), actor('ada', 'grim')]));
    assert.equal(marks(parts.host).length, 0, 'the mark belongs to its own line');
    tick(EMOTE_COOLDOWN_MS);
    parts.primarySlot.hidden = true;
    parts.primarySlot.dataset.bkFocus = 'speaking';
    emotes.update(snap(parts, 'c1:9:0', [actor('kip', 'pleased')]));
    assert.equal(marks(parts.host).length, 0);
    parts.primarySlot.hidden = false;
    emotes.update(snap(parts, 'c2:1:0', [actor('kip', 'flustered')], { campaignId: 'c2' }));
    assert.equal(marks(parts.host).length, 1);
    emotes.destroy();
    assert.equal(marks(parts.host).length, 0);
});

test('the marks animate only with motion allowed and use no copied art or hex colours', () => {
    const css = fs.readFileSync(new URL('../public/css/neconyan-boxes-and-kitties-play.css', import.meta.url), 'utf8');
    const start = css.indexOf('/* Mood marks');
    const end = css.indexOf('\n/* ', start + 1);
    const block = css.slice(start, end === -1 ? undefined : end);
    const guard = block.match(/@media \(prefers-reduced-motion:reduce\)\{([^{}]*)\{animation:none\}\}/);
    assert.ok(guard, 'a reduced-motion guard stops the marks');
    const guarded = guard[1].split(',');
    for (const [, selector] of block.matchAll(/^(#bk-root [^{@]+)\{[^}]*animation[^}]*\}/gm)) {
        assert.ok(guarded.includes(selector), `${selector} stops for reduced motion`);
    }
    assert.match(block, /body\.reduced-motion #bk-root :is\(\.bk-emote,/);
    assert.match(block, /\[data-bk-perf='lite'\]/);
    assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/i);
    assert.doesNotMatch(block, /ease-in(?!-out)|ease-in-out|url\(/);
    const source = fs.readFileSync(new URL('../public/scripts/boxes-and-kitties/components/emote.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\.innerHTML\s*=|\.(png|webp|gif|jpe?g|svg)\b|fetch\(|new Image/);
});
