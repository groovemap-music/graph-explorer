import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadScript } from './helpers.js';

/**
 * Create minimal DOM elements required by InsightsPanel.
 * Uses safe DOM APIs (createElement/appendChild) to build the fixture.
 */
function setupInsightsDOM() {
    document.body.textContent = '';
    const ids = [
        'insightsPane', 'insightsLoading', 'insightsPlaceholder',
        'insightsContent', 'insightsTopArtists', 'insightsGenreChart',
        'insightsThisMonth', 'insightsCompleteness', 'insightsStatus',
        'insightsLabelLongevity',
    ];
    for (const id of ids) {
        const el = document.createElement('div');
        el.id = id;
        document.body.appendChild(el);
    }
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.id = 'insightsIncludePlaceholders';
    document.body.appendChild(toggle);
}

describe('InsightsPanel', () => {
    beforeEach(() => {
        setupInsightsDOM();
        delete globalThis.window;
        globalThis.window = globalThis;
        // Stub Plotly since it's loaded via CDN
        globalThis.Plotly = { newPlot: vi.fn(), purge: vi.fn() };
        loadScript('chart-theme.js');
        loadScript('label-longevity-state.js');
        loadScript('insights.js');
    });

    describe('_timeAgo', () => {
        it('should return "just now" for recent dates', () => {
            const now = new Date();
            expect(window.insightsPanel._timeAgo(now)).toBe('just now');
        });

        it('should return minutes ago', () => {
            const date = new Date(Date.now() - 5 * 60 * 1000);
            expect(window.insightsPanel._timeAgo(date)).toBe('5m ago');
        });

        it('should return hours ago', () => {
            const date = new Date(Date.now() - 3 * 60 * 60 * 1000);
            expect(window.insightsPanel._timeAgo(date)).toBe('3h ago');
        });

        it('should return days ago', () => {
            const date = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
            expect(window.insightsPanel._timeAgo(date)).toBe('2d ago');
        });
    });

    describe('_hasChanged', () => {
        it('should return false when no previous timestamps exist', () => {
            window.insightsPanel._lastComputedAt = null;
            const newMap = new Map([['top_artists', '2026-01-01']]);
            expect(window.insightsPanel._hasChanged(newMap)).toBe(false);
        });

        it('should return true when sizes differ', () => {
            window.insightsPanel._lastComputedAt = new Map([['top_artists', '2026-01-01']]);
            const newMap = new Map([
                ['top_artists', '2026-01-01'],
                ['genre_trends', '2026-01-01'],
            ]);
            expect(window.insightsPanel._hasChanged(newMap)).toBe(true);
        });

        it('should return true when a timestamp changed', () => {
            window.insightsPanel._lastComputedAt = new Map([
                ['top_artists', '2026-01-01T00:00:00'],
                ['genre_trends', '2026-01-01T00:00:00'],
            ]);
            const newMap = new Map([
                ['top_artists', '2026-01-01T12:00:00'],
                ['genre_trends', '2026-01-01T00:00:00'],
            ]);
            expect(window.insightsPanel._hasChanged(newMap)).toBe(true);
        });

        it('should return false when timestamps are identical', () => {
            window.insightsPanel._lastComputedAt = new Map([
                ['top_artists', '2026-01-01'],
                ['genre_trends', '2026-01-02'],
            ]);
            const newMap = new Map([
                ['top_artists', '2026-01-01'],
                ['genre_trends', '2026-01-02'],
            ]);
            expect(window.insightsPanel._hasChanged(newMap)).toBe(false);
        });
    });

    describe('polling', () => {
        it('startPolling should set interval', () => {
            vi.useFakeTimers();
            window.insightsPanel.startPolling();
            expect(window.insightsPanel._pollInterval).not.toBeNull();
            window.insightsPanel.stopPolling();
            vi.useRealTimers();
        });

        it('stopPolling should clear interval', () => {
            vi.useFakeTimers();
            window.insightsPanel.startPolling();
            window.insightsPanel.stopPolling();
            expect(window.insightsPanel._pollInterval).toBeNull();
            vi.useRealTimers();
        });

        it('startPolling should be idempotent', () => {
            vi.useFakeTimers();
            window.insightsPanel.startPolling();
            const firstInterval = window.insightsPanel._pollInterval;
            window.insightsPanel.startPolling();
            expect(window.insightsPanel._pollInterval).toBe(firstInterval);
            window.insightsPanel.stopPolling();
            vi.useRealTimers();
        });
    });

    describe('load', () => {
        it('should show the unavailable state when no insights call succeeds', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockResolvedValue(null),
                getInsightsThisMonth: vi.fn().mockResolvedValue(null),
                getInsightsDataCompleteness: vi.fn().mockResolvedValue(null),
                getInsightsStatus: vi.fn().mockResolvedValue(null),
            };

            await window.insightsPanel.load();

            const content = document.getElementById('insightsContent');
            expect(content.classList.contains('hidden')).toBe(true);
            const placeholder = document.getElementById('insightsPlaceholder');
            expect(placeholder.classList.contains('hidden')).toBe(false);
        });

        it('lets a caller wait for the load, and says whether the insights could be read', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockResolvedValue(null),
                getInsightsThisMonth: vi.fn().mockResolvedValue(null),
                getInsightsDataCompleteness: vi.fn().mockResolvedValue(null),
                getInsightsStatus: vi.fn().mockResolvedValue(null),
            };
            window.insightsPanel.load();
            await window.insightsPanel.settled();
            expect(window.insightsPanel.unavailable).toBe(true);
        });

        it('should render data and store timestamps when data is available', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockResolvedValue({
                    items: [{ rank: 1, artist_name: 'Radiohead', edge_count: 100 }],
                }),
                getInsightsThisMonth: vi.fn().mockResolvedValue({ items: [] }),
                getInsightsDataCompleteness: vi.fn().mockResolvedValue({ items: [] }),
                getInsightsStatus: vi.fn().mockResolvedValue({
                    statuses: [{ insight_type: 'top_artists', last_computed: '2026-01-01', status: 'completed' }],
                }),
                getInsightsGenreTrends: vi.fn().mockResolvedValue({ trends: [] }),
            };

            await window.insightsPanel.load();

            expect(window.insightsPanel._loaded).toBe(true);
            expect(window.insightsPanel._lastComputedAt.get('top_artists')).toBe('2026-01-01');

            // Verify top artists rendered
            const table = document.getElementById('insightsTopArtists');
            expect(table.querySelector('table')).not.toBeNull();
        });
    });

    describe('_showUnavailable', () => {
        it('should hide content and show placeholder', () => {
            const content = document.getElementById('insightsContent');
            const placeholder = document.getElementById('insightsPlaceholder');
            content.classList.remove('hidden');
            placeholder.classList.add('hidden');

            window.insightsPanel._showUnavailable();

            expect(content.classList.contains('hidden')).toBe(true);
            expect(placeholder.classList.contains('hidden')).toBe(false);
        });
    });

    describe('_renderTopArtists', () => {
        it('should render a table with artist data', () => {
            const el = document.getElementById('insightsTopArtists');
            window.insightsPanel._renderTopArtists({
                items: [
                    { rank: 1, artist_name: 'Radiohead', edge_count: 100 },
                    { rank: 2, artist_name: 'Bjork', edge_count: 80 },
                ],
            });

            expect(el.querySelector('table')).not.toBeNull();
            expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
        });

        it('should show "No data" when items are empty', () => {
            const el = document.getElementById('insightsTopArtists');
            window.insightsPanel._renderTopArtists({ items: [] });
            expect(el.textContent).toContain('No data available yet');
        });

        it('should show "No data" when data is null', () => {
            const el = document.getElementById('insightsTopArtists');
            window.insightsPanel._renderTopArtists(null);
            expect(el.textContent).toContain('No data available yet');
        });

        it('should do nothing when element is missing', () => {
            document.getElementById('insightsTopArtists').remove();
            expect(() => window.insightsPanel._renderTopArtists({ items: [] })).not.toThrow();
        });

        it('should render header columns', () => {
            const el = document.getElementById('insightsTopArtists');
            window.insightsPanel._renderTopArtists({
                items: [{ rank: 1, artist_name: 'Test', edge_count: 50 }],
            });
            const headers = el.querySelectorAll('th');
            expect(headers).toHaveLength(3);
            expect(headers[0].textContent).toBe('#');
            expect(headers[1].textContent).toBe('Artist');
            expect(headers[2].textContent).toBe('Connections');
        });
    });

    describe('_renderThisMonth', () => {
        it('should render anniversary groups', () => {
            const el = document.getElementById('insightsThisMonth');
            window.insightsPanel._renderThisMonth({
                items: [
                    { anniversary: 25, title: 'OK Computer', artist_name: 'Radiohead', release_year: 1997 },
                    { anniversary: 25, title: 'Homogenic', artist_name: 'Bjork', release_year: 1997 },
                    { anniversary: 50, title: 'Abbey Road', artist_name: 'The Beatles', release_year: 1969 },
                ],
            });
            const groups = el.querySelectorAll('.insights-anniversary-group');
            expect(groups).toHaveLength(2);
            expect(groups[0].querySelector('h4').textContent).toBe('25 Years Ago');
        });

        it('should show empty message when no items', () => {
            const el = document.getElementById('insightsThisMonth');
            window.insightsPanel._renderThisMonth({ items: [] });
            expect(el.textContent).toContain('No anniversaries this month');
        });

        it('should show empty message when null', () => {
            const el = document.getElementById('insightsThisMonth');
            window.insightsPanel._renderThisMonth(null);
            expect(el.textContent).toContain('No anniversaries this month');
        });

        it('should do nothing when element is missing', () => {
            document.getElementById('insightsThisMonth').remove();
            expect(() => window.insightsPanel._renderThisMonth({ items: [] })).not.toThrow();
        });

        it('should show "Unknown Artist" when artist_name is null', () => {
            const el = document.getElementById('insightsThisMonth');
            window.insightsPanel._renderThisMonth({
                items: [{ anniversary: 10, title: 'Album', artist_name: null, release_year: 2000 }],
            });
            expect(el.querySelector('.insights-anniversary-artist').textContent).toBe('Unknown Artist');
        });
    });

    describe('_renderDataCompleteness', () => {
        it('should render completeness bars', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({
                items: [
                    { entity_type: 'releases', completeness_pct: 89.5, total_count: 15000000 },
                    { entity_type: 'artists', completeness_pct: 95.2, total_count: 8000000 },
                ],
            });
            expect(el.querySelectorAll('.insights-completeness-row')).toHaveLength(2);
        });

        it('should capitalize entity type', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({
                items: [{ entity_type: 'releases', completeness_pct: 89.5, total_count: 100 }],
            });
            expect(el.querySelector('.insights-completeness-label').textContent).toBe('Releases');
        });

        it('should render a null completeness_pct as n/a with an empty bar and keep the other rows', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({
                items: [
                    { entity_type: 'releases', completeness_pct: 89.5, total_count: 15000000 },
                    { entity_type: 'artists', completeness_pct: null, total_count: 8000000 },
                    { entity_type: 'labels', total_count: 40000 },
                ],
            });
            const rows = el.querySelectorAll('.insights-completeness-row');
            expect(rows).toHaveLength(3);
            expect(rows[0].querySelector('.insights-completeness-pct').textContent).toBe('89.5%');
            expect(rows[0].querySelector('.insights-completeness-bar').style.width).toBe('89.5%');
            for (const row of [rows[1], rows[2]]) {
                expect(row.querySelector('.insights-completeness-pct').textContent).toBe('n/a');
                expect(row.querySelector('.insights-completeness-bar').style.width).toBe('0%');
            }
            expect(rows[1].querySelector('.insights-completeness-count').textContent).toBe('8,000,000');
        });

        it('should still show a real zero as 0.0%, not n/a', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({
                items: [{ entity_type: 'releases', completeness_pct: 0, total_count: 10 }],
            });
            expect(el.querySelector('.insights-completeness-pct').textContent).toBe('0.0%');
        });

        it('should cap bar width at 100%', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({
                items: [{ entity_type: 'test', completeness_pct: 120, total_count: 50 }],
            });
            expect(el.querySelector('.insights-completeness-bar').style.width).toBe('100%');
        });

        it('should show empty message when no items', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness({ items: [] });
            expect(el.textContent).toContain('No completeness data available');
        });

        it('should show empty message when null', () => {
            const el = document.getElementById('insightsCompleteness');
            window.insightsPanel._renderDataCompleteness(null);
            expect(el.textContent).toContain('No completeness data available');
        });

        it('should do nothing when element is missing', () => {
            document.getElementById('insightsCompleteness').remove();
            expect(() => window.insightsPanel._renderDataCompleteness({ items: [] })).not.toThrow();
        });
    });

    describe('_renderStatus', () => {
        it('should render healthy status when all completed', () => {
            const el = document.getElementById('insightsStatus');
            window.insightsPanel._renderStatus({
                statuses: [
                    { insight_type: 'top_artists', status: 'completed', last_computed: '2026-01-01T00:00:00Z' },
                ],
            });
            const dot = el.querySelector('.insights-status-dot');
            expect(dot.className).toContain('healthy');
            expect(dot.textContent).toBe('All healthy');
        });

        it('should render warning status when some have issues', () => {
            const el = document.getElementById('insightsStatus');
            window.insightsPanel._renderStatus({
                statuses: [
                    { insight_type: 'a', status: 'completed', last_computed: '2026-01-01T00:00:00Z' },
                    { insight_type: 'b', status: 'error', last_computed: '2026-01-01T00:00:00Z' },
                ],
            });
            const dot = el.querySelector('.insights-status-dot');
            expect(dot.className).toContain('warning');
            expect(dot.textContent).toBe('Issues detected');
        });

        it('should treat never_run as healthy', () => {
            const el = document.getElementById('insightsStatus');
            window.insightsPanel._renderStatus({
                statuses: [{ insight_type: 'a', status: 'never_run', last_computed: null }],
            });
            expect(el.querySelector('.insights-status-dot').className).toContain('healthy');
        });

        it.each(['running', 'kept_previous'])('should treat %s as healthy', status => {
            const el = document.getElementById('insightsStatus');
            window.insightsPanel._renderStatus({
                statuses: [
                    { insight_type: 'a', status: 'completed', last_computed: '2026-01-01T00:00:00Z' },
                    { insight_type: 'b', status, last_computed: '2026-01-01T00:00:00Z' },
                ],
            });
            const dot = el.querySelector('.insights-status-dot');
            expect(dot.className).toContain('healthy');
            expect(dot.textContent).toBe('All healthy');
        });

        it.each(['failed', 'interrupted', 'stale'])('should warn when a computation is %s', status => {
            const el = document.getElementById('insightsStatus');
            window.insightsPanel._renderStatus({
                statuses: [{ insight_type: 'a', status, last_computed: '2026-01-01T00:00:00Z' }],
            });
            const dot = el.querySelector('.insights-status-dot');
            expect(dot.className).toContain('warning');
            expect(dot.textContent).toBe('Issues detected');
        });

        it('should clear element when no statuses', () => {
            const el = document.getElementById('insightsStatus');
            el.textContent = 'old';
            window.insightsPanel._renderStatus({ statuses: [] });
            expect(el.textContent).toBe('');
        });

        it('should clear element when data is null', () => {
            const el = document.getElementById('insightsStatus');
            el.textContent = 'old';
            window.insightsPanel._renderStatus(null);
            expect(el.textContent).toBe('');
        });

        it('should do nothing when element is missing', () => {
            document.getElementById('insightsStatus').remove();
            expect(() => window.insightsPanel._renderStatus({ statuses: [] })).not.toThrow();
        });
    });

    describe('_loadGenreTrends', () => {
        it('should update selected genre', async () => {
            window.apiClient = {
                getInsightsGenreTrends: vi.fn().mockResolvedValue({ trends: [] }),
            };
            await window.insightsPanel._loadGenreTrends('Jazz');
            expect(window.insightsPanel._selectedGenre).toBe('Jazz');
        });

        it('should toggle active class on genre chips', async () => {
            const chip1 = document.createElement('div');
            chip1.className = 'insights-genre-chip';
            chip1.dataset.genre = 'Rock';
            const chip2 = document.createElement('div');
            chip2.className = 'insights-genre-chip active';
            chip2.dataset.genre = 'Jazz';
            document.body.append(chip1, chip2);

            window.apiClient = {
                getInsightsGenreTrends: vi.fn().mockResolvedValue({ trends: [] }),
            };
            await window.insightsPanel._loadGenreTrends('Rock');
            expect(chip1.classList.contains('active')).toBe(true);
            expect(chip2.classList.contains('active')).toBe(false);
        });

        it('should discard a stale response for a genre the user has since navigated away from (migration-regression-5fg0)', async () => {
            // A slower request for the previously-clicked genre ('Jazz')
            // resolves AFTER a faster request for the newly-clicked genre
            // ('Classical'). The stale response must not overwrite the chart.
            let resolveJazz;
            const jazzPromise = new Promise((resolve) => { resolveJazz = resolve; });
            window.apiClient = {
                getInsightsGenreTrends: vi.fn()
                    .mockReturnValueOnce(jazzPromise)
                    .mockResolvedValueOnce({ genre: 'Classical', trends: [{ decade: 1990, release_count: 5 }] }),
            };
            const renderSpy = vi.spyOn(window.insightsPanel, '_renderGenreTrends');

            const jazzLoad = window.insightsPanel._loadGenreTrends('Jazz');
            const classicalLoad = window.insightsPanel._loadGenreTrends('Classical');

            await classicalLoad;
            expect(renderSpy).toHaveBeenCalledWith({ genre: 'Classical', trends: [{ decade: 1990, release_count: 5 }] });
            renderSpy.mockClear();

            resolveJazz({ genre: 'Jazz', trends: [{ decade: 1980, release_count: 3 }] });
            await jazzLoad;

            expect(renderSpy).not.toHaveBeenCalled();
            expect(window.insightsPanel._selectedGenre).toBe('Classical');
        });
    });

    describe('_renderGenreTrends', () => {
        it('should call Plotly.newPlot with trend data', () => {
            const el = document.getElementById('insightsGenreChart');
            window.insightsPanel._renderGenreTrends({
                genre: 'Rock',
                trends: [
                    { decade: 1970, release_count: 1000 },
                    { decade: 1980, release_count: 2000 },
                ],
            });
            expect(Plotly.newPlot).toHaveBeenCalled();
        });

        it('should show "No trend data" when trends are empty', () => {
            const el = document.getElementById('insightsGenreChart');
            window.insightsPanel._renderGenreTrends({ trends: [] });
            expect(el.textContent).toContain('No trend data for this genre');
        });

        it('should show "No trend data" when null', () => {
            const el = document.getElementById('insightsGenreChart');
            window.insightsPanel._renderGenreTrends(null);
            expect(el.textContent).toContain('No trend data for this genre');
        });

        it('should do nothing when element is missing', () => {
            document.getElementById('insightsGenreChart').remove();
            expect(() => window.insightsPanel._renderGenreTrends({ trends: [] })).not.toThrow();
        });

        it('should purge Plotly chart before re-render', () => {
            const el = document.getElementById('insightsGenreChart');
            const data = {
                genre: 'Rock',
                trends: [{ decade: 1970, release_count: 1000 }],
            };
            window.insightsPanel._renderGenreTrends(data);
            window.insightsPanel._renderGenreTrends(data);

            expect(Plotly.purge).toHaveBeenCalledWith(el);
        });
    });

    describe('_checkForUpdates', () => {
        it('should reload when timestamps have changed', async () => {
            window.insightsPanel._lastComputedAt = new Map([['top_artists', '2026-01-01']]);
            window.apiClient = {
                getInsightsStatus: vi.fn().mockResolvedValue({
                    statuses: [{ insight_type: 'top_artists', last_computed: '2026-01-02' }],
                }),
                getInsightsTopArtists: vi.fn().mockResolvedValue(null),
                getInsightsThisMonth: vi.fn().mockResolvedValue(null),
                getInsightsDataCompleteness: vi.fn().mockResolvedValue(null),
            };
            await window.insightsPanel._checkForUpdates();
            expect(window.insightsPanel._lastComputedAt.get('top_artists')).toBe('2026-01-02');
        });

        it('should not reload when timestamps unchanged', async () => {
            window.insightsPanel._lastComputedAt = new Map([['top_artists', '2026-01-01']]);
            const loadSpy = vi.spyOn(window.insightsPanel, 'load');
            window.apiClient = {
                getInsightsStatus: vi.fn().mockResolvedValue({
                    statuses: [{ insight_type: 'top_artists', last_computed: '2026-01-01' }],
                }),
            };
            await window.insightsPanel._checkForUpdates();
            expect(loadSpy).not.toHaveBeenCalled();
            loadSpy.mockRestore();
        });

        it('should skip on API error', async () => {
            window.apiClient = {
                getInsightsStatus: vi.fn().mockRejectedValue(new Error('fail')),
            };
            await window.insightsPanel._checkForUpdates();
        });

        it('loads the pane once the insights answer again after a failed load', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockResolvedValue(null),
                getInsightsThisMonth: vi.fn().mockResolvedValue(null),
                getInsightsDataCompleteness: vi.fn().mockResolvedValue(null),
                getInsightsStatus: vi.fn().mockResolvedValue(null),
            };
            await window.insightsPanel.load();
            expect(document.getElementById('insightsPlaceholder').classList.contains('hidden')).toBe(false);

            const loadSpy = vi.spyOn(window.insightsPanel, 'load').mockResolvedValue(undefined);
            window.apiClient.getInsightsStatus.mockResolvedValue({
                statuses: [{ insight_type: 'top_artists', last_computed: '2026-01-01', status: 'completed' }],
            });
            await window.insightsPanel._checkForUpdates();

            expect(loadSpy).toHaveBeenCalledTimes(1);
            loadSpy.mockRestore();
        });

        it('should skip when status returns null', async () => {
            window.apiClient = {
                getInsightsStatus: vi.fn().mockResolvedValue(null),
            };
            await window.insightsPanel._checkForUpdates();
        });
    });

    describe('load error handling', () => {
        it('should show empty state on API error', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsThisMonth: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsDataCompleteness: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsStatus: vi.fn().mockRejectedValue(new Error('fail')),
            };
            await window.insightsPanel.load();
            const content = document.getElementById('insightsContent');
            expect(content.classList.contains('hidden')).toBe(true);
        });

        it('should remove loading state after error', async () => {
            window.apiClient = {
                getInsightsTopArtists: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsThisMonth: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsDataCompleteness: vi.fn().mockRejectedValue(new Error('fail')),
                getInsightsStatus: vi.fn().mockRejectedValue(new Error('fail')),
            };
            await window.insightsPanel.load();
            const loading = document.getElementById('insightsLoading');
            expect(loading.classList.contains('active')).toBe(false);
        });
    });
    describe('longest-running labels', () => {
        const REAL = [
            { rank: 1, label_id: '1', label_name: 'Columbia', first_year: 1889, last_year: null, years_active: 137, total_releases: 351183, still_active: true, is_placeholder: false },
            { rank: 2, label_id: '2', label_name: 'Decca', first_year: 1929, last_year: 1999, years_active: 70, total_releases: 90000, still_active: false, is_placeholder: false },
        ];
        const NOT_ON_LABEL = {
            rank: 51, label_id: '0', label_name: 'Not On Label', first_year: 1900, last_year: null,
            years_active: 126, total_releases: 3000000, still_active: true, is_placeholder: true,
        };

        function stubApi(withPlaceholders) {
            const getInsightsLabelLongevity = vi.fn(async (_limit, include) => ({
                items: include ? [REAL[0], NOT_ON_LABEL, REAL[1]] : REAL,
            }));
            window.apiClient = { getInsightsLabelLongevity };
            return getInsightsLabelLongevity;
        }

        const rows = () => [...document.querySelectorAll('#insightsLabelLongevity tbody tr')];

        it('hides placeholders by default and asks the API without include_placeholders', async () => {
            const get = stubApi();
            await window.insightsPanel._loadLabelLongevity();

            expect(get).toHaveBeenCalledWith(20, false);
            expect(rows().map(r => r.children[1].textContent)).toEqual(['Columbia', 'Decca']);
            expect(document.querySelector('.insights-placeholder-note')).toBeNull();
            expect(document.getElementById('insightsIncludePlaceholders').checked).toBe(false);
        });

        it('includes placeholders when the checkbox is ticked and shows the note, not the stored rank', async () => {
            const get = stubApi();
            const toggle = document.getElementById('insightsIncludePlaceholders');
            toggle.checked = true;
            toggle.dispatchEvent(new Event('change'));
            await vi.waitFor(() => expect(rows()).toHaveLength(3));

            expect(get).toHaveBeenLastCalledWith(20, true);
            const placeholder = rows()[1];
            expect(placeholder.classList.contains('insights-placeholder-row')).toBe(true);
            expect(placeholder.children[0].textContent).toBe('placeholder');
            expect(placeholder.textContent).not.toContain('51');
            expect(placeholder.querySelector('.insights-placeholder-note').textContent)
                .toBe('Releases with no label, usually white labels, bootlegs or test pressings.');
        });

        it('does not change the ranks of real labels when the placeholders are shown', async () => {
            stubApi();
            await window.insightsPanel._loadLabelLongevity();
            const hidden = rows().filter(r => !r.classList.contains('insights-placeholder-row')).map(r => r.children[0].textContent);

            await window.insightsPanel.setIncludePlaceholders(true);
            const shown = rows().filter(r => !r.classList.contains('insights-placeholder-row')).map(r => r.children[0].textContent);

            expect(shown).toEqual(hidden);
            expect(shown).toEqual(['1', '2']);
        });

        it('hides them again when the checkbox is cleared', async () => {
            const get = stubApi();
            await window.insightsPanel.setIncludePlaceholders(true);
            expect(rows()).toHaveLength(3);
            await window.insightsPanel.setIncludePlaceholders(false);

            expect(get).toHaveBeenLastCalledWith(20, false);
            expect(rows()).toHaveLength(2);
        });

        it('ignores a slower response for a choice the user already changed', async () => {
            let releaseSlow;
            const slow = new Promise(resolve => { releaseSlow = resolve; });
            window.apiClient = {
                getInsightsLabelLongevity: vi.fn((_limit, include) => (include ? slow : Promise.resolve({ items: REAL }))),
            };
            const pending = window.insightsPanel.setIncludePlaceholders(true);
            await window.insightsPanel.setIncludePlaceholders(false);
            releaseSlow({ items: [REAL[0], NOT_ON_LABEL, REAL[1]] });
            await pending;

            expect(rows()).toHaveLength(2);
        });

        it('says so when the API has nothing', async () => {
            window.apiClient = { getInsightsLabelLongevity: vi.fn().mockResolvedValue(null) };
            await window.insightsPanel._loadLabelLongevity();
            expect(document.getElementById('insightsLabelLongevity').textContent).toBe('No label data available yet');
        });
    });

    describe('openTile (the Ask pill\'s open_insight_tile, gm-graph-explorer-nufl)', () => {
        beforeEach(() => {
            for (const key of ['top_artists', 'label_longevity']) {
                const tile = document.createElement('div');
                tile.dataset.insightTile = key;
                tile.scrollIntoView = vi.fn();
                document.body.appendChild(tile);
            }
        });

        it.each(['top_artists', 'top-artists', 'Top Artists', 'artists'])('opens the top artists tile for "%s"', (id) => {
            expect(window.insightsPanel.openTile(id)).toBe('top_artists');
            const tile = document.querySelector('[data-insight-tile="top_artists"]');
            expect(tile.classList.contains('insights-tile-focused')).toBe(true);
        });

        it('moves the mark from one tile to the next', () => {
            window.insightsPanel.openTile('top_artists');
            window.insightsPanel.openTile('longest-running labels');
            expect(document.querySelectorAll('.insights-tile-focused')).toHaveLength(1);
            expect(document.querySelector('[data-insight-tile="label_longevity"]').classList.contains('insights-tile-focused')).toBe(true);
        });

        it('scrolls to the tile once the pane shows', async () => {
            window.insightsPanel.openTile('label_longevity');
            await new Promise((r) => setTimeout(r, 0));
            expect(document.querySelector('[data-insight-tile="label_longevity"]').scrollIntoView).toHaveBeenCalled();
        });

        it('throws for a tile the pane does not have', () => {
            expect(() => window.insightsPanel.openTile('weather')).toThrow('the Insights pane has no "weather" tile');
            expect(document.querySelectorAll('.insights-tile-focused')).toHaveLength(0);
        });
    });
});
