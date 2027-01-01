import { describe, it, expect } from "vitest";
import type { ProcessingStageContribution, UniformDeclaration } from "./safelight";
import { alwaysStages, caStage, defringeStage, defringeV1Stage, distortionStage, vignetteLightStage, vignetteStage } from "./stages";
import { distortionUniforms } from "./distortion";
import { computeStageUniforms, defaultState } from "./params";
import manifest from "../safelight.json";

const stages = [distortionStage, caStage, vignetteLightStage, vignetteStage, defringeStage, defringeV1Stage];

function sources(stage: ProcessingStageContribution): { glsl: string; uniforms: UniformDeclaration[] }[] {
  return [
    { glsl: stage.glsl, uniforms: stage.uniforms },
    ...(stage.passes ?? []).map((p) => ({ glsl: p.glsl, uniforms: p.uniforms ?? [] })),
    ...(stage.produces ?? []).map((v) => ({ glsl: v.producer ?? "", uniforms: stage.uniforms })),
  ];
}

const IDENTIFIER_CHAR = /[A-Za-z0-9_]/;

/** Occurrences of `key` in `glsl` that sit inside a longer identifier. */
function embeddedOccurrences(glsl: string, key: string): string[] {
  const found: string[] = [];
  for (let at = glsl.indexOf(key); at >= 0; at = glsl.indexOf(key, at + 1)) {
    const before = glsl[at - 1] ?? " ";
    const after = glsl[at + key.length] ?? " ";
    if (IDENTIFIER_CHAR.test(before) || IDENTIFIER_CHAR.test(after)) found.push(glsl.slice(Math.max(0, at - 8), at + key.length + 8));
  }
  return found;
}

describe("stage uniform keys", () => {
  it("the distortion stage declares exactly the keys the binding produces, plus the crop", () => {
    const declared = distortionStage.uniforms.map((u) => u.key).sort();
    expect(declared).toEqual([...Object.keys(distortionUniforms(null, 0)), "cropScale"].sort());
  });

  it("the CA prepass declares a radius scale for its polynomial", () => {
    expect(caStage.passes![0].uniforms!.find((u) => u.key === "tcaRScale")?.default).toBe(1);
  });

  // Every value the stages draw is worked out from the photo and the panel's
  // state (kept under its own bag key), so none of them is an edit of its own:
  // opening a photo must not mark it edited (SafeLight core 3.2.7).
  it("declares every uniform computed, inline and in passes", () => {
    for (const stage of stages) {
      const declared = [...stage.uniforms, ...(stage.passes ?? []).flatMap((p) => p.uniforms ?? [])];
      for (const u of declared) expect(u.computed, `${stage.id}.${u.key}`).toBe(true);
    }
  });

  it("writes only uniforms it declares", () => {
    const declared = new Set(
      stages.flatMap((s) => [...s.uniforms, ...(s.passes ?? []).flatMap((p) => p.uniforms ?? [])].map((u) => `${s.id}.${u.key}`)),
    );
    const written = Object.keys(computeStageUniforms(defaultState(true), null, 1.5));
    expect(written.filter((k) => !declared.has(k))).toEqual([]);
  });

  // The host substitutes uniform keys by naive replaceAll over each GLSL source.
  it.each(stages.map((s) => [s.name, s] as const))("%s: every key occurs only as a whole identifier", (_, stage) => {
    for (const { glsl, uniforms } of sources(stage)) {
      for (const { key } of uniforms) expect(embeddedOccurrences(glsl, key), key).toEqual([]);
    }
  });
});

// On process version 2 the host clips a display stage that declares no space to
// [0, 1] ahead of its block, outside its own gate, for as long as it is
// registered, and the image stays full range through every stage. Defringe
// judges fringes on a clipped copy and mixes into the pixel itself, so a pixel
// it doesn't suppress keeps its value, over range or not.
describe("display-phase stages", () => {
  const DISPLAY_PHASES = new Set(["display-adjust", "effects", "output-encode"]);

  it("every display-phase stage declares the display's own space", () => {
    for (const stage of stages.filter((s) => DISPLAY_PHASES.has(s.phase))) {
      expect(stage.space, stage.id).toEqual({ encoding: "perceptual" });
    }
  });

  it("defringe never writes a clipped value back into the image", () => {
    const glsl = forVersion(defringeStage.glsl, 2).replace(/\s+/g, " ").trim();
    expect(glsl).not.toMatch(/\bc = clamp\(c\b/);
    const copy = /^if \(dfAmount >= 0\.001\) \{ vec3 (\w+) = clamp\(c, 0\.0, 1\.0\);/.exec(glsl);
    expect(copy, "the fringe tests read a clipped copy inside the gate").not.toBeNull();
    expect(glsl).toContain(`float lm = luma(${copy![1]});`);
    expect(glsl).toMatch(/c = mix\(c, vec3\(luma\(c\)\), suppress\); \}$/);
  });

  // Process version 1 photos keep the defringe they were edited with, which
  // clipped the pixel itself to [0, 1] inside the gate. Its settings arrive as
  // locals of the uniforms' names, so the block reads as it did.
  it("defringe clips the pixel on process version 1, as before the range fix", () => {
    const v1 = forVersion(defringeV1Stage.glsl, 1).replace(V1_SETTINGS, "");
    expect(v1).toMatch(/^\s*c = clamp\(c, 0\.0, 1\.0\);\n\s*vec3 cd = c;$/m);
    // With cd the clipped c itself, luma(c) is lm and the shader is the old one.
    const asBefore = v1
      .replace(/^\s*vec3 cd = c;\n/m, "")
      .replace(/\bcd\b/g, "c")
      .replace("vec3(luma(c))", "vec3(lm)");
    const squash = (s: string) => s.replace(/\/\/.*$/gm, "").replace(/\s+/g, " ").trim();
    expect(squash(asBefore)).toBe(squash(DEFRINGE_BEFORE_RANGE_FIX));
  });

  it.each([defringeStage, defringeV1Stage].map((s) => [s.name, s] as const))(
    "%s gives version 3 the version 2 path, one directive per line",
    (_, stage) => {
      const src = stage.glsl;
      expect(src).toMatch(/#if SL_PROCESS_VERSION (>= 2|< 2)/);
      expect(forVersion(src, 3)).toBe(forVersion(src, 2));
      for (const line of src.split("\n").filter((l) => l.trim().startsWith("#"))) {
        expect(line.trim()).toMatch(/^(#if SL_PROCESS_VERSION (>= 2|< 2)|#else|#endif)$/);
      }
    },
  );

  it("needs Safelight 3.2.10 or newer, the first with computeUniforms for exports", () => {
    const [major, minor, patch] = manifest.minAppVersion.split(".").map(Number);
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(3_002_010);
  });

  it("leaves vignetting out of a photo's program while no vignetting applies", () => {
    for (const stage of [vignetteLightStage, vignetteStage]) {
      expect(stage.dormantWhen).toEqual({ vigK1: 0, vigK2: 0, vigK3: 0, vigManual: 0 });
    }
  });

  // Falloff is a share of the sensor's light, which a RAW reaches the stages
  // with a tone curve laid over. Denoisers that draw from the source run at 50
  // to 62 and would drop a gain made ahead of them; a negative is inverted at 900.
  it("corrects vignetting in the sensor's light, after the denoisers and before a negative's inversion", () => {
    expect(vignetteLightStage.phase).toBe("decode");
    expect(vignetteLightStage.priority).toBeGreaterThan(62);
    expect(vignetteLightStage.priority).toBeLessThan(80);
    expect(vignetteLightStage.keepsDetail).toBe(true);
    expect(vignetteLightStage.glsl).toContain("uApplyBaseCurve ? slUntone(lin) : lin");
  });
});

// Vignette (50) and Grain (60) darken and add coloured noise to bright areas,
// which a defringe after them reads as fringe. Version 2 defringes ahead of
// them; version 1 keeps the order its photos were edited with. Priority holds
// for every photo, so each order is a stage of its own, and on each version one
// of the two compiles to nothing.
describe("effects order", () => {
  const EFFECTS_VIGNETTE = 50;

  it("defringes ahead of Vignette and Grain on version 2 and later", () => {
    expect(defringeStage.phase).toBe("effects");
    expect(defringeStage.priority).toBeLessThan(EFFECTS_VIGNETTE);
    expect(forVersion(defringeStage.glsl, 1).trim()).toBe("");
  });

  it("keeps version 1's defringe after them, at priority 100", () => {
    expect(defringeV1Stage.phase).toBe("effects");
    expect(defringeV1Stage.priority).toBe(100);
    expect(forVersion(defringeV1Stage.glsl, 2).trim()).toBe("");
    expect(forVersion(defringeV1Stage.glsl, 3).trim()).toBe("");
  });

  // Saved edits, presets and masks hold the defringe settings under the
  // original stage's id, so that stage keeps the id and the keys, and hands
  // their values to the version 1 stage, which has no keys of its own.
  it("drives both from the one set of settings under the original id", () => {
    expect(defringeStage.id).toBe("com.safelight.lens-correction.defringe");
    expect(defringeV1Stage.id).not.toBe(defringeStage.id);
    expect(defringeV1Stage.uniforms).toEqual([]);
    const keys = defringeStage.uniforms.map((u) => u.key);
    expect(keys).toEqual(["dfAmount", "dfPurpleHue", "dfGreenHue", "dfRadius"]);
    expect(defringeStage.produces).toHaveLength(1);
    const [handed] = defringeStage.produces!;
    expect(handed.glslType).toBe("vec4");
    expect(handed.producer?.replace(/\s+/g, "")).toBe(`vec4(${keys.join(",")})`);
    expect(defringeV1Stage.consumes).toEqual([handed.name]);
    const locals = [...forVersion(defringeV1Stage.glsl, 1).matchAll(V1_SETTINGS)].map((m) => [m[1], m[2], m[3]]);
    expect(locals).toEqual(keys.map((k, i) => [k, handed.name, "xyzw"[i]]));
  });

  it("registers the producer ahead of the stage that reads it", () => {
    const at = (id: string) => alwaysStages.findIndex((s) => s.id === id);
    expect(at(defringeStage.id)).toBeGreaterThanOrEqual(0);
    expect(at(defringeV1Stage.id)).toBeGreaterThan(at(defringeStage.id));
  });
});

/** A version 1 setting read from the inter-stage variable: name, variable, component. */
const V1_SETTINGS = /^\s*float (\w+) = isv_(\w+)\.([xyzw]);\n/gm;

/** The source as the host's GLSL preprocessor leaves it for a photo at
 *  `version`: the `#if SL_PROCESS_VERSION >= n` and `< n` branches resolved
 *  and the directive lines gone. */
function forVersion(src: string, version: number): string {
  const taking: boolean[] = [];
  const out: string[] = [];
  for (const line of src.split("\n")) {
    const open = /^\s*#if SL_PROCESS_VERSION (>=|<) (\d+)\s*$/.exec(line);
    if (open) taking.push(open[1] === ">=" ? version >= Number(open[2]) : version < Number(open[2]));
    else if (/^\s*#else\s*$/.test(line)) taking.push(!taking.pop());
    else if (/^\s*#endif\s*$/.test(line)) taking.pop();
    else if (taking.every(Boolean)) out.push(line);
  }
  expect(taking).toEqual([]);
  return out.join("\n");
}

const DEFRINGE_BEFORE_RANGE_FIX = `
    if (dfAmount >= 0.001) {
      c = clamp(c, 0.0, 1.0);
      float lm = luma(c);
      float chroma = length(c - vec3(lm));
      float purpleish = max(0.0, c.b - c.r) + max(0.0, c.b - c.g);
      float greenish = max(0.0, c.g - c.r) + max(0.0, c.g - c.b);
      float fringeMag;
      if (dfPurpleHue > 0.5 || dfGreenHue > 0.5) {
        float mx = max(c.r, max(c.g, c.b));
        float mn = min(c.r, min(c.g, c.b));
        float dl = mx - mn;
        float hue = 0.0;
        if (dl > 1e-5) {
          if (mx == c.r) hue = mod((c.g - c.b) / dl, 6.0);
          else if (mx == c.g) hue = (c.b - c.r) / dl + 2.0;
          else hue = (c.r - c.g) / dl + 4.0;
          hue *= 60.0;
        }
        float tol = max(dfRadius, 1.0);
        float pd = abs(hue - dfPurpleHue); pd = min(pd, 360.0 - pd);
        float gd = abs(hue - dfGreenHue); gd = min(gd, 360.0 - gd);
        float wP = dfPurpleHue > 0.5 ? clamp(1.0 - pd / tol, 0.0, 1.0) : 0.0;
        float wG = dfGreenHue > 0.5 ? clamp(1.0 - gd / tol, 0.0, 1.0) : 0.0;
        fringeMag = clamp((purpleish * wP + greenish * wG) * 4.0, 0.0, 1.0);
      } else {
        fringeMag = clamp((purpleish + greenish) * 4.0, 0.0, 1.0);
      }
      float suppress = clamp(dfAmount / 100.0 * fringeMag * (chroma * 8.0), 0.0, 1.0);
      c = mix(c, vec3(lm), suppress);
    }
  `;

// Masks run a copy of a stage only from scene-linear on; distortion (geometry)
// and CA (decode) run before mask coverage is known.
describe("masks", () => {
  it("runs vignetting and defringe again inside masks", () => {
    expect(vignetteStage.mask).toEqual({ maskable: true });
    expect(defringeStage.mask).toEqual({ maskable: true });
  });

  it("leaves distortion and chromatic aberration to the photo", () => {
    expect(distortionStage.mask).toBeUndefined();
    expect(caStage.mask).toBeUndefined();
  });

  // Mask copies run on version 2 and later only, where its body is empty.
  it("gives version 1's defringe no mask copies", () => {
    expect(defringeV1Stage.mask).toBeUndefined();
  });
});

// A lens darkens light by where it lands on the sensor. With distortion
// corrected, an output corner shows light from well inside the sensor's corner
// (DSC01318, RX100 VII at 9 mm: radius 0.88), so measuring there by the output
// position gave it the corner's gain of 15, clamped to 4, and the corners near
// white. Lensfun corrects vignetting before it undistorts, for the same reason.
describe("vignetting on a corrected frame", () => {
  it("measures the radius where the pixel sits on the sensor, after the geometry warp", () => {
    for (const { glsl } of [vignetteLightStage, vignetteStage]) {
      expect(glsl).toContain("vec2 cen = srcUv - 0.5;");
      expect(glsl).not.toContain("sensorUv");
    }
  });
});

// SafeLight #278: the CA stage came and went with the open photo's profile, so
// thumbnails and exports of other photos drawn meanwhile gained or lost their
// correction. It is registered for good and rests by each photo's own values.
describe("chromatic aberration per photo", () => {
  it("is registered with the other stages, for the extension's lifetime", () => {
    expect(alwaysStages).toContain(caStage);
  });

  it("rests, passes and all, while the photo's own values correct nothing", () => {
    expect(caStage.dormantWhen).toEqual({ tcaModel: 0, caManual: 0 });
  });
});

// The CA inline replaces `lin` with a resample of the source, so a decode stage
// ordered ahead of it (capture sharpening, moiré reduction) would be discarded.
describe("decode order", () => {
  it("runs chromatic aberration ahead of every other decode stage", () => {
    expect(caStage.phase).toBe("decode");
    expect(caStage.priority).toBe(0);
  });
});

// Safelight 3.2.9 runs a window-safe stage on a native crop of a zoomed view:
// the pass places itself in the photo through sourceUv and reads its shifted
// red and blue back in the crop's own coordinates.
describe("chromatic aberration on a crop of the photo", () => {
  const pass = caStage.passes![0];

  it("declares itself window-safe, its reach the per-photo shift in pixels", () => {
    expect(caStage.windowSafe).toBe(true);
    expect(pass.reach).toEqual({ key: "caReach" });
    expect(caStage.uniforms.find((u) => u.key === "caReach")).toMatchObject({ glslType: "float", default: 0, computed: true });
  });

  it("measures the radius from the photo's centre, not the crop's", () => {
    expect(pass.glsl).toContain("vec2 cen = sourceUv(vUv) - 0.5;");
    expect(pass.glsl).not.toMatch(/vec2 cen = vUv/);
  });

  it("reads the shifted channels where they sit in the crop", () => {
    expect(pass.glsl).toContain("readPrev((uvR - uPassRect.xy) / uPassRect.zw).r");
    expect(pass.glsl).toContain("readPrev((uvB - uPassRect.xy) / uPassRect.zw).b");
  });
});
