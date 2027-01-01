import { describe, it, expect } from "vitest";
import type { EditSnapshot } from "./safelight";
import { VIGNETTE_ORDER_KEY } from "./params";
import { vignetteOrder } from "./vignette-order";

const SINCE = 1000;
const UPDATE = "Update processing";

const step = (label: string, timestamp: number, paramBag: Record<string, unknown> = {}, processVersion = 2) =>
  ({ label, timestamp, paramBag, params: { processVersion } }) as EditSnapshot;
const order = (stack: EditSnapshot[], cursor = stack.length - 1) => vignetteOrder(stack, cursor, SINCE, UPDATE);

describe("which order a photo's vignetting is corrected in", () => {
  it("is the light's for a photo never edited", () => {
    expect(order([])).toBe("light");
    expect(order([step("Original", 1)])).toBe("light");
  });

  // An older version stored its values on a photo it only opened.
  it("is the light's for a photo an older version opened and nobody edited", () => {
    expect(order([step("Original", 1, { "com.safelight.lens-correction.vignette.vigK1": -0.4 })])).toBe("light");
  });

  it("stays after the tone curve for an edit begun before the light's order came", () => {
    expect(order([step("Original", 1), step("Exposure", 2)])).toBe("tone");
    expect(order([step("Original", 1), step("Exposure", 2), step("Contrast", SINCE + 5)])).toBe("tone");
    expect(order([step("Exposure", 2)])).toBe("tone");
  });

  it("stays put for that edit with every step undone, as redo brings it back", () => {
    expect(order([step("Original", 1), step("Exposure", 2)], 0)).toBe("tone");
  });

  it("is the light's for an edit begun since, however long ago the photo was opened", () => {
    expect(order([step("Original", 1), step("Paste settings", SINCE)])).toBe("light");
  });

  it("is the light's from the step that says so on", () => {
    const stack = [step("Original", 1), step("Exposure", 2), step(UPDATE, 5, { [VIGNETTE_ORDER_KEY]: 1 }), step("Contrast", 6)];
    expect(order(stack)).toBe("light");
    expect(order(stack, 2)).toBe("light");
    expect(order(stack, 1)).toBe("tone");
  });

  it("is the light's after Update processing or Reset all edits since", () => {
    for (const label of [UPDATE, "Reset"]) {
      expect(order([step("Original", 1), step("Exposure", 2), step(label, SINCE + 1), step("Contrast", SINCE + 2)])).toBe("light");
      expect(order([step("Original", 1), step("Exposure", 2), step(label, 3)])).toBe("tone");
    }
  });

  // Version 1's noise reduction draws from the source, so it would undo a
  // correction made ahead of it.
  it("stays after the tone curve on process version 1", () => {
    const v1 = { [VIGNETTE_ORDER_KEY]: 1 };
    expect(order([step("Original", SINCE, {}, 1), step("Exposure", SINCE + 1, v1, 1)])).toBe("tone");
    const unversioned = { label: "Exposure", timestamp: SINCE + 1, params: {} } as EditSnapshot;
    expect(order([unversioned])).toBe("tone");
  });

  it("reads a cursor outside the history as its last step", () => {
    expect(order([step("Original", 1), step("Exposure", SINCE)], 9)).toBe("light");
  });
});
