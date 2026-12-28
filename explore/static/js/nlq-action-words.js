// Plain words for the Ask answer footer. The applier reports actions by internal type
// (`switch_pane`, `seed_graph`); a visitor must never read those. Each known type is described
// from the action's own data; an unknown type gets a neutral phrase (gm-graph-explorer-s094).

const NEUTRAL = 'Updated the view';
const NEUTRAL_FAILED = 'Could not update the view';

const PANE_LABELS = {
    explore: 'Explore',
    trends: 'Trends',
    path: 'Find Path',
    search: 'Search',
    insights: 'Insights',
    genres: 'Genres',
    credits: 'Credits',
    fit: 'Will it fit?',
    collection: 'Collection',
    wantlist: 'Wantlist',
    recommendations: 'Discover',
};

const FILTER_NOUN = { year: 'year', genre: 'genre', label: 'label', media: 'format' };

function count(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
}

/** The label the visitor sees for a pane: the nav link's own text, else a built-in name. */
function paneLabel(pane) {
    const link = typeof document !== 'undefined'
        ? document.querySelector(`.nav-link[data-pane="${pane}"]`)
        : null;
    // The link starts with an icon-font ligature ("pie_chart"); the label is the text after it.
    const clone = link?.cloneNode(true);
    clone?.querySelectorAll('.material-symbols-outlined').forEach((icon) => icon.remove());
    const text = clone?.textContent?.trim();
    return text || PANE_LABELS[pane] || null;
}

function tileLabel(tileId) {
    const key = String(tileId ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const tile = typeof document !== 'undefined'
        ? [...document.querySelectorAll('[data-insight-tile]')].find((t) => t.dataset.insightTile === key)
        : null;
    const text = tile?.querySelector('.insights-section-title')?.textContent?.trim();
    return text || null;
}

const DESCRIBERS = {
    switch_pane: (a) => {
        const label = paneLabel(a.pane);
        return label ? `Opened ${label}` : 'Switched view';
    },
    seed_graph: (a) => {
        const n = Array.isArray(a.entities) ? a.entities.length : 0;
        return a.replace ? `Replaced the graph with ${n}` : `Added ${n} to the graph`;
    },
    focus_node: (a) => (a.name ? `Focused on ${a.name}` : 'Focused on a node'),
    highlight_path: (a) => `Highlighted a path of ${count((a.nodes || []).length, 'node', 'nodes')}`,
    filter_graph: (a) => {
        const noun = FILTER_NOUN[a.by] || 'filter';
        const value = Array.isArray(a.value) ? `${a.value[0]} to ${a.value[1]}` : a.value;
        return `Filtered by ${noun}: ${value}`;
    },
    find_path: (a) => `Found a path from ${a.from} to ${a.to}`,
    show_credits: (a) => (a.name ? `Showed credits for ${a.name}` : 'Showed credits'),
    open_insight_tile: (a) => {
        const label = tileLabel(a.tile_id);
        return label ? `Opened ${label} in Insights` : 'Opened an Insights tile';
    },
    set_trend_range: (a) => `Set the trend range to ${a.from} to ${a.to}`,
    suggest_followups: (a) => `Suggested ${count((a.queries || []).length, 'follow-up question', 'follow-up questions')}`,
};

// Failed actions: the same wording as a sentence about what did not happen.
const FAILED = {
    switch_pane: 'Could not switch view',
    seed_graph: 'Could not add to the graph',
    focus_node: 'Could not focus on the node',
    highlight_path: 'Could not highlight the path',
    filter_graph: 'Could not filter the graph',
    find_path: 'Could not find a path',
    show_credits: 'Could not show credits',
    open_insight_tile: 'Could not open the Insights tile',
    set_trend_range: 'Could not set the trend range',
    suggest_followups: 'Could not suggest follow-up questions',
};

function warnUnknown(type) {
    const host = typeof location !== 'undefined' ? location.hostname : '';
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '') {
        console.warn('Unknown Ask action type (shown as a neutral phrase):', type);
    }
}

/** Words for an action that applied. `action` is the sanitized action, or a bare type string. */
export function describeApplied(action) {
    const a = typeof action === 'string' ? { type: action } : action || {};
    const describer = Object.hasOwn(DESCRIBERS, a.type) ? DESCRIBERS[a.type] : null;
    if (!describer) {
        warnUnknown(a.type);
        return NEUTRAL;
    }
    try {
        return describer(a);
    } catch {
        return NEUTRAL;
    }
}

// An action still waiting on its result: what is under way, never what is done.
const PENDING = {
    seed_graph: (a) => (a.replace ? 'Replacing the graph' : 'Adding to the graph'),
    focus_node: (a) => (a.name ? `Focusing on ${a.name}` : 'Focusing on a node'),
    find_path: (a) => `Looking for a path from ${a.from} to ${a.to}`,
    show_credits: (a) => (a.name ? `Opening credits for ${a.name}` : 'Opening credits'),
    open_insight_tile: () => 'Opening an Insights tile',
};

/** Words for an action that was started and has not come back yet. */
export function describePending(action) {
    const a = action || {};
    try {
        return Object.hasOwn(PENDING, a.type) ? PENDING[a.type](a) : 'Working on the view';
    } catch {
        return 'Working on the view';
    }
}

/** Words for an action that failed, with the reason the applier gave. */
export function describeFailed({ type, reason } = {}) {
    let words = Object.hasOwn(FAILED, type) ? FAILED[type] : null;
    if (!words) {
        warnUnknown(type);
        words = NEUTRAL_FAILED;
    }
    return reason ? `${words} (${reason})` : words;
}
