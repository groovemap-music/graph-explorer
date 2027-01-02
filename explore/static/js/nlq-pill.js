/**
 * Global floating Ask pill — conversation surface.
 *
 * State machine:
 *   collapsed → expanded → loading → answered → collapsed
 *
 * The pill is a single fixed-position widget that stays open while the user
 * converses with the graph. Submitting transitions the SAME card through
 * loading and into answered; the input stays visible so follow-ups are one
 * Enter away. On collapse, if an answer exists the pill renders a small
 * "last answer" receipt above the collapsed button — clicking it reopens the
 * full answer.
 */

import { renderSummary } from './nlq-markdown.js';
import { NlqSuggestions } from './nlq-suggestions.js';
import { describeApplied, describeFailed, describePending } from './nlq-action-words.js';

const RECEIPT_MAX_CHARS = 64;
const FOLLOWUPS_MAX = 3;

export class NlqPill {
    constructor({
        mountId = 'nlqPillMount',
        fetchSuggestions = null,
        getContext = () => ({ pane: 'explore' }),
        onSubmit = null,
        onUndo = null,
        onEntityClick = null,
        onLogin = null,
    } = {}) {
        this.mountId = mountId;
        this.fetchSuggestions = fetchSuggestions;
        this.getContext = getContext;
        this.onSubmit = onSubmit;
        this.onUndo = onUndo;
        this.onEntityClick = onEntityClick;
        this.onLogin = onLogin;
        this.state = 'collapsed';
        this.root = null;
        this._lastAnswer = null;
        this._pendingInputValue = '';
        // Follow-up questions the answer's suggest_followups action offered. Actions are applied
        // before the answer arrives, so they wait here until setAnswer shows them.
        this._pendingFollowups = [];
        // The question in flight, or null.
        this.pendingQuestion = null;
    }

    /** Which refusal is shown in place of an answer: 'login', 'ready', 'limit', or null. */
    get refusalKind() {
        return this._lastAnswer?.kind ?? null;
    }

    mount() {
        const mount = document.getElementById(this.mountId);
        if (!mount) return;
        this.root = document.createElement('div');
        this.root.className = 'nlq-pill-root';
        // Stays in the page while the card is redrawn around it: a screen reader announces a change
        // to a live region, not a region that appears with its text already in it.
        this._live = document.createElement('div');
        this._live.className = 'nlq-pill-live';
        this._live.setAttribute('role', 'status');
        this._live.setAttribute('data-testid', 'nlq-pill-live');
        this.root.appendChild(this._live);
        mount.appendChild(this.root);
        this._followVisualViewport();
        this._render();
        this._bindGlobalKeys();
    }

    /**
     * Keep the pill on the part of the page that is on screen. A fixed element is placed against the
     * layout viewport, and on a phone that can be bigger than the visual one (pinch zoom, the
     * on-screen keyboard, a page wider than the screen), which leaves a bottom-pinned pill out of
     * sight. The visual viewport's offset and size go into CSS properties that nlq-pill.css places
     * the pill with.
     */
    _followVisualViewport() {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const place = () => {
            const style = this.root.style;
            style.setProperty('--nlq-viewport-left', `${viewport.offsetLeft}px`);
            style.setProperty('--nlq-viewport-top', `${viewport.offsetTop}px`);
            style.setProperty('--nlq-viewport-width', `${viewport.width}px`);
            style.setProperty('--nlq-viewport-height', `${viewport.height}px`);
        };
        place();
        this.root.classList.add('nlq-pill-root--visual');
        viewport.addEventListener('resize', place);
        viewport.addEventListener('scroll', place);
    }

    _bindGlobalKeys() {
        document.addEventListener('keydown', (e) => {
            const target = e.target;
            const inInput = target && target.matches && target.matches('input, textarea, [contenteditable]');
            const insidePill = target && this.root && this.root.contains(target);
            if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                this.expand();
            } else if (e.key === '?' && !inInput) {
                e.preventDefault();
                this.expand();
            } else if (e.key === 'Escape' && this.state !== 'collapsed') {
                if (inInput && !insidePill) return;
                e.preventDefault();
                this.collapse();
            }
        });
    }

    expand() {
        if (this.state === 'expanded' || this.state === 'loading' || this.state === 'answered') {
            return;
        }
        if (this.refusalKind === 'login') {
            // Still waiting on a login: say so, rather than show the question with no reason.
            this.reopenLastAnswer();
            return;
        }
        this.state = 'expanded';
        this._render();
        this._focusInput();
    }

    collapse() {
        if (this.state === 'collapsed') return;
        this.state = 'collapsed';
        // A refused question was never answered, so closing the card does not throw it away.
        if (!this.refusalKind) this._pendingInputValue = '';
        this._render();
    }

    /**
     * Offer follow-up questions under the answer being prepared (the suggest_followups action).
     * Each one is a chip that asks it.
     * @param {string[]} queries
     */
    setFollowups(queries) {
        this._pendingFollowups = (queries || [])
            .filter((q) => typeof q === 'string' && q.trim())
            .map((q) => q.trim())
            .slice(0, FOLLOWUPS_MAX);
    }

    /** Show that `question` is being answered. Returns its id, for isWaitingFor. */
    setLoading(question = null) {
        // An update for the answer before this one must never land on a newer question.
        this._answerId = (this._answerId || 0) + 1;
        this.pendingQuestion = question;
        this._announce('');
        this._pendingFollowups = [];
        if (this.state === 'collapsed') {
            this.state = 'expanded';
        }
        this.state = 'loading';
        this._render();
        this._focusInput();
        return this._answerId;
    }

    /** False once the question with this id has an answer, was refused, or was given back. */
    isWaitingFor(id) {
        return id === this._answerId;
    }

    /**
     * Show why a question was refused, in place of an answer. The question goes back into the input
     * unless something newer was typed there. `kind` 'login' adds a button that opens sign-in.
     */
    setRefusal({ kind, summary, question = '' }) {
        if (!this._pendingInputValue) this._pendingInputValue = question;
        this.setAnswer({ summary, kind });
        this._announce(summary);
    }

    /**
     * The visitor signed in, or out again, while a refused question waits. An open card says so; a
     * closed one only drops the refusal, and the question is in the input when it is opened.
     */
    updateLogin({ kind, summary }) {
        if (this.state !== 'answered') {
            this._lastAnswer = null;
            this._render();
            return;
        }
        const active = document.activeElement;
        // Take the focus back from the sign-in modal, which is closing, but not from anything else.
        const takeFocus = !active || active === document.body || this.root?.contains(active) || Boolean(active.closest('#authModal'));
        this._lastAnswer = { ...this._lastAnswer, kind, summary };
        this._render();
        if (takeFocus) this._focusInput();
        this._announce(summary);
    }

    _announce(text) {
        if (this._live) this._live.textContent = text;
    }

    /**
     * Show an answer. `pendingActions` are actions still waiting on their result: they read as in
     * progress. Returns the answer's id, for updateActions.
     */
    setAnswer({ summary = '', entities = [], appliedActions = [], skipped = 0, failed = [], pendingActions = [], isError = false, kind = null } = {}) {
        this._answerId = (this._answerId || 0) + 1;
        this.pendingQuestion = null;
        this._lastAnswer = {
            pendingActions: pendingActions || [],
            summary: summary || '',
            entities: entities || [],
            appliedActions: appliedActions || [],
            skipped: skipped || 0,
            failed: failed || [],
            followups: this._pendingFollowups,
            isError: Boolean(isError),
            kind,
        };
        this._pendingFollowups = [];
        this.state = 'answered';
        this._render();
        this._focusInput();
        return this._answerId;
    }

    /** Update what the answer with this id did, as its waiting actions settle. A newer answer or question wins. */
    updateActions(answerId, { appliedActions = [], skipped = 0, failed = [], pendingActions = [] } = {}) {
        if (answerId !== this._answerId || !this._lastAnswer) return;
        Object.assign(this._lastAnswer, {
            appliedActions: [...appliedActions],
            skipped,
            failed: [...failed],
            pendingActions: [...pendingActions],
        });
        if (this.state === 'answered') this._render();
    }

    clearAnswer() {
        if (this.refusalKind) this._pendingInputValue = '';
        this._lastAnswer = null;
        if (this.state === 'answered') {
            this.state = 'collapsed';
        }
        this._render();
    }

    reopenLastAnswer() {
        if (!this._lastAnswer) {
            this.expand();
            return;
        }
        this.state = 'answered';
        this._render();
        this._focusInput();
    }

    _focusInput() {
        if (!this.root) return;
        const input = this.root.querySelector('[data-testid="nlq-pill-input"]');
        if (input) input.focus();
    }

    _render() {
        if (!this.root) return;
        for (const child of [...this.root.children]) {
            if (child !== this._live) child.remove();
        }
        if (this.state === 'collapsed') {
            this._renderCollapsed();
        } else {
            this._renderCard();
        }
    }

    _renderCollapsed() {
        if (this._lastAnswer) {
            this.root.appendChild(this._buildReceipt());
        }
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.setAttribute('data-testid', 'nlq-pill-collapsed');
        pill.className = 'nlq-pill-collapsed';
        pill.addEventListener('click', () => this.expand());
        const sparkle = document.createElement('span');
        sparkle.className = 'nlq-pill-sparkle';
        sparkle.textContent = '✨';
        const label = document.createElement('span');
        label.textContent = ' Ask the graph ';
        pill.appendChild(sparkle);
        pill.appendChild(label);
        // The shortcut means nothing on a touch screen, which has no keyboard to press it on.
        if (!NlqPill._isTouchOnly()) {
            const kbd = document.createElement('kbd');
            kbd.textContent = '⌘K';
            pill.appendChild(kbd);
        }
        this.root.appendChild(pill);
    }

    /**
     * True on a device whose main input is a finger: it cannot hover and points coarsely (the same
     * test the graph hint's wording uses, app.js _graphHintText).
     * @returns {boolean}
     */
    static _isTouchOnly() {
        if (typeof window.matchMedia !== 'function') return false;
        return window.matchMedia('(pointer: coarse)').matches && window.matchMedia('(hover: none)').matches;
    }

    _buildReceipt() {
        const receipt = document.createElement('div');
        receipt.setAttribute('data-testid', 'nlq-pill-receipt');
        receipt.className = 'nlq-pill-receipt';

        const body = document.createElement('button');
        body.type = 'button';
        body.className = 'nlq-pill-receipt-body';
        body.setAttribute('data-testid', 'nlq-pill-receipt-open');
        const label = document.createElement('span');
        label.className = 'nlq-pill-receipt-label';
        label.textContent = this.refusalKind ? 'not answered:' : 'last answer:';
        const text = document.createElement('span');
        text.className = 'nlq-pill-receipt-text';
        text.textContent = this._truncateSummary(this._lastAnswer.summary);
        body.appendChild(label);
        body.appendChild(text);
        body.addEventListener('click', () => this.reopenLastAnswer());

        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'nlq-pill-receipt-dismiss';
        dismiss.setAttribute('data-testid', 'nlq-pill-receipt-dismiss');
        dismiss.setAttribute('aria-label', 'Clear last answer');
        dismiss.textContent = '×';
        dismiss.addEventListener('click', (e) => {
            e.stopPropagation();
            this.clearAnswer();
        });

        receipt.appendChild(body);
        receipt.appendChild(dismiss);
        return receipt;
    }

    _truncateSummary(raw) {
        const plain = (raw || '').replace(/[#*_`>~\-\[\]()!]/g, '').replace(/\s+/g, ' ').trim();
        if (plain.length <= RECEIPT_MAX_CHARS) return plain;
        return plain.slice(0, RECEIPT_MAX_CHARS - 1).trimEnd() + '…';
    }

    _renderCard() {
        const card = document.createElement('div');
        card.setAttribute('data-testid', 'nlq-pill-expanded');
        card.setAttribute('data-state', this.state);
        card.className = 'nlq-pill-expanded';

        const header = document.createElement('div');
        header.className = 'nlq-pill-header';

        const input = document.createElement('input');
        input.type = 'text';
        input.setAttribute('data-testid', 'nlq-pill-input');
        input.className = 'nlq-pill-input';
        input.placeholder = 'Ask anything about the music graph…';
        input.maxLength = 500;
        input.value = this._pendingInputValue || '';
        input.disabled = this.state === 'loading';
        input.addEventListener('input', () => {
            this._pendingInputValue = input.value;
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this._submitQuery(input.value);
            }
        });
        header.appendChild(input);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'nlq-pill-close';
        closeBtn.setAttribute('data-testid', 'nlq-pill-close');
        closeBtn.setAttribute('aria-label', 'Close Ask pill');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', () => this.collapse());
        header.appendChild(closeBtn);

        card.appendChild(header);

        const body = document.createElement('div');
        body.className = 'nlq-pill-body';
        card.appendChild(body);

        this.root.appendChild(card);

        if (this.state === 'expanded') {
            this._renderChips(body);
        } else if (this.state === 'loading') {
            this._renderLoading(body);
        } else if (this.state === 'answered') {
            this._renderAnswer(body);
        }
    }

    _renderChips(container) {
        const chipsContainer = document.createElement('div');
        chipsContainer.className = 'nlq-pill-chips';
        container.appendChild(chipsContainer);

        if (!this.fetchSuggestions) return;

        this._suggestions = new NlqSuggestions({
            container: chipsContainer,
            fetchFn: this.fetchSuggestions,
            onPick: (text) => {
                const input = this.root.querySelector('[data-testid="nlq-pill-input"]');
                if (input) input.value = text;
                this._pendingInputValue = text;
                this._submitQuery(text);
            },
        });
        const ctx = this.getContext();
        this._suggestions.render({ pane: ctx.pane, focus: ctx.focus, focusType: ctx.focusType });
    }

    _renderLoading(container) {
        const slot = document.createElement('div');
        slot.setAttribute('data-testid', 'nlq-pill-loading');
        slot.className = 'nlq-pill-loading-slot';
        const spinner = document.createElement('span');
        spinner.className = 'nlq-pill-spinner';
        spinner.setAttribute('role', 'status');
        const label = document.createElement('span');
        label.className = 'nlq-pill-loading-label';
        label.textContent = 'Thinking…';
        slot.appendChild(spinner);
        slot.appendChild(label);
        container.appendChild(slot);
    }

    _renderAnswer(container) {
        const answer = this._lastAnswer || { summary: '', entities: [], appliedActions: [], skipped: 0, failed: [], followups: [], isError: false };
        const slot = document.createElement('div');
        slot.setAttribute('data-testid', 'nlq-pill-answer');
        slot.className = 'nlq-answer-slot';
        if (answer.isError) slot.classList.add('nlq-answer-slot--error');
        if (answer.kind) {
            this._renderRefusal(slot, answer);
            container.appendChild(slot);
            return;
        }

        const summaryEl = document.createElement('div');
        summaryEl.className = 'nlq-answer-summary';
        renderSummary(summaryEl, answer.summary, answer.entities, this.onEntityClick);
        slot.appendChild(summaryEl);

        if ((answer.followups || []).length > 0) {
            slot.appendChild(this._buildFollowups(answer.followups));
        }

        const footer = document.createElement('div');
        footer.className = 'nlq-answer-footer';

        const log = document.createElement('span');
        log.className = 'nlq-action-log';
        // What was done, and what was not with the reason: an action that could not be applied is
        // shown as a failure, never as done and never only as a count.
        const failed = answer.failed || [];
        const entries = [
            ...(answer.appliedActions || []).map((a) => `✓ ${describeApplied(a)}`),
            ...failed.map((f) => `✗ ${describeFailed(f)}`),
            ...(answer.pendingActions || []).map((a) => `… ${describePending(a)}`),
        ];
        const uncounted = answer.skipped - failed.length;
        const skippedText = uncounted > 0 ? ` (${uncounted} action(s) skipped)` : '';
        log.textContent = entries.join(' • ') + skippedText;
        footer.appendChild(log);

        if ((answer.appliedActions || []).length > 0 && this.onUndo) {
            const undoBtn = document.createElement('button');
            undoBtn.type = 'button';
            undoBtn.setAttribute('data-testid', 'nlq-answer-undo');
            undoBtn.className = 'nlq-answer-btn';
            undoBtn.textContent = '↶ Undo';
            undoBtn.addEventListener('click', () => this.onUndo());
            footer.appendChild(undoBtn);
        }

        slot.appendChild(footer);
        container.appendChild(slot);
    }

    _renderRefusal(slot, { kind, summary }) {
        slot.dataset.kind = kind;
        const text = document.createElement('p');
        text.className = 'nlq-refusal-text';
        text.textContent = summary;
        slot.appendChild(text);
        if (kind !== 'login' || !this.onLogin) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'nlq-login-btn';
        button.setAttribute('data-testid', 'nlq-answer-login');
        button.textContent = 'Log in to ask';
        button.addEventListener('click', () => this.onLogin());
        slot.appendChild(button);
    }

    _buildFollowups(queries) {
        const row = document.createElement('div');
        row.className = 'nlq-chip-row nlq-followups';
        const heading = document.createElement('div');
        heading.className = 'nlq-chip-label';
        heading.textContent = 'Ask next';
        row.appendChild(heading);
        for (const query of queries) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'nlq-chip';
            chip.setAttribute('data-testid', 'nlq-followup-chip');
            chip.textContent = query;
            chip.addEventListener('click', () => this._submitQuery(query));
            row.appendChild(chip);
        }
        return row;
    }

    _submitQuery(query) {
        // A second submit while the first is still in flight would race two
        // independent SSE streams against the shared NlqActionApplier's single
        // undo snapshot — whichever stream resolves last silently wins,
        // corrupting the undo snapshot / displayed answer. Only one query may
        // be in flight at a time.
        if (this.state === 'loading') return;
        const trimmed = (query || '').trim();
        if (!trimmed) return;
        NlqSuggestions.addRecent(trimmed);
        this._pendingInputValue = '';
        if (this.onSubmit) this.onSubmit(trimmed);
    }
}
