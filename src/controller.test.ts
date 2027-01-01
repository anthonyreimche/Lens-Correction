import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ComputeUniformsInput, DevelopState, EditSnapshot, EditState, ProcessingStageContribution, SafelightAPI } from "./safelight";
import { fakePhoto } from "./fake-photo";
import { fakeI18n } from "./fake-i18n";
import type { LensfunLens } from "./db/types";
import { STAGE, STATE_KEY, VIGNETTE_ORDER_KEY } from "./params";
import {
  disposeController,
  getUIStore,
  importLensProfile,
  initController,
  pickLens,
  recompute,
  removeImport,
  updateVignetting,
} from "./controller";

const { db, customLens } = vi.hoisted(() => {
  const lens = (id: string, maker: string, model: string, over: Partial<LensfunLens> = {}): LensfunLens => ({
    id,
    maker,
    model,
    mounts: [],
    cropFactor: 1,
    type: "rectilinear",
    focalMin: 50,
    focalMax: 50,
    apertureMin: 1.8,
    apertureMax: 16,
    distortion: [{ focal: 50, model: "poly3", k: [0.01] }],
    tca: [],
    vignetting: [],
    ...over,
  });
  const compactZoom = { focalMin: 8.8, focalMax: 36.8, cropFactor: 2.7 };
  return {
    customLens: lens("custom99", "Sony", "E 99mm F1.0 Custom", { mounts: ["Sony E"] }),
    db: [
      lens("g7x", "Canon", "Canon PowerShot G7 X & compatibles", {
        ...compactZoom,
        cameras: [{ maker: "Canon", model: "Canon PowerShot G7 X" }],
      }),
      lens("g5x", "Canon", "Canon PowerShot G5 X & compatibles", {
        ...compactZoom,
        cameras: [{ maker: "Canon", model: "Canon PowerShot G5 X" }],
      }),
      lens("ef50", "Canon", "EF 50mm f/1.8 STM"),
      lens("sigma50", "Sigma", "50mm F1.4 DG HSM | A"),
      lens("dark35", "Sigma", "35mm F1.2 DG", {
        focalMin: 35,
        focalMax: 35,
        vignetting: [{ focal: 35, aperture: 1.2, distance: 1000, k: [-0.5, -0.1, 0.05] }],
      }),
    ],
  };
});

vi.mock("./db/loader", () => ({
  loadLensDb: () => Promise.resolve(db),
  getCachedLensDb: () => db,
  findLensById: (id: string) => db.find((l) => l.id === id) ?? null,
  importLensfunXml: () => {
    db.push(customLens);
    return Promise.resolve({ lenses: [customLens], skipped: 0 });
  },
  importedLensFiles: () => Promise.resolve(db.includes(customLens) ? [{ key: "mine.xml", name: "mine.xml", count: 1 }] : []),
  removeLensfunXml: () => {
    if (db.includes(customLens)) db.splice(db.indexOf(customLens), 1);
    return Promise.resolve();
  },
}));

const { resolveEmbedded } = vi.hoisted(() => ({
  resolveEmbedded: vi.fn((_api: unknown, photoId: string) =>
    Promise.resolve(
      photoId === "dng-1"
        ? { lensId: "embedded", lensName: "Embedded", source: "embedded", distortion: null, tca: null, vignetting: null }
        : null,
    ),
  ),
}));

vi.mock("./features/embedded", () => ({ resolveEmbedded }));

interface FakeStore<T> {
  (): T;
  getState(): T;
  setState(patch: Partial<T>): void;
  subscribe(listener: (state: T, prev: T) => void): () => void;
}

type FakeDevelop = Pick<DevelopState, "photoId" | "paramBag" | "setParam" | "setDynParam" | "setDynParams" | "commitEdit" | "sourceSize" | "params" | "history" | "historyIndex">;

function store<T>(initial: T): FakeStore<T> {
  let state = initial;
  const listeners = new Set<(state: T, prev: T) => void>();
  return Object.assign(() => state, {
    getState: () => state,
    setState(patch: Partial<T>) {
      const prev = state;
      state = { ...state, ...patch };
      for (const listener of listeners) listener(state, prev);
    },
    subscribe(listener: (state: T, prev: T) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
}

const photos = [
  fakePhoto({ id: "g7x-1", exif: { cameraMake: "Canon", cameraModel: "Canon PowerShot G7 X", lens: "8.8-36.8 mm" } }),
  fakePhoto({ id: "g7x-2", exif: { cameraMake: "Canon", cameraModel: "Canon PowerShot G7 X", lens: "8.8-36.8 mm" } }),
  fakePhoto({ id: "g5x-1", exif: { cameraMake: "Canon", cameraModel: "Canon PowerShot G5 X", lens: "8.8-36.8 mm" } }),
  fakePhoto({ id: "r5-1", exif: { cameraMake: "Canon", cameraModel: "Canon EOS R5", lens: "EF 50mm f/1.8 STM" } }),
  fakePhoto({ id: "dng-1", exif: { cameraMake: "Canon", cameraModel: "Canon EOS R5", lens: "EF 50mm f/1.8 STM" } }),
  fakePhoto({
    id: "r5-dark",
    filename: "dark.CR3",
    exif: { cameraMake: "Canon", cameraModel: "Canon EOS R5", lens: "35mm F1.2 DG", focalLength: 35, aperture: 1.2 },
  }),
  fakePhoto({ id: "a7-1", exif: { cameraMake: "Sony", cameraModel: "ILCE-7M3", lens: "E 99mm F1.0 Custom", focalLength: 50 } }),
];

let settings: Map<string, unknown>;
let develop: FakeStore<FakeDevelop>;
let fakeApi: SafelightAPI;
let edits: Map<string, EditState>;
let patches: { photoId: string; patch: Record<string, unknown>; label: string }[];

const open = async (photoId: string) => {
  develop.setState({ photoId, paramBag: {} });
  await recompute();
};
const appliedLensId = () => getUIStore().getState().profile?.lensId;

beforeEach(() => {
  settings = new Map();
  edits = new Map();
  patches = [];
  develop = store<FakeDevelop>({
    photoId: null,
    paramBag: {},
    setParam: () => {},
    setDynParam: (key, value) => develop.setState({ paramBag: { ...develop.getState().paramBag, [key]: value } }),
    setDynParams: () => {},
    commitEdit: async () => {},
    sourceSize: { width: 0, height: 0, fullWidth: 0, fullHeight: 0, native: false },
    params: { processVersion: 2 } as DevelopState["params"],
    history: [],
    historyIndex: -1,
  });
  const api = {
    i18n: fakeI18n().i18n,
    settings: {
      get: <T>(key: string, fallback: T): T => (settings.has(key) ? (settings.get(key) as T) : fallback),
      set: (key: string, value: unknown) => void settings.set(key, value),
      onChange: () => () => {},
    },
    develop: { labels: { updateProcessing: "Update processing" } },
    catalog: {
      getEditState: async (photoId: string) => edits.get(photoId) ?? null,
      applyBagPatch: async (photoId: string, patch: Record<string, unknown>, label: string) => {
        patches.push({ photoId, patch, label });
        return true;
      },
    },
    stores: {
      useDevelopStore: develop,
      useCatalogStore: store({ photos }),
      create: () => <T>(init: () => T) => store(init()),
    },
    registerProcessingStage: (c: ProcessingStageContribution) => {
      stageCalls.push(`+${c.id}`);
      stages.set(c.id, c);
    },
    unregisterProcessingStage: (id: string) => void stageCalls.push(`-${id}`),
  };
  stageCalls.length = 0;
  stages.clear();
  fakeApi = api as unknown as SafelightAPI;
  initController(fakeApi);
});

afterEach(() => disposeController());

const stageCalls: string[] = [];
const stages = new Map<string, ProcessingStageContribution>();

// SafeLight #278: other photos' thumbnails and exports drawn while a photo is
// open keep their own correction, whatever the open photo's lens wants.
describe("the stage set", () => {
  it("holds the CA stage from the start, and as photos open", async () => {
    expect(stageCalls).toContain("+com.safelight.lens-correction.ca");
    await open("r5-1");
    await open("g7x-1");
    expect(stageCalls.filter((c) => c.endsWith(".ca"))).toEqual(["+com.safelight.lens-correction.ca"]);
  });
});

// Undo, redo, a paste or a preset can change the panel's state without changing
// the photo; the values drawn must follow it, since they never count as an edit
// of their own and so aren't restored with it reliably.
describe("working the values out again", () => {
  it("follows a change of its own state the panel didn't make", async () => {
    const pushed: Record<string, unknown>[] = [];
    develop.setState({ setDynParams: (patch) => void pushed.push(patch) });
    await open("r5-1");
    expect(pushed.at(-1)?.["com.safelight.lens-correction.distortion.distModel"]).not.toBe(0);

    develop.setState({ paramBag: { [STATE_KEY]: { mode: "off" } } });
    await vi.waitFor(() => expect(pushed.at(-1)?.["com.safelight.lens-correction.distortion.distModel"]).toBe(0));
  });

  it("leaves other bag changes alone", async () => {
    const pushed: Record<string, unknown>[] = [];
    develop.setState({ setDynParams: (patch) => void pushed.push(patch) });
    await open("r5-1");
    const before = pushed.length;
    develop.setState({ paramBag: { ...develop.getState().paramBag, "other.stage.amount": 1 } });
    await Promise.resolve();
    expect(pushed.length).toBe(before);
  });
});

describe("remembered lens picks", () => {
  it("remembers a pick on a fixed-lens body under the body", async () => {
    await open("g7x-1");
    pickLens("sigma50", "Sigma 50mm F1.4 DG HSM | A");
    expect(settings.get("rememberedLenses")).toEqual({ "camera:canon|powershotg7x": "sigma50" });
  });

  it("applies it to later photos from the same body", async () => {
    await open("g7x-1");
    pickLens("sigma50", "Sigma 50mm F1.4 DG HSM | A");
    await open("g7x-2");
    expect(appliedLensId()).toBe("sigma50");
  });

  it("does not carry it to another body that writes the same lens string", async () => {
    await open("g7x-1");
    pickLens("sigma50", "Sigma 50mm F1.4 DG HSM | A");
    await open("g5x-1");
    expect(appliedLensId()).toBe("g5x");
  });

  it("keys a pick on an interchangeable lens by the EXIF lens string", async () => {
    await open("r5-1");
    pickLens("sigma50", "Sigma 50mm F1.4 DG HSM | A");
    expect(settings.get("rememberedLenses")).toEqual({ "EF 50mm f/1.8 STM": "sigma50" });
  });

  it("still applies picks saved under an interchangeable lens string", async () => {
    settings.set("rememberedLenses", { "EF 50mm f/1.8 STM": "sigma50" });
    await open("r5-1");
    expect(appliedLensId()).toBe("sigma50");
  });
});

describe("importing a Lensfun file", () => {
  afterEach(() => void (db.includes(customLens) && db.splice(db.indexOf(customLens), 1)));

  it("applies an imported lens to the open photo", async () => {
    await open("a7-1");
    await importLensProfile(new File(["<lensdatabase/>"], "mine.xml"));
    expect(appliedLensId()).toBe("custom99");
    expect(getUIStore().getState().status).toBe("Imported 1 lens from mine.xml.");
  });

  it("lists the file among the imports", async () => {
    await open("a7-1");
    await importLensProfile(new File(["<lensdatabase/>"], "mine.xml"));
    expect(getUIStore().getState().imports).toEqual([{ kind: "xml", key: "mine.xml", label: "mine.xml (1 lens)" }]);
  });

  it("re-resolves the open photo when the file is removed", async () => {
    await open("a7-1");
    await importLensProfile(new File(["<lensdatabase/>"], "mine.xml"));
    await removeImport({ kind: "xml", key: "mine.xml", label: "mine.xml (1 lens)" });
    expect(appliedLensId()).not.toBe("custom99");
    expect(getUIStore().getState().imports).toEqual([]);
  });
});

describe("embedded corrections setting", () => {
  const source = () => getUIStore().getState().source;

  it("applies a photo's embedded correction when on", async () => {
    await open("dng-1");
    expect(source()).toBe("embedded");
  });

  it("falls back to Lensfun when off", async () => {
    settings.set("embeddedCorrections", false);
    await open("dng-1");
    expect(appliedLensId()).toBe("ef50");
  });

  it("re-resolves the open photo when it changes", async () => {
    await open("dng-1");
    settings.set("embeddedCorrections", false);
    await recompute();
    expect(appliedLensId()).toBe("ef50");
  });
});

// A zoomed view on Safelight 3.2.9 draws the CA pass on a crop of the photo,
// as far around it as the stage's reach; the reach is in the decoded pixels.
describe("the CA reach", () => {
  const reachKey = "com.safelight.lens-correction.ca.caReach";

  it("is nothing until a size is known, then worked out from the decoded size when it arrives", async () => {
    const pushed: Record<string, unknown>[] = [];
    develop.setState({ setDynParams: (patch) => void pushed.push(patch) });
    await open("r5-1");
    develop.setState({ paramBag: { [STATE_KEY]: { mode: "manual", chromaticAberration: 100 } } });
    await vi.waitFor(() => expect(pushed.at(-1)?.["com.safelight.lens-correction.ca.caManual"]).toBe(100));
    expect(pushed.at(-1)?.[reachKey]).toBe(0);

    develop.setState({ sourceSize: { width: 4096, height: 2731, fullWidth: 8192, fullHeight: 5464, native: true } });
    await vi.waitFor(() => expect(pushed.at(-1)?.[reachKey]).toBe(Math.ceil(0.032 * 0.5 * Math.hypot(8192, 5464)) + 2));
  });
});

// Safelight 3.2.10: an export of a photo that isn't open in Develop draws what
// each stage's computeUniforms works out, since such a photo holds only what
// was stored when it was last open, and one never opened holds none.
describe("values for an export of a photo that isn't open", () => {
  const SIZE = { width: 8192, height: 5464 };
  const input = (photoId: string, paramBag: Record<string, unknown> = {}): ComputeUniformsInput => ({
    photo: photos.find((p) => p.id === photoId)!,
    paramBag,
    sourceSize: SIZE,
    readSourceSample: async () => null,
  });

  /** Every stage's values for `photo`, under their qualified keys, as the open photo's bag holds them. */
  async function exported(photo: ComputeUniformsInput): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (const [id, stage] of stages) {
      const values = await stage.computeUniforms?.(photo);
      for (const [key, value] of Object.entries(values ?? {})) out[`${id}.${key}`] = value;
    }
    return out;
  }

  /** What the open photo's bag gets once Develop has decoded it at SIZE. */
  async function openValues(photoId: string, paramBag: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const pushed: Record<string, unknown>[] = [];
    develop.setState({
      setDynParams: (patch) => void pushed.push(patch),
      sourceSize: { width: 4096, height: 2732, fullWidth: SIZE.width, fullHeight: SIZE.height, native: true },
    });
    develop.setState({ photoId, paramBag });
    await recompute();
    return pushed.at(-1) ?? {};
  }

  it("matches what the photo draws open in Develop, for a photo never opened", async () => {
    const values = await exported(input("r5-1"));
    expect(values["com.safelight.lens-correction.distortion.distModel"]).not.toBe(0);
    expect(values).toEqual(await openValues("r5-1"));
  });

  it("works from another photo than the one open", async () => {
    await open("g7x-1");
    const values = await exported(input("r5-1"));
    expect(values).toEqual(await openValues("r5-1"));
  });

  it("follows the photo's own stored settings", async () => {
    const bag = { [STATE_KEY]: { mode: "off" } };
    const values = await exported(input("r5-1", bag));
    expect(values["com.safelight.lens-correction.distortion.distModel"]).toBe(0);
    expect(values).toEqual(await openValues("r5-1", bag));
  });

  it("gives each stage only its own computed uniforms, by their keys", async () => {
    for (const [id, stage] of stages) {
      const declared = new Set([...stage.uniforms, ...(stage.passes ?? []).flatMap((p) => p.uniforms ?? [])].filter((u) => u.computed).map((u) => u.key));
      const values = (await stage.computeUniforms?.(input("r5-1"))) ?? {};
      for (const key of Object.keys(values)) expect(declared, `${id} returned ${key}`).toContain(key);
    }
  });

  it("gives computeUniforms only to stages with computed uniforms to fill, which core would warn about", () => {
    for (const [id, stage] of stages) {
      const declared = [...stage.uniforms, ...(stage.passes ?? []).flatMap((p) => p.uniforms ?? [])].some((u) => u.computed);
      expect(stage.computeUniforms !== undefined, id).toBe(declared);
    }
  });

  it("works the lens out once for a photo, however many stages ask", async () => {
    resolveEmbedded.mockClear();
    await exported(input("dng-1"));
    expect(resolveEmbedded).toHaveBeenCalledTimes(1);
  });
});

// A photo edited before 1.6.0 keeps its vignetting corrected after the tone
// curve, and so its look, until its owner updates it.
describe("the order vignetting is corrected in", () => {
  const LIGHT = `${STAGE.vignetteLight}.vigK1`;
  const TONE = `${STAGE.vignette}.vigK1`;
  const step = (label: string, timestamp: number, paramBag: Record<string, unknown> = {}) =>
    ({ label, timestamp, paramBag, params: { processVersion: 2 } }) as EditSnapshot;
  const ORIGINAL = step("Original", 1);
  const OLD_EDIT = [ORIGINAL, step("Exposure", 2)];
  const newEdit = () => [ORIGINAL, step("Exposure", Date.now() + 1)];

  let pushed: Record<string, unknown>[];
  async function openWith(history: EditSnapshot[], paramBag: Record<string, unknown> = {}): Promise<void> {
    pushed = [];
    develop.setState({
      setDynParams: (patch) => {
        pushed.push(patch);
        develop.setState({ paramBag: { ...develop.getState().paramBag, ...patch } });
      },
    });
    develop.setState({ photoId: "r5-dark", paramBag, history, historyIndex: history.length - 1 });
    await recompute();
  }
  const bag = () => develop.getState().paramBag;
  const older = () => getUIStore().getState().olderVignetting;

  it("is the light's for a photo never edited and for a new edit", async () => {
    for (const history of [[ORIGINAL], newEdit()]) {
      await openWith(history);
      expect(bag()).toMatchObject({ [LIGHT]: -0.5, [TONE]: 0, [VIGNETTE_ORDER_KEY]: 1 });
      expect(older()).toBe(false);
    }
  });

  it("stays the older one for an edit made before, and says so", async () => {
    await openWith(OLD_EDIT);
    expect(bag()).toMatchObject({ [LIGHT]: 0, [TONE]: -0.5, [VIGNETTE_ORDER_KEY]: 0 });
    expect(older()).toBe(true);
  });

  it("has nothing to update while the older order corrects no vignetting", async () => {
    await openWith(OLD_EDIT, { [STATE_KEY]: { mode: "profile", vignetteEnabled: false } });
    expect(older()).toBe(false);
  });

  it("remembers when it first ran, so a restart doesn't move the line", () => {
    expect(settings.get("vignetteLightSince")).toBeTypeOf("number");
    disposeController();
    settings.set("vignetteLightSince", 5);
    initController(fakeApi);
    expect(settings.get("vignetteLightSince")).toBe(5);
  });

  it("updates the open photo as one history step", async () => {
    await openWith(OLD_EDIT);
    await updateVignetting();
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      photoId: "r5-dark",
      label: "Update processing",
      patch: { [LIGHT]: -0.5, [TONE]: 0, [VIGNETTE_ORDER_KEY]: 1 },
    });
  });

  it("follows undo and redo across the update", async () => {
    await openWith([...OLD_EDIT, step("Update processing", 3, { [VIGNETTE_ORDER_KEY]: 1 })]);
    expect(bag()).toMatchObject({ [LIGHT]: -0.5, [TONE]: 0 });
    develop.setState({ historyIndex: 1 });
    await vi.waitFor(() => expect(bag()).toMatchObject({ [LIGHT]: 0, [TONE]: -0.5, [VIGNETTE_ORDER_KEY]: 0 }));
    develop.setState({ historyIndex: 2 });
    await vi.waitFor(() => expect(bag()).toMatchObject({ [LIGHT]: -0.5, [TONE]: 0, [VIGNETTE_ORDER_KEY]: 1 }));
  });

  // Safelight shows a step and its values in one change, so the values can hold
  // the new order already.
  it("stops offering the update once a step carries it, and offers it again after undo", async () => {
    await openWith(OLD_EDIT);
    const oldBag = bag();
    const newBag = { ...oldBag, [LIGHT]: -0.5, [TONE]: 0, [VIGNETTE_ORDER_KEY]: 1 };
    const history = [...OLD_EDIT, step("Update processing", 3, newBag)];
    for (let i = 0; i < 2; i++) {
      develop.setState({ history, historyIndex: 2, paramBag: newBag });
      await vi.waitFor(() => expect(older()).toBe(false));
      develop.setState({ historyIndex: 1, paramBag: oldBag });
      await vi.waitFor(() => expect(older()).toBe(true));
    }
  });

  it("puts its values back when the same edit is loaded again without them", async () => {
    await openWith(OLD_EDIT);
    develop.setState({ paramBag: {} });
    await vi.waitFor(() => expect(bag()).toMatchObject({ [LIGHT]: 0, [TONE]: -0.5, [VIGNETTE_ORDER_KEY]: 0 }));
  });

  it("works nothing out again for a step that keeps the order", async () => {
    await openWith(OLD_EDIT);
    const before = pushed.length;
    develop.setState({ history: [...OLD_EDIT, step("Contrast", 4)], historyIndex: 2 });
    await Promise.resolve();
    expect(pushed.length).toBe(before);
  });

  it("is the photo's own in an export or a thumbnail of a photo that isn't open", async () => {
    const drawn = async (stack: EditSnapshot[] | null, paramBag: Record<string, unknown> = {}) => {
      if (stack) edits.set("r5-dark", { photoId: "r5-dark", stack, currentIndex: stack.length - 1 });
      else edits.delete("r5-dark");
      const input: ComputeUniformsInput = {
        photo: photos.find((p) => p.id === "r5-dark")!,
        paramBag,
        sourceSize: { width: 6000, height: 4000 },
        readSourceSample: async () => null,
      };
      const light = await stages.get(STAGE.vignetteLight)!.computeUniforms!(input);
      const tone = await stages.get(STAGE.vignette)!.computeUniforms!(input);
      return [light?.vigK1, tone?.vigK1];
    };
    expect(await drawn(null)).toEqual([-0.5, 0]);
    expect(await drawn(newEdit())).toEqual([-0.5, 0]);
    expect(await drawn(OLD_EDIT)).toEqual([0, -0.5]);
    expect(await drawn(OLD_EDIT, { [VIGNETTE_ORDER_KEY]: 1 })).toEqual([-0.5, 0]);
  });
});
