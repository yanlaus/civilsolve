// Request body -> RunTaskParams, for each model-calling endpoint.
//
// Shared by the Worker, which builds the task once to validate the request
// and answer a bad one with a 400 straight away, and by TaskJob (the Durable
// Object in jobs.ts), which builds it again to run it: a task carries
// functions (the prompt builder, `finalize`), so it cannot be sent to the
// Durable Object - the request body is, and both sides turn it into the same
// task here.

import { alignSchema, parseAlign } from "../shared/align";
import { AUDIT_READING, EXAMINER, READER_ROLES, auditPrompt, auditSchema, parseAudit, readingWithSubject } from "./flagship";
import { askSchema, parseAsk } from "../shared/ask";
import {
  interpretationSchema,
  parseInterpretation,
  verifiedInterpretationSchema,
} from "../shared/interpretation";
import { judgementSchema, MAX_JUDGED_SOLUTIONS, parseJudgement } from "../shared/judgement";
import {
  ALIGN_INSTRUCTIONS,
  ASK_INSTRUCTIONS,
  buildAlignPrompt,
  buildAskPrompt,
  buildClassifyPrompt,
  buildInterpretPrompt,
  buildJudgePrompt,
  buildReviseReadingPrompt,
  buildStudyPrompt,
  buildTutorPrompt,
  buildVerifyPrompt,
  buildVisualPrompt,
  CLASSIFY_INSTRUCTIONS,
  INTERPRET_INSTRUCTIONS,
  isEffortKey,
  JUDGE_INSTRUCTIONS,
  SOLVE_INSTRUCTIONS,
  STUDY_INSTRUCTIONS,
  VISUAL_INSTRUCTIONS,
  type EffortKey,
} from "../shared/prompt";
import {
  currentVariant,
  isProviderKey,
  isSolverKey,
  isVariantOf,
  PROVIDER_LABELS,
  PROVIDER_VARIANTS,
  SOL_VARIANTS,
  servesPurpose,
  type ModelPurpose,
  type ModelVariant,
  type ProviderKey,
} from "../shared/providers";
import { finalizeProviderArtifact, solutionSchema } from "../shared/solution";
import { isStudyKind, parseStudy, studySchema } from "../shared/study";
import { classifySchema, isSubjectKey, parseClassification, type SubjectKey } from "../shared/subjects";
import {
  isVisualProvider,
  isVisualPurpose,
  mergeFixedBoard,
  parseVisual,
  readBoards,
  VISUAL_PROVIDERS,
  type VisualFix,
} from "../shared/visual";
import {
  DATA_URL_PATTERN,
  MAX_ALIGN_ANSWER_TEXT,
  MAX_ALIGN_ANSWERS,
  MAX_ALIGN_QUESTION_TEXT,
  MAX_ASK_ANSWER_TEXT,
  MAX_ASK_HISTORY,
  MAX_IMAGES,
  MAX_INSTRUCTIONS_LENGTH,
  MAX_INTERPRETATION_LENGTH,
  MAX_NOTES_LENGTH,
  MAX_QUESTION_LENGTH,
  MAX_REFERENCE_IMAGES,
  MAX_REFERENCE_TEXT,
  MAX_SOLUTION_TEXT,
  MAX_STEP_TEXT,
} from "../shared/stream-protocol";
import { interpretOverride, variantOverride, VISUAL_ROUTES, VISUAL_TIMEOUT_MS, type WorkerEnv } from "./channels";
import type { RunTaskParams } from "./run";

/** A task is a model asked for one purpose (ModelPurpose in shared/providers.ts). */
export type TaskKind = ModelPurpose;

export const TASK_KINDS: TaskKind[] = ["solve", "interpret", "judge", "study", "ask", "align", "visualize", "classify"];

export function isTaskKind(value: string): value is TaskKind {
  return (TASK_KINDS as string[]).includes(value);
}

export type BuiltTask = { params: RunTaskParams } | { error: string; status: 400 | 404 | 410 };

type ImagesResult = { images: string[] } | { error: string };

function readImages(value: unknown, max: number, label: string): ImagesResult {
  const images = Array.isArray(value) ? value : [];
  if (images.length > max) {
    return { error: `Provide at most ${max} ${label}.` };
  }
  for (const image of images) {
    if (typeof image !== "string" || !DATA_URL_PATTERN.test(image)) {
      return { error: `${label} must be JPEG/PNG/WebP/GIF data URLs.` };
    }
  }
  return { images: images as string[] };
}

function readText(value: unknown, limit: number) {
  return typeof value === "string" ? value.slice(0, limit).trim() : "";
}

/**
 * A re-generation's extra context (`revision`): the last version and the
 * user's instructions, both required when the field is there. Undefined when
 * it is not.
 */
function readRevision(
  value: unknown,
  previousLimit: number,
): { revision?: { previous: string; instructions: string } } | { error: string } {
  if (value === undefined || value === null) return {};
  const record = value as Record<string, unknown>;
  const previous = readText(record?.previous, previousLimit);
  const instructions = readText(record?.instructions, MAX_INSTRUCTIONS_LENGTH);
  if (!previous || !instructions) {
    return { error: "A re-generation needs the previous version and your instructions." };
  }
  return { revision: { previous, instructions } };
}

/**
 * The question's course subject, when the request names one: its method
 * guide is put first in the task's instructions before it runs
 * (worker/course-guides.ts). Absent is fine; an unknown one is refused.
 */
function readSubject(body: Record<string, unknown>): { subject?: SubjectKey } | { error: string } {
  const { subject } = body;
  if (subject === undefined || subject === null || subject === "") return {};
  return isSubjectKey(subject) ? { subject } : { error: "Unknown subject." };
}

/** The assignment images every task needs: 1 to MAX_IMAGES data URLs. */
function readAssignment(body: Record<string, unknown>): ImagesResult {
  const assignment = readImages(body.images, MAX_IMAGES, "Images");
  if ("error" in assignment) return assignment;
  if (assignment.images.length < 1) {
    return { error: `Provide between 1 and ${MAX_IMAGES} images.` };
  }
  return assignment;
}

export function buildTask(
  kind: TaskKind,
  providerName: string,
  body: Record<string, unknown>,
  env: WorkerEnv,
): BuiltTask {
  if (!isProviderKey(providerName)) return { error: "Unknown provider.", status: 404 };
  if (providerName === "opus") return { error: "Claude Opus 5.5 is retired. Start a new Flagship run.", status: 410 };
  if (body.role !== undefined && !(providerName === "astra" && (
    (kind === "solve" && body.role === "examiner") ||
    (kind === "interpret" && body.mode === "interpret" && (body.role === "literal" || body.role === "engineering"))
  ))) return { error: "Invalid Flagship role.", status: 400 };
  if (body.independent !== undefined && !(kind === "judge" && providerName === "astra" && body.independent === true)) {
    return { error: "Independent checks are only available on Flagship.", status: 400 };
  }
  if (kind === "solve" && !isSolverKey(providerName)) {
    return {
      error: `${PROVIDER_LABELS[providerName]} reads questions and judges answers, but does not solve.`,
      status: 400,
    };
  }
  // Enforce the same roles for direct API requests as for preset runs.
  if (!servesPurpose(providerName, kind)) {
    return {
      error: providerName === "sol"
        ? "GPT-6.2 Sol is available only for solving and cross-checking."
        : `${PROVIDER_LABELS[providerName]} only reads questions, solves them and judges the answers. Pick another model for this.`,
      status: 400,
    };
  }
  // Which of the provider's models to run, when it offers several (Gemini:
  // "flash", "pro" or "argon"). Absent means its default.
  // Older clients omit the variant. A client cannot swap the two Sol roles.
  const fixed = providerName === "sol" && (kind === "solve" || kind === "judge") ? SOL_VARIANTS[kind] : undefined;
  if (fixed && body.variant !== undefined && body.variant !== fixed) {
    return { error: `GPT-6.2 Sol requires the ${fixed} variant for ${kind}.`, status: 400 };
  }
  const variant = fixed ?? currentVariant(providerName, body.variant);
  if (variant !== undefined && !isVariantOf(providerName, variant)) {
    const offered = PROVIDER_VARIANTS[providerName]?.map((entry) => entry.key).join(", ");
    return {
      error: offered
        ? `${PROVIDER_LABELS[providerName]} offers these models: ${offered}.`
        : `${PROVIDER_LABELS[providerName]} offers only one model.`,
      status: 400,
    };
  }
  const read = readSubject(body);
  if ("error" in read) return { error: read.error, status: 400 };
  const built = buildKind(kind, providerName, body, env, variant);
  return read.subject && "params" in built ? { params: { ...built.params, subject: read.subject } } : built;
}

function buildKind(
  kind: TaskKind,
  providerName: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  if (kind === "classify") return buildClassify(providerName, body, env, variant);
  if (kind === "solve") return buildSolve(providerName, body, env, variant);
  if (kind === "interpret") return buildInterpret(providerName, body, env, variant);
  if (kind === "study") return buildStudy(providerName, body, env, variant);
  if (kind === "ask") return buildAsk(providerName, body, env, variant);
  if (kind === "align") return buildAlign(providerName, body, env, variant);
  if (kind === "visualize") return buildVisual(providerName, body, env);
  return buildJudge(providerName, body, env, variant);
}

function buildSolve(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const exam = body.role === "examiner";
  if (exam && (body.interpretation || body.revision || body.solutions)) {
    return { error: "The independent examiner cannot receive a prior reading or solution.", status: 400 };
  }
  const corrections = exam ? readText(body.corrections, MAX_INTERPRETATION_LENGTH) : "";
  const reference = readImages(body.referenceImages, MAX_REFERENCE_IMAGES, "Lecture-notes images");
  if ("error" in reference) return { error: reference.error, status: 400 };

  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "medium";
  const interpretation = readText(body.interpretation, MAX_INTERPRETATION_LENGTH);
  const referenceText = readText(body.referenceText, MAX_REFERENCE_TEXT);
  const revised = readRevision(body.revision, MAX_SOLUTION_TEXT);
  if ("error" in revised) return { error: revised.error, status: 400 };

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape, effort: effective }) =>
          buildTutorPrompt(corrections ? notes + "\nExplicit student corrections:\n" + corrections : notes, effective, {
            enforceShape,
            interpretation: interpretation || undefined,
            referenceText: referenceText || undefined,
            hasReferenceImages: reference.images.length > 0,
            revision: revised.revision,
          }),
        instructions: exam ? SOLVE_INSTRUCTIONS + "\n" + EXAMINER : SOLVE_INSTRUCTIONS,
        schemaName: "civil_solution",
        schema: solutionSchema as unknown as Record<string, unknown>,
        images: assignment.images,
        referenceImages: reference.images,
      },
      finalize: (rawText, { lastAttempt }) => ({
        solution: finalizeProviderArtifact(provider, rawText, { allowIncomplete: provider !== "astra" && provider !== "sol" && lastAttempt }),
      }),
    },
  };
}

function buildInterpret(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const mode = body.mode === "verify" || body.mode === "revise" ? body.mode : "interpret";
  const audit = provider === "astra" && mode !== "interpret";
  const role = body.role === "literal" || body.role === "engineering" ? READER_ROLES[body.role] : "";
  const requestedEffort: EffortKey | null =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : null;

  let buildPrompt: (options: { enforceShape: boolean }) => string;
  if (mode === "revise") {
    // The reading under review, re-generated with the user's instructions.
    const current = readText(body.current, MAX_INTERPRETATION_LENGTH);
    const instructions = readText(body.instructions, MAX_INSTRUCTIONS_LENGTH);
    if (!current || !instructions) {
      return { error: "Re-generating a reading needs the reading and your instructions.", status: 400 };
    }
    const [a, b] = Array.isArray(body.interpretations) ? body.interpretations : [];
    const readings: [string, string] | null =
      typeof a === "string" && typeof b === "string" && a.trim() && b.trim()
        ? [a.slice(0, MAX_INTERPRETATION_LENGTH), b.slice(0, MAX_INTERPRETATION_LENGTH)]
        : null;
    buildPrompt = (options) => buildReviseReadingPrompt(notes, current, instructions, readings, options);
  } else if (mode === "verify") {
    const interpretations = Array.isArray(body.interpretations) ? body.interpretations : [];
    const [a, b] = interpretations;
    if (typeof a !== "string" || typeof b !== "string" || !a.trim() || !b.trim()) {
      return { error: "Verify mode needs two interpretations.", status: 400 };
    }
    buildPrompt = (options) =>
      buildVerifyPrompt(
        notes,
        a.slice(0, MAX_INTERPRETATION_LENGTH),
        b.slice(0, MAX_INTERPRETATION_LENGTH),
        { ...options, audit },
      );
  } else {
    buildPrompt = (options) => buildInterpretPrompt(notes, options);
  }

  return {
    params: {
      provider,
      env,
      // The interpretation pass pins some providers to routes chosen for it
      // (see interpretOverride) - unless the user picked a model themselves.
      routeOverride: variantOverride(provider, variant, env) ?? interpretOverride(provider, env),
      // Readers default to "medium" - they transcribe rather than derive, but
      // a whole exam paper is a lot of diagram to read carefully - and the
      // user can change it. The reconciler defaults to "high": at "max" the
      // ChatGPT reconciler thought for 204-324 s on B.8 and timed out the
      // owner's pass, while "high" took 69-75 s and kept every key fact of
      // the diagram in both runs (26 September 2026). The form sends each
      // model's level explicitly; these defaults are for callers that do not.
      effort: requestedEffort ?? (mode === "interpret" ? "medium" : "high"),
      task: {
        session: crypto.randomUUID(),
        prompt: buildPrompt,
        instructions: [INTERPRET_INSTRUCTIONS, audit ? AUDIT_READING : role].filter(Boolean).join("\n"),
        // The reconciler also writes the reading in Traditional Chinese, for
        // the review step; the readers only need English.
        // A revised reading is a reconciled one: same fields, Chinese included.
        schemaName: mode === "interpret" ? "civil_interpretation" : "civil_verified_interpretation",
        schema: (audit ? readingWithSubject : mode !== "interpret"
          ? verifiedInterpretationSchema
          : interpretationSchema) as unknown as Record<string, unknown>,
        images: assignment.images,
      },
      finalize: (rawText, { lastAttempt }) => ({
        interpretation: parseInterpretation(rawText, provider, { allowIncomplete: provider !== "astra" && lastAttempt }),
      }),
    },
  };
}

// Grade the selected solutions against the images on the judge's own route.
function buildJudge(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const candidates = Array.isArray(body.solutions) ? body.solutions : [];
  if (
    candidates.length < 2 ||
    candidates.length > MAX_JUDGED_SOLUTIONS ||
    candidates.some((entry) => typeof entry !== "string" || !entry.trim())
  ) {
    return {
      error: `The cross-check needs between 2 and ${MAX_JUDGED_SOLUTIONS} solutions.`,
      status: 400,
    };
  }
  const independent = provider === "astra";
  if (independent && (body.independent !== true || candidates.length !== 2 ||
      candidates.some((item) => item.length > MAX_SOLUTION_TEXT))) {
    return { error: "Astra needs a full primary solution and a separate blind calculation.", status: 400 };
  }
  const references = readImages(independent ? body.referenceImages : undefined, MAX_REFERENCE_IMAGES, "Lecture-notes images");
  if ("error" in references) return { error: references.error, status: 400 };
  const solutions = (candidates as string[]).map((entry) => entry.slice(0, MAX_SOLUTION_TEXT));

  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const interpretation = readText(body.interpretation, MAX_INTERPRETATION_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "high";
  const revised = readRevision(body.revision, MAX_SOLUTION_TEXT);
  if ("error" in revised) return { error: revised.error, status: 400 };

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape }) =>
          independent ? auditPrompt({
            notes, solutions, interpretation,
            referenceText: readText(body.referenceText, MAX_REFERENCE_TEXT),
            revision: revised.revision,
          }, references.images.length > 0) : buildJudgePrompt(notes, solutions, {
            enforceShape,
            interpretation: interpretation || undefined,
            revision: revised.revision,
          }),
        instructions: JUDGE_INSTRUCTIONS,
        schemaName: "civil_judgement",
        schema: (independent ? auditSchema : judgementSchema) as unknown as Record<string, unknown>,
        ...(independent ? { referenceImages: references.images } : {}),
        images: assignment.images,
      },
      finalize: (rawText, { lastAttempt }) => ({
        judgement: independent ? parseAudit(rawText) : parseJudgement(rawText, provider, solutions.length, {
          allowIncomplete: lastAttempt,
        }),
      }),
    },
  };
}

// Study notes (shared/study.ts): the problem type and approach with its key
// formulas, or the solution explained simply - from one solver's solution,
// or from the verdict and the solutions it graded. On the provider's normal
// solve route, like the judge, at "medium" unless the user picks a level:
// the notes explain a solution, they do not derive one.
function buildStudy(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const kind = body.kind;
  if (!isStudyKind(kind)) {
    return { error: 'Study notes are "approach" or "explain".', status: 400 };
  }
  // One solution to start from, or the verdict with the ones it graded.
  const verdict = readText(body.verdict, MAX_SOLUTION_TEXT);
  const candidates = Array.isArray(body.solutions) ? body.solutions : [];
  const most = verdict ? MAX_JUDGED_SOLUTIONS : 1;
  if (
    candidates.length < 1 ||
    candidates.length > most ||
    candidates.some((entry) => typeof entry !== "string" || !entry.trim())
  ) {
    return {
      error: verdict
        ? `Study notes from a verdict need between 1 and ${MAX_JUDGED_SOLUTIONS} solutions.`
        : "Study notes start from one solution, or from a verdict.",
      status: 400,
    };
  }
  const solutions = (candidates as string[]).map((entry) => entry.slice(0, MAX_SOLUTION_TEXT));

  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const interpretation = readText(body.interpretation, MAX_INTERPRETATION_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "medium";
  const revised = readRevision(body.revision, MAX_SOLUTION_TEXT);
  if ("error" in revised) return { error: revised.error, status: 400 };

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape }) =>
          buildStudyPrompt(kind, notes, solutions, {
            enforceShape,
            interpretation: interpretation || undefined,
            verdict: verdict || undefined,
            revision: revised.revision,
          }),
        instructions: STUDY_INSTRUCTIONS,
        schemaName: "civil_study_notes",
        schema: studySchema as unknown as Record<string, unknown>,
        images: assignment.images,
      },
      // The kind is stored with the notes, for their PDF (worker/pdf.ts).
      finalize: (rawText, { lastAttempt }) => ({
        study: parseStudy(rawText, provider, { allowIncomplete: lastAttempt }),
        kind,
      }),
    },
  };
}

// A student's question about one finished solution (shared/ask.ts): the
// question images, the solution, the step asked about and the earlier
// questions go to the model the user picked - by default the one that wrote
// the solution - on its normal solve route, at "medium": it explains a
// step, it does not derive the answer again.
function buildAsk(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const solution = readText(body.solution, MAX_SOLUTION_TEXT);
  const question = readText(body.question, MAX_QUESTION_LENGTH);
  if (!solution || !question) {
    return { error: "A question needs the solution it is about and the question itself.", status: 400 };
  }
  const step = readText(body.step, MAX_STEP_TEXT);
  const history = (Array.isArray(body.history) ? body.history : [])
    .slice(-MAX_ASK_HISTORY)
    .flatMap((turn) => {
      const record = (turn ?? {}) as Record<string, unknown>;
      const asked = readText(record.question, MAX_QUESTION_LENGTH);
      const answered = readText(record.answer, MAX_ASK_ANSWER_TEXT);
      return asked && answered ? [{ question: asked, answer: answered }] : [];
    });

  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const interpretation = readText(body.interpretation, MAX_INTERPRETATION_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "medium";

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape }) =>
          buildAskPrompt(notes, solution, question, {
            enforceShape,
            interpretation: interpretation || undefined,
            step: step || undefined,
            history,
          }),
        instructions: ASK_INSTRUCTIONS,
        schemaName: "civil_ask_answer",
        schema: askSchema as unknown as Record<string, unknown>,
        images: assignment.images,
      },
      finalize: (rawText, { lastAttempt }) => ({
        answer: parseAsk(rawText, provider, { allowIncomplete: lastAttempt }),
      }),
    },
  };
}

/**
 * The answers compared with each other (shared/align.ts): their final
 * answers as text and the question in words - no images, so it is quick.
 */
function buildAlign(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const answers = (Array.isArray(body.answers) ? body.answers : [])
    .map((answer) => readText(answer, MAX_ALIGN_ANSWER_TEXT))
    .filter(Boolean);
  if (answers.length < 2 || answers.length > MAX_ALIGN_ANSWERS) {
    return { error: `Compare between 2 and ${MAX_ALIGN_ANSWERS} answers.`, status: 400 };
  }
  const question = readText(body.question, MAX_ALIGN_QUESTION_TEXT);
  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "low";
  const count = answers.length;

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape }) => buildAlignPrompt(answers, question, notes, { enforceShape }),
        instructions: ALIGN_INSTRUCTIONS,
        schemaName: "civil_answer_alignment",
        schema: alignSchema as unknown as Record<string, unknown>,
        images: [],
      },
      finalize: (rawText, { lastAttempt }) => ({
        comparison: parseAlign(rawText, provider, count, { allowIncomplete: lastAttempt }),
      }),
    },
  };
}

/**
 * Which course subject the question belongs to (shared/subjects.ts): its
 * pages and notes, at "low" - a quick look before anything is solved, so the
 * subject's course guide goes to everything after it.
 */
function buildClassify(
  provider: ProviderKey,
  body: Record<string, unknown>,
  env: WorkerEnv,
  variant?: ModelVariant,
): BuiltTask {
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };
  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "low";

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride: variantOverride(provider, variant, env),
      task: {
        session: crypto.randomUUID(),
        prompt: ({ enforceShape }) => buildClassifyPrompt(notes, { enforceShape }),
        instructions: CLASSIFY_INSTRUCTIONS,
        schemaName: "civil_question_subject",
        schema: classifySchema as unknown as Record<string, unknown>,
        images: assignment.images,
      },
      finalize: (rawText, { lastAttempt }) => ({
        subject: parseClassification(rawText, provider, { allowIncomplete: lastAttempt }),
      }),
    },
  };
}

/** A fix's request (`fix`): the board, the instructions and the deck. Undefined when absent. */
function readFix(value: unknown): { fix?: VisualFix } | { error: string } {
  if (value === undefined || value === null) return {};
  const record = value as Record<string, unknown>;
  const boards = readBoards(record?.boards);
  const instructions = readText(record?.instructions, MAX_INSTRUCTIONS_LENGTH);
  const board = record?.board;
  if (!boards || !instructions || typeof board !== "number" || !Number.isInteger(board) || board < 0 || board >= boards.length) {
    return { error: "Drawing a board again needs the deck, which board, and what to change." };
  }
  return { fix: { board, instructions, boards } };
}

/**
 * Visualize 圖解 (shared/visual.ts): the full solution drawn as a deck of
 * interactive boards, from one solver's solution or from the verdict with the
 * solutions it graded - or one board of a deck drawn again (`fix`), stored as
 * the whole deck with that board in, so whatever reads the job back (a
 * re-attach, the History, the usage page) gets the deck whole.
 *
 * Muse or DeepSeek V4.1 Flash, each pinned to its OpenCode Go route
 * (VISUAL_ROUTES), at "medium" unless the user picks a level, with the long
 * timeout (VISUAL_TIMEOUT_MS). Its answer is not JSON: the task starts with no
 * schema, so the request carries no response_format or text format at all.
 */
function buildVisual(provider: ProviderKey, body: Record<string, unknown>, env: WorkerEnv): BuiltTask {
  const routeOverride = isVisualProvider(provider) ? VISUAL_ROUTES[provider] : undefined;
  if (!routeOverride) {
    const offered = VISUAL_PROVIDERS.map((key) => PROVIDER_LABELS[key]).join(" or ");
    return { error: `Visualize draws with ${offered} only.`, status: 400 };
  }
  const assignment = readAssignment(body);
  if ("error" in assignment) return { error: assignment.error, status: 400 };

  const verdict = readText(body.verdict, MAX_SOLUTION_TEXT);
  const candidates = Array.isArray(body.solutions) ? body.solutions : [];
  const most = verdict ? MAX_JUDGED_SOLUTIONS : 1;
  if (
    candidates.length < 1 ||
    candidates.length > most ||
    candidates.some((entry) => typeof entry !== "string" || !entry.trim())
  ) {
    return {
      error: verdict
        ? `Drawing a verdict needs between 1 and ${MAX_JUDGED_SOLUTIONS} solutions.`
        : "Visualize draws one solution, or a verdict.",
      status: 400,
    };
  }
  const solutions = (candidates as string[]).map((entry) => entry.slice(0, MAX_SOLUTION_TEXT));
  const notes = readText(body.notes, MAX_NOTES_LENGTH);
  const interpretation = readText(body.interpretation, MAX_INTERPRETATION_LENGTH);
  const effort: EffortKey =
    typeof body.effort === "string" && isEffortKey(body.effort) ? body.effort : "medium";
  const fixed = readFix(body.fix);
  if ("error" in fixed) return { error: fixed.error, status: 400 };
  const fix = fixed.fix;
  // "diagrams": only the diagrams the question asks for, as an exam answer
  // draws them (22 October 2026); the whole solution explained otherwise.
  if (body.purpose !== undefined && !isVisualPurpose(body.purpose)) {
    return { error: "Visualize draws the solution explained, or the diagrams the question asks for.", status: 400 };
  }
  const purpose = body.purpose ?? "explain";

  return {
    params: {
      provider,
      env,
      effort,
      routeOverride,
      task: {
        session: crypto.randomUUID(),
        startSchema: "none",
        timeoutMs: VISUAL_TIMEOUT_MS,
        prompt: () =>
          buildVisualPrompt(notes, solutions, {
            interpretation: interpretation || undefined,
            verdict: verdict || undefined,
            purpose,
            fix: fix
              ? {
                  index: fix.board,
                  count: fix.boards.length,
                  board: fix.boards[fix.board],
                  instructions: fix.instructions,
                }
              : undefined,
          }),
        instructions: VISUAL_INSTRUCTIONS,
        // Never sent (startSchema "none"); a Task carries one all the same.
        schemaName: "civil_visual_boards",
        schema: { type: "object" },
        images: assignment.images,
      },
      finalize: (rawText, { lastAttempt }) => {
        const drawn = parseVisual(rawText, provider, { allowIncomplete: lastAttempt });
        if (!fix) return { visual: drawn };
        return {
          visual: { boards: mergeFixedBoard(fix.boards, fix.board, drawn.boards[0]) },
          fixed: fix.board,
        };
      },
    },
  };
}
