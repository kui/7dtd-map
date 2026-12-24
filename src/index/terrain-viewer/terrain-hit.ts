import * as three from "three";

/**
 * Point at which `ray` first enters the terrain surface from above, or
 * null on a miss. `geo` must be a `PlaneGeometry` rotated into the XZ
 * ground plane whose vertices were only moved along Y.
 */
export function terrainHitPoint(
  geo: three.PlaneGeometry,
  ray: three.Ray,
): three.Vector3 | null {
  // WHY: Mesh.raycast tests every triangle (about 80 ms for 2M), which stalls the press, and it can slip through a shared triangle edge.
  const { width, height, widthSegments, heightSegments } = geo.parameters;
  const { origin, direction } = ray;
  const x = (origin.x / width + 0.5) * widthSegments;
  const z = (origin.z / height + 0.5) * heightSegments;
  const dx = (direction.x / width) * widthSegments;
  const dz = (direction.z / height) * heightSegments;

  const [enterX, exitX] = gridRange(x, dx, widthSegments);
  const [enterZ, exitZ] = gridRange(z, dz, heightSegments);
  const enter = Math.max(0, enterX, enterZ);
  const exit = Math.min(exitX, exitZ);
  if (enter > exit) return null;
  if (exit === Infinity) {
    if (direction.y >= 0) return null;
    return new three.Vector3(origin.x, surfaceElevation(geo, x, z), origin.z);
  }

  const clearance = (t: number) =>
    origin.y + direction.y * t - surfaceElevation(geo, x + dx * t, z + dz * t);
  // WHY: triangle edges lie where x, z or x + z is an integer, so the clearance is linear between these crossings.
  const crossings = [
    gridCrossings(x, dx, enter),
    gridCrossings(z, dz, enter),
    gridCrossings(x + z, dx + dz, enter),
  ];
  let from = enter;
  let above = clearance(from);
  while (from < exit) {
    const to = Math.min(exit, ...crossings.map((c) => c.t));
    for (const c of crossings) if (c.t <= to) c.advance();
    const next = clearance(to);
    if (above > 0 && next <= 0) {
      const t = from + ((to - from) * above) / (above - next);
      return ray.at(t, new three.Vector3());
    }
    from = to;
    above = next;
  }
  return null;
}

/** Ray distances at which one axis enters and leaves `[0, segments]`. */
function gridRange(
  origin: number,
  dir: number,
  segments: number,
): [enter: number, exit: number] {
  if (dir === 0) {
    return origin >= 0 && origin <= segments
      ? [-Infinity, Infinity]
      : [Infinity, -Infinity];
  }
  const toStart = -origin / dir;
  const toEnd = (segments - origin) / dir;
  return [Math.min(toStart, toEnd), Math.max(toStart, toEnd)];
}

/** Ray distances past `enter` at which `origin + dir * t` is an integer. */
function gridCrossings(origin: number, dir: number, enter: number) {
  const step = Math.sign(dir);
  let line = step * (Math.floor(step * (origin + dir * enter)) + 1);
  const distance = () => (step === 0 ? Infinity : (line - origin) / dir);
  return {
    t: distance(),
    advance() {
      line += step;
      this.t = distance();
    },
  };
}

/** Interpolates the drawn surface at a position in grid units. */
function surfaceElevation(
  geo: three.PlaneGeometry,
  x: number,
  z: number,
): number {
  const { widthSegments, heightSegments } = geo.parameters;
  const position = geo.getAttribute("position");
  const col = three.MathUtils.clamp(Math.floor(x), 0, widthSegments - 1);
  const row = three.MathUtils.clamp(Math.floor(z), 0, heightSegments - 1);
  const at = (c: number, r: number) =>
    position.getY(r * (widthSegments + 1) + c);
  const u = x - col;
  const v = z - row;
  const east = at(col + 1, row);
  const south = at(col, row + 1);
  // WHY: PlaneGeometry splits each cell along its east-south diagonal.
  if (u + v <= 1) {
    const corner = at(col, row);
    return corner + (east - corner) * u + (south - corner) * v;
  }
  const corner = at(col + 1, row + 1);
  return corner + (south - corner) * (1 - u) + (east - corner) * (1 - v);
}
