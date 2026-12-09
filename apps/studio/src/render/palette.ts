export { hslToRgb, packHsl } from "../../../../packages/world-authoring/src/model.ts";

/** "#rrggbb" for CSS (swatches). */
export const rgbCss = (rgb: number): string => `#${(rgb & 0xffffff).toString(16).padStart(6, "0")}`;
