/** Keep desktop cache widgets inside their minimum 765x503 layout on small surfaces. */
export function computeDesktopUiMetrics(
  bufferWidth: number,
  bufferHeight: number,
  cssWidth: number,
  requestedScale: number,
) {
  const width = Math.max(1, bufferWidth | 0);
  const height = Math.max(1, bufferHeight | 0);
  const dpr = Math.max(1, Math.round(width / Math.max(1, cssWidth)));
  const preferred =
    dpr *
    (Number.isFinite(requestedScale) && requestedScale > 0
      ? requestedScale
      : 1);
  // Preserve integer device-pixel scaling where it fits. Below the minimum
  // desktop surface, shrink both axes together instead of overlapping widgets.
  const scale = Math.min(preferred, width / 765, height / 503);
  return {
    layoutW: Math.max(765, Math.ceil(width / scale - 1e-9)),
    layoutH: Math.max(503, Math.ceil(height / scale - 1e-9)),
    renderScaleX: scale,
    renderScaleY: scale,
    renderOffsetX: 0,
    renderOffsetY: 0,
  };
}
