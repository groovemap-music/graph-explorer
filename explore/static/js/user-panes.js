/**
 * UserPanes — manages Collection, Wantlist, Recommendations panes
 * and the Discogs OAuth connect flow.
 *
 * Depends on: window.apiClient (api-client.js), window.authManager (auth.js)
 */
class UserPanes {
    /**
     * How long a dismissed or hidden recommendation stays in the DOM while it
     * collapses, in milliseconds. Kept just longer than the CSS transition so
     * the row is gone the moment the animation finishes.
     */
    static OUTCOME_COLLAPSE_MS = 180;

    constructor() {
        this._state = new window.UserPaneState();
        this._state.exposeOn(this);
    }

    destroy() {
        this._copyEvidence?.destroy();
        this._state.invalidateRequests();
        if (this._discogsOAuthMessageHandler) {
            window.removeEventListener('message', this._discogsOAuthMessageHandler);
            this._discogsOAuthMessageHandler = null;
        }
        this._discogsOAuthState = null;
        this._tasteCache = null;
        this._tasteLoading = false;
    }

    resetForAccountChange() {
        this._copyEvidence?.destroy();
        this._state.resetForAccountChange();
        if (this._discogsOAuthMessageHandler) {
            window.removeEventListener('message', this._discogsOAuthMessageHandler);
            this._discogsOAuthMessageHandler = null;
        }
        for (const id of ['collectionBody', 'wantlistBody', 'recommendationsBody', 'collectionStats', 'tasteStrip', 'gapsBody', 'missingPreview']) {
            document.getElementById(id)?.replaceChildren();
        }
        for (const id of ['collectionLoading', 'wantlistLoading', 'recommendationsLoading', 'gapsLoading']) {
            document.getElementById(id)?.classList.remove('active');
        }
        document.getElementById('navGaps')?.classList.add('hidden');
        this.clearDiscogsNotice();
    }

    _isCurrentOwnerRequest(token, generation) {
        return token === window.authManager?.getToken?.() && generation === this._ownerGeneration;
    }

    // ------------------------------------------------------------------ //
    // Collection pane
    // ------------------------------------------------------------------ //

    async loadCollection(reset = false) {
        const token = window.authManager.getToken();
        if (!token) return;
        this._copyEvidence?.destroy();
        if (reset) this._collectionOffset = 0;

        const loading = document.getElementById('collectionLoading');
        const body = document.getElementById('collectionBody');
        if (loading) loading.classList.add('active');

        const requestId = ++this._collectionReqId;
        const ownerGeneration = this._ownerGeneration;
        const requestOffset = this._collectionOffset;
        try {
            const data = await window.apiClient.getUserCollection(token, this._pageSize, requestOffset);
            // A newer request has since been issued — discard this stale response.
            if (requestId !== this._collectionReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            if (!data) {
                this._renderCollectionEmpty(body, 'Failed to load collection.');
                return;
            }
            this._collectionTotal = data.total;
            this._renderCollectionList(body, data);
        } catch {
            // A network-level fetch rejection (offline, DNS, CORS) — not an
            // HTTP error status — still needs to surface the same failure
            // state instead of leaving the pane blank/stale.
            if (requestId === this._collectionReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) this._renderCollectionEmpty(body, 'Failed to load collection.');
        } finally {
            if (requestId === this._collectionReqId && this._isCurrentOwnerRequest(token, ownerGeneration) && loading) loading.classList.remove('active');
        }
    }

    _renderCollectionList(container, data) {
        if (!container) return;
        container.replaceChildren();

        if (!data.releases || data.releases.length === 0) {
            this._renderCollectionEmpty(container, 'Your collection is empty. Sync your Discogs collection first.');
            return;
        }

        const wrap = this._buildReleaseTable(
            'My Collection',
            'album',
            data.releases,
            data.total,
            this._collectionOffset,
            'collectionRefreshBtn',
            (page) => {
                this._collectionOffset = page * this._pageSize;
                this.loadCollection();
            },
            data.has_more,
        );
        container.appendChild(wrap);
    }

    _renderCollectionEmpty(container, msg) {
        if (!container) return;
        container.replaceChildren();
        const div = document.createElement('div');
        div.className = 'user-pane-empty';
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined icon-3x mb-3';
        icon.textContent = 'album';
        const p = document.createElement('p');
        p.textContent = msg;
        div.append(icon, p);
        container.appendChild(div);
    }

    // ------------------------------------------------------------------ //
    // Wantlist pane
    // ------------------------------------------------------------------ //

    async loadWantlist(reset = false) {
        const token = window.authManager.getToken();
        if (!token) return;
        if (reset) this._wantlistOffset = 0;

        const loading = document.getElementById('wantlistLoading');
        const body = document.getElementById('wantlistBody');
        if (loading) loading.classList.add('active');

        const requestId = ++this._wantlistReqId;
        const ownerGeneration = this._ownerGeneration;
        const requestOffset = this._wantlistOffset;
        try {
            const data = await window.apiClient.getUserWantlist(token, this._pageSize, requestOffset);
            // A newer request has since been issued — discard this stale response.
            if (requestId !== this._wantlistReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            if (!data) {
                this._renderWantlistEmpty(body, 'Failed to load wantlist.');
                return;
            }
            this._wantlistTotal = data.total;
            this._renderWantlistList(body, data);
        } catch {
            // A network-level fetch rejection (offline, DNS, CORS) — not an
            // HTTP error status — still needs to surface the same failure
            // state instead of leaving the pane blank/stale.
            if (requestId === this._wantlistReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) this._renderWantlistEmpty(body, 'Failed to load wantlist.');
        } finally {
            if (requestId === this._wantlistReqId && this._isCurrentOwnerRequest(token, ownerGeneration) && loading) loading.classList.remove('active');
        }
    }

    _renderWantlistList(container, data) {
        if (!container) return;
        container.replaceChildren();

        if (!data.releases || data.releases.length === 0) {
            this._renderWantlistEmpty(container, 'Your wantlist is empty. Sync your Discogs wantlist first.');
            return;
        }

        const wrap = this._buildReleaseTable(
            'My Wantlist',
            'favorite',
            data.releases,
            data.total,
            this._wantlistOffset,
            'wantlistRefreshBtn',
            (page) => {
                this._wantlistOffset = page * this._pageSize;
                this.loadWantlist();
            },
            data.has_more,
        );
        container.appendChild(wrap);
    }

    _renderWantlistEmpty(container, msg) {
        if (!container) return;
        container.replaceChildren();
        const div = document.createElement('div');
        div.className = 'user-pane-empty';
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined icon-3x mb-3';
        icon.textContent = 'favorite';
        const p = document.createElement('p');
        p.textContent = msg;
        div.append(icon, p);
        container.appendChild(div);
    }

    // ------------------------------------------------------------------ //
    // Recommendations pane
    // ------------------------------------------------------------------ //

    async loadRecommendations() {
        const token = window.authManager.getToken();
        if (!token) return;

        const loading = document.getElementById('recommendationsLoading');
        const body = document.getElementById('recommendationsBody');
        if (loading) loading.classList.add('active');

        const requestId = ++this._recommendationsReqId;
        const ownerGeneration = this._ownerGeneration;

        try {
            const data = await window.apiClient.getUserRecommendations(token, 50);
            if (requestId !== this._recommendationsReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            this._renderRecommendations(body, data);
        } catch {
            // A network-level fetch rejection — _renderRecommendations already
            // renders the "failed to load" state for a null/falsy data value.
            if (requestId === this._recommendationsReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) this._renderRecommendations(body, null);
        } finally {
            if (requestId === this._recommendationsReqId && this._isCurrentOwnerRequest(token, ownerGeneration) && loading) loading.classList.remove('active');
        }
    }

    _renderRecommendations(container, data) {
        if (!container) return;
        container.replaceChildren();

        // apiClient returns null on a non-ok HTTP response (server/network error),
        // which is distinct from a genuinely empty recommendations array — conflating
        // the two misdirects the user into "sync your collection" when the real
        // problem is a backend error.
        if (!data) {
            const errored = document.createElement('div');
            errored.className = 'user-pane-empty';
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined icon-3x mb-3';
            icon.textContent = 'error_outline';
            const msg = document.createElement('p');
            msg.textContent = 'Failed to load recommendations. Please try again.';
            errored.append(icon, msg);
            container.appendChild(errored);
            return;
        }

        if (!data.recommendations || data.recommendations.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'user-pane-empty';
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined icon-3x mb-3';
            icon.textContent = 'lightbulb';
            const msg = document.createElement('p');
            msg.textContent = 'No recommendations yet. Sync your collection to get personalised suggestions.';
            empty.append(icon, msg);
            container.appendChild(empty);
            return;
        }

        const intro = document.createElement('p');
        intro.className = 'text-text-mid text-sm mb-2';
        intro.textContent = `${data.recommendations.length} releases you might like`;
        container.appendChild(intro);

        data.recommendations.forEach(r => {
            const item = document.createElement('div');
            item.className = 'recommendation-item';
            // The impression the API issued for this item is what an outcome is
            // attributed to, and gm_id says what was recommended. Both ride on
            // the rendered row so a handler never re-reads the response.
            if (r.impression_id) item.dataset.impressionId = r.impression_id;
            if (r.gm_id) item.dataset.gmId = r.gm_id;

            const info = document.createElement('div');
            const title = document.createElement('div');
            title.className = 'release-list-title';
            if (r.artist) {
                const link = document.createElement('a');
                link.href = '#';
                link.textContent = r.title || '(Unknown title)';
                link.addEventListener('click', (e) => {
                    e.preventDefault();
                    // Fire and forget, before navigating: the post is never
                    // awaited, so the click-through cannot stall on it.
                    this._emitOutcome('recommendation.opened', r);
                    if (window.exploreApp) {
                        window.exploreApp._setSearchType('artist');
                        window.exploreApp.currentQuery = r.artist;
                        document.getElementById('searchInput').value = r.artist;
                        window.exploreApp._switchPane('explore');
                        window.exploreApp._loadExplore(r.artist, 'artist');
                    }
                });
                title.appendChild(link);
            } else {
                title.textContent = r.title || '(Unknown title)';
            }
            const meta = document.createElement('div');
            meta.className = 'release-list-meta';
            meta.textContent = [r.artist, r.year].filter(Boolean).join(' · ');
            info.append(title, meta);

            const score = document.createElement('div');
            score.className = 'recommendation-score';
            if (r.score !== undefined) {
                score.textContent = `${Math.round(r.score * 100)}% match`;
            }

            item.append(info, score);
            const controls = this._buildOutcomeControls(r, item);
            if (controls) item.appendChild(controls);
            container.appendChild(item);
        });
    }

    /**
     * Post one recommendation outcome event, fire and forget.
     *
     * An outcome event is telemetry, so it is never awaited and never allowed
     * to reject: a failed post must neither block the click-through it
     * accompanies nor surface an unhandled rejection. An anonymous session
     * records nothing, and so does an item the API issued no impression for —
     * there would be nothing to attribute the outcome to.
     *
     * @param {string} eventType - Outcome vocabulary term, e.g. 'recommendation.opened'
     * @param {object} rec - The recommendation item as the API returned it
     */
    _emitOutcome(eventType, rec) {
        const token = window.authManager?.getToken?.();
        if (!token) return;
        if (!rec || !rec.impression_id) return;
        if (typeof window.apiClient?.postActivityEvent !== 'function') return;
        try {
            const posted = window.apiClient.postActivityEvent(
                token, eventType, rec.impression_id, rec.gm_id ?? null,
            );
            if (posted && typeof posted.catch === 'function') posted.catch(() => {});
        } catch {
            // Best effort by design — a throwing client must not reach the caller.
        }
    }

    /**
     * Build the Save / Dismiss / Hide control row for one recommendation.
     *
     * Returns null when the row must not exist at all: an anonymous session, or
     * an item carrying no impression_id. Rendering controls that cannot record
     * anything would promise the user an effect that never happens.
     *
     * @param {object} rec - The recommendation item as the API returned it
     * @param {HTMLElement} item - The rendered row the controls act on
     * @returns {HTMLElement|null} The control row, or null when none should render
     */
    _buildOutcomeControls(rec, item) {
        const token = window.authManager?.getToken?.();
        if (!token) return null;
        if (!rec || !rec.impression_id) return null;

        const label = [rec.title, rec.artist].filter(Boolean).join(' by ') || 'this recommendation';
        const actions = document.createElement('div');
        actions.className = 'rec-outcome-actions';

        const save = this._buildOutcomeButton('save', 'bookmark_add', `Save ${label}`);
        save.addEventListener('click', () => {
            // The outcome vocabulary has no un-save term, so the saved state is
            // terminal and a repeat click records nothing.
            if (save.getAttribute('aria-pressed') === 'true') return;
            this._emitOutcome('recommendation.saved', rec);
            save.setAttribute('aria-pressed', 'true');
            save.setAttribute('aria-label', `Saved ${label}`);
            save.title = `Saved ${label}`;
            const glyph = save.querySelector('.rec-outcome-icon');
            if (glyph) glyph.textContent = 'bookmark_added';
            item.classList.add('recommendation-item--saved');
        });

        const dismiss = this._buildOutcomeButton('dismiss', 'close', `Dismiss ${label}`);
        dismiss.addEventListener('click', () => {
            this._emitOutcome('recommendation.dismissed', rec);
            this._collapseRecommendation(item);
        });

        const hide = this._buildOutcomeButton('hide', 'visibility_off', `Hide ${label}`);
        hide.addEventListener('click', () => {
            this._emitOutcome('recommendation.hidden', rec);
            this._collapseRecommendation(item);
        });

        actions.append(save, dismiss, hide);
        return actions;
    }

    /**
     * Build one outcome control as a real button so it is focusable and
     * activates on Enter and Space without any key handling of our own. The
     * glyph is aria-hidden; the accessible name comes from the aria-label.
     *
     * @param {string} action - 'save', 'dismiss' or 'hide'
     * @param {string} icon - Material symbol ligature
     * @param {string} label - Accessible name for the control
     * @returns {HTMLButtonElement}
     */
    _buildOutcomeButton(action, icon, label) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `rec-outcome-btn rec-outcome-${action}`;
        btn.dataset.outcome = action;
        btn.setAttribute('aria-label', label);
        btn.title = label;
        if (action === 'save') btn.setAttribute('aria-pressed', 'false');
        const glyph = document.createElement('span');
        glyph.className = 'material-symbols-outlined rec-outcome-icon';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = icon;
        btn.appendChild(glyph);
        return btn;
    }

    /**
     * Collapse a dismissed or hidden row and drop it from the list.
     *
     * Undo-free by design: the outcome is already recorded server side, so the
     * row is removed rather than parked behind an undo affordance. Removal is
     * on a timer rather than on `transitionend` so the row still disappears
     * where transitions never fire — reduced motion, a hidden pane, jsdom.
     *
     * @param {HTMLElement} item - The rendered row to collapse
     */
    _collapseRecommendation(item) {
        if (!item || item.dataset.collapsing === 'true') return;
        item.dataset.collapsing = 'true';
        item.classList.add('rec-outcome-collapsing');
        item.setAttribute('aria-hidden', 'true');
        item.querySelectorAll('button').forEach(btn => { btn.disabled = true; });
        setTimeout(() => item.remove(), UserPanes.OUTCOME_COLLAPSE_MS);
    }

    // ------------------------------------------------------------------ //
    // Collection stats
    // ------------------------------------------------------------------ //

    async loadCollectionStats() {
        const token = window.authManager.getToken();
        if (!token) return;
        const requestId = ++this._statsReqId;
        const ownerGeneration = this._ownerGeneration;
        try {
            const stats = await window.apiClient.getUserCollectionStats(token);
            if (requestId !== this._statsReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            this._renderCollectionStats(stats);
        } catch {
            // A network-level fetch rejection — _renderCollectionStats already
            // no-ops on a falsy stats value, leaving whatever was last rendered.
            if (requestId === this._statsReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) this._renderCollectionStats(null);
        }
    }

    _renderCollectionStats(stats) {
        const el = document.getElementById('collectionStats');
        if (!el || !stats) return;

        const total = stats.total_releases ?? stats.total ?? 0;
        const artists = stats.unique_artists ?? stats.artists ?? 0;
        const labels = stats.unique_labels ?? stats.labels ?? 0;
        const avgRating = stats.average_rating != null ? Number(stats.average_rating) : null;

        const fields = [
            { label: 'Total Items', value: typeof total === 'number' ? total.toLocaleString() : total },
            { label: 'Artists', value: typeof artists === 'number' ? artists.toLocaleString() : artists },
            { label: 'Labels', value: typeof labels === 'number' ? labels.toLocaleString() : labels },
            { label: 'Avg Rating', value: avgRating != null ? avgRating.toFixed(1) : '—', rating: avgRating },
        ];

        el.replaceChildren();
        el.className = 'stats-row';
        fields.forEach(f => {
            const card = document.createElement('div');
            card.className = 'stat-card';
            const statLabel = document.createElement('div');
            statLabel.className = 'stat-label';
            statLabel.textContent = f.label;
            const statValue = document.createElement('div');
            statValue.className = 'stat-value';
            statValue.textContent = f.value;
            if (f.rating != null) {
                const stars = document.createElement('span');
                stars.className = 'stat-stars';
                stars.appendChild(this._renderStars(f.rating));
                statValue.appendChild(stars);
            }
            card.append(statLabel, statValue);
            el.appendChild(card);
        });
    }

    // ------------------------------------------------------------------ //
    // Discogs OAuth flow
    // ------------------------------------------------------------------ //

    /**
     * The message to show for a failed Discogs authorize/verify call.
     *
     * The API's own `detail` is the message whenever it sent one: it already
     * says what went wrong and whether retrying can help ("not configured",
     * "temporarily unavailable; please try again shortly"). The fallback for a
     * response without one only suggests retrying when retrying can help: no
     * response at all, or a 5xx. A 4xx will fail the same way again.
     * @param {'authorize'|'verify'} step
     * @param {{status?: number, detail?: string|null}|null} result
     * @returns {string}
     */
    static discogsFailureMessage(step, result) {
        if (typeof result?.detail === 'string' && result.detail.trim()) return result.detail.trim();
        const what = step === 'verify'
            ? 'Discogs verification failed'
            : 'Could not start Discogs authorization';
        const status = Number(result?.status) || 0;
        if (status === 0) {
            return `${what}: the server could not be reached. Check your connection and try again.`;
        }
        if (status >= 500) {
            return `${what}: the server had a problem (HTTP ${status}). Please try again in a moment.`;
        }
        if (status === 401) {
            return `${what}: your session is no longer valid (HTTP 401). Sign in again, then reconnect Discogs.`;
        }
        if (status >= 400) {
            return `${what}: the server rejected the request (HTTP ${status}). Start the Discogs connection again from the user menu.`;
        }
        return `${what}: the server sent an unexpected response (HTTP ${status}). Start the Discogs connection again from the user menu.`;
    }

    /**
     * Show a Discogs connect failure in the page-level notice banner, which
     * sits outside every pane so it is visible wherever the user menu was
     * used. Text only: the server's detail is never parsed as HTML.
     * @param {string} message
     */
    showDiscogsNotice(message) {
        const banner = document.getElementById('discogsNoticeBanner');
        if (!banner) {
            window.alert(message);
            return;
        }
        banner.replaceChildren();

        const heading = document.createElement('p');
        heading.className = 'app-notice-heading';
        heading.textContent = 'Discogs is not connected';

        const body = document.createElement('p');
        body.className = 'app-notice-message';
        body.textContent = message;

        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'app-notice-dismiss';
        dismiss.setAttribute('aria-label', 'Dismiss the Discogs notice');
        dismiss.textContent = 'Dismiss';
        dismiss.addEventListener('click', () => this.clearDiscogsNotice());

        banner.append(heading, body, dismiss);
        banner.hidden = false;
    }

    clearDiscogsNotice() {
        const banner = document.getElementById('discogsNoticeBanner');
        if (!banner) return;
        banner.replaceChildren();
        banner.hidden = true;
    }

    async startDiscogsOAuth() {
        const token = window.authManager.getToken();
        if (!token) return;
        const ownerGeneration = this._ownerGeneration;

        this.clearDiscogsNotice();
        const result = await window.apiClient.authorizeDiscogs(token);
        if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
        const data = result?.ok ? result.data : null;
        if (!data || !data.authorize_url) {
            this.showDiscogsNotice(UserPanes.discogsFailureMessage('authorize', result));
            return;
        }

        this._discogsOAuthState = data.state;

        // When the server has a public callback registered, Discogs will redirect
        // the user back to our /oauth-discogs-callback.html page, which posts the
        // verifier code to us via window.postMessage. Otherwise we fall back to
        // the OOB modal where the user pastes the code by hand.
        const useCallback = data.callback_mode === 'callback';

        const popup = window.open(
            data.authorize_url,
            useCallback ? 'discogsOAuth' : '_blank',
            useCallback ? 'popup=yes,width=720,height=820' : 'noopener,noreferrer',
        );

        if (useCallback) {
            this._registerDiscogsOAuthMessageListener(popup, ownerGeneration);
        } else {
            Alpine.store('modals').discogsOpen = true;
        }
    }

    _registerDiscogsOAuthMessageListener(popup, ownerGeneration) {
        // Tear down any previous listener so repeated attempts don't stack up
        if (this._discogsOAuthMessageHandler) {
            window.removeEventListener('message', this._discogsOAuthMessageHandler);
            this._discogsOAuthMessageHandler = null;
        }

        const handler = async (event) => {
            if (event.origin !== window.location.origin) return;
            if (popup && event.source && event.source !== popup) return;
            const data = event.data;
            if (!data || data.type !== 'discogs-oauth') return;

            window.removeEventListener('message', handler);
            this._discogsOAuthMessageHandler = null;

            if (data.error) {
                this._discogsOAuthState = null;
                this.showDiscogsNotice(data.error === 'denied'
                    ? 'Discogs authorization was cancelled.'
                    : 'Discogs did not complete the authorization. Start the Discogs connection again from the user menu.');
                return;
            }

            const token = window.authManager.getToken();
            if (!token || !this._isCurrentOwnerRequest(token, ownerGeneration) || data.oauth_token !== this._discogsOAuthState) {
                this._discogsOAuthState = null;
                return;
            }

            const result = await window.apiClient.verifyDiscogs(token, data.oauth_token, data.oauth_verifier);
            if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            if (!result?.ok || !result.data?.connected) {
                this._discogsOAuthState = null;
                this.showDiscogsNotice(UserPanes.discogsFailureMessage('verify', result));
                return;
            }

            const status = await window.apiClient.getDiscogsStatus(token);
            if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            window.authManager.setDiscogsStatus(status);
            this._discogsOAuthState = null;
            window.authManager.notify();
        };

        this._discogsOAuthMessageHandler = handler;
        window.addEventListener('message', handler);
    }

    async submitDiscogsVerifier() {
        const token = window.authManager.getToken();
        const ownerGeneration = this._ownerGeneration;
        const verifier = document.getElementById('discogsVerifierInput')?.value?.trim();
        const errorEl = document.getElementById('discogsVerifierError');

        if (!verifier) {
            if (errorEl) { errorEl.textContent = 'Please enter the verification code.'; errorEl.classList.remove('hidden'); }
            return;
        }
        if (!this._discogsOAuthState) {
            if (errorEl) { errorEl.textContent = 'Session expired. Please start again.'; errorEl.classList.remove('hidden'); }
            return;
        }

        const submitBtn = document.getElementById('discogsVerifierSubmit');
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Connecting...'; }

        const result = await window.apiClient.verifyDiscogs(token, this._discogsOAuthState, verifier);
        if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Connect'; }

        if (!result?.ok || !result.data?.connected) {
            if (errorEl) {
                errorEl.textContent = UserPanes.discogsFailureMessage('verify', result);
                errorEl.classList.remove('hidden');
            }
            return;
        }

        // Update auth manager with new Discogs status
        const status = await window.apiClient.getDiscogsStatus(token);
        if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
        window.authManager.setDiscogsStatus(status);

        // Close modal and notify
        Alpine.store('modals').discogsOpen = false;
        this._discogsOAuthState = null;
        document.getElementById('discogsVerifierInput').value = '';
        if (errorEl) errorEl.classList.add('hidden');

        window.authManager.notify();
    }

    async disconnectDiscogs() {
        const token = window.authManager.getToken();
        if (!token) return;
        const ownerGeneration = this._ownerGeneration;
        if (!confirm('Disconnect your Discogs account?')) return;

        await window.apiClient.revokeDiscogs(token);
        if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
        window.authManager.setDiscogsStatus({ connected: false });
        this.clearTasteCache();
        window.authManager.notify();
    }

    // ------------------------------------------------------------------ //
    // Sync
    // ------------------------------------------------------------------ //

    async triggerSync() {
        const token = window.authManager.getToken();
        if (!token) return;
        const ownerGeneration = this._ownerGeneration;

        const btn = document.getElementById('syncBtn');
        if (btn) { btn.classList.add('syncing'); btn.disabled = true; }

        try {
            const result = await window.apiClient.triggerSync(token);
            if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            if (result.ok) {
                // Reload panes after a short delay to allow sync to start
                setTimeout(() => {
                    if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
                    this.loadCollection(true);
                    this.loadWantlist(true);
                    this.clearTasteCache();
                    this.loadTasteFingerprint();
                }, 2000);
            } else if (result.status === 429) {
                const msg = result.body?.message || result.body?.detail || 'Sync was triggered very recently. Please wait a moment before trying again.';
                alert(msg);
            } else if (result.status === 503) {
                alert('Sync service is not ready. Please try again in a moment.');
            } else {
                const msg = result.body?.detail || result.body?.message || 'Sync could not be started. Please try again later.';
                alert(msg);
            }
        } finally {
            if (btn) { btn.classList.remove('syncing'); btn.disabled = false; }
        }
    }

    // ------------------------------------------------------------------ //
    // Taste fingerprint strip
    // ------------------------------------------------------------------ //

    async loadTasteFingerprint() {
        const token = window.authManager.getToken();
        if (!token) return;
        const ownerGeneration = this._ownerGeneration;
        const discogsStatus = window.authManager.getDiscogsStatus();
        if (!discogsStatus?.connected) return;

        const strip = document.getElementById('tasteStrip');
        if (!strip) return;

        // Use cache if available
        if (this._tasteCache) {
            this._renderTasteStrip(this._tasteCache);
            return;
        }

        // Guard against concurrent fetches
        if (this._tasteLoading) return;
        this._tasteLoading = true;
        const requestId = ++this._tasteReqId;

        // Show loading placeholder
        strip.replaceChildren();
        const loader = document.createElement('div');
        loader.className = 'taste-strip-loading';
        strip.appendChild(loader);

        try {
            const data = await window.apiClient.getTasteFingerprint(token);
            if (requestId !== this._tasteReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            if (!data) {
                // 422 (< 10 items), 503, or error — hide strip
                strip.replaceChildren();
                return;
            }
            this._tasteCache = data;
            this._renderTasteStrip(data);
        } catch {
            if (requestId === this._tasteReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) strip.replaceChildren();
        } finally {
            if (requestId === this._tasteReqId) this._tasteLoading = false;
        }
    }

    clearTasteCache() {
        this._tasteCache = null;
    }

    _renderTasteStrip(data) {
        const strip = document.getElementById('tasteStrip');
        if (!strip) return;
        strip.replaceChildren();

        const container = document.createElement('div');
        container.className = 'taste-strip';

        // Column 1: Fingerprint stats
        const col1 = document.createElement('div');
        col1.className = 'taste-col';
        const h1 = document.createElement('div');
        h1.className = 'taste-col-header';
        h1.textContent = 'Fingerprint';
        col1.appendChild(h1);

        // Obscurity (mainstream → obscure scale with a marker)
        col1.appendChild(this._obscurityScale(data.obscurity?.score ?? null));

        // Peak decade
        const peakText = data.peak_decade != null ? `${data.peak_decade}s` : '—';
        col1.appendChild(this._tasteStat('Peak', peakText, 'blue'));

        // Taste drift
        const driftText = this._formatDrift(data.drift);
        col1.appendChild(this._tasteStat('Drift', driftText, 'green'));

        container.appendChild(col1);

        // Column 2: Heatmap
        const col2 = document.createElement('div');
        col2.className = 'taste-col';
        const h2 = document.createElement('div');
        h2.className = 'taste-col-header';
        h2.textContent = 'Heatmap';
        col2.appendChild(h2);

        if (data.heatmap && data.heatmap.length > 0) {
            col2.appendChild(this._renderHeatmapGrid(data.heatmap));
        } else {
            const empty = document.createElement('div');
            empty.className = 'taste-empty';
            empty.textContent = '—';
            col2.appendChild(empty);
        }

        container.appendChild(col2);

        // Column 3: Blind spots + download
        const col3 = document.createElement('div');
        col3.className = 'taste-col';
        const h3 = document.createElement('div');
        h3.className = 'taste-col-header';
        h3.textContent = 'Blind Spots';
        col3.appendChild(h3);

        if (data.blind_spots && data.blind_spots.length > 0) {
            data.blind_spots.forEach(spot => {
                const item = document.createElement('div');
                item.className = 'taste-blindspot-item';
                const name = document.createElement('span');
                name.className = 'taste-blindspot-name';
                name.textContent = spot.genre;
                const count = document.createElement('span');
                count.className = 'taste-blindspot-count';
                count.textContent = `${spot.artist_overlap} artists`;
                item.append(name, count);
                col3.appendChild(item);
            });
        } else {
            const empty = document.createElement('div');
            empty.className = 'taste-empty';
            empty.textContent = 'No blind spots found';
            col3.appendChild(empty);
        }

        // Download button
        const dlBtn = document.createElement('button');
        dlBtn.className = 'taste-download-btn';
        const dlIcon = document.createElement('span');
        dlIcon.className = 'material-symbols-outlined mr-1';
        dlIcon.textContent = 'download';
        dlBtn.append(dlIcon, 'Download Taste Card');
        dlBtn.addEventListener('click', () => this._downloadTasteCard(dlBtn));
        col3.appendChild(dlBtn);

        container.appendChild(col3);
        strip.appendChild(container);
    }

    _tasteStat(label, value, colorClass) {
        const row = document.createElement('div');
        row.className = 'taste-stat';
        const labelEl = document.createElement('span');
        labelEl.className = 'taste-stat-label';
        labelEl.textContent = label;
        const valueEl = document.createElement('span');
        valueEl.className = `taste-stat-value ${colorClass}`;
        valueEl.textContent = value;
        row.append(labelEl, valueEl);
        return row;
    }

    // Obscurity tiers (mainstream → obscure). Boundary inclusive on the upper
    // tier. Keep in sync with api/taste_card.py (_OBSCURITY_TIERS).
    _obscurityTier(score) {
        if (score >= 0.75) return { name: 'Deep Cuts', color: 'var(--scale-4)' };
        if (score >= 0.5) return { name: 'Obscure', color: 'var(--scale-3)' };
        if (score >= 0.25) return { name: 'Eclectic', color: 'var(--scale-2)' };
        return { name: 'Mainstream', color: 'var(--scale-1)' };
    }

    _obscurityScale(score) {
        const wrap = document.createElement('div');
        wrap.className = 'taste-obscurity';

        const head = document.createElement('div');
        head.className = 'taste-obscurity-head';
        const label = document.createElement('span');
        label.className = 'taste-obscurity-label';
        label.textContent = 'Obscurity';
        const value = document.createElement('span');
        value.className = 'taste-obscurity-value';
        head.append(label, value);
        wrap.appendChild(head);

        if (score == null) {
            value.textContent = '—';
            return wrap;
        }

        const s = Math.max(0, Math.min(1, score));
        const tier = this._obscurityTier(s);
        value.textContent = `${tier.name} · ${Math.round(score * 100)}%`;
        value.style.color = tier.color;

        const track = document.createElement('div');
        track.className = 'taste-obscurity-track';
        const marker = document.createElement('div');
        marker.className = 'taste-obscurity-marker';
        marker.style.left = `${s * 100}%`;
        marker.style.borderColor = tier.color;
        marker.style.boxShadow = `0 0 8px ${tier.color}`;
        track.appendChild(marker);
        wrap.appendChild(track);

        const ends = document.createElement('div');
        ends.className = 'taste-obscurity-ends';
        const lo = document.createElement('span');
        lo.textContent = 'Mainstream';
        const hi = document.createElement('span');
        hi.textContent = 'Obscure';
        ends.append(lo, hi);
        wrap.appendChild(ends);

        return wrap;
    }

    _formatDrift(drift) {
        if (!drift || drift.length === 0) return '—';
        const first = drift[0]?.top_genre || '—';
        const last = drift[drift.length - 1]?.top_genre || '—';
        if (first === last) return `${first} (consistent)`;
        return `${first} → ${last}`;
    }

    _renderHeatmapGrid(cells) {
        // Group by genre, sort by total count desc, take top 5
        const genreTotals = {};
        cells.forEach(c => {
            genreTotals[c.genre] = (genreTotals[c.genre] || 0) + c.count;
        });
        const topGenres = Object.entries(genreTotals)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(e => e[0]);

        // Compute max count only from displayed genres for accurate color scaling
        const topGenreSet = new Set(topGenres);
        let maxCount = 0;
        cells.forEach(c => {
            if (topGenreSet.has(c.genre) && c.count > maxCount) maxCount = c.count;
        });

        // Collect unique decades, sorted
        const decades = [...new Set(cells.map(c => c.decade))].sort((a, b) => a - b);

        // Build lookup: genre+decade -> count
        const lookup = {};
        cells.forEach(c => { lookup[`${c.genre}-${c.decade}`] = c.count; });

        // CSS grid: first col = genre label, rest = decade columns
        const grid = document.createElement('div');
        grid.className = 'taste-heatmap-grid';
        grid.style.gridTemplateColumns = `60px repeat(${decades.length}, 1fr)`;

        // Header row
        const corner = document.createElement('div');
        grid.appendChild(corner);
        decades.forEach(d => {
            const hdr = document.createElement('div');
            hdr.className = 'taste-heatmap-header';
            hdr.textContent = `${d}s`;
            grid.appendChild(hdr);
        });

        // Data rows
        topGenres.forEach(genre => {
            const label = document.createElement('div');
            label.className = 'taste-heatmap-label';
            label.textContent = genre;
            label.title = genre;
            grid.appendChild(label);

            decades.forEach(decade => {
                const count = lookup[`${genre}-${decade}`] || 0;
                const cell = document.createElement('div');
                cell.className = 'taste-heatmap-cell';
                const opacity = maxCount > 0 ? count / maxCount : 0;
                if (count === 0) {
                    cell.style.background = 'var(--inner-bg)';
                } else {
                    cell.style.background = `color-mix(in srgb, var(--cyan-500) ${Math.round(Math.max(0.15, opacity) * 100)}%, transparent)`;
                }
                cell.title = `${genre} ${decade}s: ${count}`;
                grid.appendChild(cell);
            });
        });

        return grid;
    }

    async _downloadTasteCard(btn) {
        const token = window.authManager.getToken();
        if (!token) return;
        const ownerGeneration = this._ownerGeneration;

        const resetBtn = () => {
            btn.disabled = false;
            btn.replaceChildren();
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined mr-1';
            icon.textContent = 'download';
            btn.append(icon, 'Download Taste Card');
        };

        btn.disabled = true;
        btn.textContent = 'Downloading...';

        let blob;
        try {
            blob = await window.apiClient.getTasteCard(token);
        } catch {
            // A network-level fetch rejection — treat exactly like the
            // null-return failure path below so the button always recovers.
            blob = null;
        }
        if (!this._isCurrentOwnerRequest(token, ownerGeneration)) return;
        if (!blob) {
            btn.textContent = 'Download failed';
            setTimeout(resetBtn, 2000);
            return;
        }

        const url = URL.createObjectURL(blob);
        try {
            const a = document.createElement('a');
            a.href = url;
            a.download = 'taste-card.svg';
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 100);
        }
        resetBtn();
    }

    // ------------------------------------------------------------------ //
    // Gap analysis — "What am I missing?"
    // ------------------------------------------------------------------ //

    _gapOffset = 0;
    _gapTotal = 0;
    _gapEntityType = null;
    _gapEntityId = null;
    // Selected media filter ids — canonical family ids and/or medium ids, sent
    // as repeated `media` params.
    _gapMedia = [];
    _gapExcludeWantlist = false;
    // { families: [{id, count}], mediums: [{id, label, family, count}] } from
    // /api/collection/media, fetched once per session.
    _gapMediaTaxonomy = null;

    async loadGapAnalysis(entityType, entityId, reset = false) {
        const token = window.authManager.getToken();
        if (!token) return;

        this._gapEntityType = entityType;
        this._gapEntityId = entityId;
        if (reset) this._gapOffset = 0;

        const previewRequest = this._loadMissingPreview(entityType, entityId, token);

        // Switch to the gaps pane
        const paneLinks = document.querySelectorAll('.nav-link');
        paneLinks.forEach(l => l.classList.remove('active'));
        document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
        const gapsPane = document.getElementById('gapsPane');
        if (gapsPane) gapsPane.classList.add('active');
        const navGaps = document.getElementById('navGaps');
        if (navGaps) {
            navGaps.classList.remove('hidden');
            const link = navGaps.querySelector('.nav-link');
            if (link) link.classList.add('active');
        }

        const loading = document.getElementById('gapsLoading');
        const body = document.getElementById('gapsBody');
        if (loading) loading.classList.add('active');

        const requestId = ++this._gapReqId;
        const ownerGeneration = this._ownerGeneration;
        const requestOffset = this._gapOffset;
        try {
            // Load the collection's media taxonomy for the filter (once)
            if (!this._gapMediaTaxonomy) {
                const mediaData = await window.apiClient.getCollectionMedia(token);
                if (requestId !== this._gapReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
                this._gapMediaTaxonomy = {
                    families: mediaData?.families || [],
                    mediums: mediaData?.mediums || [],
                };
            }

            const data = await window.apiClient.getCollectionGaps(token, entityType, entityId, {
                limit: this._pageSize,
                offset: requestOffset,
                media: this._gapMedia,
                excludeWantlist: this._gapExcludeWantlist,
            });
            if (requestId !== this._gapReqId || !this._isCurrentOwnerRequest(token, ownerGeneration)) return;
            // A newer request has since been issued — discard this stale response.
            if (requestId !== this._gapReqId) return;
            if (!data) {
                this._renderGapsEmpty(body, 'Failed to load gap analysis.');
                return;
            }
            this._gapTotal = data.pagination?.total || 0;
            this._renderGaps(body, data);
        } catch {
            // A network-level fetch rejection (offline, DNS, CORS) — not an
            // HTTP error status — still needs to surface the same failure
            // state instead of leaving the pane blank/stale.
            if (requestId === this._gapReqId && this._isCurrentOwnerRequest(token, ownerGeneration)) this._renderGapsEmpty(body, 'Failed to load gap analysis.');
        } finally {
            if (requestId === this._gapReqId && this._isCurrentOwnerRequest(token, ownerGeneration) && loading) loading.classList.remove('active');
            await previewRequest;
        }
    }

    async _loadMissingPreview(kind, target, token) {
        let container = document.getElementById('missingPreview');
        if (!container) {
            container = document.createElement('section');
            container.id = 'missingPreview';
            document.getElementById('gapsBody')?.before(container);
        }
        container.setAttribute('aria-label', 'Transient Missing preview');
        container.setAttribute('aria-live', 'polite');
        container.setAttribute('role', 'status');
        const requestId = ++this._previewReqId;
        const generation = this._ownerGeneration;
        const current = () => requestId === this._previewReqId && this._isCurrentOwnerRequest(token, generation);
        container.textContent = 'Loading scoped preview…';
        if (!['artist', 'label'].includes(kind)) {
            container.textContent = 'Scoped preview is unavailable for this target. Artist and label targets are supported.';
            return;
        }
        try {
            const result = await window.apiClient.previewMissing(token, kind, target);
            if (!current()) return;
            if (!result?.ok || !result.body?.preview) {
                container.textContent = [401, 403].includes(result?.status)
                    ? 'Scoped preview access denied. Sign in with an authorized session.'
                    : result?.status === 503 ? 'Scoped preview sources are unavailable.' : 'Scoped preview could not be loaded. Try again.';
                return;
            }
            this._renderMissingPreview(container, result.body, kind, target);
        } catch {
            if (current()) container.textContent = 'Scoped preview could not be loaded. Try again.';
        }
    }

    _renderMissingPreview(container, data, kind, target) {
        container.replaceChildren();
        const add = (tag, value) => {
            const element = document.createElement(tag);
            element.textContent = value;
            container.appendChild(element);
        };
        const preview = data.preview;
        const counts = preview.denominator_evidence || {};
        const sources = data.sources || {};
        const complete = counts.denominator_complete === true && counts.ownership_complete === true
            && Number.isInteger(counts.denominator) && counts.denominator > 0
            && Number.isInteger(counts.owned) && counts.owned >= 0
            && Number.isInteger(counts.missing) && counts.missing >= 0
            && counts.owned + counts.missing === counts.denominator
            && Number.isFinite(counts.completion_fraction) && counts.completion_fraction >= 0 && counts.completion_fraction <= 1
            && Math.abs(counts.completion_fraction - counts.owned / counts.denominator) < 1e-9
            && ['ownership_review', 'needs_review', 'unknown_excluded'].every(name => counts[name] === 0)
            && ['catalog', 'aliases', 'ownership'].every(name => sources[name]?.status === 'observed'
                && sources[name]?.truncated === false && sources[name]?.version != null);
        add('h4', 'Transient scoped preview');
        add('p', `Discogs ${kind} ${target} · native edition units, not physical copies. Unfiltered artist/label scope; media, year, country, label ancestry and work controls are unsupported. Wantlist hiding applies only to the gap list.`);
        add('p', complete ? 'Complete declared scope.' : 'Partial or unknown scope. Whole-catalog completion is unknown.');
        add('p', `Known eligible native editions: ${counts.denominator ?? 'unknown'} · Owned: ${counts.owned ?? 'unknown'} · Missing: ${counts.missing ?? 'unknown'} · Ownership review: ${counts.ownership_review ?? 'unknown'} · Needs review: ${counts.needs_review ?? 'unknown'} · Excluded: ${counts.excluded ?? 'unknown'}`);
        if (counts.denominator === 0) add('p', 'No eligible editions observed in this projection. This does not establish that nothing is missing.');
        if (complete) add('p', `Completion: ${Math.round(counts.completion_fraction * 100)}%`);
        add('p', `Scope basis: ${data.scope_basis || 'unknown'} · Consistency: ${data.consistency || 'unknown'} · Co-release policy: ${data.co_release_policy || 'unknown'}`);
        add('p', `Catalog read reference: ${preview.catalog_snapshot_id || 'unknown'} · Collection read reference: ${preview.collection_snapshot_id || 'unknown'}. Read windows are independent, not a shared snapshot.`);
        for (const name of ['catalog', 'aliases', 'ownership']) {
            const source = sources[name] || {};
            add('p', `${name}: ${source.status || 'unknown'} · version: ${source.version ?? 'unknown'} · read window: ${source.started_at || 'unknown'} to ${source.finished_at || 'unknown'} · truncation: ${source.truncated === true ? 'yes' : source.truncated === false ? 'no' : 'unknown'}${source.limit != null ? ` · limit: ${source.limit}` : ''}`);
        }
    }

    _renderGaps(container, data) {
        if (!container) return;
        container.replaceChildren();

        // Summary header
        const summary = document.createElement('div');
        summary.className = 'gap-summary';

        const entityInfo = document.createElement('div');
        entityInfo.className = 'gap-entity-info';
        const entityIconName = data.entity?.type === 'artist' ? 'person' : data.entity?.type === 'label' ? 'sell' : 'album';
        const entityTitle = document.createElement('h4');
        entityTitle.className = 'gap-entity-title';
        const titleIcon = document.createElement('span');
        titleIcon.className = 'material-symbols-outlined mr-2';
        titleIcon.textContent = entityIconName;
        entityTitle.append(titleIcon, data.entity?.name || 'Unknown');
        entityInfo.appendChild(entityTitle);

        const statsRow = document.createElement('div');
        statsRow.className = 'stats-row gap-stats-row';

        const fields = [
            { label: 'List projection total', value: data.summary?.total || 0 },
            { label: 'List projection owned', value: data.summary?.owned || 0 },
            { label: 'List projection missing', value: data.summary?.missing || 0 },
        ];
        fields.forEach(f => {
            const card = document.createElement('div');
            card.className = 'stat-card';
            const statLabel = document.createElement('div');
            statLabel.className = 'stat-label';
            statLabel.textContent = f.label;
            const statValue = document.createElement('div');
            statValue.className = 'stat-value';
            statValue.textContent = typeof f.value === 'number' ? f.value.toLocaleString() : f.value;
            card.append(statLabel, statValue);
            statsRow.appendChild(card);
        });

        summary.append(entityInfo, statsRow);
        container.appendChild(summary);

        const listScope = document.createElement('p');
        listScope.textContent = 'Gap list projection: the filters below affect this list only, not preview eligibility or counts.';
        container.appendChild(listScope);

        // Filters bar
        const filtersBar = document.createElement('div');
        filtersBar.className = 'gap-filters';

        // Media filter — a native multi-select grouped by family, so a whole
        // family or an individual medium can be picked, and both keyboard and
        // screen-reader navigation come from the platform control.
        const mediaFilter = this._buildGapMediaFilter();
        if (mediaFilter) filtersBar.appendChild(mediaFilter);

        // Exclude wantlist toggle
        const wantlistLabel = document.createElement('label');
        wantlistLabel.className = 'gap-filter-toggle';
        const wantlistCheckbox = document.createElement('input');
        wantlistCheckbox.type = 'checkbox';
        wantlistCheckbox.checked = this._gapExcludeWantlist;
        wantlistCheckbox.addEventListener('change', () => {
            this._gapExcludeWantlist = wantlistCheckbox.checked;
            this._gapOffset = 0;
            this.loadGapAnalysis(this._gapEntityType, this._gapEntityId);
        });
        wantlistLabel.append(wantlistCheckbox, ' Hide wantlisted');
        filtersBar.appendChild(wantlistLabel);

        container.appendChild(filtersBar);

        // Results table. An empty result set describes the *current* filter
        // selection, not a failed load — the filter bar (and the media
        // selection it holds) must stay on screen and usable so the user can
        // clear it to see the rest of the collection. Append the notice
        // rather than routing through _renderGapsEmpty, which clears the
        // whole container.
        if (!data.results || data.results.length === 0) {
            container.appendChild(this._buildEmptyNotice('No missing releases in this list projection with the current filters. Catalog and ownership completeness are not established.'));
            return;
        }

        const wrap = this._buildGapTable(
            data.results,
            data.pagination?.total || 0,
            this._gapOffset,
            (page) => {
                this._gapOffset = page * this._pageSize;
                this.loadGapAnalysis(this._gapEntityType, this._gapEntityId);
            },
            data.pagination?.has_more || false,
        );
        container.appendChild(wrap);
    }

    /**
     * Display name for a media family id, via the shared taxonomy helper.
     * @param {string} id - Canonical family id
     * @returns {string} Family label
     */
    _mediaFamilyLabel(id) {
        return window.mediaTaxonomy?.familyLabel(id) || id || '';
    }

    /**
     * Display name for a medium id. Labels are owned by the collection media
     * endpoint; an id the endpoint never listed falls back to a humanized form.
     * @param {string} id - Canonical medium id
     * @returns {string} Medium label
     */
    _mediaMediumLabel(id) {
        const mediums = this._gapMediaTaxonomy?.mediums || [];
        const match = mediums.find(m => m && m.id === id);
        return match?.label || window.mediaTaxonomy?.humanize(id) || id || '';
    }

    _buildMediaOption(value, label, count) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = typeof count === 'number' ? `${label} (${count.toLocaleString()})` : label;
        if (this._gapMedia.includes(value)) opt.selected = true;
        return opt;
    }

    /**
     * Build the family-grouped media multi-select. Each family contributes an
     * `<optgroup>` whose first entry selects the whole family and whose
     * remaining entries select one medium each — so "everything on vinyl" and
     * "only 12-inch vinyl" are both one click, and either can be combined with
     * a selection from another family.
     * @returns {HTMLElement|null} Filter control, or null when the collection has no media
     */
    _buildGapMediaFilter() {
        const families = this._gapMediaTaxonomy?.families || [];
        if (!families.length) return null;

        const mediums = this._gapMediaTaxonomy?.mediums || [];
        const byFamily = new Map();
        mediums.forEach(m => {
            if (!m || !m.family) return;
            if (!byFamily.has(m.family)) byFamily.set(m.family, []);
            byFamily.get(m.family).push(m);
        });

        const wrap = document.createElement('label');
        wrap.className = 'gap-media-filter';
        const caption = document.createElement('span');
        caption.className = 'gap-filter-label';
        caption.textContent = 'Media';
        wrap.appendChild(caption);

        const select = document.createElement('select');
        select.className = 'form-input-dark gap-media-select';
        select.multiple = true;
        // A single-family collection (one option, or one plus a couple of
        // mediums) would otherwise collapse to a one-row scroll box; clamp to
        // at least two visible rows so the control still reads as a list.
        select.size = Math.max(2, Math.min(8, families.length + mediums.length));
        // Wrapping <label> would otherwise fold the hint span's text below
        // into this select's accessible name (native label association pulls
        // in all descendant text). aria-label pins the name to just "Media";
        // the hint is still exposed via aria-describedby.
        select.setAttribute('aria-label', 'Media');
        select.setAttribute('aria-describedby', 'gapMediaHint');

        families.forEach(family => {
            const group = document.createElement('optgroup');
            const familyName = this._mediaFamilyLabel(family.id);
            group.label = familyName;
            group.appendChild(this._buildMediaOption(family.id, `All ${familyName}`, family.count));
            (byFamily.get(family.id) || []).forEach(medium => {
                group.appendChild(this._buildMediaOption(medium.id, medium.label || this._mediaMediumLabel(medium.id), medium.count));
            });
            select.appendChild(group);
        });

        select.addEventListener('change', () => {
            this._gapMedia = Array.from(select.selectedOptions).map(opt => opt.value);
            this._gapOffset = 0;
            this.loadGapAnalysis(this._gapEntityType, this._gapEntityId);
        });
        wrap.appendChild(select);

        const hint = document.createElement('span');
        hint.className = 'gap-filter-hint';
        hint.id = 'gapMediaHint';
        hint.textContent = 'Select none for all media';
        wrap.appendChild(hint);
        return wrap;
    }

    /**
     * Media cell for one release row: canonical media grouped by family, with
     * the raw provider format strings kept only as a fallback for a row that
     * carries no media block.
     * @param {Object} release - Gap-analysis release row
     * @returns {HTMLTableCellElement} The populated cell
     */
    _buildGapMediaCell(release) {
        const td = document.createElement('td');
        const items = Array.isArray(release.media?.items) ? release.media.items : [];

        if (!items.length) {
            (release.formats || []).forEach(f => {
                const badge = document.createElement('span');
                badge.className = 'genre-badge';
                badge.textContent = f;
                td.appendChild(badge);
            });
            return td;
        }

        // Family order follows the block's already-sorted `families` list, so
        // two releases holding the same media always read in the same order.
        const ordered = [];
        const push = (family) => {
            if (family && !ordered.includes(family)) ordered.push(family);
        };
        (Array.isArray(release.media.families) ? release.media.families : []).forEach(push);
        items.forEach(item => push(item.family));

        ordered.forEach(family => {
            const familyItems = items.filter(item => item.family === family);
            if (!familyItems.length) return;
            const group = document.createElement('span');
            group.className = 'media-family-group';
            group.dataset.mediaFamily = family;
            const familyName = this._mediaFamilyLabel(family);
            familyItems.forEach(item => {
                const badge = document.createElement('span');
                badge.className = 'genre-badge media-badge';
                const qty = Number(item.qty) > 1 ? ` ×${item.qty}` : '';
                badge.textContent = `${familyName} · ${this._mediaMediumLabel(item.medium)}${qty}`;
                group.appendChild(badge);
            });
            td.appendChild(group);
        });

        return td;
    }

    _buildGapTable(releases, total, offset, onPageChange, hasMore) {
        const currentPage = Math.floor(offset / this._pageSize);
        const totalPages = Math.ceil(total / this._pageSize);
        const showFrom = offset + 1;
        const showTo = offset + releases.length;

        const wrap = document.createElement('div');
        wrap.className = 'release-table-wrap';

        // Header
        const header = document.createElement('div');
        header.className = 'release-table-header';
        const titleArea = document.createElement('div');
        titleArea.className = 'release-table-title';
        const titleCount = document.createElement('span');
        titleCount.className = 'title-count';
        titleCount.textContent = `Showing ${showFrom.toLocaleString()}\u2013${showTo.toLocaleString()} of ${total.toLocaleString()} missing`;
        titleArea.appendChild(titleCount);
        header.appendChild(titleArea);
        wrap.appendChild(header);

        // Table
        const scrollWrap = document.createElement('div');
        scrollWrap.className = 'release-table-scroll';
        const table = document.createElement('table');
        table.className = 'release-table';

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['Title', 'Artist', 'Label', 'Year', 'Media', 'Genre', 'Status'].forEach(col => {
            const th = document.createElement('th');
            th.textContent = col;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        releases.forEach(r => {
            const tr = document.createElement('tr');

            const tdTitle = document.createElement('td');
            tdTitle.className = 'release-list-title';
            tdTitle.textContent = r.title || '(Unknown title)';

            const tdArtist = document.createElement('td');
            tdArtist.textContent = r.artist || '';

            const tdLabel = document.createElement('td');
            tdLabel.textContent = r.label || '';

            const tdYear = document.createElement('td');
            tdYear.className = 'cell-year';
            tdYear.textContent = r.year || '';

            const tdMedia = this._buildGapMediaCell(r);

            const tdGenre = document.createElement('td');
            const genres = r.genres || [];
            if (genres[0]) {
                const badge = document.createElement('span');
                badge.className = 'genre-badge';
                badge.textContent = genres[0];
                tdGenre.appendChild(badge);
            }

            const tdStatus = document.createElement('td');
            if (r.on_wantlist) {
                const badge = document.createElement('span');
                badge.className = 'ownership-badge in-wantlist';
                const icon = document.createElement('span');
                icon.className = 'material-symbols-outlined mr-1';
                icon.textContent = 'favorite';
                badge.append(icon, 'Wanted');
                tdStatus.appendChild(badge);
            }

            tr.append(tdTitle, tdArtist, tdLabel, tdYear, tdMedia, tdGenre, tdStatus);
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        scrollWrap.appendChild(table);
        wrap.appendChild(scrollWrap);

        // Pagination
        if (total > this._pageSize) {
            const pag = this._buildPagination(currentPage, totalPages, onPageChange);
            wrap.appendChild(pag);
        }

        return wrap;
    }

    _renderGapsEmpty(container, msg) {
        if (!container) return;
        container.replaceChildren();
        container.appendChild(this._buildEmptyNotice(msg));
    }

    /**
     * Build the "nothing to show" notice markup shared by a genuine load
     * failure (_renderGapsEmpty, which replaces the whole pane) and an empty
     * result set under the current filters (_renderGaps, which appends this
     * below the still-live filter bar).
     * @param {string} msg - Notice text
     * @returns {HTMLDivElement} The notice element
     */
    _buildEmptyNotice(msg) {
        const div = document.createElement('div');
        div.className = 'user-pane-empty';
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined icon-3x mb-3';
        icon.textContent = 'check_circle';
        const p = document.createElement('p');
        p.textContent = msg;
        div.append(icon, p);
        return div;
    }

    // ------------------------------------------------------------------ //
    // Helpers
    // ------------------------------------------------------------------ //

    // ------------------------------------------------------------------ //
    // Shared table builder
    // ------------------------------------------------------------------ //

    async _openCollectionCopies(release, wrap) {
        this._copyEvidence?.destroy();
        wrap.querySelector('.collection-copy-detail')?.remove();
        const container = document.createElement('section');
        container.className = 'collection-copy-detail';
        wrap.appendChild(container);
        if (!release.gm_item_id) {
            container.textContent = 'Physical copies unavailable. Native item identity is unknown.';
            return;
        }
        const generation = this._ownerGeneration;
        const token = window.authManager.getToken();
        const evidence = new window.CopyEvidence({ container, api: window.apiClient, auth: window.authManager,
            isCurrent: () => this._isCurrentOwnerRequest(token, generation),
            onSelection: copy => {
                container.querySelector('.copy-record')?.remove();
                if (!copy) return;
                const record = document.createElement('button');
                record.type = 'button'; record.className = 'copy-record'; record.textContent = 'Record an observation';
                record.addEventListener('click', () => evidence.openForm());
                container.appendChild(record);
            },
        });
        this._copyEvidence = evidence;
        await evidence.loadItem(release.gm_item_id);
    }

    _buildReleaseTable(title, iconClass, releases, total, offset, refreshBtnId, onPageChange, hasMore) {
        const currentPage = Math.floor(offset / this._pageSize);
        const totalPages = Math.ceil(total / this._pageSize);
        const showFrom = offset + 1;
        const showTo = offset + releases.length;

        const wrap = document.createElement('div');
        wrap.className = 'release-table-wrap';

        // Header
        const header = document.createElement('div');
        header.className = 'release-table-header';

        const titleArea = document.createElement('div');
        titleArea.className = 'release-table-title';

        const titleIcon = document.createElement('span');
        titleIcon.className = 'title-icon';
        const titleIconI = document.createElement('span');
        titleIconI.className = 'material-symbols-outlined';
        titleIconI.textContent = iconClass;
        titleIcon.appendChild(titleIconI);

        const titleH5 = document.createElement('h5');
        titleH5.textContent = title;

        const titleCount = document.createElement('span');
        titleCount.className = 'title-count';
        titleCount.textContent = `Showing ${showFrom.toLocaleString()}\u2013${showTo.toLocaleString()} of ${total.toLocaleString()}`;

        titleArea.append(titleIcon, titleH5, titleCount);

        const actions = document.createElement('div');
        actions.className = 'release-table-actions';

        const refreshBtn = document.createElement('button');
        refreshBtn.className = 'btn-refresh btn-sync';
        refreshBtn.id = refreshBtnId;
        const refreshIcon = document.createElement('span');
        refreshIcon.className = 'material-symbols-outlined';
        refreshIcon.textContent = 'refresh';
        refreshBtn.append(refreshIcon, ' Refresh');

        actions.appendChild(refreshBtn);
        header.append(titleArea, actions);
        wrap.appendChild(header);

        // Scrollable table area
        const scrollWrap = document.createElement('div');
        scrollWrap.className = 'release-table-scroll';

        const table = document.createElement('table');
        table.className = 'release-table';

        // thead
        const thead = document.createElement('thead');
        const headerRow = document.createElement('tr');
        const sortIconStyle = 'font-size:0.6rem;opacity:0.5';
        [
            { cls: 'col-artist sortable', text: 'Artist', sort: true },
            { cls: 'col-title sortable', text: 'Release Title', sort: true },
            { cls: 'col-label', text: 'Label', sort: false },
            { cls: 'col-year', text: 'Year', sort: false },
            { cls: 'col-genre', text: 'Genre / Style', sort: false },
            { cls: 'col-rating', text: 'Rating', sort: false },
        ].forEach(col => {
            const th = document.createElement('th');
            th.className = col.cls;
            th.textContent = col.text + ' ';
            if (col.sort) {
                const sortIcon = document.createElement('span');
                sortIcon.className = 'material-symbols-outlined';
                sortIcon.style.cssText = sortIconStyle;
                sortIcon.textContent = 'arrow_drop_down';
                th.appendChild(sortIcon);
            }
            headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);

        // tbody
        const tbody = document.createElement('tbody');
        releases.forEach(r => {
            const tr = document.createElement('tr');

            // Every body cell carries the same column class as its header: the widths and the
            // narrow-screen hiding in the CSS key off these classes, so a cell without one drifts.
            const tdArtist = document.createElement('td');
            tdArtist.className = 'col-artist';
            tdArtist.textContent = r.artist || '—';

            const tdTitle = document.createElement('td');
            tdTitle.className = 'release-list-title col-title';
            tdTitle.textContent = r.title || '(Unknown title)';
            if (refreshBtnId === 'collectionRefreshBtn') {
                const detail = document.createElement('button');
                detail.type = 'button';
                detail.className = 'collection-copy-open';
                detail.textContent = 'Physical copies';
                detail.setAttribute('aria-label', `Physical copies of ${r.title || 'this release'}`);
                detail.addEventListener('click', () => this._openCollectionCopies(r, wrap));
                tdTitle.appendChild(detail);
            }

            const tdLabel = document.createElement('td');
            tdLabel.className = 'col-label';
            tdLabel.textContent = r.label || '';

            const tdYear = document.createElement('td');
            tdYear.className = 'cell-year col-year';
            tdYear.textContent = r.year || '';

            const tdGenre = document.createElement('td');
            tdGenre.className = 'col-genre';
            const genres = r.genres || [];
            const styles = r.styles || [];
            // Show first genre, or first style if no genre
            const tag = genres[0] || styles[0];
            if (tag) {
                const badge = document.createElement('span');
                badge.className = genres[0] ? 'genre-badge' : 'genre-badge style-badge';
                badge.textContent = tag;
                tdGenre.appendChild(badge);
            }

            const tdRating = document.createElement('td');
            tdRating.className = 'col-rating';
            if (r.rating && r.rating > 0) {
                const ratingSpan = document.createElement('span');
                ratingSpan.className = 'star-rating';
                ratingSpan.appendChild(this._renderStars(r.rating));
                tdRating.appendChild(ratingSpan);
            } else {
                const dashSpan = document.createElement('span');
                dashSpan.className = 'star-rating-dash';
                dashSpan.textContent = '\u2014';
                tdRating.appendChild(dashSpan);
            }

            tr.append(tdArtist, tdTitle, tdLabel, tdYear, tdGenre, tdRating);
            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        scrollWrap.appendChild(table);
        wrap.appendChild(scrollWrap);

        // Pagination
        if (total > this._pageSize) {
            const pag = this._buildPagination(currentPage, totalPages, onPageChange);
            wrap.appendChild(pag);
        }

        return wrap;
    }

    _buildPagination(currentPage, totalPages, onPageChange) {
        const div = document.createElement('div');
        div.className = 'pane-pagination';

        const info = document.createElement('span');
        info.className = 'page-info';
        info.textContent = `Page ${currentPage + 1} of ${totalPages}`;

        const buttons = document.createElement('div');
        buttons.className = 'page-buttons';

        // Previous arrow
        const prevBtn = document.createElement('button');
        prevBtn.className = 'page-btn';
        const prevIcon = document.createElement('span');
        prevIcon.className = 'material-symbols-outlined';
        prevIcon.textContent = 'chevron_left';
        prevBtn.appendChild(prevIcon);
        prevBtn.disabled = currentPage === 0;
        prevBtn.addEventListener('click', () => onPageChange(currentPage - 1));
        buttons.appendChild(prevBtn);

        // Page numbers
        const pages = this._getPageNumbers(currentPage, totalPages);
        pages.forEach(p => {
            if (p === '...') {
                const ellipsis = document.createElement('span');
                ellipsis.className = 'page-ellipsis';
                ellipsis.textContent = '...';
                buttons.appendChild(ellipsis);
            } else {
                const btn = document.createElement('button');
                btn.className = 'page-btn' + (p === currentPage ? ' active' : '');
                btn.textContent = p + 1;
                btn.addEventListener('click', () => onPageChange(p));
                buttons.appendChild(btn);
            }
        });

        // Next arrow
        const nextBtn = document.createElement('button');
        nextBtn.className = 'page-btn';
        const nextIcon = document.createElement('span');
        nextIcon.className = 'material-symbols-outlined';
        nextIcon.textContent = 'chevron_right';
        nextBtn.appendChild(nextIcon);
        nextBtn.disabled = currentPage >= totalPages - 1;
        nextBtn.addEventListener('click', () => onPageChange(currentPage + 1));
        buttons.appendChild(nextBtn);

        div.append(info, buttons);
        return div;
    }

    _getPageNumbers(current, total) {
        if (total <= 5) return Array.from({ length: total }, (_, i) => i);
        const pages = [];
        pages.push(0);
        if (current > 2) pages.push('...');
        for (let i = Math.max(1, current - 1); i <= Math.min(total - 2, current + 1); i++) {
            pages.push(i);
        }
        if (current < total - 3) pages.push('...');
        pages.push(total - 1);
        return pages;
    }

    _renderStars(rating) {
        const frag = document.createDocumentFragment();
        const rounded = Math.round(rating);
        for (let i = 1; i <= 5; i++) {
            const star = document.createElement('span');
            star.className = i <= rounded ? 'material-symbols-outlined' : 'material-symbols-outlined star-empty';
            star.textContent = 'star';
            frag.appendChild(star);
        }
        return frag;
    }

}

// Global instance (created after DOM ready in app.js)
window.UserPanes = UserPanes;
