/** White is the only footprint colour that vanishes into a biome (snow). */
const OUTLINED_COLOR = "#ffffff";

export const FOOTPRINT_OUTLINE_COLOR = "#000000";

const MIN_WIDTH_PIXELS = 1;
const MIN_WIDTH_BLOCKS = 2;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Line width in game blocks; `scale` is canvas pixels per block. */
export function footprintOutlineWidth(scale: number): number {
  return Math.max(MIN_WIDTH_BLOCKS, MIN_WIDTH_PIXELS / scale);
}

/**
 * Rect to stroke so the line's inner edge touches the footprint, or `null`
 * when the colour needs no outline.
 */
export function footprintOutlineRect(
  color: string,
  footprint: Rect,
  lineWidth: number,
): Rect | null {
  if (color !== OUTLINED_COLOR) return null;
  // WHY: an inset line would fill small buildings completely on a zoomed-out map.
  return {
    x: footprint.x - lineWidth / 2,
    y: footprint.y - lineWidth / 2,
    width: footprint.width + lineWidth,
    height: footprint.height + lineWidth,
  };
}
