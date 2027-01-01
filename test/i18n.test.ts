// Lens Correction for Safelight — MIT licensed (see LICENSE).
// Lens Correction in the interface's language (Safelight 3.2.11, #326). Its
// text is keyed by the English: the panels, the lens picker and the status
// line read it through api.i18n, and what it registers (the panel's title, the
// .lcp importer, Preferences ▸ Lens Correction) Safelight translates under the
// same keys. Every locale file translates every key the extension shows;
// en.json holds only the English plural forms. Undo's step names stay English.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LensUIState } from "../src/controller";
import type { LensfunLens } from "../src/db/types";
import { defaultState, type LensMode } from "../src/params";
import { fakeI18n, messageTable, type Message } from "../src/fake-i18n";
import manifest from "../safelight.json";

const controller = vi.hoisted(() => ({
  ui: null as LensUIState | null,
  updates: [] as { patch: Record<string, unknown>; label?: string }[],
  lensDb: [] as LensfunLens[],
}));

vi.mock("../src/controller", () => ({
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
  initController: () => {},
  disposeController: () => {},
  recompute: () => Promise.resolve(),
  lcpImportedElsewhere: () => {},
}));

vi.mock("../src/db/loader", () => ({
  loadLensDb: () => Promise.resolve([]),
  getCachedLensDb: () => controller.lensDb,
}));

import { activate } from "../src/index";
import { createLensPanel } from "../src/ui/panel";
import { createLensMaskPanel } from "../src/ui/mask-panel";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCALES = join(ROOT, "locales");
const TRANSLATIONS = manifest.languages.available.filter((code) => code !== "en");
const locale = (code: string) => messageTable(JSON.parse(readFileSync(join(LOCALES, `${code}.json`), "utf8")));

const placeholders = (message: Message) => {
  const texts = typeof message === "string" ? [message] : Object.values(message).filter((t) => t !== undefined);
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].sort();
};

/** Every literal key in the source, so the status lines no render below
 *  reaches (an import, Auto CA) are checked too. */
function sourceKeys(dir = join(ROOT, "src")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceKeys(path);
    if (!/\.ts$/.test(entry.name) || /\.(test|d)\.ts$/.test(entry.name) || entry.name === "fake-i18n.ts") return [];
    return [...readFileSync(path, "utf8").matchAll(/\bt\(("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)].map((m) =>
      m[1].startsWith("'") ? m[1].slice(1, -1) : (JSON.parse(m[1]) as string),
    );
  });
}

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
const KIT = new Set<unknown>([Panel, Slider, Button, SegmentedControl, Toggle, Badge, Stack, Section, TextInput, Text]);

function findAll(node: unknown, test: (el: Element) => boolean): Element[] {
  if (Array.isArray(node)) return node.flatMap((c) => findAll(c, test));
  if (!node || typeof node !== "object") return [];
  const el = node as Element;
  return [...(test(el) ? [el] : []), ...findAll(el.children, test)];
}

/** Renders the extension's own components inside the tree, down to the kit's. */
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  const el = node as Element;
  if (typeof el.type === "function" && !KIT.has(el.type)) return expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
  return { ...el, children: el.children.map(expand) };
}

/** An api whose every collapsible starts open and whose search box holds `query`. */
function fakeApi({ language = "en", messages = {} as Record<string, Message>, query = "" } = {}) {
  const { i18n, asked } = fakeI18n({ language, messages });
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Element => ({
      type,
      props: props ?? {},
      children: children.length > 0 ? children : props?.children !== undefined ? [props.children] : [],
    }),
    useState: <T>(init: T | (() => T)) => {
      const value = typeof init === "function" ? (init as () => T)() : init;
      const shown = typeof value === "boolean" ? true : value === "" ? query : value;
      return [shown, () => {}];
    },
    useRef: <T>(current: T) => ({ current }),
    useEffect: () => {},
    useMemo: <T>(make: () => T) => make(),
  };
  const commits: string[] = [];
  const scope = { getParams: () => ({}), setParams: () => {}, commit: (label: string) => void commits.push(label) };
  const api = {
    react,
    i18n,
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
    develop: { useParamScope: () => scope },
    stores: { useDevelopStore: { getState: () => ({ commitEdit: async () => {} }) } },
  } as unknown as Parameters<typeof createLensPanel>[0];
  return { api, asked, commits };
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

const uiState = (over: Partial<LensUIState> = {}, mode: LensMode = "profile"): LensUIState => ({
  profile: null,
  detectedName: null,
  source: null,
  state: { ...defaultState(true), mode, caAuto: true },
  photoId: "p1",
  status: null,
  busy: false,
  olderVignetting: false,
  imports: [{ kind: "xml", key: "mine.xml", label: "mine.xml (1 lens)" }],
  ...over,
});

/** What activate registers: the settings section, the panel and the importer. */
function registeredKeys(): string[] {
  const keys: string[] = [manifest.name];
  const { api } = fakeApi();
  activate({
    ...api,
    settings: { get: <T>(_key: string, fallback: T) => fallback, set: () => {}, onChange: () => () => {} },
    registerSettings: (s: { title: string; fields: { label: string; hint?: string }[] }) => {
      keys.push(s.title);
      for (const f of s.fields) keys.push(f.label, ...(f.hint ? [f.hint] : []));
    },
    registerPanel: (p: { title: string }) => void keys.push(p.title),
    registerPresetImporter: (i: { label: string }) => void keys.push(i.label),
    registerCatalogHooks: () => {},
  } as unknown as Parameters<typeof activate>[0]);
  return keys;
}

/** Every key Lens Correction shows: what it registers, what its panels ask
 *  for in every state they have, and the status lines in its source. */
function shownKeys(): Set<string> {
  const keys = new Set<string>([...registeredKeys(), ...sourceKeys()]);
  const show = (ui: LensUIState, lensDb: LensfunLens[] = [], query = "") => {
    controller.ui = ui;
    controller.lensDb = lensDb;
    const { api, asked } = fakeApi({ query });
    expand(createLensPanel(api)());
    for (const k of asked) keys.add(k);
  };
  for (const source of ["lensfun", "embedded", "lcp", "manual"] as const) show(uiState({ source, detectedName: "Lens" }));
  show(uiState({ busy: true, status: "Done.", olderVignetting: true }, "manual"));
  show(uiState(), [CANON_50], "zzz");
  show(uiState(), [CANON_50]);
  const { api, asked } = fakeApi();
  expand(createLensMaskPanel(api)());
  for (const k of asked) keys.add(k);
  return keys;
}

describe("Lens Correction in other languages", () => {
  beforeEach(() => {
    controller.updates.length = 0;
    controller.lensDb = [];
  });

  it("declares the languages it ships, and needs the Safelight that reads them", () => {
    const files = readdirSync(LOCALES).map((f) => f.replace(/\.json$/, "")).sort();
    expect([...manifest.languages.available].sort()).toEqual(files);
    expect(manifest.minAppVersion).toBe("3.2.11");
  });

  it("translates every key it shows, in every language, with the same placeholders", () => {
    const keys = [...shownKeys()].sort();
    for (const code of TRANSLATIONS) {
      const table = locale(code);
      expect(keys.filter((k) => !(k in table)), `${code} is missing`).toEqual([]);
      expect(Object.keys(table).filter((k) => !keys.includes(k)), `${code} has unused`).toEqual([]);
      for (const k of keys) expect(placeholders(table[k]), `${code} ${k}`).toEqual(placeholders(k));
    }
    const en = locale("en");
    expect(Object.keys(en).filter((k) => !keys.includes(k)), "en has unused").toEqual([]);
    for (const [k, message] of Object.entries(en)) {
      expect(typeof message, `en ${k} is a plural message`).toBe("object");
      expect(placeholders(message), `en ${k}`).toEqual(placeholders(k));
    }
  });

  it("names the panel, its corrections and sliders in the language in use, and keeps Undo's step names in English", () => {
    const fr = locale("fr");
    controller.ui = uiState({}, "profile");
    const { api } = fakeApi({ language: "fr", messages: fr });
    const tree = expand(createLensPanel(api)());
    const panel = findAll(tree, (e) => e.type === Panel)[0];
    expect(panel.props).toMatchObject({ id: "Lens Correction", title: fr["Lens Correction"] });
    const sections = findAll(tree, (e) => e.type === Section && e.props.enabled !== undefined);
    expect(sections.map((s) => s.props.title)).toEqual([fr.Distortion, fr["Chromatic aberration"], fr.Vignetting]);
    expect(findAll(tree, (e) => e.type === Slider).map((s) => s.props.label)).toContain(fr.Defringe);
    (sections[0].props.onEnabledChange as (v: boolean) => void)(false);
    expect(controller.updates).toEqual([{ patch: { distortionEnabled: false }, label: "Lens Distortion off" }]);
  });

  it("labels the mask's sliders in the language in use, and keeps Undo's step names in English", () => {
    const de = locale("de");
    const { api, commits } = fakeApi({ language: "de", messages: de });
    const sliders = findAll(expand(createLensMaskPanel(api)()), (e) => e.type === Slider);
    expect(sliders.map((s) => s.props.label)).toEqual([de.Vignetting, de.Defringe, de["Purple hue"], de["Green hue"], de["Hue radius"]]);
    (sliders[0].props.onCommit as () => void)();
    expect(commits).toEqual(["Lens Vignetting"]);
  });
});
