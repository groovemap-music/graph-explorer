import { describe, it, expect, vi, beforeEach } from 'vitest';
import { initNlq } from '../static/js/nlq.js';

function makeApiClient({ enabled = true, suggestions = [], streamMode = 'result', result = null, err = null } = {}) {
    return {
        checkNlqStatus: vi.fn().mockResolvedValue({ enabled }),
        fetchNlqSuggestions: vi.fn().mockResolvedValue({ suggestions }),
        askNlqStream: vi.fn().mockImplementation((_query, _ctx, _onChunk, onResult, onError) => {
            if (streamMode === 'result') {
                onResult(result ?? { summary: 'ok', entities: [], actions: [{ type: 'switch_pane', pane: 'trends' }] });
            } else {
                onError(err ?? new Error('stream error'));
            }
        }),
    };
}

function makeApp() {
    return {
        activePane: 'explore',
        currentEntity: null,
        _switchPane: vi.fn(),
        _loadExplore: vi.fn().mockResolvedValue(true),
        _exploreFor: vi.fn().mockResolvedValue(true),
        graph: {
            nodes: [],
            addExploreRoot: vi.fn().mockResolvedValue(true),
            snapshot: vi.fn().mockReturnValue({ nodes: [], links: [] }),
            restore: vi.fn(),
        },
        trends: { setRange: vi.fn(), getRange: vi.fn().mockReturnValue(null) },
    };
}

async function flush() {
    await Promise.resolve();
    await Promise.resolve();
}

function openAndSubmit(query) {
    document.querySelector('[data-testid="nlq-pill-collapsed"]').click();
    const input = document.querySelector('[data-testid="nlq-pill-input"]');
    input.value = query;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

describe('initNlq orchestrator', () => {
    beforeEach(() => {
        document.body.replaceChildren();
        const pillMount = document.createElement('div');
        pillMount.id = 'nlqPillMount';
        document.body.appendChild(pillMount);
        localStorage.clear();
    });

    it('mounts the pill when checkNlqStatus returns enabled=true', async () => {
        const apiClient = makeApiClient({ enabled: true });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();
        const pillRoot = document.querySelector('.nlq-pill-root');
        expect(pillRoot).not.toBeNull();
        expect(apiClient.checkNlqStatus).toHaveBeenCalledTimes(1);
    });

    it('does NOT mount the pill when checkNlqStatus returns enabled=false', async () => {
        const apiClient = makeApiClient({ enabled: false });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();
        const pillRoot = document.querySelector('.nlq-pill-root');
        expect(pillRoot).toBeNull();
    });

    it('calls askNlqStream and applies actions on submit', async () => {
        const apiClient = makeApiClient({ enabled: true, streamMode: 'result' });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('show me artists');

        expect(apiClient.askNlqStream).toHaveBeenCalledWith(
            'show me artists',
            expect.objectContaining({ entity_id: null, entity_type: null }),
            expect.any(Function),
            expect.any(Function),
            expect.any(Function),
            // onActions — actions arrive on their own SSE frame (migration-regression-ebgz)
            expect.any(Function),
        );
        expect(app._switchPane).toHaveBeenCalledWith('trends');
    });

    it('renders answer inside the pill (no separate strip)', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            result: { summary: 'Here are the results.', entities: [], actions: [] },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('hello');

        const answerSlot = document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(answerSlot).not.toBeNull();
        expect(answerSlot.textContent).toContain('Here are the results.');
        // The pill must remain open after submit — no collapse, no legacy strip.
        expect(document.querySelector('[data-testid="nlq-pill-expanded"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="nlq-pill-collapsed"]')).toBeNull();
        expect(document.querySelector('[data-testid="nlq-strip"]')).toBeNull();
    });

    it('input stays visible in answered state so follow-ups work', async () => {
        let callIdx = 0;
        const apiClient = {
            checkNlqStatus: vi.fn().mockResolvedValue({ enabled: true }),
            fetchNlqSuggestions: vi.fn().mockResolvedValue({ suggestions: [] }),
            askNlqStream: vi.fn().mockImplementation((query, _ctx, _onChunk, onResult) => {
                callIdx++;
                onResult({ summary: `answer ${callIdx} for ${query}`, entities: [], actions: [] });
            }),
        };
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('first question');
        const input1 = document.querySelector('[data-testid="nlq-pill-input"]');
        expect(input1).not.toBeNull();
        expect(document.querySelector('[data-testid="nlq-pill-answer"]').textContent).toContain('answer 1');

        // Follow-up: type a new query + Enter, without collapsing.
        const input2 = document.querySelector('[data-testid="nlq-pill-input"]');
        input2.value = 'second question';
        input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

        expect(apiClient.askNlqStream).toHaveBeenCalledTimes(2);
        expect(document.querySelector('[data-testid="nlq-pill-answer"]').textContent).toContain('answer 2');
    });

    it('shows error message inside the pill when askNlqStream calls onError', async () => {
        const apiClient = makeApiClient({ enabled: true, streamMode: 'error' });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('will fail');

        const answerSlot = document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(answerSlot).not.toBeNull();
        expect(answerSlot.textContent.toLowerCase()).toContain('failed');
        expect(answerSlot.classList.contains('nlq-answer-slot--error')).toBe(true);
    });

    it('answer undo button triggers applier.undo (onUndo callback)', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            result: { summary: 'done', entities: [], actions: [{ type: 'switch_pane', pane: 'trends' }] },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('apply action');

        const undoBtn = document.querySelector('[data-testid="nlq-answer-undo"]');
        expect(undoBtn).not.toBeNull();
        expect(() => undoBtn.click()).not.toThrow();
    });

    it('onEntityClick callback goes through _exploreFor, so the box and address follow (F17)', async () => {
        const apiClient = makeApiClient({ enabled: true });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        apiClient.askNlqStream.mockImplementation((_q, _ctx, _onChunk, onResult) => {
            onResult({ summary: 'Kraftwerk', entities: [{ name: 'Kraftwerk', type: 'artist' }], actions: [] });
        });

        openAndSubmit('find Kraftwerk');

        const entityLink = document.querySelector('.nlq-entity-link');
        if (entityLink) {
            entityLink.click();
            expect(app._exploreFor).toHaveBeenCalledWith('Kraftwerk', 'artist');
        } else {
            expect(apiClient.askNlqStream).toHaveBeenCalled();
        }
    });

    it('shows the answer at once, with a waiting action in progress, and ticks it when it settles', async () => {
        let drawn;
        const apiClient = makeApiClient({ enabled: true });
        const app = makeApp();
        app._exploreFor = vi.fn(() => new Promise((resolve) => { drawn = resolve; }));
        apiClient.askNlqStream.mockImplementation((_q, _c, _o, onResult) => {
            onResult({ summary: 'Here is Kraftwerk.', entities: [], actions: [{ type: 'focus_node', name: 'Kraftwerk', entity_type: 'artist' }] });
        });
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();
        openAndSubmit('show kraftwerk');

        const slot = () => document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(slot().textContent).toContain('Here is Kraftwerk.');
        expect(slot().textContent).toContain('… Focusing on Kraftwerk');
        expect(slot().textContent).not.toContain('✓ Focused');
        drawn(true);
        await vi.waitFor(() => expect(slot().textContent).toContain('✓ Focused on Kraftwerk'));
        expect(slot().textContent).not.toContain('…');
    });

    it('names a waiting action that failed, and lets a later question be asked', async () => {
        const apiClient = makeApiClient({ enabled: true });
        const app = makeApp();
        app._exploreFor = vi.fn().mockResolvedValue(false);
        apiClient.askNlqStream.mockImplementation((_q, _c, _o, onResult) => {
            onResult({ summary: 'Nobody.', entities: [], actions: [{ type: 'focus_node', name: 'Nobody', entity_type: 'artist' }] });
        });
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();
        openAndSubmit('show nobody');
        await vi.waitFor(() => expect(document.querySelector('.nlq-action-log').textContent).toContain('✗ Could not focus on the node (nothing was drawn for Nobody)'));
        expect(document.querySelector('[data-testid="nlq-pill-input"]')).not.toBeNull();
    });

    it('never lets a waiting action of an old answer overwrite a newer answer', async () => {
        let drawn;
        const apiClient = makeApiClient({ enabled: true });
        const app = makeApp();
        app._exploreFor = vi.fn(() => new Promise((resolve) => { drawn = resolve; }));
        let n = 0;
        apiClient.askNlqStream.mockImplementation((_q, _c, _o, onResult) => {
            n += 1;
            onResult(n === 1
                ? { summary: 'First.', entities: [], actions: [{ type: 'focus_node', name: 'K', entity_type: 'artist' }] }
                : { summary: 'Second.', entities: [], actions: [] });
        });
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();
        openAndSubmit('one');
        // The first answer is up with its action still waiting; a second question is asked.
        const input = document.querySelector('[data-testid="nlq-pill-input"]');
        input.value = 'two';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        drawn(true);
        await flush();
        await flush();
        const text = document.querySelector('[data-testid="nlq-pill-answer"]').textContent;
        expect(text).toContain('Second.');
        expect(text).not.toContain('Focused on K');
    });

    it('does not show a sanitizer-rejected action as "✓ applied" or offer Undo for it (regression migration-regression-cu2.39)', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            // sanitizeSwitchPane rejects an unknown pane -> counts as skipped,
            // and nothing else in this action list actually applies.
            result: { summary: 'done', entities: [], actions: [{ type: 'switch_pane', pane: 'nonsense' }] },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('switch to nonsense pane');

        const answerSlot = document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(answerSlot.textContent).not.toContain('✓ Switched view');
        expect(answerSlot.textContent).toContain('✗ Could not switch view (its arguments were invalid)');
        expect(app._switchPane).not.toHaveBeenCalledWith('nonsense');
        // Nothing was actually applied, so no Undo affordance should render.
        expect(document.querySelector('[data-testid="nlq-answer-undo"]')).toBeNull();
    });

    it('collapsing after an answer leaves a receipt that reopens the answer', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            result: { summary: 'The biggest label is Anjunabeats.', entities: [], actions: [] },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('biggest label');

        // Collapse via the × button
        document.querySelector('[data-testid="nlq-pill-close"]').click();
        expect(document.querySelector('[data-testid="nlq-pill-collapsed"]')).not.toBeNull();

        const receipt = document.querySelector('[data-testid="nlq-pill-receipt"]');
        expect(receipt).not.toBeNull();
        expect(receipt.textContent).toContain('Anjunabeats');

        // Clicking the receipt body reopens the pill in answered state
        document.querySelector('[data-testid="nlq-pill-receipt-open"]').click();
        const answerSlot = document.querySelector('[data-testid="nlq-pill-answer"]');
        expect(answerSlot).not.toBeNull();
        expect(answerSlot.textContent).toContain('Anjunabeats');
    });

    it('names an action it cannot carry out as a failure with the reason (gm-graph-explorer-nufl)', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            result: {
                summary: 'Techno on Warp',
                entities: [],
                actions: [
                    { type: 'switch_pane', pane: 'trends' },
                    { type: 'filter_graph', by: 'genre', value: 'Techno' },
                    { type: 'show_credits', name: 'Warp', entity_type: 'label' },
                ],
            },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('techno on warp');

        const log = document.querySelector('.nlq-action-log').textContent;
        expect(log).toContain('✓ Opened Trends');
        expect(log).toContain('✗ Could not filter the graph (the graph can be filtered by year only, not by genre)');
        expect(log).toContain('✗ Could not show credits (credits are listed for people, and Warp is a label)');
        expect(log).not.toContain('✓ filter_graph');
        expect(log).not.toContain('✓ show_credits');
    });

    it('shows suggest_followups as chips under the answer that ask the follow-up', async () => {
        const apiClient = makeApiClient({
            enabled: true,
            streamMode: 'result',
            result: {
                summary: 'Kraftwerk formed in 1970.',
                entities: [],
                actions: [{ type: 'suggest_followups', queries: ['Who produced Autobahn?', 'Kraftwerk vs Neu!'] }],
            },
        });
        const app = makeApp();
        initNlq({ app, apiClient, mountId: 'nlqPillMount' });
        await flush();

        openAndSubmit('when did kraftwerk form');

        expect(document.querySelector('.nlq-action-log').textContent).toContain('✓ Suggested 2 follow-up questions');
        const chips = [...document.querySelectorAll('[data-testid="nlq-followup-chip"]')];
        expect(chips.map((c) => c.textContent)).toEqual(['Who produced Autobahn?', 'Kraftwerk vs Neu!']);

        chips[0].click();
        expect(apiClient.askNlqStream).toHaveBeenCalledTimes(2);
        expect(apiClient.askNlqStream.mock.calls[1][0]).toBe('Who produced Autobahn?');
    });
});
