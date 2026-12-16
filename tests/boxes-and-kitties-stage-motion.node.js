import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { checkUi, resolveUi, applyPerfCaps } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { createTableStageMotion, createBattleMotion, isStageMotionEnabled } from '../public/scripts/boxes-and-kitties/components/stage-motion.js';

const ROOT_DIR = process.cwd();

function makeFakeElement(tag = 'div', attrs = {}) {
    const children = [];
    const el = {
        tagName: tag.toUpperCase(),
        className: attrs.className || '',
        dataset: { ...(attrs.dataset || {}) },
        style: {},
        children,
        parentNode: null,
        get firstElementChild() { return children[0] || null; },
        appendChild(child) {
            child.parentNode = el;
            children.push(child);
            return child;
        },
        insertBefore(child, ref) {
            child.parentNode = el;
            const idx = children.indexOf(ref);
            if (idx >= 0) children.splice(idx, 0, child);
            else children.push(child);
            return child;
        },
        remove() {
            if (!el.parentNode) return;
            const idx = el.parentNode.children.indexOf(el);
            if (idx >= 0) el.parentNode.children.splice(idx, 1);
            el.parentNode = null;
        },
        querySelector(sel) {
            if (sel.includes('.bk-actor-sprite')) {
                return children.find(c => String(c.className).includes('bk-actor-sprite')) || null;
            }
            if (sel.includes('.bk-medallion')) {
                return children.find(c => String(c.className).includes('bk-medallion')) || null;
            }
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '.bk-actor') {
                return children.filter(c => String(c.className).includes('bk-actor'));
            }
            return [];
        },
        getAnimations() {
            return [];
        },
        animate() {
            throw new Error('Raw element.animate must never be called when motion is off or mocked');
        },
    };
    return el;
}

test('surface.motion validates follow/off, defaults to follow, and caps to off on lite or reducedMotion', () => {
    const resolved = resolveUi(checkUi({
        schema: 'bk.ui/1',
        overrides: { surface: { motion: 'off' } },
    }));
    assert.equal(resolved.surface.motion, 'off');

    const defaults = resolveUi({});
    assert.equal(defaults.surface.motion, 'follow');

    assert.throws(() => checkUi({ schema: 'bk.ui/1', overrides: { surface: { motion: 'bounce' } } }));

    const lite = applyPerfCaps(defaults, { perf: 'lite' });
    assert.equal(lite.values.surface.motion, 'off');
    assert.ok(lite.capped['surface.motion']);

    const reduced = applyPerfCaps(defaults, { perf: 'full', reducedMotion: true });
    assert.equal(reduced.values.surface.motion, 'off');
    assert.ok(reduced.capped['surface.motion']);
});

test('stage-motion.js drives animations via ui-motion.js and never calls raw element.animate()', () => {
    const source = fs.readFileSync(path.join(ROOT_DIR, 'public/scripts/boxes-and-kitties/components/stage-motion.js'), 'utf8');
    assert.match(source, /from '\.\.\/\.\.\/ui-motion\.js'/);
    assert.doesNotMatch(source, /\.animate\s*\(/);
});

test('stage & battle motion guards honour off, lite, hidden document, reduced-motion, and baseline suppression', () => {
    const prevDocument = global.document;
    const prevWindow = global.window;
    try {
        const root = makeFakeElement('div', { dataset: { bkMotion: 'follow', bkPerf: 'full' } });
        const bodyClasses = new Set();
        global.document = {
            hidden: false,
            visibilityState: 'visible',
            body: { classList: { contains: name => bodyClasses.has(name) } },
            getElementById: id => (id === 'bk-root' ? root : null),
            createElement: tag => makeFakeElement(tag),
        };
        global.window = {
            matchMedia: () => ({ matches: false }),
        };

        assert.equal(isStageMotionEnabled(root), true);

        root.dataset.bkMotion = 'off';
        assert.equal(isStageMotionEnabled(root), false);
        root.dataset.bkMotion = 'follow';

        root.dataset.bkPerf = 'lite';
        assert.equal(isStageMotionEnabled(root), false);
        root.dataset.bkPerf = 'full';

        bodyClasses.add('reduced-motion');
        assert.equal(isStageMotionEnabled(root), false);
        bodyClasses.delete('reduced-motion');

        global.document.hidden = true;
        assert.equal(isStageMotionEnabled(root), false);
        global.document.hidden = false;

        // Initial paint establishes baseline without animating even when motion is enabled.
        const plate = makeFakeElement('div');
        const bg = makeFakeElement('img', { className: 'bk-stage-bg' });
        plate.appendChild(bg);
        const primarySlot = makeFakeElement('div', { className: 'bk-actor-slot' });
        const primaryImg = makeFakeElement('img', { className: 'bk-actor-sprite' });
        primarySlot.appendChild(primaryImg);

        const tableMotion = createTableStageMotion(root);
        // Should not throw (animate() throws if called) on baseline initial paint.
        tableMotion.update({
            campaignId: 'cmp-1',
            stagePlate: plate,
            stageBg: bg,
            backdropUrl: '/a.webp',
            primarySlot,
            primaryActor: { id: 'gm', portraitUrl: '/gm.webp', expression: 'neutral' },
            isInitial: true,
        });
        // History / replay paint also establishes baseline without animating.
        tableMotion.update({
            campaignId: 'cmp-1',
            stagePlate: plate,
            stageBg: bg,
            backdropUrl: '/b.webp',
            primarySlot,
            primaryActor: { id: 'pc', portraitUrl: '/pc.webp', expression: 'pleased' },
            isHistory: true,
        });
        tableMotion.destroy();

        // Battle motion baseline suppression on initial paint and reduced motion on live delta.
        const stage = makeFakeElement('div');
        const actorLi = makeFakeElement('li', { className: 'bk-actor', dataset: { actorId: 'pc' } });
        const medallion = makeFakeElement('span', { className: 'bk-medallion' });
        actorLi.appendChild(medallion);
        stage.appendChild(actorLi);

        const battleMotion = createBattleMotion(root);
        battleMotion.update({
            stage,
            battle: { encounterId: 'enc-1', round: 1, actors: [{ id: 'pc', hp: 10, guard: 0, statuses: [] }] },
            isInitial: true,
        });
        assert.equal(medallion.dataset.bkMotionCue, undefined);

        // Turn motion off and deliver a live hit delta -> no cue animation thrown or applied.
        root.dataset.bkMotion = 'off';
        battleMotion.update({
            stage,
            battle: { encounterId: 'enc-1', round: 2, actors: [{ id: 'pc', hp: 6, guard: 0, statuses: [] }] },
        });
        assert.equal(medallion.dataset.bkMotionCue, undefined);
        assert.equal(actorLi.dataset.bkCue, undefined);
        assert.equal(medallion.children.length, 0);
        battleMotion.destroy();
    } finally {
        global.document = prevDocument;
        global.window = prevWindow;
    }
});

test('battle motion marks the hit actor row and floats a hit number in Balanced mode', () => {
    const prevDocument = global.document;
    const prevWindow = global.window;
    try {
        const root = makeFakeElement('div', { dataset: { bkMotion: 'follow', bkPerf: 'balanced' } });
        global.document = {
            hidden: false,
            visibilityState: 'visible',
            body: { classList: { contains: () => false } },
            getElementById: id => (id === 'bk-root' ? root : null),
            createElement: tag => makeFakeElement(tag),
        };
        global.window = { matchMedia: () => ({ matches: false }) };

        const stage = makeFakeElement('div');
        const actorLi = makeFakeElement('li', { className: 'bk-actor', dataset: { actorId: 'foe-1' } });
        const medallion = makeFakeElement('span', { className: 'bk-medallion' });
        actorLi.appendChild(medallion);
        stage.appendChild(actorLi);

        const battleMotion = createBattleMotion(root);
        battleMotion.update({ stage, battle: { encounterId: 'enc-2', round: 1, actors: [{ id: 'foe-1', hp: 12, guard: 0, statuses: [] }] }, isInitial: true });
        assert.equal(actorLi.dataset.bkCue, undefined);

        battleMotion.update({ stage, battle: { encounterId: 'enc-2', round: 2, actors: [{ id: 'foe-1', hp: 8, guard: 0, statuses: [] }] } });
        assert.equal(actorLi.dataset.bkCue, 'hit');
        assert.equal(medallion.children.length, 1);
        assert.equal(medallion.children[0].className, 'bk-hit-num');
        assert.equal(medallion.children[0].textContent, '-4');

        // The same round redrawn (a speaker change, a reflow) never replays the cue.
        delete actorLi.dataset.bkCue;
        battleMotion.update({ stage, battle: { encounterId: 'enc-2', round: 2, actors: [{ id: 'foe-1', hp: 8, guard: 0, statuses: [] }] } });
        assert.equal(actorLi.dataset.bkCue, undefined);

        battleMotion.destroy();
        assert.equal(actorLi.dataset.bkCue, undefined);
    } finally {
        global.document = prevDocument;
        global.window = prevWindow;
    }
});
