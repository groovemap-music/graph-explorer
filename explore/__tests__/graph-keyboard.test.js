import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { loadScriptDirect } from './helpers.js';

const require = createRequire(import.meta.url);

function setupDOM() {
    document.body.textContent = '';
    const container = document.createElement('div');
    container.id = 'graphContainer';
    Object.defineProperty(container, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(container);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.id = 'graphSvg';
    container.appendChild(svg);
    for (const id of ['zoomInBtn', 'zoomOutBtn', 'zoomResetBtn', 'fullscreenBtn', 'graphPlaceholder']) {
        const el = document.createElement('button');
        el.id = id;
        document.body.appendChild(el);
    }
}

describe('graph keyboard access', () => {
    let graph;

    beforeAll(() => {
        globalThis.window = globalThis;
        globalThis.d3 = require('d3');
        loadScriptDirect('graph-state.js');
        loadScriptDirect('graph-labels.js');
        loadScriptDirect('graph-layout.js');
        loadScriptDirect('graph.js');
    });

    beforeEach(() => {
        setupDOM();
        graph = new GraphVisualization('graphContainer'); // eslint-disable-line no-undef
        graph.nodes = [
            { id: 'c', name: 'Aphex Twin', type: 'artist', nodeId: '1', isCenter: true, x: 0, y: 0 },
            { id: 'a', name: 'Autechre', type: 'artist', nodeId: '2', x: 100, y: 0 },
            { id: 'r', name: 'Selected Ambient Works', type: 'release', nodeId: '3', x: 0, y: 100 },
        ];
        graph.links = [];
        graph._drawGraph();
        graph.simulation.stop();
    });

    const nodeEls = () => [...document.querySelectorAll('#graphSvg g.graph-node')];

    it('labels the svg and makes nodes focusable with a type + label name', () => {
        const svg = document.getElementById('graphSvg');
        expect(svg.getAttribute('role')).toBe('group');
        expect(svg.getAttribute('aria-label')).toMatch(/graph/i);
        const els = nodeEls();
        expect(els).toHaveLength(3);
        expect(document.querySelectorAll('#graphSvg [tabindex]').length).toBe(3);
        expect(els[0].getAttribute('tabindex')).toBe('0');
        expect(els.map(e => e.getAttribute('aria-label'))).toEqual([
            'artist: Aphex Twin', 'artist: Autechre', 'release: Selected Ambient Works',
        ]);
        expect(els.every(e => e.getAttribute('role') === 'button')).toBe(true);
    });

    it('Enter and Space open the details a click opens', () => {
        const onNodeClick = vi.fn();
        graph.onNodeClick = onNodeClick;
        const el = nodeEls()[1];
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
        expect(onNodeClick).toHaveBeenCalledTimes(2);
        expect(onNodeClick).toHaveBeenCalledWith('2', 'artist');
    });

    it('Shift+Enter explores like a double-click', () => {
        const onNodeExpand = vi.fn();
        graph.onNodeExpand = onNodeExpand;
        nodeEls()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
        expect(onNodeExpand).toHaveBeenCalledWith('Autechre', 'artist', '2');
    });

    it('arrow keys rove focus between neighbours', () => {
        const els = nodeEls();
        els[0].focus();
        els[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(document.activeElement).toBe(els[1]);
        expect(els[1].getAttribute('tabindex')).toBe('0');
        expect(els[0].getAttribute('tabindex')).toBe('-1');
        els[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        els[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        expect(document.activeElement).toBe(els[2]);
    });
});
