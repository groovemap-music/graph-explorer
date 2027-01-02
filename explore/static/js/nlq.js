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

export function initNlq({ app, apiClient, auth = window.authManager, mountId = 'nlqPillMount' }) {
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
        onSubmit: (query) => _submit({ query, app, apiClient, auth, applier, pill }),
        onUndo: () => applier.undo(),
        onLogin: () => app.openSignIn?.({ focus: true }),
        onEntityClick: (name, type) => app._exploreFor?.(name, type),
    });
    // The suggest_followups action's target (nlq-handlers.js): the chips under the answer.
    app.nlq = { setFollowups: (queries) => pill.setFollowups(queries) };

    _followAccount({ auth, apiClient, pill });

    apiClient.checkNlqStatus().then((status) => {
        if (status && status.enabled === true) pill.mount();
    });
}

const LOG_IN = { kind: 'login', summary: 'Log in to ask a new question. Yours is kept here.' };
const LOG_IN_AGAIN = { kind: 'login', summary: 'Your session has ended. Log in again to ask. Your question is kept here.' };
const LOGGED_IN = { kind: 'ready', summary: 'You are logged in. Your question is kept here: send it again when you are ready.' };

/**
 * Word the refusals catalog-api answers an Ask request with, or return null for any other failure.
 *
 * 401: the question is not in the public cache and the caller is not signed in, or their session is
 * no longer valid. 429: one of three limits, which only the text of the error tells apart. The
 * text is read to choose the words here and is never shown.
 *
 * @param {ApiError|Error} err
 * @param {{wasSignedIn?: boolean}} [caller] - Whether the request carried a token
 * @returns {{kind: string, summary: string}|null}
 */
export function describeRefusal(err, { wasSignedIn = false } = {}) {
    if (err?.status === 401) return wasSignedIn ? LOG_IN_AGAIN : LOG_IN;
    if (err?.status !== 429) return null;
    const wait = err.retryAfter ? `Try again in ${_wait(err.retryAfter)}.` : null;
    if (/today's allowance/i.test(err.message)) {
        return { kind: 'limit', summary: `You have reached your daily limit of questions. ${wait ?? 'Try again tomorrow.'}` };
    }
    if (/daily question budget/i.test(err.message)) {
        return { kind: 'limit', summary: `Ask has reached its daily limit of questions for everyone. ${wait ?? 'Try again tomorrow.'}` };
    }
    // The per-minute limit ("Rate limit exceeded: 10 per 1 minute"): a daily limit it is not.
    return { kind: 'limit', summary: `Too many questions in a short time. ${wait ?? 'Try again shortly.'}` };
}

/** A wait in seconds in words, rounded up so that it is never too short. */
function _wait(seconds) {
    const plural = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
    if (seconds < 60) return plural(seconds, 'second');
    const minutes = Math.ceil(seconds / 60);
    return minutes < 60 ? plural(minutes, 'minute') : `about ${plural(Math.ceil(seconds / 3600), 'hour')}`;
}

/**
 * Keep the pill true to who is signed in. Signing in turns "log in to ask" into "send it again"; it
 * never sends the question by itself. An answer may draw on the collection of the account that asked,
 * so when that account goes, its answer goes too and a question still in flight is given back unsent.
 */
function _followAccount({ auth, apiClient, pill }) {
    auth?.onChange?.((signedIn) => {
        if (signedIn && pill.refusalKind === 'login') pill.updateLogin(LOGGED_IN);
    });
    auth?.onAccountChange?.(({ previousToken, token }) => {
        if (!previousToken || previousToken === token) return;
        if (pill.pendingQuestion) {
            const question = pill.pendingQuestion;
            apiClient.cancelNlqStream?.();
            pill.setRefusal({ ...(token ? LOGGED_IN : LOG_IN), question });
        } else if (pill.refusalKind === 'ready') {
            if (!token) pill.updateLogin(LOG_IN);
        } else if (pill.refusalKind !== 'login') {
            pill.clearAnswer();
        }
    });
}

function _submit({ query, app, apiClient, auth, applier, pill }) {
    const ask = pill.setLoading(query);
    const token = auth?.getToken?.() ?? null;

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
            if (!pill.isWaitingFor(ask)) return;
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
            if (!pill.isWaitingFor(ask)) return;
            let refusal = describeRefusal(err, { wasSignedIn: Boolean(token) });
            if (refusal) {
                // Signed in (or switched account) while the question was on its way.
                const current = auth?.getToken?.() ?? null;
                if (refusal.kind === 'login' && current && current !== token) refusal = LOGGED_IN;
                pill.setRefusal({ ...refusal, question: query });
                return;
            }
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
        (actions) => {
            if (pill.isWaitingFor(ask)) applyOnce(actions);
        },
    );
}

if (typeof window !== 'undefined') {
    window.NlqInit = initNlq;
}
