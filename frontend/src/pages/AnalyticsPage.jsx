import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  AreaChart,
  Area,
} from "recharts";
import "./pages.css";
import { getChartTheme } from "../utils/chartTheme";

export default function AnalyticsPage({ analytics, analyticsError, theme = "dark" }) {
  const history = analytics?.history ?? [];
  const { gridStroke, tickFill, legendColor, tooltipProps } = getChartTheme(theme);

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <p className="page__eyebrow">PERFORMANCE INSIGHTS</p>
          <h1 className="page__title">Analytics</h1>
          <p className="page__desc">Traffic flow metrics recorded over simulation time</p>
        </div>
      </div>

      {analyticsError && (
        <div className="alert alert--error">{analyticsError}</div>
      )}

      <div className="panel-grid panel-grid--2">
        {/* Vehicle Count Chart */}
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">Vehicle Count</h2>
              <p className="panel__sub">Total vehicles recorded at each simulation step</p>
            </div>
          </div>
          <div style={{ height: 260 }}>
            {history.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={history}>
                  <defs>
                    <linearGradient id="blueGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis
                    dataKey="simulation_time"
                    tickFormatter={(v) => `${v}s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <YAxis tick={{ fill: tickFill, fontSize: 10 }} />
                  <Tooltip {...tooltipProps} />
                  <Area
                    type="monotone"
                    dataKey="vehicle_count"
                    name="Vehicles"
                    stroke="#3b82f6"
                    strokeWidth={2}
                    fill="url(#blueGrad)"
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">No data yet. Start the simulation to collect analytics.</div>
            )}
          </div>
        </div>

        {/* Average Speed Chart */}
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 className="panel__title">Average Speed</h2>
              <p className="panel__sub">Mean vehicle speed across all active vehicles</p>
            </div>
          </div>
          <div style={{ height: 260 }}>
            {history.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={history}>
                  <defs>
                    <linearGradient id="greenGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#22c55e" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis
                    dataKey="simulation_time"
                    tickFormatter={(v) => `${v}s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <YAxis
                    tickFormatter={(v) => `${v}m/s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <Tooltip {...tooltipProps} />
                  <Area
                    type="monotone"
                    dataKey="average_speed"
                    name="Avg Speed (m/s)"
                    stroke="#22c55e"
                    strokeWidth={2}
                    fill="url(#greenGrad)"
                    dot={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">No data yet. Start the simulation to collect analytics.</div>
            )}
          </div>
        </div>

        {/* Combined Overlay Chart */}
        <div className="panel" style={{ gridColumn: "span 2" }}>
          <div className="panel__head">
            <div>
              <h2 className="panel__title">Combined Overview</h2>
              <p className="panel__sub">Vehicle count and average speed on the same timeline</p>
            </div>
          </div>
          <div style={{ height: 260 }}>
            {history.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
                  <XAxis
                    dataKey="simulation_time"
                    tickFormatter={(v) => `${v}s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <YAxis yAxisId="left" tick={{ fill: tickFill, fontSize: 10 }} />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    tickFormatter={(v) => `${v}m/s`}
                    tick={{ fill: tickFill, fontSize: 10 }}
                  />
                  <Tooltip {...tooltipProps} />
                  <Legend
                    wrapperStyle={{ fontSize: 12, color: legendColor }}
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="vehicle_count"
                    name="Vehicles"
                    stroke="#3b82f6"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="average_speed"
                    name="Avg Speed"
                    stroke="#22c55e"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty-chart">No data yet. Start the simulation to collect analytics.</div>
            )}
          </div>
        </div>
      </div>

      {/* Summary Stats */}
      {history.length > 0 && (
        <div className="panel">
          <div className="panel__head">
            <h2 className="panel__title">Session Summary</h2>
            <p className="panel__sub">{history.length} data points recorded</p>
          </div>
          <div className="summary-stats">
            <div className="summary-stat">
              <span>Peak Vehicles</span>
              <strong>{Math.max(...history.map((h) => h.vehicle_count ?? 0))}</strong>
            </div>
            <div className="summary-stat">
              <span>Min Vehicles</span>
              <strong>{Math.min(...history.map((h) => h.vehicle_count ?? 0))}</strong>
            </div>
            <div className="summary-stat">
              <span>Peak Speed</span>
              <strong>
                {Math.max(...history.map((h) => h.average_speed ?? 0)).toFixed(2)} m/s
              </strong>
            </div>
            <div className="summary-stat">
              <span>Min Speed</span>
              <strong>
                {Math.min(...history.map((h) => h.average_speed ?? 0)).toFixed(2)} m/s
              </strong>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
