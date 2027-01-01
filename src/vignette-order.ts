// Lens Correction for Safelight — MIT licensed (see LICENSE).
// Which of the two orders a photo's vignetting is corrected in. Until 1.6.0 it
// was corrected after the RAW baseline tone, which left bright corners too
// bright and dark ones too dark; since then it is corrected in the light the sensor took. An edit
// begun before keeps the older order, and so its look, until its owner updates
// it. The answer comes from the photo's history, so undo, a paste or a preset
// can't lose it, and it is stored with the edit (VIGNETTE_ORDER_KEY) for
// Safelight on another computer.

import type { EditSnapshot } from "./safelight";
import { VIGNETTE_ORDER_KEY, type VignetteOrder } from "./params";

/** The label Reset all edits gives its step. */
const RESET_LABEL = "Reset";

/** The order for the edit whose history is `stack`, standing on `cursor`.
 *  `since` is when this computer first ran a version with the light's order,
 *  and `updateLabel` the label Update processing gives its step. */
export function vignetteOrder(
  stack: readonly EditSnapshot[],
  cursor: number,
  since: number,
  updateLabel: string,
): VignetteOrder {
  const steps = stack[0]?.label === "Original" ? stack.slice(1) : stack;
  if (steps.length === 0) return "light";
  const at = stack[cursor] ?? stack[stack.length - 1];
  // Version 1's noise reduction draws from the source, which would undo a
  // correction made ahead of it.
  if ((at.params.processVersion ?? 1) < 2) return "tone";
  if (steps[0].timestamp >= since) return "light";
  const made = stack.slice(0, stack.indexOf(at) + 1);
  return made.some(
    (step) =>
      step.paramBag?.[VIGNETTE_ORDER_KEY] === 1 ||
      (step.timestamp >= since && (step.label === RESET_LABEL || step.label === updateLabel)),
  )
    ? "light"
    : "tone";
}
