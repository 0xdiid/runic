/** Native client minimap state policy; rendering and walking use different gates. */
export const isMinimapVisible = (state: number): boolean => state !== 2 && state !== 5;
export const canClickMinimap = (state: number): boolean => state === 0 || state === 3;
export const isCompassVisible = (state: number): boolean => state < 3;

/** Fill the same scanline mask used by map rendering, preserving scaled edges. */
export function drawDisabledMapMask(
    renderer: { drawRect(x: number, y: number, w: number, h: number, color: [number, number, number, number]): void },
    mask: { height: number; xStarts: Int32Array; xWidths: Int32Array },
    x: number, y: number, scaleX: number, scaleY: number,
): void {
    for (let row = 0; row < mask.height; row++) {
        const left = Math.round(mask.xStarts[row] * scaleX);
        const right = Math.round((mask.xStarts[row] + mask.xWidths[row]) * scaleX);
        const top = Math.round(row * scaleY), bottom = Math.round((row + 1) * scaleY);
        if (right > left && bottom > top) renderer.drawRect(x + left, y + top, right - left, bottom - top, [0, 0, 0, 1]);
    }
}
