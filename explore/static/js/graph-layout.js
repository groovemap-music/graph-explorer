/**
 * Pure layout helpers for the graph view: how wide a label's box is, where a label sits, how far
 * to zoom in, and a force that keeps labels from overlapping.
 *
 * They take numbers and plain node objects (no DOM, no d3), so the sizing rules can be tested on
 * their own. graph.js passes in the width the browser measured for each label.
 */
(function initGraphLayout() {
    'use strict';

    // Average glyph width as a fraction of the font size, for when nothing was measured (no layout
    // engine). A browser always measures, so this only covers tests and detached SVG.
    const AVERAGE_GLYPH_EM = 0.6;
    const BOX_PADDING = 14;
    const MIN_BOX_WIDTH = 44;
    const MIN_ZOOM_CAP = 1.5;

    /**
     * Width of a label's text in px: the measured width when there is one, else an estimate.
     * @param {string} text
     * @param {number} fontPx
     * @param {number} [measured] - the browser's width for this text, if it gave one
     * @returns {number}
     */
    function textWidth(text, fontPx, measured) {
        if (Number.isFinite(measured) && measured > 0) return measured;
        return String(text ?? '').length * fontPx * AVERAGE_GLYPH_EM;
    }

    /**
     * Width of a box that holds a label with room to spare on each side.
     * @param {number} width - the label's text width
     * @returns {number}
     */
    function boxWidth(width) {
        return Math.max(MIN_BOX_WIDTH, Math.ceil(width + BOX_PADDING * 2));
    }

    /**
     * The most the graph may be zoomed in to fill the container. A small panel keeps the usual
     * ceiling; a larger one raises it in step with its size, so the same graph is not a small
     * cluster of tiny labels on a big screen.
     * @param {number} containerWidth
     * @param {number} containerHeight
     * @returns {number}
     */
    function maxFitScale(containerWidth, containerHeight) {
        const byWidth = containerWidth / 480;
        const byHeight = containerHeight / 360;
        return Math.max(MIN_ZOOM_CAP, Math.min(byWidth, byHeight));
    }

    /**
     * Zoom and pan that fit the graph's bounds (labels included) into the container.
     * @param {{minX:number,minY:number,maxX:number,maxY:number}} bounds
     * @param {number} containerWidth
     * @param {number} containerHeight
     * @param {number} [padding=60]
     * @returns {{k:number,x:number,y:number}}
     */
    function fitTransform(bounds, containerWidth, containerHeight, padding = 60) {
        const graphWidth = bounds.maxX - bounds.minX || 1;
        const graphHeight = bounds.maxY - bounds.minY || 1;
        const k = Math.min(
            (containerWidth - padding * 2) / graphWidth,
            (containerHeight - padding * 2) / graphHeight,
            maxFitScale(containerWidth, containerHeight),
        );
        const centerX = (bounds.minX + bounds.maxX) / 2;
        const centerY = (bounds.minY + bounds.maxY) / 2;
        return { k, x: containerWidth / 2 - centerX * k, y: containerHeight / 2 - centerY * k };
    }

    /**
     * A d3 force that pushes nodes apart until no label box overlaps another label or another
     * node's body. Each node carries `labelBox` and, for the body, `bodyBox`: {dx, dy, w, h}, the
     * box's left/top offset from the node and its size. Nodes without a box are ignored. Pinned
     * nodes (fx/fy) stay put, and the other node moves instead.
     * @param {number} [gap=3] - the space to keep between two boxes
     * @returns {function(number): void} a force, with an `initialize(nodes)` method
     */
    function labelCollisionForce(gap = 3) {
        let nodes = [];

        const pinned = (n) => n.fx != null || n.fy != null;

        // Push a and b apart along the shorter way out of the overlap of boxes boxA and boxB.
        // `shareA` is the part of the move that falls to a (the rest falls to b).
        function separate(a, boxA, b, boxB, shareA, alpha) {
            const overlapX = Math.min(a.x + boxA.dx + boxA.w, b.x + boxB.dx + boxB.w)
                - Math.max(a.x + boxA.dx, b.x + boxB.dx) + gap;
            const overlapY = Math.min(a.y + boxA.dy + boxA.h, b.y + boxB.dy + boxB.h)
                - Math.max(a.y + boxA.dy, b.y + boxB.dy) + gap;
            if (overlapX <= 0 || overlapY <= 0) return;
            let share = shareA;
            if (pinned(a) && pinned(b)) return;
            if (pinned(a)) share = 0;
            else if (pinned(b)) share = 1;
            const strength = Math.min(1, 0.5 + alpha);
            if (overlapY <= overlapX) {
                const dir = (a.y + boxA.dy) <= (b.y + boxB.dy) ? -1 : 1;
                a.y += dir * overlapY * share * strength;
                b.y -= dir * overlapY * (1 - share) * strength;
            } else {
                const dir = (a.x + boxA.dx) <= (b.x + boxB.dx) ? -1 : 1;
                a.x += dir * overlapX * share * strength;
                b.x -= dir * overlapX * (1 - share) * strength;
            }
        }

        function force(alpha) {
            for (let i = 0; i < nodes.length; i++) {
                const a = nodes[i];
                for (let j = i + 1; j < nodes.length; j++) {
                    const b = nodes[j];
                    if (a.labelBox && b.labelBox) separate(a, a.labelBox, b, b.labelBox, 0.5, alpha);
                    // A label also keeps off the other node's body: the label's owner gives way.
                    if (a.labelBox && b.bodyBox) separate(a, a.labelBox, b, b.bodyBox, 0.8, alpha);
                    if (b.labelBox && a.bodyBox) separate(b, b.labelBox, a, a.bodyBox, 0.8, alpha);
                }
            }
        }
        force.initialize = (n) => { nodes = n; };
        return force;
    }

    window.GraphLayout = { textWidth, boxWidth, maxFitScale, fitTransform, labelCollisionForce };
})();
