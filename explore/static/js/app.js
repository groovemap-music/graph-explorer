/**
 * Get Alpine.js reactive data for a DOM element.
 * Works with Alpine v3 ($data API) and falls back to v2 (__x) for test environments.
 */
function _alpineData(el) {
    if (typeof Alpine !== 'undefined' && Alpine.$data) return Alpine.$data(el);
    if (el.__x) return el.__x.$data;
    return {};
}

/**
 * Timeline scrubber controller for time-travel filtering.
 */
class TimelineScrubber {
    constructor() {
        this.container = document.getElementById('timelineScrubber');
        this.slider = document.getElementById('timelineSlider');
        this.yearLabel = document.getElementById('timelineYearLabel');
        this.playBtn = document.getElementById('timelinePlayBtn');
        this.playIcon = document.getElementById('timelinePlayIcon');
        this.speedToggle = document.getElementById('timelineSpeedToggle');
        this.speedLabel = document.getElementById('timelineSpeedLabel');
        this.resetBtn = document.getElementById('timelineResetBtn');

        this.playing = false;
        this.playInterval = null;
        this.speed = 'year'; // 'year' = 1yr/sec, 'decade' = 1decade/500ms
        this.minYear = 1900;
        this.maxYear = 2025;
        this.currentYear = null;

        // Debounce timer for manual slider drag
        this._debounceTimer = null;

        // Genre emergence state: cached responses and previous genre set
        this._emergenceCache = new Map();
        this._previousGenres = new Set();

        // Compare mode state
        this.comparing = false;
        this._savedBeforeYear = null;
        this.compareYearA = null;
        this.compareYearB = null;

        // Compare mode DOM references
        this.exploreControls = document.getElementById('timelineExploreControls');
        this.compareControls = document.getElementById('timelineCompareControls');
        this.compareBtn = document.getElementById('timelineCompareBtn');
        this.exitCompareBtn = document.getElementById('timelineExitCompareBtn');
        this.sliderA = document.getElementById('compareSliderA');
        this.sliderB = document.getElementById('compareSliderB');
        this.yearALabel = document.getElementById('compareYearALabel');
        this.yearBLabel = document.getElementById('compareYearBLabel');
        this.compareLegend = document.getElementById('compareLegend');
        this.legendCloseBtn = document.getElementById('compareLegendClose');
        this.sameYearHint = document.getElementById('compareSameYearHint');

        // Callback: called with (year) when year changes
        this.onYearChange = null;
        // Callback: called with (newGenres) for emergence highlighting
        this.onGenreEmergence = null;
        // Callback: called with (yearA, yearB) when comparison years change
        this.onCompareChange = null;
        // Callback: called with no args when comparison mode exits
        this.onCompareExit = null;

        // Debounce timer for compare slider drags
        this._compareDebounceTimer = null;

        this._bindEvents();
    }

    _bindEvents() {
        this.slider.addEventListener('input', () => {
            // Dragging during play pauses playback
            if (this.playing) this.pause();
            this._onSliderInput();
        });

        this.playBtn.addEventListener('click', () => {
            if (this.playing) this.pause();
            else this.play();
        });

        this.speedToggle.addEventListener('click', () => {
            this.speed = this.speed === 'year' ? 'decade' : 'year';
            this.speedLabel.textContent = this.speed === 'year' ? '1yr/s' : '10yr/s';
            // Restart playback with the new interval if currently playing
            if (this.playing) {
                this.pause();
                this.play();
            }
        });

        this.resetBtn.addEventListener('click', () => this.setYear(null));

        this.compareBtn.addEventListener('click', () => this.enterCompare());
        this.exitCompareBtn.addEventListener('click', () => this.exitCompare());

        this.sliderA.addEventListener('input', () => this._onCompareSliderInput());
        this.sliderB.addEventListener('input', () => this._onCompareSliderInput());

        this.legendCloseBtn.addEventListener('click', () => {
            this.compareLegend.classList.add('hidden');
        });

        // Close button hides the timeline panel
        document.getElementById('timelineCloseBtn')?.addEventListener('click', () => this.toggle());
    }

    async init() {
        const range = await window.apiClient.getYearRange();
        if (!range || range.min_year === null) return;
        this.minYear = range.min_year;
        this.maxYear = range.max_year;
        this.slider.min = this.minYear;
        this.slider.max = this.maxYear;
        this.slider.value = this.maxYear;
        this.sliderA.min = this.minYear;
        this.sliderA.max = this.maxYear;
        this.sliderB.min = this.minYear;
        this.sliderB.max = this.maxYear;
        this.yearLabel.textContent = 'All';
        this.currentYear = null;
        this._previousGenres.clear();
        this._emergenceCache.clear();
        this._ready = true;
        // Show the toggle button but don't auto-show the timeline
        document.getElementById('timelineToggleBtn')?.classList.remove('hidden');
    }

    toggle() {
        if (!this._ready) return;
        if (this.container.classList.contains('hidden')) {
            this.container.classList.remove('hidden');
        } else {
            this.pause();
            this.container.classList.add('hidden');
        }
    }

    hide() {
        if (this.comparing) this.exitCompare();
        this.pause();
        this.container.classList.add('hidden');
    }

    /**
     * Show the graph as it stood up to `year`, as moving the slider there would; null shows every
     * year again, as Reset does. A year outside the catalog's range is held to its nearest end.
     * The Ask pill's filter_graph action and its undo come through here. Returns the year shown.
     * @param {number|null} year
     * @returns {number|null}
     */
    setYear(year) {
        if (this.comparing) this.exitCompare();
        this.pause();
        clearTimeout(this._debounceTimer);
        if (year === null || year === undefined) {
            this.slider.value = this.maxYear;
            this.currentYear = null;
            this.yearLabel.textContent = 'All';
            this._previousGenres.clear();
            if (this.onYearChange) this.onYearChange(null);
            return null;
        }
        const shown = Math.max(this.minYear, Math.min(this.maxYear, year));
        this.currentYear = shown;
        this.slider.value = shown;
        this.yearLabel.textContent = String(shown);
        if (this._ready) this.container.classList.remove('hidden');
        this._emitYearChange(shown);
        return shown;
    }

    _onSliderInput() {
        const year = parseInt(this.slider.value, 10);
        this.currentYear = year;
        this.yearLabel.textContent = String(year);

        // Debounced fetch
        clearTimeout(this._debounceTimer);
        this._debounceTimer = setTimeout(() => {
            this._emitYearChange(year);
        }, 300);
    }

    play() {
        if (this.currentYear === null) {
            this.currentYear = this.minYear;
            this.slider.value = this.minYear;
        }
        this.playing = true;
        this.playIcon.className = 'material-symbols-outlined'; this.playIcon.textContent = 'pause';

        const tick = () => {
            const step = this.speed === 'year' ? 1 : 10;
            let next = this.currentYear + step;
            if (next > this.maxYear) {
                next = this.maxYear;
                this.pause();
            }
            this.currentYear = next;
            this.slider.value = next;
            this.yearLabel.textContent = String(next);
            this._emitYearChange(next);
        };

        const interval = this.speed === 'year' ? 1000 : 500;
        this.playInterval = setInterval(tick, interval);
    }

    pause() {
        this.playing = false;
        this.playIcon.className = 'material-symbols-outlined'; this.playIcon.textContent = 'play_arrow';
        if (this.playInterval) {
            clearInterval(this.playInterval);
            this.playInterval = null;
        }
    }

    async _emitYearChange(year) {
        if (this.onYearChange) this.onYearChange(year);

        // Check genre emergence
        await this._checkEmergence(year);
    }

    async _checkEmergence(year) {
        // When scrubbing backward, reset genre tracking to avoid
        // re-highlighting known genres when scrubbing forward again
        if (this._lastEmergenceYear !== undefined && year < this._lastEmergenceYear) {
            this._previousGenres = new Set();
            this._lastEmergenceYear = year;
            return;
        }
        this._lastEmergenceYear = year;

        let data = this._emergenceCache.get(year);
        if (!data) {
            data = await window.apiClient.getGenreEmergence(year);
            if (!data) return;
            this._emergenceCache.set(year, data);
        }

        const currentGenres = new Set([
            ...data.genres.map(g => g.name),
            ...data.styles.map(s => s.name),
        ]);

        const newGenres = [];
        for (const name of currentGenres) {
            if (!this._previousGenres.has(name)) {
                newGenres.push(name);
            }
        }

        // Limit highlights on large jumps
        const highlighted = newGenres.slice(-5);

        if (highlighted.length > 0 && this.onGenreEmergence) {
            this.onGenreEmergence(highlighted);
        }

        this._previousGenres = currentGenres;
    }

    enterCompare() {
        if (this.comparing) return;
        this.pause();
        this.comparing = true;

        // Save current single-slider state
        this._savedBeforeYear = this.currentYear;

        // Initialize compare sliders to sensible defaults
        const midYear = Math.floor((this.minYear + this.maxYear) / 2);
        this.compareYearA = this.currentYear ? Math.max(this.minYear, this.currentYear - 10) : midYear - 10;
        this.compareYearB = this.currentYear || midYear + 10;

        // Clamp to bounds
        this.compareYearA = Math.max(this.minYear, Math.min(this.maxYear, this.compareYearA));
        this.compareYearB = Math.max(this.minYear, Math.min(this.maxYear, this.compareYearB));

        this.sliderA.min = this.minYear;
        this.sliderA.max = this.maxYear;
        this.sliderA.value = this.compareYearA;
        this.sliderB.min = this.minYear;
        this.sliderB.max = this.maxYear;
        this.sliderB.value = this.compareYearB;
        this.yearALabel.textContent = String(this.compareYearA);
        this.yearBLabel.textContent = String(this.compareYearB);

        // Disable explore-only controls
        this.playBtn.disabled = true;
        this.playBtn.style.opacity = '0.4';
        this.speedToggle.style.opacity = '0.4';
        this.speedToggle.style.pointerEvents = 'none';

        // Toggle UI
        this.exploreControls.classList.add('hidden');
        this.compareControls.classList.remove('hidden');
        this.compareBtn.classList.add('active');
        this.compareLegend.classList.remove('hidden');
        this.sameYearHint.classList.add('hidden');

        this._emitCompareChange();
    }

    exitCompare() {
        if (!this.comparing) return;
        this.comparing = false;

        // Re-enable explore controls
        this.playBtn.disabled = false;
        this.playBtn.style.opacity = '';
        this.speedToggle.style.opacity = '';
        this.speedToggle.style.pointerEvents = '';

        // Toggle UI back
        this.compareControls.classList.add('hidden');
        this.exploreControls.classList.remove('hidden');
        this.compareBtn.classList.remove('active');
        this.compareLegend.classList.add('hidden');
        this.sameYearHint.classList.add('hidden');

        clearTimeout(this._compareDebounceTimer);

        // Restore previous single-slider state
        if (this._savedBeforeYear !== null) {
            this.currentYear = this._savedBeforeYear;
            this.slider.value = this._savedBeforeYear;
            this.yearLabel.textContent = String(this._savedBeforeYear);
        } else {
            this.currentYear = null;
            this.slider.value = this.maxYear;
            this.yearLabel.textContent = 'All';
        }
        this._savedBeforeYear = null;

        if (this.onCompareExit) this.onCompareExit();
    }

    _onCompareSliderInput() {
        this.compareYearA = parseInt(this.sliderA.value, 10);
        this.compareYearB = parseInt(this.sliderB.value, 10);
        this.yearALabel.textContent = String(this.compareYearA);
        this.yearBLabel.textContent = String(this.compareYearB);

        clearTimeout(this._compareDebounceTimer);
        this._compareDebounceTimer = setTimeout(() => {
            this._emitCompareChange();
        }, 300);
    }

    _emitCompareChange() {
        // Normalize: yearA = min, yearB = max
        const a = Math.min(this.compareYearA, this.compareYearB);
        const b = Math.max(this.compareYearA, this.compareYearB);

        if (a === b) {
            this.sameYearHint.classList.remove('hidden');
            this.compareLegend.classList.add('hidden');
        } else {
            this.sameYearHint.classList.add('hidden');
            this.compareLegend.classList.remove('hidden');
        }

        if (this.onCompareChange) this.onCompareChange(a, b);
    }
}

/**
 * Fill a picker box with one button per label that shares the searched name. Explore, expand, trends
 * and the path finder all use it; `onPick(candidate)` runs when the visitor chooses one.
 */
function renderLabelPicker(boxId, data, onPick) {
    const box = document.getElementById(boxId);
    if (!box) return;
    const heading = document.createElement('p');
    heading.className = 'text-text-mid';
    heading.textContent = data.candidates.length
        ? `${data.candidates.length} labels are named "${data.name}". Pick the one you mean:`
        : `Several labels are named "${data.name}", and the API did not list them.`;
    const list = document.createElement('div');
    list.className = 'trends-ambiguous-list';
    for (const candidate of data.candidates) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-outline-secondary btn-sm';
        button.textContent = `${candidate.name || data.name} (id ${candidate.id})`;
        button.addEventListener('click', () => onPick(candidate));
        list.appendChild(button);
    }
    box.replaceChildren(heading, list);
    box.classList.remove('hidden');
}

function clearLabelPicker(boxId) {
    const box = document.getElementById(boxId);
    if (!box) return;
    box.replaceChildren();
    box.classList.add('hidden');
}

// The Explore pane's views, and the key the last one chosen is remembered under.
const EXPLORE_VIEWS = ['graph', 'strata', 'table'];
const EXPLORE_VIEW_KEY = 'explore.view';
const GRAPH_HINT_KEY = 'explore.graphHintDismissed';
// What clicking a node does, worded for the input in use. A touch screen has no double-click
// (browsers keep double-tap for page zoom), so a touch visitor expands a node from its details.
const GRAPH_HINT_POINTER = 'Click a node for details, double-click to expand it.';
const GRAPH_HINT_TOUCH = 'Tap a node for details, then choose Explore in the details to expand it.';

/**
 * Main application controller.
 * Coordinates pane switching, search, graph, trends, auth, and user panes.
 */
class ExploreApp {
    /**
     * How the ADR 0011 identifier types are spelled on a release card.
     *
     * Only the types a collector has a word for. A type absent from this map is
     * rendered as the producer named it rather than dropped: the vocabulary is
     * allowed to grow, and an unrecognised marking is still a marking on the
     * object in somebody's hand.
     */
    static IDENTIFIER_LABELS = {
        barcode: 'Barcode',
        catalog_number: 'Catalogue number',
        matrix_runout: 'Matrix / runout',
        label_code: 'Label code',
        rights_society: 'Rights society',
        asin: 'ASIN',
    };

    constructor() {
        this.searchType = 'artist';
        this.currentQuery = '';
        // Node id of the current label query (type=label only). Sent with the name so a label that shares
        // its name with another is looked up by its own id.
        this.currentQueryId = null;
        this.activePane = 'explore';
        // The Explore pane's view: 'graph', 'strata' (Discography Strata, strata-explore.js, which
        // StrataInit attaches as this.strata), or 'table' (the same entries as rows). Strata and the
        // table open on the artist Explore centers. The last view the user chose is remembered, and
        // applied when an artist is centered.
        this.exploreView = 'graph';
        this.preferredExploreView = ExploreApp._loadExploreView();
        this.currentArtist = null;
        this.strata = null;

        // Trends comparison state
        this.compareMode = false;
        this.primaryTrendsData = null;

        // Request counter for preventing stale node-click responses
        this._nodeClickRequestId = 0;
        // Request counters for preventing stale explore/trends responses
        // (mirrors _nodeClickRequestId — see migration-regression-5fg0)
        this._exploreRequestId = 0;
        this._trendsRequestId = 0;

        // Initialize components
        this.autocomplete = new Autocomplete();
        this.graph = new GraphVisualization('graphContainer');
        this.trends = new TrendsChart('trendsChart');
        this.userPanes = new window.UserPanes();
        window.userPanes = this.userPanes;
        this.timeline = new TimelineScrubber();
        this.timeline.onYearChange = (year) => this._onTimelineYearChange(year);
        this.timeline.onGenreEmergence = (newGenres) => this._onGenreEmergence(newGenres);
        this.timeline.onCompareChange = (yearA, yearB) => this._onCompareChange(yearA, yearB);
        this.timeline.onCompareExit = () => this._onCompareExit();

        // Wire up callbacks
        this.autocomplete.onSelect = (name, id) => this._onSearch(name, id);
        this.graph.onNodeClick = (nodeId, type) => this._onNodeClick(nodeId, type);
        this.graph.onNodeExpand = (name, type, id) => this._onNodeExpand(name, type, id);
        // An expand of a label whose name is shared: list the labels, and picking one re-centers on it by id.
        this.graph.onAmbiguousLabel = (data) => this._renderLabelPicker(
            'graphAmbiguous', data, (candidate) => this._onNodeExpand(data.name, 'label', candidate.id),
        );

        this.lifecycle = new window.ApplicationLifecycle(this);
        this.lifecycle.start();
    }

    destroy() {
        this.lifecycle.destroy();
    }

    // ------------------------------------------------------------------ //
    // Auth initialisation
    // ------------------------------------------------------------------ //

    async _initAuth() {
        const valid = await window.authManager.init();
        this._updateAuthUI();
        return valid;
    }

    _updateAuthUI() {
        const loggedIn = window.authManager.isLoggedIn();
        const user = window.authManager.getUser();
        const discogsStatus = window.authManager.getDiscogsStatus();

        // Toggle auth buttons vs user dropdown
        document.getElementById('authButtons').classList.toggle('hidden', loggedIn);
        document.getElementById('userDropdown').classList.toggle('hidden', !loggedIn);

        // Toggle secondary nav bar (collection, wantlist, discover, gaps)
        document.getElementById('navSecondary')?.classList.toggle('hidden', !loggedIn);
        // Hide gaps nav when logged out (shown dynamically by gap analysis)
        if (!loggedIn) {
            document.getElementById('navGaps')?.classList.add('hidden');
        }

        if (loggedIn && user) {
            const emailEl = document.getElementById('userEmailDisplay');
            if (emailEl) emailEl.textContent = user.email || '';
        } else {
            const emailEl = document.getElementById('userEmailDisplay');
            if (emailEl) emailEl.textContent = '';
        }

        // Discogs status display
        const statusDisplay = document.getElementById('discogsStatusDisplay');
        const connectBtn = document.getElementById('connectDiscogsBtn');
        const disconnectBtn = document.getElementById('disconnectDiscogsBtn');
        const syncBtn = document.getElementById('syncBtn');

        if (loggedIn && discogsStatus?.connected) {
            if (statusDisplay) {
                const badge = document.createElement('span');
                badge.className = 'badge bg-accent-green text-white discogs-badge';
                const icon = document.createElement('i');
                icon.className = 'material-symbols-outlined mr-1'; icon.textContent = 'check'; icon.style.fontSize = '18px';
                badge.append(icon, discogsStatus.discogs_username || 'Connected');
                statusDisplay.replaceChildren(badge);
            }
            connectBtn?.classList.add('hidden');
            disconnectBtn?.classList.remove('hidden');
            syncBtn?.classList.remove('hidden');
        } else if (loggedIn) {
            if (statusDisplay) {
                const badge = document.createElement('span');
                badge.className = 'badge bg-inner-bg border border-border-color text-text-mid discogs-badge';
                badge.textContent = 'Not connected';
                statusDisplay.replaceChildren(badge);
            }
            connectBtn?.classList.remove('hidden');
            disconnectBtn?.classList.add('hidden');
            syncBtn?.classList.add('hidden');
        } else {
            if (statusDisplay) {
                const badge = document.createElement('span');
                badge.className = 'badge bg-inner-bg border border-border-color text-text-mid discogs-badge';
                badge.textContent = 'Not connected';
                statusDisplay.replaceChildren(badge);
            }
            connectBtn?.classList.add('hidden');
            disconnectBtn?.classList.add('hidden');
            syncBtn?.classList.add('hidden');
        }

        // If we just logged out and were on a personal pane, switch to explore
        if (!loggedIn && ['collection', 'wantlist', 'recommendations', 'gaps', 'settings'].includes(this.activePane)) {
            this._switchPane('explore');
        }

        // Clear personal data rendered into login-gated panes so it isn't left
        // on screen after logout (e.g. on a shared/kiosk machine).
        if (!loggedIn) {
            const settingsEmailEl = document.getElementById('settingsEmail');
            if (settingsEmailEl) settingsEmailEl.textContent = '';
            const gapsBodyEl = document.getElementById('gapsBody');
            if (gapsBodyEl) gapsBodyEl.replaceChildren();
        }

        // The fit pane stays reachable signed out — it answers with a sign-in
        // prompt rather than vanishing — so it is not in the switch-away list
        // above. It still has to be told, in both directions: a logout clears
        // the profile and hides the picker, a login brings the picker back.
        window.fitPane?.refreshSession?.();
    }

    _onAccountChange(account) {
        this._nodeClickRequestId += 1;
        document.querySelectorAll('.ownership-badge').forEach((badge) => badge.closest('.mb-2')?.remove());
        const settingsEmail = document.getElementById('settingsEmail');
        if (settingsEmail) settingsEmail.textContent = '';
        this.userPanes?.resetForAccountChange?.();
        window.settingsPane?.resetForAccountChange?.(account);
        window.fitPane?.resetForAccountChange?.();
        this.strata?.resetForAccountChange?.();
        this._updateAuthUI();
    }

    // ------------------------------------------------------------------ //
    // Event binding
    // ------------------------------------------------------------------ //

    _bindEvents() {
        // Pane switching
        document.querySelectorAll('[data-pane]').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                this._switchPane(link.dataset.pane);
            });
        });

        // Search type dropdown
        document.querySelectorAll('[data-type]').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                this._setSearchType(item.dataset.type);
            });
        });

        // Close info panel
        document.getElementById('closePanelBtn').addEventListener('click', () => {
            document.getElementById('infoPanel').classList.remove('open');
        });

        // Trends comparison controls
        document.getElementById('compareBtn').addEventListener('click', () => this._enableCompareMode());
        document.getElementById('clearCompareBtn').addEventListener('click', () => this._clearComparison());

        // Share button
        document.getElementById('shareBtn').addEventListener('click', () => this._shareSnapshot());

        // Timeline toggle
        document.getElementById('timelineToggleBtn')?.addEventListener('click', () => this.timeline.toggle());

        // Explore view toggle: graph, strata, and the strata table
        document.querySelectorAll('[data-explore-view]').forEach(button => {
            button.addEventListener('click', () => this._setExploreView(button.dataset.exploreView));
        });

        // The empty graph's examples: a search each, and one that opens the Genre Atlas
        document.querySelectorAll('#graphExamples [data-example-name], #graphExamples [data-example-pane]').forEach(button => {
            button.addEventListener('click', () => this._runExample(button.dataset));
        });

        // Login form
        document.getElementById('loginSubmitBtn')?.addEventListener('click', () => this._handleLogin());
        document.getElementById('loginPassword')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this._handleLogin();
        });

        // Register form
        document.getElementById('registerSubmitBtn')?.addEventListener('click', () => this._handleRegister());
        document.getElementById('registerPassword')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this._handleRegister();
        });

        // Logout
        document.getElementById('logoutBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this._handleLogout();
        });

        // Discogs OAuth
        document.getElementById('connectDiscogsBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.userPanes.startDiscogsOAuth();
        });
        document.getElementById('disconnectDiscogsBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.userPanes.disconnectDiscogs();
        });
        document.getElementById('discogsVerifierSubmit')?.addEventListener('click', () => {
            this.userPanes.submitDiscogsVerifier();
        });
        document.getElementById('discogsVerifierInput')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') this.userPanes.submitDiscogsVerifier();
        });

        // Sync
        document.getElementById('syncBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.userPanes.triggerSync();
        });

        // Account Settings button
        const accountSettingsBtn = document.getElementById('accountSettingsBtn');
        if (accountSettingsBtn) {
            accountSettingsBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this._previousPane = this.activePane;
                this._switchPane('settings');
                // Close the dropdown
                const dropdown = accountSettingsBtn.closest('[x-data]');
                if (dropdown) {
                    const data = _alpineData(dropdown);
                    if (data) data.open = false;
                }
            });
        }

        // Settings back button
        const settingsBackBtn = document.getElementById('settingsBackBtn');
        if (settingsBackBtn) {
            settingsBackBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this._switchPane(this._previousPane || 'explore');
            });
        }

        // Collection / wantlist / recommendations refresh (delegated — buttons are rendered dynamically)
        document.getElementById('collectionPane')?.addEventListener('click', (e) => {
            if (e.target.closest('#collectionRefreshBtn')) {
                this.userPanes.loadCollection(true);
                this.userPanes.loadCollectionStats();
            }
        });
        document.getElementById('wantlistPane')?.addEventListener('click', (e) => {
            if (e.target.closest('#wantlistRefreshBtn')) {
                this.userPanes.loadWantlist(true);
            }
        });
        document.getElementById('recommendationsRefreshBtn')?.addEventListener('click', () => {
            this.userPanes.loadRecommendations();
        });

        // Insights genre chip clicks
        document.getElementById('insightsGenreChips')?.addEventListener('click', (e) => {
            const chip = e.target.closest('.insights-genre-chip');
            if (chip && chip.dataset.genre) {
                window.insightsPanel._loadGenreTrends(chip.dataset.genre);
            }
        });

        // Login button opens the sign-in modal on a clean login step.
        document.getElementById('navLoginBtn')?.addEventListener('click', () => this.openSignIn());

        // Password reset flow
        document.getElementById('forgotPasswordLink')?.addEventListener('click', (e) => {
            e.preventDefault();
            const modal = document.getElementById('authModal');
            _alpineData(modal).tab = 'reset-request';
        });

        document.getElementById('backToLoginFromReset')?.addEventListener('click', (e) => {
            e.preventDefault();
            const modal = document.getElementById('authModal');
            _alpineData(modal).tab = 'login';
        });

        document.getElementById('resetRequestBtn')?.addEventListener('click', async () => {
            const email = document.getElementById('resetEmail').value.trim();
            const errorEl = document.getElementById('resetRequestError');
            const successEl = document.getElementById('resetRequestSuccess');
            errorEl.textContent = '';
            successEl.classList.add('hidden');
            if (!email) { errorEl.textContent = 'Please enter your email'; return; }
            try {
                const response = await window.apiClient.resetRequest(email);
                if (response.ok) {
                    successEl.textContent = 'If an account exists for that email, a reset link has been sent.';
                    successEl.classList.remove('hidden');
                } else {
                    errorEl.textContent = 'Something went wrong. Please try again.';
                }
            } catch {
                // A network-level fetch rejection — this handler has no try
                // at all today, so a rejected fetch skips response.ok entirely
                // and leaves both success/error elements untouched.
                errorEl.textContent = 'Could not reach the server. Please try again.';
            }
        });

        document.getElementById('resetConfirmBtn')?.addEventListener('click', async () => {
            const password = document.getElementById('newPassword').value;
            const confirm = document.getElementById('confirmNewPassword').value;
            const errorEl = document.getElementById('resetConfirmError');
            const successEl = document.getElementById('resetConfirmSuccess');
            errorEl.textContent = '';
            successEl.classList.add('hidden');
            if (password.length < 8) { errorEl.textContent = 'Password must be at least 8 characters'; return; }
            if (password !== confirm) { errorEl.textContent = 'Passwords do not match'; return; }
            const params = new URLSearchParams(window.location.search);
            const token = params.get('reset_token');
            if (!token) { errorEl.textContent = 'Invalid reset link'; return; }
            try {
                const response = await window.apiClient.resetConfirm(token, password);
                if (response.ok) {
                    successEl.textContent = 'Password has been reset! You can now log in.';
                    successEl.classList.remove('hidden');
                    history.replaceState(null, '', window.location.pathname);
                    setTimeout(() => {
                        const modal = document.getElementById('authModal');
                        _alpineData(modal).tab = 'login';
                    }, 2000);
                } else {
                    const data = await response.json().catch(() => ({}));
                    errorEl.textContent = data.detail || 'Reset failed. The link may have expired.';
                }
            } catch {
                // A network-level fetch rejection — same missing-try pattern
                // as the reset-request handler above.
                errorEl.textContent = 'Could not reach the server. Please try again.';
            }
        });

        // Check for reset_token in URL on page load
        (function checkResetToken() {
            const params = new URLSearchParams(window.location.search);
            if (params.has('reset_token')) {
                Alpine.store('modals').authOpen = true;
                // Wait for Alpine to process
                requestAnimationFrame(() => {
                    const modal = document.getElementById('authModal');
                    if (modal) _alpineData(modal).tab = 'reset-confirm';
                });
            }
        })();

        // 2FA verification flow
        document.getElementById('twoFactorVerifyBtn')?.addEventListener('click', async () => {
            const inputs = document.querySelectorAll('#totpInputGroup input');
            const code = Array.from(inputs).map(i => i.value).join('');
            const errorEl = document.getElementById('twoFactorVerifyError');
            errorEl.textContent = '';
            if (code.length !== 6 || !/^\d{6}$/.test(code)) { errorEl.textContent = 'Please enter a 6-digit code'; return; }
            const challengeToken = window.authManager.getChallengeToken();
            if (!challengeToken) { errorEl.textContent = 'Session expired, please log in again'; return; }
            const response = await window.apiClient.twoFactorVerify(challengeToken, code);
            if (response.ok) {
                const data = await response.json();
                window.authManager.setToken(data.access_token);
                window.authManager.clearChallenge();
                await window.authManager.init();
                window.authManager.notify();
                this._resetAuthModal();
                Alpine.store('modals').authOpen = false;
            } else {
                const data = await response.json().catch(() => ({}));
                errorEl.textContent = data.detail || 'Invalid code';
                inputs.forEach(i => { i.value = ''; });
                inputs[0]?.focus();
            }
        });

        // TOTP input auto-advance
        document.querySelectorAll('#totpInputGroup input').forEach((input, idx, arr) => {
            input.addEventListener('input', () => {
                if (input.value.length === 1 && idx < arr.length - 1) arr[idx + 1].focus();
            });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Backspace' && !input.value && idx > 0) arr[idx - 1].focus();
            });
        });

        document.getElementById('useRecoveryCodeLink')?.addEventListener('click', (e) => {
            e.preventDefault();
            const modal = document.getElementById('authModal');
            _alpineData(modal).tab = '2fa-recovery';
        });

        document.getElementById('backToTotpLink')?.addEventListener('click', (e) => {
            e.preventDefault();
            const modal = document.getElementById('authModal');
            _alpineData(modal).tab = '2fa-verify';
        });

        document.getElementById('twoFactorRecoveryBtn')?.addEventListener('click', async () => {
            const code = document.getElementById('recoveryCodeInput').value.trim();
            const errorEl = document.getElementById('twoFactorRecoveryError');
            errorEl.textContent = '';
            if (!code) { errorEl.textContent = 'Please enter a recovery code'; return; }
            const challengeToken = window.authManager.getChallengeToken();
            if (!challengeToken) { errorEl.textContent = 'Session expired, please log in again'; return; }
            const response = await window.apiClient.twoFactorRecovery(challengeToken, code);
            if (response.ok) {
                const data = await response.json();
                window.authManager.setToken(data.access_token);
                window.authManager.clearChallenge();
                await window.authManager.init();
                window.authManager.notify();
                this._resetAuthModal();
                Alpine.store('modals').authOpen = false;
            } else {
                const data = await response.json().catch(() => ({}));
                errorEl.textContent = data.detail || 'Invalid recovery code';
            }
        });
    }

    // ------------------------------------------------------------------ //
    // Auth handlers
    // ------------------------------------------------------------------ //

    async _handleLogin() {
        const email = document.getElementById('loginEmail')?.value.trim();
        const password = document.getElementById('loginPassword')?.value;
        const errorEl = document.getElementById('loginError');
        const submitBtn = document.getElementById('loginSubmitBtn');

        if (!email || !password) {
            if (errorEl) errorEl.textContent = 'Please enter your email and password.';
            return;
        }

        submitBtn.disabled = true;
        const loginSpinner = document.createElement('span');
        loginSpinner.className = 'material-symbols-outlined spin mr-1';
        loginSpinner.style.fontSize = '18px';
        loginSpinner.textContent = 'progress_activity';
        const loginText = document.createTextNode('Logging in...');
        submitBtn.replaceChildren(loginSpinner, loginText);
        if (errorEl) errorEl.textContent = '';

        try {
            const result = await window.apiClient.login(email, password);
            if (!result) {
                if (errorEl) errorEl.textContent = 'Invalid email or password.';
                return;
            }

            if (result.requires_2fa) {
                window.authManager.setChallengeToken(result.challenge_token);
                const modal = document.getElementById('authModal');
                _alpineData(modal).tab = '2fa-verify';
                document.querySelectorAll('#totpInputGroup input').forEach(i => { i.value = ''; });
                document.querySelector('#totpInputGroup input')?.focus();
                return;
            }

            if (!result.access_token) {
                if (errorEl) errorEl.textContent = 'Invalid email or password.';
                return;
            }

            window.authManager.setToken(result.access_token);
            const user = await window.apiClient.getMe(result.access_token);
            window.authManager.setUser(user);
            const discogsStatus = await window.apiClient.getDiscogsStatus(result.access_token);
            window.authManager.setDiscogsStatus(discogsStatus);
            window.authManager.notify();

            // Close modal
            this._resetAuthModal();
            Alpine.store('modals').authOpen = false;
        } catch {
            // A network-level fetch rejection (server restart, dropped Wi-Fi,
            // CORS/DNS) — surface feedback instead of a silent button reset.
            if (errorEl) errorEl.textContent = 'Could not reach the server. Please try again.';
        } finally {
            submitBtn.disabled = false;
            const loginIcon = document.createElement('span');
            loginIcon.className = 'material-symbols-outlined mr-1';
            loginIcon.style.fontSize = '18px';
            loginIcon.textContent = 'login';
            submitBtn.replaceChildren(loginIcon, document.createTextNode('Login'));
        }
    }

    async _handleRegister() {
        const email = document.getElementById('registerEmail')?.value.trim();
        const password = document.getElementById('registerPassword')?.value;
        const errorEl = document.getElementById('registerError');
        const successEl = document.getElementById('registerSuccess');
        const submitBtn = document.getElementById('registerSubmitBtn');

        if (!email || !password) {
            if (errorEl) errorEl.textContent = 'Please enter your email and password.';
            return;
        }
        if (password.length < 8) {
            if (errorEl) errorEl.textContent = 'Password must be at least 8 characters.';
            return;
        }

        submitBtn.disabled = true;
        const regSpinner = document.createElement('span');
        regSpinner.className = 'material-symbols-outlined spin mr-1';
        regSpinner.style.fontSize = '18px';
        regSpinner.textContent = 'progress_activity';
        const regText = document.createTextNode('Creating account...');
        submitBtn.replaceChildren(regSpinner, regText);
        if (errorEl) errorEl.textContent = '';
        if (successEl) successEl.classList.add('hidden');

        try {
            const ok = await window.apiClient.register(email, password);
            if (ok) {
                if (successEl) successEl.classList.remove('hidden');
                document.getElementById('registerEmail').value = '';
                document.getElementById('registerPassword').value = '';
                // Switch to login tab
                const modal = document.getElementById('authModal');
                _alpineData(modal).tab = 'login';
            } else {
                if (errorEl) errorEl.textContent = 'Registration failed. Please try again.';
            }
        } catch {
            // A network-level fetch rejection — same missing-feedback pattern
            // as _handleLogin.
            if (errorEl) errorEl.textContent = 'Could not reach the server. Please try again.';
        } finally {
            submitBtn.disabled = false;
            const regIcon = document.createElement('span');
            regIcon.className = 'material-symbols-outlined mr-1';
            regIcon.style.fontSize = '18px';
            regIcon.textContent = 'person_add';
            submitBtn.replaceChildren(regIcon, document.createTextNode('Create Account'));
        }
    }

    /**
     * Open the sign-in modal on a clean login step. The navbar button and the Ask pill both use it.
     * `focus` puts the cursor in the email field once the modal is shown, for a caller whose own
     * control would otherwise keep the focus behind the modal.
     * @param {{focus?: boolean}} [options]
     */
    openSignIn({ focus = false } = {}) {
        this._resetAuthModal();
        if (!window.Alpine) return;
        Alpine.store('modals').authOpen = true;
        if (focus) Alpine.nextTick(() => document.getElementById('loginEmail')?.focus());
    }

    /**
     * Return the sign-in modal to a clean login step: the login tab, no
     * credentials, no TOTP digits or recovery code, no register/reset values,
     * no messages, and no pending 2FA challenge. Called on every modal open,
     * after a completed sign-in (password, TOTP or recovery code) and on logout.
     * It does not close the modal; callers decide that.
     */
    _resetAuthModal() {
        const modal = document.getElementById('authModal');
        if (modal) _alpineData(modal).tab = 'login';

        for (const id of [
            'loginEmail', 'loginPassword',
            'registerEmail', 'registerPassword',
            'resetEmail', 'newPassword', 'confirmNewPassword',
            'recoveryCodeInput',
        ]) {
            const el = document.getElementById(id);
            if (el) el.value = '';
        }
        document.querySelectorAll('#totpInputGroup input').forEach(i => { i.value = ''; });

        for (const id of [
            'loginError', 'registerError', 'twoFactorVerifyError', 'twoFactorRecoveryError',
            'resetRequestError', 'resetConfirmError',
        ]) {
            const el = document.getElementById(id);
            if (el) el.textContent = '';
        }
        for (const id of ['registerSuccess', 'resetRequestSuccess', 'resetConfirmSuccess']) {
            document.getElementById(id)?.classList.add('hidden');
        }

        window.authManager?.clearChallenge?.();
    }

    async _handleLogout() {
        const token = window.authManager.getToken();
        window.authManager.clear();
        window.authManager.notify();
        this._resetAuthModal();
        try {
            await window.apiClient.logout(token);
        } catch {
            // Local logout is immediate even when the server cannot be reached.
        }
    }

    // ------------------------------------------------------------------ //
    // Pane management
    // ------------------------------------------------------------------ //

    _switchPane(pane) {
        this.activePane = pane;

        // Update nav links — toggle active class
        document.querySelectorAll('.nav-link[data-pane]').forEach(link => {
            link.classList.toggle('active', link.dataset.pane === pane);
        });

        // Show/hide panes
        document.querySelectorAll('.pane').forEach(el => el.classList.remove('active'));
        const target = document.getElementById(pane + 'Pane');
        if (target) target.classList.add('active');

        // Focus search input when switching to search pane
        if (pane === 'search' && window.searchPane) {
            window.searchPane.focus();
        }

        // Stop insights polling when leaving that pane
        if (this._prevPane === 'insights' && pane !== 'insights' && window.insightsPanel) {
            window.insightsPanel.stopPolling();
        }

        // Pause timeline playback when leaving the explore pane
        if (this._prevPane === 'explore' && pane !== 'explore' && this.timeline) {
            this.timeline.pause();
        }
        // The strata renderer's frame loop runs only while its pane is on screen.
        if (pane === 'explore') this.strata?.resume();
        else this.strata?.pause();

        this._prevPane = pane;

        // Lazy-load panes on first visit
        if (pane === 'insights') {
            window.insightsPanel.load();
            window.insightsPanel.startPolling();
        } else if (pane === 'trends') {
            // The labels timeline shows with or without a searched entity.
            window.labelTimeline?.activate();
            if (this.currentQuery) this._loadTrends(this.currentQuery, this.searchType, this.currentQueryId);
        } else if (pane === 'collection' && window.authManager.isLoggedIn()) {
            this.userPanes.loadCollection(true);
            this.userPanes.loadCollectionStats();
            this.userPanes.loadTasteFingerprint();
        } else if (pane === 'wantlist' && window.authManager.isLoggedIn()) {
            this.userPanes.loadWantlist(true);
        } else if (pane === 'recommendations' && window.authManager.isLoggedIn()) {
            this.userPanes.loadRecommendations();
        } else if (pane === 'genres' && window.genreTreeView) {
            window.genreTreeView.load();
        } else if (pane === 'credits' && window.creditsPanel) {
            window.creditsPanel.load();
        } else if (pane === 'settings') {
            window.settingsPane.init();
        } else if (pane === 'fit' && window.fitPane) {
            // Re-read the session on every visit rather than once: the pane is
            // reachable signed out, and a login that happened while it was
            // hidden has to replace the sign-in prompt with the picker.
            window.fitPane.init();
        }
    }

    // suggest: re-ask the autocomplete for what the box holds under the new type. Off when the
    // caller is about to replace the box's text and search it (_searchFor).
    _setSearchType(type, { suggest = true } = {}) {
        this.searchType = type;
        const btn = document.getElementById('searchTypeBtn');
        if (btn) btn.textContent = type.charAt(0).toUpperCase() + type.slice(1);

        document.querySelectorAll('[data-type]').forEach(item => {
            item.classList.toggle('active', item.dataset.type === type);
        });

        const input = document.getElementById('searchInput');
        if (suggest && input?.value.trim().length >= 2) {
            this.autocomplete._search(input.value.trim());
        }
    }

    // ------------------------------------------------------------------ //
    // Search & graph
    // ------------------------------------------------------------------ //

    async _onSearch(name, id = null, { pushHistory = true } = {}) {
        this.currentQuery = name;
        this.currentQueryId = this.searchType === 'label' ? id : null;
        if (pushHistory) this._pushState(name, this.searchType, this.currentQueryId);

        if (this.activePane === 'explore') {
            await this._loadExplore(name, this.searchType, this.currentQueryId);
        } else {
            await this._loadTrends(name, this.searchType, this.currentQueryId);
        }
    }

    /**
     * Center the graph on one entity. Resolves true once it is drawn, and false when nothing was
     * (no such entity, a label name several labels share, the catalog out of reach, or a newer
     * explore that replaced this one).
     */
    async _loadExplore(name, type, id = null) {
        // Guard against out-of-order responses: mirrors the _nodeClickRequestId
        // pattern (migration-regression-5fg0) so a slower earlier explore load can
        // never clobber a faster, more recent one.
        const requestId = ++this._exploreRequestId;
        // An older explore still waiting for its expansions is superseded now: let it answer false.
        this._releaseExploreWait?.();
        const loading = document.getElementById('graphLoading');
        loading.classList.add('active');
        let loaded = false;
        try {
            let data;
            try {
                data = await window.apiClient.explore(name, type, id);
            } catch {
                // The request never got an answer (offline, DNS, the proxy gone): the catalog is out of reach.
                data = { failed: true, status: 0 };
            }
            if (requestId !== this._exploreRequestId) return false;
            if (data?.ambiguous) {
                // Several labels share the name: list them; picking one explores that label by id.
                this._renderLabelPicker('graphAmbiguous', data, (candidate) => this._onSearch(data.name, candidate.id));
                return false;
            }
            this._clearLabelPicker('graphAmbiguous');
            if (!data || data.failed) {
                // Say why nothing was drawn, where the graph would be, instead of leaving the last screen up.
                const [icon, text] = ExploreApp._exploreFailureMessage(name, type, data?.status ?? 0);
                this.graph.showMessage(text, icon);
                this._setExploreArtist(null);
                return false;
            }
            // A newer explore takes over the graph's one completion callback, so this one would
            // wait for ever: it is released here, and answers false below. Ask waits on this promise.
            this._releaseExploreWait?.();
            await new Promise((resolve) => {
                this._releaseExploreWait = resolve;
                // Set callback BEFORE setExploreData to avoid race where
                // all expansions complete before the callback is registered
                this.graph.onExpandsComplete = () => {
                    this.graph.onExpandsComplete = null;
                    resolve();
                };
                this.graph.setExploreData(data);
                // Fallback: if no expansions were needed, resolve immediately
                if (this.graph._pendingExpands <= 0) {
                    this.graph.onExpandsComplete = null;
                    resolve();
                }
            });
            if (requestId !== this._exploreRequestId) return false;
            // Decorate release nodes with ownership badges if logged in
            await this._decorateOwnership();
            if (requestId !== this._exploreRequestId) return false;
            loaded = true;
            this._graphDrawn = true;
            this._syncGraphHint();
            this._setExploreArtist(type === 'artist' ? data.center : null);
        } finally {
            if (requestId === this._exploreRequestId) {
                loading.classList.remove('active');
            }
        }
        // Initialize timeline scrubber after spinner is dismissed (don't auto-show)
        if (loaded) {
            await this.timeline.init();
        }
        // A newer explore may have replaced this graph while the timeline loaded.
        return loaded && requestId === this._exploreRequestId;
    }

    /**
     * What to say when an explore call drew nothing, by the status it answered with (0: no answer).
     * @returns {[string, string]} a Material Symbols icon and the sentence
     */
    static _exploreFailureMessage(name, type, status) {
        if (status === 404) {
            return ['search_off', `No ${type || 'entity'} named "${name}". Check the spelling, or pick a suggestion as you type.`];
        }
        if (status === 0 || status >= 500) {
            return ['cloud_off', 'GrooveMap cannot reach its catalog right now. Try again in a moment.'];
        }
        return ['error', `GrooveMap could not explore "${name}" (error ${status}).`];
    }

    async _decorateOwnership() {
        if (!window.authManager.isLoggedIn()) return;
        const token = window.authManager.getToken();
        const accountGeneration = window.authManager.getAccountGeneration?.();
        const releaseNodes = (this.graph.nodes || []).filter(n => n.type === 'release' && !n.isCategory);
        if (releaseNodes.length === 0) return;

        const ids = releaseNodes.map(n => n.nodeId || n.name).slice(0, 100);
        const result = await window.apiClient.getUserStatus(ids, token);
        if (token !== window.authManager.getToken() || (accountGeneration !== undefined && accountGeneration !== window.authManager.getAccountGeneration?.())) return;
        if (!result || !result.status) return;

        // Update info panel if it's showing a release node that has status
        const title = document.getElementById('infoPanelTitle')?.textContent;
        if (title) {
            const matchId = ids.find(id => id === title);
            if (matchId && result.status[matchId]) {
                this._addOwnershipBadges(matchId, result.status[matchId]);
            }
        }
    }

    _onTimelineYearChange(year) {
        // The scrubber is valid time for every view. The hidden graph catches up when it is
        // shown again (_setExploreView), rather than re-expanding behind the strata views.
        this.strata?.setBeforeYear(year);
        if (this.exploreView === 'graph') this.graph.setBeforeYear(year);
    }

    /**
     * Record the artist Explore centers, or null for a genre, label, or style. Discography Strata
     * and its table draw one artist, so their toggles are enabled only while an artist is centered.
     */
    _setExploreArtist(center) {
        this.currentArtist = center && center.id != null ? { id: String(center.id), name: center.name || null } : null;
        const name = this.currentArtist ? this.currentArtist.name || 'this artist' : null;
        const titles = {
            strata: [`Discography Strata for ${name}`, 'Search for an artist to open Discography Strata'],
            table: [`Table of every credit, master, and pressing for ${name}`, 'Search for an artist to open the strata table'],
        };
        for (const [view, [on, off]] of Object.entries(titles)) {
            const button = document.querySelector(`[data-explore-view="${view}"]`);
            if (!button) continue;
            button.disabled = !this.currentArtist || !this.strata;
            button.title = this.currentArtist ? on : off;
        }
        this.strata?.setArtist(this.currentArtist);
        if (!this.currentArtist && this.exploreView !== 'graph') this._setExploreView('graph', { remember: false });
        else if (this.currentArtist && this.exploreView === 'graph' && this.preferredExploreView !== 'graph') {
            // The view the user chose last survives a reload; it opens once an artist is centered.
            this._setExploreView(this.preferredExploreView, { remember: false });
        }
    }

    /** The view the user last chose, or 'graph'. Storage can be denied or hold junk. */
    static _loadExploreView() {
        try {
            const stored = localStorage.getItem(EXPLORE_VIEW_KEY);
            return EXPLORE_VIEWS.includes(stored) ? stored : 'graph';
        } catch {
            return 'graph';
        }
    }

    static _graphHintDismissed() {
        try {
            return localStorage.getItem(GRAPH_HINT_KEY) === '1';
        } catch {
            return false;
        }
    }

    /** The hint's wording for the input in use: a coarse pointer with no hover is a touch screen. */
    static _graphHintText() {
        const touch = window.matchMedia?.('(pointer: coarse)').matches && window.matchMedia('(hover: none)').matches;
        return touch ? GRAPH_HINT_TOUCH : GRAPH_HINT_POINTER;
    }

    /**
     * Show the graph hint once a graph has drawn, while the graph is the view on screen, unless it
     * was dismissed. The screen-reader announcement is made once per page load, the first time it shows.
     */
    _syncGraphHint() {
        const hint = document.getElementById('exploreHint');
        if (!hint) return;
        const show = this._graphDrawn && this.exploreView === 'graph' && !ExploreApp._graphHintDismissed();
        if (show) {
            const text = ExploreApp._graphHintText();
            document.getElementById('exploreHintText').textContent = text;
            if (!this._graphHintAnnounced) {
                this._graphHintAnnounced = true;
                document.getElementById('exploreHintAnnounce').textContent = text;
            }
            if (!this._graphHintWired) {
                this._graphHintWired = true;
                document.getElementById('exploreHintDismiss').addEventListener('click', () => {
                    try {
                        localStorage.setItem(GRAPH_HINT_KEY, '1');
                    } catch (err) {
                        console.warn('Graph hint dismissal not saved', err);
                    }
                    this._syncGraphHint();
                });
            }
        }
        hint.hidden = !show;
    }

    static _saveExploreView(view) {
        // localStorage.setItem throws when storage is full or access is denied. Losing the
        // preference must never break switching the view.
        try {
            localStorage.setItem(EXPLORE_VIEW_KEY, view);
        } catch (err) {
            console.warn('Explore view preference not saved', err);
        }
    }

    /**
     * Show the graph, Discography Strata, or its table in the Explore pane. `remember` is false
     * for the switches the app makes itself, so they do not overwrite the user's choice.
     */
    _setExploreView(view, { remember = true } = {}) {
        if (!EXPLORE_VIEWS.includes(view)) return;
        if (view !== 'graph' && (!this.strata || !this.currentArtist)) return;
        this.exploreView = view;
        if (remember) {
            this.preferredExploreView = view;
            ExploreApp._saveExploreView(view);
        }
        document.querySelectorAll('[data-explore-view]').forEach(button => {
            const on = button.dataset.exploreView === view;
            button.classList.toggle('active', on);
            button.setAttribute('aria-pressed', String(on));
        });
        const strata = view !== 'graph';
        // The graph and its details panel share one row of the pane (#exploreGraphStage); strata
        // takes the row's place, and has its own details panel.
        document.getElementById('exploreGraphStage')?.classList.toggle('hidden', strata);
        document.getElementById('graphContainer')?.classList.toggle('hidden', strata);
        document.getElementById('infoPanel')?.classList.toggle('hidden', strata);
        this._syncGraphHint();
        if (strata) {
            document.getElementById('infoPanel')?.classList.remove('open');
            if (this.timeline.comparing) this.timeline.exitCompare();
            this.strata.setBeforeYear(this.timeline.currentYear);
            this.strata.show({ mode: view });
            return;
        }
        this.strata?.hide();
        const year = this.timeline.currentYear ?? null;
        if ((this.graph.beforeYear ?? null) !== year) this.graph.setBeforeYear(year);
    }

    _onGenreEmergence(newGenres) {
        // Highlight genre/style nodes that just appeared.
        // this.graph.g.selectAll('g') also matches the undated link/node
        // container <g> elements created in graph.js's _render(), which have
        // no bound datum (d === undefined) — guard against those before
        // touching d.type, or the very first iteration throws.
        const genreSet = new Set(newGenres.map(n => n.toLowerCase()));
        this.graph.g.selectAll('g').each(function(d) {
            if (!d || (d.type !== 'genre' && d.type !== 'style')) return;
            if (genreSet.has((d.name || '').toLowerCase())) {
                d3.select(this).classed('node-emergence', true);
                setTimeout(() => d3.select(this).classed('node-emergence', false), 2000);
            }
        });
    }

    _onCompareChange(yearA, yearB) {
        if (yearA === yearB) {
            // Same year — clear comparison styling, show as single year
            this.graph.clearComparison();
            this.graph.setBeforeYear(yearA);
            return;
        }
        this.graph.setCompareYears(yearA, yearB);
    }

    _onCompareExit() {
        this.graph.clearComparison();
        // Re-fetch with the restored single-year filter
        this.graph.setBeforeYear(this.timeline.currentYear);
    }

    _addOwnershipBadges(releaseId, statusObj) {
        const body = document.getElementById('infoPanelBody');
        if (!body) return;

        // Remove existing badges
        body.querySelectorAll('.ownership-badge').forEach(b => b.remove());

        const container = document.createElement('div');
        container.className = 'mb-2';

        if (statusObj.in_collection) {
            const badge = document.createElement('span');
            badge.className = 'ownership-badge in-collection';
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined mr-1';
            icon.style.fontSize = '18px';
            icon.textContent = 'check';
            badge.appendChild(icon);
            badge.appendChild(document.createTextNode('In Collection'));
            container.appendChild(badge);
        }
        if (statusObj.in_wantlist) {
            const badge = document.createElement('span');
            badge.className = 'ownership-badge in-wantlist';
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined mr-1';
            icon.style.fontSize = '18px';
            icon.textContent = 'favorite';
            badge.appendChild(icon);
            badge.appendChild(document.createTextNode('In Wantlist'));
            container.appendChild(badge);
        }

        if (container.children.length > 0) {
            body.insertBefore(container, body.firstChild);
        }
    }

    async _loadTrends(name, type, id = null) {
        // Guard against out-of-order responses (migration-regression-5fg0): mirrors
        // _nodeClickRequestId — bail before touching the chart if a newer
        // trends request has since been issued.
        const requestId = ++this._trendsRequestId;
        const loading = document.getElementById('trendsLoading');
        loading.classList.add('active');
        try {
            const data = await window.apiClient.getTrends(name, type, id);
            if (requestId !== this._trendsRequestId) return;
            if (data?.ambiguous) {
                this._showAmbiguousLabel(data);
                return;
            }
            this._hideAmbiguousLabel();
            if (data) {
                if (this.compareMode && this.primaryTrendsData) {
                    this.trends.addComparison(data);
                    document.getElementById('compareBadge').textContent = `vs ${data.name}`;
                    document.getElementById('compareInfo').classList.remove('hidden');
                    document.getElementById('compareHint').classList.add('hidden');
                    this.compareMode = false;
                } else {
                    this.primaryTrendsData = data;
                    this.trends.render(data);
                    document.getElementById('compareBtn').classList.remove('hidden');
                    document.getElementById('compareHint').classList.add('hidden');
                    document.getElementById('compareInfo').classList.add('hidden');
                    this.compareMode = false;
                }
            }
        } finally {
            if (requestId === this._trendsRequestId) {
                loading.classList.remove('active');
            }
        }
    }

    /**
     * A bare label name matched several labels, so no chart can be drawn. List the candidates; picking one
     * reloads the trends for that label by its id.
     */
    _showAmbiguousLabel(data) {
        this.trends.clear();
        // clear() brings the placeholder back; the picker takes its place, centred on the same spot.
        document.getElementById('trendsPlaceholder').classList.add('hidden');
        document.getElementById('compareBtn').classList.add('hidden');
        document.getElementById('compareHint').classList.add('hidden');
        this._renderLabelPicker('trendsAmbiguous', data, (candidate) => this._onSearch(data.name, candidate.id));
    }

    _hideAmbiguousLabel() {
        this._clearLabelPicker('trendsAmbiguous');
    }

    /**
     * Fill a picker box with one button per label that shares the searched name. Explore, expand and
     * trends all use it; `onPick(candidate)` runs when the visitor chooses one.
     */
    _renderLabelPicker(boxId, data, onPick) {
        renderLabelPicker(boxId, data, onPick);
    }

    _clearLabelPicker(boxId) {
        clearLabelPicker(boxId);
    }

    _enableCompareMode() {
        if (!this.primaryTrendsData) return;
        this.compareMode = true;
        document.getElementById('compareBtn').classList.add('hidden');
        document.getElementById('compareHint').classList.remove('hidden');
    }

    _clearComparison() {
        this.compareMode = false;
        this.trends.clearComparison();
        document.getElementById('compareBtn').classList.remove('hidden');
        document.getElementById('compareHint').classList.add('hidden');
        document.getElementById('compareInfo').classList.add('hidden');
    }

    _pushState(name, type, id = null) {
        const params = new URLSearchParams(id ? { name, type, id } : { name, type });
        history.pushState({ name, type }, '', `?${params}`);
    }

    // fromHistory: the address already holds this entry (Back/Forward), so the
    // load must not push another one on top of it.
    async _restoreFromUrl({ fromHistory = false } = {}) {
        const params = new URLSearchParams(window.location.search);
        const snapshotToken = params.get('snapshot');
        if (snapshotToken) {
            await this._loadSnapshot(snapshotToken);
            return;
        }
        const name = params.get('name');
        const type = params.get('type');
        const id = params.get('id');
        if (name && type) {
            await this._searchFor(name, type, id, { pushHistory: !fromHistory });
        }
    }

    /**
     * Search as if the user had picked the type and typed the name: the search bar shows both, and
     * the address records the search (unless pushHistory is false).
     */
    async _searchFor(name, type, id = null, { pushHistory = true } = {}) {
        this._setSearchType(type, { suggest: false });
        document.getElementById('searchInput').value = name;
        this.autocomplete.cancel();
        await this._onSearch(name, id, { pushHistory });
    }

    /**
     * Centre the graph on an entity the way a search does, for the Ask pill: the search box, the
     * address (one Back entry) and the Table view follow the graph. Resolves as _loadExplore does.
     * Unlike _searchFor it draws the graph whichever pane is open, as an answer that seeds one does.
     */
    async _exploreFor(name, type) {
        this._setSearchType(type, { suggest: false });
        document.getElementById('searchInput').value = name;
        this.autocomplete.cancel();
        this.currentQuery = name;
        this.currentQueryId = null;
        this._pushState(name, type, null);
        return this._loadExplore(name, type, null);
    }

    /**
     * Put the search box and the address back to an earlier search (Undo of an Ask answer that
     * replaced the graph). `search` is what buildSnapshotter captured.
     */
    _restoreSearch(search) {
        const { name, type, id, artist } = search;
        if (type) this._setSearchType(type, { suggest: false });
        document.getElementById('searchInput').value = name ?? '';
        this.autocomplete.cancel();
        this.currentQuery = name ?? null;
        this.currentQueryId = id ?? null;
        const params = name && type ? `?${new URLSearchParams(id ? { name, type, id } : { name, type })}` : window.location.pathname;
        history.replaceState(name && type ? { name, type } : null, '', params);
        this._setExploreArtist(artist);
    }

    /**
     * One of the empty graph's examples (#graphExamples): either a search, drawn in the graph like
     * any other, or a pane to open (the Genre Atlas).
     * @param {{exampleName?: string, exampleType?: string, examplePane?: string}} example
     */
    async _runExample({ exampleName, exampleType, examplePane }) {
        if (examplePane) {
            this._switchPane(examplePane);
            return;
        }
        if (exampleName && exampleType) await this._searchFor(exampleName, exampleType);
    }

    async _loadSnapshot(token) {
        const loading = document.getElementById('graphLoading');
        loading.classList.add('active');
        try {
            const data = await window.apiClient.restoreSnapshot(token);
            if (data) {
                this.graph.restoreSnapshot(data.nodes, data.center);
                this._graphDrawn = true;
                this._syncGraphHint();
            }
        } finally {
            loading.classList.remove('active');
        }
    }

    async _shareSnapshot() {
        const token = window.authManager.getToken();
        if (!token) return;

        const snapshot = this.graph.shareableSnapshot();
        if (!snapshot) return;

        const result = await window.apiClient.saveSnapshot(snapshot.nodes, snapshot.center, token);
        if (!result) return;

        const url = `${window.location.origin}/?snapshot=${result.token}`;
        try {
            await navigator.clipboard.writeText(url);
        } catch {
            prompt('Copy this link:', url);
            return;
        }
        this._showToast('Link copied!');
    }

    _showToast(message) {
        const toast = document.getElementById('shareToast');
        const toastMsg = document.getElementById('shareToastMsg');
        if (toastMsg) toastMsg.textContent = message;
        toast?.classList.add('show');
        setTimeout(() => toast?.classList.remove('show'), 2500);
    }

    async _onNodeClick(nodeId, type) {
        const panel = document.getElementById('infoPanel');
        const body = document.getElementById('infoPanelBody');
        const title = document.getElementById('infoPanelTitle');

        // Track request to prevent stale responses from overwriting newer ones
        const requestId = ++this._nodeClickRequestId;

        const loadingP = document.createElement('p');
        loadingP.className = 'text-text-mid';
        loadingP.textContent = 'Loading...';
        body.replaceChildren(loadingP);
        panel.classList.add('open');

        const details = await window.apiClient.getNodeDetails(nodeId, type);
        // Discard stale response if a newer click has occurred
        if (requestId !== this._nodeClickRequestId) return;
        // A miss the catalog answered is a fact about the record; a null is a lookup that did not
        // happen (no answer, or a path refused before the catalog was asked), and says so.
        if (!details || details.notFound) {
            const noDataP = document.createElement('p');
            noDataP.className = 'text-text-mid';
            noDataP.textContent = details ? 'No details available' : 'Could not look that up. Please try again.';
            body.replaceChildren(noDataP);
            return;
        }

        title.textContent = GraphLabels.rowName({ name: details.name, type });
        body.replaceChildren(...this._renderDetails(details, type, nodeId));

        // Add ownership badges for release nodes
        if (type === 'release' && window.authManager.isLoggedIn()) {
            const token = window.authManager.getToken();
            const accountGeneration = window.authManager.getAccountGeneration?.();
            const result = await window.apiClient.getUserStatus([nodeId], token);
            if (requestId !== this._nodeClickRequestId || token !== window.authManager.getToken() || (accountGeneration !== undefined && accountGeneration !== window.authManager.getAccountGeneration?.())) return;
            if (result?.status?.[nodeId]) {
                this._addOwnershipBadges(nodeId, result.status[nodeId]);
            }
        }

        const exploreBtn = body.querySelector('.explore-node-btn');
        if (exploreBtn) {
            exploreBtn.addEventListener('click', () => {
                this._onNodeExpand(exploreBtn.dataset.name, exploreBtn.dataset.type, exploreBtn.dataset.id);
                panel.classList.remove('open');
            });
        }
    }

    async _onNodeExpand(name, type, id = null) {
        const explorableTypes = ['artist', 'genre', 'label', 'style'];
        if (!explorableTypes.includes(type)) return;

        this._setSearchType(type);
        this.currentQuery = name;
        this.currentQueryId = type === 'label' ? (id || null) : null;
        document.getElementById('searchInput').value = name;
        await this._loadExplore(name, type, this.currentQueryId);
    }

    _renderDetails(details, type, nodeId) {
        const nodes = [];

        const explorableTypes = ['artist', 'genre', 'label', 'style'];
        const named = GraphLabels.hasName(details.name);
        const entityName = GraphLabels.rowName({ name: details.name, type });
        if (!named) nodes.push(this._detailStat('ID', nodeId));
        if (explorableTypes.includes(type) && named) {
            const btn = document.createElement('button');
            btn.className = 'btn-outline-primary btn-sm w-full mb-3 explore-node-btn';
            btn.dataset.name = details.name;
            if (nodeId) btn.dataset.id = nodeId;
            btn.dataset.type = type;
            const icon = document.createElement('i');
            icon.className = 'material-symbols-outlined mr-1'; icon.textContent = 'hub'; icon.style.fontSize = '18px';
            btn.append(icon, `Explore ${details.name}`);
            nodes.push(btn);
        }

        if (type === 'artist') {
            nodes.push(this._detailStat('Releases', details.release_count || 0));
            if (details.genres?.length) nodes.push(this._detailTags('Genres', details.genres));
            if (details.styles?.length) nodes.push(this._detailTags('Styles', details.styles));
            if (details.groups?.length) nodes.push(this._detailTags('Groups', details.groups));
            if (window.authManager.isLoggedIn() && details.id) {
                nodes.push(this._gapAnalysisButton('artist', details.id, entityName));
            }
            // Collaborators section
            const collabSection = document.createElement('div');
            collabSection.className = 'detail-section mt-3';
            const collabHeading = document.createElement('h6');
            collabHeading.textContent = 'Collaborators';
            const collabContainer = document.createElement('div');
            collabContainer.id = 'collaboratorsContainer';
            const collabLoading = document.createElement('p');
            collabLoading.className = 'text-text-mid text-sm';
            collabLoading.textContent = 'Loading...';
            collabContainer.appendChild(collabLoading);
            collabSection.append(collabHeading, collabContainer);
            nodes.push(collabSection);
            // Trigger async load
            if (window.collaboratorsPanel && details.id) {
                window.collaboratorsPanel.load(details.id, collabContainer);
            }
        } else if (type === 'release') {
            if (details.year) nodes.push(this._detailStat('Year', details.year));
            // Country sits with the year rather than among the tags below: the two
            // together are what name an edition, and a collector comparing a
            // pressing to the object in their hand reads them as one line.
            if (details.country) nodes.push(this._detailStat('Country', details.country));
            if (details.artists?.length) nodes.push(this._detailTags('Artists', details.artists));
            if (details.labels?.length) nodes.push(this._detailTags('Labels', details.labels));
            if (details.genres?.length) nodes.push(this._detailTags('Genres', details.genres));
            if (details.styles?.length) nodes.push(this._detailTags('Styles', details.styles));
            // The markings on the object and the companies that made it (ADR 0011).
            // Rendered in the order the producer published them: an identifiers
            // block lists the runout inscriptions side by side, and resorting them
            // would separate an A-side from its B-side.
            nodes.push(...this._releaseIdentifiers(details.identifiers));
            nodes.push(...this._releaseCredits(details.companies));
        } else if (type === 'label') {
            nodes.push(this._detailStat('Releases', details.release_count || 0));
            nodes.push(this._labelLongevityBlock(details, nodeId));
            if (window.authManager.isLoggedIn() && details.id) {
                nodes.push(this._gapAnalysisButton('label', details.id, entityName));
            }
        } else if (type === 'genre' || type === 'style') {
            nodes.push(this._detailStat('Artists', details.artist_count || 0));
        }

        if (nodes.length === 0) {
            const p = document.createElement('p');
            p.className = 'text-text-mid';
            p.textContent = 'No additional details';
            nodes.push(p);
        }

        return nodes;
    }

    /**
     * The catalogue markings printed on the record, as rows of type and value.
     *
     * The type is spelled for a person where the vocabulary has a name a
     * collector would use, and shown raw otherwise. A type this map has not
     * heard of is a real marking on a real object — hiding it, or calling it
     * something it is not, would lose the one fact the collector can check.
     *
     * @param {Array<object>|undefined} identifiers - The ADR 0011 identifiers items
     * @returns {Array<HTMLElement>} Zero or one section
     */
    _releaseIdentifiers(identifiers) {
        const items = (identifiers || []).filter(item => item && item.value);
        if (!items.length) return [];
        return [this._detailRows('Identifiers', items.map(item => [
            ExploreApp.IDENTIFIER_LABELS[item.type] || item.type || 'Identifier',
            item.description ? `${item.value} (${item.description})` : String(item.value),
        ]))];
    }

    /**
     * Who made the record, as rows of role and company.
     *
     * The role is the producer's own word for it ("Pressed By", "Distributed
     * By"): it is printed on the sleeve in those words, and normalising it into
     * a house vocabulary would stop it matching what the collector is reading.
     *
     * @param {Array<object>|undefined} companies - The ADR 0011 companies items
     * @returns {Array<HTMLElement>} Zero or one section
     */
    _releaseCredits(companies) {
        const items = (companies || []).filter(item => item && item.name);
        if (!items.length) return [];
        return [this._detailRows('Credits', items.map(item => [item.role || 'Credited', String(item.name)]))];
    }

    _detailRows(label, rows) {
        const section = document.createElement('div');
        section.className = 'detail-section';
        section.dataset.detailSection = label.toLowerCase();
        const heading = document.createElement('h6');
        heading.textContent = label;
        section.appendChild(heading);
        rows.forEach(([term, value]) => {
            const row = document.createElement('div');
            row.className = 'detail-row';
            const termEl = document.createElement('span');
            termEl.className = 'term';
            termEl.textContent = term;
            const valueEl = document.createElement('span');
            valueEl.className = 'value';
            valueEl.textContent = value;
            row.append(termEl, valueEl);
            section.appendChild(row);
        });
        return section;
    }

    /**
     * How long a label has been active, from the label-details response (computed by label id,
     * so two labels sharing a name show their own values). A placeholder label (Not On Label and
     * the like) gets the placeholder explanation instead; the producer's is_placeholder decides,
     * no name test lives here. A stamped longevity_rank is shown as "#N of M" with no lookup; otherwise
     * the rank is filled in once the stored top 50 is known.
     * Every value goes in through textContent, so no label text is parsed as HTML.
     * @param {Object} details - Label details from /api/node/{id}?type=label
     * @param {string} nodeId - Node id, used when the payload carries no id
     * @returns {HTMLElement}
     */
    _labelLongevityBlock(details, nodeId) {
        const block = document.createElement('div');
        block.className = 'label-longevity';
        const heading = document.createElement('div');
        heading.className = 'label-longevity-title';
        heading.textContent = 'Longevity';
        block.appendChild(heading);

        const note = (className, text) => {
            const p = document.createElement('p');
            p.className = className;
            p.textContent = text;
            block.appendChild(p);
        };

        if (details.is_placeholder) {
            const text = typeof InsightsPanel !== 'undefined' ? InsightsPanel.PLACEHOLDER_NOTE : '';
            block.classList.add('label-longevity-placeholder');
            note('label-longevity-note text-text-mid', text);
            return block;
        }
        if (details.first_year == null) {
            note('label-longevity-note text-text-mid', 'No dated releases');
            return block;
        }

        const last = details.last_year == null ? 'present' : String(details.last_year);
        block.appendChild(this._detailStat('Active', `${details.first_year}\u2013${last}`));
        if (details.years_active != null) block.appendChild(this._detailStat('Years active', details.years_active));
        if (details.peak_decade != null) block.appendChild(this._detailStat('Peak decade', `${details.peak_decade}s`));

        if (typeof details.longevity_rank === 'number') {
            // The producer stamped the full-catalog rank: show it without the top-50 lookup.
            const of = typeof details.longevity_rank_of === 'number' ? ` of ${details.longevity_rank_of.toLocaleString()}` : '';
            const ranked = this._detailStat('Rank', `#${details.longevity_rank.toLocaleString()}${of}`);
            ranked.classList.add('label-longevity-rank');
            block.appendChild(ranked);
            block._rankReady = Promise.resolve();
            return block;
        }

        const rank = this._detailStat('Rank', '\u2026');
        rank.classList.add('label-longevity-rank');
        block.appendChild(rank);
        const value = rank.querySelector('.value');
        const labelId = String(details.id ?? nodeId);
        block._rankReady = this._labelTopFifty().then((ranks) => {
            if (!ranks) {
                rank.remove();
            } else if (ranks.has(labelId)) {
                value.textContent = `#${ranks.get(labelId)} of the top 50`;
            } else {
                value.textContent = 'outside the top 50';
            }
        });
        return block;
    }

    /**
     * Ranks of the stored top 50 longest-running real labels, by label id. One fetch serves every
     * label viewed for a few minutes; a failed fetch is not cached.
     * @returns {Promise<Map<string, number>|null>} label id to rank, or null when unavailable
     */
    _labelTopFifty() {
        const now = Date.now();
        if (this._labelTopFiftyCache && now - this._labelTopFiftyCache.at < 5 * 60 * 1000) {
            return this._labelTopFiftyCache.promise;
        }
        const promise = (async () => {
            let data = null;
            try {
                data = await window.apiClient.getInsightsLabelLongevity(50, false);
            } catch {
                data = null;
            }
            if (!Array.isArray(data?.items)) return null;
            return new Map(data.items.filter(item => item.label_id != null).map(item => [String(item.label_id), item.rank]));
        })();
        this._labelTopFiftyCache = { at: now, promise };
        promise.then((ranks) => {
            if (!ranks && this._labelTopFiftyCache?.promise === promise) this._labelTopFiftyCache = null;
        });
        return promise;
    }

    _detailStat(label, value) {
        const div = document.createElement('div');
        div.className = 'detail-stat';
        const labelEl = document.createElement('span');
        labelEl.className = 'label';
        labelEl.textContent = label;
        const valueEl = document.createElement('span');
        valueEl.className = 'value';
        valueEl.textContent = label === 'Year' ? value : (typeof value === 'number' ? value.toLocaleString() : value);
        div.append(labelEl, valueEl);
        return div;
    }

    _gapAnalysisButton(entityType, entityId, entityName) {
        const btn = document.createElement('button');
        btn.className = 'btn-outline-warning btn-sm w-full mt-3 gap-analysis-btn';
        const icon = document.createElement('i');
        icon.className = 'material-symbols-outlined mr-1'; icon.textContent = 'search_off'; icon.style.fontSize = '18px';
        btn.append(icon, 'What am I missing?');
        btn.addEventListener('click', () => {
            const panel = document.getElementById('infoPanel');
            if (panel) panel.classList.remove('open');
            window.userPanes.loadGapAnalysis(entityType, entityId, true);
        });
        return btn;
    }

    _detailTags(label, tags) {
        const section = document.createElement('div');
        section.className = 'detail-section';
        const heading = document.createElement('h6');
        heading.textContent = label;
        const tagsDiv = document.createElement('div');
        tagsDiv.className = 'detail-tags';
        tags.forEach(t => {
            const span = document.createElement('span');
            span.className = 'detail-tag';
            span.textContent = t;
            tagsDiv.appendChild(span);
        });
        section.append(heading, tagsDiv);
        return section;
    }
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    window.exploreApp = new ExploreApp();

    // Initialize NLQ pill and strip. nlq.js sets window.NlqInit before app.js runs.
    // (When loaded as an ES module the equivalent would be: import { initNlq } from './nlq.js')
    if (typeof window !== 'undefined' && window.apiClient) {
        const nlqInit = window.NlqInit;
        if (typeof nlqInit === 'function') {
            nlqInit({
                app: window.exploreApp,
                apiClient: window.apiClient,
            });
        }
    }

    // Discography Strata. strata-explore.js is a module (it imports three.js), so it sets
    // window.StrataInit before DOMContentLoaded, the way nlq.js does.
    const strataInit = window.StrataInit;
    if (typeof strataInit === 'function') strataInit({ app: window.exploreApp });
});

// ============================================================
// Find Path
// ============================================================

(function initPathFinder() {
    'use strict';

    // DOM refs
    const fromInput    = document.getElementById('pathFromInput');
    const toInput      = document.getElementById('pathToInput');
    const fromTypeBtn  = document.getElementById('pathFromTypeBtn');
    const toTypeBtn    = document.getElementById('pathToTypeBtn');
    const fromDropdown = document.getElementById('pathFromDropdown');
    const toDropdown   = document.getElementById('pathToDropdown');
    const connectBtn   = document.getElementById('pathConnectBtn');
    const loadingEl    = document.getElementById('pathLoading');
    const placeholder  = document.getElementById('pathPlaceholder');
    const resultEl     = document.getElementById('pathResult');
    const summaryEl    = document.getElementById('pathResultSummary');
    const chainEl      = document.getElementById('pathChain');
    const errorEl      = document.getElementById('pathError');
    const ambiguousEl  = document.getElementById('pathAmbiguous');

    if (!fromInput) return;  // pane not in DOM

    let fromType = 'artist';
    let toType   = 'artist';
    // Label node ids for the ends. An autocomplete pick sets one; typing or changing the type drops it,
    // because the id belongs to the name that was picked.
    let fromId = null;
    let toId   = null;

    // Type selectors
    document.querySelectorAll('[data-path-from-type]').forEach(link => {
        link.addEventListener('click', e => {
            e.preventDefault();
            fromType = e.currentTarget.dataset.pathFromType;
            fromId = null;
            fromTypeBtn.textContent = fromType.charAt(0).toUpperCase() + fromType.slice(1);
        });
    });
    document.querySelectorAll('[data-path-to-type]').forEach(link => {
        link.addEventListener('click', e => {
            e.preventDefault();
            toType = e.currentTarget.dataset.pathToType;
            toId = null;
            toTypeBtn.textContent = toType.charAt(0).toUpperCase() + toType.slice(1);
        });
    });

    // ----------------------------------------------------------------
    // Autocomplete wiring
    // ----------------------------------------------------------------

    function wireAutocomplete(input, dropdown, getType, setId) {
        let debounceTimer;
        input.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            setId(null);
            const q = input.value.trim();
            dropdown.textContent = '';
            dropdown.classList.remove('show');
            if (q.length < 3) return;
            debounceTimer = setTimeout(async () => {
                let results;
                try {
                    results = await window.apiClient.autocomplete(q, getType(), 8);
                } catch {
                    // No suggestions to offer; the path search itself reports an unreachable catalog.
                    results = [];
                }
                // The visitor may have tabbed or tapped on while this was in flight. A list that opens now
                // would stay over the buttons below, Connect included.
                if (document.activeElement !== input) return;
                if (!results.length) return;
                dropdown.textContent = '';
                results.forEach(r => {
                    const item = document.createElement('div');
                    item.className = 'autocomplete-item';
                    item.textContent = r.name;       // textContent — safe
                    item.addEventListener('mousedown', e => {
                        e.preventDefault();
                        input.value = r.name;
                        setId(r.id ?? null);
                        dropdown.textContent = '';
                        dropdown.classList.remove('show');
                    });
                    dropdown.appendChild(item);
                });
                dropdown.classList.add('show');
            }, 220);
        });
        input.addEventListener('blur', () => {
            clearTimeout(debounceTimer);
            setTimeout(() => { dropdown.classList.remove('show'); }, 150);
        });
    }

    wireAutocomplete(fromInput, fromDropdown, () => fromType, (id) => { fromId = id; });
    wireAutocomplete(toInput,   toDropdown,   () => toType,   (id) => { toId = id; });

    // ----------------------------------------------------------------
    // Render helpers
    // ----------------------------------------------------------------

    function setVisible(el, visible) {
        // The loading overlay uses .active for display; all others use .hidden
        if (el === loadingEl) {
            el.classList.toggle('active', visible);
        } else {
            el.classList.toggle('hidden', !visible);
        }
    }

    function showError(msg) {
        setVisible(loadingEl, false);
        setVisible(placeholder, false);
        setVisible(resultEl, false);
        errorEl.textContent = msg;          // textContent — safe
        setVisible(errorEl, true);
    }

    function buildNodeCard(node) {
        const card = document.createElement('div');
        card.className = 'path-node';

        const typeSpan = document.createElement('span');
        typeSpan.className = 'path-node-type';
        typeSpan.textContent = node.type;   // textContent — safe

        const nameSpan = document.createElement('span');
        nameSpan.className = 'path-node-name';
        const label = GraphLabels.rowName(node);
        nameSpan.title = label;
        nameSpan.textContent = label;   // textContent — safe

        card.appendChild(typeSpan);
        card.appendChild(nameSpan);
        return card;
    }

    function buildEdge(relType) {
        const edge = document.createElement('div');
        edge.className = 'path-edge';

        const arrowWrap = document.createElement('span');
        arrowWrap.className = 'path-edge-arrow';
        const arrowIcon = document.createElement('i');
        arrowIcon.className = 'material-symbols-outlined'; arrowIcon.textContent = 'arrow_forward';
        arrowWrap.appendChild(arrowIcon);

        const label = document.createElement('span');
        label.className = 'path-edge-label';
        label.textContent = relType || '';  // textContent — safe

        edge.appendChild(arrowWrap);
        edge.appendChild(label);
        return edge;
    }

    function renderPath(data) {
        chainEl.textContent = '';
        summaryEl.textContent = `Path length: ${data.length} hop${data.length === 1 ? '' : 's'}`;

        data.path.forEach((node, i) => {
            if (i > 0) {
                chainEl.appendChild(buildEdge(node.rel));
            }
            chainEl.appendChild(buildNodeCard(node));
        });

        setVisible(loadingEl, false);
        setVisible(placeholder, false);
        setVisible(errorEl, false);
        setVisible(resultEl, true);
    }

    // ----------------------------------------------------------------
    // Connect button
    // ----------------------------------------------------------------

    // Resolves what the search came to, for the Ask pill's find_path: 'found', 'none' (the catalog
    // looked and there is no path), 'notFound' (an end is not in the catalog), 'ambiguous' (a label
    // name to pick from), 'empty' (an end was left blank) or 'error'.
    async function handleConnect() {
        const fromName = fromInput.value.trim();
        const toName   = toInput.value.trim();

        if (!fromName || !toName) {
            showError('Please enter both a "From" and "To" entity.');
            return 'empty';
        }

        setVisible(placeholder, false);
        setVisible(resultEl, false);
        setVisible(errorEl, false);
        setVisible(loadingEl, true);
        connectBtn.disabled = true;
        clearLabelPicker('pathAmbiguous');

        try {
            const data = await window.apiClient.findPath(fromName, fromType, toName, toType, 10, { fromId, toId });

            if (!data) {
                showError('An error occurred. Please try again.');
                return 'error';
            }
            if (data.notFound) {
                showError(data.error || 'One or both entities not found.');
                return 'notFound';
            }
            if (data.ambiguous) {
                // A bare label name matched several labels. Work out which end it is (the candidates carry the
                // name), list them in the picker, and retry with the id of the one picked.
                const fromAmbiguous = fromType === 'label'
                    && (!data.candidates.length || data.candidates.some(c => c.name === fromName));
                const end = (fromAmbiguous || toType !== 'label') ? 'from' : 'to';
                const name = end === 'from' ? fromName : toName;
                if (!ambiguousEl) {
                    showError(data.error || 'A label name matches several labels.');
                    return 'ambiguous';
                }
                setVisible(loadingEl, false);
                setVisible(placeholder, false);
                setVisible(resultEl, false);
                setVisible(errorEl, false);
                renderLabelPicker('pathAmbiguous', { name, candidates: data.candidates }, (candidate) => {
                    if (end === 'from') fromId = candidate.id;
                    else toId = candidate.id;
                    handleConnect();
                });
                return 'ambiguous';
            }
            if (!data.found) {
                summaryEl.textContent =
                    `No path found between "${fromName}" and "${toName}" within the search depth.`;
                chainEl.textContent = '';
                setVisible(loadingEl, false);
                setVisible(placeholder, false);
                setVisible(errorEl, false);
                setVisible(resultEl, true);
                return 'none';
            }

            renderPath(data);
            return 'found';
        } finally {
            connectBtn.disabled = false;
        }
    }

    // The Ask pill's find_path action (nlq-handlers.js): fill both ends and run the same search
    // the Connect button does, so the result, or the reason there is none, shows in this pane.
    const PATH_TYPES = ['artist', 'genre', 'label', 'style'];
    const typeLabel = (type) => type.charAt(0).toUpperCase() + type.slice(1);
    window.pathFinder = {
        find({ from, to, fromType: wantedFrom, toType: wantedTo }) {
            for (const type of [wantedFrom, wantedTo]) {
                if (!PATH_TYPES.includes(type)) {
                    throw new Error(`Find Path connects artists, genres, labels and styles, not a ${type}`);
                }
            }
            fromInput.value = from;
            toInput.value = to;
            fromType = wantedFrom;
            toType = wantedTo;
            fromId = null;
            toId = null;
            fromTypeBtn.textContent = typeLabel(fromType);
            toTypeBtn.textContent = typeLabel(toType);
            return handleConnect();
        },
    };

    connectBtn.addEventListener('click', handleConnect);
    [fromInput, toInput].forEach(el => {
        el.addEventListener('keydown', e => {
            if (e.key === 'Enter') handleConnect();
        });
    });
})();
