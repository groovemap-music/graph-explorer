/**
 * Bridges NlqActionApplier actions to the explore subsystems that carry them out.
 *
 * Each handler takes the sanitized action payload (without `type`). A handler either does what
 * its action says or THROWS with a reason a person can read: the applier turns a throw into a
 * named failure in the Ask pill. Nothing here reaches its target through `?.`, because a missing
 * target that is skipped silently is an action ticked as done that did nothing
 * (gm-graph-explorer-nufl).
 *
 * A handler that starts async work (an explore, a path search, a credits load) returns its promise:
 * the applier ticks that action only when the promise resolves, and names it as failed when it
 * rejects, so "✓ Found a path" is never shown before there is a result. A handler that has nothing
 * to wait for returns nothing.
 */

// Find Path connects these kinds of entity (the pane's type menus and catalog-api's find_path), and
// Explore centres the same kinds (catalog-api's /api/explore refuses any other type).
const PATH_TYPES = new Set(['artist', 'genre', 'label', 'style']);
const EXPLORE_TYPES = PATH_TYPES;

/**
 * Return `target[method]` bound to `target`, or throw naming the part of the page that is missing.
 */
function need(target, method, what) {
    const fn = target?.[method];
    if (typeof fn !== 'function') throw new Error(`${what} is not available on this page`);
    return fn.bind(target);
}

/** Parse a four-digit year from a filter value, or throw saying why it cannot be applied. */
function parseFilterYear(value) {
    if (Array.isArray(value)) {
        throw new Error('the graph can be shown up to one year, not between two');
    }
    const match = /^\s*(\d{4})\s*$/.exec(String(value));
    if (!match) throw new Error(`"${value}" is not a year`);
    return Number(match[1]);
}

/**
 * @param {object} deps
 * @param {object} deps.app - the ExploreApp (graph, trends, timeline, nlq, _switchPane, _loadExplore)
 * @param {object} [deps.services] - page singletons; defaults to the ones app.js, credits.js and
 *   insights.js put on `window` (pathFinder, creditsPanel, insightsPanel)
 */
export function buildHandlers({ app, services = null }) {
    const service = (name) => (services ?? globalThis.window ?? {})[name];
    const switchPane = (pane) => need(app, '_switchPane', 'Pane switching')(pane);

    return {
        switchPane: ({ pane }) => {
            switchPane(pane);
        },
        setTrendRange: ({ from, to }) => {
            need(app.trends, 'setRange', 'The Trends chart')(from, to);
        },
        filterGraph: ({ by, value }) => {
            if (by !== 'year') {
                throw new Error(`the graph can be filtered by year only, not by ${by}`);
            }
            const year = parseFilterYear(value);
            if (!app.graph?.centerName) throw new Error('there is no graph to filter yet');
            need(app.timeline, 'setYear', 'The timeline')(year);
        },
        seedGraph: ({ entities, replace }) => {
            // Each entity is explored, never drawn bare: a bare node has no releases, labels or
            // links, and an empty graph kept its invitation on top of it (gm-graph-explorer-wxdx).
            // The first entity is centred the way a search centres it; the rest are drawn beside
            // it with their own categories, linked to whatever they share with it.
            if (!entities?.length) throw new Error('no entities to add');
            const seeds = entities.filter((e) => EXPLORE_TYPES.has(e.entity_type));
            if (!seeds.length) {
                throw new Error(`Explore centres artists, genres, labels and styles, not a ${entities[0].entity_type}`);
            }
            const addRoot = need(app.graph, 'addExploreRoot', 'The graph');
            // Resolves the names that were not drawn (none when every one was).
            const addAll = (list) => Promise.all(list.map(async (e) => {
                try {
                    return (await addRoot(e.name, e.entity_type)) ? null : e.name;
                } catch (err) {
                    console.error('❌ Ask could not add to the graph', e.name, err);
                    return e.name;
                }
            })).then((names) => names.filter(Boolean));
            const refuse = (missing) => {
                if (missing.length) throw new Error(`${missing.join(', ')} could not be added`);
            };
            if (!replace && app.graph.nodes?.length) {
                return addAll(seeds).then(refuse);
            }
            const exploreFor = need(app, '_exploreFor', 'Explore');
            const [first, ...rest] = seeds;
            // The explore reports its own failure where the graph would be; the rest join only a
            // graph it drew, and only if no newer explore replaced it meanwhile.
            return Promise.resolve(exploreFor(first.name, first.entity_type)).then(async (loaded) => {
                if (!loaded) throw new Error(`nothing was drawn for ${first.name}`);
                refuse(await addAll(rest));
            });
        },
        findPath: ({ from, to, from_type, to_type }) => {
            for (const type of [from_type, to_type]) {
                if (!PATH_TYPES.has(type)) {
                    throw new Error(`Find Path connects artists, genres, labels and styles, not a ${type}`);
                }
            }
            const find = need(service('pathFinder'), 'find', 'Find Path');
            switchPane('path');
            return Promise.resolve(find({ from, to, fromType: from_type, toType: to_type })).then((outcome) => {
                if (outcome === undefined || outcome === 'found') return;
                throw new Error({
                    none: `there is no path from ${from} to ${to}`,
                    notFound: `${from} or ${to} is not in the catalog`,
                    ambiguous: 'a label name matches several labels: pick one in Find Path',
                    empty: 'both ends are needed',
                }[outcome] ?? `the path search from ${from} to ${to} failed`);
            });
        },
        showCredits: ({ name, entity_type }) => {
            // The Credits pane lists what one person is credited with. In the catalog a credited
            // person is an artist, so a label, genre, style or release has no credits page.
            if (entity_type !== 'artist') {
                throw new Error(`credits are listed for people, and ${name} is a ${entity_type}`);
            }
            const show = need(service('creditsPanel'), 'showPerson', 'The Credits pane');
            // Select the person before the pane opens, so opening it loads them and not the
            // leaderboard it shows when nobody is selected.
            const shown = show(name);
            switchPane('credits');
            return Promise.resolve(shown).then((problem) => {
                if (problem) {
                    throw new Error(problem.status === 404
                        ? `the catalog has no credits for ${name}`
                        : `the credits for ${name} could not be loaded`);
                }
            });
        },
        highlightPath: ({ nodes }) => {
            const matched = need(app.graph, 'highlightPath', 'The graph')(nodes);
            if (!matched) throw new Error('none of those nodes is on the graph');
        },
        focusNode: ({ name, entity_type }) => {
            if (!EXPLORE_TYPES.has(entity_type)) {
                throw new Error(`Explore centres artists, genres, labels and styles, not a ${entity_type}`);
            }
            return Promise.resolve(need(app, '_exploreFor', 'Explore')(name, entity_type)).then((loaded) => {
                if (!loaded) throw new Error(`nothing was drawn for ${name}`);
            });
        },
        openInsightTile: ({ tile_id }) => {
            // openTile throws for a tile it does not have, before the pane changes.
            const panel = service('insightsPanel');
            need(panel, 'openTile', 'The Insights pane')(tile_id);
            switchPane('insights');
            return Promise.resolve(need(panel, 'settled', 'The Insights pane')()).then(() => {
                if (panel.unavailable) throw new Error('GrooveMap cannot load its insights right now');
            });
        },
        suggestFollowups: ({ queries }) => {
            need(app.nlq, 'setFollowups', 'The Ask pill')(queries);
        },
    };
}

export function buildSnapshotter({ app }) {
    return {
        capture: () => ({
            pane: app.activePane,
            graph: app.graph?.snapshot?.() ?? null,
            trendRange: app.trends?.getRange?.() ?? null,
            timelineYear: app.timeline?.currentYear ?? null,
            // The search the graph answers, so Undo puts the box and the address back with it.
            search: app.currentQuery
                ? { name: app.currentQuery, type: app.searchType, id: app.currentQueryId ?? null, artist: app.currentArtist ?? null }
                : { name: null, type: null, id: null, artist: null },
        }),
        restore: (snap) => {
            if (!snap) return;
            if (snap.pane) app._switchPane?.(snap.pane);
            if (snap.graph) app.graph?.restore?.(snap.graph);
            if (snap.search) app._restoreSearch?.(snap.search);
            if (snap.trendRange) app.trends?.setRange?.(snap.trendRange.from, snap.trendRange.to);
            else if ('trendRange' in snap && app.trends?.getRange?.()) app.trends.clearRange?.();
            const year = snap.timelineYear ?? null;
            if ('timelineYear' in snap && (app.timeline?.currentYear ?? null) !== year) {
                app.timeline?.setYear?.(year);
            }
        },
    };
}
