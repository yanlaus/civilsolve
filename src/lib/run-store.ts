// The last run's job ids, kept in localStorage so the page can re-attach to
// them after it was reloaded - a phone that discarded the tab in the
// background, a refresh - not just after a dropped connection.
//
// Only ids and provider names are kept here, never images or answers: the
// answers live on the server (worker/jobs.ts) for 24 hours, and so does this
// record. The images the run was sent with are kept apart, in IndexedDB
// (upload-store.ts), because they are megabytes. Everything is best effort -
// storage can be unavailable (private browsing, blocked site data) and the
// page works without it.

import type { EffortKey } from "../../shared/prompt";
import { isProviderKey, type ModelChoice, type ModelVariant, type ProviderKey } from "../../shared/providers";
import type { StudyKind } from "../../shared/study";

const KEY = "civilsolve:last-run";

/** Matches JOB_RETENTION_MS on the server: past this the jobs are gone. */
export const RETENTION_MS = 24 * 60 * 60 * 1000;

export type SavedJudge = {
  /** Flagship only. Distinct from both the primary solution and final verdict. */
  examinerJobId?: string;
  provider: ProviderKey;
  /** Which of the judge's models, when it offers several (Gemini Flash or Pro). */
  variant?: ModelVariant;
  /** How hard the judge thinks; the server's default ("high") when unset. */
  effort?: EffortKey;
  /** Set once the cross-check was sent; until then it cannot be resumed. */
  jobId?: string;
  /** Solution A, B, ... in order, and the solvers left out - for the verdict card. */
  solvers?: ProviderKey[];
  skipped?: ProviderKey[];
  /**
   * Set on a judge that took over from one that failed (JUDGE_FALLBACKS, 17
   * October 2026): the failed judge's pick ("mimo:pro") - so it is not handed
   * on again - and what the verdict card says about it.
   */
  fallbackFrom?: string;
  fallbackNote?: string;
};

/** One kind of study notes: who writes it, its job, and what it was written from. */
export type SavedStudy = {
  provider: ProviderKey;
  variant?: ModelVariant;
  effort?: EffortKey;
  /** Set once the request was sent; notes never sent are not resumed. */
  jobId?: string;
  /** What the notes start from: one solver's solution, or the verdict. */
  source: ProviderKey | "verdict";
  /** The solutions it was given: the source solver, or the verdict's A, B, ... */
  solvers: ProviderKey[];
};

export type SavedRun = {
  /** New single-model runs only. Old two-model verdicts retain their original labels. */
  flagship?: true;
  savedAt: number;
  /** The solvers, in picker order. */
  providers: ProviderKey[];
  solveJobs: Partial<Record<ProviderKey, string>>;
  judge: SavedJudge | null;
  /**
   * Who a tapped cross-check goes to: the preset's judge (Expert: Claude
   * Opus, since 16 October 2026) or Custom's pick. DEFAULT_JUDGE when unset.
   */
  crossCheckJudge?: ModelChoice;
  /** The model picked for each solver that offers several (Gemini Flash or Pro). */
  variants?: Partial<Record<ProviderKey, ModelVariant>>;
  /** The study notes asked for, by kind (shared/study.ts). */
  study?: Partial<Record<StudyKind, SavedStudy>>;
};

export function loadRun(): SavedRun | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const run = JSON.parse(raw) as SavedRun;
    const valid =
      typeof run?.savedAt === "number" &&
      Array.isArray(run.providers) &&
      run.providers.every((provider) => typeof provider === "string" && isProviderKey(provider)) &&
      run.solveJobs &&
      typeof run.solveJobs === "object";
    if (!valid || Date.now() - run.savedAt > RETENTION_MS) {
      clearRun();
      return null;
    }
    return run;
  } catch {
    return null;
  }
}

export function saveRun(run: SavedRun) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(run));
  } catch {
    // Unavailable storage only costs recovery after a reload.
  }
}

export function clearRun() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
