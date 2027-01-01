// The graph opens laid out and fitted to its box, and the legend folds into a button
// (gm-graph-explorer-e3kd, re-judge F14 and F15). Real d3 in jsdom, as graph-keyboard.test.js.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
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
    const legend = document.createElement('div');
    legend.id = 'graphLegend';
    const toggle = document.createElement('button');
    toggle.id = 'graphLegendToggle';
    toggle.setAttribute('aria-expanded', 'false');
    legend.appendChild(toggle);
    container.appendChild(legend);
}

const NODES = () => [
    { id: 'c', name: 'Radiohead', type: 'artist', nodeId: '1', isCenter: true, x: 400, y: 300, fx: 400, fy: 300 },
    { id: 'a', name: 'OK Computer', type: 'release', nodeId: '2', x: 401, y: 300 },
    { id: 'b', name: 'Kid A', type: 'release', nodeId: '3', x: 400, y: 301 },
    { id: 'l', name: 'Parlophone', type: 'label', nodeId: '4', x: 399, y: 299 },
];

describe('graph fit', () => {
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
        graph.nodes = NODES();
        graph.links = [
            { source: 'c', target: 'a' },
            { source: 'c', target: 'b' },
            { source: 'c', target: 'l' },
        ];
    });

    afterEach(() => {
        graph.simulation?.stop();
        graph.destroy();
        vi.useRealTimers();
    });

    it('runs most of the layout before the first frame and fits it at once', () => {
        graph._drawGraph();
        graph.simulation.stop();

        // Spread out from the pile the nodes started in, with the simulation mostly at rest.
        expect(graph.simulation.alpha()).toBeLessThanOrEqual(0.1);
        const a = graph.nodes.find((n) => n.id === 'a');
        expect(Math.hypot(a.x - 400, a.y - 300)).toBeGreaterThan(40);
        // Drawn where the layout put them, not at the origin.
        const placed = document.querySelector('#graphSvg g.graph-node').getAttribute('transform');
        expect(placed).toBe('translate(400,300)');
        // Fitted without waiting for the animation: the zoom is no longer 1:1 at the origin.
        const t = d3.zoomTransform(document.getElementById('graphSvg'));
        expect(t.k !== 1 || t.x !== 0 || t.y !== 0).toBe(true);
        expect(document.getElementById('graphContainer').dataset.graphLayout).toBe('running');
    });

    it('fits again once the layout settles, then says so', () => {
        vi.useFakeTimers();
        graph._drawGraph();
        graph.simulation.stop();
        const fit = vi.spyOn(graph, 'fitToView').mockReturnValue(true);
        graph.simulation.on('end')();
        expect(fit).toHaveBeenCalledWith();
        expect(graph.container.dataset.graphLayout).toBe('running');
        vi.advanceTimersByTime(600);
        expect(graph.container.dataset.graphLayout).toBe('settled');
    });

    it('keeps the zoom chosen with the + and - buttons when the layout settles', () => {
        for (const choose of ['zoomIn', 'zoomOut']) {
            graph._drawGraph();
            graph.simulation.stop();
            graph._viewMovedByUser = false;
            graph[choose]();
            expect(graph._viewMovedByUser).toBe(true);
            const fit = vi.spyOn(graph, 'fitToView');
            graph.simulation.on('end')();
            expect(fit).not.toHaveBeenCalled();
            fit.mockRestore();
        }
    });

    it('leaves a view the visitor moved alone when the layout settles', () => {
        graph._drawGraph();
        graph.simulation.stop();
        graph._viewMovedByUser = true;
        const fit = vi.spyOn(graph, 'fitToView');
        graph.simulation.on('end')();
        expect(fit).not.toHaveBeenCalled();
        expect(graph.container.dataset.graphLayout).toBe('settled');

        // Reset zoom is the visitor asking for the fit back.
        graph.zoomReset();
        expect(fit).toHaveBeenCalled();
        expect(graph._viewMovedByUser).toBe(false);
    });

    it('ignores the end of a layout a newer draw replaced', () => {
        graph._drawGraph();
        const first = graph.simulation;
        first.stop();
        const ended = first.on('end');
        graph._drawGraph();
        graph.simulation.stop();
        const fit = vi.spyOn(graph, 'fitToView');
        ended();
        expect(fit).not.toHaveBeenCalled();
        expect(graph.container.dataset.graphLayout).toBe('running');
    });

    it('bounds the work done before the first frame', () => {
        const simulation = { alpha: () => 1, tick: vi.fn() };
        graph._prewarm(simulation);
        expect(simulation.tick.mock.calls.length).toBeGreaterThan(0);
        expect(simulation.tick.mock.calls.length).toBeLessThanOrEqual(GraphVisualization.PREWARM_MAX_TICKS); // eslint-disable-line no-undef
    });

    it('owes no extra step on a normal frame, several on a slow one, a capped number, none after a pause', () => {
        const extra = (ms) => GraphVisualization.extraSteps(ms); // eslint-disable-line no-undef
        expect(extra(16.7)).toBe(0);
        expect(extra(8)).toBe(0);
        expect(extra(0)).toBe(0);
        expect(extra(50)).toBe(2);
        expect(extra(100)).toBe(5);
        expect(extra(400)).toBe(GraphVisualization.STEP_MAX_PER_FRAME); // eslint-disable-line no-undef
        expect(extra(5000)).toBe(0);
    });

    it('runs the steps a slow frame missed, but not while dragging, at rest, or on the first frame', () => {
        let t = 1000;
        const spy = vi.spyOn(performance, 'now').mockImplementation(() => t);
        const make = (over = {}) => ({ alpha: () => 0.5, alphaMin: () => 0.001, alphaTarget: () => 0, tick: vi.fn(), ...over });
        const sim = make();
        graph._lastFrameAt = undefined;
        graph._advance(sim);
        expect(sim.tick).not.toHaveBeenCalled();
        t += 16.7;
        graph._advance(sim);
        expect(sim.tick).not.toHaveBeenCalled();
        t += 100;
        graph._advance(sim);
        expect(sim.tick).toHaveBeenCalledTimes(5);

        const dragged = make({ alphaTarget: () => 0.3 });
        t += 100;
        graph._advance(dragged);
        expect(dragged.tick).not.toHaveBeenCalled();
        const rest = make({ alpha: () => 0.0005 });
        t += 100;
        graph._advance(rest);
        expect(rest.tick).not.toHaveBeenCalled();
        const resumed = make();
        t += 60000;
        graph._advance(resumed);
        expect(resumed.tick).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('keeps the zoom controls clear, by a band along the edge they sit against', () => {
        const controls = document.createElement('div');
        controls.id = 'graphControls';
        controls.getBoundingClientRect = () => ({ left: 744, right: 780, width: 36, height: 200, top: 20, bottom: 220 });
        graph.container.getBoundingClientRect = () => ({ left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 });
        document.body.appendChild(controls);
        expect(graph._fitPadding(800, 600)).toEqual({ top: 48, right: 60, bottom: 48, left: 48 });
        graph.container.getBoundingClientRect = () => ({ left: 0, right: 320, top: 0, bottom: 262, width: 320, height: 262 });
        controls.getBoundingClientRect = () => ({ left: 264, right: 300, width: 36, height: 230, top: 20, bottom: 250 });
        expect(graph._fitPadding(320, 262)).toEqual({ top: 21, right: 60, bottom: 21, left: 21 });
        // A row along the top (a short screen) is kept clear by a band along the top.
        graph.container.getBoundingClientRect = () => ({ left: 0, right: 844, top: 0, bottom: 262, width: 844, height: 262 });
        controls.getBoundingClientRect = () => ({ left: 600, right: 834, width: 234, height: 36, top: 10, bottom: 46 });
        expect(graph._fitPadding(844, 262)).toEqual({ top: 50, right: 21, bottom: 21, left: 21 });
    });

    // At 320 px the folded legend sat on a node (Firefox, test_small_screens.py).
    it('keeps the legend clear too, and ignores it while it is hidden', () => {
        const legend = document.getElementById('graphLegend');
        graph.container.getBoundingClientRect = () => ({ left: 0, right: 320, top: 100, bottom: 480, width: 320, height: 380 });
        legend.getBoundingClientRect = () => ({ left: 20, right: 112, width: 92, height: 34, top: 426, bottom: 460 });
        expect(graph._fitPadding(320, 380)).toEqual({ top: 26, right: 26, bottom: 58, left: 26 });
        legend.getBoundingClientRect = () => ({ left: 0, right: 0, width: 0, height: 0, top: 0, bottom: 0 });
        expect(graph._fitPadding(320, 380)).toEqual({ top: 26, right: 26, bottom: 26, left: 26 });
    });

    it('centres a label\'s box on the label as drawn', () => {
        graph._drawGraph();
        graph.simulation.stop();
        const release = graph.nodes.find((n) => n.id === 'a');
        const label = [...document.querySelectorAll('#graphSvg g.graph-node')]
            .find((el) => d3.select(el).datum() === release).querySelector('text.node-label');
        const textCentre = Number(label.getAttribute('dy'));
        expect(release.labelBox.dy + release.labelBox.h / 2).toBeCloseTo(textCentre);
    });

    it('opens and closes the folded legend', () => {
        const legend = document.getElementById('graphLegend');
        const toggle = document.getElementById('graphLegendToggle');
        toggle.click();
        expect(legend.classList.contains('graph-legend--open')).toBe(true);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        toggle.click();
        expect(legend.classList.contains('graph-legend--open')).toBe(false);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
    });
});
