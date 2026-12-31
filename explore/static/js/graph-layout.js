/**
 * Pure layout helpers for the graph view: how wide a label's box is, where a label sits, how far
 * to zoom in, how much room to leave around a fitted graph and the overlays drawn on it, and a
 * force that keeps labels from overlapping.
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
    const FIT_PADDING_SHARE = 0.08;
    const MIN_FIT_PADDING = 12;
    const MAX_FIT_PADDING = 60;
    const OVERLAY_GAP = 4;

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
     * The margin to keep around a fitted graph: 8% of the container's shorter side, between 12 and
     * 60 px. A fixed 60 px took 120 px of a landscape phone's 167 px tall graph.
     * @param {number} containerWidth
     * @param {number} containerHeight
     * @returns {number}
     */
    function fitPadding(containerWidth, containerHeight) {
        const side = Math.min(containerWidth, containerHeight) * FIT_PADDING_SHARE;
        return Math.round(Math.min(MAX_FIT_PADDING, Math.max(MIN_FIT_PADDING, side)));
    }

    /**
     * The margin that keeps an overlay drawn on the graph (the zoom controls, the legend) clear of
     * the fitted drawing: a band along the edge of the container the overlay sits against, the
     * side or the end, whichever band takes less of the container's area.
     * @param {{left:number,top:number,right:number,bottom:number}} box - the overlay's rect
     * @param {{left:number,top:number,right:number,bottom:number}} outer - the container's rect
     * @param {number} [gap=4] - the space to keep between the overlay and the drawing
     * @returns {{side:'top'|'right'|'bottom'|'left', size:number}|null} null for an overlay that
     *   is not shown (no size) or lies outside the container
     */
    function overlayMargin(box, outer, gap = OVERLAY_GAP) {
        if (!(box.right > box.left && box.bottom > box.top)) return null;
        if (box.right <= outer.left || box.left >= outer.right || box.bottom <= outer.top || box.top >= outer.bottom) {
            return null;
        }
        const width = outer.right - outer.left;
        const height = outer.bottom - outer.top;
        const left = box.right - outer.left + gap;
        const right = outer.right - box.left + gap;
        const top = box.bottom - outer.top + gap;
        const bottom = outer.bottom - box.top + gap;
        const across = left <= right ? { side: 'left', size: left } : { side: 'right', size: right };
        const along = top <= bottom ? { side: 'top', size: top } : { side: 'bottom', size: bottom };
        return across.size * height <= along.size * width ? across : along;
    }

    /**
     * A margin for each side, from one number for all four, one per axis ({x, y}), or one per side.
     * @param {number|{x:number,y:number}|{top:number,right:number,bottom:number,left:number}} padding
     * @returns {{top:number,right:number,bottom:number,left:number}}
     */
    function paddingSides(padding) {
        if (typeof padding === 'number') return { top: padding, right: padding, bottom: padding, left: padding };
        if ('x' in padding || 'y' in padding) {
            return { top: padding.y, right: padding.x, bottom: padding.y, left: padding.x };
        }
        return { top: padding.top, right: padding.right, bottom: padding.bottom, left: padding.left };
    }

    /**
     * Zoom and pan that fit the graph's bounds (labels included) into the container, centred in
     * the room the margins leave.
     * @param {{minX:number,minY:number,maxX:number,maxY:number}} bounds
     * @param {number} containerWidth
     * @param {number} containerHeight
     * @param {number|{x:number,y:number}|{top:number,right:number,bottom:number,left:number}} [padding]
     *   - the margin on every side, one per axis, or one per side (default: fitPadding for the
     *   container)
     * @returns {{k:number,x:number,y:number}}
     */
    function fitTransform(bounds, containerWidth, containerHeight, padding = fitPadding(containerWidth, containerHeight)) {
        const pad = paddingSides(padding);
        const roomWidth = Math.max(1, containerWidth - pad.left - pad.right);
        const roomHeight = Math.max(1, containerHeight - pad.top - pad.bottom);
        const graphWidth = bounds.maxX - bounds.minX || 1;
        const graphHeight = bounds.maxY - bounds.minY || 1;
        const k = Math.min(
            roomWidth / graphWidth,
            roomHeight / graphHeight,
            maxFitScale(containerWidth, containerHeight),
        );
        const centerX = (bounds.minX + bounds.maxX) / 2;
        const centerY = (bounds.minY + bounds.maxY) / 2;
        // With no room left on an axis, centre on the container rather than past its edge.
        const roomX = containerWidth - pad.left - pad.right > 0 ? pad.left + roomWidth / 2 : containerWidth / 2;
        const roomY = containerHeight - pad.top - pad.bottom > 0 ? pad.top + roomHeight / 2 : containerHeight / 2;
        return { k, x: roomX - centerX * k, y: roomY - centerY * k };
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

    window.GraphLayout = { textWidth, boxWidth, maxFitScale, fitPadding, overlayMargin, fitTransform, labelCollisionForce };
})();
