import { jest } from '@jest/globals';

function installFakeDom() {
    class FakeElement {
        constructor(tag) {
            this.tagName = String(tag).toUpperCase();
            this.attributes = new Map();
            this.dataset = {};
            this.children = [];
            this.parentNode = null;
            this.listeners = new Map();
            this.hidden = false;
            this.disabled = false;
            this.className = '';
            this._text = '';
        }

        get textContent() {
            if (this.children.length === 0) return this._text;
            return this._text + this.children.map(c => c.textContent).join('');
        }

        set textContent(value) {
            this._text = String(value ?? '');
            this.children = [];
        }

        get firstElementChild() {
            return this.children[0] || null;
        }

        setAttribute(name, value) {
            const v = String(value);
            this.attributes.set(name, v);
            if (name === 'class') this.className = v;
            if (name === 'hidden') this.hidden = true;
            if (name === 'disabled') this.disabled = true;
            if (name.startsWith('data-')) {
                const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
                this.dataset[key] = v;
            }
        }

        getAttribute(name) {
            if (name === 'class') return this.className || null;
            return this.attributes.has(name) ? this.attributes.get(name) : null;
        }

        removeAttribute(name) {
            this.attributes.delete(name);
            if (name === 'hidden') this.hidden = false;
            if (name === 'disabled') this.disabled = false;
        }

        hasAttribute(name) {
            return this.attributes.has(name);
        }

        append(...nodes) {
            for (const node of nodes) {
                if (node == null || node === false) continue;
                if (typeof node === 'string') {
                    this._text += node;
                } else {
                    node.parentNode = this;
                    this.children.push(node);
                }
            }
        }

        prepend(node) {
            node.parentNode = this;
            this.children.unshift(node);
        }

        remove() {
            if (!this.parentNode) return;
            this.parentNode.children = this.parentNode.children.filter(child => child !== this);
            this.parentNode = null;
        }

        replaceChildren(...nodes) {
            this.children = [];
            this._text = '';
            this.append(...nodes);
        }

        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }

        click() {
            if (this.disabled) return;
            for (const fn of this.listeners.get('click') || []) fn({ target: this });
        }

        matches(selector) {
            if (selector.startsWith('.')) {
                const cls = selector.slice(1);
                return this.className.split(/\s+/).includes(cls);
            }
            const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
            if (attrMatch) return this.getAttribute(attrMatch[1]) === attrMatch[2];
            return this.tagName === selector.toUpperCase();
        }

        querySelector(selector) {
            for (const child of this.children) {
                if (child.matches(selector)) return child;
                const found = child.querySelector(selector);
                if (found) return found;
            }
            return null;
        }
    }

    global.Node = FakeElement;
    global.document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => String(text ?? ''),
        createDocumentFragment: () => new FakeElement('fragment'),
    };
}

describe('Boxes & Kitties live working status card', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        installFakeDom();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('renders step label, 20 s / 60 s / 300 s cues, and template button', async () => {
        const {
            createWorkingCard,
            WORKING_SLOW_MS,
            WORKING_TEMPLATE_MS,
            WORKING_STALL_MS,
        } = await import('../public/scripts/boxes-and-kitties/components/working.js');

        expect(WORKING_SLOW_MS).toBe(20_000);
        expect(WORKING_TEMPLATE_MS).toBe(60_000);
        expect(WORKING_STALL_MS).toBe(300_000);

        let skipped = 0;
        const now = Date.now();
        const card = createWorkingCard({
            label: 'Writing what happens',
            onTemplate: () => { skipped += 1; },
        });
        card.setActive(true, { label: 'Writing what happens', startedAt: now });

        expect(card.element.hidden).toBe(false);
        expect(card.element.querySelector('.bk-working-label').textContent).toBe('Writing what happens');
        expect(card.element.querySelector('.bk-working-cue').hidden).toBe(true);

        // At 20 seconds: calm "Still working..." cue
        jest.advanceTimersByTime(20_000);
        expect(card.element.querySelector('.bk-working-cue').hidden).toBe(false);
        expect(card.element.querySelector('.bk-working-cue').textContent).toContain('Still working');

        // At 60 seconds: calm cue offering the house template
        jest.advanceTimersByTime(40_000);
        expect(card.element.querySelector('.bk-working-cue').textContent).toContain('house template');

        // Clicking "Use the house template" invokes handler
        const btn = card.element.querySelector('.bk-working-template');
        expect(btn).toBeTruthy();
        btn.click();
        expect(skipped).toBe(1);

        // Retry phase shows clear retry detail
        card.setProgress({ label: 'Writing what happens', phase: 'retrying', attempt: 2, startedAt: now });
        expect(card.element.querySelector('.bk-working-detail').textContent).toBe('Retrying with the model (attempt 2)');
        expect(card.element.querySelector('.bk-working-again').textContent).toBe('Retrying (attempt 2)');
        expect(card.element.dataset.bkRetrying).toBe('true');

        // The phase label comes back when the retry ends.
        card.setProgress({ label: 'Writing what happens', phase: 'calling', startedAt: now });
        expect(card.element.querySelector('.bk-working-again').textContent).toBe('');
        expect(card.element.dataset.bkRetrying).toBeUndefined();

        card.setActive(false);
        expect(card.element.hidden).toBe(true);
        card.destroy();
    });

    test('hides cat artwork face when kittyless is enabled', async () => {
        const { createWorkingCard } = await import('../public/scripts/boxes-and-kitties/components/working.js');
        const card = createWorkingCard({
            label: 'Writing the opening scene',
            gm: { sprites: { thinking: 'img/boxes-and-kitties/gm-beau-thinking.webp' } },
            kittyless: true,
        });
        expect(card.element.querySelector('.bk-working-face')).toBeNull();
        card.destroy();
    });

    test('P0-8 the face follows the outfit the story froze', async () => {
        const { createWorkingCard } = await import('../public/scripts/boxes-and-kitties/components/working.js');
        const base = { sprites: { thinking: 'img/boxes-and-kitties/core/gm-beau-neutral.webp' } };
        const outfit = { sprites: { thinking: 'api/boxes-and-kitties/art/asset/gm-beau-cyberpunk-thinking' } };
        const card = createWorkingCard({ label: 'Writing...', gm: base });
        const row = card.element.querySelector('.bk-working-row');
        const face = () => row.querySelector('.bk-working-face');
        expect(face().querySelector('img').getAttribute('src')).toContain('gm-beau-neutral');
        card.setFace(outfit);
        expect(face().querySelector('img').getAttribute('src')).toContain('gm-beau-cyberpunk-thinking');
        expect(row.children[0]).toBe(face());
        card.setFace(null);
        expect(face()).toBeNull();
        card.setFace(outfit);
        expect(row.children[0]).toBe(face());
        card.destroy();
    });

    test('supports compact status-strip mode without embedding prose inside the card', async () => {
        const { createWorkingCard } = await import('../public/scripts/boxes-and-kitties/components/working.js');
        const card = createWorkingCard({ label: 'Writing...' });
        card.setActive(true);
        card.setCompact(true);
        expect(card.element.getAttribute('data-bk-compact')).toBe('true');
        expect(card.element.className).toContain('bk-working-compact');
        expect(card.element.querySelector('.bk-live-story')).toBeNull();
        card.setCompact(false);
        expect(card.element.getAttribute('data-bk-compact')).toBeNull();
        card.destroy();
    });
});
