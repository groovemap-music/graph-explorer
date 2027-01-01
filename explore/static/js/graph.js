class GraphVisualization {
    // Before the first frame the layout runs until it is this calm (d3 starts at 1 and stops at
    // 0.001), for at most this many ticks and this long. 0.1 is about a hundred ticks with d3's
    // default decay.
    static PREWARM_ALPHA = 0.1;
    static PREWARM_MAX_TICKS = 300;
    static PREWARM_BUDGET_MS = 120;
    // d3 steps the layout once per animation frame, and a frame on a high-density screen can take
    // far longer than 16.7 ms to paint, so the ~230 steps left after the prewarm took seconds (over
    // 20 s on a slow runner). Each frame runs the steps it missed, one per STEP_MS elapsed since the
    // last frame, so the layout takes the same wall-clock time however slow the frames are, and
    // looks as it always did at 60 fps. A frame never runs more than STEP_MAX_PER_FRAME steps or
    // spends more than STEP_BUDGET_MS on them, and a gap longer than STEP_PAUSE_MS (a hidden tab)
    // counts as one frame: the backlog is not replayed.
    static STEP_MS = 1000 / 60;
    static STEP_MAX_PER_FRAME = 8;
    static STEP_BUDGET_MS = 8;
    static STEP_PAUSE_MS = 500;
    // A node's label is centred this far below the node's edge (dominant-baseline: central).
    static LABEL_OFFSET = 14;

    constructor(containerId) {
        this.container = document.getElementById(containerId);
        this.svg = d3.select('#graphSvg');
        this.placeholder = document.getElementById('graphPlaceholder');
        // The empty-state slot also says why a search drew nothing (showMessage); clear() puts the
        // invitation back.
        this._placeholderIcon = document.getElementById('graphPlaceholderIcon');
        this._placeholderText = document.getElementById('graphPlaceholderText');
        this._placeholderDefault = {
            icon: this._placeholderIcon?.textContent ?? '',
            text: this._placeholderText?.textContent ?? '',
        };
        // The invitation's example searches (app._runExample), and the legend, which describes
        // nodes and so has nothing to describe on an empty graph (_setEmpty).
        this._examples = document.getElementById('graphExamples');
        this._legend = document.getElementById('graphLegend');

        this._state = new window.GraphSessionState();
        this._state.exposeOn(this);
        this._events = new window.AbortController();
        this.g = null;
        this.zoom = null;

        // Callbacks
        this.onNodeClick = null;
        this.onNodeExpand = null;
        // Called with { name, candidates } when a label name matches several labels and the
        // expand cannot pick one (the app shows the candidates; picking one re-centers on it).
        this.onAmbiguousLabel = null;
        this.onExpandsComplete = null;

        // Names the Ask pill asked to highlight (lowercased), kept across re-renders of the same
        // graph and dropped when a new one is explored. The drawn selections are kept to restyle.
        this._highlight = new Set();
        this._nodeSelection = null;
        this._linkSelection = null;

        this._initSvg();
        this._initControls();
        this._initLegend();
    }

    _initSvg() {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;

        this.svg
            .attr('width', width)
            .attr('height', height)
            .attr('role', 'group')
            .attr('aria-label', 'Relationship graph. Tab to a node, arrow keys move between nodes, Enter opens details, Shift+Enter explores.');

        // Zoom behavior
        // The zoom's extent is the container, as everywhere else here (fitToView, _onResize), rather
        // than d3's default, which reads the svg's own width and height attributes.
        this.zoom = d3.zoom()
            .scaleExtent([0.1, 4])
            .extent(() => [[0, 0], [this.container.clientWidth || 1, this.container.clientHeight || 1]])
            .on('zoom', (event) => {
                this.g.attr('transform', event.transform);
                // A wheel, pinch or drag (not a fit) means the visitor chose this view: the fit that
                // follows the layout settling must not take it away from them.
                if (event.sourceEvent) this._viewMovedByUser = true;
            });

        this.svg.call(this.zoom);

        // Main group for zoom/pan
        this.g = this.svg.append('g');

        // Arrow marker for links
        this.svg.append('defs').append('marker')
            .attr('id', 'arrowhead')
            .attr('viewBox', '-0 -5 10 10')
            .attr('refX', 20)
            .attr('refY', 0)
            .attr('orient', 'auto')
            .attr('markerWidth', 6)
            .attr('markerHeight', 6)
            .append('path')
            .attr('d', 'M 0,-5 L 10,0 L 0,5')
            .style('fill', 'var(--border-color)');

        // Handle resize — store reference for cleanup
        this._resizeHandler = () => this._onResize();
        window.addEventListener('resize', this._resizeHandler, { signal: this._events.signal });
        // The container also changes size while the window does not: the details panel opens and
        // closes beside it, the timeline slides in above it, and the pane is shown again. Follow it,
        // so the drawing and the force layout's centre match what is on screen.
        if (typeof window.ResizeObserver === 'function') {
            this._resizeObserver = new window.ResizeObserver(() => this._onResize());
            this._resizeObserver.observe(this.container);
        }
    }

    _initControls() {
        const options = { signal: this._events.signal };
        document.getElementById('zoomInBtn').addEventListener('click', () => this.zoomIn(), options);
        document.getElementById('zoomOutBtn').addEventListener('click', () => this.zoomOut(), options);
        document.getElementById('zoomResetBtn').addEventListener('click', () => this.zoomReset(), options);
        document.getElementById('fullscreenBtn').addEventListener('click', () => this.toggleFullscreen(), options);

        // Escape key exits fullscreen
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.container.classList.contains('fullscreen')) {
                this.toggleFullscreen();
            }
        }, options);
    }

    // The buttons zoom through a transition, which has no sourceEvent, so the zoom handler cannot
    // tell them from a fit. Mark the view as chosen here, as a wheel or drag does.
    zoomIn() {
        this._viewMovedByUser = true;
        this.svg.transition().duration(300).call(this.zoom.scaleBy, 1.4);
    }

    zoomOut() {
        this._viewMovedByUser = true;
        this.svg.transition().duration(300).call(this.zoom.scaleBy, 0.7);
    }

    zoomReset() {
        this._viewMovedByUser = false;
        this.fitToView();
    }

    /**
     * On a narrow or short graph the legend is a button (styles.css); it opens and closes the key.
     * Wider, the button is not shown and the key is always open.
     */
    _initLegend() {
        const toggle = document.getElementById('graphLegendToggle');
        if (!toggle || !this._legend) return;
        toggle.addEventListener('click', () => {
            const open = !this._legend.classList.contains('graph-legend--open');
            this._legend.classList.toggle('graph-legend--open', open);
            toggle.setAttribute('aria-expanded', String(open));
        }, { signal: this._events.signal });
    }

    /**
     * The room to leave around the graph when fitting it: a fixed 60 px left a 167 px tall graph
     * 47 px to draw in. The zoom controls and the legend are drawn over the graph, so each is kept
     * clear too, by a band along the edge it sits against (GraphLayout.overlayMargin): at 320 px
     * the folded legend sat on a node otherwise.
     * @returns {{top:number, right:number, bottom:number, left:number}}
     */
    _fitPadding(width, height) {
        const base = GraphLayout.fitPadding(width, height);
        const pad = { top: base, right: base, bottom: base, left: base };
        if (typeof this.container.getBoundingClientRect !== 'function') return pad;
        const outer = this.container.getBoundingClientRect();
        for (const overlay of [document.getElementById('graphControls'), this._legend]) {
            if (!overlay || typeof overlay.getBoundingClientRect !== 'function') continue;
            const margin = GraphLayout.overlayMargin(overlay.getBoundingClientRect(), outer);
            if (margin) pad[margin.side] = Math.max(pad[margin.side], margin.size);
        }
        return pad;
    }

    /**
     * Zoom and pan so the whole graph, labels included, fills the container.
     * @param {{animate?: boolean}} [options] - animate: ease into the fit (default) or jump to it
     * @returns {boolean} whether a fit was applied
     */
    fitToView({ animate = true } = {}) {
        if (!this.nodes || this.nodes.length === 0) return false;
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        if (width === 0 || height === 0) return false;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        this.nodes.forEach(n => {
            const x = n.fx != null ? n.fx : n.x;
            const y = n.fy != null ? n.fy : n.y;
            if (x == null || y == null) return;
            // The label's box counts too, so a wide label at the edge is not cut off.
            const box = n.labelBox || { dx: -14, dy: -14, w: 28, h: 28 };
            minX = Math.min(minX, x + box.dx);
            minY = Math.min(minY, y + box.dy);
            maxX = Math.max(maxX, x + box.dx + box.w);
            maxY = Math.max(maxY, y + box.dy + box.h);
        });

        if (!isFinite(minX)) return false;

        const fit = GraphLayout.fitTransform({ minX, minY, maxX, maxY }, width, height, this._fitPadding(width, height));
        const transform = d3.zoomIdentity.translate(fit.x, fit.y).scale(fit.k);
        if (animate) {
            this.svg.transition().duration(500).call(this.zoom.transform, transform);
        } else {
            this.svg.call(this.zoom.transform, transform);
        }
        return true;
    }

    /**
     * Mark the graph's layout as moving or at rest, for anything that has to wait until the drawing
     * is where it will stay (the browser tests do): `running` from a draw until the layout has
     * settled and been fitted, then `settled`.
     * @param {'running'|'settled'} state
     */
    _setLayoutState(state) {
        if (this.container?.dataset) this.container.dataset.graphLayout = state;
    }

    toggleFullscreen() {
        const isFullscreen = this.container.classList.toggle('fullscreen');
        const icon = document.querySelector('#fullscreenBtn .material-symbols-outlined');
        icon.textContent = isFullscreen ? 'fullscreen_exit' : 'fullscreen';
        setTimeout(() => this._onResize(), 50);
    }

    _onResize() {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        // A hidden pane or view measures 0 x 0. Keep the last real size rather than pulling the
        // layout's centre to the corner; it is measured again when the graph is shown.
        if (width === 0 || height === 0) return;
        const oldWidth = Number(this.svg.attr('width')) || 0;
        const oldHeight = Number(this.svg.attr('height')) || 0;
        if (oldWidth === width && oldHeight === height) return;
        this.svg.attr('width', width).attr('height', height);
        // The centre node is pinned at the old centre, so the force centre alone cannot move the
        // drawing. Move the whole layout by half the change instead, in the zoom's units, so it stays
        // centred in what is left of the graph (as when the details panel opens beside it).
        const k = d3.zoomTransform(this.svg.node()).k || 1;
        const dx = (width - oldWidth) / 2 / k;
        const dy = (height - oldHeight) / 2 / k;
        (this.nodes || []).forEach(n => {
            if (n.x != null) n.x += dx;
            if (n.y != null) n.y += dy;
            if (n.fx != null) n.fx += dx;
            if (n.fy != null) n.fy += dy;
        });
        if (this.simulation) {
            this.simulation.force('center', d3.forceCenter(width / 2, height / 2));
            this._setLayoutState('running');
            this.simulation.alpha(0.3).restart();
        }
    }

    _getNodeRadius(node) {
        if (node.isCenter) return 28;
        if (node.isCategory || node.isRoot) return 22;
        if (node.isLoadMore) return 11;
        return 14;
    }

    /**
     * Set explore data (center + categories).
     * Returns a promise that resolves when all expansions are complete.
     */
    setExploreData(data) {
        // New session: invalidate any in-flight expansions from a prior call.
        const gen = ++this._generation;

        // Stop any existing simulation
        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }

        this._setEmpty(false);
        this.nodes = [];
        this.links = [];
        this.expandedCategories.clear();
        this._pendingExpands = 0;
        this._categoryMeta.clear();
        // A fresh explore session must not inherit a timeline scrub from the
        // previous session — timeline.init() resets the UI label to 'All'
        // but does not itself clear graph state (migration-regression-cu2.38).
        this.beforeYear = null;
        this._highlight = new Set();

        // Reset zoom to identity
        this.svg.call(this.zoom.transform, d3.zoomIdentity);

        const center = data.center;
        this.centerName = center.name;
        this.centerType = center.type;

        const width = this.container.clientWidth;
        const height = this.container.clientHeight;

        // Center node
        const centerNode = {
            id: `center-${center.id}`,
            name: GraphLabels.rowName(center),
            type: center.type,
            isCenter: true,
            isCategory: false,
            unnamed: !GraphLabels.hasName(center.name),
            fx: width / 2,
            fy: height / 2,
        };
        this.nodes.push(centerNode);

        // Category nodes
        const expandable = [];
        data.categories.forEach(cat => {
            const catName = GraphLabels.rowName({ name: cat.name, type: cat.category });
            const catNode = {
                id: cat.id,
                name: `${catName} (${cat.count})`,
                displayName: catName,
                type: 'category',
                isCenter: false,
                isCategory: true,
                category: cat.category,
                count: cat.count,
                parentName: center.name,
                parentType: center.type,
            };
            this.nodes.push(catNode);
            this.links.push({ source: centerNode.id, target: catNode.id });
            if (cat.count > 0) {
                expandable.push(cat);
            }
        });

        if (expandable.length === 0) {
            // Nothing to expand, render immediately
            this._render();
            return;
        }

        // Expand all categories concurrently, render once when all are done
        this._pendingExpands = expandable.length;
        expandable.forEach(cat => {
            this._expandCategory(gen, cat.id, center.name, center.type, cat.category, center.id);
        });
    }

    _reportAmbiguousLabel(data) {
        if (this.onAmbiguousLabel) this.onAmbiguousLabel(data);
    }

    async _expandCategory(gen, categoryId, parentName, parentType, category, parentId = null, stage = null) {
        if (this.expandedCategories.has(categoryId)) {
            if (gen === this._generation) {
                this._pendingExpands--;
                this._checkExpandsDone();
            }
            return;
        }
        this.expandedCategories.add(categoryId);

        try {
            const data = await window.apiClient.expand(parentName, parentType, category, 30, 0, this.beforeYear, parentId);
            // Stale response: a newer setExploreData/setBeforeYear/etc. has
            // superseded this session — discard rather than corrupt it.
            if (gen !== this._generation) return;
            if (data.ambiguous) {
                this._reportAmbiguousLabel(data);
                return;
            }
            const { children, total, limit, has_more } = data;

            // Store pagination state for this category
            this._categoryMeta.set(categoryId, {
                parentName,
                parentType,
                parentId,
                category,
                offset: children.length,
                limit,
                total,
            });

            children.forEach(child => this._addChild(categoryId, child, stage));

            if (has_more) {
                this._addLoadMoreNode(categoryId, total - children.length, stage);
            }
        } finally {
            if (gen === this._generation) {
                this._pendingExpands--;
                this._checkExpandsDone();
            }
        }
    }

    /**
     * Draw a category's child, linked to the category. A child another category drew already (a
     * release both seeded roots put out) is not drawn twice but linked to this category too, so
     * the graph shows what the roots share.
     */
    _addChild(categoryId, child, stage = null) {
        // With a stage, the child is held there and the caller adds the lot in one step (see
        // addExploreRoot): a link whose ends are still ids must never sit in the live simulation.
        const nodes = stage ? stage.nodes : this.nodes;
        const links = stage ? stage.links : this.links;
        const childId = `child-${child.type}-${child.id}`;
        const endId = (e) => (typeof e === 'object' ? e.id : e);
        const known = this.nodes.some(n => n.id === childId) || (stage && stage.nodes.some(n => n.id === childId));
        if (known) {
            const linked = (list) => list.some(l => endId(l.source) === categoryId && endId(l.target) === childId);
            if (linked(this.links) || (stage && linked(stage.links))) return;
        } else {
            nodes.push({
                id: childId,
                name: GraphLabels.rowName(child),
                type: child.type,
                isCenter: false,
                isCategory: false,
                nodeId: String(child.id),
                unnamed: !GraphLabels.hasName(child.name),
            });
        }
        links.push({ source: categoryId, target: childId });
    }

    /**
     * Add a stage's nodes and links to the live graph in one step. Another answer drawing beside this
     * one, or the user's own expand, may have drawn the same release or load-more node meanwhile:
     * that node stays single, and only the links that are new are added. A link whose end is no
     * longer on the graph is dropped, as d3 throws for a link to a node it does not have.
     */
    _mergeStage(stage) {
        const endId = (e) => (typeof e === 'object' ? e.id : e);
        const ids = new Set(this.nodes.map(n => n.id));
        for (const node of stage.nodes) {
            if (ids.has(node.id)) continue;
            ids.add(node.id);
            this.nodes.push(node);
        }
        const keys = new Set(this.links.map(l => `${endId(l.source)}\u0000${endId(l.target)}`));
        for (const link of stage.links) {
            const key = `${link.source}\u0000${link.target}`;
            if (keys.has(key) || !ids.has(link.source) || !ids.has(link.target)) continue;
            keys.add(key);
            this.links.push(link);
        }
    }

    _addLoadMoreNode(categoryId, remaining, stage = null) {
        const loadMoreId = `load-more-${categoryId}`;
        // Remove existing load-more node for this category if present
        if (!stage) {
            this.nodes = this.nodes.filter(n => n.id !== loadMoreId);
            this.links = this.links.filter(l => {
                const srcId = typeof l.source === 'object' ? l.source.id : l.source;
                const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
                return srcId !== loadMoreId && tgtId !== loadMoreId;
            });
        }

        (stage ? stage.nodes : this.nodes).push({
            id: loadMoreId,
            name: `Load ${remaining} more…`,
            type: 'load-more',
            isCenter: false,
            isCategory: false,
            isLoadMore: true,
            categoryId,
        });
        (stage ? stage.links : this.links).push({ source: categoryId, target: loadMoreId });
    }

    async _loadMoreCategory(d) {
        const gen = this._generation;
        const meta = this._categoryMeta.get(d.categoryId);
        if (!meta) return;
        if (this._loadingCategories.has(d.categoryId)) return;
        this._loadingCategories.add(d.categoryId);

        try {
            const { parentName, parentType, parentId, category, offset, limit, total } = meta;
            const data = await window.apiClient.expand(parentName, parentType, category, limit, offset, this.beforeYear, parentId ?? null);
            // Stale response: a newer session has superseded this one.
            if (gen !== this._generation) return;
            if (data.ambiguous) {
                this._reportAmbiguousLabel(data);
                return;
            }
            const { children, has_more } = data;

            // Remove the load-more node and its link
            this.nodes = this.nodes.filter(n => n.id !== d.id);
            this.links = this.links.filter(l => {
                const srcId = typeof l.source === 'object' ? l.source.id : l.source;
                const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
                return srcId !== d.id && tgtId !== d.id;
            });

            // Append new child nodes
            children.forEach(child => this._addChild(d.categoryId, child));

            // Update category label to reflect loaded count
            const catNode = this.nodes.find(n => n.id === d.categoryId);
            if (catNode) {
                const newOffset = offset + children.length;
                this._categoryMeta.set(d.categoryId, { ...meta, offset: newOffset });
                catNode.name = `${catNode.displayName || catNode.name.replace(/ \(\d+(?:\s*\/\s*\d+)?\)$/, '')} (${newOffset} / ${total})`;
            }

            if (has_more) {
                const remaining = Math.max(0, (total || 0) - (offset + children.length));
                this._addLoadMoreNode(d.categoryId, remaining);
            }

            this._render();
        } finally {
            this._loadingCategories.delete(d.categoryId);
        }
    }

    _checkExpandsDone() {
        if (this._pendingExpands <= 0) {
            this._pendingExpands = 0;
            this._render();
            if (this.onExpandsComplete) {
                this.onExpandsComplete();
            }
        }
    }

    /**
     * Draw the graph. A failure inside the draw is reported to the user rather
     * than thrown: the explore loader waits on onExpandsComplete, which is only
     * reached if this returns, so a throw here would leave the spinner up.
     */
    _render() {
        try {
            this._drawGraph();
        } catch (err) {
            console.error('Graph render failed', err);
            this._showErrorToast("Couldn't draw the graph. Try the search again.");
        }
    }

    _showErrorToast(message) {
        const toast = document.getElementById('shareToast');
        const msg = document.getElementById('shareToastMsg');
        if (toast && msg) {
            msg.textContent = message;
            toast.classList.add('show');
            setTimeout(() => toast.classList.remove('show'), 5000);
        }
    }

    _drawGraph() {
        // Cancel any pending debounced render
        if (this._renderTimeout) {
            clearTimeout(this._renderTimeout);
            this._renderTimeout = null;
        }

        // Stop old simulation
        if (this.simulation) {
            this.simulation.stop();
        }

        // The empty-state invitation belongs to an empty graph only. Whatever drew these nodes
        // (an explore, an Ask answer, an undo), it must not sit on top of them.
        this._setEmpty(this.nodes.length === 0);

        const width = this.container.clientWidth;
        const height = this.container.clientHeight;

        // Clear previous elements
        this.g.selectAll('*').remove();

        // Create fresh link/node data copies for D3
        // (D3 mutates these objects, so use the existing arrays directly)
        this.simulation = d3.forceSimulation(this.nodes)
            .force('link', d3.forceLink(this.links).id(d => d.id).distance(d => {
                if (d.source.isCenter || d.target.isCenter || d.source.isRoot || d.target.isRoot) return 120;
                if (d.source.isCategory || d.target.isCategory) return 80;
                return 60;
            }))
            .force('charge', d3.forceManyBody().strength(d => {
                if (d.isCenter) return -400;
                if (d.isCategory || d.isRoot) return -200;
                return -80;
            }))
            .force('center', d3.forceCenter(width / 2, height / 2))
            .force('collision', d3.forceCollide().radius(d => this._getNodeRadius(d) + 5))
            .force('labels', GraphLayout.labelCollisionForce());
        // Hold the layout until the labels are measured below: the label force needs their boxes.
        this.simulation.stop();
        this._setLayoutState('running');
        this._viewMovedByUser = false;

        // Links
        const link = this.g.append('g')
            .selectAll('line')
            .data(this.links)
            .join('line')
            .attr('class', d => {
                let cls = 'link';
                if (d.compareStatus === 'only_a') cls += ' link-only-a';
                else if (d.compareStatus === 'only_b') cls += ' link-only-b';
                return cls;
            })
            .attr('stroke-width', 1);

        // Node groups
        const node = this.g.append('g')
            .selectAll('g')
            .data(this.nodes)
            .join('g')
            .style('cursor', 'pointer')
            .attr('class', 'graph-node')
            .attr('role', 'button')
            .attr('tabindex', (d, i) => i === 0 ? '0' : '-1')
            .attr('aria-label', d => this._nodeAriaLabel(d))
            .call(d3.drag()
                .on('start', (event, d) => this._dragStarted(event, d))
                .on('drag', (event, d) => this._dragged(event, d))
                .on('end', (event, d) => this._dragEnded(event, d)))
            .on('click', (event, d) => this._onNodeClicked(event, d))
            .on('dblclick', (event, d) => this._onNodeDblClicked(event, d))
            .on('keydown', (event, d) => this._onNodeKeydown(event, d));

        // Node shapes
        const self = this;
        node.each(function(d) {
            const el = d3.select(this);
            const radius = d.isCenter ? 28 : (d.isCategory || d.isRoot) ? 22 : 14;

            if (d.isCategory) {
                el.append('rect')
                    .attr('x', -radius)
                    .attr('y', -radius * 0.7)
                    .attr('width', radius * 2)
                    .attr('height', radius * 1.4)
                    .attr('rx', 6)
                    .attr('ry', 6)
                    .attr('fill', 'var(--node-category)')
                    .attr('stroke', 'var(--node-stroke)')
                    .attr('stroke-width', 1.5);
            } else if (d.isLoadMore) {
                const w = 56, h = 22;
                el.append('rect')
                    .attr('x', -w / 2)
                    .attr('y', -h / 2)
                    .attr('width', w)
                    .attr('height', h)
                    .attr('rx', 11)
                    .attr('ry', 11)
                    .attr('fill', 'var(--node-load-more)')
                    .attr('stroke', 'var(--node-load-more-border)')
                    .attr('stroke-width', 1.5)
                    .attr('stroke-dasharray', '4 2');
            } else {
                const circle = el.append('circle')
                    .attr('r', radius)
                    .attr('fill', d.isCenter ? 'var(--node-' + d.type + ')' :
                        d.type === 'artist' ? 'var(--node-artist)' :
                        d.type === 'release' ? 'var(--node-release)' :
                        d.type === 'label' ? 'var(--node-label)' :
                        d.type === 'genre' || d.type === 'style' ? 'var(--node-genre)' : 'var(--text-muted)')
                    .attr('stroke', (d.isCenter || d.isRoot) ? 'var(--node-stroke)' : 'var(--node-stroke-soft)')
                    .attr('stroke-width', d.isCenter ? 3 : d.isRoot ? 2 : 1);

                // Comparison mode styling
                if (d.compareStatus === 'only_a') {
                    circle
                        .attr('opacity', 0.4)
                        .attr('stroke', 'var(--compare-a)')
                        .attr('stroke-width', 2)
                        .attr('stroke-dasharray', '4 2');
                } else if (d.compareStatus === 'only_b') {
                    circle
                        .attr('stroke', 'var(--compare-b)')
                        .attr('stroke-width', 2.5)
                        .attr('filter', 'drop-shadow(0 0 4px var(--compare-b))');
                }
            }
        });

        // Tooltips (SVG native — shown on hover by browser)
        node.append('title').text(d => {
            const label = GraphLabels.nodeName(d);
            if (d.isCenter) return `${label} [${d.type}]`;
            if (d.isCategory) return `${label}\n${d.count || 0} items`;
            if (d.isLoadMore) return `${label}\nClick to load more`;
            const explorableTypes = ['artist', 'genre', 'label', 'style'];
            const hints = ['Click for details'];
            if (explorableTypes.includes(d.type) && !d.unnamed) hints.push('double-click to explore');
            let suffix = '';
            if (d.unnamed && d.nodeId) suffix += `\nID ${d.nodeId}`;
            if (d.compareStatus === 'only_a') suffix += '\n(Year A only)';
            else if (d.compareStatus === 'only_b') suffix += '\n(Year B only)';
            return `${label} [${d.type}]\n${hints.join(', ')}${suffix}`;
        });

        this._nodeSelection = node;
        this._linkSelection = link;
        if (this._highlight.size) this._applyHighlight();

        // Labels
        node.append('text')
            .attr('class', 'node-label')
            .attr('dy', d => (d.isCategory || d.isLoadMore) ? 0 : this._getNodeRadius(d) + GraphVisualization.LABEL_OFFSET)
            .text(d => {
                const name = GraphLabels.nodeName(d);
                if (d.isLoadMore) return name.length > 18 ? name.substring(0, 16) + '…' : name;
                return name.length > 20 ? name.substring(0, 18) + '...' : name;
            })
            .style('font-size', d => d.isCenter ? '13px' : (d.isCategory || d.isLoadMore) ? '11px' : '10px')
            .style('font-weight', d => (d.isCenter || d.isRoot) ? '700' : '400')
            .style('fill', d => d.isLoadMore ? 'var(--node-load-more-text)' : d.isCategory ? 'var(--node-category-ink)' : null);

        // Size each box from its label's measured width, and record the label's footprint for the
        // collision force and the fit. The browser measures; with no layout engine the helper
        // estimates from the character count.
        node.each(function(d) {
            const el = d3.select(this);
            const textEl = el.select('text.node-label');
            const textNode = textEl.node && textEl.node();
            const fontPx = d.isCenter ? 13 : (d.isCategory || d.isLoadMore) ? 11 : 10;
            const measured = textNode && typeof textNode.getComputedTextLength === 'function'
                ? textNode.getComputedTextLength() : undefined;
            const tw = GraphLayout.textWidth(textNode ? textNode.textContent : '', fontPx, measured);
            if (d.isCategory || d.isLoadMore) {
                const w = GraphLayout.boxWidth(tw);
                const h = d.isCategory ? 30.8 : 22;
                el.select('rect').attr('x', -w / 2).attr('width', w);
                d.labelBox = { dx: -w / 2, dy: -h / 2, w, h };
            } else {
                // Centred on the text as drawn (dy above): a box starting at the node's edge + 4 sat
                // up to 3 px above it, so the force let the text's lower part touch the next node.
                const h = fontPx + 4;
                d.labelBox = { dx: -tw / 2, dy: self._getNodeRadius(d) + GraphVisualization.LABEL_OFFSET - h / 2, w: tw, h };
            }
            const r = self._getNodeRadius(d);
            d.bodyBox = (d.isCategory || d.isLoadMore)
                ? { dx: d.labelBox.dx, dy: d.labelBox.dy, w: d.labelBox.w, h: d.labelBox.h }
                : { dx: -r, dy: -r, w: r * 2, h: r * 2 };
        });

        // Simulation tick
        const place = () => {
            link
                .attr('x1', d => d.source.x)
                .attr('y1', d => d.source.y)
                .attr('x2', d => d.target.x)
                .attr('y2', d => d.target.y);

            node.attr('transform', d => `translate(${d.x},${d.y})`);
        };
        this.simulation.on('tick', () => {
            this._advance(this.simulation);
            place();
        });

        // Run most of the layout before the first frame and fit what it gives, so the graph opens
        // spread out and sized to its box. It used to open as a small cluster at 1:1, with labels on
        // top of each other, and was only fitted once the animation had run to rest seconds later.
        this._prewarm(this.simulation);
        place();
        this.fitToView({ animate: false });

        // Auto-fit graph to view once simulation settles, unless the visitor has moved the view since.
        const simulation = this.simulation;
        this.simulation.on('end', () => {
            if (simulation !== this.simulation) return;
            if (this._viewMovedByUser || !this.fitToView()) {
                this._setLayoutState('settled');
                return;
            }
            // The fit eases in over 500 ms; the layout is at rest once that is done.
            setTimeout(() => {
                if (simulation === this.simulation) this._setLayoutState('settled');
            }, 550);
        });
        this.simulation.restart();
    }

    /**
     * Tick a stopped simulation until it has mostly settled (alpha under 0.1, about a hundred ticks)
     * or a frame budget is spent, whichever comes first, so a big graph never holds the page up.
     * @param {object} simulation - a stopped d3 force simulation
     */
    _prewarm(simulation) {
        if (typeof simulation.tick !== 'function') return;
        const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        const { PREWARM_ALPHA, PREWARM_MAX_TICKS, PREWARM_BUDGET_MS } = GraphVisualization;
        const deadline = now() + PREWARM_BUDGET_MS;
        for (let i = 0; i < PREWARM_MAX_TICKS && simulation.alpha() > PREWARM_ALPHA && now() < deadline; i++) {
            simulation.tick();
        }
    }

    /**
     * How many extra layout steps this frame owes (d3 has already run one): one per STEP_MS that
     * passed since the previous frame, none for a normal frame, none after a long pause.
     * @param {number} elapsedMs - time since the previous frame
     * @returns {number}
     */
    static extraSteps(elapsedMs) {
        const { STEP_MS, STEP_MAX_PER_FRAME, STEP_PAUSE_MS } = GraphVisualization;
        if (!(elapsedMs > 0) || elapsedMs > STEP_PAUSE_MS) return 0;
        return Math.min(STEP_MAX_PER_FRAME, Math.max(0, Math.round(elapsedMs / STEP_MS) - 1));
    }

    /**
     * Run the layout steps a slow frame missed, so how long the layout takes to settle depends on
     * the clock, not on how long each frame takes to paint.
     * @param {object} simulation - the running d3 force simulation
     */
    _advance(simulation) {
        const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
        const start = now();
        const elapsed = this._lastFrameAt === undefined ? 0 : start - this._lastFrameAt;
        this._lastFrameAt = start;
        if (!simulation || typeof simulation.tick !== 'function' || typeof simulation.alphaMin !== 'function') return;
        // A drag holds the layout warm on purpose (alphaTarget): leave its pace alone.
        if (typeof simulation.alphaTarget === 'function' && simulation.alphaTarget() > 0) return;
        const steps = GraphVisualization.extraSteps(elapsed);
        const deadline = start + GraphVisualization.STEP_BUDGET_MS;
        for (let i = 0; i < steps && simulation.alpha() >= simulation.alphaMin() && now() < deadline; i++) {
            simulation.tick();
        }
    }

    _dragStarted(event, d) {
        if (!event.active) this.simulation.alphaTarget(0.3).restart();
        d.fx = d.x;
        d.fy = d.y;
    }

    _dragged(event, d) {
        d.fx = event.x;
        d.fy = event.y;
    }

    _dragEnded(event, d) {
        if (!event.active) this.simulation.alphaTarget(0);
        if (!d.isCenter) {
            d.fx = null;
            d.fy = null;
        }
    }

    _onNodeClicked(event, d) {
        event.stopPropagation();
        if (d.isCategory) return;

        if (d.isLoadMore) {
            if (!this.compareMode) {
                this._loadMoreCategory(d);
            }
            return;
        }

        if (this.onNodeClick) {
            const nodeId = d.nodeId || d.name;
            this.onNodeClick(nodeId, d.type);
        }
    }

    // Accessible name: what the node is, then its label ("artist: Aphex Twin").
    _nodeAriaLabel(d) {
        const label = GraphLabels.nodeName(d);
        if (d.isCategory) return `Category: ${label}, ${d.count || 0} items`;
        if (d.isLoadMore) return `${label}, load more`;
        return `${d.type || 'node'}: ${label}`;
    }

    // Keyboard parity with the mouse. Enter/Space open the details a click opens (or load more);
    // Shift+Enter explores like a double-click. Tab order is roving: one node is tabbable and the
    // arrow keys (plus Home/End) move between nodes, so a large graph is one tab stop.
    _onNodeKeydown(event, d) {
        const key = event.key;
        if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
            event.preventDefault();
            if (key === 'Enter' && event.shiftKey) this._onNodeDblClicked(event, d);
            else this._onNodeClicked(event, d);
            return;
        }
        const dirs = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
        let target = null;
        if (dirs[key]) {
            target = this._nearestNode(d, dirs[key]);
        } else if (key === 'Home') {
            target = this.nodes[0];
        } else if (key === 'End') {
            target = this.nodes[this.nodes.length - 1];
        } else {
            return;
        }
        event.preventDefault();
        if (target) this._focusNode(target);
    }

    // The closest node whose direction from `from` lies within 60 degrees of `dir`.
    _nearestNode(from, dir) {
        let best = null;
        let bestScore = Infinity;
        for (const n of this.nodes) {
            if (n === from) continue;
            const dx = (n.x || 0) - (from.x || 0);
            const dy = (n.y || 0) - (from.y || 0);
            const dist = Math.hypot(dx, dy) || 1e-6;
            if ((dx * dir[0] + dy * dir[1]) / dist < 0.5) continue;
            if (dist < bestScore) { bestScore = dist; best = n; }
        }
        return best;
    }

    _focusNode(d) {
        if (!this._nodeSelection) return;
        this._nodeSelection.attr('tabindex', n => n === d ? '0' : '-1');
        this._nodeSelection.filter(n => n === d).each(function() {
            if (this.focus) this.focus();
        });
    }

    _onNodeDblClicked(event, d) {
        event.stopPropagation();
        event.preventDefault();
        // A nameless node has no name to explore by, so double-click does nothing.
        if (d.isCategory || d.isCenter || d.unnamed) return;

        if (this.onNodeExpand) {
            this.onNodeExpand(d.name, d.type, d.nodeId);
        }
    }

    clear() {
        this.nodes = [];
        this.links = [];
        this._highlight = new Set();
        this._nodeSelection = null;
        this._linkSelection = null;
        this.expandedCategories.clear();
        this._categoryMeta.clear();
        this.g.selectAll('*').remove();
        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }
        // Keep the resize handler registered — it is only set up once in the
        // constructor, and subsequent setExploreData / restoreSnapshot calls
        // do not re-register it.  Removing it here would leave the graph
        // unresponsive to window resizes after a clear() + reload cycle.
        this._setPlaceholder(this._placeholderDefault.icon, this._placeholderDefault.text, false);
        this._setEmpty(true);
    }

    /**
     * Empty the graph and say why in the placeholder slot, e.g. that no artist has the searched
     * name or that the catalog cannot be reached. The next clear() restores the invitation.
     * @param {string} text - The sentence to show
     * @param {string} [icon] - A Material Symbols ligature for the slot's icon
     */
    showMessage(text, icon = 'search_off') {
        this.clear();
        this._setPlaceholder(icon, text, true);
    }

    _setPlaceholder(icon, text, isMessage) {
        if (this._placeholderIcon) this._placeholderIcon.textContent = icon;
        if (this._placeholderText) this._placeholderText.textContent = text;
        this.placeholder.classList.toggle('graph-placeholder-message', isMessage);
        // The examples belong to the invitation. Under "no artist named ..." or "cannot reach the
        // catalog" they would read as the answer to the search that failed.
        this._examples?.classList.toggle('hidden', isMessage);
    }

    /**
     * An empty graph shows the invitation (or the message saying why it is empty) and no legend;
     * a drawn one shows the legend and no invitation.
     * @param {boolean} empty
     */
    _setEmpty(empty) {
        this.placeholder.classList.toggle('hidden', !empty);
        this._legend?.classList.toggle('hidden', empty);
    }

    destroy() {
        this._state.invalidate();
        this._events.abort();
        this._resizeObserver?.disconnect();
        this._resizeObserver = null;
        clearTimeout(this._renderTimeout);
        this._renderTimeout = null;
        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }
    }

    /**
     * Restore graph state from a snapshot node list and center.
     * @param {Array<{id: string, type: string}>} snapshotNodes
     * @param {{id: string, type: string}} center
     */
    restoreSnapshot(snapshotNodes, center) {
        // New session: invalidate any in-flight expansions from a prior call.
        ++this._generation;
        this._highlight = new Set();

        if (this.simulation) {
            this.simulation.stop();
            this.simulation = null;
        }

        this._setEmpty(false);
        this.nodes = [];
        this.links = [];
        this.expandedCategories.clear();
        this._pendingExpands = 0;
        this._categoryMeta.clear();
        // Same stale-filter leak as setExploreData (migration-regression-cu2.38):
        // a snapshot restore must not carry over a beforeYear scrubbed
        // during the prior session.
        this.beforeYear = null;

        this.svg.call(this.zoom.transform, d3.zoomIdentity);

        this.centerName = center.id;
        this.centerType = center.type;

        const width = this.container.clientWidth;
        const height = this.container.clientHeight;

        const centerNode = {
            id: `snapshot-center-${center.id}`,
            name: center.id,
            type: center.type,
            isCenter: true,
            isCategory: false,
            fx: width / 2,
            fy: height / 2,
        };
        this.nodes.push(centerNode);

        snapshotNodes.forEach(n => {
            if (n.id === center.id && n.type === center.type) return;
            const nodeId = `snapshot-${n.type}-${n.id}`;
            this.nodes.push({
                id: nodeId,
                name: n.id,
                type: n.type,
                isCenter: false,
                isCategory: false,
                nodeId: n.id,
            });
            this.links.push({ source: centerNode.id, target: nodeId });
        });

        this._render();
    }

    /**
     * Set the before_year filter and re-fetch all expanded categories.
     * @param {number|null} year - Year to filter to, or null to clear
     */
    async setBeforeYear(year) {
        // New session: invalidate any in-flight expansions from a prior call.
        const gen = ++this._generation;
        this.beforeYear = year;

        // Re-expand all categories with the new year filter
        if (!this.centerName || !this.centerType) return;

        // Store current category metadata before clearing
        const categories = [];
        for (const [catId, meta] of this._categoryMeta.entries()) {
            categories.push({ catId, ...meta });
        }

        if (categories.length === 0) {
            this._render();
            if (this.onExpandsComplete) this.onExpandsComplete();
            return;
        }

        // Clear child nodes and load-more nodes, keep the center, seeded roots and category nodes
        this.nodes = this.nodes.filter(n => n.isCenter || n.isRoot || n.isCategory);
        this.links = this.links.filter(l => {
            const srcId = typeof l.source === 'object' ? l.source.id : l.source;
            const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
            // Keep links between the nodes kept (center or root to category)
            const srcNode = this.nodes.find(n => n.id === srcId);
            const tgtNode = this.nodes.find(n => n.id === tgtId);
            return srcNode && tgtNode;
        });

        // Reset expand state and clear stale metadata
        this.expandedCategories.clear();
        this._categoryMeta.clear();
        this._pendingExpands = categories.length;

        if (this._pendingExpands === 0) {
            this._render();
            if (this.onExpandsComplete) this.onExpandsComplete();
            return;
        }

        for (const cat of categories) {
            this._expandCategoryFiltered(gen, cat.catId, cat.parentName, cat.parentType, cat.category, cat.parentId ?? null);
        }
    }

    async _expandCategoryFiltered(gen, categoryId, parentName, parentType, category, parentId = null) {
        this.expandedCategories.add(categoryId);
        try {
            const data = await window.apiClient.expand(parentName, parentType, category, 30, 0, this.beforeYear, parentId);
            // Stale response: a newer session has superseded this one.
            if (gen !== this._generation) return;
            if (data.ambiguous) {
                this._reportAmbiguousLabel(data);
                return;
            }
            const { children, total, limit, has_more } = data;

            this._categoryMeta.set(categoryId, {
                parentName, parentType, parentId, category,
                offset: children.length, limit, total,
            });

            // Update category label with filtered count
            const catNode = this.nodes.find(n => n.id === categoryId);
            if (catNode) {
                catNode.name = `${catNode.displayName} (${total})`;
                catNode.count = total;
            }

            children.forEach(child => this._addChild(categoryId, child));

            if (has_more) {
                this._addLoadMoreNode(categoryId, total - children.length);
            }
        } finally {
            if (gen === this._generation) {
                this._pendingExpands--;
                this._checkExpandsDone();
            }
        }
    }

    /**
     * Enter comparison mode: fetch data for two years and render overlay diff.
     * @param {number} yearA - Earlier year
     * @param {number} yearB - Later year
     */
    async setCompareYears(yearA, yearB) {
        // New session: invalidate any in-flight expansions from a prior call.
        const gen = ++this._generation;
        this.compareMode = true;
        this.compareYearA = yearA;
        this.compareYearB = yearB;
        this.beforeYear = null; // Compare mode uses its own state

        if (!this.centerName || !this.centerType) return;

        // Collect categories to compare
        const categories = [];
        for (const [catId, meta] of this._categoryMeta.entries()) {
            categories.push({ catId, ...meta });
        }

        if (categories.length === 0) {
            this._render();
            if (this.onExpandsComplete) this.onExpandsComplete();
            return;
        }

        // Clear child nodes, keep the center, seeded roots and category nodes
        this.nodes = this.nodes.filter(n => n.isCenter || n.isRoot || n.isCategory);
        this.links = this.links.filter(l => {
            const srcId = typeof l.source === 'object' ? l.source.id : l.source;
            const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
            const srcNode = this.nodes.find(n => n.id === srcId);
            const tgtNode = this.nodes.find(n => n.id === tgtId);
            return srcNode && tgtNode;
        });

        this.expandedCategories.clear();
        this._categoryMeta.clear();

        // Fetch and diff each category
        this._pendingExpands = categories.length;

        if (this._pendingExpands === 0) {
            this._render();
            if (this.onExpandsComplete) this.onExpandsComplete();
            return;
        }

        for (const cat of categories) {
            this._fetchComparisonData(gen, cat.catId, cat.parentName, cat.parentType, cat.category, cat.parentId ?? null);
        }
    }

    /**
     * Fetch data for both years and diff, then insert merged nodes.
     */
    async _fetchComparisonData(gen, categoryId, parentName, parentType, category, parentId = null) {
        this.expandedCategories.add(categoryId);
        try {
            // Parallel fetch for both years
            let dataA, dataB;
            try {
                [dataA, dataB] = await Promise.all([
                    window.apiClient.expand(parentName, parentType, category, 30, 0, this.compareYearA, parentId),
                    window.apiClient.expand(parentName, parentType, category, 30, 0, this.compareYearB, parentId),
                ]);
            } catch {
                // Show toast and abort
                const toast = document.getElementById('shareToast');
                const msg = document.getElementById('shareToastMsg');
                if (toast && msg) {
                    msg.textContent = 'Comparison failed — falling back to single year';
                    toast.classList.add('show');
                    setTimeout(() => toast.classList.remove('show'), 3000);
                }
                return;
            }

            // Stale response: a newer session has superseded this one.
            if (gen !== this._generation) return;
            if (dataA.ambiguous || dataB.ambiguous) {
                this._reportAmbiguousLabel(dataA.ambiguous ? dataA : dataB);
                return;
            }

            // Build lookup maps keyed by composite type:id
            const mapA = new Map();
            for (const child of dataA.children) {
                mapA.set(`${child.type}:${child.id}`, child);
            }
            const mapB = new Map();
            for (const child of dataB.children) {
                mapB.set(`${child.type}:${child.id}`, child);
            }

            // Compute diff sets
            const allKeys = new Set([...mapA.keys(), ...mapB.keys()]);

            // Update category label with diff counts
            const catNode = this.nodes.find(n => n.id === categoryId);
            if (catNode) {
                catNode.name = `${catNode.displayName} (${dataA.total} → ${dataB.total})`;
                catNode.count = dataB.total;
            }

            // Store pagination metadata (use yearB totals for display)
            this._categoryMeta.set(categoryId, {
                parentName, parentType, parentId, category,
                offset: allKeys.size, limit: 30, total: dataB.total,
            });

            for (const key of allKeys) {
                const inA = mapA.has(key);
                const inB = mapB.has(key);
                const child = inB ? mapB.get(key) : mapA.get(key);
                const childId = `child-${child.type}-${child.id}`;

                if (this.nodes.find(n => n.id === childId)) continue;

                const compareStatus = (inA && inB) ? 'both' : inA ? 'only_a' : 'only_b';

                this.nodes.push({
                    id: childId,
                    name: GraphLabels.rowName(child),
                    type: child.type,
                    isCenter: false,
                    isCategory: false,
                    nodeId: String(child.id),
                    unnamed: !GraphLabels.hasName(child.name),
                    compareStatus,
                });
                this.links.push({
                    source: categoryId,
                    target: childId,
                    compareStatus,
                });
            }

            // No load-more in comparison mode
        } finally {
            if (gen === this._generation) {
                this._pendingExpands--;
                this._checkExpandsDone();
            }
        }
    }

    /**
     * Exit comparison mode and restore single-year view.
     */
    clearComparison() {
        this.compareMode = false;
        this.compareYearA = null;
        this.compareYearB = null;

        // Strip compareStatus from nodes/links
        for (const node of this.nodes) {
            delete node.compareStatus;
        }
        for (const link of this.links) {
            delete link.compareStatus;
        }

        this._render();
    }

    /**
     * Return a deep-copy snapshot of the current nodes and links.
     * @returns {{ nodes: Array, links: Array }}
     */
    snapshot() {
        return {
            nodes: JSON.parse(JSON.stringify(this.nodes || [])),
            links: JSON.parse(JSON.stringify(this.links || [])),
            highlight: [...this._highlight],
        };
    }

    /**
     * The body of a shareable snapshot (`POST /api/snapshot`): the drawn entities as `{id, type}`
     * and the centre, or null when nothing is centred. Only these fields leave the browser, so
     * nothing personal a view keeps beside the graph (the Taste Strata layer, ADR 0016 section 6)
     * can ride along.
     * @returns {{ nodes: Array<{id: string, type: string}>, center: {id: string, type: string} } | null}
     */
    shareableSnapshot() {
        const nodes = (this.nodes || [])
            .filter(n => !n.isCategory)
            .map(n => ({ id: n.nodeId || n.name, type: n.type }));
        if (!this.centerName || nodes.length === 0) return null;
        return { nodes, center: { id: this.centerName, type: this.centerType } };
    }

    /**
     * Replace current nodes and links with a previously captured snapshot and re-render.
     * @param {{ nodes: Array, links: Array }} snap
     */
    restore(snap) {
        this.nodes = snap.nodes || [];
        this.links = snap.links || [];
        this._highlight = new Set(snap.highlight || []);
        if (this._render) this._render();
    }

    /** The lowercased names a node answers to: what is drawn, its full name, and its catalog id. */
    static _nodeKeys(node) {
        const keys = [node.name, node.displayName, node.nodeId];
        if (typeof GraphLabels !== 'undefined') keys.push(GraphLabels.nodeName(node));
        return keys
            .filter((k) => typeof k === 'string' || typeof k === 'number')
            .map((k) => String(k).trim().toLowerCase());
    }

    _isHighlighted(node) {
        if (!this._highlight.size || !node || node.isCategory || node.isLoadMore) return false;
        return GraphVisualization._nodeKeys(node).some((k) => this._highlight.has(k));
    }

    /**
     * Highlight the nodes on the graph with these names, and the links between them (the Ask
     * pill's highlight_path). Names not on the graph are ignored; if none is on it, nothing stays
     * highlighted. Returns how many nodes were highlighted.
     * @param {string[]} names
     * @returns {number}
     */
    highlightPath(names) {
        this._highlight = new Set(
            (names || []).map((n) => String(n).trim().toLowerCase()).filter(Boolean),
        );
        const matched = (this.nodes || []).filter((n) => this._isHighlighted(n)).length;
        if (!matched) this._highlight = new Set();
        this._applyHighlight();
        return matched;
    }

    _applyHighlight() {
        if (!this._nodeSelection || !this._linkSelection) return;
        const byId = new Map((this.nodes || []).map((n) => [n.id, n]));
        const end = (e) => (e && typeof e === 'object' ? e : byId.get(e));
        this._nodeSelection.classed('node-highlighted', (d) => this._isHighlighted(d));
        this._linkSelection.classed(
            'link-highlighted',
            (l) => this._isHighlighted(end(l.source)) && this._isHighlighted(end(l.target)),
        );
    }

    /**
     * Draw another explored entity beside the centre: its node, its categories, and their first
     * page of children, as setExploreData does for the centre. An entity already on the graph (a
     * label the centre released on, say) becomes a root where it stands, so what it shares with
     * the centre is drawn once and linked to both. The Ask pill's seed_graph adds every entity
     * after the first this way (gm-graph-explorer-wxdx).
     *
     * Resolves true once the entity is drawn, false when the catalog has no such entity, the name
     * is shared by several labels, or a newer explore replaced the graph meanwhile.
     * @param {string} name
     * @param {string} type - artist, genre, label or style
     * @returns {Promise<boolean>}
     */
    async addExploreRoot(name, type) {
        const gen = this._generation;
        let data;
        try {
            data = await window.apiClient.explore(name, type);
        } catch {
            data = null;
        }
        if (gen !== this._generation) return false;
        if (!data?.center || data.failed || data.ambiguous) {
            console.warn('⚠️ Could not add to the graph', name, type, data?.ambiguous ? 'ambiguous' : data?.status);
            return false;
        }

        const center = data.center;
        const nodeId = String(center.id);
        if (this.nodes.some(n => n.isCenter && n.type === center.type && n.id === `center-${center.id}`)) return true;
        // New nodes and links are held back and added in one step, then bound by _render() at once: a
        // link whose ends are still ids, pushed into the live simulation, makes d3 throw on every
        // frame until the next render ("Cannot create property 'vx' on string").
        const newNodes = [];
        const newLinks = [];
        let root = this.nodes.find(n => n.nodeId === nodeId && n.type === center.type && !n.isCategory && !n.isLoadMore);
        if (root?.isRoot) return true;
        if (root) {
            root.isRoot = true;
        } else {
            root = {
                id: `root-${center.type}-${center.id}`,
                name: GraphLabels.rowName(center),
                type: center.type,
                isCenter: false,
                isCategory: false,
                isRoot: true,
                nodeId,
                unnamed: !GraphLabels.hasName(center.name),
            };
            newNodes.push(root);
        }

        const expandable = [];
        for (const cat of data.categories || []) {
            const catName = GraphLabels.rowName({ name: cat.name, type: cat.category });
            // Category ids are only unique under one entity (every artist has a Releases), so a
            // root's are prefixed with its own id.
            const catNode = {
                id: `${root.id}/${cat.id}`,
                name: `${catName} (${cat.count})`,
                displayName: catName,
                type: 'category',
                isCenter: false,
                isCategory: true,
                category: cat.category,
                count: cat.count,
                parentName: center.name,
                parentType: center.type,
            };
            newNodes.push(catNode);
            newLinks.push({ source: root.id, target: catNode.id });
            if (cat.count > 0) expandable.push(catNode);
        }

        this.nodes.push(...newNodes);
        this.links.push(...newLinks);
        this._render();
        if (expandable.length === 0) return true;
        this._pendingExpands += expandable.length;
        // The children arrive one request at a time, possibly slowly. They are held in a stage and
        // added together, so the running simulation never holds a link whose ends are still ids.
        const stage = { nodes: [], links: [] };
        await Promise.allSettled(expandable.map(cat => this._expandCategory(
            gen, cat.id, center.name, center.type, cat.category, center.id, stage,
        )));
        if (gen !== this._generation) return false;
        this._mergeStage(stage);
        this._render();
        return true;
    }
}
