/* global CSS, document, requestAnimationFrame, window, Element, PointerEvent */
import { expect, test } from '@playwright/test';
import { isolateSettingsSaves } from './chat-scroll-regression-helpers.js';
import { applyIOSOnlyCss, installIPhoneSafari, IPHONE_SAFARI_CONTEXT } from './ios-safari-emulation.js';

// The Companion Panel while the reader is touching or scrolling it: live note updates, the
// pointercancel iOS sends when a touch turns into a scroll, late growth above the visible card
// after every card is drawn, and a programmatic scroll write the browser drops mid-gesture.

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(150000);

const CARD_COUNT = 24;
const TARGET_INDEX = 16;
const PARAGRAPHS = [2, 16, 4, 22, 6, 18];

function cardId(prefix, index) {
    return `${prefix}${String(index).padStart(2, '0')}`;
}

async function openPanelWithCards(browser, { phone, prefix }) {
    const context = phone
        ? await browser.newContext({ ...IPHONE_SAFARI_CONTEXT, serviceWorkers: 'block', reducedMotion: 'reduce' })
        : await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
    if (phone) {
        await installIPhoneSafari(context);
        // The phone runs emulate a browser without native scroll anchoring, which is the path the panel
        // takes on iPhone. Linux WebKit and Chromium anchor natively and would hide the defects.
        await context.addInitScript(() => {
            const supports = CSS.supports.bind(CSS);
            CSS.supports = (property, value) => (String(property).includes('overflow-anchor') ? false : supports(property, value));
            document.addEventListener('DOMContentLoaded', () => {
                const style = document.createElement('style');
                style.textContent = '#ica--tracker-panel { overflow-anchor: none !important; }';
                document.head.append(style);
            });
        });
    }
    // Synthetic touch helpers: Linux WebKit cannot build Touch objects, so touch events carry plain lists.
    await context.addInitScript(() => {
        const touchEvent = (type, pointerId, touches) => {
            const event = new Event(type, { bubbles: true });
            Object.defineProperty(event, 'changedTouches', { value: [{ identifier: pointerId }] });
            Object.defineProperty(event, 'touches', { value: touches });
            return event;
        };
        window.__gesture = {
            start(target, pointerId) {
                target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId, pointerType: 'touch', isPrimary: true }));
                target.dispatchEvent(touchEvent('touchstart', pointerId, [{ identifier: pointerId }]));
            },
            // iOS sends this once a touch becomes a scroll; the touch events keep coming.
            cancelPointer(pointerId) {
                window.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId, pointerType: 'touch', isPrimary: true }));
            },
            end(target, pointerId) {
                target.dispatchEvent(touchEvent('touchend', pointerId, []));
                window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId, pointerType: 'touch', isPrimary: true }));
            },
        };
    });
    const page = await context.newPage();
    await isolateSettingsSaves(page, settings => {
        settings.accountStorage = { ...settings.accountStorage, 'NeconyanTutorialStatus.v1': 'skipped', 'NeconyanTutorialHidden.v1': 'true' };
    });
    await page.goto('/');
    await page.waitForFunction(() => window.NeconyanShell && document.body.classList.contains('neconyan-rail-ready'));
    // A fresh profile seeds its bundled Agents on first load, which Linux WebKit takes a while over.
    await expect(page.locator('#ica--run-status')).not.toHaveText('Loading your agents...', { timeout: 30000 });
    if (phone) await applyIOSOnlyCss(page);
    await page.evaluate(async ({ prefix, cardCount, paragraphs }) => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        const { chat } = await import('/script.js');
        const results = {};
        for (let index = 0; index < cardCount; index++) {
            const id = `${prefix}${String(index).padStart(2, '0')}`;
            const name = `Steady ${String(index + 1).padStart(2, '0')}`;
            const content = Array.from({ length: paragraphs[index % paragraphs.length] }, (_, p) => `Entry ${index + 1}.${p + 1}: steady reading check for the panel.`).join('\n\n');
            await store.saveAgent({ id, name, enabled: true, execution: 'companion', category: 'companion', injection: { order: index * 10 }, companion: { displayMode: 'panel' } });
            results[id] = { status: 'done', agentName: name, content };
        }
        chat.push({ is_user: false, mes: 'Steady panel reply.', extra: { inChatAgentCompanionResults: results } });

        // Records every scroll write made by the app, as opposed to the test's own finger moves.
        const panel = document.getElementById('ica--tracker-panel');
        const native = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
        const probe = { writes: [], recording: false, dropWrites: false, fingerMove: false };
        window.__panelProbe = probe;
        Object.defineProperty(panel, 'scrollTop', {
            configurable: true,
            get() { return native.get.call(this); },
            set(value) {
                if (!probe.fingerMove && probe.recording) probe.writes.push({ value, from: native.get.call(this), at: performance.now() });
                // Emulates iOS ignoring a programmatic scroll while the finger owns the scroll.
                if (!probe.fingerMove && probe.dropWrites) return;
                native.set.call(this, value);
            },
        });
        probe.finger = value => {
            probe.fingerMove = true;
            try { panel.scrollTop = value; } finally { probe.fingerMove = false; }
        };
        (await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js')).openCompanionPanel();
    }, { prefix, cardCount: CARD_COUNT, paragraphs: PARAGRAPHS });
    return { context, page, panel: page.locator('#ica--tracker-panel') };
}

const allHydrated = panel => panel.evaluate(element => [...element.querySelectorAll('.ica--tpanel-agent:not(.displayNone)')]
    .every(card => card.classList.contains('is-hydrated')));

async function readTarget(panel, prefix) {
    await panel.evaluate((element, id) => {
        window.__panelProbe.finger(element.querySelector(`.ica--tpanel-agent[data-agent-id="${id}"]`).offsetTop - 40);
    }, cardId(prefix, TARGET_INDEX));
    // Let the scroll-idle window lapse so later writes are the app's own.
    await panel.page().evaluate(() => new Promise(resolve => setTimeout(resolve, 600)));
}

async function cleanUp(page, context, prefix) {
    await page.evaluate(async prefix => {
        const { getAgents, deleteAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        for (const agent of getAgents().filter(agent => agent.id.startsWith(prefix))) await deleteAgent(agent.id);
    }, prefix).catch(() => {});
    await context.close();
}

for (const phone of [false, true]) {
    const label = phone ? 'phone 393px' : 'desktop 1280px';
    const tag = phone ? 'p' : 'd';

    test(`a live note update while the reader drags the panel waits for the scroll to settle (${label})`, async ({ browser }) => {
        const prefix = `panel-steady-live-${tag}-`;
        const { context, page, panel } = await openPanelWithCards(browser, { phone, prefix });
        try {
            await expect.poll(() => allHydrated(panel), { timeout: 60000 }).toBe(true);
            await readTarget(panel, prefix);
            const result = await page.evaluate(async ({ targetId, upperId }) => {
                const { chat, eventSource } = await import('/script.js');
                const { COMPANION_RESULTS_UPDATED_EVENT } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
                const panel = document.getElementById('ica--tracker-panel');
                const probe = window.__panelProbe;
                const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
                const card = () => panel.querySelector(`.ica--tpanel-agent[data-agent-id="${targetId}"]`);
                const targetTop = () => card().getBoundingClientRect().top - panel.getBoundingClientRect().top;
                const fingerTarget = card();
                probe.writes = [];
                probe.recording = true;
                window.__gesture.start(fingerTarget, 41);
                let maxGestureJump = 0;
                for (let frame = 0; frame < 16; frame++) {
                    const topBefore = targetTop();
                    const scrollBefore = panel.scrollTop;
                    probe.finger(scrollBefore + 24);
                    const moved = panel.scrollTop - scrollBefore;
                    if (frame === 5) {
                        // A note above the reading position finishes and grows mid-gesture.
                        const msg = chat[chat.length - 1];
                        const entry = msg.extra.inChatAgentCompanionResults[upperId];
                        msg.extra.inChatAgentCompanionResults[upperId] = {
                            ...entry,
                            content: `${entry.content}\n\n${Array.from({ length: 8 }, (_, i) => `Fresh live paragraph ${i + 1}.`).join('\n\n')}`,
                            timestamp: Date.now(),
                        };
                        await eventSource.emit(COMPANION_RESULTS_UPDATED_EVENT);
                    }
                    await nextFrame();
                    // The finger's own movement is expected; anything beyond it moved the text under the finger.
                    maxGestureJump = Math.max(maxGestureJump, Math.abs((targetTop() - topBefore) + moved));
                }
                const gestureWrites = probe.writes.length;
                const contentDuringGesture = panel.querySelector(`.ica--tpanel-agent[data-agent-id="${upperId}"]`).textContent.includes('Fresh live paragraph 8');
                const topAtRelease = targetTop();
                window.__gesture.end(fingerTarget, 41);
                await new Promise(resolve => setTimeout(resolve, 1200));
                await nextFrame();
                await nextFrame();
                probe.recording = false;
                return {
                    gestureWrites,
                    maxGestureJump: Math.round(maxGestureJump * 10) / 10,
                    contentDuringGesture,
                    contentAfterSettle: panel.querySelector(`.ica--tpanel-agent[data-agent-id="${upperId}"]`).textContent.includes('Fresh live paragraph 8'),
                    releaseToSettledShift: Math.round((targetTop() - topAtRelease) * 10) / 10,
                    totalWrites: probe.writes.length,
                };
            }, { targetId: cardId(prefix, TARGET_INDEX), upperId: cardId(prefix, 3) });
            console.log(`[steady live ${label}]`, JSON.stringify(result));
            // No scroll writes while the finger is down, no jump under it, and no snap back afterwards.
            expect(result.gestureWrites).toBe(0);
            expect(result.maxGestureJump).toBeLessThanOrEqual(2);
            expect(result.contentAfterSettle).toBe(true);
            expect(Math.abs(result.releaseToSettledShift)).toBeLessThanOrEqual(2);
        } finally {
            await cleanUp(page, context, prefix);
        }
    });

    test(`pointercancel from a touch that became a scroll keeps background drawing paused until the finger lifts (${label})`, async ({ browser }) => {
        const prefix = `panel-steady-cancel-${tag}-`;
        const { context, page, panel } = await openPanelWithCards(browser, { phone, prefix });
        try {
            const result = await page.evaluate(async () => {
                const panel = document.getElementById('ica--tracker-panel');
                const probe = window.__panelProbe;
                const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
                const hydrated = () => panel.querySelectorAll('.ica--tpanel-agent.is-hydrated').length;
                const fingerTarget = panel.querySelector('.ica--tpanel-agent');
                await nextFrame();
                const atStart = hydrated();
                window.__gesture.start(fingerTarget, 52);
                // A different pointer lifting elsewhere on the page must not end this touch.
                window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 99, pointerType: 'mouse' }));
                probe.writes = [];
                probe.recording = true;
                for (let frame = 0; frame < 6; frame++) {
                    probe.finger(panel.scrollTop + 60);
                    if (frame === 1) window.__gesture.cancelPointer(52);
                    await nextFrame();
                }
                // The finger stays down, past the 450 ms open delay and the 160 ms scroll-idle window.
                await new Promise(resolve => setTimeout(resolve, 1200));
                const duringHold = { hydrated: hydrated() - atStart, writes: probe.writes.length };
                window.__gesture.end(fingerTarget, 52);
                probe.recording = false;
                return duringHold;
            });
            console.log(`[steady cancel ${label}]`, JSON.stringify(result));
            expect(result.hydrated).toBe(0);
            expect(result.writes).toBe(0);
            // Lifting the finger lets the background pass finish.
            await expect.poll(() => allHydrated(panel), { timeout: 60000 }).toBe(true);
        } finally {
            await cleanUp(page, context, prefix);
        }
    });

    test(`late growth above the visible card stays compensated after every card is drawn (${label})`, async ({ browser }) => {
        const prefix = `panel-steady-late-${tag}-`;
        const { context, page, panel } = await openPanelWithCards(browser, { phone, prefix });
        try {
            await expect.poll(() => allHydrated(panel), { timeout: 60000 }).toBe(true);
            await readTarget(panel, prefix);
            const result = await page.evaluate(async ({ targetId, upperIds }) => {
                const panel = document.getElementById('ica--tracker-panel');
                const targetTop = () => panel.querySelector(`.ica--tpanel-agent[data-agent-id="${targetId}"]`).getBoundingClientRect().top - panel.getBoundingClientRect().top;
                const before = targetTop();
                const shifts = [];
                // Images and widgets above the viewport finish loading one after another.
                for (const id of upperIds) {
                    const late = document.createElement('div');
                    late.style.height = '320px';
                    panel.querySelector(`.ica--tpanel-agent[data-agent-id="${id}"] .ica--tpanel-agent-body`).append(late);
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                    shifts.push(Math.round((targetTop() - before) * 10) / 10);
                }
                return { shifts, overflowAnchor: panel.style.getPropertyValue('overflow-anchor'), nativeAnchor: CSS.supports('overflow-anchor', 'auto') };
            }, { targetId: cardId(prefix, TARGET_INDEX), upperIds: [cardId(prefix, 3), cardId(prefix, 9), cardId(prefix, 14)] });
            console.log(`[steady late ${label}]`, JSON.stringify(result));
            for (const shift of result.shifts) expect(Math.abs(shift)).toBeLessThanOrEqual(2);
        } finally {
            await cleanUp(page, context, prefix);
        }
    });

    test(`a correction the browser drops mid-touch is applied once the touch settles (${label})`, async ({ browser }) => {
        const prefix = `panel-steady-drop-${tag}-`;
        const { context, page, panel } = await openPanelWithCards(browser, { phone, prefix });
        try {
            await expect.poll(() => allHydrated(panel), { timeout: 60000 }).toBe(true);
            await readTarget(panel, prefix);
            const result = await page.evaluate(async ({ targetId, upperId }) => {
                const panel = document.getElementById('ica--tracker-panel');
                const probe = window.__panelProbe;
                const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
                const targetTop = () => panel.querySelector(`.ica--tpanel-agent[data-agent-id="${targetId}"]`).getBoundingClientRect().top - panel.getBoundingClientRect().top;
                const fingerTarget = panel.querySelector(`.ica--tpanel-agent[data-agent-id="${targetId}"]`);
                window.__gesture.start(fingerTarget, 63);
                probe.dropWrites = true;
                probe.recording = true;
                probe.writes = [];
                // The finger moves 30px, an image above grows by 320px, the finger moves another 30px.
                probe.finger(panel.scrollTop + 30);
                await nextFrame();
                const beforeGrowth = targetTop();
                const late = document.createElement('div');
                late.style.height = '320px';
                panel.querySelector(`.ica--tpanel-agent[data-agent-id="${upperId}"] .ica--tpanel-agent-body`).append(late);
                await nextFrame();
                await nextFrame();
                probe.finger(panel.scrollTop + 30);
                await nextFrame();
                await nextFrame();
                const droppedWrites = probe.writes.length;
                probe.dropWrites = false;
                window.__gesture.end(fingerTarget, 63);
                await new Promise(resolve => setTimeout(resolve, 1200));
                await nextFrame();
                await nextFrame();
                probe.recording = false;
                return {
                    droppedWrites,
                    settledError: Math.round((targetTop() - (beforeGrowth - 30)) * 10) / 10,
                    overflowAnchor: panel.style.getPropertyValue('overflow-anchor'),
                };
            }, { targetId: cardId(prefix, TARGET_INDEX), upperId: cardId(prefix, 3) });
            console.log(`[steady drop ${label}]`, JSON.stringify(result));
            // Where the browser anchors natively nothing is dropped; otherwise the held shift lands after the touch.
            expect(Math.abs(result.settledError)).toBeLessThanOrEqual(2);
        } finally {
            await cleanUp(page, context, prefix);
        }
    });
}
