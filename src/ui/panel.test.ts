// The dock's Lens Correction panel, rendered without React or a DOM, as the
// mask panel's test does: createElement builds a plain tree, children given as
// a prop or as arguments alike, and the panel's store is a plain object.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SafelightAPI } from "../safelight";
import type { LensUIState } from "../controller";
import { defaultState } from "../params";
import type { LensfunLens } from "../db/types";

const controller = vi.hoisted(() => ({
  ui: null as LensUIState | null,
  updates: [] as { patch: Record<string, unknown>; label?: string }[],
  lensDb: [] as LensfunLens[],
}));

vi.mock("../controller", () => ({
  getUIStore: () => <T>(select: (s: LensUIState) => T) => select(controller.ui!),
  updateVignetting: () => {
    controller.updates.push({ patch: {}, label: "update vignetting" });
    return Promise.resolve();
  },
  updateState: (patch: Record<string, unknown>, label?: string) => {
    controller.updates.push({ patch, label });
    return Promise.resolve();
  },
  pickLens: () => {},
  runAutoCa: () => Promise.resolve(),
  clearAutoCa: () => {},
  importLensProfile: () => Promise.resolve(),
  removeImport: () => Promise.resolve(),
}));

vi.mock("../db/loader", () => ({
  loadLensDb: () => Promise.resolve([]),
  getCachedLensDb: () => controller.lensDb,
}));

import { createLensPanel } from "./panel";
import { fakeI18n } from "../fake-i18n";

interface Element {
  type: unknown;
  props: Record<string, unknown>;
  children: unknown[];
}

const Panel = () => null;
const Slider = () => null;
const Button = () => null;
const SegmentedControl = () => null;
const Toggle = () => null;
const Badge = () => null;
const Stack = () => null;
const Section = () => null;
const TextInput = () => null;
const Text = () => null;

function findAll(node: unknown, test: (el: Element) => boolean): Element[] {
  if (Array.isArray(node)) return node.flatMap((c) => findAll(c, test));
  if (!node || typeof node !== "object") return [];
  const el = node as Element;
  return [...(test(el) ? [el] : []), ...findAll(el.children, test)];
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node && typeof node === "object" ? textOf((node as Element).children) : "";
}

function rig() {
  let slots: unknown[] = [];
  let cursor = 0;
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({
      type,
      props: props ?? {},
      children: children.length > 0 ? children : props?.children !== undefined ? [props.children] : [],
    }),
    useState: <T>(init: T | (() => T)) => {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof init === "function" ? (init as () => T)() : init;
      return [slots[at] as T, (v: T) => void (slots[at] = v)];
    },
    useRef: <T>(current: T) => ({ current }),
    useEffect: () => {},
    useMemo: <T>(make: () => T) => make(),
  };
  const api = {
    react,
    i18n: fakeI18n().i18n,
    components: { Panel, Slider },
    ui: {
      Button,
      SegmentedControl,
      Toggle,
      Badge,
      Stack,
      Section,
      TextInput,
      Text,
      tokens: { scrim: "var(--color-scrim)", shadowMenu: "var(--shadow-menu)" },
    },
    stores: { useDevelopStore: { getState: () => ({ commitEdit: async () => {} }) } },
  } as unknown as SafelightAPI;
  const LensPanel = createLensPanel(api);
  const render = () => {
    cursor = 0;
    return LensPanel() as unknown as Element;
  };
  const openPicker = (): Element => {
    slots[1] = true;
    const picker = findAll(render(), (e) => typeof e.type === "function" && "onClose" in e.props)[0];
    return (picker.type as (p: Record<string, unknown>) => Element)(picker.props);
  };
  return { render, openPicker, reset: () => (slots = []) };
}

const CANON_50 = {
  id: "l1",
  maker: "Canon",
  model: "EF 50mm f/1.8 STM",
  mounts: ["Canon EF"],
  cropFactor: 1,
  type: "rectilinear",
  focalMin: 50,
  focalMax: 50,
} as LensfunLens;

const uiState = (over: Partial<LensUIState> = {}): LensUIState => ({
  profile: null,
  detectedName: null,
  source: null,
  state: defaultState(true),
  photoId: "p1",
  status: null,
  busy: false,
  olderVignetting: false,
  imports: [],
  ...over,
});

describe("Lens Correction panel", () => {
  beforeEach(() => {
    controller.ui = uiState();
    controller.updates.length = 0;
    controller.lensDb = [];
  });

  it("puts the no-profile guidance in the lens name's tooltip, not a line of its own", () => {
    const tree = rig().render();
    const name = findAll(tree, (e) => e.type === Text && textOf(e) === "No lens detected")[0];
    expect(name.props.truncate).toBe(true);
    expect(name.props.title).toBe("No matching profile found. Click Edit to choose a lens.");
    expect(textOf(tree)).not.toMatch(/No matching profile found/);
  });

  it("titles a detected lens with its name", () => {
    controller.ui = uiState({ detectedName: "Canon EF 50mm f/1.8 STM", source: "lensfun" });
    const name = findAll(rig().render(), (e) => e.type === Text && textOf(e) === "Canon EF 50mm f/1.8 STM")[0];
    expect(name.props.title).toBe("Canon EF 50mm f/1.8 STM");
  });

  it("marks the profile's source with the kit's badge", () => {
    controller.ui = uiState({ detectedName: "Canon EF 50mm f/1.8 STM", source: "lcp" });
    const badges = findAll(rig().render(), (e) => e.type === Badge);
    expect(badges.map(textOf)).toEqual(["Adobe LCP"]);
  });

  // Each correction's section carries its own switch in the header; a history
  // step is named as the sliders' are, saying whether it went on or off.
  it("switches each correction from its section's header, as one history step", () => {
    const sections = findAll(rig().render(), (e) => e.type === Section);
    expect(sections.map((s) => s.props.title)).toEqual(["Distortion", "Chromatic aberration", "Vignetting"]);
    expect(sections.map((s) => s.props.enabled)).toEqual([true, true, true]);
    for (const s of sections) (s.props.onEnabledChange as (v: boolean) => void)(false);
    (sections[0].props.onEnabledChange as (v: boolean) => void)(true);
    expect(controller.updates).toEqual([
      { patch: { distortionEnabled: false }, label: "Lens Distortion off" },
      { patch: { caEnabled: false }, label: "Lens Chromatic aberration off" },
      { patch: { vignetteEnabled: false }, label: "Lens Vignetting off" },
      { patch: { distortionEnabled: true }, label: "Lens Distortion on" },
    ]);
  });

  it("hands each section the state of its own correction", () => {
    controller.ui = uiState({ state: { ...defaultState(true), distortionEnabled: false, vignetteEnabled: false } });
    const sections = findAll(rig().render(), (e) => e.type === Section);
    expect(sections.map((s) => s.props.enabled)).toEqual([false, true, false]);
  });

  it("keeps Auto crop inside the Distortion section, the one switch that governs it", () => {
    const sections = findAll(rig().render(), (e) => e.type === Section);
    const inside = (s: Element) => findAll(s, (e) => e.type === Toggle).map((t) => t.props.label);
    expect(inside(sections[0])).toEqual(["Auto crop"]);
    expect(inside(sections[1])).toEqual([]);
    expect(inside(sections[2])).toEqual([]);
    const crop = findAll(sections[0], (e) => e.type === Toggle)[0];
    (crop.props.onChange as (v: boolean) => void)(false);
    expect(controller.updates).toEqual([{ patch: { autoCrop: false }, label: "Lens Auto crop off" }]);
  });

  it("shows no per-correction switches outside profile mode, where the profile's corrections don't apply", () => {
    for (const mode of ["manual", "off"] as const) {
      controller.ui = uiState({ state: { ...defaultState(true), mode } });
      const tree = rig().render();
      expect(findAll(tree, (e) => e.type === Section)).toEqual([]);
      expect(findAll(tree, (e) => e.type === Toggle)).toEqual([]);
    }
  });

  it("groups its sliders in the kit's stack, two pixels apart", () => {
    const stacks = findAll(rig().render(), (e) => e.type === Stack);
    expect(stacks.length).toBeGreaterThan(0);
    for (const s of stacks) expect(s.props.gap).toBe(2);
    expect(findAll(stacks[0], (e) => e.type === Slider).map((s) => s.props.label)).toEqual(["Distortion", "Defringe"]);
  });

  it("names each imported profile in the kit's text, cut to one line", () => {
    controller.ui = uiState({ imports: [{ kind: "lcp", key: "a", label: "Sigma 35mm f/1.4 DG HSM | A" }] });
    const r = rig();
    r.render();
    const toggle = findAll(r.render(), (e) => e.type === Button && /Imported profiles/.test(textOf(e)))[0];
    (toggle.props.onClick as () => void)();
    const label = findAll(r.render(), (e) => e.type === Text && textOf(e) === "Sigma 35mm f/1.4 DG HSM | A")[0];
    expect(label.props).toMatchObject({ truncate: true, title: "Sigma 35mm f/1.4 DG HSM | A" });
  });

  it("shows the last result in the kit's small muted text, as a status", () => {
    controller.ui = uiState({ status: "Auto CA failed." });
    const line = findAll(rig().render(), (e) => e.type === Text && textOf(e) === "Auto CA failed.")[0];
    expect(line.props).toMatchObject({ size: "xs", tone: "muted", role: "status" });
  });

  it("offers to update vignetting only while the photo's is in the older order", () => {
    const button = () => findAll(rig().render(), (e) => e.type === Button && textOf(e) === "Update vignetting");
    expect(button()).toEqual([]);
    controller.ui = uiState({ olderVignetting: true });
    const [update] = button();
    expect(update.props.title).toMatch(/Undo puts it back/);
    (update.props.onClick as () => void)();
    expect(controller.updates).toEqual([{ patch: {}, label: "update vignetting" }]);
  });

  it("heads each maker's lenses with the kit's section and shows details in muted text", () => {
    controller.lensDb = [CANON_50];
    const picker = rig().openPicker();
    const sections = findAll(picker, (e) => e.type === Section);
    expect(sections.map((s) => s.props.title)).toEqual(["Canon"]);
    expect(findAll(picker, (e) => e.type === Text && e.props.tone === "muted").length).toBeGreaterThan(0);
  });

  it("says the database is loading in the kit's text", () => {
    const picker = rig().openPicker();
    const note = findAll(picker, (e) => e.type === Text && textOf(e) === "Loading lens database…")[0];
    expect(note.props.tone).toBe("secondary");
  });

  it("dims behind the picker and shadows its card with the theme's dialogue tokens", () => {
    const picker = rig().openPicker();
    const styles = findAll(picker, (e) => !!e.props.style).map((e) => e.props.style as Record<string, unknown>);
    expect(styles[0].background).toBe("var(--color-scrim)");
    expect(styles[1].boxShadow).toBe("var(--shadow-menu)");
    expect(JSON.stringify(styles)).not.toMatch(/rgba?\(|#[0-9a-f]{3,8}\b/i);
  });

  it("sets no inline type in the panel or the picker", () => {
    controller.ui = uiState({ detectedName: "Canon EF 50mm f/1.8 STM", source: "lensfun", status: "Done." });
    controller.lensDb = [CANON_50];
    const r = rig();
    for (const tree of [r.render(), r.openPicker()]) {
      const styled = findAll(tree, (e) => {
        const style = e.props.style as Record<string, unknown> | undefined;
        return !!style && ("fontSize" in style || "fontWeight" in style || "textTransform" in style || "color" in style);
      });
      expect(styled).toEqual([]);
    }
  });
});
