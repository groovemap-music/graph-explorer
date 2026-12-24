const ORDER = [
    'switch_pane',
    'set_trend_range',
    'filter_graph',
    'seed_graph',
    'find_path',
    'show_credits',
    'highlight_path',
    'focus_node',
    'open_insight_tile',
    'suggest_followups',
];

const MAX_LEN = 256;
const VALID_ENTITY_TYPES = new Set(['artist', 'label', 'genre', 'style', 'release']);
const VALID_PANES = new Set(['explore', 'trends', 'insights', 'genres', 'credits']);

function capStr(value) {
    return typeof value === 'string' ? value.slice(0, MAX_LEN) : value;
}

function sanitizeSeedGraph(action) {
    const entities = Array.isArray(action.entities) ? action.entities : [];
    const clean = entities
        .filter((e) => e && typeof e.name === 'string' && e.name.length > 0 && VALID_ENTITY_TYPES.has(e.entity_type))
        .map((e) => ({ name: capStr(e.name), entity_type: e.entity_type }));
    return { type: 'seed_graph', entities: clean, replace: !!action.replace };
}

function sanitizeSwitchPane(action) {
    if (!VALID_PANES.has(action.pane)) return null;
    return { type: 'switch_pane', pane: action.pane };
}

function sanitizeFocusNode(action) {
    if (typeof action.name !== 'string' || !VALID_ENTITY_TYPES.has(action.entity_type)) return null;
    return { type: 'focus_node', name: capStr(action.name), entity_type: action.entity_type };
}

const FILTER_DIMENSIONS = new Set(['year', 'genre', 'label', 'media']);

function cleanStrings(list) {
    return (Array.isArray(list) ? list : [])
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .map(capStr);
}

function sanitizeFilterGraph(action) {
    if (!FILTER_DIMENSIONS.has(action.by)) return null;
    const { value } = action;
    const isPair = Array.isArray(value) && value.length === 2 && value.every(Number.isInteger);
    if (!isPair && typeof value !== 'string' && !Number.isInteger(value)) return null;
    return { type: 'filter_graph', by: action.by, value: typeof value === 'string' ? capStr(value) : value };
}

function sanitizeFindPath(action) {
    if (typeof action.from !== 'string' || !action.from || typeof action.to !== 'string' || !action.to) return null;
    if (!VALID_ENTITY_TYPES.has(action.from_type) || !VALID_ENTITY_TYPES.has(action.to_type)) return null;
    return { type: 'find_path', from: capStr(action.from), to: capStr(action.to), from_type: action.from_type, to_type: action.to_type };
}

function sanitizeShowCredits(action) {
    if (typeof action.name !== 'string' || !action.name || !VALID_ENTITY_TYPES.has(action.entity_type)) return null;
    return { type: 'show_credits', name: capStr(action.name), entity_type: action.entity_type };
}

function sanitizeHighlightPath(action) {
    const nodes = cleanStrings(action.nodes);
    return nodes.length ? { type: 'highlight_path', nodes } : null;
}

function sanitizeOpenInsightTile(action) {
    if (typeof action.tile_id !== 'string' || !action.tile_id.trim()) return null;
    return { type: 'open_insight_tile', tile_id: capStr(action.tile_id) };
}

function sanitizeSetTrendRange(action) {
    if (typeof action.from !== 'string' || typeof action.to !== 'string') return null;
    return { type: 'set_trend_range', from: capStr(action.from), to: capStr(action.to) };
}

function sanitizeSuggestFollowups(action) {
    const queries = cleanStrings(action.queries);
    return queries.length ? { type: 'suggest_followups', queries } : null;
}

// Every type here has a handler in nlq-handlers.js that either does the thing or throws with a
// reason the user reads. A type with no working handler must not be listed (gm-graph-explorer-nufl).
const SANITIZERS = {
    seed_graph: sanitizeSeedGraph,
    switch_pane: sanitizeSwitchPane,
    focus_node: sanitizeFocusNode,
    highlight_path: sanitizeHighlightPath,
    filter_graph: sanitizeFilterGraph,
    find_path: sanitizeFindPath,
    show_credits: sanitizeShowCredits,
    open_insight_tile: sanitizeOpenInsightTile,
    set_trend_range: sanitizeSetTrendRange,
    suggest_followups: sanitizeSuggestFollowups,
};

export class NlqActionApplier {
    constructor({ handlers, snapshotter }) {
        this.handlers = handlers;
        this.snapshotter = snapshotter;
        this._lastSnapshot = null;
    }

    apply(rawActions) {
        const sorted = [...(rawActions || [])].sort((a, b) => {
            const ai = ORDER.indexOf(a.type);
            const bi = ORDER.indexOf(b.type);
            return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
        });

        this._lastSnapshot = this.snapshotter.capture();
        let applied = 0;
        let skipped = 0;
        // Types of actions that were ACTUALLY applied — the caller must use
        // this (not a map over the raw input) to render the "✓ applied" log,
        // or a sanitizer-rejected/failed action shows as applied while also
        // being counted as skipped (migration-regression-cu2.39).
        const appliedTypes = [];
        // The sanitized actions themselves, so the answer footer can say what each one did.
        const appliedActions = [];
        // Every action that did not apply, with the reason the user is shown. The user guide
        // promises "Unsupported actions remain visible as failures", so a failure is named, not
        // only counted.
        const failed = [];
        const fail = (type, reason) => {
            skipped += 1;
            failed.push({ type: String(type ?? 'unknown'), reason });
        };

        for (const raw of sorted) {
            const sanitizer = SANITIZERS[raw?.type];
            if (!sanitizer) {
                console.warn('🤷 unknown NLQ action type', raw?.type);
                fail(raw?.type, 'not an action this page knows');
                continue;
            }
            const clean = sanitizer(raw);
            if (!clean) {
                fail(raw.type, 'its arguments were invalid');
                continue;
            }
            const handler = this._handlerFor(clean.type);
            if (!handler) {
                fail(clean.type, 'not supported on this page');
                continue;
            }
            try {
                const { type: _type, ...payload } = clean;
                handler(payload);
                applied += 1;
                appliedTypes.push(clean.type);
                appliedActions.push(clean);
            } catch (err) {
                console.error('❌ NLQ action handler failed', clean.type, err);
                fail(clean.type, err?.message || 'it failed');
            }
        }

        return { applied, skipped, appliedTypes, appliedActions, failed };
    }

    _handlerFor(type) {
        const map = {
            switch_pane: this.handlers.switchPane,
            set_trend_range: this.handlers.setTrendRange,
            filter_graph: this.handlers.filterGraph,
            seed_graph: this.handlers.seedGraph,
            find_path: this.handlers.findPath,
            show_credits: this.handlers.showCredits,
            highlight_path: this.handlers.highlightPath,
            focus_node: this.handlers.focusNode,
            open_insight_tile: this.handlers.openInsightTile,
            suggest_followups: this.handlers.suggestFollowups,
        };
        return map[type];
    }

    undo() {
        if (this._lastSnapshot != null) {
            this.snapshotter.restore(this._lastSnapshot);
            this._lastSnapshot = null;
        }
    }
}
