/**
 * Shared Recharts palette helper for Dark and White (Light) dashboard themes.
 */
export function getChartTheme(theme = "dark") {
  const isLight = theme === "light";
  const gridStroke = isLight ? "#dbe3ef" : "#1e3050";
  const tickFill = isLight ? "#64748b" : "#4d6b8a";
  const legendColor = isLight ? "#475569" : "#8fa8c8";
  const tooltipStyle = {
    background: isLight ? "#ffffff" : "#0c1628",
    border: `1px solid ${gridStroke}`,
    borderRadius: 8,
    fontSize: 12,
    color: isLight ? "#0f172a" : "#e8f0fe",
  };
  return {
    isLight,
    gridStroke,
    tickFill,
    legendColor,
    tooltipStyle,
    tooltipProps: { contentStyle: tooltipStyle },
  };
}
