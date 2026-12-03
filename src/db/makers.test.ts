import { describe, it, expect } from "vitest";
import { lensDisplayName } from "./makers";
import type { LensfunLens } from "./types";

const lens = (maker: string, model: string, over: Partial<LensfunLens> = {}): LensfunLens => ({
  id: model,
  maker,
  model,
  mounts: [],
  cropFactor: 1,
  type: "rectilinear",
  focalMin: 18,
  focalMax: 400,
  apertureMin: 3.5,
  apertureMax: 22,
  distortion: [],
  tca: [],
  vignetting: [],
  ...over,
});

describe("lensDisplayName", () => {
  it("puts the maker in front of a model that doesn't name it", () => {
    expect(lensDisplayName(lens("Sigma", "18-35mm f/1.8 DC HSM"))).toBe("Sigma 18-35mm f/1.8 DC HSM");
  });

  // Most Lensfun models carry their maker already ("Tamron AF 18-400mm…"),
  // which the panel showed twice.
  it("names the maker once when the model already starts with it", () => {
    expect(lensDisplayName(lens("Tamron", "Tamron AF 18-400mm f/3.5-6.3 Di II VC HLD (B028)"))).toBe("Tamron AF 18-400mm f/3.5-6.3 Di II VC HLD (B028)");
    expect(lensDisplayName(lens("Canon", "canon EF 50mm f/1.8 STM"))).toBe("canon EF 50mm f/1.8 STM");
    expect(lensDisplayName(lens("Olympus", "Olympus M.Zuiko Digital 25mm f/1.8"))).toBe("Olympus M.Zuiko Digital 25mm f/1.8");
  });

  it("only drops a whole-word maker", () => {
    expect(lensDisplayName(lens("Sony", "Sonyx 50mm"))).toBe("Sony Sonyx 50mm");
  });

  it("names a built-in lens by its body's maker", () => {
    const rx100 = lens("Sony", "DSC-RX100 VI & compatibles", { cameras: [{ maker: "Sony", model: "DSC-RX100M6" }] });
    expect(lensDisplayName(rx100)).toBe("Sony DSC-RX100 VI & compatibles");
  });
});
