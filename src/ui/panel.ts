// Lens Correction for Safelight — MIT licensed (see LICENSE).
// The develop panel and manual lens picker, built with api.react's createElement
// (runtime bundles can't use JSX or Tailwind) from api.ui and api.components.

import type { ChangeEvent, MouseEvent, ReactNode } from "react";
import type { SafelightAPI } from "../safelight";

type Translate = ReturnType<SafelightAPI["i18n"]["useT"]>;
import type { LensState, LensMode } from "../params";
import type { LensfunLens } from "../db/types";
import {
  getUIStore,
  updateState,
  updateVignetting,
  pickLens,
  runAutoCa,
  clearAutoCa,
  importLensProfile,
  removeImport,
  type ImportedItem,
} from "../controller";
import { loadLensDb, getCachedLensDb } from "../db/loader";
import { lensDisplayName } from "../db/makers";
import { filterLenses, groupLenses, type PickerGroup, type PickerRow } from "./picker-model";

const MODES: { value: LensMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "profile", label: "Profile" },
  { value: "manual", label: "Manual" },
];

const SOURCE_LABEL: Record<string, string> = {
  lensfun: "Lensfun",
  embedded: "Embedded",
  lcp: "Adobe LCP",
  manual: "Manual",
};

export function createLensPanel(api: SafelightAPI) {
  const React = api.react;
  const h = React.createElement;
  const ui = api.ui;
  const useUI = getUIStore();
  const commit = (label: string) =>
    void api.stores.useDevelopStore.getState().commitEdit(label);

  function ModeToggle(props: { mode: LensMode }) {
    const t = api.i18n.useT();
    return h(ui.SegmentedControl, {
      value: props.mode,
      onChange: (v: string) => updateState({ mode: v as LensMode }, "Lens Mode"),
      options: MODES.map((m) => ({ ...m, label: t(m.label) })),
      size: "sm",
    });
  }

  function slider(
    t: Translate,
    label: string,
    key: keyof LensState,
    value: number,
    min: number,
    max: number,
  ) {
    return h(api.components.Slider, {
      key: label,
      label: t(label),
      value,
      min,
      max,
      step: 1,
      onChange: (v: number) => updateState({ [key]: v } as Partial<LensState>),
      onCommit: () => commit(`Lens ${label}`),
    });
  }

  function correction(t: Translate, title: string, key: "distortionEnabled" | "caEnabled" | "vignetteEnabled", enabled: boolean, body: ReactNode = null) {
    return h(
      ui.Section,
      {
        key,
        title: t(title),
        enabled,
        onEnabledChange: (v: boolean) => updateState({ [key]: v }, `Lens ${title} ${v ? "on" : "off"}`),
        children: body,
      },
    );
  }

  function autoCropToggle(t: Translate, checked: boolean) {
    return h(ui.Toggle, {
      label: t("Auto crop"),
      checked,
      onChange: (v: boolean) => updateState({ autoCrop: v }, `Lens Auto crop ${v ? "on" : "off"}`),
    });
  }

  function PickerDialog(props: { onClose: () => void }) {
    const t = api.i18n.useT();
    const [query, setQuery] = React.useState("");
    const [db, setDb] = React.useState<LensfunLens[]>(getCachedLensDb() ?? []);

    React.useEffect(() => {
      if (db.length === 0) void loadLensDb().then(setDb);
    }, []);

    const filtered = React.useMemo(() => filterLenses(db, query), [query, db]);
    const groups = React.useMemo(() => groupLenses(filtered), [filtered]);

    return h(
      "div",
      {
        onClick: (e: MouseEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget) props.onClose();
        },
        style: {
          position: "fixed",
          inset: 0,
          zIndex: 50,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: ui.tokens.scrim,
        },
      },
      h(
        "div",
        {
          style: {
            width: 400,
            maxHeight: 500,
            display: "flex",
            flexDirection: "column",
            background: "var(--color-surface-1)",
            border: "1px solid var(--color-border)",
            borderRadius: 8,
            boxShadow: ui.tokens.shadowMenu,
          },
        },
        h(
          "div",
          { style: { padding: 8, borderBottom: "1px solid var(--color-border)" } },
          h(ui.TextInput, {
            value: query,
            onChange: (v: string) => setQuery(v),
            placeholder: t("Search lenses…"),
            // TextInput forwards native input attrs, so focus-on-open + the
            // accessible name are preserved through the kit.
            autoFocus: true,
            "aria-label": t("Search lenses"),
          }),
        ),
        h(
          "div",
          { style: { flex: 1, overflowY: "auto", padding: 4 } },
          db.length === 0
            ? h("div", { style: { textAlign: "center", padding: 16 } }, h(ui.Text, { tone: "secondary", children: t("Loading lens database…") }))
            : filtered.length === 0
              ? h("div", { style: { textAlign: "center", padding: 16 } }, h(ui.Text, { tone: "secondary", children: t('No lenses matching "{query}"', { query }) }))
              : groups.map((group: PickerGroup) =>
                  h(
                    "div",
                    { key: group.maker, style: { marginBottom: 4 } },
                    h(ui.Section, {
                      title: group.maker,
                      children: h(
                        "div",
                        null,
                        group.rows.map(({ lens: l, detail }: PickerRow) =>
                          h(
                            ui.Button,
                            {
                              key: l.id,
                              variant: "ghost",
                              size: "sm",
                              full: true,
                              onClick: () => {
                                pickLens(l.id, lensDisplayName(l));
                                props.onClose();
                              },
                            },
                            h(
                              "span",
                              { style: { display: "flex", width: "100%", textAlign: "left" } },
                              h("span", null, l.model),
                              detail
                                ? h("span", { style: { marginLeft: 6 } }, h(ui.Text, { tone: "muted", children: detail }))
                                : null,
                            ),
                          ),
                        ),
                      ),
                    }),
                  ),
                ),
        ),
        h(
          "div",
          { style: { padding: 8, borderTop: "1px solid var(--color-border)", display: "flex", justifyContent: "space-between" } },
          h(
            ui.Button,
            {
              variant: "ghost",
              size: "sm",
              onClick: () => {
                updateState({ lensId: null, pref: "auto" }, "Auto Lens");
                props.onClose();
              },
            },
            t("Auto-detect"),
          ),
          h(ui.Button, { variant: "ghost", size: "sm", onClick: props.onClose }, t("Cancel")),
        ),
      ),
    );
  }

  function LensPanel() {
    const t = api.i18n.useT();
    const state = useUI((s) => s.state);
    const detectedName = useUI((s) => s.detectedName);
    const source = useUI((s) => s.source);
    const status = useUI((s) => s.status);
    const busy = useUI((s) => s.busy);
    const imports = useUI((s) => s.imports);
    const olderVignetting = useUI((s) => s.olderVignetting);
    const [importsOpen, setImportsOpen] = React.useState(false);
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const [advancedOpen, setAdvancedOpen] = React.useState(false);
    const importInputRef = React.useRef<HTMLInputElement>(null);

    const profileBlock =
      state.mode === "profile"
        ? h(
            "div",
            { key: "profile", style: { display: "flex", flexDirection: "column", gap: 4, padding: "0 2px" } },
            h(
              "div",
              { style: { display: "flex", alignItems: "center", gap: 4 } },
              h(
                "div",
                { style: { flex: 1, minWidth: 0 } },
                h(ui.Text, {
                  tone: "secondary",
                  truncate: true,
                  title: detectedName || t("No matching profile found. Click Edit to choose a lens."),
                  children: detectedName || t("No lens detected"),
                }),
              ),
              source ? h(ui.Badge, { children: source in SOURCE_LABEL ? t(SOURCE_LABEL[source]) : source }) : null,
              h(
                ui.Button,
                { variant: "ghost", size: "sm", onClick: () => setPickerOpen(true), title: t("Choose lens manually") },
                t("Edit"),
              ),
              h(
                ui.Button,
                {
                  variant: "ghost",
                  size: "sm",
                  onClick: () => importInputRef.current?.click(),
                  title: t("Import a lens profile: Adobe .lcp or Lensfun .xml"),
                },
                t("Import"),
              ),
              h("input", {
                ref: importInputRef,
                type: "file",
                accept: ".lcp,.xml",
                style: { display: "none" },
                onChange: (e: ChangeEvent<HTMLInputElement>) => {
                  const f = e.target.files && e.target.files[0];
                  e.target.value = "";
                  if (f) void importLensProfile(f);
                },
              }),
            ),
            correction(t, "Distortion", "distortionEnabled", state.distortionEnabled, autoCropToggle(t, state.autoCrop)),
            correction(t, "Chromatic aberration", "caEnabled", state.caEnabled),
            correction(t, "Vignetting", "vignetteEnabled", state.vignetteEnabled),
            imports.length > 0
              ? h(
                  ui.Button,
                  { variant: "ghost", size: "sm", full: true, onClick: () => setImportsOpen(!importsOpen) },
                  (importsOpen ? "▾ " : "▸ ") + t("Imported profiles ({count})", { count: imports.length }),
                )
              : null,
            importsOpen
              ? imports.map((item: ImportedItem) =>
                  h(
                    "div",
                    { key: `${item.kind}:${item.key}`, style: { display: "flex", alignItems: "center", gap: 4 } },
                    h(
                      "div",
                      { style: { flex: 1, minWidth: 0 } },
                      h(ui.Text, { tone: "secondary", truncate: true, title: item.label, children: item.label }),
                    ),
                    h(
                      ui.Button,
                      { variant: "ghost", size: "sm", disabled: busy, onClick: () => void removeImport(item), title: t("Remove {name}", { name: item.label }) },
                      t("Remove"),
                    ),
                  ),
                )
              : null,
          )
        : null;

    const sliderBlock =
      state.mode !== "off"
        ? h(ui.Stack, {
            key: "sliders",
            gap: 2,
            children: [
              slider(t, "Distortion", "distortion", state.distortion, -100, 100),
              state.mode === "manual" ? slider(t, "Fringing", "chromaticAberration", state.chromaticAberration, 0, 100) : null,
              slider(t, "Defringe", "defringe", state.defringe, 0, 100),
              state.mode === "manual" ? slider(t, "Vignetting", "vignetting", state.vignetting, -100, 100) : null,
            ],
          })
        : null;

    const updateBlock = olderVignetting
      ? h(
          ui.Button,
          {
            key: "update",
            variant: "ghost",
            size: "sm",
            full: true,
            onClick: () => void updateVignetting(),
            title: t("This photo's vignetting is corrected after the RAW tone curve, as before version 1.6.0, which leaves bright corners too bright and dark ones too dark. Update it to correct the light itself. Its look can change. Undo puts it back."),
          },
          t("Update vignetting"),
        )
      : null;

    const autoCaBlock =
      state.mode !== "off"
        ? h(
            "div",
            { key: "autoca", style: { display: "flex", alignItems: "center", gap: 6, padding: "2px 0" } },
            h(
              ui.Button,
              { variant: "ghost", size: "sm", disabled: busy, onClick: () => void runAutoCa(), title: t("Estimate chromatic aberration from the image") },
              busy ? t("Analyzing…") : t("Auto CA"),
            ),
            state.caAuto
              ? h(ui.Button, { variant: "ghost", size: "sm", onClick: clearAutoCa }, t("Clear"))
              : null,
          )
        : null;

    const advancedBlock =
      state.mode !== "off"
        ? h(ui.Stack, {
            key: "adv",
            gap: 2,
            children: [
              h(
                ui.Button,
                {
                  key: "toggle",
                  variant: "ghost",
                  size: "sm",
                  full: true,
                  onClick: () => setAdvancedOpen(!advancedOpen),
                },
                (advancedOpen ? "▾ " : "▸ ") + t("Advanced defringe"),
              ),
              advancedOpen
                ? h(ui.Stack, {
                    key: "hues",
                    gap: 2,
                    children: [
                      slider(t, "Purple hue", "defringePurpleHue", state.defringePurpleHue, 0, 360),
                      slider(t, "Green hue", "defringeGreenHue", state.defringeGreenHue, 0, 360),
                      slider(t, "Hue radius", "defringeRadius", state.defringeRadius, 1, 120),
                    ],
                  })
                : null,
            ],
          })
        : null;

    const statusLine = status
      ? h("div", { key: "status", style: { marginTop: 2 } }, h(ui.Text, { size: "xs", tone: "muted", role: "status", children: status }))
      : null;

    const body = h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: 4 } },
      h(ModeToggle, { mode: state.mode }),
      profileBlock,
      sliderBlock,
      updateBlock,
      autoCaBlock,
      advancedBlock,
      statusLine,
      pickerOpen ? h(PickerDialog, { onClose: () => setPickerOpen(false) }) : null,
    );

    return h(api.components.Panel, { id: "Lens Correction", title: t("Lens Correction"), defaultOpen: false, children: body });
  }

  return LensPanel;
}
