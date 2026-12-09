import type { mat4 } from "gl-matrix";

type Point3 = readonly [number, number, number];

/** Project only points in front of the near plane; never divide by a rear-facing w. */
function project(point: Point3, matrix: mat4): [number, number] | undefined {
  const [x, y, z] = point;
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  const depth = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
  if (w <= 0 || depth < -w) return undefined;
  return [
    (matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w,
    (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w,
  ];
}

/**
 * The reference client's Model.draw0 selects projected face bounds, not triangle
 * interiors (class101.method2549). This matters for thin foliage and open meshes.
 * The caller must first pass the model's coarse intersection and range checks.
 */
export function hitsProjectedFaceBounds(
  point: Point3,
  a: Point3,
  b: Point3,
  c: Point3,
  matrix: mat4,
  width: number,
  height: number,
  margin = 5,
): boolean {
  if (width <= 0 || height <= 0) return false;
  const p = project(point, matrix);
  const pa = project(a, matrix);
  const pb = project(b, matrix);
  const pc = project(c, matrix);
  if (!p || !pa || !pb || !pc) return false;
  const mx = (2 * margin) / width;
  const my = (2 * margin) / height;
  return (
    p[0] + mx >= Math.min(pa[0], pb[0], pc[0]) &&
    p[0] - mx <= Math.max(pa[0], pb[0], pc[0]) &&
    p[1] + my >= Math.min(pa[1], pb[1], pc[1]) &&
    p[1] - my <= Math.max(pa[1], pb[1], pc[1])
  );
}
