import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Brain,
  Calculator,
  ChevronUp,
  Eye,
  Feather,
  FileImage,
  Flag,
  FileText,
  Flame,
  GraduationCap,
  Loader2,
  PenSquare,
  Pencil,
  RotateCcw,
  Scale,
  SlidersHorizontal,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import type { InterpretConfig } from "@/hooks/use-interpret";
import { PresetFlow } from "./preset-flow";
import { PageViewer } from "./question-images";
import { ProviderLogo } from "./provider-logo";
import { EFFORT_KEYS, type EffortKey } from "../../../shared/prompt";
import {
  CHANNEL_LABELS,
  CHINA_PROVIDERS,
  choiceKey,
  DEFAULT_INTERPRETERS,
  DEFAULT_JUDGE,
  DEFAULT_SOLVERS,
  DEFAULT_VERIFIER,
  usesMoreCredit,
  LOWER_CREDIT_PROVIDERS,
  MODEL_CHOICES,
  modelStatus,
  parseChoice,
  PROVIDER_KEYS,
  PROVIDER_LABELS,
  PROVIDER_VARIANTS,
  providerDisplayName,
  SOLVER_KEYS,
  isSolverKey,
  FLAGSHIP_PROVIDERS,
  TIER_ONLY_PROVIDERS,
  type ModelChoice,
  type ModelVariant,
  type ProviderKey,
  type ProviderStatus,
} from "../../../shared/providers";
import { isAcceptedUpload, isPdfFile, type UploadItem } from "@/lib/attachments";
import { parsePageSpec } from "@/lib/page-range";
import { STEP_IDS } from "@/lib/journey";
import {
  DEFAULT_MODE,
  customPicks,
  DEFAULT_TIER,
  forgetSavedMode,
  MODES,
  PRESETS,
  solverSelection,
  TIERS,
  type Preset,
  type SolveMode,
  type Tier,
} from "@/lib/presets";
import { choicesWith } from "@/lib/model-choices";
import { MAX_IMAGES } from "../../../shared/stream-protocol";
import { SUBJECT_CHOICES, SUBJECT_LABELS, type SubjectChoice } from "../../../shared/subjects";
import type { SavedReference } from "@/lib/question-store";
import { effortBand as bandForStatus } from "@/lib/effort-band";

type QueuedFile = {
  id: string;
  file: File;
  previewUrl?: string;
  /** PDFs: the page count, once read; undefined while it is being read. */
  pageCount?: number;
  /** PDFs: why the page count could not be read. */
  pageError?: string;
  /** PDFs: which pages to send, as typed ("" means every page). */
  pageSpec?: string;
};

export type SolveSubmission = {
  /** Assignment files; each PDF with the pages chosen from it. */
  uploads: UploadItem[];
  /** Reference material for method/notation, never solved. */
  lectureFiles: File[];
  /** The selected solvers, in picker order; they run together. */
  providers: ProviderKey[];
  notes: string;
  effort: EffortKey;
  /** Null when the user leaves the interpretation pass switched off. */
  verify: InterpretConfig | null;
  /** The model picked for each selected solver that offers several (Gemini Flash or Pro). */
  variants: Partial<Record<ProviderKey, ModelVariant>>;
  /** The judge that cross-checks the solutions once they are in; null for none. */
  autoCheck: { judge: ModelChoice; effort: EffortKey } | null;
  /**
   * Who the run's cross-check goes to when the student taps it - the
   * preset's judge (Expert: Claude Opus), or the one picked in Custom.
   */
  crossCheckJudge: ModelChoice;
  /** A saved question's lecture notes, as they were sent; sent again with any added. */
  savedReference?: SavedReference;
  /**
   * The question's course subject (shared/subjects.ts), whose method guide
   * every model is sent - or "auto": DeepSeek picks it from the pages first.
   */
  subject: SubjectChoice;
};

/**
 * A question to solve again (16 October 2026): its pages, the student's
 * notes and its lecture notes fill the form, replacing what was there, and
 * the student picks how to solve it. A new `id` refills it. From the History
 * it carries the entry's title; without one it is the question on the page
 * (17 October 2026), whose files the form no longer had after a reload.
 */
export type FormPrefill = {
  id: number;
  title?: string;
  files: File[];
  notes: string;
  reference?: SavedReference;
};

/** The "How should it solve?" section, where Solve again lands. */
export const SOLVE_MODE_ID = "how-should-it-solve";

/** Each provider's first model (Gemini: Flash). */
const DEFAULT_VARIANTS: Partial<Record<ProviderKey, ModelVariant>> = Object.fromEntries(
  Object.entries(PROVIDER_VARIANTS).map(([provider, list]) => [provider, list![0].key]),
);

/** The preset a mode and tier stand for, or null for Custom. */
function presetOf(mode: SolveMode, tier: Tier): Preset | null {
  return mode === "custom" ? null : PRESETS[mode][tier];
}

const MAX_FILES = 10;
const MAX_LECTURE_FILES = 6;
const MAX_FILE_SIZE = 25 * 1024 * 1024;

// Every provider, for the solution tabs. The solver cards show
// SOLVER_OPTIONS, which leaves out any review-only provider; the reader,
// reconciler and judge lists show MODEL_CHOICES, one entry per model.
export const PROVIDER_OPTIONS: Array<{ key: ProviderKey; label: string }> =
  PROVIDER_KEYS.map((key) => ({ key, label: PROVIDER_LABELS[key] }));

const SOLVER_OPTIONS = PROVIDER_OPTIONS.filter((option) => SOLVER_KEYS.includes(option.key));

/**
 * The current pick, for Custom's own reader, reconciler and judge lists to
 * add when they leave it out - never a Flagship model, which Custom does not
 * offer (customPicks in lib/presets.ts).
 */
function customChoice(choice: ModelChoice) {
  return FLAGSHIP_PROVIDERS.has(choice.provider) ? undefined : choice;
}

/** The interpretation pass's three models: first reader, second reader, reconciler. */
type PassRole = "a" | "b" | "v";

const PASS_DEFAULT_EFFORT: Record<PassRole, EffortKey> = { a: "medium", b: "medium", v: "high" };

const PASS_SELECT_CLASS =
  "mt-1 w-full rounded-cs border border-cs-line bg-cs-surface px-3 py-2 text-sm text-cs-ink outline-none transition focus:border-cs-accent";

const EFFORT_OPTIONS: Array<{ key: EffortKey; label: string }> = [
  { key: "none", label: "None" },
  { key: "low", label: "Low" },
  { key: "medium", label: "Medium" },
  { key: "high", label: "High" },
  { key: "max", label: "Max" },
];

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function UploadForm({
  providerStatus,
  busy,
  busyLabel = "Generating solutions...",
  solving,
  status,
  error,
  onSolve,
  onCancel,
  footer,
  collapsed = false,
  pageImages = [],
  onExpand,
  onCollapse,
  onNewQuestion,
  onPlanChange,
  prefill = null,
  onSolveAgain,
}: {
  /** What GET /api/health reported (hooks/use-health.ts); null until it answers. */
  providerStatus: Record<ProviderKey, ProviderStatus> | null;
  busy: boolean;
  /** What the busy button says: reading the question is not solving it yet. */
  busyLabel?: string;
  /** True only while provider requests are in flight (image prep excluded). */
  solving: boolean;
  /** A line of text, or the interpretation pass's progress box. */
  status: React.ReactNode;
  error: string;
  onSolve: (submission: SolveSubmission) => void;
  onCancel: () => void;
  /** Under the buttons: the "Notify me when it's done" toggle. */
  footer?: React.ReactNode;
  /**
   * Once a run starts the form folds into one line - the question's pages,
   * Edit and New question - so the steps after it are what the student sees
   * (3 October 2026). Its files and settings stay as they were.
   */
  collapsed?: boolean;
  /** The question's pages as sent, for the folded line's thumbnails. */
  pageImages?: string[];
  onExpand?: () => void;
  /** Set while there is a run below the form to fold it back over. */
  onCollapse?: () => void;
  /** The form is cleared of the question (not its settings); the page clears the run. */
  onNewQuestion?: () => void;
  /** What the form will run - the reading check and the cross-check - for the step bar. */
  onPlanChange?: (plan: { verify: boolean; autoCheck: boolean }) => void;
  /** A question from the history, to solve again. */
  prefill?: FormPrefill | null;
  /**
   * Solve again, on the folded line: the page opens the form at How should
   * it solve? - refilling it from the run's body when `hasFiles` is false.
   */
  onSolveAgain?: (hasFiles: boolean) => void;
}) {
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const [lectureFiles, setLectureFiles] = useState<QueuedFile[]>([]);
  const [notes, setNotes] = useState("");
  // Auto for every new question: a subject left picked would send the next
  // question - perhaps another course's - the wrong guide.
  const [subject, setSubject] = useState<SubjectChoice>("auto");
  const [includeAstra, setIncludeAstra] = useState(true);
  // A saved question's lecture notes, sent again as they were, and - while
  // the student picks how to solve it again - where it came from: a History
  // entry's title, or none for the question on the page.
  const [savedReference, setSavedReference] = useState<SavedReference | null>(null);
  const [again, setAgain] = useState<{ title?: string } | null>(null);
  /** The folded line's pages, open to be enlarged (17 October 2026). */
  const [viewing, setViewing] = useState(false);
  const prefillId = prefill?.id;
  useEffect(() => {
    if (!prefill) return;
    setQueuedFiles((current) => {
      for (const item of current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      return prefill.files.map((file, index) => {
        let previewUrl: string | undefined;
        try {
          previewUrl = URL.createObjectURL(file);
        } catch {
          // Preview is best-effort.
        }
        return { id: `${prefill.id}-${index}-${file.name}`, file, previewUrl };
      });
    });
    setNotes(prefill.notes);
    setIncludeAstra(true);
    setLectureFiles([]);
    setSavedReference(prefill.reference ?? null);
    setAgain({ title: prefill.title });
    setFileError("");
    // Only a new prefill refills the form; the student's edits after it stay.
  }, [prefillId]);
  // Careful, Quick or Custom (lib/presets.ts): a preset fills in the settings
  // below and hides them; Custom shows them all.
  const [mode, setMode] = useState<SolveMode>(DEFAULT_MODE);
  useEffect(forgetSavedMode, []);
  // Smart or Expert, for Careful and Quick (16 October 2026); Custom has none.
  const [tier, setTier] = useState<Tier>(DEFAULT_TIER);
  const flagship = mode !== "custom" && tier === "flagship";
  const [verifyEnabled, setVerifyEnabled] = useState(() => presetOf(DEFAULT_MODE, DEFAULT_TIER)?.verify ?? false);
  const [interpreterA, setInterpreterA] = useState<ModelChoice>(DEFAULT_INTERPRETERS[0]);
  const [interpreterB, setInterpreterB] = useState<ModelChoice>(DEFAULT_INTERPRETERS[1]);
  const [verifier, setVerifier] = useState<ModelChoice>(DEFAULT_VERIFIER);
  // Each model of the pass thinks at its own level, picked under it. The
  // readers default to "medium"; the reconciler to "high" - at "max" ChatGPT
  // took 4-6 minutes on B.8 and was no more accurate.
  const [passEffortPicks, setPassEffortPicks] = useState<Record<PassRole, EffortKey>>(
    PASS_DEFAULT_EFFORT,
  );
  // The model on each solver card that offers several - its first, by default
  // (Gemini: Flash).
  const [variants, setVariants] = useState<Partial<Record<ProviderKey, ModelVariant>>>(DEFAULT_VARIANTS);
  const [effort, setEffort] = useState<EffortKey>(() => presetOf(DEFAULT_MODE, DEFAULT_TIER)?.effort ?? "high");
  const [baseProviders, setBaseProviders] = useState<ProviderKey[]>(
    () => presetOf(DEFAULT_MODE, DEFAULT_TIER)?.providers ?? DEFAULT_SOLVERS,
  );
  const astraOption = solverSelection(
    mode, tier, baseProviders, includeAstra, !providerStatus || Boolean(providerStatus.astra?.configured),
  );
  const selectedProviders = astraOption.providers;
  // The cross-check, run by itself once the solutions are in (3 October
  // 2026; until then it was started from the solutions only).
  const [autoCheckEnabled, setAutoCheckEnabled] = useState(() => presetOf(DEFAULT_MODE, DEFAULT_TIER)?.autoCheck ?? false);
  const [autoJudge, setAutoJudge] = useState<ModelChoice>(DEFAULT_JUDGE);
  const [autoJudgeEffortPick, setAutoJudgeEffortPick] = useState<EffortKey>("high");
  const [fileError, setFileError] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    return () => {
      queuedFiles.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
    };
  }, [queuedFiles]);

  // Once the server says which providers actually have a key, untick the
  // ones that do not.
  useEffect(() => {
    if (!providerStatus || flagship) return;
    setBaseProviders((current) => {
      const configured = current.filter((key) => modelStatus(providerStatus[key], variants[key])?.configured);
      if (configured.length) return configured;
      const firstConfigured = SOLVER_KEYS.find((key) => modelStatus(providerStatus[key], variants[key])?.configured);
      return firstConfigured ? [firstConfigured] : current;
    });
  }, [providerStatus, variants, flagship]);

  const isAvailable = (provider: ProviderKey, variant = variants[provider]) =>
    providerStatus ? modelStatus(providerStatus[provider], variant)?.configured !== false : true;

  const noneConfigured = Boolean(
    providerStatus && MODEL_CHOICES.every((choice) => !modelStatus(providerStatus[choice.provider], choice.variant)?.configured),
  );

  // Some routes put a floor under the reasoning level (minEffort; a pinned
  // forceEffort counts as a floor too), and the Worker applies that
  // regardless of what is sent. One level serves every selected solver, so
  // the highest floor among them rules, and it is shown here instead of
  // letting the user pick a level that is silently raised: ChatGPT floors at
  // "high".
  // A fixed-effort solver (K3) runs independently. It must not raise the
  // thinking level of the other selected solvers, especially in Expert.
  const independent = (key: ProviderKey) =>
    selectedProviders.length > 1 && Boolean(modelStatus(providerStatus?.[key], variants[key])?.forcedEffort);
  const providerFloor = (key: ProviderKey) => {
    if (independent(key)) return -1;
    const status = modelStatus(providerStatus?.[key], variants[key]);
    const floor = status?.forcedEffort ?? status?.minEffort;
    return floor ? EFFORT_KEYS.indexOf(floor as EffortKey) : -1;
  };
  const providerCeiling = (key: ProviderKey) => {
    if (independent(key)) return EFFORT_KEYS.length;
    const status = modelStatus(providerStatus?.[key], variants[key]);
    const ceiling = status?.forcedEffort ?? status?.maxEffort;
    return ceiling ? EFFORT_KEYS.indexOf(ceiling as EffortKey) : EFFORT_KEYS.length;
  };
  const floorIndex = selectedProviders.reduce(
    (highest, key) => Math.max(highest, providerFloor(key)),
    -1,
  );
  const ceilingIndex = selectedProviders.reduce(
    (lowest, key) => Math.min(lowest, providerCeiling(key)),
    EFFORT_KEYS.length,
  );
  const effortFloor = floorIndex > 0 ? EFFORT_KEYS[floorIndex] : undefined;
  const effortCeiling =
    ceilingIndex < EFFORT_KEYS.length - 1 ? EFFORT_KEYS[ceilingIndex] : undefined;
  const labelsFor = (matches: (key: ProviderKey) => boolean) =>
    selectedProviders.filter(matches).map((key) => providerDisplayName(key, variants[key])).join(" and ");
  const floorLabels = labelsFor((key) => providerFloor(key) === floorIndex);
  // Each pass model's level is kept inside its route's band, like the
  // judge's (run-actions.tsx): out-of-band levels are disabled, and a pick
  // outside the band moves to its nearest edge.
  const effortBand = (choice: ModelChoice) =>
    bandForStatus(modelStatus(providerStatus?.[choice.provider], choice.variant));
  const passRoles: Array<{
    key: PassRole;
    label: string;
    value: ModelChoice;
    set: (choice: ModelChoice) => void;
  }> = [
    { key: "a", label: "First reader", value: interpreterA, set: setInterpreterA },
    { key: "b", label: "Second reader", value: interpreterB, set: setInterpreterB },
    { key: "v", label: "Reconciler", value: verifier, set: setVerifier },
  ];
  const passEffort = (role: PassRole, choice: ModelChoice) =>
    effortBand(choice).clamp(passEffortPicks[role]);
  const ceilingLabels = labelsFor((key) => providerCeiling(key) === ceilingIndex);
  const autoJudgeEffort = effortBand(autoJudge).clamp(autoJudgeEffortPick);
  const direct = flagship && mode === "quick";
  // Quick has no reading call in which to select a guide. Keep the user's
  // previous selection on other tiers when switching back.
  const subjectPick = direct && subject === "auto" ? "other" : subject;
  const autoCheckOn = autoCheckEnabled && (flagship || selectedProviders.length >= 2);
  useEffect(() => {
    onPlanChange?.({ verify: verifyEnabled, autoCheck: autoCheckOn });
  }, [onPlanChange, verifyEnabled, autoCheckOn]);
  const callCount = selectedProviders.length + (verifyEnabled ? 3 : 0) + (autoCheckOn ? (flagship ? 2 : 1) : 0);

  /** Fills in every setting from a preset - its own defaults for the rest. */
  function applyPreset(preset: Preset) {
    const presetVariants = { ...DEFAULT_VARIANTS, ...preset.variants };
    setIncludeAstra(true);
    setBaseProviders(preset.providers.filter((provider) => provider === "astra" || isAvailable(provider, presetVariants[provider])));
    setEffort(preset.effort);
    setVerifyEnabled(preset.verify);
    setInterpreterA(preset.readers?.[0] ?? DEFAULT_INTERPRETERS[0]);
    setInterpreterB(preset.readers?.[1] ?? DEFAULT_INTERPRETERS[1]);
    setVerifier(preset.reconciler ?? DEFAULT_VERIFIER);
    setPassEffortPicks(PASS_DEFAULT_EFFORT);
    setVariants(presetVariants);
    setAutoCheckEnabled(preset.autoCheck);
    setAutoJudge(preset.judge ?? DEFAULT_JUDGE);
    setAutoJudgeEffortPick("high");
  }

  /** Smart or Expert: the preset on screen is filled in again with that tier's models. */
  function chooseTier(next: Tier) {
    if (next === tier) return;
    setTier(next);
    const preset = presetOf(mode, next);
    if (preset) applyPreset(preset);
  }

  /**
   * Picks a mode. A preset fills in the settings; Custom starts from the
   * settings on screen - the preset picked last, its models included (the
   * owner, 16 October 2026: until then Custom brought back the student's
   * own earlier Custom settings, so the models changed on the way in) -
   * except the Flagship models, which Custom never offers (customPicks).
   */
  function chooseMode(next: SolveMode) {
    if (next === mode) return;
    const preset = presetOf(next, tier);
    if (preset) applyPreset(preset);
    if (next === "custom") {
      const picks = customPicks({
        providers: selectedProviders,
        readers: [interpreterA, interpreterB],
        reconciler: verifier,
        judge: autoJudge,
      });
      setBaseProviders(picks.providers);
      setInterpreterA(picks.readers[0]);
      setInterpreterB(picks.readers[1]);
      setVerifier(picks.reconciler);
      setAutoJudge(picks.judge);
    }
    setMode(next);
  }

  // A floor above a ceiling leaves no level that suits every solver. Nothing
  // is clamped or disabled then - the run is blocked instead (below), so the
  // two rules cannot fight over the same value.
  const bandIsEmpty = floorIndex > ceilingIndex;

  const isEffortLocked = (key: EffortKey) => {
    if (bandIsEmpty) return false;
    const index = EFFORT_KEYS.indexOf(key);
    return (floorIndex > 0 && index < floorIndex) || index > ceilingIndex;
  };

  // Snap the visible level into the band when the current pick falls outside
  // it. Deselecting the provider that set the bound keeps the level the user
  // last chose rather than moving it back.
  useEffect(() => {
    if (bandIsEmpty) return;
    setEffort((current) => {
      const index = EFFORT_KEYS.indexOf(current);
      if (floorIndex > 0 && index < floorIndex) return EFFORT_KEYS[floorIndex];
      if (index > ceilingIndex) return EFFORT_KEYS[ceilingIndex];
      return current;
    });
  }, [bandIsEmpty, floorIndex, ceilingIndex]);

  // Two readers that are the same model would just agree with themselves.
  const verifyConfigError =
    verifyEnabled && !flagship && choiceKey(interpreterA) === choiceKey(interpreterB)
      ? "Pick two different models to read the question independently."
      : "";

  // Keep a missing tier-specific key visible. Never substitute another model.
  const tierUnavailable =
    mode === "custom"
      ? []
      : PRESETS[mode][tier].providers.filter(
          (key) => (FLAGSHIP_PROVIDERS.has(key) || TIER_ONLY_PROVIDERS.has(key)) && !isAvailable(key),
        );
  const tierTitle = TIERS.find((option) => option.key === tier)?.title ?? tier;

  const solverConfigError = tierUnavailable.length
    ? `${tierUnavailable.map((key) => providerDisplayName(key)).join(" and ")} ${tierUnavailable.length === 1 ? "is" : "are"} not set up on the server yet, so ${tierTitle} cannot run. Pick another tier. · 伺服器尚未設定 ${tierUnavailable.map((key) => providerDisplayName(key)).join("、")}，暫時未能使用。`
    : bandIsEmpty
      ? `${floorLabels} needs at least ${effortFloor} thinking and ${ceilingLabels} cannot go above ${effortCeiling} — pick one or the other.`
      : selectedProviders.length === 0
        ? "Pick at least one AI provider to solve with."
        : "";

  // Every page that will be sent: one per image, the chosen pages of each PDF.
  // A paper longer than the request can carry makes the user choose pages
  // rather than losing the rest without a word.
  const pageSelections = queuedFiles.map((item) => {
    if (!isPdfFile(item.file)) return { item, pages: 1 };
    if (item.pageError) return { item, error: `${item.file.name}: ${item.pageError}` };
    if (item.pageCount === undefined) return { item, pending: true };
    const selection = parsePageSpec(item.pageSpec ?? "", item.pageCount);
    return "error" in selection
      ? { item, error: `${item.file.name}: ${selection.error}` }
      : { item, pages: selection.pages.length, chosen: selection.pages };
  });
  const countingPages = pageSelections.some((entry) => entry.pending);
  const totalPages = pageSelections.reduce((sum, entry) => sum + (entry.pages ?? 0), 0);
  const hasPdf = queuedFiles.some((item) => isPdfFile(item.file));
  const pageConfigError =
    pageSelections.find((entry) => entry.error)?.error ??
    (!countingPages && totalPages > MAX_IMAGES
      ? `That is ${totalPages} pages, and up to ${MAX_IMAGES} can be sent at once. Choose the pages to solve for each PDF below (for example 1-6).`
      : "");

  const canSubmit =
    queuedFiles.length > 0 &&
    selectedProviders.every((provider) => isAvailable(provider)) &&
    !verifyConfigError &&
    !solverConfigError &&
    !pageConfigError &&
    !countingPages &&
    !busy;

  // Each queued PDF has its pages counted once, in the background.
  const countRequested = useRef(new Set<string>());
  useEffect(() => {
    for (const item of queuedFiles) {
      if (!isPdfFile(item.file) || countRequested.current.has(item.id)) continue;
      countRequested.current.add(item.id);
      readPageCount(item.id, item.file);
    }
  }, [queuedFiles]);

  /** Reads a queued PDF's page count (pdf.js loads on demand). */
  function readPageCount(id: string, file: File) {
    import("@/lib/pdf-to-images")
      .then(({ pdfPageCount }) => pdfPageCount(file))
      .then((pageCount) => {
        setQueuedFiles((current) =>
          current.map((item) => (item.id === id ? { ...item, pageCount } : item)),
        );
      })
      .catch(() => {
        setQueuedFiles((current) =>
          current.map((item) =>
            item.id === id
              ? { ...item, pageError: "could not be opened as a PDF (damaged or password-protected?)" }
              : item,
          ),
        );
      });
  }

  function setPageSpec(id: string, pageSpec: string) {
    setQueuedFiles((current) =>
      current.map((item) => (item.id === id ? { ...item, pageSpec } : item)),
    );
  }

  function addFiles(inputFiles: FileList | File[]) {
    const next = Array.from(inputFiles);
    const nextQueued: QueuedFile[] = [];
    let nextError = "";

    setQueuedFiles((current) => {
      const existingKeys = new Set(
        current.map((item) => `${item.file.name}-${item.file.size}-${item.file.lastModified}`),
      );

      for (const file of next) {
        const key = `${file.name}-${file.size}-${file.lastModified}`;
        if (existingKeys.has(key)) continue;
        if (current.length + nextQueued.length >= MAX_FILES) {
          nextError = `You can upload up to ${MAX_FILES} files at a time.`;
          break;
        }
        if (!isAcceptedUpload(file)) {
          nextError = `Unsupported file type: ${file.name}. Use JPEG, PNG, WebP, GIF, or PDF.`;
          continue;
        }
        if (file.size > MAX_FILE_SIZE) {
          nextError = `${file.name} is larger than 25 MB.`;
          continue;
        }

        let previewUrl: string | undefined;
        if (!isPdfFile(file)) {
          try {
            previewUrl = URL.createObjectURL(file);
          } catch {
            // Preview is best-effort; the file can still be submitted.
          }
        }

        nextQueued.push({ id: key, file, previewUrl });
        existingKeys.add(key);
      }

      return [...current, ...nextQueued];
    });

    setFileError(nextError);
  }

  function addLectureFiles(inputFiles: FileList | File[]) {
    const next = Array.from(inputFiles);
    let nextError = "";

    setLectureFiles((current) => {
      const existingKeys = new Set(current.map((item) => item.id));
      const added: QueuedFile[] = [];

      for (const file of next) {
        const key = `${file.name}-${file.size}-${file.lastModified}`;
        if (existingKeys.has(key)) continue;
        if (current.length + added.length >= MAX_LECTURE_FILES) {
          nextError = `You can attach up to ${MAX_LECTURE_FILES} lecture-notes files.`;
          break;
        }
        if (!isAcceptedUpload(file)) {
          nextError = `Unsupported file type: ${file.name}. Use JPEG, PNG, WebP, GIF, or PDF.`;
          continue;
        }
        if (file.size > MAX_FILE_SIZE) {
          nextError = `${file.name} is larger than 25 MB.`;
          continue;
        }
        added.push({ id: key, file });
        existingKeys.add(key);
      }

      return [...current, ...added];
    });

    setFileError(nextError);
  }

  function removeLectureFile(id: string) {
    setLectureFiles((current) => current.filter((item) => item.id !== id));
  }

  function removeFile(id: string) {
    // The same file added again is counted again.
    countRequested.current.delete(id);
    setQueuedFiles((current) => {
      const match = current.find((item) => item.id === id);
      if (match?.previewUrl) URL.revokeObjectURL(match.previewUrl);
      return current.filter((item) => item.id !== id);
    });
  }

  // Keeps picker order, which is also the order the judge sees solutions in.
  function toggleProvider(provider: ProviderKey) {
    setBaseProviders((current) =>
      current.includes(provider)
        ? current.filter((key) => key !== provider)
        : PROVIDER_KEYS.filter((key) => key === provider || current.includes(key)),
    );
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    setAgain(null);
    onSolve({
      uploads: pageSelections.map((entry) => ({ file: entry.item.file, pages: entry.chosen })),
      lectureFiles: lectureFiles.map((item) => item.file),
      providers: selectedProviders,
      notes,
      effort,
      verify: verifyEnabled
        ? {
            interpreterA,
            interpreterB,
            verifier,
            effortA: passEffort("a", interpreterA),
            effortB: flagship ? "high" : passEffort("b", interpreterB),
            verifierEffort: passEffort("v", verifier),
          }
        : null,
      variants: Object.fromEntries(
        selectedProviders.filter((key) => variants[key]).map((key) => [key, variants[key]]),
      ),
      autoCheck: autoCheckOn ? { judge: autoJudge, effort: autoJudgeEffort } : null,
      crossCheckJudge: autoJudge,
      ...(savedReference ? { savedReference } : {}),
      subject: subjectPick,
    });
  }

  const bannerError =
    error || fileError || pageConfigError || verifyConfigError || solverConfigError;

  /** New questions start with the default Astra option for the current preset. */
  function newQuestion() {
    setQueuedFiles([]);
    setNotes("");
    setSubject("auto");
    setIncludeAstra(true);
    setFileError("");
    setSavedReference(null);
    setAgain(null);
    onNewQuestion?.();
  }

  const statusBox = status ? (
    <div className="rounded-cs border border-cs-line bg-cs-surface px-4 py-3 text-sm text-cs-ink-2">{status}</div>
  ) : null;

  if (collapsed) {
    const pages = pageImages.length || queuedFiles.length;
    const names = queuedFiles.map((item) => item.file.name).join(", ");
    return (
      <div id={STEP_IDS.upload} tabIndex={-1} className="scroll-mt-28 space-y-3 outline-none sm:scroll-mt-20 print:hidden">
        <div className="cs-panel flex flex-wrap items-center gap-3 rounded-cs-lg border border-cs-line-soft bg-cs-surface px-4 py-3 shadow-[0_1px_3px_var(--cs-shadow)]">
          {pageImages.length ? (
            // The pages open in a window, to be enlarged (the owner, 17 October 2026).
            <button
              type="button"
              onClick={() => setViewing(true)}
              className="group relative shrink-0 rounded"
              title="Enlarge the question · 放大睇題目"
              aria-label="Enlarge the question"
            >
              {/* The pages alone in the overlap, or the badge would count as one. */}
              <span className="flex items-center -space-x-4">
                {pageImages.slice(0, 3).map((src, index) => (
                  <img
                    key={index}
                    src={src}
                    alt={index === 0 ? "The question's first page" : ""}
                    className="h-12 w-10 rounded border border-cs-line bg-white object-cover object-top shadow-[0_1px_3px_var(--cs-shadow)] transition group-hover:border-cs-accent"
                  />
                ))}
              </span>
              <span className="absolute -bottom-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-cs-accent text-cs-on-accent shadow-[0_1px_3px_var(--cs-shadow)]">
                <ZoomIn className="h-3 w-3" aria-hidden="true" />
              </span>
            </button>
          ) : (
            <span className="flex h-12 w-10 shrink-0 items-center justify-center rounded border border-cs-line bg-cs-muted text-cs-ink-3">
              <FileImage className="h-4 w-4" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-[11rem] flex-1">
            <p className="text-sm font-semibold text-cs-ink">Your question · 你嘅題目</p>
            <p className="truncate text-xs text-cs-ink-3">
              {pages ? `${pages} page${pages === 1 ? "" : "s"}` : "The last run"}
              {names ? ` · ${names}` : ""}
              {notes.trim() ? ` · "${notes.trim()}"` : ""}
            </p>
          </div>
          {/* Wraps on a phone: three buttons do not fit one line there. */}
          <div className="flex max-w-full flex-wrap gap-2">
            {solving ? (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center gap-1 rounded-cs border border-cs-line px-3 py-1.5 text-xs font-semibold text-cs-ink-2 transition hover:border-cs-danger hover:text-cs-danger"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                Stop all
              </button>
            ) : null}
            {!busy && queuedFiles.length ? (
              <button
                type="button"
                onClick={onExpand}
                className="inline-flex items-center gap-1 rounded-cs border border-cs-line px-3 py-1.5 text-xs font-semibold text-cs-ink-2 transition hover:border-cs-accent hover:text-cs-accent"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Edit · 修改
              </button>
            ) : null}
            {pageImages.length ? (
              <button
                type="button"
                onClick={() => setViewing(true)}
                className="inline-flex items-center gap-1 rounded-cs border border-cs-line px-3 py-1.5 text-xs font-semibold text-cs-ink-2 transition hover:border-cs-accent hover:text-cs-accent"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                Enlarge · 放大
              </button>
            ) : null}
            {!busy && onSolveAgain && (queuedFiles.length || pageImages.length) ? (
              // The question on the page, solved again another way (the owner,
              // 17 October 2026) - as from the History, without going there.
              <button
                type="button"
                onClick={() => {
                  if (queuedFiles.length) setAgain({});
                  onSolveAgain(queuedFiles.length > 0);
                }}
                className="cs-primary inline-flex items-center gap-1 rounded-cs bg-cs-accent px-3 py-1.5 text-xs font-semibold text-cs-on-accent transition hover:bg-cs-accent-hover"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Solve again · 再解一次
              </button>
            ) : null}
            {!busy ? (
              <button
                type="button"
                onClick={newQuestion}
                className="inline-flex items-center gap-1 rounded-cs border border-cs-accent px-3 py-1.5 text-xs font-semibold text-cs-accent transition hover:bg-cs-accent hover:text-cs-on-accent"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                New question · 新題目
              </button>
            ) : null}
          </div>
        </div>
        {viewing && pageImages.length ? <PageViewer images={pageImages} onClose={() => setViewing(false)} /> : null}
        {bannerError ? (
          <div className="rounded-cs border border-[#f0c1bc] bg-[rgba(192,57,43,0.08)] px-4 py-3 text-sm text-cs-danger">
            {bannerError}
          </div>
        ) : null}
        {statusBox}
        {footer}
      </div>
    );
  }

  return (
    <form
      id={STEP_IDS.upload}
      tabIndex={-1}
      className="scroll-mt-28 space-y-5 outline-none sm:scroll-mt-20 print:hidden"
      onSubmit={handleSubmit}
    >
      {onCollapse ? (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onCollapse}
            className="inline-flex items-center gap-1 text-xs font-semibold text-cs-ink-3 transition hover:text-cs-accent"
          >
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            Fold the form · 收起
          </button>
        </div>
      ) : null}
      <section>
        <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
          <Upload className="h-4 w-4 text-cs-accent" />
          Upload Assignment Materials
        </p>
        {again && queuedFiles.length ? (
          <p className="mb-3 flex items-start gap-2 rounded-cs border border-cs-accent bg-cs-muted px-3 py-2 text-sm text-cs-ink-2">
            <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-cs-accent" aria-hidden="true" />
            {again.title ? (
              <span>
                From your history: <span className="font-semibold">{again.title}</span>. Pick how to solve it
                again below, then Solve. · 由紀錄載入，喺下面揀解題模式再解一次。
              </span>
            ) : (
              <span>
                Solving this question again: pick how to solve it below, then Solve. The answers above stay
                until you do. · 再解同一條題目：喺下面揀解題模式。
              </span>
            )}
          </p>
        ) : null}

        <label
          className={`cs-panel relative block cursor-pointer overflow-hidden rounded-cs-lg border-2 border-dashed bg-cs-surface px-6 py-12 text-center shadow-[0_1px_3px_var(--cs-shadow)] transition ${
            isDragging
              ? "border-cs-accent shadow-[0_0_0_4px_var(--cs-ring)]"
              : "border-cs-line hover:border-cs-accent hover:shadow-[0_0_0_4px_var(--cs-ring)]"
          }`}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={(event) => {
            event.preventDefault();
            setIsDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setIsDragging(false);
            if (event.dataTransfer.files.length > 0) {
              addFiles(event.dataTransfer.files);
            }
          }}
        >
          <div className="relative">
            <div className="mb-3 text-cs-accent">
              <FileImage className="mx-auto h-10 w-10" />
            </div>
            <p className="text-lg font-semibold text-cs-ink">
              Drag and drop your files here
            </p>
            <p className="mt-1 text-sm text-cs-ink-3">
              or <span className="font-semibold text-cs-accent">browse</span> — JPEG, PNG, WebP, GIF, and PDF accepted
            </p>
          </div>
          <input
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,image/jpeg,image/png,image/webp,image/gif,application/pdf"
            multiple
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label="Choose assignment images or PDFs"
            onChange={(event) => {
              if (event.target.files?.length) addFiles(event.target.files);
              event.target.value = "";
            }}
          />
        </label>

        {queuedFiles.length > 0 ? (
          <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
            {queuedFiles.map((item) => (
              <div
                key={item.id}
                className="relative overflow-hidden rounded-cs border border-cs-line-soft bg-cs-surface shadow-[0_1px_3px_var(--cs-shadow)] transition hover:-translate-y-0.5 hover:shadow-[0_4px_16px_var(--cs-shadow)]"
              >
                <button
                  type="button"
                  onClick={() => removeFile(item.id)}
                  className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white"
                  aria-label={`Remove ${item.file.name}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.file.name}
                    className="h-[120px] w-full object-cover"
                  />
                ) : (
                  <div className="flex h-[120px] w-full flex-col items-center justify-center bg-cs-sunken text-cs-danger">
                    <FileText className="mb-1 h-9 w-9" />
                    <span className="text-[0.7rem] font-semibold uppercase tracking-[0.2em]">
                      {isPdfFile(item.file) ? "PDF" : "IMAGE"}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-cs-ink-2">
                      {item.file.name}
                    </div>
                  </div>
                  <div className="shrink-0 text-[0.7rem] text-cs-ink-3">
                    {formatSize(item.file.size)}
                  </div>
                </div>
                {isPdfFile(item.file) ? (
                  <div className="border-t border-cs-line-soft px-3 py-2">
                    {item.pageError ? (
                      <p className="text-[0.7rem] text-cs-danger">
                        Could not be opened as a PDF.
                      </p>
                    ) : item.pageCount === undefined ? (
                      <p className="flex items-center gap-1.5 text-[0.7rem] text-cs-ink-3">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        Counting pages...
                      </p>
                    ) : (
                      <label className="block text-[0.7rem] text-cs-ink-3">
                        {item.pageCount} page{item.pageCount === 1 ? "" : "s"} · pages to send
                        <input
                          type="text"
                          inputMode="numeric"
                          value={item.pageSpec ?? ""}
                          onChange={(event) => setPageSpec(item.id, event.target.value)}
                          placeholder={item.pageCount === 1 ? "1" : `all, or e.g. 1-${Math.min(item.pageCount, 4)}`}
                          aria-label={`Pages of ${item.file.name} to send`}
                          className="mt-1 w-full rounded-cs border border-cs-line bg-cs-surface px-2 py-1 text-xs text-cs-ink outline-none transition focus:border-cs-accent"
                        />
                      </label>
                    )}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {hasPdf && !countingPages ? (
          <p
            className={`mt-2 text-xs ${
              totalPages > MAX_IMAGES
                ? "font-semibold text-cs-danger"
                : "text-cs-ink-3"
            }`}
          >
            Pages to send: {totalPages} of at most {MAX_IMAGES}.
          </p>
        ) : null}
      </section>

      <section>
        <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
          <GraduationCap className="h-4 w-4 text-cs-accent" />
          Subject
          <span className="font-sans text-sm font-normal text-cs-ink-3">科目</span>
        </p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Subject">
          {SUBJECT_CHOICES.filter((choice) => !direct || choice !== "auto").map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={subjectPick === choice}
              onClick={() => setSubject(choice)}
              className={`rounded-cs border-2 px-3 py-1.5 text-sm transition ${
                subjectPick === choice
                  ? "border-cs-accent bg-cs-muted font-semibold text-cs-accent"
                  : "border-cs-line bg-cs-surface text-cs-ink-2 hover:border-cs-accent hover:text-cs-accent"
              }`}
            >
              {choice === "auto" ? (
                <>
                  自動 <span className="text-xs font-normal">Auto</span>
                </>
              ) : (
                <>
                  {SUBJECT_LABELS[choice].chinese}{" "}
                  <span className="text-xs font-normal">{SUBJECT_LABELS[choice].title}</span>
                </>
              )}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-cs-ink-3">
          {direct && subjectPick === "other"
            ? "Quick uses one Astra call. Pick a subject above to use its course guide. Other uses no guide. · 快速模式只用一次，選科才會套用課程指引。"
            : flagship && subjectPick === "auto"
            ? "Astra picks the subject while reconciling the readings. · Astra 核對題目時同時分科。"
            : subject === "auto"
            ? "DeepSeek looks at the question first and picks its subject, so the solutions follow that course's lecture methods. · DeepSeek 先睇題目分科目，答案就跟返嗰科嘅課堂方法。"
            : subject === "other"
              ? "No course guide: the question is solved the usual way. · 唔用課程指引。"
              : `The solutions follow the ${SUBJECT_LABELS[subject].title} course's lecture methods, where its guide covers them. · 跟返${SUBJECT_LABELS[subject].chinese}嘅課堂方法。`}
        </p>
      </section>

      <section>
        <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
          <PenSquare className="h-4 w-4 text-cs-accent" />
          Additional Instructions
          <span className="font-sans text-sm font-normal text-cs-ink-3">(optional)</span>
        </p>
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          rows={4}
          placeholder='e.g. "Focus on shear force diagrams" or "Show all unit conversions"'
          className="min-h-24 w-full resize-y rounded-cs border border-cs-line bg-cs-surface px-4 py-3 text-base text-cs-ink shadow-none outline-none transition focus:border-cs-accent focus:ring-4 focus:ring-cs-ring"
        />
      </section>

      <section>
        <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
          <BookOpen className="h-4 w-4 text-cs-accent" />
          Lecture Notes
          <span className="font-sans text-sm font-normal text-cs-ink-3">(optional)</span>
        </p>
        <p className="mb-3 text-sm text-cs-ink-3">
          Attach notes or worked examples and the solutions will follow the methods, notation,
          and sign conventions taught there. Reference only — nothing in them is solved.
        </p>
        <label className="relative block cursor-pointer rounded-cs border-2 border-dashed border-cs-line bg-cs-surface px-4 py-5 text-center text-sm text-cs-ink-3 transition hover:border-cs-accent">
          Add lecture notes — <span className="font-semibold text-cs-accent">browse</span>
          <input
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,image/jpeg,image/png,image/webp,image/gif,application/pdf"
            multiple
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label="Choose lecture-notes files"
            onChange={(event) => {
              if (event.target.files?.length) addLectureFiles(event.target.files);
              event.target.value = "";
            }}
          />
        </label>

        {lectureFiles.length > 0 ? (
          <ul className="mt-3 space-y-2">
            {lectureFiles.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-cs border border-cs-line-soft bg-cs-surface px-3 py-2 text-sm"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-cs-accent" />
                  <span className="truncate text-cs-ink-2">{item.file.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="text-[0.7rem] text-cs-ink-3">
                    {formatSize(item.file.size)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeLectureFile(item.id)}
                    aria-label={`Remove ${item.file.name}`}
                    className="text-cs-ink-3 transition hover:text-cs-danger"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {savedReference ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-cs border border-cs-line-soft bg-cs-surface px-3 py-2 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-cs-accent" />
              <span className="text-cs-ink-2">
                Lecture notes from the saved question
                {savedReference.referenceImages.length
                  ? ` · ${savedReference.referenceImages.length} page${savedReference.referenceImages.length === 1 ? "" : "s"}`
                  : ""}
                {savedReference.referenceText ? " · text" : ""} · 原本嘅溫習筆記
              </span>
            </span>
            <button
              type="button"
              onClick={() => setSavedReference(null)}
              aria-label="Remove the saved lecture notes"
              className="shrink-0 text-cs-ink-3 transition hover:text-cs-danger"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </section>

      <section id={SOLVE_MODE_ID} tabIndex={-1} className="scroll-mt-28 outline-none sm:scroll-mt-20">
        <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
          <SlidersHorizontal className="h-4 w-4 text-cs-accent" />
          How should it solve?
          <span className="font-sans text-sm font-normal text-cs-ink-3">解題模式</span>
        </p>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="How should it solve?">
          {MODES.map((option) => (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={mode === option.key}
              onClick={() => chooseMode(option.key)}
              className={`rounded-cs border-2 px-2 py-2.5 text-center transition ${
                mode === option.key
                  ? "border-cs-accent bg-cs-accent text-cs-on-accent shadow-[0_2px_10px_var(--cs-ring)]"
                  : "border-cs-line bg-cs-surface text-cs-ink-2 hover:border-cs-accent hover:text-cs-accent"
              }`}
            >
              <span className="block text-sm font-semibold">{option.chinese}</span>
              <span className="block text-xs">{option.title}</span>
            </button>
          ))}
        </div>
        {mode !== "custom" ? (
          // Which models the preset runs (16 October 2026): four since
          // Flagship (11 November 2026), two by two on a phone.
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Which models?">
            {TIERS.map((option) => (
              <button
                key={option.key}
                type="button"
                role="radio"
                aria-checked={tier === option.key}
                onClick={() => chooseTier(option.key)}
                className={`rounded-cs border-2 px-2 py-1.5 text-center text-sm transition ${
                  tier === option.key
                    ? "border-cs-accent bg-cs-muted font-semibold text-cs-accent"
                    : "border-cs-line bg-cs-surface text-cs-ink-2 hover:border-cs-accent hover:text-cs-accent"
                }`}
              >
                {option.chinese} <span className="text-xs font-normal">{option.title}</span>
              </button>
            ))}
          </div>
        ) : null}
        <p className="mt-2 text-xs text-cs-ink-3">{flagship
          ? direct ? "One solve. Ask for an independent check afterwards if needed."
            : "Two readings and a reconciliation, then confirm before the solution and blind calculation run in parallel."
          : MODES.find((option) => option.key === mode)?.blurb}</p>
        {mode !== "custom" ? (
          <p className="mt-1 text-xs text-cs-ink-3">
            {TIERS.find((option) => option.key === tier)?.blurb}
            {tier === "expert" ? (
              // The credit badges' fixed orange (CLAUDE.md).
              <span className="mt-1 flex items-start gap-1 font-semibold text-[#b35c1e]">
                <Flame className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Uses more credit and takes longer: Gemini 4 Argon, Kimi K3 and Grok 4.7 have small monthly
                allowances; the cross-check uses Claude Opus. · 用多啲額度、慢啲。
              </span>
            ) : null}
            {flagship ? (
              <span className="mt-1 flex items-start gap-1 font-semibold text-[#b35c1e]">
                <Flame className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Uses OpenAI prepaid credit. · 按 token 收費，使用 OpenAI 預付額度。
              </span>
            ) : null}
          </p>
        ) : null}
        {astraOption.offered ? (
          <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-cs border border-cs-line-soft bg-cs-surface px-4 py-3 text-sm">
            <input
              type="checkbox"
              checked={astraOption.checked}
              disabled={!astraOption.available}
              onChange={(event) => setIncludeAstra(event.target.checked)}
              aria-labelledby="astra-solver-label"
              aria-describedby="astra-solver-cost"
              className="mt-0.5 h-4 w-4 shrink-0 accent-cs-accent"
            />
            <span>
              <span id="astra-solver-label" className="flex flex-wrap gap-x-2 font-semibold text-cs-ink">
                <span>Include flagship model as a solver</span>
                <span>加入旗艦模型解題</span>
              </span>
              <span id="astra-solver-cost" className="mt-1 block text-xs text-cs-ink-2">
                {astraOption.available
                  ? "GPT-6.3 Astra · +1 OpenAI call · 按 token 收費"
                  : "GPT-6.3 Astra is unavailable for this run. · 這次未能加入 GPT-6.3 Astra。"}
              </span>
            </span>
          </label>
        ) : null}
        {mode !== "custom" ? (
          // What the preset will run, stage by stage with the models' logos,
          // and the way into the details.
          <div className="mt-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 rounded-cs border border-cs-line-soft bg-cs-surface px-4 py-3">
            <PresetFlow
              readers={verifyEnabled ? [interpreterA, interpreterB] : null}
              reconciler={verifier}
              solvers={selectedProviders.map((key) => ({ provider: key, variant: variants[key] }))}
              effortLabel={EFFORT_OPTIONS.find((option) => option.key === effort)?.label ?? effort}
              judge={autoCheckOn ? autoJudge : null}
              tapJudge={autoJudge}
            />
            <button
              type="button"
              onClick={() => chooseMode("custom")}
              className="text-sm font-semibold text-cs-accent underline-offset-2 hover:underline"
            >
              Customise · 自訂設定
            </button>
          </div>
        ) : null}
        <p className="mt-2 text-xs text-cs-ink-3">
          {astraOption.offered ? "Read, Solve & Check · " : "This run makes "}{callCount} model call{callCount === 1 ? "" : "s"} · 呢次會用 {callCount} 個 model call
          {autoCheckOn ? "" : flagship ? " · optional check +2 · 額外核對再加 2 個" : " · cross-check +1 if you tap it · 核對答案再加 1 個"}
          {astraOption.offered && (
            <span className="mt-1 block">Auto subject detection and answer comparison are counted separately. · 自動分科及答案比較另計。</span>
          )}
        </p>
      </section>

      {mode === "custom" ? (
        <>
          <section>
            <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
              <Calculator className="h-4 w-4 text-cs-accent" />
              AI Providers
              <span className="font-sans text-sm font-normal text-cs-ink-3">
                (pick one or more - they solve together)
              </span>
            </p>
            {/* Three by three - nine solvers - on every screen, at the owner's request. */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {[
                ...SOLVER_OPTIONS,
                // A China preset's own solver (Qwen), shown while it is picked.
                // Never a Flagship model: Custom does not offer them (customPicks).
                ...PROVIDER_OPTIONS.filter(
                  (option) =>
                    !SOLVER_KEYS.includes(option.key) &&
                    !FLAGSHIP_PROVIDERS.has(option.key) &&
                    isSolverKey(option.key) &&
                    selectedProviders.includes(option.key),
                ),
              ].map((provider) => {
                const variant = variants[provider.key];
                const status = modelStatus(providerStatus?.[provider.key], variant);
                const available = isAvailable(provider.key);
                const checked = selectedProviders.includes(provider.key) && available;
                const higherCredit = usesMoreCredit(provider.key, variant);
                const lowerCredit = LOWER_CREDIT_PROVIDERS.has(provider.key);
                const china = CHINA_PROVIDERS.has(provider.key);
                const hasBadge = higherCredit || lowerCredit || china;
                const models = PROVIDER_VARIANTS[provider.key];
                // Brand, account, model - nothing else. Effort floors are shown
                // under Thinking Effort, and a model chain announces itself in the
                // status line when it actually switches.
                const note = status
                  ? status.configured
                    ? `${CHANNEL_LABELS[status.channel]} · ${status.model}`
                    : `${CHANNEL_LABELS[status.channel]} key not configured`
                  : "checking...";
                return (
                  <label
                    key={provider.key}
                    className={`flex min-w-0 flex-col gap-2 rounded-cs border-2 bg-cs-surface p-2.5 transition sm:p-3.5 ${
                      available ? "cursor-pointer" : "cursor-not-allowed opacity-55"
                    } ${
                      checked
                        ? "border-cs-accent shadow-[0_0_0_4px_var(--cs-ring)]"
                        : "border-cs-line hover:border-cs-accent"
                    }`}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-cs border border-cs-line-soft bg-white sm:h-10 sm:w-10">
                        <ProviderLogo provider={provider.key} className="h-5 w-5 sm:h-6 sm:w-6" />
                      </span>
                      <input
                        type="checkbox"
                        name="providers"
                        value={provider.key}
                        checked={checked}
                        disabled={!available}
                        onChange={() => toggleProvider(provider.key)}
                        className="mt-0.5 h-4 w-4 accent-cs-accent disabled:cursor-not-allowed"
                      />
                    </span>
                    <span className="text-sm font-semibold text-cs-ink">{provider.label}</span>
                    {models ? (
                      // Buttons inside the card's <label> do not toggle its checkbox.
                      // Chips that wrap: Gemini's three models do not fit one
                      // row of a phone's three-column grid.
                      <span className="flex flex-wrap gap-1 text-[0.7rem] font-semibold">
                        {models.map((model) => (
                          <button
                            key={model.key}
                            type="button"
                            aria-pressed={variant === model.key}
                            title={`${provider.label} ${model.label}`}
                            disabled={!isAvailable(provider.key, model.key)}
                            onClick={(event) => {
                              event.preventDefault();
                              setVariants((current) => ({ ...current, [provider.key]: model.key }));
                            }}
                            className={`whitespace-nowrap rounded-full border px-2 py-0.5 transition disabled:cursor-not-allowed disabled:opacity-50 ${
                              variant === model.key
                                ? "border-cs-accent bg-cs-accent text-cs-on-accent"
                                : "border-cs-line bg-cs-surface text-cs-ink-2 hover:text-cs-accent"
                            }`}
                          >
                            {model.shortLabel}
                          </button>
                        ))}
                      </span>
                    ) : null}
                    {hasBadge ? (
                      <span className="flex flex-wrap gap-1">
                        {higherCredit ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-full border border-[#ecd3b8] bg-[#fdf3e7] px-2 py-0.5 text-[0.65rem] font-medium leading-none text-[#b35c1e]"
                            title={`${providerDisplayName(provider.key, variant)} draws more credit per solve than the other providers.`}
                          >
                            <Flame className="h-3 w-3" aria-hidden="true" />
                            More credit
                          </span>
                        ) : null}
                        {lowerCredit ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-full border border-[#c9dcc4] bg-[#eef6ea] px-2 py-0.5 text-[0.65rem] font-medium leading-none text-[#3f7a3a]"
                            title={`${provider.label} draws less credit per solve than the other providers.`}
                          >
                            <Feather className="h-3 w-3" aria-hidden="true" />
                            Less credit
                          </span>
                        ) : null}
                        {china ? (
                          <span
                            className="inline-flex items-center gap-1 rounded-full border border-[#d9c2c2] bg-[#f7eeee] px-2 py-0.5 text-[0.65rem] font-medium leading-none text-[#8a4040]"
                            title={`${provider.label} is developed and served in mainland China.`}
                          >
                            <Flag className="h-3 w-3" aria-hidden="true" />
                            China model
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="mt-auto block break-words text-xs text-cs-ink-3">{note}</span>
                  </label>
                );
              })}
            </div>
            {noneConfigured ? (
              <p className="mt-3 text-sm text-cs-danger">
                No provider keys are configured on the server. Add at least one key
                (OPENCODE_API_KEY, POE_API_KEY, or GOOGLE_API_KEY) and restart.
              </p>
            ) : null}
          </section>

          <section>
            <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
              <Brain className="h-4 w-4 text-cs-accent" />
              Thinking Effort
              <span className="font-sans text-sm font-normal text-cs-ink-3">(guides solution depth)</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {EFFORT_OPTIONS.map((option) => {
                const locked = isEffortLocked(option.key);
                return (
                  <button
                    key={option.key}
                    type="button"
                    disabled={locked}
                    title={
                      !locked
                        ? undefined
                        : EFFORT_KEYS.indexOf(option.key) > ceilingIndex
                          ? `${ceilingLabels} cannot finish above ${effortCeiling} thinking on this route.`
                          : `${floorLabels} runs at ${effortFloor} thinking or above on this route.`
                    }
                    onClick={() => setEffort(option.key)}
                    className={`rounded-full border-2 px-4 py-2 text-sm font-semibold transition ${
                      effort === option.key
                        ? "border-cs-accent bg-cs-accent text-cs-on-accent shadow-[0_2px_10px_var(--cs-ring)]"
                        : locked
                          ? "cursor-not-allowed border-cs-line bg-cs-surface text-cs-ink-2 opacity-45"
                          : "border-cs-line bg-cs-surface text-cs-ink-2 hover:border-cs-accent hover:text-cs-accent"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {selectedProviders.filter(independent).map((key) => (
              <p key={key} className="mt-3 text-xs text-cs-accent">
                {providerDisplayName(key, variants[key])} always uses {modelStatus(providerStatus?.[key], variants[key])?.forcedEffort} thinking.
                The level above applies to the other solvers.
              </p>
            ))}
            {effortFloor && !bandIsEmpty ? (
              <p className="mt-3 text-xs text-cs-accent">
                {floorLabels} runs at <strong>{effortFloor} or above</strong> on this route, so
                lower levels are disabled for every solver in this run.
              </p>
            ) : null}
            {effortCeiling && effortCeiling !== "max" && !bandIsEmpty ? (
              <p className="mt-3 text-xs text-cs-accent">
                {ceilingLabels} cannot finish above <strong>{effortCeiling}</strong> on this route
                — it thinks past the time limit — so higher levels are disabled.
              </p>
            ) : null}
            <p className="mt-3 text-xs text-cs-ink-3">
              Each model has its own reasoning scale, so the level is mapped per provider.
              Levels a model does not offer fall back to its own default (Gemini Pro, for
              example, cannot switch thinking off).
            </p>
          </section>


          <section>
            <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
              <Eye className="h-4 w-4 text-cs-accent" />
              Question Interpretation
              <span className="font-sans text-sm font-normal text-cs-ink-3">(optional)</span>
            </p>

            <label className="flex cursor-pointer items-start gap-3 rounded-cs border-2 border-cs-line bg-cs-surface p-4 transition hover:border-cs-accent">
              <input
                type="checkbox"
                checked={verifyEnabled}
                onChange={(event) => setVerifyEnabled(event.target.checked)}
                className="mt-1 h-4 w-4 accent-cs-accent"
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-cs-ink">
                  Check the diagram reading before solving
                </span>
                <span className="mt-1 block text-xs text-cs-ink-3">
                  Two models read the question independently, a third reconciles them, and you get to
                  correct the result before any solving starts. Catches misread diagrams — at the cost
                  of three extra model calls and a wait before the solutions begin.
                </span>
              </span>
            </label>

            {verifyEnabled ? (
              // One column per model: which model, and under it how hard it
              // thinks.
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                {passRoles.map((role) => {
                  const band = effortBand(role.value);
                  const effort = passEffort(role.key, role.value);
                  return (
                    <div key={role.key} className="min-w-0 space-y-2">
                      <label className="block text-xs text-cs-ink-3">
                        {role.label}
                        <select
                          value={choiceKey(role.value)}
                          onChange={(event) => {
                            const picked = parseChoice(event.target.value);
                            if (picked) role.set(picked);
                          }}
                          className={PASS_SELECT_CLASS}
                        >
                          {choicesWith(customChoice(role.value), (choice) => isAvailable(choice.provider, choice.variant), "interpret").map((choice) => (
                            <option key={choiceKey(choice)} value={choiceKey(choice)}>
                              {providerDisplayName(choice.provider, choice.variant)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block text-xs text-cs-ink-3">
                        Thinking
                        <select
                          value={effort}
                          aria-label={`${role.label}'s thinking`}
                          onChange={(event) =>
                            setPassEffortPicks((current) => ({
                              ...current,
                              [role.key]: event.target.value as EffortKey,
                            }))
                          }
                          className={PASS_SELECT_CLASS}
                        >
                          {EFFORT_OPTIONS.map((option) => (
                            <option key={option.key} value={option.key} disabled={!band.inBand(option.key)}>
                              {option.label}
                              {option.key === PASS_DEFAULT_EFFORT[role.key] ? " (default)" : ""}
                              {band.inBand(option.key) ? "" : " - not offered"}
                            </option>
                          ))}
                        </select>
                        {effort === "max" ? (
                          <span className="mt-1 block text-[0.7rem] text-[#a85a12]">
                            {role.key === "v"
                              ? "Max can take 4-6 minutes before you can review the reading."
                              : "Max is slower, and the reconciler waits for both readers."}
                          </span>
                        ) : null}
                      </label>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>

          <section>
            <p className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-cs-ink">
              <Scale className="h-4 w-4 text-cs-accent" />
              Answer Cross-check
              <span className="font-sans text-sm font-normal text-cs-ink-3">(optional)</span>
            </p>
            <label className="flex cursor-pointer items-start gap-3 rounded-cs border-2 border-cs-line bg-cs-surface p-4 transition hover:border-cs-accent">
              <input
                type="checkbox"
                checked={autoCheckEnabled}
                onChange={(event) => setAutoCheckEnabled(event.target.checked)}
                className="mt-1 h-4 w-4 accent-cs-accent"
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-cs-ink">
                  Cross-check the answers when the solvers finish
                </span>
                <span className="mt-1 block text-xs text-cs-ink-3">
                  A judge re-derives the numbers from the question and says which solutions are
                  right. One extra model call, after the slowest solver. Needs two or more solvers -
                  you can always run it, or run it again, from the solutions instead.
                </span>
              </span>
            </label>
            {autoCheckEnabled ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="block text-xs text-cs-ink-3">
                  Judge
                  <select
                    value={choiceKey(autoJudge)}
                    onChange={(event) => {
                      const picked = parseChoice(event.target.value);
                      if (picked) setAutoJudge(picked);
                    }}
                    className={PASS_SELECT_CLASS}
                  >
                    {choicesWith(customChoice(autoJudge), (choice) => isAvailable(choice.provider, choice.variant), "judge").map((choice) => (
                      <option key={choiceKey(choice)} value={choiceKey(choice)}>
                        {providerDisplayName(choice.provider, choice.variant)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs text-cs-ink-3">
                  Judge&apos;s thinking
                  <select
                    value={autoJudgeEffort}
                    onChange={(event) => setAutoJudgeEffortPick(event.target.value as EffortKey)}
                    className={PASS_SELECT_CLASS}
                  >
                    {EFFORT_OPTIONS.map((option) => (
                      <option
                        key={option.key}
                        value={option.key}
                        disabled={!effortBand(autoJudge).inBand(option.key)}
                      >
                        {option.label}
                        {option.key === "high" ? " (default)" : ""}
                        {effortBand(autoJudge).inBand(option.key) ? "" : " - not offered"}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedProviders.length < 2 ? (
                  <p className="text-xs text-[#a85a12] sm:col-span-2">
                    Tick two or more solvers above - with one there is nothing to compare.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>
        </>
      ) : null}

      {bannerError ? (
        <div className="rounded-cs border border-[#f0c1bc] bg-[rgba(192,57,43,0.08)] px-4 py-3 text-sm text-cs-danger">
          {bannerError}
        </div>
      ) : null}

      {statusBox}

      <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
        <button
          type="submit"
          disabled={!canSubmit}
          className="cs-primary inline-flex min-h-12 items-center justify-center gap-2 rounded-cs bg-cs-accent px-8 py-3 text-base font-semibold text-cs-on-accent shadow-[0_3px_14px_var(--cs-ring)] transition hover:-translate-y-0.5 hover:bg-cs-accent-hover disabled:cursor-not-allowed disabled:opacity-50 sm:px-12"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : verifyEnabled ? (
            <Eye className="h-4 w-4" />
          ) : (
            <Calculator className="h-4 w-4" />
          )}
          {/* With the interpretation pass on, this reads the question first -
              nothing is solved until the reading is confirmed. */}
          {busy ? busyLabel : verifyEnabled ? "Interpret Questions" : "Solve Problems"}
        </button>
        {solving ? (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-cs border-2 border-cs-line bg-cs-surface px-6 py-3 text-base font-semibold text-cs-ink-2 transition hover:border-cs-danger hover:text-cs-danger"
          >
            <X className="h-4 w-4" />
            Stop all
          </button>
        ) : null}
      </div>
      {footer}
    </form>
  );
}
