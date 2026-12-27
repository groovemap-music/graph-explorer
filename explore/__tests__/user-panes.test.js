import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { loadScript, loadScriptDirect } from './helpers.js';

/** Collection media taxonomy as /api/collection/media returns it. */
const MEDIA_TAXONOMY = {
    families: [
        { id: 'vinyl', count: 120 },
        { id: 'optical', count: 40 },
    ],
    mediums: [
        { id: 'vinyl_12', label: '12" vinyl', family: 'vinyl', count: 80 },
        { id: 'vinyl_7', label: '7" vinyl', family: 'vinyl', count: 40 },
        { id: 'cd', label: 'CD', family: 'optical', count: 40 },
    ],
};

/**
 * Set up minimal DOM elements for UserPanes tests.
 */
function setupUserPanesDOM() {
    document.body.textContent = '';

    const ids = [
        'collectionLoading', 'collectionBody', 'collectionStats',
        'wantlistLoading', 'wantlistBody',
        'recommendationsLoading', 'recommendationsBody',
        'gapsLoading', 'gapsBody', 'gapsPane',
        'tasteStrip',
        'navGaps',
        'syncBtn',
        'discogsVerifierInput', 'discogsVerifierError', 'discogsVerifierSubmit',
        'discogsNoticeBanner',
    ];

    ids.forEach(id => {
        const el = document.createElement('div');
        el.id = id;
        document.body.appendChild(el);
    });

    // Add nav-link elements for gap pane switching
    const navGaps = document.getElementById('navGaps');
    const link = document.createElement('a');
    link.className = 'nav-link';
    navGaps.appendChild(link);
}

/** A successful authorizeDiscogs/verifyDiscogs result. */
const okResult = (data) => ({ ok: true, status: 200, data, detail: null });

/** A failed authorizeDiscogs/verifyDiscogs result, as ApiClient reports it. */
const failResult = (status, detail = null) => ({ ok: false, status, data: null, detail });

/** Text of the page-level Discogs notice, or null while it is hidden. */
function discogsNoticeText() {
    const banner = document.getElementById('discogsNoticeBanner');
    if (!banner || banner.hidden) return null;
    return banner.querySelector('.app-notice-message')?.textContent ?? null;
}

describe('UserPanes', () => {
    let userPanes;
    const deferred = () => {
        let resolve;
        let reject;
        const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
        return { promise, resolve, reject };
    };

    beforeAll(() => {
        delete globalThis.window;
        globalThis.window = globalThis;
        loadScript('media-taxonomy.js');
        loadScript('user-pane-state.js');
        loadScriptDirect('user-panes.js');
    });

    beforeEach(() => {
        setupUserPanesDOM();

        window.apiClient = {
            getUserCollection: vi.fn().mockResolvedValue(null),
            getUserWantlist: vi.fn().mockResolvedValue(null),
            getUserRecommendations: vi.fn().mockResolvedValue(null),
            getUserCollectionStats: vi.fn().mockResolvedValue(null),
            getTasteFingerprint: vi.fn().mockResolvedValue(null),
            getTasteCard: vi.fn().mockResolvedValue(null),
            getCollectionGaps: vi.fn().mockResolvedValue(null),
            getCollectionMedia: vi.fn().mockResolvedValue({ families: [], mediums: [] }),
            triggerSync: vi.fn().mockResolvedValue({ ok: false, status: 500, body: null }),
            authorizeDiscogs: vi.fn().mockResolvedValue(null),
            verifyDiscogs: vi.fn().mockResolvedValue(null),
            revokeDiscogs: vi.fn().mockResolvedValue(null),
            getDiscogsStatus: vi.fn().mockResolvedValue(null),
            postActivityEvent: vi.fn().mockResolvedValue({ ok: true, status: 202, body: null }),
        };

        window.authManager = {
            getToken: vi.fn().mockReturnValue('test-token'),
            getDiscogsStatus: vi.fn().mockReturnValue({ connected: false }),
            setDiscogsStatus: vi.fn(),
            notify: vi.fn(),
        };

        userPanes = new UserPanes();
    });

    describe('constructor', () => {
        it('should initialize with zero offsets', () => {
            expect(userPanes._collectionOffset).toBe(0);
            expect(userPanes._wantlistOffset).toBe(0);
        });

        it('should initialize with page size 50', () => {
            expect(userPanes._pageSize).toBe(50);
        });

        it('should initialize with null taste cache', () => {
            expect(userPanes._tasteCache).toBeNull();
        });

        it('should initialize _tasteLoading to false', () => {
            expect(userPanes._tasteLoading).toBe(false);
        });
    });

    describe('loadCollection', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);

            await userPanes.loadCollection();

            expect(window.apiClient.getUserCollection).not.toHaveBeenCalled();
        });

        it('should call getUserCollection with token and pagination', async () => {
            await userPanes.loadCollection();

            expect(window.apiClient.getUserCollection).toHaveBeenCalledWith('test-token', 50, 0);
        });

        it('should reset offset when reset=true', async () => {
            userPanes._collectionOffset = 50;

            await userPanes.loadCollection(true);

            expect(window.apiClient.getUserCollection).toHaveBeenCalledWith('test-token', 50, 0);
        });

        it('should render empty state when API returns null', async () => {
            window.apiClient.getUserCollection.mockResolvedValue(null);

            await userPanes.loadCollection();

            const body = document.getElementById('collectionBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should render collection list when data has releases', async () => {
            window.apiClient.getUserCollection.mockResolvedValue({
                releases: [
                    { title: 'OK Computer', artist: 'Radiohead', year: 1997 },
                ],
                total: 1,
                has_more: false,
            });

            await userPanes.loadCollection();

            const body = document.getElementById('collectionBody');
            expect(body.querySelector('table')).not.toBeNull();
        });

        it('should render empty state when releases array is empty', async () => {
            window.apiClient.getUserCollection.mockResolvedValue({
                releases: [],
                total: 0,
                has_more: false,
            });

            await userPanes.loadCollection();

            const body = document.getElementById('collectionBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should remove loading class in finally block', async () => {
            window.apiClient.getUserCollection.mockResolvedValue(null);
            const loading = document.getElementById('collectionLoading');

            await userPanes.loadCollection();

            expect(loading.classList.contains('active')).toBe(false);
        });

        it('should replace the stale table instead of appending an error under it', async () => {
            window.apiClient.getUserCollection.mockResolvedValue({
                releases: [{ title: 'OK Computer', artist: 'Radiohead', year: 1997 }],
                total: 1,
                has_more: false,
            });
            await userPanes.loadCollection();
            const body = document.getElementById('collectionBody');
            expect(body.querySelector('table')).not.toBeNull();

            window.apiClient.getUserCollection.mockResolvedValue(null);
            await userPanes.loadCollection();

            expect(body.querySelector('table')).toBeNull();
            expect(body.querySelectorAll('.user-pane-empty')).toHaveLength(1);
            expect(body.textContent).toContain('Failed to load collection.');
        });

        it('should discard a stale response that resolves after a newer request', async () => {
            let resolveFirst, resolveSecond;
            window.apiClient.getUserCollection
                .mockReturnValueOnce(new Promise(r => { resolveFirst = r; }))
                .mockReturnValueOnce(new Promise(r => { resolveSecond = r; }));

            const first = userPanes.loadCollection(); // offset 0
            userPanes._collectionOffset = 50;
            const second = userPanes.loadCollection(); // offset 50 — supersedes the first

            // Newer request resolves first — should render normally.
            resolveSecond({ releases: [{ title: 'Second Page', artist: 'B', year: 2000 }], total: 100, has_more: true });
            await second;

            // Stale request resolves after — must be discarded, not overwrite the render.
            resolveFirst({ releases: [{ title: 'First Page', artist: 'A', year: 1990 }], total: 100, has_more: true });
            await first;

            const body = document.getElementById('collectionBody');
            expect(body.textContent).toContain('Second Page');
            expect(body.textContent).not.toContain('First Page');
        });

        it('renders the failure state (not a blank pane) on a network-level fetch rejection (regression migration-regression-cmw0)', async () => {
            window.apiClient.getUserCollection.mockRejectedValue(new TypeError('Failed to fetch'));
            const loading = document.getElementById('collectionLoading');

            await expect(userPanes.loadCollection()).resolves.toBeUndefined();

            const body = document.getElementById('collectionBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
            expect(body.textContent).toContain('Failed to load collection.');
            expect(loading.classList.contains('active')).toBe(false);
        });
    });

    it('clears owner DOM and ignores a late A response while B still loads', async () => {
        const replyA = deferred();
        let currentToken = 'token-a';
        window.authManager.getToken.mockImplementation(() => currentToken);
        window.apiClient.getUserCollection
            .mockReturnValueOnce(replyA.promise)
            .mockResolvedValueOnce({ total: 1, releases: [] });

        const requestA = userPanes.loadCollection();
        document.getElementById('collectionBody').textContent = 'private A';
        userPanes._gapMediaTaxonomy = { families: [{ id: 'a-private' }], mediums: [] };
        currentToken = null;
        userPanes.resetForAccountChange();
        expect(document.getElementById('collectionBody').textContent).toBe('');
        expect(userPanes._gapMediaTaxonomy).toBeNull();

        currentToken = 'token-b';
        const requestB = userPanes.loadCollection();
        replyA.resolve({ total: 1, releases: [{ id: 'private-a', title: 'A shelf' }] });
        await requestA;
        await requestB;

        expect(document.getElementById('collectionBody').textContent).not.toContain('A shelf');
        expect(document.getElementById('collectionBody').textContent).toContain('empty');
    });

    it('does not cache A media taxonomy when the account changes during the taxonomy fetch', async () => {
        const mediaA = deferred();
        let currentToken = 'token-a';
        window.authManager.getToken.mockImplementation(() => currentToken);
        window.apiClient.getCollectionMedia.mockReturnValueOnce(mediaA.promise).mockResolvedValueOnce(MEDIA_TAXONOMY);
        const requestA = userPanes.loadGapAnalysis('artist', 'artist-a', true);
        currentToken = 'token-b';
        userPanes.resetForAccountChange();
        mediaA.resolve({ families: [{ id: 'private-a', count: 1 }], mediums: [] });
        await requestA;

        expect(userPanes._gapMediaTaxonomy).toBeNull();
        expect(window.apiClient.getCollectionGaps).not.toHaveBeenCalled();

        const requestB = userPanes.loadGapAnalysis('artist', 'artist-b', true);
        await requestB;
        expect(userPanes._gapMediaTaxonomy).toEqual(MEDIA_TAXONOMY);
        expect(window.apiClient.getCollectionGaps).toHaveBeenCalledWith('token-b', 'artist', 'artist-b', expect.any(Object));
    });

    describe('loadWantlist', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);

            await userPanes.loadWantlist();

            expect(window.apiClient.getUserWantlist).not.toHaveBeenCalled();
        });

        it('should call getUserWantlist with token', async () => {
            await userPanes.loadWantlist();

            expect(window.apiClient.getUserWantlist).toHaveBeenCalledWith('test-token', 50, 0);
        });

        it('should render empty state when API returns null', async () => {
            window.apiClient.getUserWantlist.mockResolvedValue(null);

            await userPanes.loadWantlist();

            const body = document.getElementById('wantlistBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should render wantlist when data has releases', async () => {
            window.apiClient.getUserWantlist.mockResolvedValue({
                releases: [{ title: 'Loveless', artist: 'My Bloody Valentine', year: 1991 }],
                total: 1,
                has_more: false,
            });

            await userPanes.loadWantlist();

            const body = document.getElementById('wantlistBody');
            expect(body.querySelector('table')).not.toBeNull();
        });

        it('should replace the stale table instead of appending an error under it', async () => {
            window.apiClient.getUserWantlist.mockResolvedValue({
                releases: [{ title: 'Loveless', artist: 'My Bloody Valentine', year: 1991 }],
                total: 1,
                has_more: false,
            });
            await userPanes.loadWantlist();
            const body = document.getElementById('wantlistBody');
            expect(body.querySelector('table')).not.toBeNull();

            window.apiClient.getUserWantlist.mockResolvedValue(null);
            await userPanes.loadWantlist();

            expect(body.querySelector('table')).toBeNull();
            expect(body.querySelectorAll('.user-pane-empty')).toHaveLength(1);
            expect(body.textContent).toContain('Failed to load wantlist.');
        });

        it('should discard a stale response that resolves after a newer request', async () => {
            let resolveFirst, resolveSecond;
            window.apiClient.getUserWantlist
                .mockReturnValueOnce(new Promise(r => { resolveFirst = r; }))
                .mockReturnValueOnce(new Promise(r => { resolveSecond = r; }));

            const first = userPanes.loadWantlist(); // offset 0
            userPanes._wantlistOffset = 50;
            const second = userPanes.loadWantlist(); // offset 50 — supersedes the first

            resolveSecond({ releases: [{ title: 'Second Page', artist: 'B', year: 2000 }], total: 100, has_more: true });
            await second;

            resolveFirst({ releases: [{ title: 'First Page', artist: 'A', year: 1990 }], total: 100, has_more: true });
            await first;

            const body = document.getElementById('wantlistBody');
            expect(body.textContent).toContain('Second Page');
            expect(body.textContent).not.toContain('First Page');
        });

        it('renders the failure state (not a blank pane) on a network-level fetch rejection (regression migration-regression-cmw0)', async () => {
            window.apiClient.getUserWantlist.mockRejectedValue(new TypeError('Failed to fetch'));
            const loading = document.getElementById('wantlistLoading');

            await expect(userPanes.loadWantlist()).resolves.toBeUndefined();

            const body = document.getElementById('wantlistBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
            expect(body.textContent).toContain('Failed to load wantlist.');
            expect(loading.classList.contains('active')).toBe(false);
        });
    });

    describe('loadRecommendations', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);

            await userPanes.loadRecommendations();

            expect(window.apiClient.getUserRecommendations).not.toHaveBeenCalled();
        });

        it('should render empty state when no recommendations', async () => {
            window.apiClient.getUserRecommendations.mockResolvedValue({ recommendations: [] });

            await userPanes.loadRecommendations();

            const body = document.getElementById('recommendationsBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should render a distinct error state (not the empty-collection prompt) when the API returns null', async () => {
            // apiClient returns null for a non-ok HTTP response — a server/network
            // error, not a genuinely empty recommendations list.
            window.apiClient.getUserRecommendations.mockResolvedValue(null);

            await userPanes.loadRecommendations();

            const body = document.getElementById('recommendationsBody');
            expect(body.textContent).toContain('Failed to load recommendations');
            expect(body.textContent).not.toContain('No recommendations yet');
        });

        it('renders the same error state on a network-level fetch rejection (regression migration-regression-cmw0)', async () => {
            window.apiClient.getUserRecommendations.mockRejectedValue(new TypeError('Failed to fetch'));
            const loading = document.getElementById('recommendationsLoading');

            await expect(userPanes.loadRecommendations()).resolves.toBeUndefined();

            const body = document.getElementById('recommendationsBody');
            expect(body.textContent).toContain('Failed to load recommendations');
            expect(loading.classList.contains('active')).toBe(false);
        });

        it('should render recommendation items', async () => {
            window.apiClient.getUserRecommendations.mockResolvedValue({
                recommendations: [
                    { title: 'Dummy', artist: 'Portishead', year: 1994, score: 0.87 },
                    { title: 'Mezzanine', artist: 'Massive Attack', year: 1998, score: 0.72 },
                ],
            });

            await userPanes.loadRecommendations();

            const body = document.getElementById('recommendationsBody');
            const items = body.querySelectorAll('.recommendation-item');
            expect(items).toHaveLength(2);
            expect(items[0].querySelector('.release-list-title').textContent).toBe('Dummy');
            expect(items[0].querySelector('.recommendation-score').textContent).toBe('87% match');
        });
    });

    describe('_renderCollectionStats', () => {
        it('should render stats cards', () => {
            userPanes._renderCollectionStats({
                total_releases: 100,
                unique_artists: 50,
                unique_labels: 20,
                average_rating: 3.5,
            });

            const el = document.getElementById('collectionStats');
            const cards = el.querySelectorAll('.stat-card');
            expect(cards).toHaveLength(4);
        });

        it('should do nothing when stats is null', () => {
            userPanes._renderCollectionStats(null);

            const el = document.getElementById('collectionStats');
            expect(el.textContent).toBe('');
        });

        it('should format rating to 1 decimal', () => {
            userPanes._renderCollectionStats({
                total_releases: 10,
                unique_artists: 5,
                unique_labels: 2,
                average_rating: 4.25,
            });

            const el = document.getElementById('collectionStats');
            expect(el.textContent).toContain('4.3');
        });

        it('should show dash when no rating', () => {
            userPanes._renderCollectionStats({
                total_releases: 10,
                unique_artists: 5,
                unique_labels: 2,
                average_rating: null,
            });

            const el = document.getElementById('collectionStats');
            expect(el.textContent).toContain('\u2014');
        });

        it('should handle alternative field names (total, artists, labels)', () => {
            userPanes._renderCollectionStats({
                total: 200,
                artists: 75,
                labels: 30,
            });

            const el = document.getElementById('collectionStats');
            expect(el.textContent).toContain('200');
        });
    });

    describe('clearTasteCache', () => {
        it('should set _tasteCache to null', () => {
            userPanes._tasteCache = { some: 'data' };

            userPanes.clearTasteCache();

            expect(userPanes._tasteCache).toBeNull();
        });
    });

    describe('loadTasteFingerprint', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);

            await userPanes.loadTasteFingerprint();

            expect(window.apiClient.getTasteFingerprint).not.toHaveBeenCalled();
        });

        it('should return early when Discogs is not connected', async () => {
            window.authManager.getDiscogsStatus.mockReturnValue({ connected: false });

            await userPanes.loadTasteFingerprint();

            expect(window.apiClient.getTasteFingerprint).not.toHaveBeenCalled();
        });

        it('should use cache when available', async () => {
            window.authManager.getDiscogsStatus.mockReturnValue({ connected: true });
            userPanes._tasteCache = { genres: [], heatmap: [], drift: [] };

            await userPanes.loadTasteFingerprint();

            expect(window.apiClient.getTasteFingerprint).not.toHaveBeenCalled();
        });

        it('should not call API concurrently when already loading', async () => {
            window.authManager.getDiscogsStatus.mockReturnValue({ connected: true });
            userPanes._tasteLoading = true;

            await userPanes.loadTasteFingerprint();

            expect(window.apiClient.getTasteFingerprint).not.toHaveBeenCalled();
        });

        it('should clear strip when API returns null', async () => {
            window.authManager.getDiscogsStatus.mockReturnValue({ connected: true });
            window.apiClient.getTasteFingerprint.mockResolvedValue(null);

            const strip = document.getElementById('tasteStrip');
            const oldContent = document.createElement('div');
            oldContent.textContent = 'old content';
            strip.appendChild(oldContent);

            await userPanes.loadTasteFingerprint();

            expect(strip.children).toHaveLength(0);
        });

        it('should render taste strip when data is available', async () => {
            window.authManager.getDiscogsStatus.mockReturnValue({ connected: true });
            window.apiClient.getTasteFingerprint.mockResolvedValue({
                obscurity: { score: 0.75 },
                peak_decade: 1990,
                drift: [{ top_genre: 'Rock' }, { top_genre: 'Electronic' }],
                heatmap: [{ genre: 'Rock', decade: 1990, count: 10 }],
                blind_spots: [],
            });

            await userPanes.loadTasteFingerprint();

            const strip = document.getElementById('tasteStrip');
            expect(strip.querySelector('.taste-strip')).not.toBeNull();
        });
    });

    describe('_formatDrift', () => {
        it('should return dash for empty drift', () => {
            expect(userPanes._formatDrift([])).toBe('\u2014');
        });

        it('should return dash for null drift', () => {
            expect(userPanes._formatDrift(null)).toBe('\u2014');
        });

        it('should indicate consistent when first and last genre are the same', () => {
            const drift = [{ top_genre: 'Rock' }, { top_genre: 'Rock' }];
            expect(userPanes._formatDrift(drift)).toBe('Rock (consistent)');
        });

        it('should show arrow when first and last genre differ', () => {
            const drift = [{ top_genre: 'Rock' }, { top_genre: 'Electronic' }];
            expect(userPanes._formatDrift(drift)).toBe('Rock \u2192 Electronic');
        });

        it('should handle single-item drift', () => {
            const drift = [{ top_genre: 'Jazz' }];
            expect(userPanes._formatDrift(drift)).toBe('Jazz (consistent)');
        });
    });

    describe('_tasteStat', () => {
        it('should create a stat row with correct label and value', () => {
            const row = userPanes._tasteStat('Obscurity', '0.75', 'purple');

            expect(row.querySelector('.taste-stat-label').textContent).toBe('Obscurity');
            expect(row.querySelector('.taste-stat-value').textContent).toBe('0.75');
            expect(row.querySelector('.taste-stat-value').className).toContain('purple');
        });
    });

    describe('_renderStars', () => {
        it('should render 5 star elements', () => {
            const frag = userPanes._renderStars(3);
            const div = document.createElement('div');
            div.appendChild(frag);
            const stars = div.querySelectorAll('span');
            expect(stars).toHaveLength(5);
        });

        it('should mark correct number of filled stars', () => {
            const frag = userPanes._renderStars(3);
            const div = document.createElement('div');
            div.appendChild(frag);
            const stars = div.querySelectorAll('span');
            const filled = Array.from(stars).filter(s => !s.className.includes('star-empty'));
            expect(filled).toHaveLength(3);
        });
    });

    describe('_buildPagination', () => {
        it('should render page info and buttons', () => {
            const onPageChange = vi.fn();
            const pag = userPanes._buildPagination(0, 5, onPageChange);

            expect(pag.querySelector('.page-info').textContent).toBe('Page 1 of 5');
            expect(pag.querySelector('.page-buttons')).not.toBeNull();
        });

        it('should disable previous button on first page', () => {
            const pag = userPanes._buildPagination(0, 5, vi.fn());
            const prevBtn = pag.querySelectorAll('.page-btn')[0];
            expect(prevBtn.disabled).toBe(true);
        });

        it('should disable next button on last page', () => {
            const pag = userPanes._buildPagination(4, 5, vi.fn());
            const buttons = pag.querySelectorAll('.page-btn');
            const nextBtn = buttons[buttons.length - 1];
            expect(nextBtn.disabled).toBe(true);
        });
    });

    describe('_getPageNumbers', () => {
        it('should return all pages when total <= 5', () => {
            const pages = userPanes._getPageNumbers(0, 3);
            expect(pages).toEqual([0, 1, 2]);
        });

        it('should include ellipsis for large page counts', () => {
            const pages = userPanes._getPageNumbers(5, 20);
            expect(pages).toContain('...');
        });

        it('should always include first and last page', () => {
            const pages = userPanes._getPageNumbers(5, 20);
            expect(pages[0]).toBe(0);
            expect(pages[pages.length - 1]).toBe(19);
        });
    });

    describe('_renderHeatmapGrid', () => {
        it('should render a heatmap grid', () => {
            const cells = [
                { genre: 'Rock', decade: 1990, count: 10 },
                { genre: 'Rock', decade: 2000, count: 5 },
                { genre: 'Jazz', decade: 1990, count: 3 },
            ];

            const grid = userPanes._renderHeatmapGrid(cells);

            expect(grid.className).toBe('taste-heatmap-grid');
            expect(grid.querySelectorAll('.taste-heatmap-label').length).toBeGreaterThan(0);
        });

        it('should render decade headers', () => {
            const cells = [
                { genre: 'Rock', decade: 1990, count: 5 },
                { genre: 'Rock', decade: 2000, count: 3 },
            ];

            const grid = userPanes._renderHeatmapGrid(cells);

            const headers = grid.querySelectorAll('.taste-heatmap-header');
            expect(headers.length).toBe(2);
            expect(headers[0].textContent).toBe('1990s');
            expect(headers[1].textContent).toBe('2000s');
        });
    });

    describe('_renderRecommendations', () => {
        it('should render an error state (not the empty-collection prompt) for null data', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, null);

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            expect(container.textContent).toContain('Failed to load recommendations');
            expect(container.textContent).not.toContain('No recommendations yet');
        });

        it('should render the empty-collection prompt for a genuinely empty recommendations array', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, { recommendations: [] });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            expect(container.textContent).toContain('No recommendations yet');
        });

        it('should render recommendation with score', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, {
                recommendations: [
                    { title: 'Test Album', artist: 'Test Artist', year: 2020, score: 0.95 },
                ],
            });

            const score = container.querySelector('.recommendation-score');
            expect(score.textContent).toBe('95% match');
        });

        it('should render clickable link when artist is present', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, {
                recommendations: [
                    { title: 'OK Computer', artist: 'Radiohead', year: 1997, score: 0.8 },
                ],
            });

            const link = container.querySelector('.release-list-title a');
            expect(link).not.toBeNull();
            expect(link.textContent).toBe('OK Computer');
            expect(link.href).toContain('#');
        });

        it('should navigate to artist explore on link click', () => {
            const container = document.createElement('div');
            window.exploreApp = {
                _setSearchType: vi.fn(),
                currentQuery: '',
                _switchPane: vi.fn(),
                _loadExplore: vi.fn(),
            };
            const searchInput = document.createElement('input');
            searchInput.id = 'searchInput';
            document.body.appendChild(searchInput);

            userPanes._renderRecommendations(container, {
                recommendations: [
                    { title: 'OK Computer', artist: 'Radiohead', year: 1997, score: 0.8 },
                ],
            });

            const link = container.querySelector('.release-list-title a');
            link.click();

            expect(window.exploreApp._setSearchType).toHaveBeenCalledWith('artist');
            expect(window.exploreApp.currentQuery).toBe('Radiohead');
            expect(window.exploreApp._switchPane).toHaveBeenCalledWith('explore');
            expect(window.exploreApp._loadExplore).toHaveBeenCalledWith('Radiohead', 'artist');
            expect(document.getElementById('searchInput').value).toBe('Radiohead');

            searchInput.remove();
            delete window.exploreApp;
        });

        it('should render plain text when artist is absent', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, {
                recommendations: [
                    { title: 'Mystery Album', year: 2020, score: 0.5 },
                ],
            });

            const titleDiv = container.querySelector('.release-list-title');
            expect(titleDiv.querySelector('a')).toBeNull();
            expect(titleDiv.textContent).toBe('Mystery Album');
        });

        it('should show unknown title for missing title with artist link', () => {
            const container = document.createElement('div');
            userPanes._renderRecommendations(container, {
                recommendations: [
                    { artist: 'Some Artist', score: 0.3 },
                ],
            });

            const link = container.querySelector('.release-list-title a');
            expect(link).not.toBeNull();
            expect(link.textContent).toBe('(Unknown title)');
        });
    });

    describe('_renderCollectionEmpty', () => {
        it('should render an empty state with the provided message', () => {
            const container = document.createElement('div');
            userPanes._renderCollectionEmpty(container, 'No items found');

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            expect(container.querySelector('p').textContent).toBe('No items found');
        });

        it('should do nothing when container is null', () => {
            expect(() => userPanes._renderCollectionEmpty(null, 'msg')).not.toThrow();
        });
    });

    describe('_renderWantlistEmpty', () => {
        it('should render an empty state with the provided message', () => {
            const container = document.createElement('div');
            userPanes._renderWantlistEmpty(container, 'Wantlist is empty');

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            expect(container.querySelector('p').textContent).toBe('Wantlist is empty');
        });
    });

    describe('_renderGapsEmpty', () => {
        it('should render empty state', () => {
            const container = document.createElement('div');
            userPanes._renderGapsEmpty(container, 'All owned!');

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            expect(container.querySelector('p').textContent).toBe('All owned!');
        });
    });

    describe('triggerSync', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);

            await userPanes.triggerSync();

            expect(window.apiClient.triggerSync).not.toHaveBeenCalled();
        });

        it('should call triggerSync with token', async () => {
            await userPanes.triggerSync();

            expect(window.apiClient.triggerSync).toHaveBeenCalledWith('test-token');
        });

        it('should reset sync button state after completion', async () => {
            const btn = document.getElementById('syncBtn');
            window.apiClient.triggerSync.mockResolvedValue({ ok: false, status: 500, body: null });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(btn.classList.contains('syncing')).toBe(false);
            expect(btn.disabled).toBe(false);
        });

        it('should show cooldown message on 429', async () => {
            window.apiClient.triggerSync.mockResolvedValue({
                ok: false,
                status: 429,
                body: { status: 'cooldown', message: 'Sync rate limited.' },
            });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(window.alert).toHaveBeenCalledWith('Sync rate limited.');
        });

        it('should fall back to default cooldown message on 429 with empty body', async () => {
            window.apiClient.triggerSync.mockResolvedValue({
                ok: false,
                status: 429,
                body: null,
            });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(window.alert).toHaveBeenCalledWith(
                'Sync was triggered very recently. Please wait a moment before trying again.',
            );
        });

        it('should show service-unavailable message on 503', async () => {
            window.apiClient.triggerSync.mockResolvedValue({
                ok: false,
                status: 503,
                body: { detail: 'Service not ready' },
            });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(window.alert).toHaveBeenCalledWith(
                'Sync service is not ready. Please try again in a moment.',
            );
        });

        it('should show body.detail on generic non-ok status', async () => {
            window.apiClient.triggerSync.mockResolvedValue({
                ok: false,
                status: 400,
                body: { detail: 'Discogs not connected' },
            });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(window.alert).toHaveBeenCalledWith('Discogs not connected');
        });

        it('should prefer body.message when body.detail is missing', async () => {
            window.apiClient.triggerSync.mockResolvedValue({
                ok: false,
                status: 500,
                body: { message: 'Custom server error' },
            });
            window.alert = vi.fn();

            await userPanes.triggerSync();

            expect(window.alert).toHaveBeenCalledWith('Custom server error');
        });

        it('should reload panes after success and not alert', async () => {
            vi.useFakeTimers();
            try {
                window.apiClient.triggerSync.mockResolvedValue({
                    ok: true,
                    status: 202,
                    body: { sync_id: 'abc-123', status: 'started' },
                });
                window.alert = vi.fn();
                const loadCollectionSpy = vi.spyOn(userPanes, 'loadCollection');
                const loadWantlistSpy = vi.spyOn(userPanes, 'loadWantlist');
                const clearTasteCacheSpy = vi.spyOn(userPanes, 'clearTasteCache');
                const loadTasteFingerprintSpy = vi.spyOn(userPanes, 'loadTasteFingerprint');

                await userPanes.triggerSync();
                expect(window.alert).not.toHaveBeenCalled();

                vi.advanceTimersByTime(2000);

                expect(loadCollectionSpy).toHaveBeenCalledWith(true);
                expect(loadWantlistSpy).toHaveBeenCalledWith(true);
                expect(clearTasteCacheSpy).toHaveBeenCalled();
                expect(loadTasteFingerprintSpy).toHaveBeenCalled();
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('_buildReleaseTable', () => {
        it('should render a table with correct columns', () => {
            const releases = [
                { artist: 'Radiohead', title: 'OK Computer', year: 1997, genres: ['Rock'] },
            ];

            const wrap = userPanes._buildReleaseTable(
                'My Collection', 'album', releases, 1, 0, 'testRefreshBtn',
                vi.fn(), false
            );

            expect(wrap.querySelector('table')).not.toBeNull();
            expect(wrap.querySelector('h5').textContent).toBe('My Collection');
        });

        it('should show showing count', () => {
            const releases = [
                { artist: 'Test', title: 'Test Album', year: 2000 },
            ];

            const wrap = userPanes._buildReleaseTable(
                'My Collection', 'album', releases, 1, 0, 'testRefreshBtn',
                vi.fn(), false
            );

            expect(wrap.querySelector('.title-count').textContent).toContain('Showing 1');
        });

        it('should render pagination when total > pageSize', () => {
            const releases = Array.from({ length: 50 }, (_, i) => ({
                artist: `Artist ${i}`, title: `Album ${i}`, year: 2000,
            }));

            const wrap = userPanes._buildReleaseTable(
                'My Collection', 'album', releases, 100, 0, 'testRefreshBtn',
                vi.fn(), true
            );

            expect(wrap.querySelector('.pane-pagination')).not.toBeNull();
        });
    });

    describe('_buildReleaseTable column alignment', () => {
        it('should put every body cell under the column class of its header', () => {
            // The CSS hides and sizes columns by class (.col-label, .col-genre at narrow widths), so a
            // body cell without its header's class shows under the wrong heading at those widths.
            const releases = [
                { artist: 'Radiohead', title: 'OK Computer', label: 'Parlophone', year: 1997, genres: ['Rock'], rating: 5 },
                { artist: 'Aphex Twin', title: 'Syro', year: 2014, styles: ['IDM'] },
            ];

            for (const refreshBtnId of ['collectionRefreshBtn', 'wantlistRefreshBtn']) {
                const wrap = userPanes._buildReleaseTable(
                    'Shelf', 'album', releases, 2, 0, refreshBtnId, vi.fn(), false
                );
                const headerClasses = [...wrap.querySelectorAll('thead th')]
                    .map(th => th.classList[0]);
                expect(headerClasses).toEqual([
                    'col-artist', 'col-title', 'col-label', 'col-year', 'col-genre', 'col-rating',
                ]);
                const rows = wrap.querySelectorAll('tbody tr');
                expect(rows).toHaveLength(2);
                for (const row of rows) {
                    const cells = [...row.querySelectorAll('td')];
                    expect(cells).toHaveLength(headerClasses.length);
                    cells.forEach((td, i) => {
                        expect(td.classList).toContain(headerClasses[i]);
                    });
                }
            }
        });
    });

    describe('loadCollectionStats', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);
            await userPanes.loadCollectionStats();
            expect(window.apiClient.getUserCollectionStats).not.toHaveBeenCalled();
        });

        it('should call getUserCollectionStats with token', async () => {
            window.apiClient.getUserCollectionStats.mockResolvedValue({
                total_releases: 100, unique_artists: 50, unique_labels: 20, average_rating: 3.5,
            });
            await userPanes.loadCollectionStats();
            expect(window.apiClient.getUserCollectionStats).toHaveBeenCalledWith('test-token');
        });

        it('should render stats when data returned', async () => {
            window.apiClient.getUserCollectionStats.mockResolvedValue({
                total_releases: 100, unique_artists: 50, unique_labels: 20, average_rating: 3.5,
            });
            await userPanes.loadCollectionStats();
            const el = document.getElementById('collectionStats');
            expect(el.querySelectorAll('.stat-card').length).toBe(4);
        });

        it('should not throw an unhandled rejection on a network-level fetch failure (regression migration-regression-cmw0)', async () => {
            window.apiClient.getUserCollectionStats.mockRejectedValue(new TypeError('Failed to fetch'));

            await expect(userPanes.loadCollectionStats()).resolves.toBeUndefined();
        });
    });

    describe('startDiscogsOAuth', () => {
        let modalsStore;
        beforeEach(() => {
            modalsStore = { discogsOpen: false };
            globalThis.Alpine = { store: vi.fn().mockReturnValue(modalsStore) };
        });

        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);
            await userPanes.startDiscogsOAuth();
            expect(window.apiClient.authorizeDiscogs).not.toHaveBeenCalled();
        });

        it('should call authorizeDiscogs with token', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'abc', callback_mode: 'oob',
            }));
            const origOpen = window.open;
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(window.apiClient.authorizeDiscogs).toHaveBeenCalledWith('test-token');
            window.open = origOpen;
        });

        it('should store OAuth state', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'test-state', callback_mode: 'oob',
            }));
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(userPanes._discogsOAuthState).toBe('test-state');
        });

        it('should show a retryable notice, not an alert, when there was no response', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(0));
            window.alert = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(window.alert).not.toHaveBeenCalled();
            expect(discogsNoticeText()).toMatch(/could not be reached.*try again/i);
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        describe('authorize failures show the server\'s reason', () => {
            const cases = [
                ['503 not configured', 503,
                    'Discogs app credentials not configured. Ask an admin to run catalog-setup on the API container.'],
                ['503 could not be decrypted', 503,
                    'Discogs app credentials could not be decrypted. Ask an admin to re-run catalog-setup on the API container.'],
                ['503 Valkey unavailable', 503,
                    'Connecting Discogs is temporarily unavailable; please try again shortly'],
                ['502 Discogs unreachable', 502, 'Failed to initiate Discogs OAuth'],
            ];
            it.each(cases)('%s', async (_name, status, detail) => {
                window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(status, detail));
                window.alert = vi.fn();
                window.open = vi.fn();
                await userPanes.startDiscogsOAuth();
                expect(discogsNoticeText()).toBe(detail);
                expect(window.alert).not.toHaveBeenCalled();
                expect(window.open).not.toHaveBeenCalled();
                expect(modalsStore.discogsOpen).toBe(false);
            });
        });

        it('should render the server detail as text, never as HTML', async () => {
            const detail = '<img src=x onerror="window.__pwned=1">Not configured';
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(503, detail));
            await userPanes.startDiscogsOAuth();
            const banner = document.getElementById('discogsNoticeBanner');
            expect(banner.querySelector('img')).toBeNull();
            expect(discogsNoticeText()).toBe(detail);
        });

        it('should fall back to a retryable message for a 5xx without detail', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(500));
            await userPanes.startDiscogsOAuth();
            expect(discogsNoticeText()).toMatch(/HTTP 500.*try again/i);
        });

        it('should fall back to a non-retryable message for a 4xx without detail', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(403));
            await userPanes.startDiscogsOAuth();
            const text = discogsNoticeText();
            expect(text).toMatch(/HTTP 403/);
            expect(text).not.toMatch(/try again/i);
        });

        it('should fall back when a 200 carries no authorize_url', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({}));
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(discogsNoticeText()).toMatch(/unexpected response/i);
            expect(window.open).not.toHaveBeenCalled();
        });

        it('should clear a previous notice when a new attempt starts and succeeds', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(502, 'Failed to initiate Discogs OAuth'));
            await userPanes.startDiscogsOAuth();
            expect(discogsNoticeText()).toBe('Failed to initiate Discogs OAuth');

            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'abc', callback_mode: 'oob',
            }));
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(discogsNoticeText()).toBeNull();
        });

        it('should hide the notice when it is dismissed', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(failResult(502, 'Failed to initiate Discogs OAuth'));
            await userPanes.startDiscogsOAuth();
            document.querySelector('#discogsNoticeBanner .app-notice-dismiss').click();
            expect(discogsNoticeText()).toBeNull();
            expect(document.getElementById('discogsNoticeBanner').hidden).toBe(true);
        });

        it.each([
            ['400 state expired', 400, 'OAuth state not found or expired. Please restart the OAuth flow.'],
            ['401 session invalid', 401, 'Could not validate credentials'],
        ])('should show the verify %s detail from the callback popup', async (_name, status, detail) => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'cb', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.apiClient.verifyDiscogs.mockResolvedValue(failResult(status, detail));
            window.alert = vi.fn();

            await userPanes.startDiscogsOAuth();
            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 'cb', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(discogsNoticeText()).toBe(detail);
            expect(window.alert).not.toHaveBeenCalled();
            expect(window.authManager.setDiscogsStatus).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        it('should open the OOB modal when callback_mode is "oob"', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'abc', callback_mode: 'oob',
            }));
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(modalsStore.discogsOpen).toBe(true);
        });

        it('should NOT open the OOB modal when callback_mode is "callback"', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'abc', callback_mode: 'callback',
            }));
            window.open = vi.fn();
            await userPanes.startDiscogsOAuth();
            expect(modalsStore.discogsOpen).toBe(false);
        });

        it('should auto-verify when the callback popup posts a discogs-oauth message', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'cb-state', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.apiClient.verifyDiscogs.mockResolvedValue(okResult({ connected: true }));
            window.apiClient.getDiscogsStatus.mockResolvedValue({ connected: true });

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 'cb-state', oauth_verifier: 'cb-verifier' },
                origin: window.location.origin,
                source: popup,
            }));

            // Allow microtask queue to flush the awaited verify call
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).toHaveBeenCalledWith('test-token', 'cb-state', 'cb-verifier');
            expect(window.authManager.setDiscogsStatus).toHaveBeenCalledWith({ connected: true });
        });

        it('should ignore messages from a foreign origin', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 'x', oauth_verifier: 'y' },
                origin: 'https://evil.example',
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
        });

        it('should ignore messages of the wrong shape', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'other-thing', payload: 'noise' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
        });

        it('should ignore null data on a message event', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: null,
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
        });

        it('should ignore messages from a foreign window source', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            const otherWindow = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 's', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: otherWindow,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
        });

        it('should show a notice and clear state when the popup reports "denied"', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.alert = vi.fn();

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', error: 'denied' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(discogsNoticeText()).toMatch(/cancelled/i);
            expect(window.alert).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
        });

        it('should show a notice and clear state on a non-denied error from the popup', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.alert = vi.fn();

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', error: 'missing-params' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(discogsNoticeText()).toMatch(/did not complete/i);
            expect(window.alert).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        it('should bail without verifying when the message oauth_token does not match stored state', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'expected-state', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 'mismatched-state', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        it('should bail without verifying when the user is no longer authenticated', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);

            await userPanes.startDiscogsOAuth();

            // Token disappears between popup open and message arrival
            window.authManager.getToken.mockReturnValue(null);

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 's', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        it('should show a notice when the verify call returns not-connected', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.alert = vi.fn();
            window.apiClient.verifyDiscogs.mockResolvedValue(okResult({ connected: false }));

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 's', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).toHaveBeenCalled();
            expect(discogsNoticeText()).toMatch(/verification failed/i);
            expect(window.alert).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
            expect(window.authManager.setDiscogsStatus).not.toHaveBeenCalled();
        });

        it('should show a notice when the verify call returns null', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 's', callback_mode: 'callback',
            }));
            const popup = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popup);
            window.alert = vi.fn();
            window.apiClient.verifyDiscogs.mockResolvedValue(null);

            await userPanes.startDiscogsOAuth();

            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 's', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popup,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(discogsNoticeText()).toMatch(/verification failed/i);
            expect(window.alert).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBeNull();
        });

        it('should tear down the previous listener when called twice in a row', async () => {
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'state-a', callback_mode: 'callback',
            }));
            const popupA = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popupA);

            await userPanes.startDiscogsOAuth();

            // Second click — new state, new popup. The first listener must be removed so
            // a stray late-arriving message from popupA cannot verify against state-a anymore.
            window.apiClient.authorizeDiscogs.mockResolvedValue(okResult({
                authorize_url: 'https://discogs.com/oauth', state: 'state-b', callback_mode: 'callback',
            }));
            const popupB = { closed: false, close: vi.fn() };
            window.open = vi.fn().mockReturnValue(popupB);

            await userPanes.startDiscogsOAuth();

            // Stray message from the first popup should be ignored by the new (only) listener
            // because event.source !== popupB.
            window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'discogs-oauth', oauth_token: 'state-a', oauth_verifier: 'v' },
                origin: window.location.origin,
                source: popupA,
            }));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(window.apiClient.verifyDiscogs).not.toHaveBeenCalled();
            expect(userPanes._discogsOAuthState).toBe('state-b');
        });
    });

    describe('submitDiscogsVerifier', () => {
        beforeEach(() => {
            globalThis.Alpine = { store: vi.fn().mockReturnValue({ discogsOpen: false }) };
        });

        it('should show error when verifier is empty', async () => {
            const input = document.getElementById('discogsVerifierInput');
            input.value = '';
            await userPanes.submitDiscogsVerifier();
            const errorEl = document.getElementById('discogsVerifierError');
            expect(errorEl.textContent).toContain('Please enter');
        });

        it('should show error when no OAuth state', async () => {
            const input = document.getElementById('discogsVerifierInput');
            input.value = 'verifier-code';
            userPanes._discogsOAuthState = null;
            await userPanes.submitDiscogsVerifier();
            const errorEl = document.getElementById('discogsVerifierError');
            expect(errorEl.textContent).toContain('Session expired');
        });

        it('should call verifyDiscogs and update status on success', async () => {
            const input = document.getElementById('discogsVerifierInput');
            input.value = 'verifier-code';
            userPanes._discogsOAuthState = 'test-state';
            window.apiClient.verifyDiscogs.mockResolvedValue(okResult({ connected: true }));
            window.apiClient.getDiscogsStatus.mockResolvedValue({ connected: true });
            await userPanes.submitDiscogsVerifier();
            expect(window.apiClient.verifyDiscogs).toHaveBeenCalledWith('test-token', 'test-state', 'verifier-code');
            expect(window.authManager.setDiscogsStatus).toHaveBeenCalledWith({ connected: true });
        });

        it('should show error on verification failure', async () => {
            const input = document.getElementById('discogsVerifierInput');
            input.value = 'bad-code';
            userPanes._discogsOAuthState = 'test-state';
            window.apiClient.verifyDiscogs.mockResolvedValue(okResult({ connected: false }));
            await userPanes.submitDiscogsVerifier();
            const errorEl = document.getElementById('discogsVerifierError');
            expect(errorEl.textContent).toMatch(/verification failed/i);
        });

        it.each([
            ['400 exchange failed', 400, 'OAuth exchange failed. Please restart the OAuth flow.'],
            ['400 state expired', 400, 'OAuth state not found or expired. Please restart the OAuth flow.'],
            ['401 session invalid', 401, 'Could not validate credentials'],
            ['503 not configured', 503, 'Discogs app credentials not configured'],
        ])('should show the server detail for a verify %s', async (_name, status, detail) => {
            document.getElementById('discogsVerifierInput').value = 'code';
            userPanes._discogsOAuthState = 'test-state';
            window.apiClient.verifyDiscogs.mockResolvedValue(failResult(status, detail));
            await userPanes.submitDiscogsVerifier();
            const errorEl = document.getElementById('discogsVerifierError');
            expect(errorEl.textContent).toBe(detail);
            expect(errorEl.classList.contains('hidden')).toBe(false);
            expect(window.authManager.setDiscogsStatus).not.toHaveBeenCalled();
        });

        it('should fall back without saying try again for a verify 401 without detail', async () => {
            document.getElementById('discogsVerifierInput').value = 'code';
            userPanes._discogsOAuthState = 'test-state';
            window.apiClient.verifyDiscogs.mockResolvedValue(failResult(401));
            await userPanes.submitDiscogsVerifier();
            const text = document.getElementById('discogsVerifierError').textContent;
            expect(text).toMatch(/HTTP 401.*sign in again/i);
            expect(text).not.toMatch(/try again/i);
        });

        it('should fall back to a retryable message when verify got no response', async () => {
            document.getElementById('discogsVerifierInput').value = 'code';
            userPanes._discogsOAuthState = 'test-state';
            window.apiClient.verifyDiscogs.mockResolvedValue(failResult(0));
            await userPanes.submitDiscogsVerifier();
            expect(document.getElementById('discogsVerifierError').textContent)
                .toMatch(/could not be reached.*try again/i);
        });
    });

    describe('disconnectDiscogs', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);
            await userPanes.disconnectDiscogs();
            expect(window.apiClient.revokeDiscogs).not.toHaveBeenCalled();
        });

        it('should call revokeDiscogs when confirmed', async () => {
            window.confirm = vi.fn().mockReturnValue(true);
            await userPanes.disconnectDiscogs();
            expect(window.apiClient.revokeDiscogs).toHaveBeenCalledWith('test-token');
            expect(window.authManager.setDiscogsStatus).toHaveBeenCalledWith({ connected: false });
        });

        it('should not call revokeDiscogs when cancelled', async () => {
            window.confirm = vi.fn().mockReturnValue(false);
            await userPanes.disconnectDiscogs();
            expect(window.apiClient.revokeDiscogs).not.toHaveBeenCalled();
        });

        it('should clear taste cache after disconnect', async () => {
            window.confirm = vi.fn().mockReturnValue(true);
            userPanes._tasteCache = { some: 'data' };
            await userPanes.disconnectDiscogs();
            expect(userPanes._tasteCache).toBeNull();
        });
    });

    describe('loadGapAnalysis', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);
            await userPanes.loadGapAnalysis('artist', '123');
            expect(window.apiClient.getCollectionGaps).not.toHaveBeenCalled();
        });

        it('should send the selected media ids as the media option', async () => {
            window.apiClient.getCollectionGaps.mockResolvedValue({
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {}, results: [], pagination: { total: 0 },
            });
            userPanes._gapMedia = ['vinyl', 'cd'];

            await userPanes.loadGapAnalysis('artist', '123');

            const options = window.apiClient.getCollectionGaps.mock.calls[0][3];
            expect(options.media).toEqual(['vinyl', 'cd']);
            expect(options.formats).toBeUndefined();
        });

        it('should load the collection media taxonomy once', async () => {
            window.apiClient.getCollectionMedia.mockResolvedValue(MEDIA_TAXONOMY);
            window.apiClient.getCollectionGaps.mockResolvedValue(null);

            await userPanes.loadGapAnalysis('artist', '123');
            await userPanes.loadGapAnalysis('artist', '123');

            expect(window.apiClient.getCollectionMedia).toHaveBeenCalledTimes(1);
            expect(userPanes._gapMediaTaxonomy.mediums).toHaveLength(3);
        });

        it('should call getCollectionGaps with params', async () => {
            window.apiClient.getCollectionGaps.mockResolvedValue({
                entity: { name: 'Test', type: 'artist' },
                owned_count: 5, total_count: 10, missing: [],
                pagination: { total: 5, offset: 0, limit: 50 },
            });
            await userPanes.loadGapAnalysis('artist', '123');
            expect(window.apiClient.getCollectionGaps).toHaveBeenCalled();
        });

        it('should render empty state when API returns null', async () => {
            window.apiClient.getCollectionGaps.mockResolvedValue(null);
            await userPanes.loadGapAnalysis('artist', '123');
            const body = document.getElementById('gapsBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should reset offset when reset=true', async () => {
            userPanes._gapOffset = 50;
            window.apiClient.getCollectionGaps.mockResolvedValue(null);
            await userPanes.loadGapAnalysis('artist', '123', true);
            expect(userPanes._gapOffset).toBe(0);
        });

        it('should show gaps pane', async () => {
            window.apiClient.getCollectionGaps.mockResolvedValue(null);
            await userPanes.loadGapAnalysis('artist', '123');
            const gapsPane = document.getElementById('gapsPane');
            expect(gapsPane.classList.contains('active')).toBe(true);
        });

        it('should replace the stale table instead of appending an error under it', async () => {
            window.apiClient.getCollectionGaps.mockResolvedValue({
                entity: { name: 'Test', type: 'artist' },
                summary: { total: 1, owned: 0, missing: 1 },
                results: [{ title: 'Missing Release', artist: 'Test Artist' }],
                pagination: { total: 1, offset: 0, limit: 50, has_more: false },
            });
            await userPanes.loadGapAnalysis('artist', '123');
            const body = document.getElementById('gapsBody');
            expect(body.querySelector('.gap-summary')).not.toBeNull();

            window.apiClient.getCollectionGaps.mockResolvedValue(null);
            await userPanes.loadGapAnalysis('artist', '123');

            expect(body.querySelector('.gap-summary')).toBeNull();
            expect(body.querySelectorAll('.user-pane-empty')).toHaveLength(1);
            expect(body.textContent).toContain('Failed to load gap analysis.');
        });

        it('should discard a stale response that resolves after a newer request', async () => {
            let resolveFirst, resolveSecond;
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            window.apiClient.getCollectionGaps
                .mockReturnValueOnce(new Promise(r => { resolveFirst = r; }))
                .mockReturnValueOnce(new Promise(r => { resolveSecond = r; }));

            const first = userPanes.loadGapAnalysis('artist', '123'); // offset 0
            userPanes._gapOffset = 50;
            const second = userPanes.loadGapAnalysis('artist', '123'); // offset 50 — supersedes the first

            resolveSecond({
                entity: { name: 'Test', type: 'artist' },
                summary: { total: 1, owned: 0, missing: 1 },
                results: [{ title: 'Second Page Release', artist: 'B' }],
                pagination: { total: 100, offset: 50, limit: 50, has_more: true },
            });
            await second;

            resolveFirst({
                entity: { name: 'Test', type: 'artist' },
                summary: { total: 1, owned: 0, missing: 1 },
                results: [{ title: 'First Page Release', artist: 'A' }],
                pagination: { total: 100, offset: 0, limit: 50, has_more: true },
            });
            await first;

            const body = document.getElementById('gapsBody');
            expect(body.textContent).toContain('Second Page Release');
            expect(body.textContent).not.toContain('First Page Release');
        });

        it('renders the failure state (not a blank pane) on a network-level fetch rejection (regression migration-regression-cmw0)', async () => {
            window.apiClient.getCollectionGaps.mockRejectedValue(new TypeError('Failed to fetch'));
            const loading = document.getElementById('gapsLoading');

            await expect(userPanes.loadGapAnalysis('artist', '123')).resolves.toBeUndefined();

            const body = document.getElementById('gapsBody');
            expect(body.querySelector('.user-pane-empty')).not.toBeNull();
            expect(body.textContent).toContain('Failed to load gap analysis.');
            expect(loading.classList.contains('active')).toBe(false);
        });
    });

    describe('_downloadTasteCard', () => {
        it('should return early when no token', async () => {
            window.authManager.getToken.mockReturnValue(null);
            const btn = document.createElement('button');
            await userPanes._downloadTasteCard(btn);
            expect(window.apiClient.getTasteCard).not.toHaveBeenCalled();
        });

        it('should show downloading state on button', async () => {
            window.apiClient.getTasteCard.mockResolvedValue(null);
            const btn = document.createElement('button');
            btn.textContent = 'Download Taste Card';

            // Use a flag to check state during execution
            let textDuringCall = null;
            window.apiClient.getTasteCard.mockImplementation(async () => {
                textDuringCall = btn.textContent;
                return null;
            });

            await userPanes._downloadTasteCard(btn);
            expect(textDuringCall).toBe('Downloading...');
        });

        it('should show failure message when blob is null', async () => {
            vi.useFakeTimers();
            window.apiClient.getTasteCard.mockResolvedValue(null);
            const btn = document.createElement('button');
            await userPanes._downloadTasteCard(btn);
            expect(btn.textContent).toBe('Download failed');
            vi.useRealTimers();
        });

        it('should trigger download when blob is returned', async () => {
            const blob = new Blob(['<svg></svg>'], { type: 'image/svg+xml' });
            window.apiClient.getTasteCard.mockResolvedValue(blob);
            globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:test');
            globalThis.URL.revokeObjectURL = vi.fn();

            const btn = document.createElement('button');
            const clickSpy = vi.fn();
            const origCreateElement = document.createElement.bind(document);
            vi.spyOn(document, 'createElement').mockImplementation((tag) => {
                const el = origCreateElement(tag);
                if (tag === 'a') el.click = clickSpy;
                return el;
            });

            await userPanes._downloadTasteCard(btn);
            expect(clickSpy).toHaveBeenCalled();
            document.createElement.mockRestore();
        });

        it('resets the button instead of leaving it stuck on "Downloading..." on a network-level fetch rejection (regression migration-regression-cmw0)', async () => {
            vi.useFakeTimers();
            window.apiClient.getTasteCard.mockRejectedValue(new TypeError('Failed to fetch'));
            const btn = document.createElement('button');

            await expect(userPanes._downloadTasteCard(btn)).resolves.toBeUndefined();

            expect(btn.textContent).toBe('Download failed');
            vi.advanceTimersByTime(2000);
            expect(btn.disabled).toBe(false);
            vi.useRealTimers();
        });
    });

    describe('_renderCollectionList', () => {
        it('should return early when container is null', () => {
            expect(() => userPanes._renderCollectionList(null, {})).not.toThrow();
        });

        it('should render empty state when releases array is empty', () => {
            const container = document.createElement('div');
            userPanes._renderCollectionList(container, { releases: [], total: 0, has_more: false });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should render table when data has releases', () => {
            const container = document.createElement('div');
            userPanes._renderCollectionList(container, {
                releases: [{ title: 'OK Computer', artist: 'Radiohead', year: 1997, genres: ['Rock'] }],
                total: 1,
                has_more: false,
            });

            expect(container.querySelector('table')).not.toBeNull();
        });

        it('should render empty state when releases is undefined', () => {
            const container = document.createElement('div');
            userPanes._renderCollectionList(container, { total: 0, has_more: false });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
        });
    });

    describe('_renderWantlistList', () => {
        it('should return early when container is null', () => {
            expect(() => userPanes._renderWantlistList(null, {})).not.toThrow();
        });

        it('should render empty state when releases array is empty', () => {
            const container = document.createElement('div');
            userPanes._renderWantlistList(container, { releases: [], total: 0, has_more: false });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should render table when data has releases', () => {
            const container = document.createElement('div');
            userPanes._renderWantlistList(container, {
                releases: [{ title: 'Loveless', artist: 'My Bloody Valentine', year: 1991 }],
                total: 1,
                has_more: false,
            });

            expect(container.querySelector('table')).not.toBeNull();
        });
    });

    describe('_renderTasteStrip', () => {
        beforeEach(() => {
            setupUserPanesDOM();
        });

        it('should render all three columns', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.75 },
                peak_decade: 1990,
                drift: [{ top_genre: 'Rock' }, { top_genre: 'Electronic' }],
                heatmap: [{ genre: 'Rock', decade: 1990, count: 10 }],
                blind_spots: [{ genre: 'Jazz', artist_overlap: 5 }],
            });

            expect(strip.querySelector('.taste-strip')).not.toBeNull();
            const cols = strip.querySelectorAll('.taste-col');
            expect(cols).toHaveLength(3);
        });

        it('should render obscurity score as a tier + percentage scale', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.42 },
                peak_decade: null,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            // 0.42 → "Eclectic" tier (0.25–0.5), shown with the percentage.
            expect(strip.textContent).toContain('Eclectic');
            expect(strip.textContent).toContain('42%');
            expect(strip.querySelector('.taste-obscurity-track')).not.toBeNull();
            const marker = strip.querySelector('.taste-obscurity-marker');
            expect(marker).not.toBeNull();
            expect(marker.style.left).toBe('42%');
        });

        it('should render dash for null obscurity', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: {},
                peak_decade: null,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            expect(strip.textContent).toContain('\u2014');
        });

        it('should render peak decade', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1970,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            expect(strip.textContent).toContain('1970s');
        });

        it('should render empty heatmap placeholder', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1990,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            expect(strip.querySelector('.taste-empty')).not.toBeNull();
        });

        it('should render heatmap grid when data provided', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1990,
                drift: [],
                heatmap: [
                    { genre: 'Rock', decade: 1990, count: 10 },
                    { genre: 'Rock', decade: 2000, count: 5 },
                ],
                blind_spots: [],
            });

            expect(strip.querySelector('.taste-heatmap-grid')).not.toBeNull();
        });

        it('should render blind spots', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1990,
                drift: [],
                heatmap: [],
                blind_spots: [
                    { genre: 'Jazz', artist_overlap: 5 },
                    { genre: 'Classical', artist_overlap: 3 },
                ],
            });

            const items = strip.querySelectorAll('.taste-blindspot-item');
            expect(items).toHaveLength(2);
            expect(items[0].querySelector('.taste-blindspot-name').textContent).toBe('Jazz');
            expect(items[0].querySelector('.taste-blindspot-count').textContent).toBe('5 artists');
        });

        it('should render no blind spots message', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1990,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            expect(strip.textContent).toContain('No blind spots found');
        });

        it('should render download button', () => {
            const strip = document.getElementById('tasteStrip');
            userPanes._renderTasteStrip({
                obscurity: { score: 0.5 },
                peak_decade: 1990,
                drift: [],
                heatmap: [],
                blind_spots: [],
            });

            expect(strip.querySelector('.taste-download-btn')).not.toBeNull();
        });

        it('should return early when strip element is missing', () => {
            document.getElementById('tasteStrip').remove();
            expect(() => userPanes._renderTasteStrip({})).not.toThrow();
        });
    });

    describe('_renderGaps', () => {
        it('should render summary header with entity info', () => {
            const container = document.createElement('div');
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: { total: 50, owned: 30, missing: 20 },
                results: [
                    { title: 'Pablo Honey', artist: 'Radiohead', year: 1993, genres: ['Rock'] },
                ],
                pagination: { total: 20, offset: 0, limit: 50, has_more: false },
            });

            expect(container.querySelector('.gap-summary')).not.toBeNull();
            expect(container.querySelector('.gap-entity-title').textContent).toContain('Radiohead');
        });

        it('should render stat cards', () => {
            const container = document.createElement('div');
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: { total: 50, owned: 30, missing: 20 },
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const cards = container.querySelectorAll('.stat-card');
            expect(cards).toHaveLength(3);
        });

        it('should render empty state when no results', () => {
            const container = document.createElement('div');
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: { total: 10, owned: 10, missing: 0 },
                results: [],
                pagination: { total: 0, offset: 0, limit: 50 },
            });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
        });

        it('should return early when container is null', () => {
            expect(() => userPanes._renderGaps(null, {})).not.toThrow();
        });

        it('should keep the filter bar (and the current medium selection) visible when the result set is empty', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            userPanes._gapMedia = ['vinyl'];
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: { total: 10, owned: 10, missing: 0 },
                results: [],
                pagination: { total: 0, offset: 0, limit: 50 },
            });

            expect(container.querySelector('.user-pane-empty')).not.toBeNull();
            const select = container.querySelector('.gap-media-select');
            expect(select).not.toBeNull();
            expect(select.querySelector('option[value="vinyl"]').selected).toBe(true);

            // The current medium selection can be cleared through this same,
            // still-live control.
            select.querySelector('option[value="vinyl"]').selected = false;
            select.dispatchEvent(new Event('change'));
            expect(userPanes._gapMedia).toEqual([]);
        });

        it('should render a media multi-select grouped by family', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: { total: 50, owned: 30, missing: 20 },
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const select = container.querySelector('.gap-media-select');
            expect(select).not.toBeNull();
            expect(select.multiple).toBe(true);

            const groups = select.querySelectorAll('optgroup');
            expect(groups).toHaveLength(2);
            expect(groups[0].label).toBe('Vinyl');
            expect(groups[1].label).toBe('Optical');

            // Family entry first, then its mediums.
            const vinylOptions = Array.from(groups[0].querySelectorAll('option'));
            expect(vinylOptions.map(o => o.value)).toEqual(['vinyl', 'vinyl_12', 'vinyl_7']);
            expect(vinylOptions[0].textContent).toBe('All Vinyl (120)');
            expect(vinylOptions[1].textContent).toBe('12" vinyl (80)');
        });

        it('should mark the already selected media ids as selected', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            userPanes._gapMedia = ['vinyl_7'];
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {},
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const selected = Array.from(container.querySelectorAll('option')).filter(o => o.selected);
            expect(selected.map(o => o.value)).toEqual(['vinyl_7']);
        });

        it('should reload with the selected media when the select changes', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            userPanes._gapOffset = 50;
            const reload = vi.spyOn(userPanes, 'loadGapAnalysis').mockResolvedValue(undefined);
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {},
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const select = container.querySelector('.gap-media-select');
            select.querySelector('option[value="vinyl"]').selected = true;
            select.querySelector('option[value="cd"]').selected = true;
            select.dispatchEvent(new Event('change'));

            expect(userPanes._gapMedia).toEqual(['vinyl', 'cd']);
            expect(userPanes._gapOffset).toBe(0);
            expect(reload).toHaveBeenCalled();
            reload.mockRestore();
        });

        it("should keep the hint out of the media select's accessible name, linking it via aria-describedby instead", () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {},
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const select = container.querySelector('.gap-media-select');
            const hint = container.querySelector('.gap-filter-hint');

            expect(select.getAttribute('aria-label')).toBe('Media');
            expect(select.getAttribute('aria-label')).not.toContain('Select none');
            expect(hint.id).toBeTruthy();
            expect(select.getAttribute('aria-describedby')).toBe(hint.id);
        });

        it('should render at least two select rows for a single-family collection', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = { families: [{ id: 'vinyl', count: 10 }], mediums: [] };
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {},
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const select = container.querySelector('.gap-media-select');
            expect(select.size).toBeGreaterThanOrEqual(2);
        });

        it('should omit the media filter when the collection has no media', () => {
            const container = document.createElement('div');
            userPanes._gapMediaTaxonomy = { families: [], mediums: [] };
            userPanes._renderGaps(container, {
                entity: { name: 'Radiohead', type: 'artist' },
                summary: {},
                results: [{ title: 'Pablo Honey', artist: 'Radiohead', year: 1993 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            expect(container.querySelector('.gap-media-select')).toBeNull();
            expect(container.querySelector('.gap-filters')).not.toBeNull();
        });

        it('should render label entity icon', () => {
            const container = document.createElement('div');
            userPanes._renderGaps(container, {
                entity: { name: 'Warp', type: 'label' },
                summary: { total: 100, owned: 50, missing: 50 },
                results: [{ title: 'Test', artist: 'Test', year: 2000 }],
                pagination: { total: 1, offset: 0, limit: 50 },
            });

            const icon = container.querySelector('.gap-entity-title .material-symbols-outlined');
            expect(icon.textContent).toBe('sell');
        });
    });

    describe('_buildGapTable', () => {
        it('should render a table with 7 columns', () => {
            const releases = [
                { title: 'Pablo Honey', artist: 'Radiohead', label: 'Parlophone', year: 1993, formats: ['CD'], genres: ['Rock'], on_wantlist: false },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);

            expect(wrap.querySelector('table')).not.toBeNull();
            const headers = wrap.querySelectorAll('th');
            expect(headers).toHaveLength(7);
            expect(headers[0].textContent).toBe('Title');
            expect(headers[4].textContent).toBe('Media');
            expect(headers[6].textContent).toBe('Status');
        });

        it('should render media badges grouped by family with medium label and qty', () => {
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            const releases = [
                {
                    title: 'Kid A',
                    artist: 'Radiohead',
                    year: 2000,
                    media: {
                        families: ['optical', 'vinyl'],
                        items: [
                            { family: 'vinyl', medium: 'vinyl_12', qty: 2 },
                            { family: 'optical', medium: 'cd', qty: 1 },
                        ],
                    },
                },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            const groups = wrap.querySelectorAll('.media-family-group');

            // Family order follows the block's sorted families list.
            expect(Array.from(groups).map(g => g.dataset.mediaFamily)).toEqual(['optical', 'vinyl']);
            expect(groups[0].textContent).toBe('Optical · CD');
            expect(groups[1].textContent).toBe('Vinyl · 12" vinyl ×2');
        });

        it('should group several mediums of one family together', () => {
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            const releases = [
                {
                    title: 'Box set',
                    artist: 'Radiohead',
                    year: 2010,
                    media: {
                        families: ['vinyl'],
                        items: [
                            { family: 'vinyl', medium: 'vinyl_12', qty: 3 },
                            { family: 'vinyl', medium: 'vinyl_7', qty: 1 },
                        ],
                    },
                },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            const groups = wrap.querySelectorAll('.media-family-group');
            expect(groups).toHaveLength(1);
            const badges = groups[0].querySelectorAll('.media-badge');
            expect(Array.from(badges).map(b => b.textContent)).toEqual([
                'Vinyl · 12" vinyl ×3',
                'Vinyl · 7" vinyl',
            ]);
        });

        it('should not render raw formats when a media block is present', () => {
            userPanes._gapMediaTaxonomy = MEDIA_TAXONOMY;
            const releases = [
                {
                    title: 'Kid A',
                    artist: 'Radiohead',
                    year: 2000,
                    formats: ['Vinyl, LP, Album'],
                    media: {
                        families: ['vinyl'],
                        items: [{ family: 'vinyl', medium: 'vinyl_12', qty: 1 }],
                    },
                },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            expect(wrap.textContent).not.toContain('Vinyl, LP, Album');
            expect(wrap.querySelector('.media-badge').textContent).toBe('Vinyl · 12" vinyl');
        });

        it('should humanize a medium id the taxonomy never labelled', () => {
            userPanes._gapMediaTaxonomy = { families: [], mediums: [] };
            const releases = [
                {
                    title: 'Odd one',
                    artist: 'Test',
                    year: 1980,
                    media: { families: ['tape'], items: [{ family: 'tape', medium: 'reel_to_reel', qty: 1 }] },
                },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            expect(wrap.querySelector('.media-badge').textContent).toBe('Tape · Reel to reel');
        });

        it('should render wantlist badge when on_wantlist is true', () => {
            const releases = [
                { title: 'Pablo Honey', artist: 'Radiohead', year: 1993, on_wantlist: true },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);

            expect(wrap.querySelector('.in-wantlist')).not.toBeNull();
            expect(wrap.textContent).toContain('Wanted');
        });

        it('should fall back to raw format badges when no media block is present', () => {
            const releases = [
                { title: 'Test', artist: 'Test', year: 2000, formats: ['Vinyl', 'CD'] },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            const badges = wrap.querySelectorAll('.genre-badge');
            expect(badges.length).toBeGreaterThanOrEqual(2);
            expect(wrap.querySelector('.media-family-group')).toBeNull();
            expect(wrap.textContent).toContain('Vinyl');
            expect(wrap.textContent).toContain('CD');
        });

        it('should fall back to raw formats when the media block has no items', () => {
            const releases = [
                { title: 'Test', artist: 'Test', year: 2000, formats: ['Cassette'], media: { families: [], items: [] } },
            ];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            expect(wrap.querySelector('.media-family-group')).toBeNull();
            expect(wrap.textContent).toContain('Cassette');
        });

        it('should show showing count', () => {
            const releases = [{ title: 'Test', artist: 'Test', year: 2000 }];

            const wrap = userPanes._buildGapTable(releases, 5, 0, vi.fn(), false);
            expect(wrap.querySelector('.title-count').textContent).toContain('1');
            expect(wrap.querySelector('.title-count').textContent).toContain('5');
        });

        it('should render pagination when total > pageSize', () => {
            const releases = Array.from({ length: 50 }, (_, i) => ({
                title: `Album ${i}`, artist: 'Test', year: 2000,
            }));

            const wrap = userPanes._buildGapTable(releases, 100, 0, vi.fn(), true);
            expect(wrap.querySelector('.pane-pagination')).not.toBeNull();
        });

        it('should not render pagination when total <= pageSize', () => {
            const releases = [{ title: 'Test', artist: 'Test', year: 2000 }];

            const wrap = userPanes._buildGapTable(releases, 1, 0, vi.fn(), false);
            expect(wrap.querySelector('.pane-pagination')).toBeNull();
        });
    });

    describe('recommendation outcome events', () => {
        /** A recommendation as the API now returns it: impression_id and gm_id on every item. */
        function recWithImpression(overrides = {}) {
            return {
                title: 'Dummy',
                artist: 'Portishead',
                year: 1994,
                score: 0.87,
                impression_id: 'imp-1',
                gm_id: 'gm-release-1',
                ...overrides,
            };
        }

        function renderOne(rec) {
            const container = document.createElement('div');
            document.body.appendChild(container);
            userPanes._renderRecommendations(container, { recommendations: [rec] });
            return container;
        }

        beforeEach(() => {
            window.exploreApp = {
                _setSearchType: vi.fn(),
                currentQuery: '',
                _switchPane: vi.fn(),
                _loadExplore: vi.fn(),
            };
            const searchInput = document.createElement('input');
            searchInput.id = 'searchInput';
            document.body.appendChild(searchInput);
        });

        it('keeps impression_id and gm_id on the rendered row', () => {
            const item = renderOne(recWithImpression()).querySelector('.recommendation-item');

            expect(item.dataset.impressionId).toBe('imp-1');
            expect(item.dataset.gmId).toBe('gm-release-1');
        });

        it('emits recommendation.opened on the click-through', () => {
            const container = renderOne(recWithImpression());

            container.querySelector('.release-list-title a').click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.opened', 'imp-1', 'gm-release-1',
            );
        });

        it('still navigates when the opened post rejects', () => {
            window.apiClient.postActivityEvent.mockRejectedValue(new TypeError('Failed to fetch'));
            const container = renderOne(recWithImpression());

            expect(() => container.querySelector('.release-list-title a').click()).not.toThrow();

            expect(window.exploreApp._loadExplore).toHaveBeenCalledWith('Portishead', 'artist');
        });

        it('still navigates when the client throws synchronously', () => {
            window.apiClient.postActivityEvent.mockImplementation(() => {
                throw new Error('client exploded');
            });
            const container = renderOne(recWithImpression());

            expect(() => container.querySelector('.release-list-title a').click()).not.toThrow();

            expect(window.exploreApp._loadExplore).toHaveBeenCalledWith('Portishead', 'artist');
        });

        it('emits recommendation.saved and shows the saved state', () => {
            const container = renderOne(recWithImpression());
            const save = container.querySelector('[data-outcome="save"]');

            save.click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.saved', 'imp-1', 'gm-release-1',
            );
            expect(save.getAttribute('aria-pressed')).toBe('true');
            expect(save.getAttribute('aria-label')).toBe('Saved Dummy by Portishead');
            expect(container.querySelector('.recommendation-item').classList
                .contains('recommendation-item--saved')).toBe(true);
        });

        it('records nothing on a repeat save — the vocabulary has no un-save term', () => {
            const container = renderOne(recWithImpression());
            const save = container.querySelector('[data-outcome="save"]');

            save.click();
            save.click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledTimes(1);
        });

        it('emits recommendation.dismissed and collapses the row away', () => {
            vi.useFakeTimers();
            const container = renderOne(recWithImpression());
            const item = container.querySelector('.recommendation-item');

            container.querySelector('[data-outcome="dismiss"]').click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.dismissed', 'imp-1', 'gm-release-1',
            );
            expect(item.classList.contains('rec-outcome-collapsing')).toBe(true);
            expect(item.getAttribute('aria-hidden')).toBe('true');

            vi.advanceTimersByTime(UserPanes.OUTCOME_COLLAPSE_MS);
            expect(container.querySelector('.recommendation-item')).toBeNull();
            vi.useRealTimers();
        });

        it('emits recommendation.hidden and collapses the row away', () => {
            vi.useFakeTimers();
            const container = renderOne(recWithImpression());
            const item = container.querySelector('.recommendation-item');

            container.querySelector('[data-outcome="hide"]').click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.hidden', 'imp-1', 'gm-release-1',
            );
            expect(item.classList.contains('rec-outcome-collapsing')).toBe(true);

            vi.advanceTimersByTime(UserPanes.OUTCOME_COLLAPSE_MS);
            expect(container.querySelector('.recommendation-item')).toBeNull();
            vi.useRealTimers();
        });

        it('collapses a dismissed row exactly once', () => {
            vi.useFakeTimers();
            const container = renderOne(recWithImpression());
            const dismiss = container.querySelector('[data-outcome="dismiss"]');

            dismiss.click();
            dismiss.click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(UserPanes.OUTCOME_COLLAPSE_MS);
            vi.useRealTimers();
        });

        it('sends null for item_id when the item carries no gm_id', () => {
            const container = renderOne(recWithImpression({ gm_id: undefined }));

            container.querySelector('[data-outcome="save"]').click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.saved', 'imp-1', null,
            );
        });

        it('renders no controls and emits nothing for an item with no impression_id', () => {
            const container = renderOne(recWithImpression({ impression_id: null }));

            expect(container.querySelector('.rec-outcome-actions')).toBeNull();
            container.querySelector('.release-list-title a').click();

            expect(window.apiClient.postActivityEvent).not.toHaveBeenCalled();
        });

        it('renders no controls and emits nothing for an anonymous session', () => {
            window.authManager.getToken.mockReturnValue(null);
            const container = renderOne(recWithImpression());

            expect(container.querySelector('.rec-outcome-actions')).toBeNull();
            container.querySelector('.release-list-title a').click();

            expect(window.apiClient.postActivityEvent).not.toHaveBeenCalled();
            expect(window.exploreApp._loadExplore).toHaveBeenCalledWith('Portishead', 'artist');
        });

        it('exposes the controls as focusable buttons with accessible names', () => {
            const container = renderOne(recWithImpression());
            const buttons = [...container.querySelectorAll('.rec-outcome-actions button')];

            expect(buttons.map(b => b.dataset.outcome)).toEqual(['save', 'dismiss', 'hide']);
            buttons.forEach(btn => {
                // A real button is reachable by Tab and activates on Enter and
                // Space without any key handling of our own.
                expect(btn.tagName).toBe('BUTTON');
                expect(btn.type).toBe('button');
                expect(btn.getAttribute('aria-label')).toBeTruthy();
                expect(btn.hasAttribute('tabindex')).toBe(false);
                expect(btn.querySelector('.rec-outcome-icon').getAttribute('aria-hidden')).toBe('true');
            });

            buttons[0].focus();
            expect(document.activeElement).toBe(buttons[0]);
        });

        it('activates a control from the keyboard via the button default action', () => {
            const container = renderOne(recWithImpression());
            const save = container.querySelector('[data-outcome="save"]');

            save.focus();
            // jsdom does not synthesise the click a browser fires for Enter or
            // Space on a focused button, so drive the default action directly.
            document.activeElement.click();

            expect(window.apiClient.postActivityEvent).toHaveBeenCalledWith(
                'test-token', 'recommendation.saved', 'imp-1', 'gm-release-1',
            );
        });
    });
});
