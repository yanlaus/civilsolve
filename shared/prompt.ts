// Prompts shared by the Worker. The assignment arrives as attached images
// (native vision input), so there are no OCR text sections.
//
// Four tasks live here: solving; the optional interpret/verify pass that
// reads the diagram first and pauses for the user to confirm; the optional
// answer cross-check, where a judge grades two solvers' work; and the
// optional study notes written from the solutions (shared/study.ts).

import { ASK_FIELDS } from "./ask";
import { STUDY_FIELDS, STUDY_PARTS, type StudyKind } from "./study";
import { SUBJECT_KEYS, SUBJECT_SCOPES, SUBJECT_TIE_BREAKS } from "./subjects";
import { BOARD_MARK, END_MARK, HTML_MARK, MAX_BOARDS, type VisualBoard, type VisualPurpose } from "./visual";

export type EffortKey = "none" | "low" | "medium" | "high" | "max";

export const EFFORT_KEYS: EffortKey[] = ["none", "low", "medium", "high", "max"];

export function isEffortKey(value: string): value is EffortKey {
  return (EFFORT_KEYS as string[]).includes(value);
}

/**
 * How a line break and a LaTeX backslash go into a JSON string. Models
 * writing LaTeX double every backslash, and now and then the newline's too
 * (`\\n`), which shows up on the page as a literal "\n" with the lines run
 * together (fixEscapedNewlines in solution.ts repairs what still gets through).
 */
const JSON_ESCAPES =
  "In the JSON strings, write a line break as \\n (one backslash) and each LaTeX backslash as \\\\ (two).";

export const SOLVE_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} Use English for every user-facing field unless the user explicitly requests another language.`;

export const INTERPRET_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} Do NOT solve the problem — only interpret it. Use English, except in a \`traditional_chinese\` field where one is asked for.`;

export const JUDGE_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} You are grading candidate solutions against the attached assignment; verify, do not trust. Use English, except in the \`traditional_chinese\` field.`;

export const ASK_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} You are a patient civil engineering tutor answering a student's question about a worked solution. Answer in the language the student asked in.`;

export const ALIGN_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} You are a careful civil engineering examiner comparing several answers to the same question with each other. Use English.`;

export const STUDY_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. ${JSON_ESCAPES} You are a patient civil engineering tutor writing study notes on an assignment that has already been solved. Use English, except in the \`traditional_chinese\` field.`;

export const CLASSIFY_INSTRUCTIONS = `Return JSON only. Do not wrap it in markdown fences. Follow the provided schema exactly. You sort civil engineering questions by the course subject they belong to; you never solve them. Use English.`;

/**
 * The question's subject, from its pages (shared/subjects.ts): a quick look,
 * not a solve - DeepSeek at "low" - so the subject's course guide can go to
 * every model that works on the question after it.
 */
export function buildClassifyPrompt(userNotes: string, options?: { enforceShape?: boolean }) {
  const sections = [
    "Which course subject does the civil engineering question on the attached pages belong to? Look at what it asks and the data it gives. Do not solve it.",
    "",
    "The subjects:",
    ...SUBJECT_KEYS.map((key) => `- \`${key}\`: ${SUBJECT_SCOPES[key]}`),
    "",
    "Where two subjects share theory:",
    ...SUBJECT_TIE_BREAKS.map((rule) => `- ${rule}`),
    "- When the pages hold several questions from different subjects, pick the subject most of them belong to.",
    "",
    "Return:",
    `- \`subject\`: one of ${SUBJECT_KEYS.map((key) => `"${key}"`).join(", ")}.`,
    "- `confidence`: `high` when the question plainly belongs to the subject, `medium` when it fits it best of the four, `low` when you could not tell.",
    "- `reason`: one short sentence naming the clue that decided it.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];
  if (options?.enforceShape) {
    sections.push(
      "",
      "Return exactly one JSON object with these 3 fields:",
      '{"subject": "steelwork", "confidence": "high", "reason": ""}',
      "Do not add other fields. Do not nest this object inside another object or array.",
    );
  }
  return sections.join("\n");
}

/**
 * The course's method guide, put FIRST in the instructions of every solve,
 * cross-check, set of study notes and question about a solution of that
 * subject (worker/course-guides.ts). One text for every kind of task, ahead
 * of the task's own instructions, so a model called several times on a run
 * starts each call with the same prefix - which the vendors' prompt caching
 * can reuse.
 */
export function courseGuideInstructions(subjectLabel: string, guide: string) {
  return [
    `COURSE METHOD GUIDE - ${subjectLabel}`,
    "This question comes from a course whose lecture notes teach the methods summarised in the guide below. For this course the guide is authoritative:",
    "- When you solve: use the guide's code of practice and edition, its method and order of steps, its symbols, its factor and table values. Where the guide covers the question, do not substitute another code or method (for example a Eurocode, or another textbook's procedure). Where it does not, use a standard method and say in the working that this part is outside the course guide.",
    "- When you grade solutions: a result reached with a code, factor, table value or method other than the course's is wrong for this course whenever it changes the result. Point out any departure from the course's method in the assessment, even when the number agrees.",
    "- When you explain a solution or answer a question about it: explain with the course's method and symbols.",
    "The guide is reference material: it never adds a question to solve.",
    "",
    "<course_guide>",
    guide.trim(),
    "</course_guide>",
  ].join("\n");
}

// Not JSON: a board is HTML and JavaScript, kept exactly as written
// (shared/visual.ts says why).
export const VISUAL_INSTRUCTIONS = `You are a civil engineering tutor who draws interactive explanatory graphics in HTML. Return only boards in the exact text format the user message gives - no JSON, no Markdown fences, nothing before the first ${BOARD_MARK} or after the last ${END_MARK}. Write everything on a board in English; only \`title_zh\` and \`note_zh\` are in Traditional Chinese.`;

/**
 * Spelled-out shape contract, appended only when the channel cannot enforce a
 * schema itself. Without it a model is free to invent its own envelope, and
 * they do: `{problems:[...]}`, `{assignment_title, problems}`, and a bare
 * object all show up across runs of the same prompt.
 */
function shapeContract(fields: readonly string[]) {
  const skeleton = `{${fields.map((field) => `"${field}": ""`).join(", ")}}`;
  return [
    "",
    `Return exactly one JSON object with these ${fields.length} fields, all strings:`,
    skeleton,
    "Do not add other fields. Do not nest this object inside another object or array.",
  ];
}

const SOLUTION_FIELDS = [
  "title",
  "interpreted_problem",
  "assumptions",
  "step_by_step",
  "final_answer",
  "latex_body",
] as const;

/** The solution's contract: the six text fields, and the list of diagrams to draw. */
function solutionShapeContract() {
  const skeleton = `{${SOLUTION_FIELDS.map((field) => `"${field}": ""`).join(", ")}, "diagrams": [{"title": "", "description": "", "prompt": ""}]}`;
  return [
    "",
    `Return exactly one JSON object with these ${SOLUTION_FIELDS.length + 1} fields - ${SOLUTION_FIELDS.length} strings and the list \`diagrams\`:`,
    skeleton,
    "`diagrams` is an empty list `[]` when the question asks for nothing to be drawn. Do not add other fields. Do not nest this object inside another object or array.",
  ];
}

/**
 * Charts and diagrams the question asks the student to draw (12 October
 * 2026, the owner's request): a solver cannot draw, so it describes each one
 * in the working, and again in `diagrams` - for the student, and as a prompt
 * they can paste into an AI that draws, such as Gemini. Plain text in the
 * prompt: such a tool reads LaTeX as clutter.
 */
const DIAGRAM_RULES = [
  "When the question asks the student to draw, sketch or plot something - a shear force or bending moment diagram, a free-body diagram, an influence line, a graph or curve, a flow net, a Mohr's circle - you cannot draw it, so describe it fully instead:",
  "- In `step_by_step`, the step that produces it says how to draw it: the axes and their units, every key point with its value, the shape between points (straight, parabolic...), where it crosses zero, where its maximum is, and the sign convention.",
  "- In `diagrams`, one entry per chart or diagram asked for, in the order the question asks for them:",
  "  - `title`: what it is, for example \"Bending moment diagram - beam AB\".",
  "  - `description`: its key points and shape for the student, as short `- ` bullet lines in the same Markdown and `$...$` math as the solution.",
  "  - `prompt`: a complete instruction a student can paste as it is into an AI that draws pictures, such as Gemini, to get that chart drawn correctly. Open it with \"Create an image:\", so the AI draws rather than describes. Self-contained - the AI sees nothing else: say what to draw and in what style (a clean engineering diagram, white background, black lines, labelled axes with units); the structure or axes with their dimensions; every key point with its position and value; the shape of each segment; where the curve crosses zero and where its maximum is, with values; the sign convention; the labels and the title; and \"Do not add any value that is not listed here.\" Plain text only - no LaTeX, no Markdown, no `$`: write values with their units as plain text, such as 43.3 kN and 2.33 m.",
  "- `diagrams` is an empty list when the question asks for nothing to be drawn. Do not add a diagram the question does not ask for.",
];

const INTERPRETATION_FIELDS = [
  "interpreted_problem",
  "diagram_description",
  "given",
  "required",
  "discrepancies",
] as const;

const VERIFIED_INTERPRETATION_FIELDS = [
  ...INTERPRETATION_FIELDS,
  "discrepancies_chinese",
  "traditional_chinese",
  "agreement",
  "conclusion",
  "conclusion_chinese",
] as const;

/**
 * Units go inside the math with their number and exponent. Models also wrote
 * them half outside it - mm$^2$, kg/m$^3$, kN$\cdot$m - which the page
 * showed as typed (27 September 2026; math-markdown.ts now typesets those
 * too).
 */
const UNIT_RULE =
  "Keep every unit inside the math, together with its number and exponent: `$A = 2827\\,\\text{mm}^2$`, `$\\rho = 790\\,\\text{kg/m}^3$`, `$M = 45\\,\\text{kN}\\cdot\\text{m}$` - never half outside it, as in mm$^2$, m^3 or kN$\\cdot$m.";

/**
 * How a reading is written: Markdown with LaTeX, like a solution, because the
 * page renders it the same way - in the review step and above the solutions
 * (26 September 2026; it was plain text in a text box before, formulas and
 * all).
 */
const READING_FORMAT = [
  "Write every field as Markdown, the way the page renders it, so a student can take it in at a glance:",
  // 11 October 2026, the owner: each bullet had been one long sentence of
  // several facts (a diagram line ran to 200 characters), which read as a
  // paragraph.
  "- One fact per line, each a `- ` bullet line of a few words - about 15 words at most. Never chain several facts into one sentence with commas, semicolons or \"and\", and do not open a field with an introduction such as \"The image shows:\".",
  "- Open a line that names a thing with that thing in bold: `- **Support at A:** pin`, `- **UDL:** $10\\,\\text{kN/m}$ over the full span`.",
  "- `interpreted_problem`: one short sentence on what the problem is, then bullets.",
  "- `given`: one quantity per line, its symbol and value first, then what it is: `- $d_1 = 60\\,\\text{mm}$ - inlet diameter`. `required`: one thing asked per line (a multi-part question gets a line per part).",
  "- Format every symbol, formula and value with its unit as LaTeX in Markdown math delimiters: `$...$` inline (for example `$d_1 = 60\\,\\text{mm}$`, `$\\theta = 30^\\circ$`, `$P_A$`), `$$...$$` for a displayed equation. Never leave a formula or a subscripted symbol as plain text such as d_1 = 60 mm.",
  `- ${UNIT_RULE}`,
  "- No headings, no backticks, no code blocks.",
  // The page puts each field under its own label (interpretationToText);
  // a label in the field showed twice (3 October 2026).
  "- Do not open `interpreted_problem`, `diagram_description`, `given` or `required` with a label such as **Diagram:**, Given: or Required: - the page shows each field under its own label.",
];

/** What a re-generation adds to a prompt: the last version and the user's instructions. */
export type RevisionExtras = { previous: string; instructions: string };

/**
 * The user reviewed `what` and asked for changes. Their instructions lead;
 * the previous version is there to build on, not to copy - the point of a
 * re-generation is usually that something in it was wrong.
 */
function revisionSection(what: string, explainIn: string, revision: RevisionExtras) {
  return [
    "",
    `This is a re-generation. You already wrote the ${what} below; the user reviewed it and asks for changes. Follow the user's instructions. If one contradicts the attached images or the engineering, do what the images and the engineering require and explain why in ${explainIn}.`,
    "Re-check against the images whatever the instructions question - do not copy the previous version where it may be wrong - and keep what was right.",
    `Return the complete revised ${what} in every field, not only the changes.`,
    "",
    "User's instructions:",
    revision.instructions,
    "",
    `Previous ${what}:`,
    revision.previous,
  ];
}

export type TutorPromptExtras = {
  /** Human-confirmed problem statement from the interpretation pipeline. */
  interpretation?: string;
  /** Text extracted from uploaded lecture notes. */
  referenceText?: string;
  /** Whether lecture-notes images are attached after the assignment images. */
  hasReferenceImages?: boolean;
  /** Append the literal field list, for channels that cannot enforce a schema. */
  enforceShape?: boolean;
  /** A re-generation of an earlier solution, with the user's instructions. */
  revision?: RevisionExtras;
};

export function buildTutorPrompt(
  userNotes: string,
  effort: EffortKey,
  extras: TutorPromptExtras = {},
) {
  const sections = [
    "Analyze the attached civil engineering assignment images and solve every identifiable problem.",
    "The assignment is provided as attached images. Read them directly, including diagrams, tables, and handwriting.",
    "Use a student-facing tone and keep the work clean and direct.",
    "Default response language: English. Return all user-facing fields in English unless the user explicitly asks for another language in the notes.",
    "Translate any non-English text in the images into English before writing the solution.",
    `Requested thinking effort: ${effort}.`,
    "Return JSON that matches the required schema exactly.",
    "For `latex_body`, return only LaTeX content that belongs inside the document body.",
    "Do not include markdown fences or commentary outside the JSON fields.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];

  if (extras.interpretation) {
    sections.push(
      "",
      "Confirmed problem interpretation (cross-checked by two readers and reviewed by the user):",
      extras.interpretation,
      "Treat this interpretation as the authoritative reading of the problem — especially the diagram geometry, support conditions, load magnitudes and positions, and units. If the images appear to conflict with it, follow the interpretation.",
    );
  }

  if (extras.referenceText || extras.hasReferenceImages) {
    sections.push(
      "",
      "Lecture notes are provided for method reference. Follow the solution methods, notation, sign conventions, formulas, and presentation style taught in these notes wherever they apply. When multiple valid methods exist, prefer the taught method over alternatives, and mirror how the worked examples in the notes structure their solutions.",
    );
    if (extras.referenceText) {
      sections.push("", "Lecture notes (extracted text):", extras.referenceText);
    }
    if (extras.hasReferenceImages) {
      sections.push(
        "",
        "Additional lecture-notes pages are attached as images AFTER the assignment images, introduced by a marker. They are reference material only — do not solve anything that appears in them.",
      );
    }
  }

  sections.push(
    "",
    "For each problem, make sure the solution includes:",
    "- Given information with symbols and units",
    "- Required quantity",
    "- Formula -> substitution -> result",
    "- Final answer with units",
    "- In `final_answer`, each answer on a line of its own, as a `- ` bullet (one per part or quantity), never run together in one paragraph",
    "",
    // The page's "Try it yourself" hints show the steps' titles as a plan,
    // then one step at a time (shared/steps.ts reads these lines).
    "Lay out `step_by_step` in steps a student can follow one at a time:",
    "- Open every step with a bold line of its own that says what the step finds, numbered from 1 within each problem - for example `**Step 1 - Velocity of the jet**` - with the step's working on the lines below it.",
    "- When the assignment has several problems or parts, put a `### ` heading with its label before each one's steps (for example `### Q1(a)`).",
    "",
    "Break `interpreted_problem` and `assumptions` into lines, so they are easy to read - never one long paragraph:",
    "- `interpreted_problem`: one or two short sentences on what the problem is, then the given data and what is asked as `- ` bullet lines, one item per line (a multi-part question gets a line per part).",
    "- `assumptions`: a `- ` bullet line per assumption.",
    "",
    "For web-facing text fields (`interpreted_problem`, `assumptions`, `step_by_step`, and `final_answer`), format formulas with Markdown math delimiters:",
    "- Use `$...$` for short inline symbols and equations.",
    "- Use `$$...$$` for displayed equations, substitutions, and final calculated expressions.",
    "- Do not leave formulas as plain text when they contain symbols, subscripts, superscripts, fractions, or unit calculations.",
    `- ${UNIT_RULE}`,
    "- Do not use CJK prose such as 代入, 結果, 已知, or 所求 unless the user explicitly requests a Chinese answer.",
    "",
    ...DIAGRAM_RULES,
  );

  if (extras.revision) {
    sections.push(...revisionSection("solution", "`assumptions`", extras.revision));
  }

  if (extras.enforceShape) {
    sections.push(
      ...solutionShapeContract(),
      "If the assignment contains several problems, cover all of them inside these same fields.",
    );
  }

  return sections.join("\n");
}

export function buildInterpretPrompt(
  userNotes: string,
  options?: { enforceShape?: boolean },
) {
  const sections = [
    "You are reading a civil engineering assignment provided as attached images. Your ONLY job is to interpret the question precisely — do NOT solve it.",
    "Diagrams are where automated readers make mistakes, so describe every diagram element explicitly and carefully:",
    "- Overall geometry: member lengths, spans, angles, cross-section dimensions, coordinates — with units.",
    "- Supports and connections: type (pin, roller, fixed, hinge...), location, and orientation.",
    "- Loads: every point load, distributed load, moment, and pressure — magnitude, direction, position, and extent.",
    "- Axes, labeled points, symbols, and any values given in tables or text.",
    "- Material or section properties if stated (E, I, A, dimensions...).",
    "State the problem in your own words in `interpreted_problem`, describe the diagram in `diagram_description`, list all given quantities with symbols and units in `given`, and state exactly what is being asked in `required`.",
    "If any part of the image is ambiguous or unreadable, say so explicitly in the relevant field rather than guessing silently.",
    "Set the `discrepancies` field to an empty string.",
    ...READING_FORMAT,
    "Return JSON matching the required schema exactly.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];

  if (options?.enforceShape) {
    sections.push(...shapeContract(INTERPRETATION_FIELDS));
  }

  return sections.join("\n");
}

/**
 * How each discrepancy is written: one short line, what it is about in bold
 * (11 October 2026: a bullet ran to three or four lines, 1,469 characters in
 * all for a beam).
 */
const DISCREPANCY_LINES =
  "One `- ` bullet line per point, what it is about in bold, then the two sides and what was kept, in a few words: `- **Arrow count:** A 14, B 13 → kept 14, as drawn`. The points that change a value, dimension, support, load or requirement come first; ones that change nothing the solution needs come last.";

/** The discrepancies again, in Chinese, for the review step. */
const CHINESE_DISCREPANCIES =
  "In the `discrepancies_chinese` field, write the `discrepancies` again in Traditional Chinese as written in Hong Kong, in the same Markdown and the same `$...$` math: translate every ordinary word; keep numbers, units, symbols and formulas exactly as in English.";

/**
 * The comparison summed up, which the review step shows first (the owner,
 * 3 October 2026: the student should not have to read the discrepancies to
 * learn whether the readers agreed).
 */
function conclusionRule(what: "readings" | "changes") {
  const agreement =
    what === "readings"
      ? "In `agreement`, write `agree` when the two interpretations say the same (wording aside), `minor` when they differ only in ways that change no value, dimension, angle, support, load or requirement the solution needs, and `differ` when they differ in any of those."
      : "In `agreement`, write `agree` when nothing in the reading needed to change, `minor` when only wording or layout changed, and `differ` when a value, dimension, angle, support, load or requirement changed.";
  const upshot =
    what === "readings"
      ? "one short sentence saying whether the two readings agree; only when they do not, add at most three `- ` bullets, a few words each, naming the key differences and which reading you kept"
      : "one short sentence saying what changed; only when something did, add at most three `- ` bullets, a few words each, naming the key changes";
  return [
    `Sum it up for the student, who reads it first: ${agreement}`,
    `In \`conclusion_chinese\`, in Traditional Chinese as written in Hong Kong: ${upshot} (numbers, units and symbols in the same \`$...$\` math as in English). In \`conclusion\`, the same in English. Keep both short - the full account is in \`discrepancies\`.`,
  ];
}

/** The reconciler's Traditional Chinese version of the whole reading. */
const CHINESE_READING =
  "In the `traditional_chinese` field, write your whole corrected interpretation again - problem, diagram, given quantities and what is required, in that order, not the discrepancies - in Traditional Chinese as written in Hong Kong, each part opening with a bold label on a line of its own (**題目：**, **圖示：**, **已知：**, **所求：**). Translate every ordinary word (pipe, jet, beam, support, ethyl alcohol...); keep the figure's own labels (such as Fig. B.8b) as they are, and write every number with its unit, symbol, variable name and formula exactly as in the English fields, in the same `$...$` math, for example `$W = 0.5\\,\\text{kN}$`, `$P_A$`, `$30^\\circ$`. Every other field stays in English.";

/**
 * A reading re-generated after review: the reading as the user left it (with
 * their edits), what they want changed, and - when there were two - the
 * readings it was reconciled from. Same output as the reconciler's.
 */
export function buildReviseReadingPrompt(
  userNotes: string,
  current: string,
  instructions: string,
  readings: [string, string] | null,
  options?: { enforceShape?: boolean },
) {
  const sections = [
    "The attached civil engineering assignment images were read, and the reading below came out of it. The user reviewed it - and may have edited it - and asks for changes. Your job is to produce ONE corrected, authoritative reading that follows the user's instructions - do NOT solve the problem.",
    "Re-inspect the images yourself. Follow the user's instructions; where one contradicts what the images show, keep what the images show and say so. Keep everything in the current reading that is right.",
    "The current reading is laid out under the page's labels (**Diagram:**, **Given:**, **Required:**); write each part in its own field, without those labels.",
    `In the \`discrepancies\` field, list what you changed from the current reading and why (or state that nothing needed to change). ${DISCREPANCY_LINES}`,
    CHINESE_DISCREPANCIES,
    ...conclusionRule("changes"),
    CHINESE_READING,
    ...READING_FORMAT,
    "Return JSON matching the required schema exactly.",
    "",
    "User's instructions:",
    instructions,
    "",
    "Current reading:",
    current,
  ];
  if (readings) {
    sections.push(
      "",
      "The two independent readings it was reconciled from, for reference:",
      "Reading A:",
      readings[0],
      "",
      "Reading B:",
      readings[1],
    );
  }
  sections.push("", userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]");
  if (options?.enforceShape) {
    sections.push(...shapeContract(VERIFIED_INTERPRETATION_FIELDS));
  }
  return sections.join("\n");
}

export function buildVerifyPrompt(
  userNotes: string,
  interpretationA: string,
  interpretationB: string,
  options?: { enforceShape?: boolean; audit?: boolean },
) {
  const sections = [
    "Two independent readers interpreted the attached civil engineering assignment images. Your job is to produce ONE corrected, authoritative interpretation — do NOT solve the problem.",
    "Compare the two interpretations below against each other AND against the attached images:",
    options?.audit ? "- Check shared claims too. Cite the diagram or printed source and report any unresolved ambiguity." : "- Where they agree, keep the shared reading.",
    "- Where they disagree, re-inspect the images yourself and adjudicate. Diagram geometry, support types, load magnitudes/positions, and units deserve the closest scrutiny.",
    "- If both interpretations missed or misread something visible in the images, correct it.",
    "The two interpretations are laid out under the page's labels (**Diagram:**, **Given:**, **Required:**); write each part in its own field, without those labels.",
    `In the \`discrepancies\` field, list every disagreement you found and how you resolved it (or state that the interpretations agreed). ${DISCREPANCY_LINES}`,
    CHINESE_DISCREPANCIES,
    ...conclusionRule("readings"),
    CHINESE_READING,
    ...READING_FORMAT,
    "Return JSON matching the required schema exactly.",
    "",
    "Interpretation A:",
    interpretationA,
    "",
    "Interpretation B:",
    interpretationB,
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];

  if (options?.enforceShape) {
    sections.push(...shapeContract(VERIFIED_INTERPRETATION_FIELDS));
  }

  return sections.join("\n");
}

export type JudgePromptExtras = {
  /** Human-confirmed problem statement from the interpretation pass. */
  interpretation?: string;
  enforceShape?: boolean;
  /** A re-generation of an earlier verdict, with the user's instructions. */
  revision?: RevisionExtras;
};

/**
 * The answer cross-check. The solutions are anonymised as A, B, C... so the
 * judge grades the work, not the brand. It is told to re-derive the numbers
 * itself: every wrong answer seen on the fixtures came from a plausible
 * looking solution (a jet velocity assumed instead of derived, a pressure
 * force counted twice), and a judge that only reads for consistency would
 * pass them all.
 */
export function buildJudgePrompt(
  userNotes: string,
  solutions: string[],
  extras: JudgePromptExtras = {},
) {
  const count = solutions.length;
  const letters = solutions.map((_, index) => String.fromCharCode(65 + index));
  const letterList = letters.join(", ");
  const sections = [
    `${count} solvers independently answered the attached civil engineering assignment images. Your job is to decide which of the ${count} solutions are correct - if any - and to state the correct final answer.`,
    "Verify, do not trust. Re-derive every numerical result yourself from the images before grading, in enough depth to confirm or refute each solution's numbers. Check in particular:",
    "- Whether each solution read the diagram and the givens correctly (geometry, supports, loads, directions, units), and whether a quantity was assumed that should have been derived.",
    "- Continuity, equilibrium and compatibility conditions; sign conventions; unit conversions.",
    "- Double counting or omission of a term (a pressure force counted in both a momentum flux and separately, a weight left out, a reaction on the wrong body).",
    "- The arithmetic of the final substitution.",
    "Then fill the fields:",
    `- \`correct_solutions\`: the letters of the solutions that reach the correct final answers (presentation and rounding differences do not matter), from ${letterList}. An empty list means none is correct or none could be verified.`,
    "- `final_answer`: the correct final answer(s) with units, as you verified them. If no solution is correct, give your own corrected answer. If something could not be resolved from the images, say exactly what.",
    // 14 October 2026, the owner: the verified answer alone was not enough
    // to learn from - it should be a full solution.
    "- `verified_solution`: your own full worked solution, as you re-derived it, complete enough for a student to follow without the solutions, and reaching exactly the answers in `final_answer`. Lay it out the way a solver lays out its working: a `### ` heading before each problem or part when there are several (for example `### Q1(a)`), every step opening with a bold line of its own that says what the step finds (`**Step 1 - Velocity of the jet**`), then formula -> substitution -> result with units, each as a displayed equation `$$...$$`.",
    // Short lines, marked: an assessment's bullet ran to 350 characters, and
    // `comparison` came as one 700-character paragraph (11 October 2026,
    // the owner found the verdict hard to read). The page shows an
    // assessment's first line on its own, the rest a tap away - so the first
    // line sums up every part (14 October 2026, the owner: on a question in
    // parts it had shown part (a) alone).
    `- \`assessments\`: exactly ${count} entries, one per solution in order (${letterList}). Open each with one \`- \` bullet line that sums the solution up across every part of the question: \`- **Overall:** (a) ✓, (b) ✗ wrong sign of $F_x$, (c) ✓\` - for each part ✓ or ✗, and for a ✗ what is wrong in a few words; for a question in one part, \`- **Overall:** ✓ correct\` or \`- **Overall:** ✗\` and the error in a few words. Then the details, part by part in the question's order, two to four \`- \` bullet lines per part of one short point each - about 20 words at most - each opening with the part's label when there are several (\`(b)\`) and ✓ for what it got right or ✗ for what it got wrong (which step, what is wrong, what the value should be). For example: \`- (b) ✗ Step 4: the support force has the wrong direction - it should be $+177.1\\,\\text{kN}$\`.`,
    `- \`assessments_chinese\`: the same ${count} assessments, in the same order and the same bullet points with the same ✓ and ✗, the first line opening \`- **總結：**\`, in Traditional Chinese as written in Hong Kong. Translate every ordinary word; keep numbers, units, symbols, variable names and formulas exactly as in English.`,
    "- `comparison`: exactly three `- ` bullet lines of one short sentence each - about 25 words at most - each opening with its bold label: `- **Agree:**` what the solutions have in common, `- **Differ:**` where they part, by letter (\"nothing that changes the answer\" when they do not), and `- **Decisive reason:**` why the verdict falls as it does.",
    '- `confidence`: "high", "medium" or "low" in the verdict.',
    "- `traditional_chinese`: the verdict explained again in Traditional Chinese as written in Hong Kong - which solutions are correct, the verified final answer and the decisive reason (each solution's own assessment is in `assessments_chinese`) - referring to the solutions by their letters, as two to four `- ` bullet lines of one short point each. Translate every ordinary word; keep numbers, units, symbols, variable names and formulas exactly as in English. Every other field stays in English.",
    "Write `final_answer`, `verified_solution`, `assessments`, `assessments_chinese`, `comparison` and `traditional_chinese` as Markdown, the way the page renders a worked solution: every symbol, formula and value with its unit as LaTeX in Markdown math delimiters - `$...$` inline (for example `$F_x = -142.8\\,\\text{N}$`), `$$...$$` for a displayed equation - never as plain text such as F_x = -142.8 N; several answers or points as `- ` bullet lines; no headings, backticks or code blocks.",
    UNIT_RULE,
    "Return JSON matching the required schema exactly.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];

  if (extras.interpretation) {
    sections.push(
      "",
      "Confirmed problem interpretation (cross-checked by two readers and reviewed by the user):",
      extras.interpretation,
      "Treat this interpretation as the authoritative reading of the problem. A solution that contradicts it has misread the question.",
    );
  }

  solutions.forEach((solution, index) => {
    sections.push("", `Solution ${letters[index]}:`, solution);
  });

  if (extras.revision) {
    sections.push(...revisionSection("verdict", "`comparison`", extras.revision));
  }

  if (extras.enforceShape) {
    // Bespoke contract: two of the fields are arrays, which the generic
    // all-strings skeleton cannot express.
    const skeleton = `{"correct_solutions": [${letters.map((l) => `"${l}"`).join(", ")}], "final_answer": "", "verified_solution": "", "assessments": [${letters.map(() => '""').join(", ")}], "assessments_chinese": [${letters.map(() => '""').join(", ")}], "comparison": "", "confidence": "high", "traditional_chinese": ""}`;
    sections.push(
      "",
      "Return exactly one JSON object with these 8 fields:",
      skeleton,
      `\`correct_solutions\` lists only the correct letters (it may be empty); \`assessments\` and \`assessments_chinese\` have exactly ${count} strings each, in order; \`confidence\` is one of "high", "medium", "low".`,
      "Do not add other fields. Do not nest this object inside another object or array.",
    );
  }

  return sections.join("\n");
}

export type StudyPromptExtras = {
  /** Human-confirmed problem statement from the interpretation pass. */
  interpretation?: string;
  /** The cross-check verdict as text, when the notes start from its verified answer. */
  verdict?: string;
  enforceShape?: boolean;
  /** A re-generation of earlier notes, with the user's instructions. */
  revision?: RevisionExtras;
};

/**
 * What each kind of study notes is (shared/study.ts), what goes in each of
 * its parts - in the order of STUDY_PARTS, which holds their labels - and how
 * its Chinese is written, given its Chinese labels.
 */
const STUDY_BRIEFS: Record<
  StudyKind,
  { what: string; audience: string; parts: string[]; chinese: (labels: string) => string[] }
> = {
  approach: {
    what: "the type of problem this is and how problems of this type are solved (題型解題思路), with the key formulas",
    audience:
      "Write it for a student preparing for the next question of the same type: general enough to reuse, and tied to this question by its numbers.",
    parts: [
      "what type of problem this is - the topic and the sub-type (for example, linear momentum applied to a pipe bend) - and the cues in a question that tell you it is this type.",
      "the general method for this type of problem as numbered steps (`1.`, `2.`, ...): what each step finds and why it comes at that point, and in a few words how it plays out in this question.",
      "each formula the method needs, as a displayed equation `$$...$$`, followed by what every symbol in it means, with its unit, and when the formula applies (its assumptions and sign convention).",
      "the traps in this type of problem, as `- ` bullet lines (with a verdict, including the mistakes it found in the solutions).",
    ],
    chinese: (labels) => [
      `\`traditional_chinese\`: the whole \`guide\` again in Traditional Chinese as written in Hong Kong - the same parts in the same order, each opening with its bold label on a line of its own (${labels}), with the same Markdown and the same \`$...$\` math. Translate every ordinary word; keep numbers, units, symbols, variable names and formulas exactly as in English. The student is taught in English, so give the English term in brackets after a technical term the first time it appears, for example 動量方程 (momentum equation).`,
    ],
  },
  // The owner's example of what this should read like (28 September 2026):
  // a Hong Kong tutor talking a student through a bolted tension splice -
  // the cover plates "like a sandwich", the bolt's three "ways to die" and
  // the fastest one being its real strength, a line after every number on
  // what it means, and "that's all there is to it" at the end - in spoken
  // Cantonese with the English terms kept. The first version read like a
  // textbook chapter (7,000 characters for a beam). Since 5 October 2026 (the
  // owner's call) it also builds intuition the way 3Blue1Brown does - a
  // question to be curious about, the key idea seen in a picture before it is
  // a rule, the picture behind each step, a "what if" at the end - while
  // staying as plain and short as before: the aim is easier, not longer. On a
  // beam the old brief stated "the worst bending is where the shear is zero"
  // as a rule, and its line on spacing and edge distances - meant for the
  // bolt example - came out on a beam that has neither.
  explain: {
    what: "the question and its solution explained simply, the way a friendly tutor talks a student through it",
    audience: [
      "Pitch it at a secondary-school student who has not understood much of this subject yet. Talk to the student as \"you\", in plain words and short sentences, like a patient tutor sitting beside them - not like a textbook.",
      "Give the problem an everyday picture that fits it (two plates clamped between two cover plates are \"a sandwich\"; the ways a part can fail are its \"ways to break\", and the one that comes first is its real strength). A comparison of size must be right: 700 kN is the weight of about 70 tonnes, not of hundreds of cars.",
      "Build the intuition before the formulas, the way 3Blue1Brown explains things: let the student see what happens in the picture first, so that each formula reads as that picture written down rather than a rule to memorise - where it helps, say which part of the picture a term stands for (\"$60 \\times 3$ is the sandbags' turning push about A\"). Answer the \"why\" a curious student would ask (\"why is the worst bend not right under the heavy bag?\") from the picture, in a sentence or two. Keep it as plain as the rest: no new jargon, no long detours.",
      "Name each technical term in English with a plain explanation the first time. After every number you work out, say in one line what it means physically (\"so at 183.8 kN the bolt snaps in two places\").",
      "Keep it short: say each thing once and leave out what the student does not need - about 350 to 450 words for one question, and a short run through each for a paper with several. When it runs long, cut detail, never the picture.",
    ].join(" "),
    parts: [
      "one question that makes the student curious about this problem (\"which support works harder - and where would the plank crack first?\"), then the situation in two or three sentences of everyday words, with the everyday picture, and what the question wants you to find.",
      "the one idea the whole solution hangs on - one only - seen in the picture rather than stated as a rule: at most three short sentences that show why it must be so (for example: press on a plank near one end, and the support at that end feels most of your push), so that the method which follows feels like the obvious thing to do. Any other \"why\" goes in the step where it is used, not here.",
      "the working as a few numbered points (`1.`, `2.`, ...), one per idea rather than one per line of the solution - checks of the same kind share a point (the three plate-bearing checks are one). Each point: a plain name for what it finds (\"Way 1: the bolt snaps\"), one line on what is happening in the picture, the formula with the numbers put in and the result with its unit as one displayed equation, then one line on what that number means. Only when the solution has checks that do not change the answer - spacing, edge distances and other detailing - give them one line at the end of this part; when it has none, leave that line out.",
      "the results side by side as `- ` bullet lines, which one governs and why, and the final answer with its unit; then one short \"what if\" (a sentence or two) that changes one thing (double the load, move it to the middle) and says what would happen and why, straight from the picture; and one closing line the student can remember (\"That's all there is to it: work out every way it can fail - the smallest one wins.\").",
    ],
    chinese: (labels) => [
      `\`traditional_chinese\`: the same explanation told again for a Hong Kong student, the way a Hong Kong tutor talks - in spoken Cantonese written in Traditional Chinese characters (係、嘅、咗、咁、佢、呢個、即係話), not formal written Chinese, and not a word-for-word translation of the English. The student is taught in English, so keep each engineering term in English with its Chinese in brackets the first time, for example Double Shear (雙剪), Bearing Capacity (承壓力); everything else - the everyday pictures and words included (三文治, 死法, 頂唔頂得住) - is in Cantonese. The same parts in the same order, each opening with its bold label on a line of its own (${labels}), with the same Markdown and the same \`$...$\` math; keep numbers, units, symbols, variable names and formulas exactly as in English.`,
      "The tone to aim for, from another question - do not copy its content: 「一粒螺絲有3種死法，邊種死得最快，嗰個就係佢嘅真正實力。三文治夾住，所以螺絲會斷2個位，叫 Double Shear (雙剪)。一個位頂到 $91.8\\,\\text{kN}$，兩個位就係 $2 \\times 91.8 = 183.8\\,\\text{kN}$。即係話，拉到 $183.8\\,\\text{kN}$，粒螺絲就會斷兩截。」 And for the picture and the \"what if\": 「想像你用手撳住塊木板：手近邊個支座，邊個就要頂多啲力。如果將嗰袋重沙搬去正中間，兩邊就會頂返一樣咁多。」",
    ],
  },
};

/**
 * Study notes on a solved assignment, from what the user picked: one solver's
 * solution, or the cross-check's verified answer - the verdict, with the
 * solutions it graded as Solution A, B, ... in its order, for their working.
 */
export function buildStudyPrompt(
  kind: StudyKind,
  userNotes: string,
  solutions: string[],
  extras: StudyPromptExtras = {},
) {
  const brief = STUDY_BRIEFS[kind];
  const labels = STUDY_PARTS[kind];
  const count = solutions.length;
  const letters = solutions.map((_, index) => String.fromCharCode(65 + index));
  const sections = extras.verdict
    ? [
        `The attached civil engineering assignment images have been solved by ${count === 1 ? "a solver" : `${count} solvers`}, and a cross-check graded ${count === 1 ? "the solution" : "their solutions"}: the solutions and the verdict are below. Your job is to write study notes on it: ${brief.what}.`,
        "Build the notes on the verdict's verified final answer - it is authoritative - and on the method of the solutions it found correct; where a solution it found wrong went astray, use that for the mistakes to avoid.",
      ]
    : [
        `The attached civil engineering assignment images have been solved; the solution is below. Your job is to write study notes on it: ${brief.what}.`,
        // Not "point out any error": told that, DeepSeek and ChatGPT both
        // "corrected" a textbook's sqrt(275/345) for a 20 mm S355 plate to
        // 355 - wrong, p_y is 345 above 16 mm - and ChatGPT changed the
        // answer with it (28 September 2026). Checking is the cross-check's
        // job; the user picked this solution to learn from.
        "Build the notes on this solution as it stands. Checking it is the cross-check's job, not yours: do not re-derive its numbers or correct its code values - one that looks off may well be right (a steel's design strength drops for thicker plates, for instance), and a wrong correction misleads the student.",
      ];

  sections.push(
    "",
    `\`guide\`: ${brief.what}. ${brief.audience} Explain the method and the reasoning rather than copying a solution's working. Write it in ${labels.length} parts, in this order:`,
    ...labels.map((part, index) => `- ${part.label}: ${brief.parts[index]}`),
    `Open each part with its label in bold on a line of its own - \`**${labels[0].label}**\` - and start the part's content on the next line, never on the label's line.`,
    "",
    ...brief.chinese(labels.map((part) => `**${part.chinese}**`).join(", ")),
    "",
    "Write `guide` and `traditional_chinese` as Markdown, the way the page renders a worked solution: every symbol, formula and value with its unit as LaTeX in Markdown math delimiters - never as plain text such as Q = A1 V1; lists as `- ` bullet lines or numbered `1.` lines; no headings, backticks or code blocks.",
    // Laid out like a solution (12 October 2026, the owner: formulas inside
    // the sentences, left-aligned, were hard to read; the page now shows the
    // notes the way it shows a solution). A `→ ` line for each result's
    // meaning, asked for on 11 October, was not liked.
    "Lay the maths out the way a worked solution does: every formula with its numbers put in, and every result you work out, as a displayed equation `$$...$$` on a line of its own (for example `$$R_A = \\frac{20 \\times 4 + 60 \\times 3}{6} = 43.3\\,\\text{kN}$$`), which the page centres; `$...$` only for a symbol or a short value inside a sentence. Say what a result means in a plain sentence after its equation.",
    // 11 October 2026, the owner: paragraphs of 600 characters were hard to
    // read. The page keeps single line breaks.
    "Make it easy to scan: at most two or three short sentences per paragraph, with a blank line between paragraphs. Within a numbered point, start a new line rather than run on.",
    UNIT_RULE,
    "Return JSON matching the required schema exactly.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  );

  if (extras.interpretation) {
    sections.push(
      "",
      "Confirmed problem interpretation (cross-checked by two readers and reviewed by the user):",
      extras.interpretation,
      "Treat this interpretation as the authoritative reading of the problem.",
    );
  }

  if (extras.verdict) {
    solutions.forEach((solution, index) => {
      sections.push("", `Solution ${letters[index]}:`, solution);
    });
    sections.push("", "Cross-check verdict (the letters are the solutions above):", extras.verdict);
  } else {
    sections.push("", "Solution:", solutions[0]);
  }

  if (extras.revision) {
    sections.push(...revisionSection("study notes", "`guide`", extras.revision));
  }

  if (extras.enforceShape) {
    sections.push(...shapeContract(STUDY_FIELDS));
  }

  return sections.join("\n");
}

export type AskPromptExtras = {
  /** Human-confirmed problem statement from the interpretation pass. */
  interpretation?: string;
  /** The step of the working the question is about. */
  step?: string;
  /** Earlier questions about the same solution, oldest first. */
  history?: Array<{ question: string; answer: string }>;
  enforceShape?: boolean;
};

/**
 * A student's question about one finished solution (shared/ask.ts). The
 * model explains what was asked, at the student's level, in the student's
 * language - Cantonese the way a Hong Kong tutor talks when the question is
 * in Chinese, like the simple explanation notes. It does not write the
 * solution again, and it says so plainly if the question exposes a mistake.
 */
export function buildAskPrompt(
  userNotes: string,
  solution: string,
  question: string,
  extras: AskPromptExtras = {},
) {
  const sections = [
    "A student is working through the worked solution below to the attached civil engineering assignment images, and has a question about it. Answer the question.",
    "- Answer what was asked, directly, as a patient tutor would: the idea behind the step, why the term or sign is there, where a number comes from. Use the solution's own numbers and symbols.",
    "- Do not write the whole solution again. Show a short calculation only when it is what the student asked about.",
    "- If the question shows that the solution has a mistake, say so plainly, explain what it should be and why, and give the corrected value. Do not invent a mistake to agree with the student.",
    "- Keep it short: a few short paragraphs or a short list. No headings.",
    "",
    "`answer`: in the language of the student's question. If the student wrote in Chinese, answer for a Hong Kong student the way a Hong Kong tutor talks - spoken Cantonese written in Traditional Chinese characters (係、嘅、咗、咁、佢、即係話), not formal written Chinese; keep each engineering term in English with its Chinese in brackets the first time, for example Continuity (連續方程). Otherwise answer in English.",
    "Write `answer` as Markdown, the way the page renders a worked solution: every symbol, formula and value with its unit as LaTeX in Markdown math delimiters - `$...$` inline, `$$...$$` for a displayed equation - never as plain text; lists as `- ` lines; no headings, backticks or code blocks.",
    UNIT_RULE,
    "Return JSON matching the required schema exactly.",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];

  if (extras.interpretation) {
    sections.push(
      "",
      "Confirmed problem interpretation (cross-checked by two readers and reviewed by the user):",
      extras.interpretation,
    );
  }

  sections.push("", "The worked solution:", solution);

  if (extras.history?.length) {
    sections.push("", "The student's earlier questions about this solution, and the answers given:");
    extras.history.forEach((turn, index) => {
      sections.push("", `Question ${index + 1}:`, turn.question, `Answer ${index + 1}:`, turn.answer);
    });
  }

  if (extras.step) {
    sections.push("", "The step of the solution the question is about:", extras.step);
  }

  sections.push("", "The student's question:", question);

  if (extras.enforceShape) {
    sections.push(...shapeContract(ASK_FIELDS));
  }

  return sections.join("\n");
}

/**
 * The answers compared with each other (shared/align.ts, since 9 October
 * 2026): only their final answers, labelled A, B, C..., and the question in
 * words. Not a grading - the cross-check grades.
 */
export function buildAlignPrompt(
  answers: string[],
  question: string,
  userNotes: string,
  options?: { enforceShape?: boolean },
) {
  const count = answers.length;
  const letters = answers.map((_, index) => String.fromCharCode(65 + index));
  const letterList = letters.join(", ");
  const sections = [
    `${count} solvers answered the same civil engineering question independently. Their final answers are below as Answer ${letterList}. Compare the answers with each other - do not solve the question, and do not judge which answer is correct.`,
    `- \`alignment\`: exactly ${count} entries, one per answer in order (${letterList}): how that answer lines up with the other answers.`,
    "  - `aligned`: every result it gives matches the others' - the same values within rounding, the same units, the same directions. A direction written as a sign by one answer and in words by another (`$-30\\,\\text{kN}$` and `$30\\,\\text{kN}$` downward) is the same direction; the same size pointing the other way is not. Results one answer gives and another leaves out (its working, an extra quantity) do not count against it, and neither do symbols named differently for the same quantity.",
    "  - `partial`: some of its results match the others' and some differ, in value or in direction.",
    "  - `not_aligned`: its results do not match the others'.",
    "  With three or more answers, measure each against what most of the others give; two answers that agree with each other are both `aligned`, even if both may be wrong. When the answers report different quantities for the same thing (the force on a support against the support's push on the pipe), compare what they say about the same physical thing, and say so in the note.",
    `- \`alignment_notes\`: exactly ${count} entries, in the same order: for a \`partial\` or \`not_aligned\` answer, what differs from the others, in a few plain words with its numbers and no LaTeX (for example "both forces point the other way: the support's push on the pipe, not the force on the support"); an empty string for an \`aligned\` one.`,
    "Return JSON matching the required schema exactly.",
    "",
    question ? `The question, in words:\n${question}` : "The question: [not given - compare the answers as they stand]",
    "",
    userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]",
  ];
  answers.forEach((answer, index) => {
    sections.push("", `Answer ${letters[index]}:`, answer);
  });
  if (options?.enforceShape) {
    // Bespoke contract: both fields are arrays.
    sections.push(
      "",
      "Return exactly one JSON object with these 2 fields:",
      `{"alignment": [${letters.map(() => '"aligned"').join(", ")}], "alignment_notes": [${letters.map(() => '""').join(", ")}]}`,
      `Each has exactly ${count} entries, in order; each \`alignment\` is one of "aligned", "partial", "not_aligned".`,
      "Do not add other fields. Do not nest this object inside another object or array.",
    );
  }
  return sections.join("\n");
}

export type VisualPromptExtras = {
  /** Human-confirmed problem statement from the interpretation pass. */
  interpretation?: string;
  /** The cross-check verdict as text, when the boards start from it. */
  verdict?: string;
  /** Redraw one board of a deck, with what to change. */
  fix?: { index: number; count: number; board: VisualBoard; instructions: string };
  /**
   * "diagrams": draw the diagrams the question asks the student to draw, as an
   * exam answer would (22 October 2026); the solution explained otherwise.
   */
  purpose?: VisualPurpose;
};

/**
 * What a board is and how good it has to be - from Kimi's brief for 可视题解
 * (the page's own tools.js) and the owner's API rebuild of it
 * (visual-solution-api, src/lib/brief.ts), turned to civil engineering and to
 * this page: light themes only, a column 320 to 760 px wide, and a sandbox
 * whose CSP lets scripts, styles and fonts come from cdn.jsdelivr.net alone.
 * The library lines are the ones that loaded there; three.js has to come from
 * its build path - its "+esm" bundle did not load (the owner's rebuild,
 * 19 October 2026).
 */
const SANDBOX_RULES = [
  "What a board is:",
  "- A chunk of HTML that the page runs exactly as written inside a sandboxed frame: `<svg>`, `<canvas>`, `<style>` and `<script type=\"module\">` all work. There is no template and no preset style - what you write is all there is. Write only what goes inside `<body>`: no `<!doctype>`, `<html>`, `<head>` or `<body>` tags.",
  "- The sandbox: scripts, stylesheets and fonts load only from https://cdn.jsdelivr.net (and Google Fonts). Nothing else is reachable - no fetch, XHR or WebSocket, no images from any URL (draw them; a `data:` URI is fine), no forms, no alert or prompt, no new windows, no navigation, and no localStorage or cookies (they throw here).",
  "- Libraries, imported exactly like this in a `<script type=\"module\">`:",
  "  - KaTeX for every formula: `<link rel=\"stylesheet\" href=\"https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css\">` and `import katex from 'https://cdn.jsdelivr.net/npm/katex@0.16.11/+esm';` then `katex.render(tex, element, { throwOnError: false })`. No Chinese inside KaTeX.",
  "  - GSAP for animation timelines: `import gsap from 'https://cdn.jsdelivr.net/npm/gsap@3.12.5/+esm';`",
  "  - three.js, only when the problem is three-dimensional: `import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';` (not its +esm bundle). For OrbitControls, first add `<script type=\"importmap\">{\"imports\":{\"three\":\"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js\"}}</script>`, then `import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js';`",
  "  - D3 for axes and plots: `import * as d3 from 'https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm';` - hand-written SVG is often better.",
  "  - Matter.js when a mechanism should really move under physics: `import Matter from 'https://cdn.jsdelivr.net/npm/matter-js@0.20.0/+esm';`",
  "- The page's colours, set on `:root` for you - use them for text and lines rather than fixed colours: `var(--ink)` text and main lines, `var(--ink-2)` secondary text, `var(--line)` guides and grid, `var(--surface)` panels, `var(--accent)` the one thing to look at. The frame's background is the page's, light; leave it transparent.",
  "- Size: the board is as wide as the page's column - 320 px on a phone, up to 760 px on a computer - so make everything fluid: `width:100%`, SVG with a `viewBox` and `width=\"100%\"`, a canvas sized from its container's `clientWidth` (times `devicePixelRatio`). Keep a board within about 560 px of height; the page grows the frame to fit, and past that it scrolls. An SVG drawing is shown at most one pixel per `viewBox` unit, centred - never larger - and smaller where the column is narrower: a 520-unit drawing is 520 px wide on a computer and about 300 px on a phone, its text shrinking with it. So make the `viewBox` about 480 to 560 units wide, the size it should be seen at on a computer, every SVG label 14 to 16 units (never more than 18), and readouts and longer text in HTML, which keeps its size. Use pointer events, so dragging works with a finger as well as a mouse, and touch targets of at least 32 px.",
];

/** How a Visualize board is drawn: explanatory, moving where it can. */
const EXPLAIN_STYLE = [
  "How good it has to be - explanatory graphics of the 3Blue1Brown or Bartosz Ciechanowski kind, not a sketch on a whiteboard:",
  "- One board, one point, made completely. Usually three boards: the situation (the structure or system with its supports, loads and given values, to scale), the key analysis (the one idea the solution hangs on - the free-body diagram, the control volume, the critical section), and the result (the answer's values shown where they act, and the diagram that carries them).",
  "- If it can move, let it move. A slider that slides a load along the beam while the reactions, the shear force and the bending moment diagrams follow it says more than three stills; an animation with a play button can build a diagram step by step. Show the current value of whatever changes.",
  "- Where the solution has a trap (a sign, a direction, a pressure term, a jet speed from continuity), show the wrong idea beside the right one, so the difference is something you can see.",
  "- Draw like an engineer: lengths to scale, standard symbols (a pin as a triangle, a roller as a triangle on circles, a fixed end as a hatched wall, a UDL as a row of arrows with its intensity, a point load as an arrow with its value), every value labelled with its unit, the sign convention stated, a shear force or bending moment diagram aligned under its beam on the same scale with its peak values marked.",
  "- Colour carries meaning: each quantity has one colour, the same on every board and in its formulas (for example loads red, reactions blue, shear green, moment purple), dark enough to read on white.",
  "- Set formulas with KaTeX - never hand-write x² in an SVG text. Keep readouts, legends, sliders and buttons as plain HTML in thin strips along the top or bottom edge, and give the drawing the room.",
  "- Whitespace, alignment, a hierarchy of type sizes and of line weights.",

];

const CODE_RULE = "Write correct code: plain modern JavaScript in `<script type=\"module\">` (it runs after the HTML above it is parsed); define everything you use; no external images. The page reports any script error back with its line number, so do not hide errors in try/catch. Aim at 4,000 to 10,000 characters of HTML per board.";

const BOARD_RULES = [...SANDBOX_RULES, "", ...EXPLAIN_STYLE, "", CODE_RULE];

/**
 * How a diagram the question asks for is drawn (22 October 2026, the
 * owner's request): as a full-mark exam answer draws it - the diagram itself,
 * to scale, every value the marker looks for - not an explanation of it.
 */
const DIAGRAM_BOARD_STYLE = [
  "What to draw - an exam answer, not an explanation:",
  "- Exactly the diagrams the question asks the student to draw - the ones listed under \"Diagrams to draw\" - one board each, in that order, and nothing else: no set-up board, no explanation board, no extra diagram. Give each board that diagram's own title.",
  "- Draw it the way a full-mark exam answer does: to scale; a shear force or bending moment diagram aligned under a sketch of its beam (supports and loads with their values) on the same horizontal scale; a free-body diagram with every force and reaction as an arrow with its value and unit; a graph with labelled axes, units and scales.",
  "- Mark every value a marker looks for, with its unit: at each support, each load point, each change of slope, every peak and every zero crossing (with its distance from the left end). Get the shape right - level or stepped under point loads, sloping under a UDL, parabolic in the moment under a UDL - and shade the area between the diagram and its baseline.",
  "- State the sign convention on the board, as the solution uses it (for example: sagging moment positive, drawn on the tension side).",
  "- Static: SVG, no animation, no slider, no play button. A small readout of the value under the pointer (hover or touch) is welcome, but nothing has to be clicked to see the answer.",
  "- Plain and clear: `var(--ink)` for lines and text, one accent colour for the diagram itself with a light fill for its area, labels that never sit on a line or on each other.",
];

const DIAGRAM_BOARD_RULES = [
  ...SANDBOX_RULES,
  "",
  ...DIAGRAM_BOARD_STYLE,
  "",
  CODE_RULE.replace("4,000 to 10,000", "2,000 to 8,000"),
];

function boardFormat(count: string) {
  return [
    `Return ${count} in exactly this format, one block per board, and nothing else:`,
    "",
    BOARD_MARK,
    "title: a few words, in English",
    "title_zh: the title in Traditional Chinese",
    "note: one line, at most about 15 words, on what to look at or do (\"Drag the 20 kN load along the beam\")",
    "note_zh: the note in Traditional Chinese",
    HTML_MARK,
    "<the board's HTML>",
    END_MARK,
  ];
}

/**
 * The full solution drawn as boards (shared/visual.ts), from what the user
 * picked: one solver's solution, or the cross-check's verified answer - the
 * verdict, with the solutions it graded. Or, with `fix`, one board of a deck
 * drawn again.
 */
export function buildVisualPrompt(userNotes: string, solutions: string[], extras: VisualPromptExtras = {}) {
  const count = solutions.length;
  const letters = solutions.map((_, index) => String.fromCharCode(65 + index));
  const diagrams = extras.purpose === "diagrams";
  const drawDiagrams = `The question asks the student to draw one or more diagrams, listed under "Diagrams to draw" in the ${extras.verdict && count > 1 ? "solutions" : "solution"}. Your job is to draw exactly those diagrams, the way a full-mark exam answer draws them, so the student can check their own drawing against yours.`;
  const sections = extras.verdict
    ? [
        `The attached civil engineering assignment images have been solved by ${count === 1 ? "a solver" : `${count} solvers`}, and a cross-check graded ${count === 1 ? "the solution" : "their solutions"}: the solutions and the verdict are below. ${diagrams ? drawDiagrams : "Your job is to draw the full solution for a student as a short deck of interactive boards that make it visible."}`,
        "Build the boards on the verdict's verified final answer - it is authoritative - and on the method of the solutions it found correct.",
      ]
    : [
        `The attached civil engineering assignment images have been solved; the worked solution is below. ${diagrams ? drawDiagrams : "Your job is to draw that solution for a student as a short deck of interactive boards that make it visible."}`,
        // As for the study notes: checking is the cross-check's job, and a
        // "correction" of a right value misleads (28 September 2026).
        "Build the boards on this solution as it stands. Do not re-derive its numbers or correct its values - checking it is the cross-check's job, and one that looks off may well be right.",
      ];
  sections.push(
    "Every number on a board must be one the solution or the images give, with the same value and unit. Do not invent values to fill a drawing.",
    "",
    ...(diagrams ? DIAGRAM_BOARD_RULES : BOARD_RULES),
    "",
  );

  const fix = extras.fix;
  if (fix) {
    sections.push(
      `This is board ${fix.index + 1} of ${fix.count} of ${diagrams ? "the diagrams" : "a deck"} you drew for this solution, given below with what the student wants changed - it may list errors the page caught, with line numbers counted from the first line of the board's HTML. Draw this one board again: the complete corrected board, keeping what works and the same title unless the instructions change it.`,
      "",
      ...boardFormat("exactly one board"),
    );
  } else if (diagrams) {
    sections.push(...boardFormat(`one board per diagram listed under "Diagrams to draw", in that order (at most ${MAX_BOARDS})`));
  } else {
    sections.push(...boardFormat(`2 to ${MAX_BOARDS} boards (usually 3)`));
  }

  sections.push("", userNotes ? `User notes:\n${userNotes}` : "User notes:\n[None provided]");
  if (extras.interpretation) {
    sections.push(
      "",
      "Confirmed problem interpretation (cross-checked by two readers and reviewed by the user):",
      extras.interpretation,
      "Treat this interpretation as the authoritative reading of the problem.",
    );
  }
  if (extras.verdict) {
    solutions.forEach((solution, index) => {
      sections.push("", `Solution ${letters[index]}:`, solution);
    });
    sections.push("", "Cross-check verdict (the letters are the solutions above):", extras.verdict);
  } else {
    sections.push("", "Solution:", solutions[0]);
  }
  if (fix) {
    sections.push(
      "",
      `The board to draw again (board ${fix.index + 1}, "${fix.board.title}"):`,
      BOARD_MARK,
      `title: ${fix.board.title}`,
      `title_zh: ${fix.board.title_zh}`,
      `note: ${fix.board.note}`,
      `note_zh: ${fix.board.note_zh}`,
      HTML_MARK,
      fix.board.html,
      END_MARK,
      "",
      "What the student wants changed:",
      fix.instructions,
    );
  }
  return sections.join("\n");
}
