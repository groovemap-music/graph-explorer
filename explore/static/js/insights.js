/**
 * Insights panel — displays precomputed analytics from the Insights Service.
 * Includes auto-refresh polling (#132).
 */

// The tiles the Ask pill's open_insight_tile can open, by the names a tile id may take. Each value
// is a `data-insight-tile` in index.html.
const INSIGHT_TILES = {
    top_artists: 'top_artists',
    artists: 'top_artists',
    genre_trends: 'genre_trends',
    label_longevity: 'label_longevity',
    longest_running_labels: 'label_longevity',
    this_month: 'this_month',
    this_month_in_music_history: 'this_month',
    data_completeness: 'data_completeness',
    completeness: 'data_completeness',
    genre_atlas: 'genre_atlas',
    atlas: 'genre_atlas',
};

class InsightsPanel {
    constructor() {
        this._loaded = false;
        // The last load could not read any insight; polling loads again once they answer.
        this._unavailable = false;
        this._isLoading = false;
        this._pollInterval = null;
        this._lastComputedAt = null;
        this._selectedGenre = 'Rock';
        // Placeholder labels (Not On Label, self-releases) are hidden until the user asks. The choice is
        // shared with the Trends timeline (label-longevity-state.js), so both checkboxes always agree.
        this._longevityRequest = 0;
        window.labelLongevityState.subscribe((include) => {
            const box = document.getElementById('insightsIncludePlaceholders');
            if (box) box.checked = include;
            return this._loadLabelLongevity();
        });

        this._container = document.getElementById('insightsPane');
        this._loading = document.getElementById('insightsLoading');
        this._placeholder = document.getElementById('insightsPlaceholder');
        this._content = document.getElementById('insightsContent');

        const toggle = document.getElementById('insightsIncludePlaceholders');
        if (toggle) {
            toggle.checked = window.labelLongevityState.includePlaceholders;
            toggle.addEventListener('change', () => this.setIncludePlaceholders(toggle.checked));
        }
    }

    load() {
        if (this._isLoading) return this._loadPromise; // Prevent concurrent loads
        this._isLoading = true;
        this._loadPromise = this._load();
        return this._loadPromise;
    }

    /**
     * Resolves once the load in flight (if any) has finished. The Ask pill's open_insight_tile
     * waits on it, so it ticks the tile only when the pane has the insights to show.
     * @returns {Promise<void>}
     */
    settled() {
        return this._loadPromise ?? Promise.resolve();
    }

    /** True when the last load could not read any insight. */
    get unavailable() {
        return this._unavailable;
    }

    async _load() {

        if (this._loading) this._loading.classList.add('active');
        if (this._placeholder) this._placeholder.classList.add('hidden');

        try {
            const [artists, thisMonth, completeness, status] = await Promise.all([
                window.apiClient.getInsightsTopArtists(10),
                window.apiClient.getInsightsThisMonth(),
                window.apiClient.getInsightsDataCompleteness(),
                window.apiClient.getInsightsStatus(),
            ]);

            // Each call resolves to null only on an error status, so all four null means the
            // insights could not be read at all. Insights that are reachable but not computed yet
            // still answer, and each tile says "No data available yet" on its own.
            const hasData = artists || thisMonth || completeness || status;
            if (!hasData) {
                this._showUnavailable();
                return;
            }

            this._unavailable = false;
            if (this._content) this._content.classList.remove('hidden');

            this._renderTopArtists(artists);
            await this._loadLabelLongevity();
            this._renderThisMonth(thisMonth);
            this._renderDataCompleteness(completeness);
            this._renderStatus(status);
            await this._loadGenreTrends(this._selectedGenre);

            // Store timestamps for polling
            if (status?.statuses) {
                this._lastComputedAt = new Map(
                    status.statuses.map(s => [s.insight_type, s.last_computed])
                );
            }

            this._loaded = true;
            this._revealFocusedTile();
        } catch {
            this._showUnavailable();
        } finally {
            this._isLoading = false;
            if (this._loading) this._loading.classList.remove('active');
        }
    }

    /**
     * Mark one tile and scroll to it once the pane shows (the Ask pill's open_insight_tile).
     * Throws for a tile the pane does not have, so nothing changes for a made-up id.
     * @param {string} tileId - e.g. "top_artists", "top-artists", "Label longevity"
     * @returns {string} the tile opened
     */
    openTile(tileId) {
        const key = INSIGHT_TILES[String(tileId ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')];
        const tile = key ? document.querySelector(`[data-insight-tile="${key}"]`) : null;
        if (!tile) throw new Error(`the Insights pane has no "${tileId}" tile`);
        document.querySelectorAll('[data-insight-tile].insights-tile-focused')
            .forEach((el) => el.classList.remove('insights-tile-focused'));
        tile.classList.add('insights-tile-focused');
        this._focusedTile = tile;
        // The pane is shown after this returns; scroll once it is (and again when it has loaded).
        setTimeout(() => this._revealFocusedTile(), 0);
        return key;
    }

    _revealFocusedTile() {
        this._focusedTile?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }

    /** The insights could not be read; the placeholder says so, and polling retries (_checkForUpdates). */
    _showUnavailable() {
        this._unavailable = true;
        if (this._content) this._content.classList.add('hidden');
        if (this._placeholder) this._placeholder.classList.remove('hidden');
    }

    // ----------------------------------------------------------------
    // Top Artists
    // ----------------------------------------------------------------

    _renderTopArtists(data) {
        const el = document.getElementById('insightsTopArtists');
        if (!el) return;

        if (!data?.items?.length) {
            el.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid text-sm';
            msg.textContent = 'No data available yet';
            el.appendChild(msg);
            return;
        }

        const rows = data.items.map(a => {
            const tr = document.createElement('tr');
            const tdRank = document.createElement('td');
            tdRank.className = 'insights-table-cell text-text-mid';
            tdRank.textContent = String(a.rank);
            const tdName = document.createElement('td');
            tdName.className = 'insights-table-cell';
            tdName.textContent = a.artist_name;
            const tdCount = document.createElement('td');
            tdCount.className = 'insights-table-cell text-right text-text-mid';
            tdCount.textContent = a.edge_count.toLocaleString();
            tr.append(tdRank, tdName, tdCount);
            return tr;
        });

        el.textContent = '';
        const table = document.createElement('table');
        table.className = 'insights-table';

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['#', 'Artist', 'Connections'].forEach((text, i) => {
            const th = document.createElement('th');
            th.className = 'insights-table-header' + (i === 2 ? ' text-right' : '');
            th.textContent = text;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);

        const tbody = document.createElement('tbody');
        rows.forEach(r => tbody.appendChild(r));
        table.append(thead, tbody);
        el.appendChild(table);
    }

    // ----------------------------------------------------------------
    // Longest-running labels
    // ----------------------------------------------------------------

    static PLACEHOLDER_NOTE = 'Releases with no label, usually white labels, bootlegs or test pressings.';

    /** Show or hide placeholder labels, then reload the list. Real labels keep their ranks either way. */
    async setIncludePlaceholders(include) {
        await window.labelLongevityState.setIncludePlaceholders(include);
    }

    async _loadLabelLongevity() {
        const request = ++this._longevityRequest;
        const include = window.labelLongevityState.includePlaceholders;
        let data = null;
        try {
            data = await window.apiClient.getInsightsLabelLongevity(20, include);
        } catch {
            data = null;
        }
        // A slower response for the previous choice must not overwrite the current one.
        if (request !== this._longevityRequest) return;
        this._renderLabelLongevity(data);
    }

    _renderLabelLongevity(data) {
        const el = document.getElementById('insightsLabelLongevity');
        if (!el) return;

        if (!data?.items?.length) {
            el.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid text-sm';
            msg.textContent = 'No label data available yet';
            el.appendChild(msg);
            return;
        }

        const tbody = document.createElement('tbody');
        for (const label of data.items) {
            const tr = document.createElement('tr');
            if (label.is_placeholder) tr.className = 'insights-placeholder-row';

            // A placeholder never shows its stored rank (it sits after every real label's); real labels do.
            const tdRank = document.createElement('td');
            tdRank.className = 'insights-table-cell text-text-mid';
            if (label.is_placeholder) {
                const tag = document.createElement('span');
                tag.className = 'insights-placeholder-tag';
                tag.textContent = 'placeholder';
                tdRank.appendChild(tag);
            } else {
                tdRank.textContent = String(label.rank);
            }

            const tdName = document.createElement('td');
            tdName.className = 'insights-table-cell';
            tdName.textContent = label.label_name;
            if (label.is_placeholder) {
                const note = document.createElement('span');
                note.className = 'insights-placeholder-note';
                note.textContent = InsightsPanel.PLACEHOLDER_NOTE;
                tdName.appendChild(note);
            }

            const tdActive = document.createElement('td');
            tdActive.className = 'insights-table-cell text-text-mid';
            const end = label.still_active || label.last_year == null ? 'present' : String(label.last_year);
            tdActive.textContent = `${label.first_year}\u2013${end}`;

            const tdYears = document.createElement('td');
            tdYears.className = 'insights-table-cell text-right text-text-mid';
            tdYears.textContent = String(label.years_active);

            const tdReleases = document.createElement('td');
            tdReleases.className = 'insights-table-cell text-right text-text-mid';
            tdReleases.textContent = label.total_releases.toLocaleString();

            tr.append(tdRank, tdName, tdActive, tdYears, tdReleases);
            tbody.appendChild(tr);
        }

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['#', 'Label', 'Active', 'Years', 'Releases'].forEach((text, i) => {
            const th = document.createElement('th');
            th.className = 'insights-table-header' + (i >= 3 ? ' text-right' : '');
            th.textContent = text;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);

        const table = document.createElement('table');
        table.className = 'insights-table';
        table.append(thead, tbody);
        el.textContent = '';
        el.appendChild(table);
    }

    // ----------------------------------------------------------------
    // Genre Trends
    // ----------------------------------------------------------------

    async _loadGenreTrends(genre) {
        this._selectedGenre = genre;

        // Update active chip
        document.querySelectorAll('.insights-genre-chip').forEach(chip => {
            chip.classList.toggle('active', chip.dataset.genre === genre);
        });

        const data = await window.apiClient.getInsightsGenreTrends(genre);
        // Guard against out-of-order responses (migration-regression-5fg0): a
        // slower request for a previously-selected genre can resolve after
        // a faster one for the currently-selected genre. Bail if the
        // response is no longer for the active chip.
        if (this._selectedGenre !== genre) return;
        this._renderGenreTrends(data);
    }

    _renderGenreTrends(data) {
        const el = document.getElementById('insightsGenreChart');
        if (!el) return;

        if (!data?.trends?.length) {
            el.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid text-sm';
            msg.textContent = 'No trend data for this genre';
            el.appendChild(msg);
            return;
        }

        const decades = data.trends.map(t => t.decade);
        const counts = data.trends.map(t => t.release_count);

        const s = ChartTheme.series();
        const trace = {
            x: decades,
            y: counts,
            type: 'scatter',
            mode: 'lines+markers',
            fill: 'tozeroy',
            fillcolor: ChartTheme.alpha(s.accent, 0.15),
            line: { color: s.accent, width: 2 },
            marker: { color: s.accent, size: 6 },
            name: data.genre,
        };

        const c = ChartTheme.colors();
        const layout = {
            paper_bgcolor: 'transparent',
            plot_bgcolor: 'transparent',
            margin: { t: 10, r: 20, b: 40, l: 50 },
            xaxis: {
                title: { text: 'Decade' },
                color: c.textMid,
                gridcolor: c.grid,
                tickformat: 'd',
            },
            yaxis: {
                title: { text: 'Releases' },
                color: c.textMid,
                gridcolor: c.grid,
            },
            font: { color: c.textHigh, family: 'system-ui, sans-serif' },
            showlegend: false,
            height: 250,
        };

        ChartTheme.whenPlotly(() => {
            Plotly.purge(el);
            Plotly.newPlot(el, [trace], layout, { responsive: true, displayModeBar: false });
            ChartTheme.track(el, () => {
                const t = ChartTheme.colors();
                return {
                    'xaxis.color': t.textMid,
                    'xaxis.gridcolor': t.grid,
                    'yaxis.color': t.textMid,
                    'yaxis.gridcolor': t.grid,
                    'font.color': t.textHigh,
                };
            }, () => {
                const t = ChartTheme.series();
                return {
                    update: {
                        'line.color': t.accent,
                        'marker.color': t.accent,
                        fillcolor: ChartTheme.alpha(t.accent, 0.15),
                    },
                    traces: [0],
                };
            });
        });
    }

    // ----------------------------------------------------------------
    // This Month in Music History
    // ----------------------------------------------------------------

    _renderThisMonth(data) {
        const el = document.getElementById('insightsThisMonth');
        if (!el) return;

        if (!data?.items?.length) {
            el.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid text-sm';
            msg.textContent = 'No anniversaries this month';
            el.appendChild(msg);
            return;
        }

        // Group by anniversary
        const groups = new Map();
        for (const item of data.items) {
            const key = item.anniversary;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }

        el.textContent = '';
        for (const [years, items] of groups) {
            const section = document.createElement('div');
            section.className = 'insights-anniversary-group';

            const heading = document.createElement('h4');
            heading.className = 'insights-anniversary-heading';
            heading.textContent = `${years} Years Ago`;
            section.appendChild(heading);

            const list = document.createElement('div');
            list.className = 'insights-anniversary-list';
            for (const item of items) {
                const card = document.createElement('div');
                card.className = 'insights-anniversary-card';

                const title = document.createElement('span');
                title.className = 'insights-anniversary-title';
                title.textContent = item.title;

                const artist = document.createElement('span');
                artist.className = 'insights-anniversary-artist';
                artist.textContent = item.artist_name || 'Unknown Artist';

                const year = document.createElement('span');
                year.className = 'insights-anniversary-year';
                year.textContent = String(item.release_year);

                card.append(title, artist, year);
                list.appendChild(card);
            }
            section.appendChild(list);
            el.appendChild(section);
        }
    }

    // ----------------------------------------------------------------
    // Data Completeness
    // ----------------------------------------------------------------

    _renderDataCompleteness(data) {
        const el = document.getElementById('insightsCompleteness');
        if (!el) return;

        if (!data?.items?.length) {
            el.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid text-sm';
            msg.textContent = 'No completeness data available';
            el.appendChild(msg);
            return;
        }

        el.textContent = '';
        for (const item of data.items) {
            const row = document.createElement('div');
            row.className = 'insights-completeness-row';

            const label = document.createElement('span');
            label.className = 'insights-completeness-label';
            label.textContent = item.entity_type.charAt(0).toUpperCase() + item.entity_type.slice(1);

            const barContainer = document.createElement('div');
            barContainer.className = 'insights-completeness-bar-container';

            const bar = document.createElement('div');
            bar.className = 'insights-completeness-bar';
            // null means the entity has no scorable field (artists and labels once images left the score).
            // It is not 0%: show n/a with an empty bar, and let the rest of the panel render.
            const hasScore = typeof item.completeness_pct === 'number' && Number.isFinite(item.completeness_pct);
            bar.style.width = hasScore ? `${Math.min(100, item.completeness_pct)}%` : '0%';

            const pct = document.createElement('span');
            pct.className = 'insights-completeness-pct';
            pct.textContent = hasScore ? `${item.completeness_pct.toFixed(1)}%` : 'n/a';

            const count = document.createElement('span');
            count.className = 'insights-completeness-count';
            count.textContent = item.total_count.toLocaleString();

            barContainer.appendChild(bar);
            row.append(label, barContainer, pct, count);
            el.appendChild(row);
        }
    }

    // ----------------------------------------------------------------
    // Status Footer
    // ----------------------------------------------------------------

    _renderStatus(data) {
        const el = document.getElementById('insightsStatus');
        if (!el) return;

        if (!data?.statuses?.length) {
            el.textContent = '';
            return;
        }

        const latest = data.statuses
            .filter(s => s.last_computed)
            .map(s => new Date(s.last_computed))
            .sort((a, b) => b - a)[0];

        // analytics-engine answers completed, never_run, running, kept_previous (nothing new, the previous rows
        // are still served), stale, interrupted and failed. Only the last three need attention.
        const healthy = ['completed', 'never_run', 'running', 'kept_previous'];
        const allHealthy = data.statuses.every(s => healthy.includes(s.status));

        el.textContent = '';
        const wrapper = document.createElement('div');
        wrapper.className = 'insights-status-bar';

        if (latest) {
            const timeAgo = this._timeAgo(latest);
            const timeSpan = document.createElement('span');
            timeSpan.className = 'text-text-mid text-xs';
            timeSpan.textContent = `Last computed ${timeAgo}`;
            wrapper.appendChild(timeSpan);
        }

        const statusDot = document.createElement('span');
        statusDot.className = `insights-status-dot ${allHealthy ? 'healthy' : 'warning'}`;
        statusDot.textContent = allHealthy ? 'All healthy' : 'Issues detected';
        wrapper.appendChild(statusDot);

        el.appendChild(wrapper);
    }

    _timeAgo(date) {
        const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
        if (seconds < 60) return 'just now';
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes}m ago`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours}h ago`;
        const days = Math.floor(hours / 24);
        return `${days}d ago`;
    }

    // ----------------------------------------------------------------
    // Auto-refresh polling (#132)
    // ----------------------------------------------------------------

    startPolling() {
        if (this._pollInterval) return;
        this._pollInterval = setInterval(() => this._checkForUpdates(), 60000);
    }

    stopPolling() {
        if (this._pollInterval) {
            clearInterval(this._pollInterval);
            this._pollInterval = null;
        }
    }

    async _checkForUpdates() {
        try {
            const status = await window.apiClient.getInsightsStatus();
            if (!status?.statuses) return;
            if (this._unavailable) {
                // The last load could not read the insights and they answer again: load them now,
                // rather than leave the pane saying they are unavailable until it is reopened.
                await this.load();
                return;
            }

            const newTimestamps = new Map(
                status.statuses.map(s => [s.insight_type, s.last_computed])
            );

            if (this._lastComputedAt && this._hasChanged(newTimestamps)) {
                await this.load();
            }

            this._lastComputedAt = newTimestamps;
        } catch {
            // Skip this poll, retry next interval
        }
    }

    _hasChanged(newTimestamps) {
        if (!this._lastComputedAt) return false;
        if (newTimestamps.size !== this._lastComputedAt.size) return true;
        for (const [type, ts] of newTimestamps) {
            if (ts !== this._lastComputedAt.get(type)) return true;
        }
        return false;
    }
}

// Global instance
window.insightsPanel = new InsightsPanel();
