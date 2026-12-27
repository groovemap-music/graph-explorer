/**
 * Credits & Provenance panel — the people behind the music.
 *
 * Provides person search, profile cards, timeline charts, release lists,
 * connections graphs, and role leaderboards.
 */

// Largest page the catalog API accepts for /api/credits/person/{name} (limit 1..500).
const CREDITS_PAGE_SIZE = 500;
// The API limits /api/credits/person/{name} to 60 requests a minute per client; a 429 is waited out.
const CREDITS_MAX_RATE_LIMIT_RETRIES = 5;

const isAbort = (error) => error?.name === 'AbortError';

/** A failed catalog request, carrying the HTTP status it answered with (0: no answer at all). */
class CatalogError extends Error {
    constructor(message, status) {
        super(message);
        this.name = 'CatalogError';
        this.status = status;
    }
}

/**
 * What to say when a credits request drew nothing, by the status it answered with.
 * @param {string} subject what was being loaded, e.g. 'credits for "Bob Ludwig"'
 * @param {number} status HTTP status, 0 when the catalog never answered
 * @param {string} emptyText what a 404 means: nothing there
 * @returns {{icon: string, text: string}}
 */
function failureMessage(subject, status, emptyText) {
    if (status === 404) return { icon: 'search_off', text: emptyText };
    if (status === 0 || status >= 500) {
        return { icon: 'cloud_off', text: 'GrooveMap cannot reach its catalog right now. Try again in a moment.' };
    }
    return { icon: 'error', text: `GrooveMap could not load ${subject} (error ${status}).` };
}

/** Wait ``ms``, rejecting with an AbortError the moment ``signal`` aborts. */
function abortableSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

class CreditsPanel {
    constructor() {
        this._currentPerson = null;
        this._loadId = 0;
        this._loadAbort = null;
        this._allCredits = [];
        this._activeFilter = null;
        this._debounceTimer = null;
        this._leaderboardLoaded = false;
        this._simulation = null;
        this._init();
    }

    _init() {
        const input = document.getElementById('creditsSearchInput');
        if (input) {
            input.addEventListener('input', () => this._onSearchInput(input.value));
            input.addEventListener('keydown', (e) => this._onSearchKeydown(e));
        }

        const dropdown = document.getElementById('creditsAutocompleteDropdown');
        if (dropdown) {
            document.addEventListener('click', (e) => {
                if (!dropdown.contains(e.target) && e.target !== input) {
                    dropdown.classList.remove('show');
                }
            });
        }

        const categorySelect = document.getElementById('creditsLeaderboardCategory');
        if (categorySelect) {
            categorySelect.addEventListener('change', () => {
                this._loadLeaderboard(categorySelect.value);
            });
        }
    }

    // ── Search & Autocomplete ─────────────────────────────────────────── //

    _onSearchInput(value) {
        clearTimeout(this._debounceTimer);
        const query = value.trim();
        if (query.length < 2) {
            this._hideDropdown();
            return;
        }
        this._debounceTimer = setTimeout(() => this._searchPerson(query), 300);
    }

    _onSearchKeydown(e) {
        const dropdown = document.getElementById('creditsAutocompleteDropdown');
        if (!dropdown || !dropdown.classList.contains('show')) return;

        const items = dropdown.querySelectorAll('.autocomplete-item');
        const active = dropdown.querySelector('.autocomplete-item.active');
        let idx = Array.from(items).indexOf(active);

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (active) active.classList.remove('active');
            idx = Math.min(idx + 1, items.length - 1);
            items[idx]?.classList.add('active');
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (active) active.classList.remove('active');
            idx = Math.max(idx - 1, 0);
            items[idx]?.classList.add('active');
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const sel = dropdown.querySelector('.autocomplete-item.active');
            if (sel) this._selectPerson(sel.dataset.name);
        } else if (e.key === 'Escape') {
            this._hideDropdown();
        }
    }

    async _searchPerson(query) {
        try {
            const resp = await fetch(`/api/credits/autocomplete?q=${encodeURIComponent(query)}&limit=10`);
            if (!resp.ok) return;
            const data = await resp.json();
            this._showDropdown(data.results || []);
        } catch {
            // Autocomplete is optional; leave the current dropdown unchanged if the request fails.
        }
    }

    _showDropdown(results) {
        const dropdown = document.getElementById('creditsAutocompleteDropdown');
        if (!dropdown) return;

        if (!results.length) {
            dropdown.classList.remove('show');
            return;
        }

        dropdown.textContent = '';
        results.forEach(r => {
            const item = document.createElement('div');
            item.className = 'autocomplete-item';
            item.dataset.name = r.name;
            item.textContent = r.name;
            item.addEventListener('click', () => this._selectPerson(r.name));
            dropdown.appendChild(item);
        });

        dropdown.classList.add('show');
    }

    _hideDropdown() {
        const dropdown = document.getElementById('creditsAutocompleteDropdown');
        if (dropdown) dropdown.classList.remove('show');
    }

    async _selectPerson(name) {
        this._hideDropdown();
        const input = document.getElementById('creditsSearchInput');
        if (input) input.value = name;
        this._currentPerson = name;
        return this._loadPersonData(name);
    }

    /**
     * Open one person's credits, as picking them from the search does. The Ask pill's
     * show_credits action comes through here.
     * @param {string} name
     * @returns {Promise<Error|null>} null once the person's credits are shown; else why they are not
     */
    showPerson(name) {
        return this._selectPerson(name);
    }

    // ── Data Loading ──────────────────────────────────────────────────── //

    async _loadPersonData(name) {
        // A load for someone else may start while this one pages for minutes: stop the old requests
        // now, so they stop spending the rate-limit bucket and the catalog's Neo4j reads.
        if (this._loadAbort) this._loadAbort.abort();
        const controller = new AbortController();
        this._loadAbort = controller;
        const { signal } = controller;
        const loadId = ++this._loadId;
        const current = () => loadId === this._loadId;
        // What stopped the person's credits from showing, for a caller that must say so (Ask).
        let failure = null;

        this._showLoading(true);
        this._hideEmptyState();
        this._clearPersonPanels();

        const getJson = async (path) => {
            const resp = await fetch(path, { signal });
            if (!resp.ok) throw new CatalogError(`${path} failed: HTTP ${resp.status}`, resp.status);
            return resp.json();
        };
        const encoded = encodeURIComponent(name);

        // Each panel renders the moment its own request settles. Credits can take minutes for a large
        // person, and the other three are one request each, so none of them waits for the last page.
        // A superseded load renders nothing.
        const panel = (request, render, { explain = false } = {}) => request.then(
            (data) => { if (current()) render(data); },
            (error) => {
                if (!current() || isAbort(error)) return;
                console.error('Loading a credits panel failed', error);
                if (explain) {
                    failure ??= error;
                    this._showMessage(name, error);
                }
            },
        );

        const credits = this._fetchAllCredits(
            name,
            (loaded, total) => { if (current()) this._showLoadingProgress(loaded, total); },
            (seconds) => { if (current()) this._showLoadingText(`Rate limit reached; continuing in ${seconds}s...`); },
            signal,
        ).then(
            (result) => {
                if (!current()) return;
                this._allCredits = result.credits;
                this._renderReleaseList(this._allCredits, result.total);
            },
            (error) => {
                if (!current() || isAbort(error)) return;
                // Never render a partial list, or the previous person's releases under this name.
                console.error('Loading credits failed', error);
                this._allCredits = [];
                failure ??= error;
                const releases = document.getElementById('creditsReleaseList');
                if (releases) releases.textContent = '';
                document.getElementById('creditsReleaseSection')?.classList.add('hidden');
                this._showMessage(name, error);
            },
        );

        try {
            await Promise.all([
                panel(getJson(`/api/credits/person/${encoded}/profile`), (profile) => this._renderProfile(profile), { explain: true }),
                panel(getJson(`/api/credits/person/${encoded}/timeline`), (timeline) => this._renderTimeline(timeline.timeline || [])),
                panel(
                    getJson(`/api/credits/connections/${encoded}?depth=1&limit=30`),
                    (connections) => this._renderConnections(connections.connections || [], name),
                ),
                credits,
            ]);

            // Load leaderboard on first visit
            if (current() && !this._leaderboardLoaded) {
                this._loadLeaderboard(this._leaderboardCategory());
                this._leaderboardLoaded = true;
            }
            if (!current()) return new Error('a newer request replaced it');
            return failure;
        } finally {
            if (current()) this._showLoading(false);
        }
    }

    /** Show a section whose answer came back empty, with one line that says so in place of its content. */
    _showEmptyNote(section, contentEl, text) {
        contentEl.textContent = '';
        const note = document.createElement('p');
        note.className = 'text-text-mid text-sm credits-empty-note';
        note.textContent = text;
        contentEl.appendChild(note);
        section.classList.remove('hidden');
    }

    /** Say why a person's credits are not shown, where the profile card would be. */
    _showMessage(name, error) {
        const el = document.getElementById('creditsMessage');
        if (!el) return;
        const status = error instanceof CatalogError ? error.status : 0;
        const { icon, text } = failureMessage(`credits for "${name}"`, status, `No credits found for "${name}".`);
        el.textContent = '';
        const glyph = document.createElement('span');
        glyph.className = 'material-symbols-outlined';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = icon;
        const words = document.createElement('span');
        words.textContent = text;
        el.append(glyph, words);
        el.classList.remove('hidden');
    }

    /** Empty the person panels, so a new person never shows the previous one's data while loading. */
    _clearPersonPanels() {
        this._allCredits = [];
        this._activeFilter = null;
        document.getElementById('creditsMessage')?.classList.add('hidden');
        for (const id of ['creditsProfileCard', 'creditsTimelineSection', 'creditsReleaseSection', 'creditsConnectionsSection']) {
            const el = document.getElementById(id);
            if (el) el.classList.add('hidden');
        }
    }

    /**
     * Fetch every credit for a person by paging until the API says there are no more.
     *
     * Pages of CREDITS_PAGE_SIZE rows are requested in order; the loop stops only when the
     * response reports has_more === false. An API without the paging fields returns all rows
     * in its first response, so it ends after one request. Any failure rejects the whole
     * load: a partial list is never returned.
     */
    async _fetchAllCredits(name, onProgress, onWait, signal) {
        const base = `/api/credits/person/${encodeURIComponent(name)}`;
        const credits = [];
        let offset = 0;
        let total = null;

        for (;;) {
            const page = await this._fetchCreditsPage(base, offset, onWait, signal);
            const rows = page.credits || [];
            credits.push(...rows);
            if (typeof page.total_credits === 'number') total = page.total_credits;
            if (onProgress) onProgress(credits.length, total);

            if (page.has_more !== true) break;
            if (rows.length === 0) {
                throw new Error(`credits paging stalled at offset ${offset} with has_more set`);
            }
            offset += rows.length;
        }

        return { credits, total: total ?? credits.length };
    }

    /**
     * GET one page, waiting out the API's rate limit (HTTP 429, Retry-After in seconds) and
     * retrying the same offset. A page is never skipped; after CREDITS_MAX_RATE_LIMIT_RETRIES
     * the load fails rather than returning a partial list.
     */
    async _fetchCreditsPage(base, offset, onWait, signal) {
        for (let attempt = 0; ; attempt++) {
            const resp = await fetch(`${base}?limit=${CREDITS_PAGE_SIZE}&offset=${offset}`, { signal });
            if (resp.ok) return resp.json();
            if (resp.status !== 429 || attempt >= CREDITS_MAX_RATE_LIMIT_RETRIES) {
                throw new CatalogError(`credits page at offset ${offset} failed: HTTP ${resp.status}`, resp.status);
            }
            const header = parseInt(resp.headers?.get?.('Retry-After'), 10);
            const seconds = Number.isFinite(header) && header > 0 ? Math.min(header, 120) : 60;
            if (onWait) onWait(seconds);
            await abortableSleep(seconds * 1000, signal);
        }
    }

    _showLoadingProgress(loaded, total) {
        this._showLoadingText(total
            ? `Loading credits... ${loaded.toLocaleString()} of ${total.toLocaleString()}`
            : `Loading credits... ${loaded.toLocaleString()}`);
    }

    _showLoadingText(text) {
        const el = document.getElementById('creditsLoadingText');
        if (el) el.textContent = text;
    }

    /**
     * The category the leaderboard select shows. Whatever loads the leaderboard must use this,
     * so the list always matches the select; the first option is the default.
     */
    _leaderboardCategory() {
        const select = document.getElementById('creditsLeaderboardCategory');
        return (select && select.value) || 'production';
    }

    async _loadLeaderboard(category) {
        const list = document.getElementById('creditsLeaderboardList');
        const section = document.getElementById('creditsLeaderboardSection');
        if (!list || !section) return;

        section.classList.remove('hidden');

        try {
            const resp = await fetch(`/api/credits/role/${encodeURIComponent(category)}/top?limit=20`);
            if (!resp.ok) throw new CatalogError(`leaderboard failed: HTTP ${resp.status}`, resp.status);
            const data = await resp.json();
            this._renderLeaderboard(data.entries || []);
        } catch (error) {
            const status = error instanceof CatalogError ? error.status : 0;
            const { text } = failureMessage('the leaderboard', status, 'No one is on the leaderboard for this role yet.');
            list.textContent = '';
            const msg = document.createElement('p');
            msg.className = 'text-text-mid';
            msg.setAttribute('role', 'status');
            msg.textContent = text;
            list.appendChild(msg);
        }
    }

    // ── Rendering ─────────────────────────────────────────────────────── //

    _renderProfile(profile) {
        const card = document.getElementById('creditsProfileCard');
        if (!card) return;

        document.getElementById('creditsPersonName').textContent = profile.name;
        document.getElementById('creditsTotalCount').textContent = `${profile.total_credits} credits`;

        const yearsEl = document.getElementById('creditsActiveYears');
        if (profile.first_year && profile.last_year) {
            yearsEl.textContent = `Active: ${profile.first_year}\u2013${profile.last_year}`;
        } else {
            yearsEl.textContent = '';
        }

        // Artist link
        const artistLink = document.getElementById('creditsArtistLink');
        if (profile.artist_id) {
            artistLink.classList.remove('hidden');
            artistLink.onclick = (e) => {
                e.preventDefault();
                if (window.exploreApp) {
                    window.exploreApp._switchPane('explore');
                    window.exploreApp._loadExplore(profile.artist_name || profile.name, 'artist');
                }
            };
        } else {
            artistLink.classList.add('hidden');
        }

        // Role breakdown pills
        const pillsEl = document.getElementById('creditsRoleBreakdown');
        pillsEl.textContent = '';
        (profile.role_breakdown || []).forEach(r => {
            const pill = document.createElement('span');
            pill.className = `credits-role-pill credits-role-${r.category}`;
            pill.textContent = `${r.category} (${r.count})`;
            pillsEl.appendChild(pill);
        });

        card.classList.remove('hidden');
    }

    _renderTimeline(timeline) {
        const section = document.getElementById('creditsTimelineSection');
        const chartEl = document.getElementById('creditsTimelineChart');
        if (!section || !chartEl) return;

        if (!timeline.length) {
            if (typeof Plotly !== 'undefined') Plotly.purge(chartEl);
            this._showEmptyNote(section, chartEl, 'No credits by year for this person.');
            return;
        }

        section.classList.remove('hidden');

        // Group by category
        const categories = {};
        timeline.forEach(t => {
            if (!categories[t.category]) categories[t.category] = { x: [], y: [] };
            categories[t.category].x.push(t.year);
            categories[t.category].y.push(t.count);
        });

        // Role families share the credit pill colors (styles.css .credits-role-*): creative =
        // primary accent, technical = secondary, performance = tertiary, business/other = neutral.
        // Roles in one family are told apart by a fill pattern, and the legend names every role.
        const roleStyle = (cat) => {
            const s = ChartTheme.series();
            const styles = {
                production: { color: s.accent, pattern: '' },
                design: { color: s.accent, pattern: '/' },
                engineering: { color: s.secondary, pattern: '' },
                mastering: { color: s.secondary, pattern: '\\' },
                session: { color: s.tertiary, pattern: '' },
                management: { color: s.neutral, pattern: '' },
                other: { color: s.neutral, pattern: 'x' },
            };
            return styles[cat] || styles.other;
        };
        const barMarker = (cat, chartBg) => {
            const { color, pattern } = roleStyle(cat);
            return { color, pattern: { shape: pattern, fgcolor: color, bgcolor: chartBg, size: 6, solidity: 0.6 } };
        };

        const traces = Object.entries(categories).map(([cat, data]) => ({
            x: data.x,
            y: data.y,
            name: cat,
            type: 'bar',
            marker: barMarker(cat, ChartTheme.colors().paper),
        }));

        const c = ChartTheme.colors();
        const layout = {
            barmode: 'stack',
            paper_bgcolor: 'transparent',
            plot_bgcolor: 'transparent',
            font: { color: c.textMid, size: 11 },
            margin: { t: 10, r: 10, b: 30, l: 30 },
            height: 200,
            showlegend: true,
            legend: { orientation: 'h', y: -0.2, font: { size: 10 } },
            xaxis: { gridcolor: c.grid },
            yaxis: { gridcolor: c.grid },
        };

        ChartTheme.whenPlotly(() => {
            Plotly.purge(chartEl);
            Plotly.newPlot(chartEl, traces, layout, { responsive: true, displayModeBar: false });
            ChartTheme.track(chartEl, () => {
                const t = ChartTheme.colors();
                return { 'font.color': t.textMid, 'xaxis.gridcolor': t.grid, 'yaxis.gridcolor': t.grid };
            }, (chart) => {
                const paper = ChartTheme.colors().paper;
                const markers = chart.data.map((trace) => barMarker(trace.name, paper));
                return {
                    update: {
                        'marker.color': markers.map((m) => m.color),
                        'marker.pattern.fgcolor': markers.map((m) => m.pattern.fgcolor),
                        'marker.pattern.bgcolor': markers.map((m) => m.pattern.bgcolor),
                    },
                    traces: markers.map((_, i) => i),
                };
            });
        });
    }

    _renderReleaseList(credits, total = credits.length) {
        const section = document.getElementById('creditsReleaseSection');
        const listEl = document.getElementById('creditsReleaseList');
        const filterEl = document.getElementById('creditsRoleFilter');
        const countEl = document.getElementById('creditsReleaseCount');
        if (!section || !listEl) return;

        if (!credits.length) {
            if (countEl) countEl.textContent = '';
            const filters = document.getElementById('creditsRoleFilter');
            if (filters) filters.textContent = '';
            this._showEmptyNote(section, listEl, 'No releases credited to this person.');
            return;
        }

        section.classList.remove('hidden');
        if (countEl) countEl.textContent = total ? `(${total.toLocaleString()})` : '';

        // Build filter pills
        const categories = [...new Set(credits.map(c => c.category))].sort();
        if (filterEl) {
            filterEl.textContent = '';

            const allPill = document.createElement('span');
            allPill.className = 'credits-filter-pill active';
            allPill.dataset.filter = 'all';
            allPill.textContent = 'All';
            filterEl.appendChild(allPill);

            categories.forEach(c => {
                const pill = document.createElement('span');
                pill.className = `credits-filter-pill credits-role-${c}`;
                pill.dataset.filter = c;
                pill.textContent = c;
                filterEl.appendChild(pill);
            });

            filterEl.querySelectorAll('.credits-filter-pill').forEach(pill => {
                pill.addEventListener('click', () => {
                    filterEl.querySelectorAll('.credits-filter-pill').forEach(p => p.classList.remove('active'));
                    pill.classList.add('active');
                    const filter = pill.dataset.filter;
                    this._activeFilter = filter === 'all' ? null : filter;
                    const filtered = this._activeFilter
                        ? this._allCredits.filter(c => c.category === this._activeFilter)
                        : this._allCredits;
                    this._renderCreditRows(listEl, filtered);
                });
            });
        }

        this._renderCreditRows(listEl, credits);
    }

    _renderCreditRows(container, credits) {
        container.textContent = '';
        // Every credit is rendered; nothing is capped here. Rows go in through one fragment so
        // a person with tens of thousands of credits is one DOM insertion, not one per row.
        const fragment = document.createDocumentFragment();
        credits.forEach(c => {
            const row = document.createElement('div');
            row.className = 'credits-release-row';

            const yearSpan = document.createElement('span');
            yearSpan.className = 'credits-release-year';
            yearSpan.textContent = c.year || '\u2014';

            const infoDiv = document.createElement('div');
            infoDiv.className = 'credits-release-info';

            const titleSpan = document.createElement('span');
            titleSpan.className = 'credits-release-title';
            titleSpan.textContent = c.title;

            const artistSpan = document.createElement('span');
            artistSpan.className = 'credits-release-artist text-text-mid';
            artistSpan.textContent = (c.artists || []).join(', ');

            infoDiv.appendChild(titleSpan);
            infoDiv.appendChild(artistSpan);

            const roleSpan = document.createElement('span');
            roleSpan.className = `credits-role-pill credits-role-${c.category}`;
            roleSpan.title = c.role;
            roleSpan.textContent = c.role;

            row.appendChild(yearSpan);
            row.appendChild(infoDiv);
            row.appendChild(roleSpan);
            fragment.appendChild(row);
        });

        container.appendChild(fragment);
    }

    _renderConnections(connections, centerName) {
        const section = document.getElementById('creditsConnectionsSection');
        const graphEl = document.getElementById('creditsConnectionsGraph');
        if (!section || !graphEl) return;

        if (!connections.length) {
            if (this._simulation) {
                this._simulation.stop();
                this._simulation = null;
            }
            this._showEmptyNote(section, graphEl, 'No one else shares a release with this person.');
            return;
        }

        section.classList.remove('hidden');

        // Stop previous simulation before clearing the DOM
        if (this._simulation) {
            this._simulation.stop();
            this._simulation = null;
        }
        graphEl.textContent = '';

        const width = graphEl.clientWidth || 400;
        const height = 300;

        const nodes = [{ id: centerName, group: 'center' }];
        const links = [];
        const nodeSet = new Set([centerName]);

        connections.forEach(c => {
            if (!nodeSet.has(c.name)) {
                nodes.push({ id: c.name, group: 'connected', shared: c.shared_count });
                nodeSet.add(c.name);
            }
            links.push({ source: centerName, target: c.name, value: c.shared_count });
        });

        if (typeof d3 === 'undefined') return;

        const svg = d3.select(graphEl).append('svg')
            .attr('width', width).attr('height', height)
            .attr('viewBox', [0, 0, width, height]);

        this._simulation = d3.forceSimulation(nodes)
            .force('link', d3.forceLink(links).id(d => d.id).distance(80))
            .force('charge', d3.forceManyBody().strength(-200))
            .force('center', d3.forceCenter(width / 2, height / 2));

        const simulation = this._simulation;

        const link = svg.append('g')
            .selectAll('line')
            .data(links)
            .join('line')
            .attr('stroke', 'var(--text-muted)')
            .attr('stroke-width', d => Math.max(1, Math.min(d.value / 2, 5)));

        const node = svg.append('g')
            .selectAll('circle')
            .data(nodes)
            .join('circle')
            .attr('r', d => d.group === 'center' ? 12 : Math.max(5, Math.min((d.shared || 1) * 2, 10)))
            .attr('fill', d => d.group === 'center' ? 'var(--cyan-500)' : 'var(--accent-secondary)')
            .attr('stroke', 'var(--card-bg)')
            .attr('stroke-width', 1.5)
            .style('cursor', 'pointer')
            .on('click', (event, d) => {
                if (d.id !== centerName) {
                    this._selectPerson(d.id);
                }
            });

        const label = svg.append('g')
            .selectAll('text')
            .data(nodes)
            .join('text')
            .text(d => d.id.length > 20 ? d.id.substring(0, 18) + '\u2026' : d.id)
            .attr('font-size', 9)
            .attr('fill', 'var(--text-mid)')
            .attr('text-anchor', 'middle')
            .attr('dy', d => d.group === 'center' ? -16 : -10);

        simulation.on('tick', () => {
            link
                .attr('x1', d => d.source.x).attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x).attr('y2', d => d.target.y);
            node.attr('cx', d => d.x).attr('cy', d => d.y);
            label.attr('x', d => d.x).attr('y', d => d.y);
        });
    }

    _renderLeaderboard(entries) {
        const list = document.getElementById('creditsLeaderboardList');
        if (!list) return;

        list.textContent = '';
        if (!entries.length) {
            const msg = document.createElement('p');
            msg.className = 'text-text-mid';
            msg.setAttribute('role', 'status');
            msg.textContent = 'No one is on the leaderboard for this role yet.';
            list.appendChild(msg);
            return;
        }
        entries.forEach((e, i) => {
            const row = document.createElement('div');
            row.className = 'credits-leaderboard-row';

            const rankSpan = document.createElement('span');
            rankSpan.className = 'credits-leaderboard-rank';
            rankSpan.textContent = i + 1;

            const nameSpan = document.createElement('span');
            nameSpan.className = 'credits-leaderboard-name';
            nameSpan.textContent = e.name;
            nameSpan.style.cursor = 'pointer';
            nameSpan.addEventListener('click', () => this._selectPerson(e.name));

            const countSpan = document.createElement('span');
            countSpan.className = 'credits-leaderboard-count';
            countSpan.textContent = e.credit_count;

            row.appendChild(rankSpan);
            row.appendChild(nameSpan);
            row.appendChild(countSpan);
            list.appendChild(row);
        });
    }

    // ── Helpers ────────────────────────────────────────────────────────── //

    _showLoading(show) {
        const el = document.getElementById('creditsLoading');
        if (el) el.classList.toggle('active', show);
        const text = document.getElementById('creditsLoadingText');
        if (show && text) text.textContent = 'Loading credits...';
    }

    _hideEmptyState() {
        const el = document.getElementById('creditsEmptyState');
        if (el) el.classList.add('hidden');
    }

    /**
     * Called when the credits pane becomes active.
     * Loads leaderboard if not already loaded and no person selected.
     */
    load() {
        if (!this._currentPerson && !this._leaderboardLoaded) {
            this._loadLeaderboard(this._leaderboardCategory());
            this._leaderboardLoaded = true;
        }
    }
}

window.creditsPanel = new CreditsPanel();
