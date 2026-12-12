import type { SafelightAPI } from "./safelight";
import en from "../locales/en.json";

/** A locale file's message: text, or one text per plural category. */
export type Message = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>);

type Values = Readonly<Record<string, string | number>>;

function isMessage(value: unknown): value is Message {
  if (typeof value === "string") return true;
  if (typeof value !== "object" || value === null || !("other" in value)) return false;
  return Object.values(value).every((text) => typeof text === "string");
}

/** A parsed locale file, every entry checked to be a message. */
export function messageTable(json: unknown): Record<string, Message> {
  if (typeof json !== "object" || json === null) throw new Error("A locale file is an object of messages.");
  const table: Record<string, Message> = {};
  for (const [key, value] of Object.entries(json)) {
    if (!isMessage(value)) throw new Error(`"${key}" is neither text nor plural forms.`);
    table[key] = value;
  }
  return table;
}

/** Picks the plural form by `count` and fills `{name}` placeholders, the way core does. */
function format(message: Message, values: Values | undefined, language: string): string {
  const count = values?.count;
  const text =
    typeof message === "string"
      ? message
      : typeof count === "number"
        ? (message[new Intl.PluralRules(language).select(count)] ?? message.other)
        : message.other;
  return text.replace(/\{(\w+)\}/g, (token, name: string) => (values?.[name] === undefined ? token : String(values[name])));
}

export interface FakeI18n {
  i18n: SafelightAPI["i18n"];
  /** Every key the extension asked for, in any language. */
  asked: Set<string>;
}

/** api.i18n for tests. In English the extension shows its keys, but for the
 *  plural forms en.json gives. */
export function fakeI18n({
  language = "en",
  messages = language === "en" ? messageTable(en) : {},
}: { language?: string; messages?: Record<string, Message> } = {}): FakeI18n {
  const asked = new Set<string>();
  const t = (key: string, values?: Values): string => {
    asked.add(key);
    return format(messages[key] ?? key, values, language);
  };
  return {
    asked,
    i18n: {
      t,
      useT: () => t,
      language: () => language,
      useLanguage: () => language,
      onChange: () => () => {},
    },
  };
}
