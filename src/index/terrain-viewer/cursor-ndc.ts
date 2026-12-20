import type * as three from "three";

/** Converts client coordinates to normalized device coordinates on the canvas. */
export function cursorToNdc(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
  target: three.Vector2,
): three.Vector2 {
  const rect = canvas.getBoundingClientRect();
  return target.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
}
