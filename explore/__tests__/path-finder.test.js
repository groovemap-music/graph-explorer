import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import vm from 'node:vm';
import { loadScript, loadScriptDirect } from './helpers.js';

/**
 * Set up DOM with all elements needed for initPathFinder.
 */
function setupPathFinderDOM() {
    document.body.textContent = '';
    document.documentElement.className = '';

    // Minimal timeline + app elements needed for script load
    const appIds = [
        'timelineScrubber', 'timelineSlider', 'timelineYearLabel', 'timelinePlayBtn',
        'timelinePlayIcon', 'timelineSpeedToggle', 'timelineSpeedLabel', 'timelineResetBtn',
        'timelineExploreControls', 'timelineCompareControls', 'timelineCompareBtn',
        'timelineExitCompareBtn', 'compareSliderA', 'compareSliderB',
        'compareYearALabel', 'compareYearBLabel', 'compareLegend', 'compareLegendClose',
        'compareSameYearHint',
        'searchInput', 'searchTypeBtn', 'autocompleteDropdown',
        'graphContainer', 'graphSvg', 'graphPlaceholder', 'graphLoading',
        'trendsChart', 'trendsPlaceholder', 'trendsLoading',
        'infoPanel', 'infoPanelBody', 'infoPanelTitle', 'closePanelBtn',
        'compareBtn', 'clearCompareBtn', 'compareBadge', 'compareInfo', 'compareHint',
        'shareBtn', 'shareToast', 'shareToastMsg',
        'authButtons', 'userDropdown', 'userEmailDisplay',
        'discogsStatusDisplay', 'connectDiscogsBtn', 'disconnectDiscogsBtn', 'syncBtn',
        'navSecondary', 'navCollection', 'navWantlist', 'navRecommendations', 'navGaps',
        'loginEmail', 'loginPassword', 'loginError', 'loginSubmitBtn',
        'registerEmail', 'registerPassword', 'registerError', 'registerSuccess', 'registerSubmitBtn',
        'logoutBtn', 'navLoginBtn', 'insightsGenreChips',
        'zoomInBtn', 'zoomOutBtn', 'zoomResetBtn', 'fullscreenBtn',
        'explorePane', 'trendsPane', 'searchPane', 'insightsPane',
        'collectionPane', 'wantlistPane', 'recommendationsPane', 'gapsPane',
        // Path finder elements
        'pathFromInput', 'pathToInput', 'pathFromTypeBtn', 'pathToTypeBtn',
        'pathFromDropdown', 'pathToDropdown', 'pathConnectBtn',
        'pathLoading', 'pathPlaceholder', 'pathResult', 'pathResultSummary',
        'pathChain', 'pathError', 'pathAmbiguous',
    ];

    const inputIds = new Set([
        'searchInput', 'loginEmail', 'loginPassword', 'registerEmail', 'registerPassword',
        'timelineSlider', 'compareSliderA', 'compareSliderB',
        'pathFromInput', 'pathToInput',
    ]);

    appIds.forEach(id => {
        const tag = inputIds.has(id) ? 'input' : 'div';
        const el = document.createElement(tag);
        el.id = id;
        if (['timelineSlider', 'compareSliderA', 'compareSliderB'].includes(id)) {
            el.type = 'range'; el.min = '1900'; el.max = '2025'; el.value = '2025';
        }
        if (['zoomInBtn', 'zoomOutBtn', 'zoomResetBtn', 'fullscreenBtn'].includes(id)) {
            const icon = document.createElement('span');
            icon.className = 'material-symbols-outlined';
            el.appendChild(icon);
        }
        if (['explorePane', 'trendsPane', 'searchPane', 'insightsPane',
             'collectionPane', 'wantlistPane', 'recommendationsPane', 'gapsPane'].includes(id)) {
            el.className = 'pane';
        }
        document.body.appendChild(el);
    });

    // Type selector links for path finder
    ['artist', 'label', 'genre'].forEach(type => {
        const fromLink = document.createElement('a');
        fromLink.dataset.pathFromType = type;
        document.body.appendChild(fromLink);
        const toLink = document.createElement('a');
        toLink.dataset.pathToType = type;
        document.body.appendChild(toLink);
    });
}

describe('initPathFinder', () => {
    beforeAll(() => {
        delete globalThis.window;
        globalThis.window = globalThis;

        setupPathFinderDOM();

        // D3 mock
        const sel = {
            attr: vi.fn().mockReturnThis(), style: vi.fn().mockReturnThis(),
            text: vi.fn().mockReturnThis(), call: vi.fn().mockReturnThis(),
            append: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
            selectAll: vi.fn().mockReturnThis(), on: vi.fn().mockReturnThis(),
            classed: vi.fn().mockReturnThis(), remove: vi.fn().mockReturnThis(),
            each: vi.fn().mockReturnThis(), data: vi.fn().mockReturnThis(),
            join: vi.fn().mockReturnThis(), transition: vi.fn().mockReturnThis(),
            duration: vi.fn().mockReturnThis(),
        };
        const zoom = { scaleExtent: vi.fn().mockReturnThis(), extent: vi.fn().mockReturnThis(), on: vi.fn().mockReturnThis(), transform: vi.fn(), scaleBy: vi.fn() };
        const sim = { force: vi.fn().mockReturnThis(), on: vi.fn().mockReturnThis(), stop: vi.fn(), alpha: vi.fn().mockReturnThis(), alphaTarget: vi.fn().mockReturnThis(), restart: vi.fn() };
        globalThis.d3 = {
            select: vi.fn().mockReturnValue(sel), zoom: vi.fn().mockReturnValue(zoom), zoomIdentity: {},
            forceSimulation: vi.fn().mockReturnValue(sim),
            forceLink: vi.fn().mockReturnValue({ id: vi.fn().mockReturnThis(), distance: vi.fn().mockReturnThis() }),
            forceManyBody: vi.fn().mockReturnValue({ strength: vi.fn().mockReturnThis() }),
            forceCenter: vi.fn(), forceCollide: vi.fn().mockReturnValue({ radius: vi.fn().mockReturnThis() }),
            drag: vi.fn().mockReturnValue({ on: vi.fn().mockReturnThis() }),
        };
        globalThis.Plotly = { newPlot: vi.fn(), purge: vi.fn(), addTraces: vi.fn(), deleteTraces: vi.fn() };
        globalThis.Alpine = { store: vi.fn().mockReturnValue({ authOpen: false, discogsOpen: false }) };

        window.apiClient = {
            autocomplete: vi.fn().mockResolvedValue([]),
            explore: vi.fn().mockResolvedValue(null),
            expand: vi.fn().mockResolvedValue({ children: [], total: 0, limit: 30, has_more: false }),
            getNodeDetails: vi.fn().mockResolvedValue(null),
            getTrends: vi.fn().mockResolvedValue(null),
            login: vi.fn().mockResolvedValue(null), register: vi.fn().mockResolvedValue(false),
            logout: vi.fn().mockResolvedValue(null), getMe: vi.fn().mockResolvedValue(null),
            getDiscogsStatus: vi.fn().mockResolvedValue(null),
            saveSnapshot: vi.fn().mockResolvedValue(null), restoreSnapshot: vi.fn().mockResolvedValue(null),
            findPath: vi.fn().mockResolvedValue(null),
            getUserStatus: vi.fn().mockResolvedValue(null),
            getYearRange: vi.fn().mockResolvedValue({ min_year: 1950, max_year: 2023 }),
            getGenreEmergence: vi.fn().mockResolvedValue({ genres: [], styles: [] }),
            checkNlqStatus: vi.fn().mockResolvedValue({ enabled: false }),
        };
        window.authManager = {
            init: vi.fn().mockResolvedValue(false), isLoggedIn: vi.fn().mockReturnValue(false),
            getToken: vi.fn().mockReturnValue(null), getUser: vi.fn().mockReturnValue(null),
            getDiscogsStatus: vi.fn().mockReturnValue(null), setToken: vi.fn(), setUser: vi.fn(),
            setDiscogsStatus: vi.fn(), clear: vi.fn(), notify: vi.fn(), onChange: vi.fn(),
        };
        window.insightsPanel = { load: vi.fn().mockResolvedValue(null), startPolling: vi.fn(), stopPolling: vi.fn() };
        window.searchPane = { focus: vi.fn() };
        window.UserPanes = class {
            loadCollection = vi.fn(); loadWantlist = vi.fn(); loadRecommendations = vi.fn();
            loadCollectionStats = vi.fn(); loadTasteFingerprint = vi.fn();
            startDiscogsOAuth = vi.fn(); disconnectDiscogs = vi.fn(); submitDiscogsVerifier = vi.fn();
            triggerSync = vi.fn(); clearTasteCache = vi.fn(); loadGapAnalysis = vi.fn();
        };

        // Load all scripts in dependency order — this will initialize initPathFinder
        loadScriptDirect('autocomplete.js');
        loadScriptDirect('graph-state.js');
        loadScriptDirect('graph-labels.js');
        loadScriptDirect('graph-layout.js');
        loadScriptDirect('graph.js');
        loadScript('chart-theme.js');
        loadScriptDirect('trends.js');
        loadScriptDirect('user-panes.js');
        loadScriptDirect('app.js');
    });

    beforeEach(() => {
        window.apiClient.findPath.mockReset().mockResolvedValue(null);
        window.apiClient.autocomplete.mockReset().mockResolvedValue([]);
        document.getElementById('pathFromInput').value = '';
        document.getElementById('pathToInput').value = '';
        document.getElementById('pathError').textContent = '';
        document.getElementById('pathError').classList.add('hidden');
        document.getElementById('pathResult').classList.add('hidden');
        document.getElementById('pathResultSummary').textContent = '';
        document.getElementById('pathChain').textContent = '';
        document.getElementById('pathPlaceholder').classList.remove('hidden');
        document.getElementById('pathLoading').classList.add('hidden');
        document.getElementById('pathConnectBtn').disabled = false;
    });

    it('should show error when inputs are empty', async () => {
        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        const errorEl = document.getElementById('pathError');
        expect(errorEl.textContent).toContain('Please enter both');
        expect(errorEl.classList.contains('hidden')).toBe(false);
    });

    it('should call findPath and show error on null response', async () => {
        document.getElementById('pathFromInput').value = 'Radiohead';
        document.getElementById('pathToInput').value = 'Björk';

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathError').textContent).toContain('error occurred');
    });

    it('should show notFound error', async () => {
        document.getElementById('pathFromInput').value = 'Unknown';
        document.getElementById('pathToInput').value = 'Nobody';
        window.apiClient.findPath.mockResolvedValue({ notFound: true, error: 'Entity not found' });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathError').textContent).toContain('Entity not found');
    });

    it('should show notFound with default message when error is missing', async () => {
        document.getElementById('pathFromInput').value = 'X';
        document.getElementById('pathToInput').value = 'Y';
        window.apiClient.findPath.mockResolvedValue({ notFound: true });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathError').textContent).toContain('not found');
    });

    it('should show no path found message', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';
        window.apiClient.findPath.mockResolvedValue({ found: false });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathResultSummary').textContent).toContain('No path found');
        expect(document.getElementById('pathResult').classList.contains('hidden')).toBe(false);
    });

    it('should render path with nodes and edges', async () => {
        document.getElementById('pathFromInput').value = 'Radiohead';
        document.getElementById('pathToInput').value = 'Björk';
        window.apiClient.findPath.mockResolvedValue({
            found: true, length: 2,
            path: [
                { name: 'Radiohead', type: 'artist' },
                { name: 'OK Computer', type: 'release', rel: 'RELEASED' },
                { name: 'Björk', type: 'artist', rel: 'COLLABORATED_WITH' },
            ],
        });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathResultSummary').textContent).toContain('2 hops');
        const chainEl = document.getElementById('pathChain');
        expect(chainEl.querySelectorAll('.path-node')).toHaveLength(3);
        expect(chainEl.querySelectorAll('.path-edge')).toHaveLength(2);
    });

    it('should use singular "hop" for length 1', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';
        window.apiClient.findPath.mockResolvedValue({
            found: true, length: 1,
            path: [{ name: 'A', type: 'artist' }, { name: 'B', type: 'artist', rel: 'MEMBER_OF' }],
        });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        const text = document.getElementById('pathResultSummary').textContent;
        expect(text).toContain('1 hop');
        expect(text).not.toContain('hops');
    });

    it('should change from type on selector click', () => {
        document.querySelector('[data-path-from-type="label"]').click();
        expect(document.getElementById('pathFromTypeBtn').textContent).toBe('Label');
    });

    it('should change to type on selector click', () => {
        document.querySelector('[data-path-to-type="genre"]').click();
        expect(document.getElementById('pathToTypeBtn').textContent).toBe('Genre');
    });

    it('should trigger handleConnect on Enter', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';

        document.getElementById('pathFromInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await new Promise(r => setTimeout(r, 10));

        expect(window.apiClient.findPath).toHaveBeenCalled();
    });

    it('should re-enable connect button after request', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        expect(document.getElementById('pathConnectBtn').disabled).toBe(false);
    });

    it('should wire autocomplete and show dropdown', async () => {
        vi.useFakeTimers();
        const fromInput = document.getElementById('pathFromInput');
        fromInput.value = 'Rad';
        window.apiClient.autocomplete.mockResolvedValue([{ name: 'Radiohead' }]);

        fromInput.focus();
        fromInput.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(250);
        await vi.runAllTimersAsync();

        const dropdown = document.getElementById('pathFromDropdown');
        expect(dropdown.classList.contains('show')).toBe(true);
        expect(dropdown.querySelector('.autocomplete-item').textContent).toBe('Radiohead');
        vi.useRealTimers();
    });

    it('should not show dropdown for short queries', () => {
        vi.useFakeTimers();
        document.getElementById('pathFromInput').value = 'Ra';
        document.getElementById('pathFromInput').focus();
        document.getElementById('pathFromInput').dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(250);

        expect(document.getElementById('pathFromDropdown').classList.contains('show')).toBe(false);
        vi.useRealTimers();
    });

    it('should close dropdown on blur', () => {
        vi.useFakeTimers();
        const dropdown = document.getElementById('pathFromDropdown');
        dropdown.classList.add('show');

        document.getElementById('pathFromInput').dispatchEvent(new Event('blur'));
        vi.advanceTimersByTime(200);

        expect(dropdown.classList.contains('show')).toBe(false);
        vi.useRealTimers();
    });

    it('should select autocomplete item on mousedown', async () => {
        vi.useFakeTimers();
        const fromInput = document.getElementById('pathFromInput');
        fromInput.value = 'Rad';
        window.apiClient.autocomplete.mockResolvedValue([{ name: 'Radiohead' }]);

        fromInput.focus();
        fromInput.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(250);
        await vi.runAllTimersAsync();

        const item = document.getElementById('pathFromDropdown').querySelector('.autocomplete-item');
        item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

        expect(fromInput.value).toBe('Radiohead');
        expect(document.getElementById('pathFromDropdown').classList.contains('show')).toBe(false);
        vi.useRealTimers();
    });

    it('should not show autocomplete when results are empty', async () => {
        vi.useFakeTimers();
        const fromInput = document.getElementById('pathFromInput');
        fromInput.value = 'Zzz';
        window.apiClient.autocomplete.mockResolvedValue([]);

        fromInput.focus();
        fromInput.dispatchEvent(new Event('input'));
        vi.advanceTimersByTime(250);
        await vi.runAllTimersAsync();

        const dropdown = document.getElementById('pathFromDropdown');
        expect(dropdown.classList.contains('show')).toBe(false);
        vi.useRealTimers();
    });

    it('should render node cards with type and name', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';
        window.apiClient.findPath.mockResolvedValue({
            found: true, length: 1,
            path: [
                { name: 'Radiohead', type: 'artist' },
                { name: 'OK Computer', type: 'release', rel: 'RELEASED' },
            ],
        });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        const nodes = document.getElementById('pathChain').querySelectorAll('.path-node');
        expect(nodes[0].querySelector('.path-node-type').textContent).toBe('artist');
        expect(nodes[0].querySelector('.path-node-name').textContent).toBe('Radiohead');
        expect(nodes[1].querySelector('.path-node-type').textContent).toBe('release');
    });

    it('should render edge labels', async () => {
        document.getElementById('pathFromInput').value = 'A';
        document.getElementById('pathToInput').value = 'B';
        window.apiClient.findPath.mockResolvedValue({
            found: true, length: 1,
            path: [
                { name: 'A', type: 'artist' },
                { name: 'B', type: 'release', rel: 'RELEASED_ON' },
            ],
        });

        document.getElementById('pathConnectBtn').click();
        await new Promise(r => setTimeout(r, 10));

        const edges = document.getElementById('pathChain').querySelectorAll('.path-edge');
        expect(edges[0].querySelector('.path-edge-label').textContent).toBe('RELEASED_ON');
    });

    describe('shared label names', () => {
        const sharedCandidates = [{ id: '808-a', name: '808' }, { id: '808-b', name: '808' }];
        const foundPath = {
            found: true, length: 1,
            path: [{ name: '808', type: 'label' }, { name: 'Radiohead', type: 'artist', rel: 'RELEASED' }],
        };

        function chooseType(linkSelector) {
            document.querySelector(linkSelector).click();
        }

        beforeEach(() => {
            document.getElementById('pathAmbiguous').replaceChildren();
            document.getElementById('pathAmbiguous').classList.add('hidden');
            // Earlier tests leave the type selectors where they put them; start both ends at artist.
            chooseType('[data-path-from-type="artist"]');
            chooseType('[data-path-to-type="artist"]');
        });

        it('sends the label id picked from autocomplete, with the name, for a label end', async () => {
            vi.useFakeTimers();
            chooseType('[data-path-from-type="label"]');
            const fromInput = document.getElementById('pathFromInput');
            fromInput.value = '808';
            window.apiClient.autocomplete.mockResolvedValue([{ name: '808', id: '808-b' }]);
            fromInput.focus();
            fromInput.dispatchEvent(new Event('input'));
            vi.advanceTimersByTime(250);
            await vi.runAllTimersAsync();
            document.querySelector('#pathFromDropdown .autocomplete-item')
                .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            vi.useRealTimers();

            document.getElementById('pathToInput').value = 'Radiohead';
            window.apiClient.findPath.mockResolvedValue(foundPath);
            document.getElementById('pathConnectBtn').click();
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.findPath).toHaveBeenCalledWith('808', 'label', 'Radiohead', 'artist', 10, { fromId: '808-b', toId: null });
        });

        it('drops the picked id once the visitor types again', async () => {
            vi.useFakeTimers();
            chooseType('[data-path-from-type="label"]');
            const fromInput = document.getElementById('pathFromInput');
            fromInput.value = '808';
            window.apiClient.autocomplete.mockResolvedValue([{ name: '808', id: '808-b' }]);
            fromInput.focus();
            fromInput.dispatchEvent(new Event('input'));
            vi.advanceTimersByTime(250);
            await vi.runAllTimersAsync();
            document.querySelector('#pathFromDropdown .autocomplete-item')
                .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            fromInput.value = '808 x';
            fromInput.focus();
            fromInput.dispatchEvent(new Event('input'));
            vi.useRealTimers();

            document.getElementById('pathToInput').value = 'Radiohead';
            window.apiClient.findPath.mockResolvedValue(foundPath);
            document.getElementById('pathConnectBtn').click();
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.findPath.mock.calls.at(-1)[5]).toEqual({ fromId: null, toId: null });
        });

        it('a 409 shows the picker for the ambiguous label, and picking one retries by its id', async () => {
            chooseType('[data-path-from-type="label"]');
            document.getElementById('pathFromInput').value = '808';
            document.getElementById('pathToInput').value = 'Radiohead';
            window.apiClient.findPath
                .mockResolvedValueOnce({ ambiguous: true, error: "Label name '808' is ambiguous", candidates: sharedCandidates })
                .mockResolvedValueOnce(foundPath);

            document.getElementById('pathConnectBtn').click();
            await new Promise(r => setTimeout(r, 10));

            const picker = document.getElementById('pathAmbiguous');
            expect(picker.classList.contains('hidden')).toBe(false);
            expect(picker.querySelectorAll('button')).toHaveLength(2);
            expect(document.getElementById('pathError').classList.contains('hidden')).toBe(true);

            picker.querySelector('button')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.findPath).toHaveBeenLastCalledWith('808', 'label', 'Radiohead', 'artist', 10, { fromId: '808-a', toId: null });
            expect(picker.classList.contains('hidden')).toBe(true);
            expect(document.getElementById('pathResultSummary').textContent).toContain('1 hop');
        });

        it('a 409 on the to end lists that end and retries with its id', async () => {
            chooseType('[data-path-to-type="label"]');
            document.getElementById('pathFromInput').value = 'Radiohead';
            document.getElementById('pathToInput').value = '808';
            window.apiClient.findPath
                .mockResolvedValueOnce({ ambiguous: true, error: "Label name '808' is ambiguous", candidates: sharedCandidates })
                .mockResolvedValueOnce(foundPath);

            document.getElementById('pathConnectBtn').click();
            await new Promise(r => setTimeout(r, 10));

            const picker = document.getElementById('pathAmbiguous');
            expect(picker.textContent).toContain('"808"');
            picker.querySelectorAll('button')[1]
                .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.findPath).toHaveBeenLastCalledWith('Radiohead', 'artist', '808', 'label', 10, { fromId: null, toId: '808-b' });
        });
    });

    describe('window.pathFinder.find (the Ask pill\'s find_path, gm-graph-explorer-nufl)', () => {
        it('fills both ends and runs the same search Connect does', async () => {
            window.apiClient.findPath.mockResolvedValue({ found: true, length: 1, path: [
                { name: 'Warp', type: 'label' }, { name: 'Aphex Twin', type: 'artist', rel: 'RELEASED' },
            ] });
            await window.pathFinder.find({ from: 'Warp', to: 'Aphex Twin', fromType: 'label', toType: 'artist' });

            expect(document.getElementById('pathFromInput').value).toBe('Warp');
            expect(document.getElementById('pathToInput').value).toBe('Aphex Twin');
            expect(document.getElementById('pathFromTypeBtn').textContent).toBe('Label');
            expect(window.apiClient.findPath).toHaveBeenCalledWith('Warp', 'label', 'Aphex Twin', 'artist', 10, { fromId: null, toId: null });
            expect(document.getElementById('pathResult').classList.contains('hidden')).toBe(false);
        });

        it('says what the search came to: found, or none, or an error', async () => {
            const ask = () => window.pathFinder.find({ from: 'Warp', to: 'Nobody', fromType: 'label', toType: 'artist' });
            window.apiClient.findPath.mockResolvedValue({ found: false });
            expect(await ask()).toBe('none');
            window.apiClient.findPath.mockResolvedValue(null);
            expect(await ask()).toBe('error');
            window.apiClient.findPath.mockResolvedValue({ notFound: true });
            expect(await ask()).toBe('notFound');
            window.apiClient.findPath.mockResolvedValue({ found: true, length: 1, path: [
                { name: 'Warp', type: 'label' }, { name: 'Aphex Twin', type: 'artist', rel: 'RELEASED' },
            ] });
            expect(await ask()).toBe('found');
        });

        it('refuses a release end before searching', () => {
            expect(() => window.pathFinder.find({ from: 'Autobahn', to: 'Kraftwerk', fromType: 'release', toType: 'artist' }))
                .toThrow(/not a release/);
            expect(window.apiClient.findPath).not.toHaveBeenCalled();
        });
    });

    describe('TimelineScrubber.setYear (the Ask pill\'s filter_graph by year, gm-graph-explorer-nufl)', () => {
        let timeline;

        beforeEach(async () => {
            // app.js declares the class at the top level of a classic script, so it is a global binding.
            const TimelineScrubber = vm.runInThisContext('TimelineScrubber');
            timeline = new TimelineScrubber();
            await timeline.init();
            timeline.onYearChange = vi.fn();
        });

        it('shows the graph up to that year, as moving the slider there does', () => {
            expect(timeline.setYear(1977)).toBe(1977);
            expect(timeline.currentYear).toBe(1977);
            expect(document.getElementById('timelineSlider').value).toBe('1977');
            expect(document.getElementById('timelineYearLabel').textContent).toBe('1977');
            expect(document.getElementById('timelineScrubber').classList.contains('hidden')).toBe(false);
            expect(timeline.onYearChange).toHaveBeenCalledWith(1977);
        });

        it('holds a year outside the catalog to its nearest end', () => {
            expect(timeline.setYear(1800)).toBe(1950);
            expect(timeline.onYearChange).toHaveBeenCalledWith(1950);
        });

        it('null shows every year again, as Reset does', () => {
            timeline.setYear(1977);
            expect(timeline.setYear(null)).toBeNull();
            expect(timeline.currentYear).toBeNull();
            expect(document.getElementById('timelineYearLabel').textContent).toBe('All');
            expect(timeline.onYearChange).toHaveBeenLastCalledWith(null);
        });
    });
});
