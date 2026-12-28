// explore/static/js/nlq.js
/**
 * NLQ orchestrator: pill + suggestions + action applier.
 *
 * Kept as a thin coordinator — business logic lives in the individual
 * components imported below. The pill now owns the full conversation
 * surface (collapsed → expanded → loading → answered), so there is no
 * separate summary strip.
 */
import { NlqActionApplier } from './nlq-action-applier.js';
import { NlqPill } from './nlq-pill.js';
import { buildHandlers, buildSnapshotter } from './nlq-handlers.js';

export function initNlq({ app, apiClient, mountId = 'nlqPillMount' }) {
    const handlers = buildHandlers({ app });
    const snapshotter = buildSnapshotter({ app });
    const applier = new NlqActionApplier({ handlers, snapshotter });

    const pill = new NlqPill({
        mountId,
        fetchSuggestions: (ctx) => apiClient.fetchNlqSuggestions(ctx),
        getContext: () => ({
            pane: app.activePane || 'explore',
            focus: app.currentEntity?.name ?? null,
            focusType: app.currentEntity?.type ?? null,
        }),
        onSubmit: (query) => _submit({ query, app, apiClient, applier, pill }),
        onUndo: () => applier.undo(),
        onEntityClick: (name, type) => app._exploreFor?.(name, type),
    });
    // The suggest_followups action's target (nlq-handlers.js): the chips under the answer.
    app.nlq = { setFollowups: (queries) => pill.setFollowups(queries) };

    apiClient.checkNlqStatus().then((status) => {
        if (status && status.enabled === true) pill.mount();
    });
}

function _submit({ query, app, apiClient, applier, pill }) {
    pill.setLoading();

    // Actions arrive on their own SSE frame, ahead of the result frame, so they
    // can be applied as soon as the agent decides them. The result frame repeats
    // them for non-streaming parity, so guard against applying twice: whichever
    // frame lands first wins and its counts are what the answer reports.
    let counts = null;
    const applyOnce = (actions) => {
        if (counts) return;
        counts = applier.apply(actions || []);
    };

    apiClient.askNlqStream(
        query,
        {
            entity_id: app.currentEntity?.name ?? null,
            entity_type: app.currentEntity?.type ?? null,
        },
        () => {},
        (result) => {
            applyOnce(result.actions);
            const show = () => pill.setAnswer({
                summary: result.summary || '',
                entities: result.entities || [],
                // Use the applier's own record of what it actually applied —
                // NOT a map over the raw stream payload — or a
                // sanitizer-rejected/failed action renders as "✓ applied"
                // while simultaneously counted in "N skipped".
                appliedActions: counts.appliedActions,
                skipped: counts.skipped,
                failed: counts.failed,
                pendingActions: counts.pendingActions,
            });
            // An action that waits on a result (a path, credits, the graph) is ticked, or named as
            // failed, only once that result is in. Answers with nothing to wait for show at once.
            const answerId = show();
            if (counts.waiting) {
                counts.settled.then(() => pill.updateActions(answerId, counts));
            }
        },
        (err) => {
            console.error('❌ NLQ stream error', err);
            pill.setAnswer({
                summary: 'Request failed — please try again.',
                entities: [],
                appliedActions: counts ? counts.appliedActions : [],
                skipped: counts ? counts.skipped : 0,
                failed: counts ? counts.failed : [],
                isError: true,
            });
        },
        (actions) => applyOnce(actions),
    );
}

if (typeof window !== 'undefined') {
    window.NlqInit = initNlq;
}
