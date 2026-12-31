// Parse Lensfun XML database files into LensfunLens records (src/db/types.ts).
// Tiny XML parser — good enough for Lensfun's simple, well-formed XML.
// No dependencies needed.

/**
 * @param {string[]} xmlDocuments
 * @returns {{ lenses: import("./types").LensfunLens[], droppedDuplicates: number, skipped: number }}
 */
export function buildLensDatabase(xmlDocuments) {
  const parsed = xmlDocuments.map(parseXml);
  const cameras = parsed.flatMap((p) => p.cameras);
  const allLenses = parsed.flatMap((p) => p.lenses);
  const skipped = parsed.reduce((n, p) => n + p.skipped, 0);

  // Only a repeat of maker, model, crop factor and mount set is a duplicate:
  // Lensfun lists one lens once per calibrated crop factor, and each is kept.
  // A repeat takes the later listing's calibration, so an entry added after a
  // stock one recalibrates it. On an id collision the first listing keeps the
  // plain id, as in earlier releases, so persisted ids still resolve.
  const slotByKey = new Map();
  const usedIds = new Set();
  const lenses = [];
  for (const lens of allLenses) {
    const key = lensKey(lens);
    const slot = slotByKey.get(key);
    if (slot !== undefined) {
      lenses[slot] = { ...lens, id: lenses[slot].id };
      continue;
    }
    slotByKey.set(key, lenses.length);
    lens.id = uniqueId(lens, usedIds);
    usedIds.add(lens.id);
    lenses.push(lens);
  }
  for (const lens of lenses) {
    if (isFixedLens(lens.mounts)) lens.cameras = camerasOnMounts(cameras, lens.mounts);
  }

  lenses.sort(byName);
  return { lenses, droppedDuplicates: allLenses.length - lenses.length, skipped };
}

/**
 * Lay imported lenses over a database: a lens already in it takes the imported
 * calibration under its existing id (keeping its bodies if the import names
 * none), and a new lens is added under an id no other lens has.
 * @param {import("./types").LensfunLens[]} base
 * @param {import("./types").LensfunLens[]} overrides
 * @returns {import("./types").LensfunLens[]}
 */
export function mergeLenses(base, overrides) {
  const merged = [...base];
  const slotByKey = new Map(base.map((lens, i) => [lensKey(lens), i]));
  const usedIds = new Set(base.map((lens) => lens.id));
  for (const lens of overrides) {
    const key = lensKey(lens);
    const slot = slotByKey.get(key);
    if (slot !== undefined) {
      const existing = merged[slot];
      const cameras = lens.cameras?.length ? lens.cameras : existing.cameras;
      merged[slot] = { ...lens, id: existing.id, ...(cameras && { cameras }), imported: true };
      continue;
    }
    const id = uniqueId(lens, usedIds);
    usedIds.add(id);
    slotByKey.set(key, merged.length);
    merged.push({ ...lens, id, imported: true });
  }
  return merged.sort(byName);
}

/** Maker, model, crop factor and mount set: what makes two listings one lens. */
export function lensKey(lens) {
  return [lens.maker, lens.model, lens.cropFactor, ...[...lens.mounts].sort()].join("\u0000");
}

function byName(a, b) {
  return a.maker.localeCompare(b.maker) || a.model.localeCompare(b.model);
}

// Lensfun gives each fixed-lens camera its own pseudo-mount named with a
// leading lowercase letter (fujiGFX100RF, fujix100v2); real mounts are
// capitalised (Fujifilm X, Canon EF).
function isFixedLens(mounts) {
  return mounts.length > 0 && mounts.every((m) => /^[a-z]/.test(m));
}

function camerasOnMounts(cameras, mounts) {
  const seen = new Set();
  const result = [];
  for (const camera of cameras) {
    const key = `${camera.maker}\u0000${camera.model}`;
    if (!mounts.includes(camera.mount) || seen.has(key)) continue;
    seen.add(key);
    result.push({ maker: camera.maker, model: camera.model });
  }
  return result;
}

function uniqueId(lens, usedIds) {
  if (!usedIds.has(lens.id)) return lens.id;
  const withMount = slugify(`${lens.id}-${lens.mounts[0] ?? ""}`);
  let id = withMount;
  for (let n = 2; usedIds.has(id); n++) id = `${withMount}-${n}`;
  return id;
}

// A lens with a name but no calibration in a model this reads counts as skipped.
function parseXml(source) {
  const xml = source.replace(/<!--[\s\S]*?-->/g, "");
  const lenses = [];
  let skipped = 0;
  const lensBlocks = xml.match(/<lens>[\s\S]*?<\/lens>/g) || [];
  for (const block of lensBlocks) {
    const lens = parseLensBlock(block);
    if (lens) lenses.push(lens);
    else if (extractText(block, "model")) skipped++;
  }

  const cameras = [];
  const cameraBlocks = xml.match(/<camera>[\s\S]*?<\/camera>/g) || [];
  for (const block of cameraBlocks) {
    const camera = parseCameraBlock(block);
    if (camera) cameras.push(camera);
  }

  return { lenses, cameras, skipped };
}

function parseCameraBlock(block) {
  const maker = extractText(block, "maker");
  const model = extractText(block, "model");
  const mount = extractText(block, "mount");
  return maker && model && mount ? { maker, model, mount } : null;
}

function parseLensBlock(block) {
  const maker = extractText(block, "maker") || "";
  const model = extractText(block, "model") || "";
  if (!model) return null;

  const mounts = extractAllText(block, "mount");

  // Interchangeable lenses keep ids slugged from their English name, as earlier
  // releases did, so lens ids persisted in edits and rememberedLenses still
  // resolve. A fixed lens's English name is a generic "fixed lens", so its id
  // comes from the untagged name.
  const idName = isFixedLens(mounts)
    ? `${maker}-${model}`
    : `${extractEnglishText(block, "maker") || ""}-${extractEnglishText(block, "model")}`;

  const cropStr = extractText(block, "cropfactor");
  const cropFactor = cropStr ? parseFloat(cropStr) : 1;
  const aspectRatio = parseAspectRatio(extractText(block, "aspect-ratio"));
  const typeStr = extractText(block, "type") || "rectilinear";

  // Focal range from <focal> element or inferred from calibration
  let focalMin = Infinity, focalMax = -Infinity;
  let apertureMin = Infinity, apertureMax = -Infinity;

  const focalEl = block.match(/<focal\s+([^>]*?)\/?>/);
  const focalMinAttr = focalEl && attr(focalEl[1], "min");
  if (focalMinAttr) {
    focalMin = parseFloat(focalMinAttr);
    focalMax = parseFloat(attr(focalEl[1], "max") || focalMinAttr);
  }

  const apertureEl = block.match(/<aperture\s+([^>]*?)\/?>/);
  const apertureMinAttr = apertureEl && attr(apertureEl[1], "min");
  if (apertureMinAttr) {
    apertureMin = parseFloat(apertureMinAttr);
    apertureMax = parseFloat(attr(apertureEl[1], "max") || apertureMinAttr);
  }

  // Parse calibration data
  const distortion = [];
  const tca = [];
  const vignetting = [];

  const distMatches = block.matchAll(/<distortion\s+([^/>]+)\/?>/g);
  for (const m of distMatches) {
    const d = parseDistortion(m[1]);
    if (d) {
      distortion.push(d);
      if (d.focal < focalMin) focalMin = d.focal;
      if (d.focal > focalMax) focalMax = d.focal;
    }
  }

  const tcaMatches = block.matchAll(/<tca\s+([^/>]+)\/?>/g);
  for (const m of tcaMatches) {
    const t = parseTca(m[1]);
    if (t) {
      tca.push(t);
      if (t.focal < focalMin) focalMin = t.focal;
      if (t.focal > focalMax) focalMax = t.focal;
    }
  }

  const vigMatches = block.matchAll(/<vignetting\s+([^/>]+)\/?>/g);
  for (const m of vigMatches) {
    const v = parseVignetting(m[1]);
    if (v) {
      vignetting.push(v);
      if (v.focal < focalMin) focalMin = v.focal;
      if (v.focal > focalMax) focalMax = v.focal;
      if (v.aperture < apertureMin) apertureMin = v.aperture;
      if (v.aperture > apertureMax) apertureMax = v.aperture;
    }
  }

  // Skip lenses with no calibration data at all
  if (distortion.length === 0 && tca.length === 0 && vignetting.length === 0) {
    return null;
  }

  if (!isFinite(focalMin)) focalMin = 0;
  if (!isFinite(focalMax)) focalMax = 0;
  if (!isFinite(apertureMin)) apertureMin = 0;
  if (!isFinite(apertureMax)) apertureMax = 0;

  return {
    id: slugify(idName),
    maker,
    model,
    mounts,
    cropFactor,
    ...(aspectRatio === null ? {} : { aspectRatio }),
    type: typeStr,
    focalMin,
    focalMax,
    apertureMin,
    apertureMax,
    distortion,
    tca,
    vignetting,
  };
}

// Lensfun writes the calibration frame's aspect as "4:3" or as a decimal. It is
// kept as long/short, so a portrait spelling reads the same.
function parseAspectRatio(text) {
  if (!text) return null;
  const parts = text.split(":").map(Number);
  if (parts.length > 2) return null;
  const value = parts.length === 2 ? parts[0] / parts[1] : parts[0];
  if (!(value > 0) || !isFinite(value)) return null;
  return Math.max(value, 1 / value);
}

function parseDistortion(attrs) {
  const model = attr(attrs, "model");
  const focal = parseFloat(attr(attrs, "focal") || "0");
  if (!model) return null;

  let k;
  if (model === "poly3") {
    k = [parseFloat(attr(attrs, "k1") || "0")];
  } else if (model === "poly5") {
    k = [parseFloat(attr(attrs, "k1") || "0"), parseFloat(attr(attrs, "k2") || "0")];
  } else if (model === "ptlens") {
    k = [
      parseFloat(attr(attrs, "a") || "0"),
      parseFloat(attr(attrs, "b") || "0"),
      parseFloat(attr(attrs, "c") || "0"),
    ];
  } else {
    return null;
  }

  return { focal, model, k };
}

function parseTca(attrs) {
  const model = attr(attrs, "model");
  const focal = parseFloat(attr(attrs, "focal") || "0");
  if (!model) return null;

  let k;
  if (model === "linear") {
    k = [
      parseFloat(attr(attrs, "kr") || "1"),
      parseFloat(attr(attrs, "kb") || "1"),
    ];
  } else if (model === "poly3") {
    // Lensfun poly3 TCA uses: br, cr, vr (red channel), bb, cb, vb (blue channel)
    // Many entries only have vr/vb; others have br+vr+bb+vb or all six.
    // Defaults: br=0, cr=0, vr=1, bb=0, cb=0, vb=1
    k = [
      parseFloat(attr(attrs, "br") || "0"),
      parseFloat(attr(attrs, "cr") || "0"),
      parseFloat(attr(attrs, "vr") || "1"),
      parseFloat(attr(attrs, "bb") || "0"),
      parseFloat(attr(attrs, "cb") || "0"),
      parseFloat(attr(attrs, "vb") || "1"),
    ];
  } else {
    return null;
  }

  return { focal, model, k };
}

function parseVignetting(attrs) {
  const model = attr(attrs, "model");
  if (model !== "pa") return null;

  const focal = parseFloat(attr(attrs, "focal") || "0");
  const aperture = parseFloat(attr(attrs, "aperture") || "0");
  const distance = parseFloat(attr(attrs, "distance") || "1000");

  return {
    focal,
    aperture,
    distance,
    k: [
      parseFloat(attr(attrs, "k1") || "0"),
      parseFloat(attr(attrs, "k2") || "0"),
      parseFloat(attr(attrs, "k3") || "0"),
    ],
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// The untagged element is Lensfun's canonical name (what EXIF reports); lang="en"
// is a display translation, e.g. "fixed lens" for every compact camera's lens.
function extractText(xml, tag) {
  return firstText(xml, untaggedElement(tag), englishElement(tag));
}

function extractEnglishText(xml, tag) {
  return firstText(xml, englishElement(tag), untaggedElement(tag));
}

function extractAllText(xml, tag) {
  return [...xml.matchAll(new RegExp(untaggedElement(tag), "g"))].map((m) => decodeEntities(m[1].trim()));
}

function untaggedElement(tag) {
  return new RegExp(`<${tag}>([^<]+)</${tag}>`);
}

function englishElement(tag) {
  return new RegExp(`<${tag}\\s+lang=["']en["'][^>]*>([^<]+)</${tag}>`);
}

function firstText(xml, ...patterns) {
  for (const pattern of patterns) {
    const match = xml.match(pattern);
    if (match) return decodeEntities(match[1].trim());
  }
  return null;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name]);
}

// XML allows either quote around an attribute value.
function attr(str, name) {
  const m = str.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  return m ? m[1] ?? m[2] : null;
}

function slugify(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
