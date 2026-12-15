/**
 * Plotly.js time-series chart for release trends.
 */
class TrendsChart {
    constructor(containerId) {
        this.container = document.getElementById(containerId);
        this.placeholder = document.getElementById('trendsPlaceholder');
        this.hasData = false;
        this.hasComparison = false;
        // The year range asked for (the Ask pill's set_trend_range), or null to fit the data.
        // It outlives a chart: the next one drawn opens on it too.
        this.range = null;
        this._dataRange = null;
    }

    /**
     * Read a year from "1990" or "1990-06-01" (or a number), or throw saying it is not one.
     * @returns {number}
     */
    static _year(value) {
        const match = /^\s*(\d{4})(?:-\d{2}(?:-\d{2})?)?\s*$/.exec(String(value ?? ''));
        if (!match) throw new Error(`"${value}" is not a year`);
        return Number(match[1]);
    }

    /**
     * Show the years from `from` to `to` on the chart, now if one is drawn and on the next one
     * otherwise.
     * @param {string|number} from
     * @param {string|number} to
     */
    setRange(from, to) {
        let start = TrendsChart._year(from);
        let end = TrendsChart._year(to);
        if (start > end) [start, end] = [end, start];
        this.range = { from: start, to: end };
        if (this.hasData) ChartTheme.whenPlotly(() => Plotly.relayout(this.container, { 'xaxis.range': [start, end] }));
    }

    /** The year range set with setRange, or null when the chart fits its data. */
    getRange() {
        return this.range ? { ...this.range } : null;
    }

    /** Drop the range set with setRange and fit the chart to its data again. */
    clearRange() {
        this.range = null;
        if (this.hasData && this._dataRange) ChartTheme.whenPlotly(() => Plotly.relayout(this.container, { 'xaxis.range': [...this._dataRange] }));
    }

    /**
     * Render trends data.
     * @param {Object} data - Trends response { name, type, data: [{year, count}] }
     */
    render(data) {
        if (!data || !data.data || data.data.length === 0) {
            this.clear();
            return;
        }

        this.placeholder.classList.add('hidden');
        this.hasData = true;

        const years = data.data.map(d => d.year);
        const counts = data.data.map(d => d.count);

        // Pad x-axis range
        const minYear = Math.min(...years) - 3;
        const maxYear = Math.max(...years) + 3;
        this._dataRange = [minYear, maxYear];

        const s = ChartTheme.series();
        const trace = {
            x: years,
            y: counts,
            type: 'scatter',
            mode: 'lines+markers',
            name: `${data.name} releases`,
            line: {
                color: s.accent,
                width: 2,
            },
            marker: {
                color: s.accent,
                size: 6,
            },
            fill: 'tozeroy',
            fillcolor: ChartTheme.alpha(s.accent, 0.1),
        };

        const c = ChartTheme.colors();
        const layout = {
            title: {
                text: `Release Timeline: ${data.name}`,
                font: { color: c.textHigh, size: 18 },
            },
            xaxis: {
                title: { text: 'Year', font: { color: c.textMid } },
                range: this.range ? [this.range.from, this.range.to] : [minYear, maxYear],
                tickfont: { color: c.textMid },
                gridcolor: c.grid,
                linecolor: c.grid,
            },
            yaxis: {
                title: { text: 'Number of Releases', font: { color: c.textMid } },
                tickfont: { color: c.textMid },
                gridcolor: c.grid,
                linecolor: c.grid,
                rangemode: 'tozero',
            },
            plot_bgcolor: c.paper,
            paper_bgcolor: c.paper,
            font: { color: c.textHigh },
            margin: { t: 60, r: 30, b: 60, l: 60 },
            hovermode: 'x unified',
        };

        const config = {
            responsive: true,
            displayModeBar: true,
            modeBarButtonsToRemove: ['lasso2d', 'select2d'],
        };

        ChartTheme.whenPlotly(() => {
            Plotly.newPlot(this.container, [trace], layout, config);
            ChartTheme.track(this.container, () => {
                const t = ChartTheme.colors();
                return {
                    'title.font.color': t.textHigh,
                    'xaxis.title.font.color': t.textMid,
                    'xaxis.tickfont.color': t.textMid,
                    'xaxis.gridcolor': t.grid,
                    'xaxis.linecolor': t.grid,
                    'yaxis.title.font.color': t.textMid,
                    'yaxis.tickfont.color': t.textMid,
                    'yaxis.gridcolor': t.grid,
                    'yaxis.linecolor': t.grid,
                    plot_bgcolor: t.paper,
                    paper_bgcolor: t.paper,
                    'font.color': t.textHigh,
                };
            }, (chart) => {
                const t = ChartTheme.series();
                const colors = [t.accent, t.secondary].slice(0, chart.data.length);
                return {
                    update: {
                        'line.color': colors,
                        'marker.color': colors,
                        fillcolor: colors.map((color) => ChartTheme.alpha(color, 0.1)),
                    },
                    traces: colors.map((_, i) => i),
                };
            });
        });
        this.hasComparison = false;
    }

    /**
     * Add a comparison trace to the existing chart.
     * @param {Object} data - Trends response { name, type, data: [{year, count}] }
     */
    addComparison(data) {
        if (!data || !data.data || data.data.length === 0 || !this.hasData) return;

        const s = ChartTheme.series();
        const trace = {
            x: data.data.map(d => d.year),
            y: data.data.map(d => d.count),
            type: 'scatter',
            mode: 'lines+markers',
            name: `${data.name} releases`,
            line: { color: s.secondary, width: 2 },
            marker: { color: s.secondary, size: 6 },
            fill: 'tozeroy',
            fillcolor: ChartTheme.alpha(s.secondary, 0.1),
        };

        this.hasComparison = true;
        ChartTheme.whenPlotly(() => Plotly.addTraces(this.container, trace));
    }

    /**
     * Remove the comparison trace, keeping the primary trace.
     */
    clearComparison() {
        if (this.hasComparison) {
            ChartTheme.whenPlotly(() => Plotly.deleteTraces(this.container, -1));
            this.hasComparison = false;
        }
    }

    clear() {
        // Nothing has been drawn when Plotly has not loaded, and a purge must not be what loads it.
        if (typeof Plotly !== 'undefined') ChartTheme.whenPlotly(() => Plotly.purge(this.container));
        this.placeholder.classList.remove('hidden');
        this.hasData = false;
        this.hasComparison = false;
    }
}
