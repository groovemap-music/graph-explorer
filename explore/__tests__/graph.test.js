import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadScriptDirect } from './helpers.js';

/**
 * Build a deeply chainable D3 mock that lets GraphVisualization run without real SVG.
 * Every method returns `this` or a new chainable selection to prevent null errors.
 */
function createD3Mock() {
    function makeChainSel() {
        const sel = {};
        const chainMethods = [
            'attr', 'style', 'text', 'call', 'on', 'classed', 'remove',
            'each', 'data', 'join', 'transition', 'duration', 'filter',
        ];
        chainMethods.forEach(m => {
            sel[m] = vi.fn().mockReturnValue(sel);
        });
        sel.append = vi.fn().mockImplementation(() => makeChainSel());
        sel.select = vi.fn().mockImplementation(() => makeChainSel());
        sel.selectAll = vi.fn().mockImplementation(() => makeChainSel());
        return sel;
    }

    const zoomMock = {
        scaleExtent: vi.fn().mockReturnThis(),
        extent: vi.fn().mockReturnThis(),
        on: vi.fn().mockReturnThis(),
        transform: vi.fn(),
        scaleBy: vi.fn(),
    };

    const simulationMock = {
        force: vi.fn().mockReturnThis(),
        on: vi.fn().mockReturnThis(),
        stop: vi.fn(),
        alpha: vi.fn().mockReturnThis(),
        alphaTarget: vi.fn().mockReturnThis(),
        restart: vi.fn(),
    };

    return {
        select: vi.fn().mockImplementation(() => makeChainSel()),
        zoom: vi.fn().mockReturnValue(zoomMock),
        zoomIdentity: {},
        forceSimulation: vi.fn().mockReturnValue(simulationMock),
        forceLink: vi.fn().mockReturnValue({ id: vi.fn().mockReturnThis(), distance: vi.fn().mockReturnThis() }),
        forceManyBody: vi.fn().mockReturnValue({ strength: vi.fn().mockReturnThis() }),
        forceCenter: vi.fn(),
        forceCollide: vi.fn().mockReturnValue({ radius: vi.fn().mockReturnThis() }),
        drag: vi.fn().mockReturnValue({ on: vi.fn().mockReturnThis() }),
        _simulationMock: simulationMock,
        _zoomMock: zoomMock,
    };
}

/**
 * Set up the DOM elements required by graph.js.
 */
function setupGraphDOM() {
    document.body.textContent = '';

    const container = document.createElement('div');
    container.id = 'graphContainer';
    container.style.width = '800px';
    container.style.height = '600px';
    document.body.appendChild(container);

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'graphSvg';
    document.body.appendChild(svg);

    const placeholder = document.createElement('div');
    placeholder.id = 'graphPlaceholder';
    const placeholderIcon = document.createElement('span');
    placeholderIcon.id = 'graphPlaceholderIcon';
    placeholderIcon.textContent = 'hub';
    const placeholderText = document.createElement('p');
    placeholderText.id = 'graphPlaceholderText';
    placeholderText.textContent = 'Search for an artist, genre, label, or style to start exploring';
    const examples = document.createElement('div');
    examples.id = 'graphExamples';
    placeholder.append(placeholderIcon, placeholderText, examples);
    document.body.appendChild(placeholder);

    // As index.html ships it: hidden until a graph is drawn.
    const legend = document.createElement('div');
    legend.id = 'graphLegend';
    legend.className = 'graph-legend hidden';
    document.body.appendChild(legend);

    // Control buttons
    ['zoomInBtn', 'zoomOutBtn', 'zoomResetBtn', 'fullscreenBtn'].forEach(id => {
        const btn = document.createElement('button');
        btn.id = id;
        const icon = document.createElement('span');
        icon.className = 'material-symbols-outlined';
        btn.appendChild(icon);
        document.body.appendChild(btn);
    });

    // Toast
    const toast = document.createElement('div');
    toast.id = 'shareToast';
    document.body.appendChild(toast);
    const msg = document.createElement('div');
    msg.id = 'shareToastMsg';
    document.body.appendChild(msg);
}

describe('GraphVisualization', () => {
    let graph;
    let d3Mock;

    beforeAll(() => {
        delete globalThis.window;
        globalThis.window = globalThis;
        d3Mock = createD3Mock();
        globalThis.d3 = d3Mock;
        setupGraphDOM();
        window.apiClient = {
            expand: vi.fn().mockResolvedValue({ children: [], total: 0, limit: 30, has_more: false, offset: 0 }),
        };
        loadScriptDirect('graph-state.js');
        loadScriptDirect('graph-labels.js');
        loadScriptDirect('graph-layout.js');
        loadScriptDirect('graph.js');
    });

    beforeEach(() => {
        setupGraphDOM();
        d3Mock = createD3Mock();
        globalThis.d3 = d3Mock;

        window.apiClient = {
            expand: vi.fn().mockResolvedValue({ children: [], total: 0, limit: 30, has_more: false, offset: 0 }),
        };

        graph = new GraphVisualization('graphContainer');
    });

    describe('constructor', () => {
        it('should initialize with empty nodes and links', () => {
            expect(graph.nodes).toEqual([]);
            expect(graph.links).toEqual([]);
        });

        it('should initialize expandedCategories as empty Set', () => {
            expect(graph.expandedCategories.size).toBe(0);
        });

        it('should initialize _categoryMeta as empty Map', () => {
            expect(graph._categoryMeta.size).toBe(0);
        });

        it('should set centerName and centerType to null', () => {
            expect(graph.centerName).toBeNull();
            expect(graph.centerType).toBeNull();
        });

        it('should set beforeYear to null', () => {
            expect(graph.beforeYear).toBeNull();
        });

        it('should initialize compareMode to false', () => {
            expect(graph.compareMode).toBe(false);
        });
    });

    describe('_getNodeRadius', () => {
        it('should return 28 for center nodes', () => {
            expect(graph._getNodeRadius({ isCenter: true })).toBe(28);
        });

        it('should return 22 for category nodes', () => {
            expect(graph._getNodeRadius({ isCenter: false, isCategory: true })).toBe(22);
        });

        it('should return 11 for load-more nodes', () => {
            expect(graph._getNodeRadius({ isCenter: false, isCategory: false, isLoadMore: true })).toBe(11);
        });

        it('should return 14 for regular nodes', () => {
            expect(graph._getNodeRadius({ isCenter: false, isCategory: false, isLoadMore: false })).toBe(14);
        });
    });

    describe('setExploreData', () => {
        const exploreData = {
            center: { id: 'radiohead', name: 'Radiohead', type: 'artist' },
            categories: [
                { id: 'cat-releases', name: 'Releases', category: 'releases', count: 0 },
            ],
        };

        it('should set centerName and centerType', () => {
            graph.setExploreData(exploreData);
            expect(graph.centerName).toBe('Radiohead');
            expect(graph.centerType).toBe('artist');
        });

        it('should add center node', () => {
            graph.setExploreData(exploreData);
            const centerNode = graph.nodes.find(n => n.isCenter);
            expect(centerNode).toBeDefined();
            expect(centerNode.name).toBe('Radiohead');
            expect(centerNode.type).toBe('artist');
        });

        it('should add category nodes', () => {
            graph.setExploreData(exploreData);
            const catNode = graph.nodes.find(n => n.isCategory);
            expect(catNode).toBeDefined();
            expect(catNode.displayName).toBe('Releases');
        });

        it('should add links from center to categories', () => {
            graph.setExploreData(exploreData);
            expect(graph.links.length).toBeGreaterThan(0);
        });

        it('should reset node/link state on re-call', () => {
            graph.setExploreData(exploreData);
            const firstNodeCount = graph.nodes.length;

            graph.setExploreData(exploreData);
            // Should not accumulate from two calls
            expect(graph.nodes.length).toBe(firstNodeCount);
        });

        it('should expand categories with count > 0', async () => {
            const dataWithCount = {
                center: { id: 'radiohead', name: 'Radiohead', type: 'artist' },
                categories: [
                    { id: 'cat-releases', name: 'Releases', category: 'releases', count: 5 },
                ],
            };

            graph.setExploreData(dataWithCount);
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.expand).toHaveBeenCalledWith('Radiohead', 'artist', 'releases', 30, 0, null, 'radiohead');
        });

        it('should reset a stale beforeYear from a prior timeline scrub (regression migration-regression-cu2.38)', async () => {
            graph.beforeYear = 1980;

            const dataWithCount = {
                center: { id: 'radiohead', name: 'Radiohead', type: 'artist' },
                categories: [
                    { id: 'cat-releases', name: 'Releases', category: 'releases', count: 5 },
                ],
            };
            graph.setExploreData(dataWithCount);

            expect(graph.beforeYear).toBeNull();

            await new Promise(r => setTimeout(r, 10));
            // The new entity's category expansion must not silently inherit
            // the previous session's year filter.
            expect(window.apiClient.expand).toHaveBeenCalledWith('Radiohead', 'artist', 'releases', 30, 0, null, 'radiohead');
        });

        it('should discard a stale category expansion from a superseded search (migration-regression-5fg0)', async () => {
            // Search #1 (Rock) starts expanding cat-releases; before that
            // network call resolves, the user starts search #2 (Prince),
            // which does NOT have a cat-releases category with the same id
            // reused across entities in real usage. Simulate the stale
            // response finally resolving after search #2 has already begun.
            let resolveRockExpand;
            const rockExpandPromise = new Promise((resolve) => { resolveRockExpand = resolve; });
            window.apiClient.expand.mockReturnValueOnce(rockExpandPromise);

            const rockData = {
                center: { id: 'rock', name: 'Rock', type: 'genre' },
                categories: [
                    { id: 'cat-releases', name: 'Releases', category: 'releases', count: 5 },
                ],
            };
            graph.setExploreData(rockData);
            // Let the microtask queue turn so _expandCategory starts and awaits.
            await Promise.resolve();

            // User moves on before Rock's expand resolves.
            const princeData = {
                center: { id: 'prince', name: 'Prince', type: 'artist' },
                categories: [
                    { id: 'cat-labels', name: 'Labels', category: 'labels', count: 3 },
                ],
            };
            window.apiClient.expand.mockResolvedValueOnce({
                children: [{ id: 'wb', name: 'Warner Bros', type: 'label' }],
                total: 1, limit: 30, has_more: false, offset: 0,
            });
            graph.setExploreData(princeData);
            expect(graph.centerName).toBe('Prince');

            const pendingBeforeStaleResolve = graph._pendingExpands;

            // Rock's stale expand finally resolves.
            resolveRockExpand({
                children: [{ id: '1', name: 'Rock Album', type: 'release' }],
                total: 1, limit: 30, has_more: false, offset: 0,
            });
            await new Promise(r => setTimeout(r, 10));

            // The stale response must not have pushed a Rock release node
            // under Prince's graph, nor mutated Prince's pending-expand
            // counter or centerName.
            expect(graph.nodes.find(n => n.id === 'child-release-1')).toBeUndefined();
            expect(graph.centerName).toBe('Prince');
            expect(graph._pendingExpands).toBeLessThanOrEqual(pendingBeforeStaleResolve);
        });
    });

    describe('_addLoadMoreNode', () => {
        it('should add a load-more node', () => {
            graph._addLoadMoreNode('cat-releases', 25);

            const loadMoreNode = graph.nodes.find(n => n.isLoadMore);
            expect(loadMoreNode).toBeDefined();
            expect(loadMoreNode.name).toBe('Load 25 more…');
            expect(loadMoreNode.categoryId).toBe('cat-releases');
        });

        it('should replace existing load-more node for same category', () => {
            graph._addLoadMoreNode('cat-releases', 25);
            graph._addLoadMoreNode('cat-releases', 10);

            const loadMoreNodes = graph.nodes.filter(n => n.isLoadMore && n.categoryId === 'cat-releases');
            expect(loadMoreNodes).toHaveLength(1);
            expect(loadMoreNodes[0].name).toBe('Load 10 more…');
        });
    });

    describe('clear', () => {
        it('should reset nodes and links', () => {
            graph.nodes = [{ id: 'test' }];
            graph.links = [{ source: 'test', target: 'other' }];

            graph.clear();

            expect(graph.nodes).toEqual([]);
            expect(graph.links).toEqual([]);
        });

        it('should show placeholder', () => {
            const placeholder = document.getElementById('graphPlaceholder');
            placeholder.classList.add('hidden');

            graph.clear();

            expect(placeholder.classList.contains('hidden')).toBe(false);
        });

        it('hides the legend: an empty graph has no nodes for it to key', () => {
            const legend = document.getElementById('graphLegend');
            legend.classList.remove('hidden');

            graph.clear();

            expect(legend.classList.contains('hidden')).toBe(true);
        });

        it('offers the examples with the invitation, and not under a message', () => {
            const examples = document.getElementById('graphExamples');

            graph.showMessage('No artist named "Radiohed".', 'search_off');
            expect(examples.classList.contains('hidden')).toBe(true);
            expect(document.getElementById('graphLegend').classList.contains('hidden')).toBe(true);

            graph.clear();
            expect(examples.classList.contains('hidden')).toBe(false);
        });

        it('puts the invitation back after a message', () => {
            graph.showMessage('No artist named "Radiohed".', 'search_off');

            graph.clear();

            const placeholder = document.getElementById('graphPlaceholder');
            expect(document.getElementById('graphPlaceholderText').textContent)
                .toBe('Search for an artist, genre, label, or style to start exploring');
            expect(document.getElementById('graphPlaceholderIcon').textContent).toBe('hub');
            expect(placeholder.classList.contains('graph-placeholder-message')).toBe(false);
        });

        it('should clear expandedCategories', () => {
            graph.expandedCategories.add('test');

            graph.clear();

            expect(graph.expandedCategories.size).toBe(0);
        });

        it('should stop simulation if running', () => {
            const stopSpy = vi.fn();
            graph.simulation = { stop: stopSpy };

            graph.clear();

            expect(stopSpy).toHaveBeenCalled();
            expect(graph.simulation).toBeNull();
        });
    });

    describe('restoreSnapshot', () => {
        it('should set center name and type from snapshot', () => {
            const nodes = [
                { id: 'Radiohead', type: 'artist' },
                { id: 'node1', type: 'release' },
            ];
            const center = { id: 'Radiohead', type: 'artist' };

            graph.restoreSnapshot(nodes, center);

            expect(graph.centerName).toBe('Radiohead');
            expect(graph.centerType).toBe('artist');
        });

        it('should add center node and snapshot nodes', () => {
            const nodes = [
                { id: 'Radiohead', type: 'artist' },
                { id: 'OK Computer', type: 'release' },
            ];
            const center = { id: 'Radiohead', type: 'artist' };

            graph.restoreSnapshot(nodes, center);

            // Should have center node + 1 non-center node (center filtered out)
            expect(graph.nodes.length).toBe(2);
        });

        it('should exclude the center from the non-center nodes', () => {
            const nodes = [
                { id: 'Radiohead', type: 'artist' },
                { id: 'Release1', type: 'release' },
            ];
            const center = { id: 'Radiohead', type: 'artist' };

            graph.restoreSnapshot(nodes, center);

            const nonCenterNodes = graph.nodes.filter(n => !n.isCenter);
            // Center node should not be double-added
            expect(nonCenterNodes.every(n => n.name !== 'Radiohead' || n.type !== 'artist')).toBe(true);
        });

        it('should show placeholder as hidden', () => {
            const placeholder = document.getElementById('graphPlaceholder');
            placeholder.classList.remove('hidden');

            graph.restoreSnapshot([], { id: 'Test', type: 'artist' });

            expect(placeholder.classList.contains('hidden')).toBe(true);
            // A drawn graph shows the legend the empty one hid.
            expect(document.getElementById('graphLegend').classList.contains('hidden')).toBe(false);
        });

        it('should reset a stale beforeYear from a prior timeline scrub (regression migration-regression-cu2.38)', () => {
            graph.beforeYear = 1980;

            graph.restoreSnapshot([{ id: 'Radiohead', type: 'artist' }], { id: 'Radiohead', type: 'artist' });

            expect(graph.beforeYear).toBeNull();
        });
    });

    describe('_onNodeClicked', () => {
        it('should not call onNodeClick for category nodes', () => {
            const onNodeClick = vi.fn();
            graph.onNodeClick = onNodeClick;

            const event = { stopPropagation: vi.fn() };
            const catNode = { isCategory: true };

            graph._onNodeClicked(event, catNode);

            expect(onNodeClick).not.toHaveBeenCalled();
        });

        it('should call onNodeClick for regular nodes', () => {
            const onNodeClick = vi.fn();
            graph.onNodeClick = onNodeClick;

            const event = { stopPropagation: vi.fn() };
            const node = { isCategory: false, isLoadMore: false, nodeId: 'abc', type: 'artist' };

            graph._onNodeClicked(event, node);

            expect(onNodeClick).toHaveBeenCalledWith('abc', 'artist');
        });

        it('should use name as fallback when nodeId is missing', () => {
            const onNodeClick = vi.fn();
            graph.onNodeClick = onNodeClick;

            const event = { stopPropagation: vi.fn() };
            const node = { isCategory: false, isLoadMore: false, name: 'Radiohead', type: 'artist' };

            graph._onNodeClicked(event, node);

            expect(onNodeClick).toHaveBeenCalledWith('Radiohead', 'artist');
        });

        it('should not call onNodeClick for load-more nodes in compare mode', () => {
            graph.compareMode = true;
            const onNodeClick = vi.fn();
            graph.onNodeClick = onNodeClick;

            const event = { stopPropagation: vi.fn() };
            const node = { isCategory: false, isLoadMore: true, categoryId: 'cat-1' };

            graph._onNodeClicked(event, node);

            expect(onNodeClick).not.toHaveBeenCalled();
        });
    });

    describe('_onNodeDblClicked', () => {
        it('should not call onNodeExpand for category nodes', () => {
            const onNodeExpand = vi.fn();
            graph.onNodeExpand = onNodeExpand;

            const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
            graph._onNodeDblClicked(event, { isCategory: true, isCenter: false });

            expect(onNodeExpand).not.toHaveBeenCalled();
        });

        it('should not call onNodeExpand for center nodes', () => {
            const onNodeExpand = vi.fn();
            graph.onNodeExpand = onNodeExpand;

            const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
            graph._onNodeDblClicked(event, { isCategory: false, isCenter: true });

            expect(onNodeExpand).not.toHaveBeenCalled();
        });

        it('should call onNodeExpand for regular nodes', () => {
            const onNodeExpand = vi.fn();
            graph.onNodeExpand = onNodeExpand;

            const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
            graph._onNodeDblClicked(event, { isCategory: false, isCenter: false, name: 'Radiohead', type: 'artist' });

            expect(onNodeExpand).toHaveBeenCalledWith('Radiohead', 'artist', undefined);
        });

        it('should pass the node id to onNodeExpand so a label is explored by its own id', () => {
            const onNodeExpand = vi.fn();
            graph.onNodeExpand = onNodeExpand;

            const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
            graph._onNodeDblClicked(event, { isCategory: false, isCenter: false, name: 'Factory', type: 'label', nodeId: 'label-42' });

            expect(onNodeExpand).toHaveBeenCalledWith('Factory', 'label', 'label-42');
        });
    });

    describe('_checkExpandsDone', () => {
        it('should call onExpandsComplete when pendingExpands reaches 0', () => {
            const onExpandsComplete = vi.fn();
            graph.onExpandsComplete = onExpandsComplete;
            graph._pendingExpands = 1;

            graph._pendingExpands--;
            graph._checkExpandsDone();

            expect(onExpandsComplete).toHaveBeenCalled();
        });

        it('should not call onExpandsComplete when pendingExpands > 0', () => {
            const onExpandsComplete = vi.fn();
            graph.onExpandsComplete = onExpandsComplete;
            graph._pendingExpands = 2;

            graph._pendingExpands--;
            graph._checkExpandsDone();

            expect(onExpandsComplete).not.toHaveBeenCalled();
        });
    });

    describe('_dragStarted / _dragged / _dragEnded', () => {
        it('_dragStarted should fix node position', () => {
            const sim = { alphaTarget: vi.fn().mockReturnThis(), restart: vi.fn() };
            graph.simulation = sim;
            const node = { x: 100, y: 200 };

            graph._dragStarted({ active: false }, node);

            expect(node.fx).toBe(100);
            expect(node.fy).toBe(200);
        });

        it('_dragged should update fixed position to event coordinates', () => {
            const node = { fx: 0, fy: 0 };
            graph._dragged({ x: 150, y: 250 }, node);
            expect(node.fx).toBe(150);
            expect(node.fy).toBe(250);
        });

        it('_dragEnded should clear fixed position for non-center nodes', () => {
            const sim = { alphaTarget: vi.fn().mockReturnThis() };
            graph.simulation = sim;
            const node = { isCenter: false, fx: 100, fy: 200 };

            graph._dragEnded({ active: false }, node);

            expect(node.fx).toBeNull();
            expect(node.fy).toBeNull();
        });

        it('_dragEnded should keep fixed position for center nodes', () => {
            const sim = { alphaTarget: vi.fn().mockReturnThis() };
            graph.simulation = sim;
            const node = { isCenter: true, fx: 100, fy: 200 };

            graph._dragEnded({ active: false }, node);

            expect(node.fx).toBe(100);
            expect(node.fy).toBe(200);
        });
    });

    describe('showMessage', () => {
        it('empties the graph and says why in the placeholder slot', () => {
            graph.nodes = [{ id: 'Radiohead' }];
            const placeholder = document.getElementById('graphPlaceholder');
            placeholder.classList.add('hidden');

            graph.showMessage('GrooveMap cannot reach its catalog right now.', 'cloud_off');

            expect(graph.nodes).toEqual([]);
            expect(placeholder.classList.contains('hidden')).toBe(false);
            expect(placeholder.classList.contains('graph-placeholder-message')).toBe(true);
            expect(document.getElementById('graphPlaceholderText').textContent)
                .toBe('GrooveMap cannot reach its catalog right now.');
            expect(document.getElementById('graphPlaceholderIcon').textContent).toBe('cloud_off');
        });

        it('is hidden again once a graph is drawn', () => {
            graph.showMessage('No artist named "Radiohed".');

            graph.setExploreData({ center: { id: 'Radiohead', name: 'Radiohead', type: 'artist' }, categories: [] });

            expect(document.getElementById('graphPlaceholder').classList.contains('hidden')).toBe(true);
        });
    });

    describe('clearComparison', () => {
        it('should reset compare mode state', () => {
            graph.compareMode = true;
            graph.compareYearA = 1990;
            graph.compareYearB = 2000;

            graph.clearComparison();

            expect(graph.compareMode).toBe(false);
            expect(graph.compareYearA).toBeNull();
            expect(graph.compareYearB).toBeNull();
        });

        it('should remove compareStatus from nodes', () => {
            graph.nodes = [
                { id: 'n1', compareStatus: 'only_a' },
                { id: 'n2', compareStatus: 'only_b' },
            ];
            graph.links = [{ source: 'n1', target: 'n2', compareStatus: 'only_b' }];

            graph.clearComparison();

            graph.nodes.forEach(n => expect(n.compareStatus).toBeUndefined());
            graph.links.forEach(l => expect(l.compareStatus).toBeUndefined());
        });
    });

    describe('setBeforeYear', () => {
        it('should update beforeYear', async () => {
            graph.beforeYear = null;
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';

            await graph.setBeforeYear(1995);

            expect(graph.beforeYear).toBe(1995);
        });

        it('should return early if no center set', async () => {
            graph.centerName = null;
            graph.centerType = null;

            await graph.setBeforeYear(1995);

            // Should not have tried to expand categories
            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });

        it('should return early if no categories', async () => {
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';
            // No categories in _categoryMeta

            await graph.setBeforeYear(1995);

            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });
    });

    describe('shared label names', () => {
        const labelData = {
            center: { id: 'label-42', name: '808', type: 'label' },
            categories: [
                { id: 'cat-releases', name: 'Releases', category: 'releases', count: 5 },
            ],
        };

        it('expands a label category by the centre label id, and keeps the name', async () => {
            window.apiClient.expand.mockResolvedValue({ children: [], total: 0, limit: 30, has_more: false });

            graph.setExploreData(labelData);
            await new Promise(r => setTimeout(r, 10));

            expect(window.apiClient.expand).toHaveBeenCalledWith('808', 'label', 'releases', 30, 0, null, 'label-42');
        });

        it('keeps the parent id for load-more so the next page is the same label', async () => {
            window.apiClient.expand.mockResolvedValue({ children: [], total: 0, limit: 30, has_more: false });

            graph.setExploreData(labelData);
            await new Promise(r => setTimeout(r, 10));
            window.apiClient.expand.mockClear();
            window.apiClient.expand.mockResolvedValue({ children: [], total: 60, limit: 30, has_more: true, offset: 30 });

            await graph._loadMoreCategory({ id: 'load-more-cat-releases', categoryId: 'cat-releases' });

            expect(window.apiClient.expand).toHaveBeenCalledWith('808', 'label', 'releases', 30, 0, null, 'label-42');
        });

        it('hands an ambiguous expand to onAmbiguousLabel and adds no children', async () => {
            const candidates = [{ id: 'label-1', name: '808' }, { id: 'label-2', name: '808' }];
            const ambiguous = { ambiguous: true, name: '808', candidates };
            window.apiClient.expand.mockResolvedValueOnce(ambiguous);
            graph.onAmbiguousLabel = vi.fn();

            graph.setExploreData({ ...labelData, center: { ...labelData.center, id: null } });
            await new Promise(r => setTimeout(r, 10));

            expect(graph.onAmbiguousLabel).toHaveBeenCalledWith(ambiguous);
            expect(graph.nodes.filter(n => n.id.startsWith('child-'))).toHaveLength(0);
        });
    });

    describe('_loadMoreCategory', () => {
        it('should load more children and update category label', async () => {
            graph._categoryMeta.set('cat-releases', {
                parentName: 'Radiohead', parentType: 'artist',
                category: 'releases', offset: 30, limit: 30, total: 50,
            });
            graph.nodes.push({
                id: 'cat-releases', displayName: 'Releases', name: 'Releases (30)',
                isCategory: true, isCenter: false,
            });
            graph.nodes.push({
                id: 'load-more-cat-releases', categoryId: 'cat-releases', isLoadMore: true,
            });
            graph.links.push({ source: 'cat-releases', target: 'load-more-cat-releases' });

            window.apiClient.expand.mockResolvedValue({
                children: [{ id: '31', name: 'Album 31', type: 'release' }],
                total: 50, limit: 30, has_more: true, offset: 30,
            });

            const loadMoreNode = graph.nodes.find(n => n.id === 'load-more-cat-releases');
            await graph._loadMoreCategory(loadMoreNode);

            expect(graph.nodes.find(n => n.id === 'child-release-31')).toBeDefined();
        });

        it('should return early when no meta exists', async () => {
            await graph._loadMoreCategory({ id: 'load-more-unknown', categoryId: 'unknown' });
            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });

        it('should not add load-more when has_more is false', async () => {
            graph._categoryMeta.set('cat-test', {
                parentName: 'Test', parentType: 'artist',
                category: 'releases', offset: 30, limit: 30, total: 31,
            });
            graph.nodes.push({ id: 'cat-test', displayName: 'Releases', name: 'Releases (30)', isCategory: true, isCenter: false });

            window.apiClient.expand.mockResolvedValue({
                children: [{ id: '31', name: 'Album 31', type: 'release' }],
                total: 31, limit: 30, has_more: false, offset: 30,
            });

            await graph._loadMoreCategory({ id: 'load-more-cat-test', categoryId: 'cat-test' });

            const loadMoreNodes = graph.nodes.filter(n => n.isLoadMore);
            expect(loadMoreNodes).toHaveLength(0);
        });
    });

    describe('setCompareYears', () => {
        it('should set compare mode state', async () => {
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';
            await graph.setCompareYears(1995, 2005);
            expect(graph.compareMode).toBe(true);
            expect(graph.compareYearA).toBe(1995);
            expect(graph.compareYearB).toBe(2005);
        });

        it('should return early if no center set', async () => {
            graph.centerName = null;
            graph.centerType = null;
            await graph.setCompareYears(1990, 2000);
            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });

        it('should return early if no categories', async () => {
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';
            await graph.setCompareYears(1990, 2000);
            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });

        it('should clear beforeYear', async () => {
            graph.beforeYear = 1990;
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';
            await graph.setCompareYears(1990, 2000);
            expect(graph.beforeYear).toBeNull();
        });
    });

    describe('_fetchComparisonData', () => {
        it('should mark nodes as only_a, only_b, or both', async () => {
            graph.compareYearA = 1990;
            graph.compareYearB = 2000;
            graph.nodes.push({
                id: 'cat-releases', displayName: 'Releases', name: 'Releases',
                isCategory: true, isCenter: false, count: 5,
            });

            window.apiClient.expand
                .mockResolvedValueOnce({
                    children: [
                        { id: '1', name: 'A Only', type: 'release' },
                        { id: '2', name: 'Both', type: 'release' },
                    ],
                    total: 2, limit: 30, has_more: false,
                })
                .mockResolvedValueOnce({
                    children: [
                        { id: '2', name: 'Both', type: 'release' },
                        { id: '3', name: 'B Only', type: 'release' },
                    ],
                    total: 2, limit: 30, has_more: false,
                });

            graph._pendingExpands = 1;
            await graph._fetchComparisonData(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            const aOnly = graph.nodes.find(n => n.id === 'child-release-1');
            const both = graph.nodes.find(n => n.id === 'child-release-2');
            const bOnly = graph.nodes.find(n => n.id === 'child-release-3');

            expect(aOnly.compareStatus).toBe('only_a');
            expect(both.compareStatus).toBe('both');
            expect(bOnly.compareStatus).toBe('only_b');
        });

        it('should show toast on fetch error', async () => {
            graph.compareYearA = 1990;
            graph.compareYearB = 2000;

            window.apiClient.expand.mockRejectedValue(new Error('fail'));

            graph._pendingExpands = 1;
            await graph._fetchComparisonData(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            const toast = document.getElementById('shareToast');
            expect(toast.classList.contains('show')).toBe(true);
        });
    });

    describe('toggleFullscreen', () => {
        it('should toggle fullscreen class', () => {
            expect(graph.container.classList.contains('fullscreen')).toBe(false);
            graph.toggleFullscreen();
            expect(graph.container.classList.contains('fullscreen')).toBe(true);
            graph.toggleFullscreen();
            expect(graph.container.classList.contains('fullscreen')).toBe(false);
        });
    });

    describe('zoomIn / zoomOut / zoomReset', () => {
        it('zoomIn should call zoom.scaleBy', () => {
            graph.zoomIn();
            // zoom methods are called via D3 transition chain
        });

        it('zoomOut should call zoom.scaleBy', () => {
            graph.zoomOut();
        });

        it('zoomReset should call zoom.transform', () => {
            graph.zoomReset();
        });
    });

    describe('_initControls button clicks', () => {
        it('zoomInBtn click should invoke zoomIn', () => {
            const spy = vi.spyOn(graph, 'zoomIn');
            document.getElementById('zoomInBtn').click();
            expect(spy).toHaveBeenCalled();
        });

        it('zoomOutBtn click should invoke zoomOut', () => {
            const spy = vi.spyOn(graph, 'zoomOut');
            document.getElementById('zoomOutBtn').click();
            expect(spy).toHaveBeenCalled();
        });

        it('zoomResetBtn click should invoke zoomReset', () => {
            const spy = vi.spyOn(graph, 'zoomReset');
            document.getElementById('zoomResetBtn').click();
            expect(spy).toHaveBeenCalled();
        });

        it('fullscreenBtn click should invoke toggleFullscreen', () => {
            const spy = vi.spyOn(graph, 'toggleFullscreen');
            document.getElementById('fullscreenBtn').click();
            expect(spy).toHaveBeenCalled();
        });

        it('Escape key should exit fullscreen when in fullscreen mode', () => {
            graph.container.classList.add('fullscreen');
            const spy = vi.spyOn(graph, 'toggleFullscreen');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(spy).toHaveBeenCalled();
        });

        it('Escape key should not toggle when not in fullscreen mode', () => {
            graph.container.classList.remove('fullscreen');
            const spy = vi.spyOn(graph, 'toggleFullscreen');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(spy).not.toHaveBeenCalled();
        });
    });

    describe('fitToView', () => {
        it('should return early with no nodes', () => {
            graph.nodes = [];
            graph.fitToView(); // should not throw
        });

        it('should return early when container has zero dimensions', () => {
            graph.nodes = [{ x: 10, y: 10, isCenter: true }];
            // jsdom clientWidth/clientHeight default to 0
            graph.fitToView(); // should not throw
        });
    });

    // The container changes size without the window doing so: the details panel opens beside it
    // (gm-graph-explorer-sp7q), the timeline slides in, the pane is shown again.
    describe('_onResize', () => {
        function sizeContainer(width, height) {
            Object.defineProperty(graph.container, 'clientWidth', { configurable: true, value: width });
            Object.defineProperty(graph.container, 'clientHeight', { configurable: true, value: height });
        }

        // An svg selection that remembers its width and height, which the chainable mock does not.
        function fakeSvg(width, height) {
            const attrs = { width, height };
            const svg = {
                attrs,
                attr: vi.fn((name, value) => {
                    if (value === undefined) return attrs[name];
                    attrs[name] = value;
                    return svg;
                }),
                node: () => ({}),
            };
            return svg;
        }

        function mockSimulation() {
            return { force: vi.fn().mockReturnThis(), alpha: vi.fn().mockReturnThis(), restart: vi.fn() };
        }

        beforeEach(() => {
            globalThis.d3.zoomTransform = vi.fn().mockReturnValue({ k: 1 });
        });

        it('should not throw without a simulation', () => {
            sizeContainer(800, 600);
            graph.svg = fakeSvg(1150, 600);
            graph._onResize();
            expect(graph.svg.attrs).toEqual({ width: 800, height: 600 });
        });

        it('should size the drawing to the container and recentre the running simulation', () => {
            sizeContainer(800, 600);
            graph.svg = fakeSvg(1150, 600);
            const sim = mockSimulation();
            graph.simulation = sim;
            graph._onResize();
            expect(graph.svg.attrs).toEqual({ width: 800, height: 600 });
            expect(globalThis.d3.forceCenter).toHaveBeenCalledWith(400, 300);
            expect(sim.alpha).toHaveBeenCalledWith(0.3);
            expect(sim.restart).toHaveBeenCalled();
        });

        it('should move the layout, pinned centre included, by half the change', () => {
            // The details panel opened: the graph went from 1150 to 800 px wide.
            sizeContainer(800, 600);
            graph.svg = fakeSvg(1150, 600);
            const center = { isCenter: true, x: 575, y: 300, fx: 575, fy: 300 };
            const child = { x: 600, y: 320, fx: null, fy: null };
            graph.nodes = [center, child];
            graph._onResize();
            expect(center).toMatchObject({ x: 400, y: 300, fx: 400, fy: 300 });
            expect(child).toMatchObject({ x: 425, y: 320, fx: null, fy: null });
        });

        it('should move the layout in the zoom\'s units', () => {
            globalThis.d3.zoomTransform = vi.fn().mockReturnValue({ k: 2 });
            sizeContainer(800, 600);
            graph.svg = fakeSvg(1150, 600);
            const center = { isCenter: true, x: 575, y: 300, fx: 575, fy: 300 };
            graph.nodes = [center];
            graph._onResize();
            expect(center.fx).toBe(575 - 87.5);
        });

        it('should keep the last real size while the graph is hidden (0 x 0)', () => {
            sizeContainer(0, 0);
            graph.svg = fakeSvg(800, 600);
            const center = { isCenter: true, x: 400, y: 300, fx: 400, fy: 300 };
            graph.nodes = [center];
            const sim = mockSimulation();
            graph.simulation = sim;
            graph._onResize();
            expect(graph.svg.attrs).toEqual({ width: 800, height: 600 });
            expect(center.fx).toBe(400);
            expect(sim.restart).not.toHaveBeenCalled();
        });

        it('should do nothing when the size has not changed', () => {
            sizeContainer(800, 600);
            graph.svg = fakeSvg(800, 600);
            const sim = mockSimulation();
            graph.simulation = sim;
            graph._onResize();
            expect(sim.restart).not.toHaveBeenCalled();
        });
    });

    describe('container resize observer', () => {
        let observers;

        beforeEach(() => {
            observers = [];
            globalThis.ResizeObserver = class {
                constructor(callback) {
                    this.callback = callback;
                    this.observe = vi.fn();
                    this.disconnect = vi.fn();
                    observers.push(this);
                }
            };
        });

        afterEach(() => {
            delete globalThis.ResizeObserver;
        });

        it('should follow the container, not only the window', () => {
            const g = new GraphVisualization('graphContainer');
            expect(observers).toHaveLength(1);
            expect(observers[0].observe).toHaveBeenCalledWith(g.container);
            const spy = vi.spyOn(g, '_onResize').mockImplementation(() => {});
            observers[0].callback([]);
            expect(spy).toHaveBeenCalled();
            g.destroy();
        });

        it('should stop observing when destroyed', () => {
            const g = new GraphVisualization('graphContainer');
            g.destroy();
            expect(observers[0].disconnect).toHaveBeenCalled();
        });
    });

    describe('_expandCategoryFiltered', () => {
        it('should re-expand category with new before_year', async () => {
            graph.beforeYear = 1990;
            graph.nodes.push({
                id: 'cat-releases', displayName: 'Releases', name: 'Releases (10)',
                isCategory: true, isCenter: false, count: 10,
            });

            window.apiClient.expand.mockResolvedValue({
                children: [{ id: '1', name: 'Album 1', type: 'release' }],
                total: 1, limit: 30, has_more: false,
            });

            graph._pendingExpands = 1;
            await graph._expandCategoryFiltered(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            expect(window.apiClient.expand).toHaveBeenCalledWith('Radiohead', 'artist', 'releases', 30, 0, 1990, null);
            expect(graph.nodes.find(n => n.id === 'child-release-1')).toBeDefined();
            const catNode = graph.nodes.find(n => n.id === 'cat-releases');
            expect(catNode.name).toBe('Releases (1)');
        });
    });

    describe('_render with callback-invoking D3 mock', () => {
        /**
         * Create a D3 mock that actually invokes callbacks passed to
         * .each(), .text(), .attr(), .style(), .on() so that the rendering
         * code inside _render() is fully exercised.
         */
        function createCallbackD3Mock(nodes, links) {
            // Track callbacks registered with .on()
            const simulationOnCallbacks = {};
            const capturedCallbacks = {
                each: [],
                text: [],
                attr: {},
                style: {},
            };

            function makeChainSel(dataItems) {
                const sel = {};
                const chainMethods = ['classed', 'remove', 'transition', 'duration', 'filter'];
                chainMethods.forEach(m => {
                    sel[m] = vi.fn().mockReturnValue(sel);
                });
                sel.data = vi.fn().mockImplementation(() => makeChainSel(dataItems));
                sel.join = vi.fn().mockImplementation(() => makeChainSel(dataItems));
                sel.append = vi.fn().mockImplementation(() => makeChainSel(dataItems));
                sel.select = vi.fn().mockImplementation(() => makeChainSel(dataItems));
                sel.selectAll = vi.fn().mockImplementation(() => makeChainSel(dataItems));
                sel.call = vi.fn().mockReturnValue(sel);
                sel.on = vi.fn().mockImplementation((event, cb) => {
                    // Just store, don't invoke event handlers
                    return sel;
                });
                sel.each = vi.fn().mockImplementation((cb) => {
                    // Invoke the callback for each data item
                    if (dataItems && cb) {
                        dataItems.forEach(d => cb.call({}, d));
                    }
                    return sel;
                });
                sel.text = vi.fn().mockImplementation((arg) => {
                    // If it's a function, invoke for each data item
                    if (typeof arg === 'function' && dataItems) {
                        dataItems.forEach(d => arg(d));
                    }
                    return sel;
                });
                sel.attr = vi.fn().mockImplementation((name, val) => {
                    if (typeof val === 'function' && dataItems) {
                        dataItems.forEach(d => val(d));
                    }
                    return sel;
                });
                sel.style = vi.fn().mockImplementation((name, val) => {
                    if (typeof val === 'function' && dataItems) {
                        dataItems.forEach(d => val(d));
                    }
                    return sel;
                });
                return sel;
            }

            const zoomMock = {
                scaleExtent: vi.fn().mockReturnThis(),
                extent: vi.fn().mockReturnThis(),
                on: vi.fn().mockReturnThis(),
                transform: vi.fn(),
                scaleBy: vi.fn(),
            };

            const simulationMock = {
                force: vi.fn().mockReturnThis(),
                on: vi.fn().mockImplementation((event, cb) => {
                    simulationOnCallbacks[event] = cb;
                    return simulationMock;
                }),
                stop: vi.fn(),
                alpha: vi.fn().mockReturnThis(),
                alphaTarget: vi.fn().mockReturnThis(),
                restart: vi.fn(),
            };

            // Main group returns chain with link/node data awareness
            let callCount = 0;
            const gSel = makeChainSel([]);
            // Override append to return different data for links vs nodes group
            gSel.append = vi.fn().mockImplementation(() => {
                callCount++;
                // First append('g') is for links, second for nodes
                if (callCount === 1) return makeChainSel(links);
                return makeChainSel(nodes);
            });
            gSel.selectAll = vi.fn().mockReturnValue(gSel);

            const svgSel = makeChainSel([]);
            svgSel.append = vi.fn().mockImplementation(() => {
                // For 'defs' and 'g' appends from _initSvg
                return makeChainSel([]);
            });

            const mock = {
                select: vi.fn().mockImplementation((selector) => {
                    if (selector === '#graphSvg') return svgSel;
                    // d3.select(this) inside .each() - return a chain
                    return makeChainSel([]);
                }),
                zoom: vi.fn().mockReturnValue(zoomMock),
                zoomIdentity: { translate: vi.fn().mockReturnValue({ scale: vi.fn() }) },
                forceSimulation: vi.fn().mockReturnValue(simulationMock),
                forceLink: vi.fn().mockReturnValue({
                    id: vi.fn().mockReturnThis(),
                    distance: vi.fn().mockImplementation((cb) => {
                        // Invoke distance callback to cover the branching
                        if (typeof cb === 'function') {
                            cb({ source: { isCenter: true }, target: {} });
                            cb({ source: { isCategory: true }, target: {} });
                            cb({ source: {}, target: {} });
                        }
                        return { id: vi.fn().mockReturnThis(), distance: vi.fn().mockReturnThis() };
                    }),
                }),
                forceManyBody: vi.fn().mockReturnValue({
                    strength: vi.fn().mockImplementation((cb) => {
                        if (typeof cb === 'function') {
                            cb({ isCenter: true });
                            cb({ isCategory: true });
                            cb({});
                        }
                        return { strength: vi.fn().mockReturnThis() };
                    }),
                }),
                forceCenter: vi.fn(),
                forceCollide: vi.fn().mockReturnValue({
                    radius: vi.fn().mockImplementation((cb) => {
                        if (typeof cb === 'function') {
                            cb({ isCenter: true });
                        }
                        return { radius: vi.fn().mockReturnThis() };
                    }),
                }),
                drag: vi.fn().mockReturnValue({ on: vi.fn().mockReturnThis() }),
                _simulationMock: simulationMock,
                _simulationOnCallbacks: simulationOnCallbacks,
                _gSel: gSel,
            };

            return mock;
        }

        it('should invoke node.each callback for category nodes', () => {
            const testNodes = [
                { id: 'cat-1', isCenter: false, isCategory: true, displayName: 'Releases', name: 'Releases (5)', count: 5 },
            ];
            const testLinks = [];
            const cbMock = createCallbackD3Mock(testNodes, testLinks);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = testLinks;
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            // Verify simulation was created
            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke node.each callback for load-more nodes', () => {
            const testNodes = [
                { id: 'lm-1', isCenter: false, isCategory: false, isLoadMore: true, name: 'Load 10 more...', categoryId: 'cat-1' },
            ];
            const testLinks = [];
            const cbMock = createCallbackD3Mock(testNodes, testLinks);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = testLinks;
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke node.each callback for regular circle nodes with various types', () => {
            const testNodes = [
                { id: 'c1', isCenter: true, isCategory: false, name: 'Radiohead', type: 'artist' },
                { id: 'n1', isCenter: false, isCategory: false, name: 'Album', type: 'release' },
                { id: 'n2', isCenter: false, isCategory: false, name: 'Warp', type: 'label' },
                { id: 'n3', isCenter: false, isCategory: false, name: 'Rock', type: 'genre' },
                { id: 'n4', isCenter: false, isCategory: false, name: 'IDM', type: 'style' },
                { id: 'n5', isCenter: false, isCategory: false, name: 'Unknown', type: 'master' },
            ];
            const testLinks = [];
            const cbMock = createCallbackD3Mock(testNodes, testLinks);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = testLinks;
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke node.each callback for comparison mode nodes', () => {
            const testNodes = [
                { id: 'n1', isCenter: false, isCategory: false, name: 'A Only', type: 'artist', compareStatus: 'only_a' },
                { id: 'n2', isCenter: false, isCategory: false, name: 'B Only', type: 'release', compareStatus: 'only_b' },
                { id: 'n3', isCenter: false, isCategory: false, name: 'Both', type: 'artist', compareStatus: 'both' },
            ];
            const testLinks = [
                { source: 'cat-1', target: 'n1', compareStatus: 'only_a' },
                { source: 'cat-1', target: 'n2', compareStatus: 'only_b' },
                { source: 'cat-1', target: 'n3' },
            ];
            const cbMock = createCallbackD3Mock(testNodes, testLinks);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = testLinks;
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke tooltip text callback for all node types', () => {
            const testNodes = [
                { id: 'c1', isCenter: true, isCategory: false, name: 'Radiohead', type: 'artist' },
                { id: 'cat-1', isCenter: false, isCategory: true, displayName: 'Releases', name: 'Releases (5)', count: 5 },
                { id: 'lm-1', isCenter: false, isCategory: false, isLoadMore: true, name: 'Load more' },
                { id: 'n1', isCenter: false, isCategory: false, name: 'Album', type: 'artist', compareStatus: 'only_a' },
                { id: 'n2', isCenter: false, isCategory: false, name: 'Track', type: 'release', compareStatus: 'only_b' },
                { id: 'n3', isCenter: false, isCategory: false, name: 'Other', type: 'release' },
            ];
            const cbMock = createCallbackD3Mock(testNodes, []);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = [];
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke label text callback for long names (truncation)', () => {
            const testNodes = [
                { id: 'n1', isCenter: false, isCategory: false, name: 'A Very Long Album Name That Exceeds Twenty Chars', type: 'release' },
                { id: 'lm-1', isCenter: false, isCategory: false, isLoadMore: true, name: 'Load 999 more remaining items...' },
            ];
            const cbMock = createCallbackD3Mock(testNodes, []);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = [];
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            expect(cbMock.forceSimulation).toHaveBeenCalled();
        });

        it('should invoke simulation tick and end callbacks', () => {
            const testNodes = [
                { id: 'c1', isCenter: true, name: 'Radiohead', type: 'artist', x: 100, y: 100, fx: 100, fy: 100 },
            ];
            const testLinks = [];
            const cbMock = createCallbackD3Mock(testNodes, testLinks);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = testLinks;
            graph.g = cbMock._gSel;
            graph.simulation = null;
            graph._render();

            // Invoke tick callback
            const tickCb = cbMock._simulationOnCallbacks['tick'];
            expect(tickCb).toBeDefined();
            tickCb();

            // Invoke end callback
            const endCb = cbMock._simulationOnCallbacks['end'];
            expect(endCb).toBeDefined();
            endCb();
        });

        it('should cancel pending render timeout', () => {
            const testNodes = [];
            const cbMock = createCallbackD3Mock(testNodes, []);
            globalThis.d3 = cbMock;

            graph.nodes = testNodes;
            graph.links = [];
            graph.g = cbMock._gSel;
            graph._renderTimeout = setTimeout(() => {}, 99999);
            graph.simulation = null;
            graph._render();

            expect(graph._renderTimeout).toBeNull();
        });

        it('should stop existing simulation before re-rendering', () => {
            const testNodes = [];
            const cbMock = createCallbackD3Mock(testNodes, []);
            globalThis.d3 = cbMock;

            const oldSim = { stop: vi.fn() };
            graph.nodes = testNodes;
            graph.links = [];
            graph.g = cbMock._gSel;
            graph.simulation = oldSim;
            graph._render();

            expect(oldSim.stop).toHaveBeenCalled();
        });
    });

    describe('_expandCategory', () => {
        it('should skip already-expanded category', async () => {
            graph.expandedCategories.add('cat-releases');
            graph._pendingExpands = 1;

            const checkSpy = vi.spyOn(graph, '_checkExpandsDone');
            await graph._expandCategory(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            expect(graph._pendingExpands).toBe(0);
            expect(checkSpy).toHaveBeenCalled();
            expect(window.apiClient.expand).not.toHaveBeenCalled();
        });

        it('should skip duplicate child nodes', async () => {
            graph._pendingExpands = 1;
            // Pre-add a child node that will also be in the API response
            graph.nodes.push({
                id: 'child-release-1', name: 'Album 1', type: 'release',
                isCenter: false, isCategory: false,
            });

            window.apiClient.expand.mockResolvedValue({
                children: [
                    { id: '1', name: 'Album 1', type: 'release' },
                    { id: '2', name: 'Album 2', type: 'release' },
                ],
                total: 2, limit: 30, has_more: false, offset: 0,
            });

            await graph._expandCategory(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            // Should have the pre-existing one plus the new one
            const childNodes = graph.nodes.filter(n => n.id.startsWith('child-'));
            expect(childNodes).toHaveLength(2);
        });

        it('should add load-more node when has_more is true', async () => {
            graph._pendingExpands = 1;

            window.apiClient.expand.mockResolvedValue({
                children: [{ id: '1', name: 'Album 1', type: 'release' }],
                total: 50, limit: 30, has_more: true, offset: 0,
            });

            await graph._expandCategory(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            const loadMore = graph.nodes.find(n => n.isLoadMore);
            expect(loadMore).toBeDefined();
            expect(loadMore.name).toContain('49');
        });
    });

    describe('_onNodeClicked with load-more in non-compare mode', () => {
        it('should call _loadMoreCategory when clicking load-more node', () => {
            graph.compareMode = false;
            const loadMoreSpy = vi.spyOn(graph, '_loadMoreCategory').mockResolvedValue(undefined);
            const event = { stopPropagation: vi.fn() };
            const node = { isCategory: false, isLoadMore: true, categoryId: 'cat-1', id: 'load-more-cat-1' };

            graph._onNodeClicked(event, node);

            expect(loadMoreSpy).toHaveBeenCalledWith(node);
        });
    });

    describe('_loadMoreCategory with has_more and category label update', () => {
        it('should update category label with loaded/total counts', async () => {
            graph._categoryMeta.set('cat-releases', {
                parentName: 'Radiohead', parentType: 'artist',
                category: 'releases', offset: 30, limit: 30, total: 60,
            });
            graph.nodes.push({
                id: 'cat-releases', displayName: 'Releases', name: 'Releases (30)',
                isCategory: true, isCenter: false,
            });
            const loadMoreNode = {
                id: 'load-more-cat-releases', categoryId: 'cat-releases', isLoadMore: true,
            };
            graph.nodes.push(loadMoreNode);
            graph.links.push({ source: 'cat-releases', target: 'load-more-cat-releases' });

            window.apiClient.expand.mockResolvedValue({
                children: [
                    { id: '31', name: 'Album 31', type: 'release' },
                    { id: '32', name: 'Album 32', type: 'release' },
                ],
                total: 60, limit: 30, has_more: true, offset: 30,
            });

            await graph._loadMoreCategory(loadMoreNode);

            // Should update label
            const catNode = graph.nodes.find(n => n.id === 'cat-releases');
            expect(catNode.name).toBe('Releases (32 / 60)');

            // Should still have a load-more node for remaining
            const remainingLm = graph.nodes.find(n => n.isLoadMore && n.categoryId === 'cat-releases');
            expect(remainingLm).toBeDefined();
        });

        it('should skip duplicate children in _loadMoreCategory', async () => {
            graph._categoryMeta.set('cat-releases', {
                parentName: 'Radiohead', parentType: 'artist',
                category: 'releases', offset: 1, limit: 30, total: 2,
            });
            graph.nodes.push(
                { id: 'cat-releases', displayName: 'Releases', name: 'Releases (1)', isCategory: true, isCenter: false },
                { id: 'child-release-1', name: 'Album 1', type: 'release', isCenter: false, isCategory: false },
            );
            graph.links.push({ source: 'cat-releases', target: 'child-release-1' });

            window.apiClient.expand.mockResolvedValue({
                children: [
                    { id: '1', name: 'Album 1', type: 'release' },
                    { id: '2', name: 'Album 2', type: 'release' },
                ],
                total: 2, limit: 30, has_more: false, offset: 1,
            });

            const loadMoreNode = { id: 'load-more-cat-releases', categoryId: 'cat-releases' };
            await graph._loadMoreCategory(loadMoreNode);

            const childNodes = graph.nodes.filter(n => n.id.startsWith('child-'));
            expect(childNodes).toHaveLength(2);
        });
    });

    describe('setCompareYears with categories', () => {
        it('should clear child nodes and fetch comparison data for each category', async () => {
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';

            graph.nodes.push(
                { id: 'center-1', isCenter: true, isCategory: false, name: 'Radiohead', type: 'artist' },
                { id: 'cat-releases', isCategory: true, isCenter: false, displayName: 'Releases', name: 'Releases (5)', count: 5 },
                { id: 'child-release-1', isCategory: false, isCenter: false, name: 'Album 1', type: 'release' },
            );
            graph.links.push(
                { source: 'center-1', target: 'cat-releases' },
                { source: 'cat-releases', target: 'child-release-1' },
            );
            graph._categoryMeta.set('cat-releases', {
                parentName: 'Radiohead', parentType: 'artist',
                category: 'releases', offset: 5, limit: 30, total: 5,
            });

            window.apiClient.expand
                .mockResolvedValueOnce({
                    children: [{ id: '1', name: 'A', type: 'release' }],
                    total: 1, limit: 30, has_more: false,
                })
                .mockResolvedValueOnce({
                    children: [{ id: '2', name: 'B', type: 'release' }],
                    total: 1, limit: 30, has_more: false,
                });

            await graph.setCompareYears(1990, 2000);
            // Wait for async _fetchComparisonData
            await new Promise(r => setTimeout(r, 20));

            expect(graph.compareMode).toBe(true);
            expect(graph.compareYearA).toBe(1990);
            expect(graph.compareYearB).toBe(2000);

            // Child nodes should be from comparison
            const childA = graph.nodes.find(n => n.id === 'child-release-1');
            expect(childA).toBeDefined();
        });
    });

    describe('_fetchComparisonData with categories and diff', () => {
        it('should update category label with arrow notation', async () => {
            graph.compareYearA = 1990;
            graph.compareYearB = 2000;
            graph.nodes.push({
                id: 'cat-releases', displayName: 'Releases', name: 'Releases',
                isCategory: true, isCenter: false, count: 5,
            });

            window.apiClient.expand
                .mockResolvedValueOnce({
                    children: [{ id: '1', name: 'A', type: 'release' }],
                    total: 1, limit: 30, has_more: false,
                })
                .mockResolvedValueOnce({
                    children: [{ id: '2', name: 'B', type: 'release' }],
                    total: 2, limit: 30, has_more: false,
                });

            graph._pendingExpands = 1;
            await graph._fetchComparisonData(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            const catNode = graph.nodes.find(n => n.id === 'cat-releases');
            expect(catNode.name).toContain('1');
            expect(catNode.name).toContain('2');
        });

        it('should skip duplicate nodes in comparison data', async () => {
            graph.compareYearA = 1990;
            graph.compareYearB = 2000;
            // Pre-add a node
            graph.nodes.push(
                { id: 'cat-releases', displayName: 'Releases', name: 'Releases', isCategory: true, isCenter: false },
                { id: 'child-release-1', name: 'A', type: 'release', isCenter: false, isCategory: false },
            );

            window.apiClient.expand
                .mockResolvedValueOnce({
                    children: [{ id: '1', name: 'A', type: 'release' }],
                    total: 1, limit: 30, has_more: false,
                })
                .mockResolvedValueOnce({
                    children: [{ id: '1', name: 'A', type: 'release' }],
                    total: 1, limit: 30, has_more: false,
                });

            graph._pendingExpands = 1;
            await graph._fetchComparisonData(graph._generation, 'cat-releases', 'Radiohead', 'artist', 'releases');

            // child-release-1 should NOT be duplicated
            const matching = graph.nodes.filter(n => n.id === 'child-release-1');
            expect(matching).toHaveLength(1);
        });
    });

    describe('snapshot / restore', () => {
        it('snapshot returns a deep copy of nodes and links', () => {
            graph.nodes = [{ id: 'n1', name: 'Artist', type: 'artist' }];
            graph.links = [{ source: 'n1', target: 'n2' }];
            const snap = graph.snapshot();
            expect(snap.nodes).toEqual(graph.nodes);
            expect(snap.links).toEqual(graph.links);
            // Ensure it's a deep copy
            snap.nodes[0].name = 'Modified';
            expect(graph.nodes[0].name).toBe('Artist');
        });

        it('restore replaces nodes and links', () => {
            graph.nodes = [{ id: 'old' }];
            graph.links = [];
            graph.restore({ nodes: [{ id: 'restored' }], links: [{ source: 'a', target: 'b' }] });
            expect(graph.nodes).toEqual([{ id: 'restored' }]);
            expect(graph.links).toEqual([{ source: 'a', target: 'b' }]);
        });
    });

    describe('addExploreRoot (an Ask answer that seeds several entities, gm-graph-explorer-wxdx)', () => {
        const KRAFTWERK = {
            center: { id: '1', name: 'Kraftwerk', type: 'artist' },
            categories: [
                { id: 'cat-releases', name: 'Releases', category: 'releases', count: 2 },
                { id: 'cat-labels', name: 'Labels', category: 'labels', count: 1 },
            ],
        };
        const KLING_KLANG = {
            center: { id: '100', name: 'Kling Klang', type: 'label' },
            categories: [
                { id: 'cat-releases', name: 'Releases', category: 'releases', count: 2 },
                { id: 'cat-artists', name: 'Artists', category: 'artists', count: 0 },
            ],
        };
        const CHILDREN = {
            'Kraftwerk/releases': [
                { id: '10', name: 'Autobahn', type: 'release' },
                { id: '11', name: 'Radio-Activity', type: 'release' },
            ],
            'Kraftwerk/labels': [{ id: '100', name: 'Kling Klang', type: 'label' }],
            'Kling Klang/releases': [
                { id: '10', name: 'Autobahn', type: 'release' },
                { id: '12', name: 'Computer World', type: 'release' },
            ],
        };
        const linked = (from, to) => graph.links.some((l) => (l.source.id ?? l.source) === from && (l.target.id ?? l.target) === to);

        function centre(data) {
            return new Promise((resolve) => {
                graph.onExpandsComplete = () => {
                    graph.onExpandsComplete = null;
                    resolve();
                };
                graph.setExploreData(data);
            });
        }

        beforeEach(() => {
            window.apiClient.explore = vi.fn(async (name) => (name === 'Kling Klang' ? KLING_KLANG : { failed: true, status: 404 }));
            window.apiClient.expand = vi.fn(async (name, _type, category) => {
                const children = CHILDREN[`${name}/${category}`] ?? [];
                return { children, total: children.length, limit: 30, has_more: false };
            });
        });

        it('draws the entity with its categories and releases, linked to what it shares with the centre', async () => {
            await centre(KRAFTWERK);
            expect(await graph.addExploreRoot('Kling Klang', 'label')).toBe(true);

            expect(window.apiClient.explore).toHaveBeenCalledWith('Kling Klang', 'label');
            // Kling Klang was already drawn as one of Kraftwerk's labels: it becomes a root there,
            // not a second, unconnected Kling Klang.
            expect(graph.nodes.filter((n) => n.nodeId === '100')).toHaveLength(1);
            const root = graph.nodes.find((n) => n.id === 'child-label-100');
            expect(root.isRoot).toBe(true);
            expect(linked('cat-labels', 'child-label-100')).toBe(true);
            // Its own categories, kept apart from the centre's Releases.
            const releases = graph.nodes.find((n) => n.id === 'child-label-100/cat-releases');
            expect(releases).toMatchObject({ isCategory: true, displayName: 'Releases', count: 2 });
            expect(linked('child-label-100', 'child-label-100/cat-releases')).toBe(true);
            expect(graph.nodes.find((n) => n.id === 'child-label-100/cat-artists')).toBeDefined();
            expect(window.apiClient.expand).toHaveBeenCalledWith('Kling Klang', 'label', 'releases', 30, 0, null, '100');
            // Autobahn is on both: one node, linked to both Releases categories.
            expect(graph.nodes.filter((n) => n.id === 'child-release-10')).toHaveLength(1);
            expect(linked('cat-releases', 'child-release-10')).toBe(true);
            expect(linked('child-label-100/cat-releases', 'child-release-10')).toBe(true);
            expect(linked('child-label-100/cat-releases', 'child-release-12')).toBe(true);
            // Nothing is drawn bare: every node but the centre hangs off something.
            const targets = new Set(graph.links.map((l) => l.target.id ?? l.target));
            for (const n of graph.nodes) {
                if (!n.isCenter) expect(targets.has(n.id), n.id).toBe(true);
            }
            expect(document.getElementById('graphPlaceholder').classList.contains('hidden')).toBe(true);
        });

        it('adds a new root, linked to its categories, for an entity not drawn yet', async () => {
            await centre({ ...KRAFTWERK, categories: [KRAFTWERK.categories[0]] });
            expect(await graph.addExploreRoot('Kling Klang', 'label')).toBe(true);

            const root = graph.nodes.find((n) => n.id === 'root-label-100');
            expect(root).toMatchObject({ name: 'Kling Klang', type: 'label', isRoot: true, isCenter: false, nodeId: '100' });
            expect(linked('root-label-100', 'root-label-100/cat-releases')).toBe(true);
            expect(linked('root-label-100/cat-releases', 'child-release-10')).toBe(true);
            expect(linked('cat-releases', 'child-release-10')).toBe(true);
            // The centre stays the centre.
            expect(graph.centerName).toBe('Kraftwerk');
        });

        it('holds the children back until all have arrived, then binds them with one render', async () => {
            await centre(KRAFTWERK);
            const waiting = [];
            window.apiClient.expand = vi.fn((name, _type, category) => new Promise((resolve) => {
                waiting.push(() => resolve({ children: CHILDREN[`${name}/${category}`] ?? [], total: 2, limit: 30, has_more: false }));
            }));
            // A link with string ends is only safe if a render follows it before the next frame.
            const renders = vi.spyOn(graph, '_render');
            const unbound = () => graph.links.filter((l) => typeof l.source === 'string').length;
            const adding = graph.addExploreRoot('Kling Klang', 'label');
            await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
            // The root and its categories went in together, and a render followed at once.
            expect(renders).toHaveBeenCalledTimes(1);
            expect(unbound()).toBeGreaterThan(0);
            // The slow catalog has answered nothing, so no child is in the live graph.
            expect(graph.nodes.some((n) => n.id === 'child-release-12')).toBe(false);
            waiting[0]();
            await Promise.resolve();
            expect(graph.nodes.some((n) => n.id === 'child-release-12')).toBe(false);
            for (const answer of waiting) answer();
            expect(await adding).toBe(true);
            expect(graph.nodes.some((n) => n.id === 'child-release-12')).toBe(true);
            expect(renders.mock.calls.length).toBeGreaterThanOrEqual(2);
        });

        it('draws a release two new roots share once, linked from both, when they are added together', async () => {
            await centre(KRAFTWERK);
            const roots = {
                A: { center: { id: 'a', name: 'A', type: 'artist' }, categories: [{ id: 'cat-releases', name: 'Releases', category: 'releases', count: 1 }] },
                B: { center: { id: 'b', name: 'B', type: 'artist' }, categories: [{ id: 'cat-releases', name: 'Releases', category: 'releases', count: 1 }] },
            };
            window.apiClient.explore = vi.fn(async (name) => roots[name]);
            window.apiClient.expand = vi.fn(async () => ({
                children: [{ id: '99', name: 'Shared', type: 'release' }], total: 1, limit: 30, has_more: false,
            }));
            const done = await Promise.all([graph.addExploreRoot('A', 'artist'), graph.addExploreRoot('B', 'artist')]);
            expect(done).toEqual([true, true]);
            expect(graph.nodes.filter((n) => n.id === 'child-release-99')).toHaveLength(1);
            expect(linked('root-artist-a/cat-releases', 'child-release-99')).toBe(true);
            expect(linked('root-artist-b/cat-releases', 'child-release-99')).toBe(true);
            const ids = graph.nodes.map((n) => n.id);
            expect(new Set(ids).size).toBe(ids.length);
        });

        it('keeps one node, and drops a link to a vanished node, when a stage meets a changed graph', () => {
            graph.nodes = [{ id: 'cat' }, { id: 'child-release-1' }];
            graph.links = [{ source: 'cat', target: 'child-release-1' }];
            graph._mergeStage({
                nodes: [{ id: 'child-release-1' }, { id: 'load-more-cat' }],
                links: [
                    { source: 'cat', target: 'child-release-1' },
                    { source: 'cat', target: 'load-more-cat' },
                    { source: 'gone', target: 'load-more-cat' },
                ],
            });
            expect(graph.nodes.map((n) => n.id)).toEqual(['cat', 'child-release-1', 'load-more-cat']);
            expect(graph.links).toHaveLength(2);
        });

        it('adds nothing when the catalog has no such entity', async () => {
            await centre(KRAFTWERK);
            const before = graph.nodes.length;
            expect(await graph.addExploreRoot('Nobody', 'artist')).toBe(false);
            expect(graph.nodes).toHaveLength(before);
        });

        it('adds nothing to a graph a newer explore replaced while it loaded', async () => {
            await centre(KRAFTWERK);
            let answer;
            window.apiClient.explore = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
            const adding = graph.addExploreRoot('Kling Klang', 'label');
            graph.setExploreData({ center: { id: '2', name: 'Neu!', type: 'artist' }, categories: [] });
            answer(KLING_KLANG);

            expect(await adding).toBe(false);
            expect(graph.nodes.map((n) => n.id)).toEqual(['center-2']);
        });

        it('keeps the root and its categories when the timeline filters the graph', async () => {
            await centre(KRAFTWERK);
            await graph.addExploreRoot('Kling Klang', 'label');
            await new Promise((resolve) => {
                graph.onExpandsComplete = resolve;
                graph.setBeforeYear(1990);
            });

            expect(graph.nodes.find((n) => n.id === 'child-label-100')?.isRoot).toBe(true);
            expect(linked('child-label-100', 'child-label-100/cat-releases')).toBe(true);
            expect(window.apiClient.expand).toHaveBeenCalledWith('Kling Klang', 'label', 'releases', 30, 0, 1990, '100');
            expect(linked('child-label-100/cat-releases', 'child-release-12')).toBe(true);
        });
    });

    describe('setBeforeYear with categories', () => {
        it('should re-fetch categories with year filter', async () => {
            graph.centerName = 'Radiohead';
            graph.centerType = 'artist';

            // Set up existing category
            graph.nodes.push(
                { id: 'center-1', isCenter: true, isCategory: false, name: 'Radiohead', type: 'artist' },
                { id: 'cat-releases', isCategory: true, isCenter: false, displayName: 'Releases', name: 'Releases (5)', count: 5 },
            );
            graph.links.push({ source: 'center-1', target: 'cat-releases' });
            graph._categoryMeta.set('cat-releases', {
                parentName: 'Radiohead', parentType: 'artist',
                category: 'releases', offset: 5, limit: 30, total: 5,
            });

            window.apiClient.expand.mockResolvedValue({
                children: [{ id: '1', name: 'Album 1', type: 'release' }],
                total: 1, limit: 30, has_more: false,
            });

            await graph.setBeforeYear(1990);

            expect(window.apiClient.expand).toHaveBeenCalledWith('Radiohead', 'artist', 'releases', 30, 0, 1990, null);
            expect(graph.beforeYear).toBe(1990);
        });
    });

    describe('highlightPath (the Ask pill\'s highlight_path, gm-graph-explorer-nufl)', () => {
        beforeEach(() => {
            graph.nodes = [
                { id: 'center-1', name: 'Kraftwerk', type: 'artist', isCenter: true },
                { id: 'cat-releases', name: 'Releases (2)', displayName: 'Releases', type: 'category', isCategory: true },
                { id: 'r-9', name: 'Autobahn', type: 'release', nodeId: '9' },
                { id: 'r-10', name: 'Ralf und Florian', type: 'release', nodeId: '10' },
            ];
            graph.links = [
                { source: 'center-1', target: 'r-9' },
                { source: 'center-1', target: 'cat-releases' },
                { source: 'cat-releases', target: 'r-10' },
            ];
        });

        it('highlights the named nodes, matching names without regard to case', () => {
            expect(graph.highlightPath(['kraftwerk', 'AUTOBAHN', 'Nobody'])).toBe(2);
            const lit = graph.nodes.filter((n) => graph._isHighlighted(n)).map((n) => n.id);
            expect(lit).toEqual(['center-1', 'r-9']);
        });

        it('never highlights a category node', () => {
            expect(graph.highlightPath(['Releases'])).toBe(0);
        });

        it('returns 0 and keeps nothing highlighted when no node matches', () => {
            graph.highlightPath(['Kraftwerk']);
            expect(graph.highlightPath(['Nobody'])).toBe(0);
            expect(graph.nodes.some((n) => graph._isHighlighted(n))).toBe(false);
        });

        it('styles the drawn nodes and the links between highlighted nodes', () => {
            const nodeSel = { classed: vi.fn() };
            const linkSel = { classed: vi.fn() };
            graph._nodeSelection = nodeSel;
            graph._linkSelection = linkSel;
            graph.highlightPath(['Kraftwerk', 'Autobahn']);

            const [nodeClass, nodeOn] = nodeSel.classed.mock.calls[0];
            expect(nodeClass).toBe('node-highlighted');
            expect(graph.nodes.map(nodeOn)).toEqual([true, false, true, false]);
            const [linkClass, linkOn] = linkSel.classed.mock.calls[0];
            expect(linkClass).toBe('link-highlighted');
            expect(graph.links.map(linkOn)).toEqual([true, false, false]);
        });

        it('is carried by snapshot and restore, so undo brings back what was highlighted', () => {
            graph.highlightPath(['Autobahn']);
            const snap = graph.snapshot();
            graph.highlightPath(['Kraftwerk']);
            graph.restore(snap);
            expect(graph.nodes.filter((n) => graph._isHighlighted(n)).map((n) => n.id)).toEqual(['r-9']);
        });

        it('is dropped when a new graph is explored', () => {
            graph.highlightPath(['Autobahn']);
            graph.setExploreData({ center: { id: 2, name: 'Neu!', type: 'artist' }, categories: [] });
            expect(graph._highlight.size).toBe(0);
        });
    });
});
