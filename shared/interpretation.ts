// Diagram-interpretation pipeline types and parsing.
// Pure string logic shared by the Worker (parsing interpret/verify responses)
// and the client (rendering the review step). No DOM, no Workers APIs.

import { PROVIDER_LABELS, type ProviderKey } from "./providers";
import { isSubjectKey, type SubjectKey } from "./subjects";
import {
  cleanModelText,
  normalizeJsonCandidate,
  sanitizeText,
  stripThinkTags,
  textOf,
  type ParseOptions,
} from "./solution";

export type InterpretationResult = {
  /** Returned alongside a Flagship reconciliation without a classifier request. */
  subject?: SubjectKey;
  interpreted_problem: string;
  diagram_description: string;
  given: string;
  required: string;
  // Verify stage only: differences between the two interpretations and how
  // they were resolved. Empty for the interpret stage.
  discrepancies: string;
  /**
   * Verify (and revise) stage only: the discrepancies again in Traditional
   * Chinese, shown under the English ones in the review step.
   */
  discrepancies_chinese: string;
  /**
   * Verify stage only: the whole reconciled reading in Traditional Chinese,
   * shown beside the English for the user to check against. Display only -
   * the solvers are given the English. Empty for the interpret stage.
   */
  traditional_chinese: string;
  /**
   * Verify (and revise) stage only, since 3 October 2026: how far the two
   * readings agree - "agree", "minor" or "differ" (revise: how much the
   * reading changed) - read with `readingAgreement`. The review step leads
   * with it, so the student need not read the discrepancies to know.
   */
  agreement: string;
  /** The upshot in a sentence, and the key differences in a few bullets: English. */
  conclusion: string;
  /** The same in Traditional Chinese, shown first. */
  conclusion_chinese: string;
};

export type ReadingAgreement = "agree" | "minor" | "differ";

const AGREEMENTS: ReadingAgreement[] = ["agree", "minor", "differ"];

/** The reconciler's `agreement`, or null when it left it out or wrote something else. */
export function readingAgreement(value: string | undefined): ReadingAgreement | null {
  const text = (value ?? "").trim().toLowerCase();
  if (!text) return null;
  if ((AGREEMENTS as string[]).includes(text)) return text as ReadingAgreement;
  // Schema-less rungs write it in words: "minor differences" is minor, and
  // "disagree" is checked before "agree".
  if (/minor|small|slight|partial/.test(text)) return "minor";
  if (/disagree|differ|major|conflict/.test(text)) return "differ";
  if (/agree|same|consistent|identical/.test(text)) return "agree";
  return null;
}

const READING_PROPERTIES = {
  interpreted_problem: { type: "string" },
  diagram_description: { type: "string" },
  given: { type: "string" },
  required: { type: "string" },
  discrepancies: { type: "string" },
} as const;

/** What a reader returns. */
export const interpretationSchema = {
  type: "object",
  additionalProperties: false,
  properties: READING_PROPERTIES,
  required: Object.keys(READING_PROPERTIES),
} as const;

/**
 * What the reconciler returns: a reading plus its Traditional Chinese
 * version, and the comparison summed up - agreement and a short conclusion.
 */
export const verifiedInterpretationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...READING_PROPERTIES,
    discrepancies_chinese: { type: "string" },
    traditional_chinese: { type: "string" },
    agreement: { type: "string", enum: AGREEMENTS },
    conclusion: { type: "string" },
    conclusion_chinese: { type: "string" },
  },
  required: [
    ...Object.keys(READING_PROPERTIES),
    "discrepancies_chinese",
    "traditional_chinese",
    "agreement",
    "conclusion",
    "conclusion_chinese",
  ],
} as const;

/**
 * Flattens an InterpretationResult into the single problem-statement text
 * that is shown for review and later attached to solve requests. It is
 * Markdown, with the formulas in `$...$` as the readers are asked to write
 * them, and the page renders it like a solution; each section's label sits
 * on a line of its own, so a list that follows it stays a list.
 */
export function interpretationToText(result: InterpretationResult) {
  const sections = READING_SECTIONS.map(({ field, label, names }) => ({
    label,
    names,
    body: stripLeadingLabel(result[field], names),
  })).filter((section) => section.body);
  return [
    problemWithoutSections(result.interpreted_problem, sections),
    ...sections.map(({ label, body }) => `**${label}:**\n${body}`),
  ]
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/**
 * The labelled parts of a reading, and what a model may call them. The
 * reconciler and a revision are sent readings already flattened under these
 * labels, and a model may write the label into the field again - the page
 * then showed "Diagram:", "Given:" and "Required:" twice (3 October 2026).
 */
const READING_SECTIONS: Array<{
  field: "diagram_description" | "given" | "required";
  label: string;
  names: string;
}> = [
  { field: "diagram_description", label: "Diagram", names: "diagram(?: description)?|figure(?: description)?" },
  { field: "given", label: "Given", names: "given(?: (?:data|information|quantities))?|knowns?" },
  { field: "required", label: "Required", names: "required(?: quantities)?|to find|find|unknowns?" },
];

/** A label line such as `**Diagram:**`, `**Given**:`, `Required:` or `### Diagram`. */
function labelPattern(names: string, flags = "i") {
  return new RegExp(
    `^[ \\t]*(?:#{1,6}[ \\t]*)?(?:\\*\\*|__)?[ \\t]*(?:${names})[ \\t]*(?:\\*\\*|__)?[ \\t]*[:：][ \\t]*(?:\\*\\*|__)?[ \\t]*`,
    flags,
  );
}

/** The field without a label of its own at its start: the page adds one. */
function stripLeadingLabel(text: string, names: string) {
  const trimmed = text.trim();
  const heading = new RegExp(`^#{1,6}[ \\t]*(?:\\*\\*|__)?(?:${names})(?:\\*\\*|__)?[ \\t]*(?:\\n|$)`, "i");
  return trimmed.replace(heading, "").replace(labelPattern(names), "").trim();
}

/**
 * The problem statement, cut where a model wrote the labelled parts into it
 * as well - the reading written out whole in the first field, with the same
 * parts in their own fields after it. Only when it reads as that copy: each
 * label once, in the page's order, and what follows mostly in the fields
 * already - a paper whose problems each have a "Given:" line keeps them.
 */
function problemWithoutSections(problem: string, sections: Array<{ names: string; body: string }>) {
  const lines = problem.trim().split("\n");
  const labelled = lines
    .map((line, index) => ({ index, section: sections.findIndex(({ names }) => labelPattern(names).test(line)) }))
    .filter(({ index, section }) => index > 0 && section !== -1);
  if (!labelled.length) return problem.trim();
  const order = labelled.map(({ section }) => section);
  const once = new Set(order).size === order.length && order.every((section, i) => i === 0 || section > order[i - 1]);
  const tail = lines.slice(labelled[0].index).join("\n");
  const fields = sections.map(({ body }) => body).join("\n");
  return once && mostlyIn(tail, fields) ? lines.slice(0, labelled[0].index).join("\n").trim() : problem.trim();
}

/** Whether most of the words and numbers of `text` are in `other` too. */
function mostlyIn(text: string, other: string) {
  const tokens = (value: string) => value.toLowerCase().match(/[a-z]{3,}|\d+(?:\.\d+)?/g) ?? [];
  const known = new Set(tokens(other));
  const words = tokens(text).filter((token) => !/^(?:diagram|given|required)$/.test(token));
  return words.length > 0 && words.filter((token) => known.has(token)).length / words.length >= 0.6;
}

/**
 * Where each field may turn up. Readers held to a strict schema use the first
 * name; the ones that are not - Kimi (`structured: false`) and DeepSeek,
 * whose gateway refuses strict schemas - write the same content under names
 * of their own, and as arrays or objects rather than strings.
 */
type ReadingField = Exclude<keyof InterpretationResult, "subject">;
const FIELD_KEYS: Record<ReadingField, string[]> = {
  interpreted_problem: [
    "interpreted_problem",
    "interpretedProblem",
    "problem_statement",
    "problem",
    "statement",
    "question",
    "restated_problem",
    "summary",
  ],
  diagram_description: [
    "diagram_description",
    "diagramDescription",
    "diagram",
    "figure",
    "figure_description",
    "diagram_details",
  ],
  given: ["given", "given_quantities", "givens", "given_data", "given_information", "known", "knowns", "data"],
  required: ["required", "required_quantities", "find", "to_find", "asked", "unknowns", "requirements"],
  discrepancies: ["discrepancies", "disagreements", "differences", "resolution"],
  discrepancies_chinese: ["discrepancies_chinese", "discrepancies_zh", "chinese_discrepancies"],
  traditional_chinese: ["traditional_chinese", "chinese", "zh_hant", "zh", "translation"],
  agreement: ["agreement", "readings_agree", "consensus"],
  // Not "summary": that is a name readers use for the problem statement.
  conclusion: ["conclusion", "bottom_line", "verdict"],
  conclusion_chinese: ["conclusion_chinese", "conclusion_zh", "chinese_conclusion"],
};

const PART_KEYS = ["problems", "parts", "questions", "sub_questions"];

function readField(record: Record<string, unknown>, field: ReadingField) {
  for (const key of FIELD_KEYS[field]) {
    const text = textOf(record[key]);
    if (text) return text;
  }
  return "";
}

function hasAnyField(record: Record<string, unknown>) {
  return Object.values(FIELD_KEYS).some((keys) => keys.some((key) => key in record));
}

/**
 * The object that holds the reading: the top level, or what a model wrapped
 * it in - `{"interpretation": {...}}`, `{"civil_interpretation": {...}}`.
 */
function unwrap(record: Record<string, unknown>): Record<string, unknown> {
  if (hasAnyField(record) || PART_KEYS.some((key) => Array.isArray(record[key]))) return record;
  const objects = Object.values(record).filter(
    (value): value is Record<string, unknown> =>
      Boolean(value) && typeof value === "object" && !Array.isArray(value),
  );
  return objects.length === 1 ? unwrap(objects[0]) : record;
}

/** Reads the fields, merging a per-part array (`problems: [...]`) part by part. */
function readReading(record: Record<string, unknown>): InterpretationResult {
  const parts = PART_KEYS.map((key) => record[key]).find(
    (value): value is unknown[] => Array.isArray(value) && value.length > 0,
  );
  const result = {} as InterpretationResult;
  for (const field of Object.keys(FIELD_KEYS) as ReadingField[]) {
    const top = readField(record, field);
    const perPart = parts
      ? parts
          .map((part, index) => {
            if (!part || typeof part !== "object") return "";
            const text = readField(part as Record<string, unknown>, field);
            return text ? `Part ${index + 1}: ${text}` : "";
          })
          .filter(Boolean)
          .join("\n\n")
      : "";
    result[field] = cleanModelText([top, perPart].filter(Boolean).join("\n\n"));
  }
  return result;
}

export function parseInterpretation(
  rawText: string,
  provider: ProviderKey,
  options: ParseOptions = {},
): InterpretationResult {
  const label = PROVIDER_LABELS[provider];
  let parsed: unknown;
  try {
    parsed = JSON.parse(normalizeJsonCandidate(stripThinkTags(rawText)));
  } catch {
    // Non-JSON output. The readers are told to return JSON and, on Google
    // and Poe, are held to a schema - so prose here means the response was
    // cut off or the model ignored its instructions, and a retry (or the
    // next model in the chain) is the better outcome. Only on the last
    // attempt is the text worth delivering as the reading. Measured on
    // gemini-3.8-flash: a 313-character JSON fragment landed here whole,
    // in interpreted_problem, with every other field empty.
    const text = stripThinkTags(sanitizeText(rawText));
    if (text.length < 20) {
      throw new Error(`${label} returned an empty reading.`);
    }
    if (!options.allowIncomplete) {
      throw new Error(`${label} did not return its reading as JSON.`);
    }
    return {
      interpreted_problem: text,
      diagram_description: "",
      given: "",
      required: "",
      discrepancies: "",
      discrepancies_chinese: "",
      traditional_chinese: "",
      agreement: "",
      conclusion: "",
      conclusion_chinese: "",
    };
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error(`${label} returned an invalid interpretation shape.`);
  }

  const record = unwrap(parsed as Record<string, unknown>);
  const result = readReading(record);
  if (provider === "astra" && isSubjectKey(record.subject)) result.subject = record.subject;
  result.agreement = readingAgreement(result.agreement) ?? "";

  if (!result.interpreted_problem && !result.diagram_description) {
    // Something came back, just not under any name above. On the last
    // attempt that is still worth reading - all of it, as the statement -
    // rather than an error in its place.
    const everything = cleanModelText(textOf(record));
    if (options.allowIncomplete && everything.length >= 40) {
      return { ...result, interpreted_problem: everything };
    }
    // Every field there and every one empty: a blank template, seen on
    // DeepSeek and Kimi under a strict schema (25 September 2026).
    if (hasAnyField(record) && !everything) {
      throw new Error(`${label} returned a blank reading - every field empty.`);
    }
    const keys = Object.keys(record).slice(0, 6).join(", ") || "nothing";
    throw new Error(
      `${label} returned a reading with no problem statement or diagram description (fields: ${keys}).`,
    );
  }

  // A reading with neither the givens nor the ask is a reader that skipped
  // its job (seen once on gemini-3.8-flash: statement and diagram filled,
  // `given` and `required` empty). With attempts left, ask again.
  if (!options.allowIncomplete && !result.given && !result.required) {
    throw new Error(`${label} listed no given quantities and nothing required.`);
  }

  return result;
}
