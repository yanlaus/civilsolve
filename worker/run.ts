// Task orchestration: one provider, one SSE response.
//
// Dialect-specific concerns (endpoints, request shape, stream parsing) live in
// worker/channels.ts. This module only owns the parts that are the same for
// every channel and every task: immediate SSE headers, heartbeats, the safety
// timeout, the retry/downgrade policy, and translation into the app-level SSE
// protocol. /api/solve, /api/interpret and /api/judge all run through it.

import { EFFORT_KEYS, type EffortKey } from "../shared/prompt";
import type { ProviderKey } from "../shared/providers";
import type { SubjectKey } from "../shared/subjects";
import { formatDuration, taskTimeoutMs } from "../shared/stream-protocol";
import {
  buildRequest,
  extractCompleted,
  extractDelta,
  extractFinalText,
  extractPayloadError,
  hitOutputCap,
  isReasoningOnlyFrame,
  isTerminalFrame,
  isThinkingExhausted,
  resolveRoute,
  streamTerminator,
  supportsEffort,
  wantsUpstreamStream,
  type Capabilities,
  type RouteOverride,
  type Dialect,
  type Route,
  type Task,
  type WorkerEnv,
} from "./channels";

export type { WorkerEnv };

/**
 * How long one task may run before it is abandoned, unless the route sets
 * its own `timeoutMs`. Covers every attempt, so a retry cannot extend it.
 *
 * 280 s came in with the original import and carried no recorded reason;
 * 300 s is the Workers paid CPU ceiling, so it reads as "just under five
 * minutes". That reasoning does not actually apply: Cloudflare enforces no
 * wall-clock limit on an HTTP request while the client stays connected, and
 * time spent waiting on `fetch()` is not billed as CPU at all (a 77 s solve
 * costs ~3 s of CPU). What the number really encodes is how long a user
 * should wait before being told nothing is coming.
 */
const SAFETY_TIMEOUT_MS = 280_000;
/** Alarm handlers have a 15-minute wall limit; leave time to finish and store the result. */
export const ALARM_TASK_TIMEOUT_MS = 14 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_TRANSIENT_RETRIES = 1;
const RETRY_DELAY_MS = 3_000;
/**
 * Retries after the model thought itself out of tokens. One only: the wasted
 * attempt runs to its full thinking budget (~120 s measured), and a second
 * would risk the safety timeout below.
 */
const MAX_EFFORT_STEPDOWNS = 1;
/** Unrecognised 400s that we speculatively treat as a rejected parameter. */
const MAX_BLIND_DOWNGRADES = 1;

// Client deltas are coalesced. The browser only counts characters for a
// progress indicator, so one write per token buys nothing and each write
// costs a JSON.stringify, an encode, and a trip through the TransformStream.
// On a thinking model that is thousands of writes per solve - the single
// largest CPU cost in the Worker, and the free plan kills the isolate for it.
const DELTA_FLUSH_CHARS = 2048;
const DELTA_FLUSH_MS = 400;

const encoder = new TextEncoder();

export function encodeEvent(event: TaskEvent) {
  const { type, ...payload } = event;
  return encoder.encode(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
}

export function encodeHeartbeat() {
  return encoder.encode(`: heartbeat\n\n`);
}

/** Headers for every SSE response the Worker or a TaskJob returns. */
export const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Clamps the requested level into the route's [minEffort, maxEffort] band. */
function clampEffort(requested: EffortKey, route: Route): EffortKey {
  let index = EFFORT_KEYS.indexOf(requested);
  if (route.minEffort) index = Math.max(index, EFFORT_KEYS.indexOf(route.minEffort));
  if (route.maxEffort) index = Math.min(index, EFFORT_KEYS.indexOf(route.maxEffort));
  return EFFORT_KEYS[index];
}

/**
 * Next lower level the route has a real value for, or null at the bottom.
 * Deliberately ignores `minEffort`: the floor picks where a solve *starts*,
 * and this is the recovery path for when that level cannot finish.
 */
function stepDownEffort(route: Route, current: EffortKey): EffortKey | null {
  for (let index = EFFORT_KEYS.indexOf(current) - 1; index >= 0; index -= 1) {
    if (supportsEffort(route, EFFORT_KEYS[index])) return EFFORT_KEYS[index];
  }
  return null;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

type UpstreamError = Error & {
  status?: number;
  body?: string;
  retryable?: boolean;
  /**
   * The model spent its whole token budget thinking and wrote no answer. Not
   * retryable as-is - the same request would do the same thing - but worth one
   * attempt at a lower thinking level.
   */
  lowerEffort?: boolean;
  /**
   * The stream ended early - dropped, or the output cap hit - after SOME
   * answer text arrived. Whether that text is a usable truncated answer or a
   * useless fragment is the task's call, so it travels with the error and
   * runTask asks `finalize` before deciding between delivering and retrying.
   */
  partialText?: string;
  /** What the upstream said inside a stream that stopped partway, if anything. */
  upstreamDetail?: string;
  /** The upstream does not serve this model in the country the request comes from (isRegionRefusal). */
  regionRefused?: boolean;
};

function isRetryableStatus(status: number) {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** The upstream's own error text, or "" when the body carries none. */
function explicitErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const error = parsed?.error;
    const message =
      (error && typeof error === "object" ? (error as { message?: unknown }).message : error) ??
      parsed?.message;
    return typeof message === "string" ? message.trim() : "";
  } catch {
    // Not JSON - the raw body is the message, if there is one.
    return body.trim().slice(0, 500);
  }
}

/**
 * The human-readable part of an error body, when there is one. Gateways
 * answer `{"error":{"message":"Insufficient balance. Manage your billing
 * here: …"}}`; the user needs that sentence, not the JSON around it. The raw
 * body stays on the error for paramRejection, which pattern-matches it.
 */
function errorBodyMessage(body: string): string {
  return explicitErrorMessage(body) || body.trim().slice(0, 500) || "(empty response body)";
}

/**
 * Words an upstream uses when the *account* is the problem - a plan that
 * ended, a balance at zero, a revoked key - rather than the request. MiniMax
 * tags its own errors with a code: 1004 authentication, 1008 insufficient
 * balance, 2049 invalid key. Google answers a deleted key with HTTP 400 "API
 * key not valid" (API_KEY_INVALID), and a project out of credit with 403
 * (billing) or 429 RESOURCE_EXHAUSTED naming its quota.
 */
const ACCOUNT_WORDS =
  /insufficient[_ ]?balance|balance (is )?(not enough|insufficient)|quota|credit|billing|payment required|subscription|plan (has )?(expired|ended)|expired|authori[sz](ed|ation)_error|login fail|invalid api key|api key not valid|api_key_invalid|\((1004|1008|2049)\)/i;

/**
 * The upstream turned the account away. A different channel is a different
 * account, so another channel can still serve the same task.
 */
function isAccountRefusal(error: UpstreamError) {
  if (error.status === 401 || error.status === 402 || error.status === 403) return true;
  return ACCOUNT_WORDS.test(error.body || error.message);
}

/**
 * A 400/422 whose body carries no error message at all. Measured on OpenCode
 * Go's DeepSeek (22 September 2026): the body is {"model":"deepseek-v4.1-flash"}
 * and it is the strict JSON schema being refused without saying so - the
 * same request with `json_object` or no response_format was 20/20 fine,
 * while strict failed 1/10 one hour and 9/10 the next as the gateway's
 * backend mix shifted (another backend refuses it *with* a message naming
 * the schema). So paramRejection reads it as a schema rejection and steps
 * down the ladder; only once there is no schema left to drop is it retried
 * as transient.
 */
function isSilentRejection(status: number, body: string) {
  return (status === 400 || status === 422) && !explicitErrorMessage(body);
}

// OpenAI's own API (the Flagship tier's GPT-6.3 Astra) answers 403 "Country,
// region, or territory not supported", code unsupported_country_region_territory.
const REGION_WORDS =
  /not (available|supported|offered) in your (country|region|location)|(country|region|location|territory) (is )?not supported|unsupported[ _](country|region|location)/i;

/**
 * The upstream will not serve this model where the request comes from.
 * OpenCode Go answers Muse Spark's contributor tier - which Meta offers in
 * some countries only - with 403 "This model is not available in your
 * country." to a student in Hong Kong (9 October 2026), even with the
 * North America placement hint. Report the upstream's region refusal
 * without inferring the student's location from a background invocation.
 */
function isRegionRefusal(status: number, body: string) {
  return (status === 403 || status === 451) && REGION_WORDS.test(body);
}

function upstreamError(label: string, status: number, body: string): UpstreamError {
  const detail = errorBodyMessage(body);
  const regionRefused = isRegionRefusal(status, body);
  const error = new Error(
    regionRefused
      ? `${label} rejected this request because of a country restriction ` +
          `(HTTP ${status}: ${detail}). Use another model for this; the others are not affected. ` +
          `· 上游因地區限制拒絕咗呢次請求，請改用其他 model；其他 model 唔受影響。`
      : `${label} failed with HTTP ${status}: ${detail}`,
  ) as UpstreamError;
  error.status = status;
  error.body = body;
  error.retryable = isRetryableStatus(status) || isSilentRejection(status, body);
  if (regionRefused) error.regionRefused = true;
  return error;
}

function toError(value: unknown): UpstreamError {
  return (value instanceof Error ? value : new Error(String(value))) as UpstreamError;
}

/**
 * A missing `retryable` flag means the failure never reached a response
 * (socket reset, DNS, abort) - those are worth one more try.
 */
function isRetryable(error: UpstreamError) {
  return error.retryable !== false;
}

/**
 * OpenCode Go passing on a failed call to the model's own server as HTTP 400
 * `{"error":{"type":"server_error","message":"Upstream request failed:
 * Invalid request parameters..."}}`. Kimi K3 answered so twice in a row on
 * one session, then took the same request on fresh sessions seven times in
 * eight (15 October 2026) - a backend's failure, not a parameter it refuses,
 * though "invalid" and "parameters" read as one to paramRejection, which
 * dropped the thinking level for nothing.
 */
function isRelayedUpstreamFailure(error: UpstreamError) {
  return (
    error.status === 400 &&
    /upstream request failed/i.test(error.body ?? "") &&
    /"type"\s*:\s*"server_error"/.test(error.body ?? "")
  );
}

type DropTarget = "reasoning" | "schema" | "unknown";

const REASONING_WORDS =
  /reasoning|reasoning_effort|\beffort\b|thinking|thinking_budget|thinkingbudget|thinkingconfig/i;
const SCHEMA_WORDS =
  /response_format|json_schema|jsonschema|responseschema|response schema|structured output|additionalproperties|responsemimetype/i;
const PARAM_WORDS = /param|参数|參數|field|unsupported|unrecognized|unknown|invalid/i;

/**
 * Decides whether an upstream rejection is about an optional request feature
 * we can drop. Vendors do not publish which bots accept reasoning parameters
 * or strict schemas, so the request degrades itself instead of guessing.
 */
function paramRejection(error: UpstreamError): DropTarget | null {
  if (error.status !== 400 && error.status !== 422) return null;
  // Says nothing, but every observed case was the strict schema (see
  // isSilentRejection). If the schema is already gone, canDrop fails and
  // the error falls through to the transient retry it is marked for.
  if (isSilentRejection(error.status, error.body ?? "")) return "schema";
  const body = error.body || error.message;
  // Checked before the reasoning words: a gateway that refuses forced tools
  // while thinking is on names both, and dropping the tool is the fix.
  if (/tool_choice|tool choice/i.test(body)) return "schema";
  if (REASONING_WORDS.test(body)) return "reasoning";
  if (SCHEMA_WORDS.test(body)) return "schema";
  if (PARAM_WORDS.test(body)) return "unknown";
  return null;
}

// ---------------------------------------------------------------------------
// Capability downgrades
// ---------------------------------------------------------------------------

// Reasoning and schema degrade independently: a bot that refuses strict JSON
// schemas may still accept a thinking-effort parameter, so dropping one must
// never quietly drop the other.
//   reasoning: on -> off
//   schema:    strict -> loose (plain JSON mode) -> none
const MAX_DOWNGRADES = 3;

// A task that does not answer in JSON (the boards: Task.startSchema) starts
// with no schema at all, whatever rung the route itself starts on.
function startingCapabilities(route: Route, effort: EffortKey, task: Task): Capabilities {
  return { reasoning: supportsEffort(route, effort), schema: task.startSchema ?? route.startSchema };
}

function canDrop(caps: Capabilities, drop: DropTarget) {
  if (drop === "reasoning") return caps.reasoning;
  if (drop === "schema") return caps.schema !== "none";
  return caps.reasoning || caps.schema !== "none";
}

function applyDrop(caps: Capabilities, drop: DropTarget): Capabilities {
  const relaxSchema = (): Capabilities["schema"] =>
    caps.schema === "strict" ? "loose" : "none";

  if (drop === "reasoning") return { ...caps, reasoning: false };
  if (drop === "schema") return { ...caps, schema: relaxSchema() };
  // Unrecognised parameter error: shed the more exotic parameter first.
  if (caps.reasoning) return { ...caps, reasoning: false };
  return { ...caps, schema: relaxSchema() };
}

function describeDrop(caps: Capabilities, drop: DropTarget) {
  if (drop === "reasoning" || (drop === "unknown" && caps.reasoning)) {
    return "the thinking-effort setting";
  }
  if (caps.schema === "strict") return "the strict JSON schema";
  return "JSON response formatting";
}

// ---------------------------------------------------------------------------
// Solve
// ---------------------------------------------------------------------------

export type RunTaskParams = {
  provider: ProviderKey;
  env: WorkerEnv;
  effort: EffortKey;
  /** Optional per-request route override (interpretation pins Poe top-tier). */
  routeOverride?: RouteOverride;
  task: Task;
  /**
   * Turns the raw model text into the payload of the `done` event, e.g.
   * `{ solution }` or `{ interpretation }`. Throws on unusable output.
   *
   * `lastAttempt` is true when no retry remains, so a task may accept a
   * cut-off response then (delivering the working with a note) that it
   * would rather see retried while it still can be.
   */
  finalize: (rawText: string, context: { lastAttempt: boolean }) => Record<string, unknown>;
  /**
   * Cancels the task from outside. A TaskJob outlives the page that started
   * it, so the page's Stop button reaches it through DELETE /api/jobs/:id
   * rather than by disconnecting - otherwise Stop would leave the model call
   * running on the user's quota.
   */
  signal?: AbortSignal;
  /** Server-owned deadline, including time waiting for alarm dispatch. */
  deadlineAt?: number;
  /**
   * The question's course subject (shared/subjects.ts), when the request
   * named one: its method guide goes first in the task's instructions
   * (applyCourseGuide in worker/course-guides.ts, before the task runs).
   */
  subject?: SubjectKey;
  /** A status line sent before the model is asked - the course guide followed. */
  notice?: string;
};

export type TaskEvent = { type: string } & Record<string, unknown>;

/** What a task came to, for the usage log (worker/usage.ts). */
export type TaskOutcome = {
  outcome: "done" | "error" | "timeout" | "cancelled";
  /** Upstream requests made: every attempt, retry and fallback. */
  modelCalls: number;
  /** The model, channel and thinking level of the last attempt - the one that answered. */
  model: string;
  channel: string;
  effort: EffortKey;
  error?: string;
};

/**
 * How long this task may run: the route's floor (SAFETY_TIMEOUT_MS unless the
 * route sets `timeoutMs`) scaled by the upload, since a whole exam paper is a
 * dozen questions in one request, not one long question (see taskTimeoutMs).
 * A TaskJob reads it too, to tell the page when the task will give up.
 */
export function taskTimeoutFor({ provider, env, routeOverride, task }: RunTaskParams) {
  const route = resolveRoute(provider, env, routeOverride);
  const timeout = taskTimeoutMs(
    Math.max(route.timeoutMs ?? SAFETY_TIMEOUT_MS, task.timeoutMs ?? 0),
    task.images.length,
    task.referenceImages?.length ?? 0,
  );
  return route.startInAlarm ? Math.min(timeout, ALARM_TASK_TIMEOUT_MS) : timeout;
}

/**
 * Where a task's events go. The inline path hands runTask the client's own
 * response stream (streamSink): when that client goes away `event` rejects
 * and the task stops, as it always has. A TaskJob (Durable Object) hands it
 * a sink that never rejects, so the task outlives the client that asked.
 */
export type TaskSink = {
  event(event: TaskEvent): Promise<void>;
  heartbeat(): void;
  close(): Promise<void>;
};

/** A sink writing straight to one client's SSE response. */
export function streamSink(writer: WritableStreamDefaultWriter<Uint8Array>): TaskSink {
  let open = true;
  return {
    event: (event) => writer.write(encodeEvent(event)),
    heartbeat: () => {
      if (!open) return;
      writer.write(encodeHeartbeat()).catch(() => {
        open = false;
      });
    },
    close: async () => {
      try {
        await writer.close();
      } catch {
        // already closed/errored
      }
    },
  };
}

/**
 * Runs one provider task, sending app-level events to `sink`, and closes
 * the sink when finished (success or error). Resolves to what it came to,
 * for the usage log; it never rejects.
 */
export async function runTask(
  sink: TaskSink,
  params: RunTaskParams,
): Promise<TaskOutcome> {
  const { provider, env, effort: requestedEffort, routeOverride, task, finalize, signal } = params;
  const write = (event: TaskEvent) => sink.event(event);

  const heartbeat = setInterval(() => sink.heartbeat(), HEARTBEAT_INTERVAL_MS);

  // Not const: a model chain ("a,b") swaps `model` in on a retryable failure.
  let route = resolveRoute(provider, env, routeOverride);
  // A route may pin its reasoning level (a deliberately "always max" model)
  // or set a floor under the user's choice. Not const: a model that spends its
  // whole budget thinking gets retried one level down (see MAX_EFFORT_STEPDOWNS).
  let effort = route.forceEffort ?? clampEffort(requestedEffort, route);
  let modelCalls = 0;
  let outcome: TaskOutcome["outcome"] = "error";
  let failure: string | undefined;
  const summary = (): TaskOutcome => ({
    outcome,
    modelCalls,
    model: route.model,
    channel: route.channel,
    effort,
    ...(failure ? { error: failure } : {}),
  });

  const timeoutMs = taskTimeoutFor(params);
  const remainingMs = params.deadlineAt === undefined
    ? timeoutMs
    : Math.max(0, Math.min(timeoutMs, params.deadlineAt - Date.now()));
  const abort = new AbortController();
  const onCancel = () => abort.abort(new Error("Cancelled."));
  if (signal?.aborted) onCancel();
  else signal?.addEventListener("abort", onCancel, { once: true });
  // Marks the error event, so the page can tell "ran out of time, returned
  // nothing" apart from a failure.
  let timedOut = false;
  const onTimeout = () => {
    timedOut = true;
    abort.abort(
      new Error(`${route.label} timed out after ${formatDuration(timeoutMs)} and returned nothing.`),
    );
  };
  const safetyTimer = setTimeout(onTimeout, remainingMs);

  try {
    if (remainingMs === 0 && !abort.signal.aborted) onTimeout();
    abort.signal.throwIfAborted();
    if (route.problem) {
      failure = route.problem;
      await write({ type: "error", message: route.problem });
      return summary();
    }

    if (params.notice) await write({ type: "status", message: params.notice });
    await write({ type: "status", message: `Asking ${route.label}...` });

    let streamUpstream = wantsUpstreamStream(route, env);
    const channelChain = route.fallbackChannels;
    const stepsPerRoute = 1 + MAX_DOWNGRADES + MAX_TRANSIENT_RETRIES + MAX_EFFORT_STEPDOWNS;
    const maxSteps =
      stepsPerRoute +
      // Each fallback model gets its own attempt plus its own transient retry.
      route.fallbackModels.length * (1 + MAX_TRANSIENT_RETRIES) +
      // Each fallback channel is a fresh route with its own ladder.
      channelChain.length * stepsPerRoute;

    let caps = startingCapabilities(route, effort, task);
    let transientRetries = 0;
    let effortStepDowns = 0;
    let blindDowngrades = 0;
    let modelFallbacks = 0;
    let channelFallbacks = 0;
    let lastError: UpstreamError | null = null;
    let rawText = "";

    /**
     * Switches to the next model in the chain, if any, and says so. Used
     * wherever the same request would otherwise be retried as-is: a model
     * that did not answer is more likely fixed by a different model than by
     * asking it again. The fallback starts with a fresh transient budget.
     */
    const switchModel = async (why: string): Promise<boolean> => {
      const next = route.fallbackModels[modelFallbacks];
      if (!next) return false;
      modelFallbacks += 1;
      const previous = route.model;
      route = { ...route, model: next };
      transientRetries = 0;
      // Says what went wrong, not just that something did: "did not answer"
      // for a model that had written 9,352 characters before its stream
      // stopped read as nonsense to the owner (26 September 2026).
      await write({
        type: "status",
        message: `${route.label}: ${previous} ${why}. Trying ${next}...`,
      });
      // Same pause as a transient retry. Measured on Google: after 3.8-flash
      // closed the socket on a 190 KB request, an immediate 3.5-flash call to
      // the same host failed too while the same call from a cold client
      // succeeded - the host needs a moment, whichever model comes next.
      await sleep(RETRY_DELAY_MS);
      return true;
    };
    /**
     * Moves the provider to the next channel in its chain, if any, and says
     * why. A channel is a different account and endpoint - the owner's
     * second Vertex project for example - so everything
     * negotiated against the old one starts over: capabilities, effort band,
     * model chain, retry budgets. The safety timeout does not; it bounds the
     * whole task. A pinned model (Gemini's Pro pick, the interpretation pass)
     * stays pinned: a pinned route's only fallbacks are backup channels,
     * which name the same models alike (BACKUP_CHANNELS in channels.ts).
     */
    const switchChannel = async (why: string): Promise<boolean> => {
      const next = channelChain[channelFallbacks];
      if (!next) return false;
      channelFallbacks += 1;
      const previous = route.label;
      route = resolveRoute(provider, env, { channel: next, model: routeOverride?.model });
      effort = route.forceEffort ?? clampEffort(requestedEffort, route);
      caps = startingCapabilities(route, effort, task);
      streamUpstream = wantsUpstreamStream(route, env);
      transientRetries = 0;
      blindDowngrades = 0;
      modelFallbacks = 0;
      await write({ type: "status", message: `${previous} ${why}. Trying ${route.label}...` });
      return true;
    };

    // Set when a cut-off response was accepted by `finalize` inside the loop,
    // so it is not parsed a second time under stricter terms at the end.
    let donePayload: Record<string, unknown> | null = null;

    for (let step = 0; step < maxSteps; step += 1) {
      abort.signal.throwIfAborted();
      const request = buildRequest(route, caps, task, effort, streamUpstream);
      modelCalls += 1;
      // Set only when a flush actually reached the client: until then a
      // failed attempt can still be retried without the user seeing a restart.
      let deltaEmitted = false;
      let pending = "";
      let lastFlush = Date.now();

      const flushDeltas = async () => {
        if (!pending) return;
        const text = pending;
        pending = "";
        lastFlush = Date.now();
        deltaEmitted = true;
        await write({ type: "delta", text });
      };

      try {
        rawText = streamUpstream
          ? await fetchStreamed(route.dialect, route.label, request, abort.signal, async (delta) => {
              pending += delta;
              if (pending.length >= DELTA_FLUSH_CHARS || Date.now() - lastFlush >= DELTA_FLUSH_MS) {
                await flushDeltas();
              }
            })
          : await fetchNonStreamed(route.dialect, route.label, request, abort.signal);
        await flushDeltas();
        lastError = null;
        if (!rawText.trim()) break; // reported as empty below

        // A completed response the task cannot use - not JSON, or JSON with
        // the substance missing - is a reason to try the next model in the
        // chain, if there is one, rather than an error. With no chain left
        // the parser is told so and delivers what it can.
        const canSwitch = modelFallbacks < route.fallbackModels.length;
        try {
          donePayload = finalize(rawText, { lastAttempt: !canSwitch });
          break;
        } catch (error) {
          if (canSwitch && (await switchModel("returned an answer that could not be used"))) continue;
          // Asked again, the same model usually answers properly: these are
          // one-off degenerations, not a steady refusal - MiMo's blank
          // template of PLACEHOLDER_* fields, Kimi's empty object (both
          // 25 September 2026). One retry, from the transient budget; the
          // safety timeout still bounds the whole task.
          const unusable = toError(error);
          if (route.channel !== "openai" && transientRetries < MAX_TRANSIENT_RETRIES) {
            transientRetries += 1;
            await write({ type: "status", message: `${unusable.message} Retrying...` });
            continue;
          }
          unusable.retryable = false;
          throw unusable;
        }
      } catch (error) {
        pending = "";
        lastError = toError(error);

        // A prepaid OpenAI stage gets one upstream request. Only an explicit
        // user retry may spend another call, even for a dropped stream.
        if (abort.signal.aborted || route.channel === "openai") break;

        // A stream that ended early with some answer text. If the task can
        // make a solution of the prefix, that is the answer - a truncated one,
        // marked as such by the parser. If it cannot, the fragment was worth
        // nothing, and the user has already paid the wait: this is the one
        // deliberate exception to "never retry after a delta reached the
        // client". A drop retries as-is; hitting the output cap retries a
        // level down, since less thinking is what leaves room for the answer.
        if (lastError.partialText !== undefined) {
          const hitOutputCap = Boolean(lastError.lowerEffort);
          const upstreamDetail = lastError.upstreamDetail;
          const lowered = hitOutputCap ? stepDownEffort(route, effort) : null;
          const canStepDown = Boolean(lowered) && effortStepDowns < MAX_EFFORT_STEPDOWNS;
          const canRetry =
            modelFallbacks < route.fallbackModels.length ||
            transientRetries < MAX_TRANSIENT_RETRIES;
          try {
            donePayload = finalize(lastError.partialText, {
              lastAttempt: !canStepDown && !canRetry,
            });
            lastError = null;
            break;
          } catch {
            // A fragment, or a cut-off answer while a retry is still worth it.
          }
          if (canStepDown && lowered) {
            effortStepDowns += 1;
            effort = lowered;
            caps = { ...caps, reasoning: supportsEffort(route, lowered) };
            await write({
              type: "status",
              message: `${route.label} ran out of room before finishing the answer. Retrying at ${lowered} thinking...`,
            });
            continue;
          }
          const why = hitOutputCap
            ? "ran out of room before finishing the answer"
            : `stopped partway through the answer${upstreamDetail ? ` (${upstreamDetail.slice(0, 140)})` : ""}`;
          if (await switchModel(why)) continue;
          if (canRetry) {
            transientRetries += 1;
            await write({
              type: "status",
              message: `${route.label} was cut off partway through the answer. Retrying...`,
            });
            await sleep(RETRY_DELAY_MS);
            continue;
          }
          break;
        }

        // Never retry once partial output reached the client (the case above
        // excepted).
        if (deltaEmitted) break;

        // Vertex can allow an account to use the fallback but deny access
        // to a frontier model. Keep ordinary billing/auth errors on the
        // account-switch path and never infer eligibility from a generic 403.
        if (lastError.status === 403 && route.dialect === "gemini" &&
            /requires an eligible paid billing account in a supported region/i.test(lastError.body ?? "") &&
            (await switchModel("is unavailable for this account or location (HTTP 403)"))) continue;

        // The account behind this channel was turned away - a plan that ended,
        // a revoked key. Nothing about the request will fix that; another
        // channel in the chain might. With no chain left this falls through
        // to the usual handling, so a provider without one behaves exactly as
        // before (a 429 that mentions "quota" still gets its transient retry).
        if (isAccountRefusal(lastError) && channelFallbacks < channelChain.length) {
          // A refusal inside an HTTP 200 body has no status or body of its
          // own; its text is the error message, after the route label.
          const detail = (
            explicitErrorMessage(lastError.body ?? "") ||
            lastError.message.replace(`${route.label}: `, "")
          ).slice(0, 140);
          const code = lastError.status ? `HTTP ${lastError.status}: ` : "";
          // Another channel is another upstream, which may serve the model
          // where this one does not.
          const why = lastError.regionRefused
            ? `rejected the request because of a country restriction (${code}${detail})`
            : `refused the account (${code}${detail}) - its plan or credit may have run out`;
          if (await switchChannel(why)) continue;
        }

        // A gateway relaying a failed upstream call as a 400 is retried as it
        // is, once, before it is read as a rejected parameter - on a new
        // session: OpenCode Go keeps a session on one backend, and the two
        // 400s in a row came on one session.
        if (isRelayedUpstreamFailure(lastError) && transientRetries < MAX_TRANSIENT_RETRIES) {
          transientRetries += 1;
          task.session = crypto.randomUUID();
          await write({
            type: "status",
            message: `${route.label} hit a temporary issue. Retrying...`,
          });
          await sleep(RETRY_DELAY_MS);
          continue;
        }

        const drop = paramRejection(lastError);
        if (
          drop &&
          canDrop(caps, drop) &&
          !(drop === "unknown" && blindDowngrades >= MAX_BLIND_DOWNGRADES)
        ) {
          if (drop === "unknown") blindDowngrades += 1;
          const dropped = describeDrop(caps, drop);
          caps = applyDrop(caps, drop);
          await write({
            type: "status",
            message: `${route.label} rejected ${dropped}. Retrying without it...`,
          });
          continue;
        }

        // The model spent everything it had on thinking. Repeating the request
        // unchanged would repeat that, so shed a thinking level instead. This
        // deliberately goes below the route's floor: the floor chooses where a
        // solve starts, not what it must fail at.
        if (lastError.lowerEffort && effortStepDowns < MAX_EFFORT_STEPDOWNS) {
          const lowered = stepDownEffort(route, effort);
          if (lowered) {
            effortStepDowns += 1;
            effort = lowered;
            // Only the reasoning flag is recomputed; a schema downgrade already
            // negotiated in an earlier step stays negotiated.
            caps = { ...caps, reasoning: supportsEffort(route, lowered) };
            await write({
              type: "status",
              message: `${route.label} used its whole budget thinking without answering. Retrying at ${lowered} thinking...`,
            });
            continue;
          }
        }

        // A model this account or location does not serve (404) goes down the
        // model chain at once, for example when the endpoint is regional.
        if (lastError.status === 404 && (await switchModel("is not served on this account or location (HTTP 404)"))) continue;
        if (!isRetryable(lastError)) break;
        const failure = lastError.status ? `HTTP ${lastError.status}` : "no response";
        if (await switchModel(`did not answer (${failure})`)) continue;
        if (transientRetries >= MAX_TRANSIENT_RETRIES) {
          // This channel has had its retry. The next one in the chain gets a
          // fresh attempt before the solve is given up on.
          if (await switchChannel("is not answering")) continue;
          break;
        }
        transientRetries += 1;
        await write({
          type: "status",
          message: `${route.label} hit a temporary issue. Retrying...`,
        });
        await sleep(RETRY_DELAY_MS);
      }
    }

    if (lastError) throw lastError;
    if (!donePayload) {
      throw new Error(`${route.label} returned an empty response.`);
    }

    // The model that actually answered: after a switch down a model chain
    // it is not the one the user picked (Gemini Flash is 3.8, then 3.5).
    abort.signal.throwIfAborted();
    outcome = "done";
    await write({ type: "done", ...donePayload, model: route.model });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected provider error.";
    // A done event that could not be written (the inline client went away)
    // still had its answer made.
    if (outcome !== "done") {
      outcome = timedOut ? "timeout" : signal?.aborted ? "cancelled" : "error";
      failure = message;
    }
    try {
      await write({ type: "error", message, ...(timedOut ? { timedOut: true } : {}) });
    } catch {
      // client already disconnected
    }
  } finally {
    clearTimeout(safetyTimer);
    clearInterval(heartbeat);
    signal?.removeEventListener("abort", onCancel);
    await sink.close();
  }
  return summary();
}

// ---------------------------------------------------------------------------
// Upstream fetch
// ---------------------------------------------------------------------------

async function fetchNonStreamed(
  dialect: Dialect,
  label: string,
  request: { url: string; headers: Record<string, string>; body: string },
  signal: AbortSignal,
) {
  const response = await fetch(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    signal,
  });

  if (!response.ok) {
    throw upstreamError(label, response.status, await response.text());
  }

  const payload = (await response.json()) as Record<string, unknown>;

  // Some upstreams report failures inside an HTTP 200 body.
  const payloadError = extractPayloadError(dialect, payload);
  if (payloadError) {
    const error = new Error(`${label}: ${payloadError}`) as UpstreamError;
    error.retryable = false;
    error.lowerEffort = isThinkingExhausted(dialect, payload);
    throw error;
  }

  return extractFinalText(dialect, payload);
}

async function fetchStreamed(
  dialect: Dialect,
  label: string,
  request: { url: string; headers: Record<string, string>; body: string },
  signal: AbortSignal,
  onDelta: (delta: string) => Promise<void>,
) {
  const response = await fetch(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
    signal,
  });

  if (!response.ok) {
    throw upstreamError(label, response.status, await response.text());
  }
  if (!response.body) {
    const error = new Error(`${label} returned no response body.`) as UpstreamError;
    error.retryable = true;
    throw error;
  }

  // A stream request does not guarantee a stream back: a gateway may answer
  // an invalid request with HTTP 200 and a plain JSON error body, or simply
  // ignore `stream: true`. Without this branch the SSE reader finds no
  // `data:` lines and the real reason is replaced by a useless "returned an
  // empty response".
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("event-stream")) {
    const text = await response.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Not JSON either - fall through and report the raw body.
    }

    if (payload) {
      const problem = extractPayloadError(dialect, payload);
      if (problem) {
        const error = new Error(`${label}: ${problem}`) as UpstreamError;
        // An error reported inside a 200 body is still a rejected request, so
        // label it 400: that is what lets the downgrade ladder see it and shed
        // whichever optional parameter the upstream refused.
        error.status = 400;
        error.body = text;
        error.retryable = false;
        throw error;
      }
      return extractFinalText(dialect, payload);
    }

    const error = new Error(
      `${label} returned a non-stream response: ${text.slice(0, 300)}`,
    ) as UpstreamError;
    error.retryable = false;
    throw error;
  }

  const terminator = streamTerminator(dialect);
  let accumulated = "";
  let completedText = "";
  let upstreamMessage = "";
  let exhaustedThinking = false;
  let sawTerminal = false;
  let sawCap = false;

  for await (const data of readSseData(response.body)) {
    if (terminator && data === terminator) {
      sawTerminal = true;
      break;
    }
    if (isReasoningOnlyFrame(dialect, data)) continue;

    let event: Record<string, unknown>;
    try {
      event = JSON.parse(data) as Record<string, unknown>;
    } catch {
      continue;
    }

    // Noted before the frame is otherwise handled: a terminal may also carry
    // the completed payload or an error, and those paths `continue`.
    if (isTerminalFrame(dialect, event)) sawTerminal = true;
    if (hitOutputCap(dialect, event)) sawCap = true;

    const delta = extractDelta(dialect, event);
    if (delta) {
      accumulated += delta;
      await onDelta(delta);
      continue;
    }

    const completed = extractCompleted(dialect, event);
    if (completed) {
      completedText = extractFinalText(dialect, completed);
      continue;
    }

    const problem = extractPayloadError(dialect, event);
    if (problem) {
      upstreamMessage = problem;
      if (isThinkingExhausted(dialect, event)) exhaustedThinking = true;
    }
  }

  if (!accumulated && !completedText) {
    if (upstreamMessage) {
      const error = new Error(`${label}: ${upstreamMessage}`) as UpstreamError;
      error.retryable = false;
      error.lowerEffort = exhaustedThinking;
      throw error;
    }
    // Nothing arrived and the upstream never said it was finished: the
    // connection dropped mid-stream (measured on OpenCode Go: cut off
    // mid-word after two minutes of reasoning). That is transient, so it
    // takes the ordinary retry at the same effort - not the effort step-down,
    // since nothing says the effort was the problem.
    if (!sawTerminal) {
      const error = new Error(
        `${label}: the connection dropped while the model was still thinking.`,
      ) as UpstreamError;
      error.retryable = true;
      throw error;
    }
  }

  // Answer text arrived, but the upstream either never said it finished or
  // said it ran out of output tokens. Either way what we hold is a prefix of
  // the answer, and only the task's parser can tell a usable truncated
  // solution from a fragment cut off in the first field (measured on Grok:
  // 676 characters, then nothing). Hand it up rather than deliver it blind.
  if (!completedText && accumulated && (!sawTerminal || sawCap)) {
    const error = new Error(
      sawCap
        ? `${label}: the model ran out of output tokens partway through the answer.`
        : `${label}: the connection dropped partway through the answer.`,
    ) as UpstreamError;
    error.retryable = !sawCap;
    error.lowerEffort = sawCap;
    error.partialText = accumulated;
    // A stream can carry its own error before it stops (a quota, say); the
    // text reached the user, so the reason should too.
    if (upstreamMessage) error.upstreamDetail = upstreamMessage;
    throw error;
  }

  return completedText || accumulated;
}

/**
 * Async iterator over the `data:` payloads of an upstream SSE byte stream.
 * Frames are assembled per event, so an upstream that splits one JSON payload
 * across several `data:` lines (allowed by the SSE spec) is handled instead of
 * being silently dropped.
 */
async function* readSseData(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  const flush = () => {
    if (!dataLines.length) return null;
    const payload = dataLines.join("\n");
    dataLines = [];
    return payload;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // One split per network chunk, keeping the unterminated tail. Cheaper
      // than an indexOf/slice pair per line, which re-flattens the buffer.
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

        if (line === "") {
          const payload = flush();
          if (payload !== null) yield payload;
        } else if (line.startsWith("data:")) {
          dataLines.push(line.charCodeAt(5) === 32 ? line.slice(6) : line.slice(5));
        }
        // Other fields (event:, id:, retry:) and `:` comments are ignored.
      }
    }

    const tail = buffer.replace(/\r$/, "");
    if (tail.startsWith("data:")) {
      dataLines.push(tail.slice(5).replace(/^ /, ""));
    }
    const payload = flush();
    if (payload !== null) yield payload;
  } finally {
    reader.releaseLock();
  }
}
