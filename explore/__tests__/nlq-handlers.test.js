import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildHandlers, buildSnapshotter } from '../static/js/nlq-handlers.js';
import { NlqActionApplier } from '../static/js/nlq-action-applier.js';

// The seven actions the ship-readiness judge sent (gm-graph-explorer-nufl). Before the fix the
// pill ticked every one of them while nothing on the page changed.
const JUDGE_ACTIONS = [
    { type: 'set_trend_range', from: '1980', to: '1990' },
    { type: 'filter_graph', by: 'year', value: '1990' },
    { type: 'find_path', from: 'Kraftwerk', to: 'Daft Punk', from_type: 'artist', to_type: 'artist' },
    { type: 'show_credits', name: 'Kraftwerk', entity_type: 'artist' },
    { type: 'highlight_path', nodes: ['Kraftwerk', 'Autobahn'] },
    { type: 'open_insight_tile', tile_id: 'top-artists' },
    { type: 'suggest_followups', queries: ['Who produced Autobahn?'] },
];

function makeApp() {
    return {
        activePane: 'explore',
        _switchPane: vi.fn(),
        _loadExplore: vi.fn().mockResolvedValue(true),
        graph: {
            centerName: 'Kraftwerk',
            nodes: [],
            addExploreRoot: vi.fn().mockResolvedValue(true),
            highlightPath: vi.fn().mockReturnValue(2),
            snapshot: vi.fn().mockReturnValue({ nodes: [], links: [], highlight: [] }),
            restore: vi.fn(),
        },
        trends: { setRange: vi.fn(), getRange: vi.fn().mockReturnValue(null), clearRange: vi.fn() },
        timeline: { setYear: vi.fn(), currentYear: null },
        nlq: { setFollowups: vi.fn() },
    };
}

function makeServices() {
    return {
        pathFinder: { find: vi.fn() },
        creditsPanel: { showPerson: vi.fn() },
        insightsPanel: { openTile: vi.fn() },
    };
}

function applyWith(app, services, actions) {
    const applier = new NlqActionApplier({
        handlers: buildHandlers({ app, services }),
        snapshotter: buildSnapshotter({ app }),
    });
    return applier.apply(actions);
}

describe('Ask actions whose target is missing (gm-graph-explorer-nufl)', () => {
    it('are reported as failures, not as applied, when the page has none of their targets', () => {
        // The app the judge ran against had none of the methods the old handlers called through ?.
        const app = { activePane: 'explore', _switchPane: vi.fn(), graph: {}, trends: {} };
        const result = applyWith(app, {}, JUDGE_ACTIONS);

        expect(result.applied).toBe(0);
        expect(result.appliedTypes).toEqual([]);
        expect(result.skipped).toBe(7);
        expect(result.failed.map((f) => f.type).sort()).toEqual(JUDGE_ACTIONS.map((a) => a.type).sort());
        for (const f of result.failed) expect(f.reason).toBeTruthy();
        expect(app._switchPane).not.toHaveBeenCalled();
    });

    it('all apply, each reaching its real target, when the page has them', () => {
        const app = makeApp();
        const services = makeServices();
        const result = applyWith(app, services, JUDGE_ACTIONS);

        expect(result.failed).toEqual([]);
        expect(result.applied).toBe(7);
        expect(app.trends.setRange).toHaveBeenCalledWith('1980', '1990');
        expect(app.timeline.setYear).toHaveBeenCalledWith(1990);
        expect(services.pathFinder.find).toHaveBeenCalledWith({ from: 'Kraftwerk', to: 'Daft Punk', fromType: 'artist', toType: 'artist' });
        expect(app._switchPane).toHaveBeenCalledWith('path');
        expect(services.creditsPanel.showPerson).toHaveBeenCalledWith('Kraftwerk');
        expect(app._switchPane).toHaveBeenCalledWith('credits');
        expect(app.graph.highlightPath).toHaveBeenCalledWith(['Kraftwerk', 'Autobahn']);
        expect(services.insightsPanel.openTile).toHaveBeenCalledWith('top-artists');
        expect(app._switchPane).toHaveBeenCalledWith('insights');
        expect(app.nlq.setFollowups).toHaveBeenCalledWith(['Who produced Autobahn?']);
    });
});

describe('buildHandlers', () => {
    let app;
    let services;
    let handlers;

    beforeEach(() => {
        app = makeApp();
        services = makeServices();
        handlers = buildHandlers({ app, services });
    });

    it('switchPane delegates to app._switchPane', () => {
        handlers.switchPane({ pane: 'trends' });
        expect(app._switchPane).toHaveBeenCalledWith('trends');
    });

    it('switchPane throws when the app cannot switch panes', () => {
        delete app._switchPane;
        expect(() => handlers.switchPane({ pane: 'trends' })).toThrow(/not available/);
    });

    describe('seedGraph (gm-graph-explorer-wxdx)', () => {
        const SEEDS = [
            { name: 'Kraftwerk', entity_type: 'artist' },
            { name: 'Kling Klang', entity_type: 'label' },
            { name: 'Krautrock', entity_type: 'style' },
        ];
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

        it('explores the first entity, then draws the rest beside it once it is drawn', async () => {
            let drawn;
            app._loadExplore.mockReturnValue(new Promise((resolve) => { drawn = resolve; }));
            handlers.seedGraph({ entities: SEEDS, replace: true });

            expect(app._loadExplore).toHaveBeenCalledWith('Kraftwerk', 'artist');
            // Nothing joins a graph that is not drawn yet.
            await settle();
            expect(app.graph.addExploreRoot).not.toHaveBeenCalled();

            drawn(true);
            await settle();
            expect(app.graph.addExploreRoot.mock.calls).toEqual([['Kling Klang', 'label'], ['Krautrock', 'style']]);
        });

        it('explores into an empty graph even when the answer did not ask to replace it', async () => {
            handlers.seedGraph({ entities: SEEDS.slice(0, 2), replace: false });
            await settle();
            expect(app._loadExplore).toHaveBeenCalledWith('Kraftwerk', 'artist');
            expect(app.graph.addExploreRoot.mock.calls).toEqual([['Kling Klang', 'label']]);
        });

        it('adds the rest to nothing when the first explore drew nothing', async () => {
            app._loadExplore.mockResolvedValue(false);
            handlers.seedGraph({ entities: SEEDS, replace: true });
            await settle();
            expect(app.graph.addExploreRoot).not.toHaveBeenCalled();
        });

        it('adds every entity to a drawn graph it was not asked to replace', async () => {
            app.graph.nodes = [{ id: 'center-1', isCenter: true }];
            handlers.seedGraph({ entities: SEEDS.slice(0, 2), replace: false });
            await settle();
            expect(app._loadExplore).not.toHaveBeenCalled();
            expect(app.graph.addExploreRoot.mock.calls).toEqual([['Kraftwerk', 'artist'], ['Kling Klang', 'label']]);
        });

        it('replaces a drawn graph when asked to', async () => {
            app.graph.nodes = [{ id: 'center-1', isCenter: true }];
            handlers.seedGraph({ entities: SEEDS.slice(0, 1), replace: true });
            await settle();
            expect(app._loadExplore).toHaveBeenCalledWith('Kraftwerk', 'artist');
            expect(app.graph.addExploreRoot).not.toHaveBeenCalled();
        });

        it('centres the first entity Explore can centre, passing over a release', async () => {
            handlers.seedGraph({ entities: [{ name: 'Autobahn', entity_type: 'release' }, ...SEEDS.slice(0, 2)], replace: true });
            await settle();
            expect(app._loadExplore).toHaveBeenCalledWith('Kraftwerk', 'artist');
            expect(app.graph.addExploreRoot.mock.calls).toEqual([['Kling Klang', 'label']]);
        });

        it('says Explore cannot centre releases when that is all there is, and loads nothing', () => {
            expect(() => handlers.seedGraph({ entities: [{ name: 'Autobahn', entity_type: 'release' }], replace: true }))
                .toThrow(/not a release/);
            expect(app._loadExplore).not.toHaveBeenCalled();
        });

        it('throws with nothing to add, and loads nothing', () => {
            expect(() => handlers.seedGraph({ entities: [], replace: true })).toThrow(/no entities/);
            expect(app._loadExplore).not.toHaveBeenCalled();
        });

        it('throws when the graph cannot take more than one entity, and loads nothing', () => {
            delete app.graph.addExploreRoot;
            expect(() => handlers.seedGraph({ entities: SEEDS, replace: true })).toThrow(/The graph is not available/);
            expect(app._loadExplore).not.toHaveBeenCalled();
        });
    });

    it('focusNode triggers _loadExplore', () => {
        handlers.focusNode({ name: 'Kraftwerk', entity_type: 'artist' });
        expect(app._loadExplore).toHaveBeenCalledWith('Kraftwerk', 'artist');
    });

    it('focusNode says Explore cannot centre a release, and loads nothing', () => {
        expect(() => handlers.focusNode({ name: 'Autobahn', entity_type: 'release' })).toThrow(/not a release/);
        expect(app._loadExplore).not.toHaveBeenCalled();
    });

    it('setTrendRange throws when there is no trends chart', () => {
        delete app.trends;
        expect(() => handlers.setTrendRange({ from: '1980', to: '1990' })).toThrow(/Trends chart/);
    });

    describe('filterGraph', () => {
        it('sets the timeline to the year asked for', () => {
            handlers.filterGraph({ by: 'year', value: 1977 });
            expect(app.timeline.setYear).toHaveBeenCalledWith(1977);
        });

        it.each(['genre', 'label', 'media'])('says the graph cannot be filtered by %s', (by) => {
            expect(() => handlers.filterGraph({ by, value: 'Techno' })).toThrow(`by year only, not by ${by}`);
            expect(app.timeline.setYear).not.toHaveBeenCalled();
        });

        it('says a year range cannot be shown', () => {
            expect(() => handlers.filterGraph({ by: 'year', value: [1970, 1980] })).toThrow(/not between two/);
        });

        it('says a value that is not a year is not one', () => {
            expect(() => handlers.filterGraph({ by: 'year', value: 'the seventies' })).toThrow(/not a year/);
        });

        it('says there is no graph to filter before one is explored', () => {
            app.graph.centerName = null;
            expect(() => handlers.filterGraph({ by: 'year', value: '1990' })).toThrow(/no graph to filter/);
        });
    });

    describe('findPath', () => {
        it('runs Find Path between the two ends and shows its pane', () => {
            handlers.findPath({ from: 'Warp', to: 'Techno', from_type: 'label', to_type: 'genre' });
            expect(services.pathFinder.find).toHaveBeenCalledWith({ from: 'Warp', to: 'Techno', fromType: 'label', toType: 'genre' });
            expect(app._switchPane).toHaveBeenCalledWith('path');
        });

        it('says Find Path cannot start from a release, and leaves the pane alone', () => {
            expect(() => handlers.findPath({ from: 'Autobahn', to: 'Kraftwerk', from_type: 'release', to_type: 'artist' }))
                .toThrow(/not a release/);
            expect(services.pathFinder.find).not.toHaveBeenCalled();
            expect(app._switchPane).not.toHaveBeenCalled();
        });

        it('throws when the page has no Find Path', () => {
            delete services.pathFinder;
            expect(() => handlers.findPath({ from: 'A', to: 'B', from_type: 'artist', to_type: 'artist' })).toThrow(/Find Path/);
        });
    });

    describe('showCredits', () => {
        it('opens the person in the Credits pane, selecting them before the pane opens', () => {
            const order = [];
            services.creditsPanel.showPerson.mockImplementation(() => order.push('person'));
            app._switchPane.mockImplementation(() => order.push('pane'));
            handlers.showCredits({ name: 'Conny Plank', entity_type: 'artist' });
            expect(services.creditsPanel.showPerson).toHaveBeenCalledWith('Conny Plank');
            expect(app._switchPane).toHaveBeenCalledWith('credits');
            expect(order).toEqual(['person', 'pane']);
        });

        it.each(['label', 'genre', 'style', 'release'])('says a %s has no credits page', (entityType) => {
            expect(() => handlers.showCredits({ name: 'Warp', entity_type: entityType })).toThrow(/listed for people/);
            expect(services.creditsPanel.showPerson).not.toHaveBeenCalled();
        });
    });

    describe('highlightPath', () => {
        it('highlights the named nodes', () => {
            handlers.highlightPath({ nodes: ['A', 'B'] });
            expect(app.graph.highlightPath).toHaveBeenCalledWith(['A', 'B']);
        });

        it('throws when none of the nodes is on the graph', () => {
            app.graph.highlightPath.mockReturnValue(0);
            expect(() => handlers.highlightPath({ nodes: ['Nobody'] })).toThrow(/none of those nodes/);
        });
    });

    describe('openInsightTile', () => {
        it('opens the tile and then the Insights pane', () => {
            handlers.openInsightTile({ tile_id: 'label_longevity' });
            expect(services.insightsPanel.openTile).toHaveBeenCalledWith('label_longevity');
            expect(app._switchPane).toHaveBeenCalledWith('insights');
        });

        it('leaves the pane alone when the tile does not exist', () => {
            services.insightsPanel.openTile.mockImplementation(() => { throw new Error('the Insights pane has no "x" tile'); });
            expect(() => handlers.openInsightTile({ tile_id: 'x' })).toThrow(/no "x" tile/);
            expect(app._switchPane).not.toHaveBeenCalled();
        });
    });

    it('suggestFollowups hands the queries to the Ask pill', () => {
        handlers.suggestFollowups({ queries: ['Q1', 'Q2'] });
        expect(app.nlq.setFollowups).toHaveBeenCalledWith(['Q1', 'Q2']);
    });

    it('suggestFollowups throws when the Ask pill is not wired', () => {
        delete app.nlq;
        expect(() => handlers.suggestFollowups({ queries: ['Q1'] })).toThrow(/Ask pill/);
    });

    it('defaults its services to the page singletons on window', () => {
        window.pathFinder = { find: vi.fn() };
        try {
            buildHandlers({ app }).findPath({ from: 'A', to: 'B', from_type: 'artist', to_type: 'artist' });
            expect(window.pathFinder.find).toHaveBeenCalled();
        } finally {
            delete window.pathFinder;
        }
    });
});

describe('buildSnapshotter', () => {
    let app;

    beforeEach(() => {
        app = makeApp();
    });

    it('captures graph, pane, trend range and timeline year', () => {
        app.activePane = 'trends';
        app.trends.getRange.mockReturnValue({ from: 1980, to: 1990 });
        app.timeline.currentYear = 1975;
        const s = buildSnapshotter({ app }).capture();
        expect(s.pane).toBe('trends');
        expect(app.graph.snapshot).toHaveBeenCalled();
        expect(s.trendRange).toEqual({ from: 1980, to: 1990 });
        expect(s.timelineYear).toBe(1975);
    });

    it('restore dispatches to graph and pane', () => {
        buildSnapshotter({ app }).restore({ pane: 'trends', graph: { nodes: [1] } });
        expect(app._switchPane).toHaveBeenCalledWith('trends');
        expect(app.graph.restore).toHaveBeenCalledWith({ nodes: [1] });
    });

    it('restore sets the trend range back', () => {
        buildSnapshotter({ app }).restore({ trendRange: { from: '1980', to: '1990' } });
        expect(app.trends.setRange).toHaveBeenCalledWith('1980', '1990');
    });

    it('restore clears a trend range that was not set before', () => {
        app.trends.getRange.mockReturnValue({ from: 1980, to: 1990 });
        buildSnapshotter({ app }).restore({ trendRange: null });
        expect(app.trends.clearRange).toHaveBeenCalled();
    });

    it('restore leaves the chart alone when no range was set either side', () => {
        buildSnapshotter({ app }).restore({ trendRange: null });
        expect(app.trends.clearRange).not.toHaveBeenCalled();
    });

    it('restore puts the timeline back on the year it showed', () => {
        app.timeline.currentYear = 1990;
        buildSnapshotter({ app }).restore({ timelineYear: null });
        expect(app.timeline.setYear).toHaveBeenCalledWith(null);
    });

    it('undo after a filter_graph puts the timeline back', () => {
        const services = makeServices();
        app.timeline.setYear.mockImplementation((y) => { app.timeline.currentYear = y; });
        const applier = new NlqActionApplier({ handlers: buildHandlers({ app, services }), snapshotter: buildSnapshotter({ app }) });
        applier.apply([{ type: 'filter_graph', by: 'year', value: '1990' }]);
        expect(app.timeline.currentYear).toBe(1990);
        applier.undo();
        expect(app.timeline.currentYear).toBeNull();
    });
});
