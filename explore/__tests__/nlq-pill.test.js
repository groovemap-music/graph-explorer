import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent } from '@testing-library/dom';
import { NlqPill } from '../static/js/nlq-pill.js';

describe('NlqPill', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
    });

    it('mounts a collapsed pill by default', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        const el = document.querySelector('[data-testid="nlq-pill-collapsed"]');
        expect(el).not.toBeNull();
        expect(el.textContent).toContain('Ask the graph');
    });

    it('shows keyboard hint', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        const kbd = document.querySelector('[data-testid="nlq-pill-collapsed"] kbd');
        expect(kbd).not.toBeNull();
        expect(kbd.textContent).toMatch(/⌘K|Ctrl\+K/);
    });

    // A phone or tablet has no keyboard to press the shortcut on (re-judge F20).
    describe('on a touch screen', () => {
        let realMatchMedia;
        beforeEach(() => {
            realMatchMedia = window.matchMedia;
        });
        afterEach(() => {
            window.matchMedia = realMatchMedia;
        });

        const answer = (touch) => {
            window.matchMedia = vi.fn((query) => ({ matches: touch && /pointer: coarse|hover: none/.test(query), media: query }));
        };

        it('leaves the keyboard hint out', () => {
            answer(true);
            const pill = new NlqPill({ mountId: 'nlqPillMount' });
            pill.mount();
            const el = document.querySelector('[data-testid="nlq-pill-collapsed"]');
            expect(el.textContent).toContain('Ask the graph');
            expect(el.querySelector('kbd')).toBeNull();
        });

        it('keeps it for a mouse, even on a screen that also takes touch', () => {
            window.matchMedia = vi.fn((query) => ({ matches: /pointer: coarse/.test(query), media: query }));
            const pill = new NlqPill({ mountId: 'nlqPillMount' });
            pill.mount();
            expect(document.querySelector('[data-testid="nlq-pill-collapsed"] kbd')).not.toBeNull();
        });

        it('keeps it where the browser cannot say', () => {
            window.matchMedia = undefined;
            const pill = new NlqPill({ mountId: 'nlqPillMount' });
            pill.mount();
            expect(document.querySelector('[data-testid="nlq-pill-collapsed"] kbd')).not.toBeNull();
        });
    });
});

describe('NlqPill interactions', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
    });

    it('expands on pill click', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        document.querySelector('[data-testid="nlq-pill-collapsed"]').click();
        expect(pill.state).toBe('expanded');
        expect(document.querySelector('[data-testid="nlq-pill-expanded"]')).not.toBeNull();
    });

    it('expands on ⌘K', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        fireEvent.keyDown(document, { key: 'k', metaKey: true });
        expect(pill.state).toBe('expanded');
    });

    it('expands on ? when no input focused', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        fireEvent.keyDown(document, { key: '?' });
        expect(pill.state).toBe('expanded');
    });

    it('does NOT expand on ? when an input is focused', () => {
        const other = document.createElement('input');
        other.id = 'other';
        document.body.appendChild(other);
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        other.focus();
        fireEvent.keyDown(other, { key: '?' });
        expect(pill.state).toBe('collapsed');
    });

    it('collapses on Esc', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(pill.state).toBe('collapsed');
    });
});

describe('NlqPill submit via Enter key', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
        localStorage.clear();
    });

    it('calls onSubmit when Enter is pressed in the input', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.expand();
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        input.value = 'test query';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(onSubmit).toHaveBeenCalledWith('test query');
    });

    it('does NOT call onSubmit when Enter is pressed with empty input', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.expand();
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        input.value = '   ';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it('renders expanded card without suggestions when fetchSuggestions is null', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount', fetchSuggestions: null });
        pill.mount();
        pill.expand();
        const card = document.querySelector('[data-testid="nlq-pill-expanded"]');
        expect(card).not.toBeNull();
        const chips = document.querySelectorAll('[data-testid="nlq-suggestion-chip"]');
        expect(chips.length).toBe(0);
    });
});

describe('NlqPill suggestions integration', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
        localStorage.clear();
    });

    it('renders suggestions into the expanded card', async () => {
        const fetchFn = vi.fn().mockResolvedValue({ suggestions: ['Suggested Q'] });
        const pill = new NlqPill({ mountId: 'nlqPillMount', fetchSuggestions: fetchFn });
        pill.mount();
        pill.expand();
        await Promise.resolve();
        await Promise.resolve();
        const chip = document.querySelector('[data-testid="nlq-suggestion-chip"]');
        expect(chip).not.toBeNull();
    });

    it('picks a suggestion into the input on click', async () => {
        const fetchFn = vi.fn().mockResolvedValue({ suggestions: ['Suggested Q'] });
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', fetchSuggestions: fetchFn, onSubmit });
        pill.mount();
        pill.expand();
        await Promise.resolve();
        await Promise.resolve();
        document.querySelector('[data-testid="nlq-suggestion-chip"]').click();
        expect(onSubmit).toHaveBeenCalledWith('Suggested Q');
    });
});

describe('NlqPill state machine', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
        localStorage.clear();
    });

    it('setLoading renders a thinking slot and keeps the input visible', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setLoading();
        expect(pill.state).toBe('loading');
        expect(document.querySelector('[data-testid="nlq-pill-loading"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="nlq-pill-input"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="nlq-pill-answer"]')).toBeNull();
    });

    it('setAnswer renders the markdown summary and transitions to answered', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({
            summary: '**Kraftwerk** is a pioneering German band.',
            entities: [{ name: 'Kraftwerk', type: 'artist' }],
            appliedActions: [{ type: 'switch_pane', pane: 'insights' }],
            skipped: 0,
        });
        expect(pill.state).toBe('answered');
        const answer = document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(answer).not.toBeNull();
        expect(answer.querySelector('strong')).not.toBeNull();
        expect(answer.textContent).toContain('Opened Insights');
        expect(answer.textContent).not.toContain('switch_pane');
        // Input still available for follow-ups.
        expect(document.querySelector('[data-testid="nlq-pill-input"]')).not.toBeNull();
    });

    it('answered → Enter triggers onSubmit with the new follow-up query', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.expand();
        pill.setAnswer({ summary: 'first', entities: [], appliedActions: [], skipped: 0 });
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        input.value = 'follow up';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(onSubmit).toHaveBeenCalledWith('follow up');
    });

    it('undo button appears only when appliedActions is non-empty AND onUndo is supplied', () => {
        const onUndo = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onUndo });
        pill.mount();
        pill.expand();
        pill.setAnswer({ summary: 'done', entities: [], appliedActions: ['switch_pane'], skipped: 0 });
        const btn = document.querySelector('[data-testid="nlq-answer-undo"]');
        expect(btn).not.toBeNull();
        btn.click();
        expect(onUndo).toHaveBeenCalledTimes(1);
    });

    it('undo button is absent when no actions were applied', () => {
        const onUndo = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onUndo });
        pill.mount();
        pill.expand();
        pill.setAnswer({ summary: 'done', entities: [], appliedActions: [], skipped: 0 });
        expect(document.querySelector('[data-testid="nlq-answer-undo"]')).toBeNull();
    });

    it('close button collapses and renders a receipt when an answer exists', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({
            summary: 'Anjunabeats has the most trance releases.',
            entities: [],
            appliedActions: [],
            skipped: 0,
        });
        document.querySelector('[data-testid="nlq-pill-close"]').click();
        expect(pill.state).toBe('collapsed');
        const receipt = document.querySelector('[data-testid="nlq-pill-receipt"]');
        expect(receipt).not.toBeNull();
        expect(receipt.textContent).toContain('Anjunabeats');
    });

    it('no receipt is rendered on first collapse when no answer has been set', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.collapse();
        expect(document.querySelector('[data-testid="nlq-pill-receipt"]')).toBeNull();
    });

    it('receipt dismiss clears the stored answer so it does not return', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({ summary: 'done', entities: [], appliedActions: [], skipped: 0 });
        pill.collapse();
        document.querySelector('[data-testid="nlq-pill-receipt-dismiss"]').click();
        expect(document.querySelector('[data-testid="nlq-pill-receipt"]')).toBeNull();
        pill.expand();
        pill.collapse();
        expect(document.querySelector('[data-testid="nlq-pill-receipt"]')).toBeNull();
    });

    it('receipt body click reopens the pill directly in answered state', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({ summary: 'the answer', entities: [], appliedActions: [], skipped: 0 });
        pill.collapse();
        document.querySelector('[data-testid="nlq-pill-receipt-open"]').click();
        expect(pill.state).toBe('answered');
        expect(document.querySelector('[data-testid="nlq-pill-answer"]')).not.toBeNull();
    });

    it('ignores a second submit while a query is still loading, so only one stream is ever started', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.expand();
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        input.value = 'show Radiohead';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(onSubmit).toHaveBeenCalledTimes(1);

        // Simulate the caller putting the pill into loading state for the
        // in-flight request, then a re-entrant submit attempt while it spins.
        pill.setLoading();
        const loadingInput = document.querySelector('[data-testid="nlq-pill-input"]');
        loadingInput.value = 'switch to trends';
        loadingInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

        expect(onSubmit).toHaveBeenCalledTimes(1);
        expect(pill.state).toBe('loading');
    });

    it('disables the input while loading so a second stream cannot be raced in', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setLoading();
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        expect(input.disabled).toBe(true);
    });

    it('allows a follow-up submit once the pill has left the loading state', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.expand();
        pill.setLoading();
        pill.setAnswer({ summary: 'done', entities: [], appliedActions: [], skipped: 0 });

        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        expect(input.disabled).toBe(false);
        input.value = 'follow up';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(onSubmit).toHaveBeenCalledWith('follow up');
    });

    it('Esc collapses from loading and from answered', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setLoading();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(pill.state).toBe('collapsed');

        pill.expand();
        pill.setAnswer({ summary: 'x', entities: [], appliedActions: [], skipped: 0 });
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(pill.state).toBe('collapsed');
    });

    it('lists an action that failed with its reason, beside the ones applied (gm-graph-explorer-nufl)', () => {
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({
            summary: 'x',
            appliedActions: ['switch_pane'],
            skipped: 1,
            failed: [{ type: 'filter_graph', reason: 'the graph can be filtered by year only, not by genre' }],
        });
        const log = document.querySelector('.nlq-action-log').textContent;
        expect(log).toBe('✓ Switched view • ✗ Could not filter the graph (the graph can be filtered by year only, not by genre)');
    });

    it('shows follow-up chips for the answer they came with, and not for the next one', () => {
        const onSubmit = vi.fn();
        const pill = new NlqPill({ mountId: 'nlqPillMount', onSubmit });
        pill.mount();
        pill.setLoading();
        pill.setFollowups(['First?', '  ', 'Second?', 'Third?', 'Fourth?']);
        pill.setAnswer({ summary: 'x', appliedActions: ['suggest_followups'] });

        const chips = [...document.querySelectorAll('[data-testid="nlq-followup-chip"]')];
        expect(chips.map((c) => c.textContent)).toEqual(['First?', 'Second?', 'Third?']);
        chips[1].click();
        expect(onSubmit).toHaveBeenCalledWith('Second?');

        pill.setLoading();
        pill.setAnswer({ summary: 'y' });
        expect(document.querySelectorAll('[data-testid="nlq-followup-chip"]')).toHaveLength(0);
    });
});

// A fixed element is placed against the layout viewport, which on a phone can be bigger than what
// is on screen (pinch zoom, the on-screen keyboard, a page laid out wider than the screen). The
// pill follows the visual viewport instead (gm-graph-explorer-uklb).
describe('NlqPill follows the visual viewport', () => {
    function fakeViewport(rect) {
        const viewport = new EventTarget();
        Object.assign(viewport, rect);
        vi.stubGlobal('visualViewport', viewport);
        return viewport;
    }

    function placement(root) {
        const style = root.style;
        return {
            left: style.getPropertyValue('--nlq-viewport-left'),
            top: style.getPropertyValue('--nlq-viewport-top'),
            width: style.getPropertyValue('--nlq-viewport-width'),
            height: style.getPropertyValue('--nlq-viewport-height'),
        };
    }

    beforeEach(() => {
        document.body.replaceChildren();
        const mount = document.createElement('div');
        mount.id = 'nlqPillMount';
        document.body.appendChild(mount);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('places the pill on the visual viewport when it mounts', () => {
        fakeViewport({ offsetLeft: 0, offsetTop: 0, width: 390, height: 844 });
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        const root = document.querySelector('.nlq-pill-root');
        expect(root.classList.contains('nlq-pill-root--visual')).toBe(true);
        expect(placement(root)).toEqual({ left: '0px', top: '0px', width: '390px', height: '844px' });
    });

    it('moves with the visual viewport when the keyboard opens or the page is zoomed', () => {
        const viewport = fakeViewport({ offsetLeft: 0, offsetTop: 0, width: 390, height: 844 });
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        const root = document.querySelector('.nlq-pill-root');

        // The on-screen keyboard takes the bottom of the screen.
        viewport.height = 508;
        viewport.dispatchEvent(new Event('resize'));
        expect(placement(root)).toEqual({ left: '0px', top: '0px', width: '390px', height: '508px' });

        // Zoomed in and panned: the visible part starts inside the page.
        Object.assign(viewport, { offsetLeft: 120, offsetTop: 300, width: 195, height: 422 });
        viewport.dispatchEvent(new Event('scroll'));
        expect(placement(root)).toEqual({ left: '120px', top: '300px', width: '195px', height: '422px' });

        // Re-rendering the pill keeps the placement.
        pill.expand();
        expect(root.classList.contains('nlq-pill-root--visual')).toBe(true);
        expect(placement(root).top).toBe('300px');
    });

    it('keeps the plain fixed placement where there is no visual viewport API', () => {
        vi.stubGlobal('visualViewport', undefined);
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        const root = document.querySelector('.nlq-pill-root');
        expect(root.classList.contains('nlq-pill-root--visual')).toBe(false);
        expect(placement(root).top).toBe('');
    });
});
