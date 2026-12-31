import { describe, it, expect, beforeAll } from 'vitest';
import { loadScript } from './helpers.js';

describe('GraphLayout', () => {
    let L;
    beforeAll(() => {
        loadScript('graph-layout.js');
        L = window.GraphLayout;
    });

    describe('box width from text', () => {
        it('uses the measured width over the estimate', () => {
            expect(L.textWidth('Aliases & Members (12)', 11, 131.5)).toBe(131.5);
        });

        it('estimates from the character count when nothing was measured', () => {
            expect(L.textWidth('abcd', 10)).toBeCloseTo(24);
            expect(L.textWidth(null, 10)).toBe(0);
        });

        it('makes the box wider than its text on both sides', () => {
            const text = L.textWidth('Aliases & Members (12)', 11, 140);
            expect(L.boxWidth(text)).toBeGreaterThanOrEqual(text + 20);
        });

        it('grows with a longer label and keeps a minimum for a short one', () => {
            expect(L.boxWidth(150)).toBeGreaterThan(L.boxWidth(60));
            expect(L.boxWidth(4)).toBe(44);
        });
    });

    describe('zoom from container size', () => {
        const bounds = { minX: 0, minY: 0, maxX: 330, maxY: 200 };

        it('keeps the usual ceiling on a small container', () => {
            expect(L.maxFitScale(600, 400)).toBe(1.5);
        });

        it('raises the ceiling on a big container', () => {
            expect(L.maxFitScale(2560, 1440)).toBe(4);
        });

        it('fits a small graph larger on 2560x1440 than on 768x1024', () => {
            const big = L.fitTransform(bounds, 2560, 1440);
            const tablet = L.fitTransform(bounds, 768, 1024);
            expect(big.k).toBeGreaterThan(1.5);
            expect(big.k).toBeGreaterThan(tablet.k);
        });

        it('centres the graph in the container', () => {
            const t = L.fitTransform(bounds, 2560, 1440);
            expect(165 * t.k + t.x).toBeCloseTo(1280);
            expect(100 * t.k + t.y).toBeCloseTo(720);
        });

        // A fixed 60 px margin took 120 of a landscape phone's 167 px and drew the graph at 0.2.
        it('leaves a margin in step with the container', () => {
            expect(L.fitPadding(844, 167)).toBe(13);
            expect(L.fitPadding(1440, 900)).toBe(60);
            expect(L.fitPadding(100, 100)).toBe(12);
        });

        it('fits a graph to a short container at a readable scale', () => {
            const t = L.fitTransform({ minX: 0, minY: 0, maxX: 200, maxY: 220 }, 844, 167);
            expect(t.k).toBeGreaterThan(0.6);
            expect(110 * t.k + t.y).toBeCloseTo(83.5);
        });

        it('takes a margin per axis', () => {
            const bounds = { minX: 0, minY: 0, maxX: 200, maxY: 200 };
            const t = L.fitTransform(bounds, 320, 400, { x: 64, y: 12 });
            expect(t.k).toBeCloseTo(192 / 200);
            expect(100 * t.k + t.x).toBeCloseTo(160);
        });

        it('takes a margin per side and centres the graph in the room they leave', () => {
            const bounds = { minX: 0, minY: 0, maxX: 200, maxY: 200 };
            const t = L.fitTransform(bounds, 400, 300, { top: 20, right: 20, bottom: 80, left: 20 });
            expect(t.k).toBeCloseTo(1);
            expect(100 * t.k + t.x).toBeCloseTo(200);
            expect(100 * t.k + t.y).toBeCloseTo(120);
        });

        it('never fits to a negative room', () => {
            const t = L.fitTransform({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 20, 20, 30);
            expect(t.k).toBeGreaterThan(0);
        });

        it('shrinks a graph that is wider than the container', () => {
            const t = L.fitTransform({ minX: 0, minY: 0, maxX: 2000, maxY: 400 }, 768, 1024);
            expect(t.k).toBeLessThan(0.4);
        });
    });

    describe('label collision force', () => {
        const overlaps = (a, b) =>
            a.x + a.labelBox.dx < b.x + b.labelBox.dx + b.labelBox.w &&
            b.x + b.labelBox.dx < a.x + a.labelBox.dx + a.labelBox.w &&
            a.y + a.labelBox.dy < b.y + b.labelBox.dy + b.labelBox.h &&
            b.y + b.labelBox.dy < a.y + a.labelBox.dy + a.labelBox.h;

        it('separates two release labels that sit on top of each other', () => {
            const box = { dx: -40, dy: 18, w: 80, h: 14 };
            const a = { x: 100, y: 100, labelBox: { ...box } };
            const b = { x: 110, y: 104, labelBox: { ...box } };
            expect(overlaps(a, b)).toBe(true);
            const force = L.labelCollisionForce();
            force.initialize([a, b]);
            for (let i = 0; i < 20; i++) force(0.5);
            expect(overlaps(a, b)).toBe(false);
        });

        it('leaves a pinned node where it is', () => {
            const box = { dx: -40, dy: 18, w: 80, h: 14 };
            const a = { x: 100, y: 100, fx: 100, fy: 100, labelBox: { ...box } };
            const b = { x: 105, y: 102, labelBox: { ...box } };
            const force = L.labelCollisionForce();
            force.initialize([a, b]);
            for (let i = 0; i < 20; i++) force(0.5);
            expect([a.x, a.y]).toEqual([100, 100]);
            expect(overlaps(a, b)).toBe(false);
        });

        it('does not move labels that already clear each other', () => {
            const box = { dx: -40, dy: 18, w: 80, h: 14 };
            const a = { x: 0, y: 0, labelBox: { ...box } };
            const b = { x: 300, y: 0, labelBox: { ...box } };
            const force = L.labelCollisionForce();
            force.initialize([a, b]);
            force(1);
            expect([a.x, b.x]).toEqual([0, 300]);
        });

        it('moves a label off another node\'s body', () => {
            const a = { x: 100, y: 100, bodyBox: { dx: -28, dy: -28, w: 56, h: 56 } };
            const b = { x: 100, y: 125, labelBox: { dx: -20, dy: 18, w: 40, h: 14 },
                bodyBox: { dx: -14, dy: -14, w: 28, h: 28 } };
            const hit = (l, body) => l.x + l.labelBox.dx < body.x + body.bodyBox.dx + body.bodyBox.w
                && body.x + body.bodyBox.dx < l.x + l.labelBox.dx + l.labelBox.w
                && l.y + l.labelBox.dy < body.y + body.bodyBox.dy + body.bodyBox.h
                && body.y + body.bodyBox.dy < l.y + l.labelBox.dy + l.labelBox.h;
            const force = L.labelCollisionForce();
            force.initialize([a, b]);
            for (let i = 0; i < 20; i++) force(0.5);
            expect(hit(b, a)).toBe(false);
        });

        it('ignores nodes with no label box', () => {
            const a = { x: 0, y: 0 };
            const b = { x: 0, y: 0 };
            const force = L.labelCollisionForce();
            force.initialize([a, b]);
            expect(() => force(1)).not.toThrow();
        });
    });
    describe('overlayMargin', () => {
        const outer = { left: 0, top: 0, right: 800, bottom: 600 };

        it('keeps a column on the right clear by a band down that side', () => {
            expect(L.overlayMargin({ left: 744, right: 780, top: 20, bottom: 220 }, outer)).toEqual({ side: 'right', size: 60 });
        });

        it('keeps a small box in a corner clear by the band that costs least room', () => {
            // 92 x 34 at the bottom left of a 320 x 380 graph: a 58 px strip along the bottom, not
            // a 116 px one down the left.
            const graph = { left: 0, top: 0, right: 320, bottom: 380 };
            expect(L.overlayMargin({ left: 20, right: 112, top: 326, bottom: 360 }, graph)).toEqual({ side: 'bottom', size: 58 });
        });

        it('ignores an overlay that is hidden or outside the container', () => {
            expect(L.overlayMargin({ left: 0, right: 0, top: 0, bottom: 0 }, outer)).toBeNull();
            expect(L.overlayMargin({ left: 900, right: 950, top: 20, bottom: 60 }, outer)).toBeNull();
        });
    });
});
