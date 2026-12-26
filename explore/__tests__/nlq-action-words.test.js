import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { describeApplied, describeFailed } from '../static/js/nlq-action-words.js';
import { NlqPill } from '../static/js/nlq-pill.js';

const E = (name) => ({ name, entity_type: 'artist' });

describe('describeApplied', () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <a class="nav-link" data-pane="insights"><span class="material-symbols-outlined">pie_chart</span>Insights</a>
            <div data-insight-tile="top_artists"><h3 class="insights-section-title">Top Artists</h3></div>`;
    });

    it('uses the pane label the visitor sees, not its id', () => {
        expect(describeApplied({ type: 'switch_pane', pane: 'insights' })).toBe('Opened Insights');
        expect(describeApplied({ type: 'switch_pane', pane: 'path' })).toBe('Opened Find Path');
    });

    it('uses the real count, singular for one', () => {
        expect(describeApplied({ type: 'seed_graph', entities: [E('a'), E('b')] })).toBe('Added 2 to the graph');
        expect(describeApplied({ type: 'seed_graph', entities: [E('a')] })).toBe('Added 1 to the graph');
        expect(describeApplied({ type: 'seed_graph', entities: [E('a')], replace: true })).toBe('Replaced the graph with 1');
        expect(describeApplied({ type: 'highlight_path', nodes: ['a'] })).toBe('Highlighted a path of 1 node');
        expect(describeApplied({ type: 'highlight_path', nodes: ['a', 'b', 'c'] })).toBe('Highlighted a path of 3 nodes');
        expect(describeApplied({ type: 'suggest_followups', queries: ['q'] })).toBe('Suggested 1 follow-up question');
        expect(describeApplied({ type: 'suggest_followups', queries: ['q', 'r'] })).toBe('Suggested 2 follow-up questions');
    });

    it('describes every other type from its own data', () => {
        expect(describeApplied({ type: 'focus_node', name: 'Kraftwerk', entity_type: 'artist' })).toBe('Focused on Kraftwerk');
        expect(describeApplied({ type: 'filter_graph', by: 'year', value: [1970, 1980] })).toBe('Filtered by year: 1970 to 1980');
        expect(describeApplied({ type: 'filter_graph', by: 'media', value: 'Vinyl' })).toBe('Filtered by format: Vinyl');
        expect(describeApplied({ type: 'find_path', from: 'A', to: 'B' })).toBe('Found a path from A to B');
        expect(describeApplied({ type: 'show_credits', name: 'Moog' })).toBe('Showed credits for Moog');
        expect(describeApplied({ type: 'open_insight_tile', tile_id: 'top_artists' })).toBe('Opened Top Artists in Insights');
        expect(describeApplied({ type: 'set_trend_range', from: '1970', to: '1990' })).toBe('Set the trend range to 1970 to 1990');
    });

    it('never shows a raw name for an unknown type, and only logs in dev', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(describeApplied({ type: 'teleport_user' })).toBe('Updated the view');
        expect(describeApplied('teleport_user')).toBe('Updated the view');
        expect(describeApplied({ type: 'constructor' })).toBe('Updated the view');
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('keeps a failure mark with words, and hides unknown failed types', () => {
        expect(describeFailed({ type: 'seed_graph', reason: 'its arguments were invalid' })).toBe(
            'Could not add to the graph (its arguments were invalid)');
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(describeFailed({ type: 'teleport_user', reason: 'not an action this page knows' })).toBe(
            'Could not update the view (not an action this page knows)');
        vi.restoreAllMocks();
    });
});

describe('answer footer', () => {
    beforeEach(() => {
        document.body.innerHTML = '<a class="nav-link" data-pane="insights">Insights</a><div id="nlqPillMount"></div>';
    });
    afterEach(() => vi.restoreAllMocks());

    it('renders words, never internal names', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const pill = new NlqPill({ mountId: 'nlqPillMount' });
        pill.mount();
        pill.expand();
        pill.setAnswer({
            summary: 's',
            entities: [],
            appliedActions: [{ type: 'switch_pane', pane: 'insights' }, { type: 'seed_graph', entities: [E('a'), E('b')] }, { type: 'mystery' }],
            skipped: 1,
            failed: [{ type: 'find_path', reason: 'its arguments were invalid' }],
        });
        const text = document.querySelector('.nlq-action-log').textContent;
        expect(text).toBe('✓ Opened Insights • ✓ Added 2 to the graph • ✓ Updated the view • ✗ Could not find a path (its arguments were invalid)');
        for (const raw of ['switch_pane', 'seed_graph', 'mystery', 'find_path']) expect(text).not.toContain(raw);
    });
});
