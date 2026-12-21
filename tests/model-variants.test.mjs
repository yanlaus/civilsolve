import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const out = resolve(".wrangler/tests/model-variants.mjs");
await mkdir(resolve(".wrangler/tests"), { recursive: true });
await build({
  stdin: { contents: 'export * from "./shared/providers"; export * from "./worker/channels"; export * from "./worker/tasks"; export * from "./src/lib/presets"; export * from "./src/lib/effort-band"; export * from "./worker/run"; export * from "./src/lib/run-store"; export * from "./src/lib/model-choices"; export * from "./src/lib/flagship"; export * from "./src/lib/sse";', resolveDir: process.cwd() },
  outfile: out, bundle: true, platform: "node", format: "esm",
});
const app = await import(pathToFileURL(out));
const env = { OPENCODE_API_KEY: "fake-go-key", POE_API_KEY: "fake-poe-key", GOOGLE_API_KEY: "fake-google-key" };
const image = "data:image/png;base64,aW1hZ2U=";
const body = { images: [image], solution: "The support balances the load.", question: "Explain the reaction.", solutions: ["A", "B"], answers: ["A", "B"] };
const route = (variant, config = env) => app.resolveRoute("claude", config, app.variantOverride("claude", variant, config));

test("Muse replaces standalone Haiku in both presets and remains an alarm solver", () => {
  assert.deepEqual(app.DEFAULT_SOLVERS, ["muse", "gemini", "claude"]);
  for (const mode of ["quick", "careful"]) assert.deepEqual(app.PRESETS[mode].smart.providers, [...app.DEFAULT_SOLVERS, "sol"]);
  assert.equal(app.DEFAULT_MODE, "quick");
  // Nine cards; the Flagship tier's two are not among them (14 November 2026).
  assert.equal(app.SOLVER_KEYS.length, 9);
  assert.ok(app.SOLVER_KEYS.includes("muse"));
  assert.ok(!app.SOLVER_KEYS.includes("haiku"));
  assert.equal(app.SOLUTION_ORDER[0], "muse");
  const task = app.buildTask("solve", "muse", body, env);
  assert.ok(task.params);
  assert.equal(app.resolveRoute(task.params.provider, env, task.params.routeOverride).startInAlarm, true);
});

test("Smart and Expert solve at Sol xHigh and only Smart judges at Sol Max", () => {
  for (const mode of ["quick", "careful"]) {
    for (const tier of ["smart", "expert"]) {
      const preset = app.PRESETS[mode][tier];
      const base = tier === "smart" ? app.DEFAULT_SOLVERS : ["kimi", "gemini", "grok"];
      assert.deepEqual(preset.providers, [...base, "sol"]);
      assert.equal(preset.effort, "high");
      assert.equal(app.isFlagship(preset.providers), false);
      assert.equal(preset.autoCheck, mode === "careful");
      const roles = [
        ...(preset.readers ?? app.DEFAULT_INTERPRETERS),
        preset.reconciler ?? app.DEFAULT_VERIFIER,
        app.DEFAULT_ALIGNER, app.DEFAULT_CLASSIFIER,
      ];
      assert.ok(roles.every(choice => !["sol", "astra"].includes(choice.provider)));
      assert.equal(preset.variants.sol, "xhigh");
      assert.equal(app.choiceKey(preset.judge), tier === "smart" ? "sol:max" : "claude:opus");
      const judges = app.choicesWith(preset.judge, () => true, "judge").map(app.choiceKey);
      assert.equal(judges.includes("sol:max"), tier === "smart");
      assert.ok(!judges.includes("sol:xhigh"));
      assert.ok(judges.includes("chatgpt"));
    }
    for (const tier of ["china", "flagship"]) assert.ok(!app.PRESETS[mode][tier].providers.includes("sol"));
  }
});

test("Sol pins its OpenAI effort by role and rejects other tasks and swapped variants", () => {
  const config = { OPENAI_API_KEY: "fake-key", SOL_CHANNEL: "poe", OPENAI_SOL_MODEL: "wrong" };
  const status = app.routeStatus("sol", config);
  assert.equal(status.channel, "openai");
  assert.equal(status.model, "gpt-6.2-sol");
  assert.equal(status.forcedEffort, "high");
  assert.equal(app.providerDisplayName("sol"), "GPT-6.2 Sol xHigh");
  assert.equal(app.recordedProviderName("sol", undefined, status.model), "GPT-6.2 Sol Max");
  for (const [kind, variant, level, wrong] of [["solve", "xhigh", "high", "max"], ["judge", "max", "max", "xhigh"]]) {
    const choice = app.parseChoice("sol:" + variant);
    assert.deepEqual(choice, { provider: "sol", variant });
    assert.equal(app.recordedProviderName("sol", variant, status.model), "GPT-6.2 Sol " + (kind === "solve" ? "xHigh" : "Max"));
    assert.equal(app.effortBand(app.modelStatus(status, variant)).clamp("none"), level);
    assert.equal(app.effortBand(app.modelStatus(status, variant)).clamp("max"), level);
    for (const payload of [body, { ...body, variant }]) {
      const { params } = app.buildTask(kind, "sol", payload, config);
      const route = app.resolveRoute("sol", config, params.routeOverride);
      assert.equal(route.forceEffort, level);
      assert.equal(route.effort.values[level], variant);
      assert.equal(route.model, "gpt-6.2-sol");
      assert.equal(route.channel, "openai");
      assert.equal(route.startInAlarm, true);
    }
    assert.equal(app.buildTask(kind, "sol", { ...body, variant: wrong }, config).status, 400);
  }
  assert.equal(app.buildTask("judge", "sol", { ...body, independent: true }, config).status, 400);
  assert.equal(app.buildTask("judge", "sol", { ...body, solutions: ["A"] }, config).status, 400);
  assert.equal(app.routeStatus("sol", env).configured, false);
  assert.equal(app.resolveRoute("sol", config).startInAlarm, true);
  assert.deepEqual(app.resolveRoute("sol", config).fallbackModels, []);
  assert.ok(!app.SOLVER_KEYS.includes("sol"));
  for (const kind of app.TASK_KINDS) {
    const allowed = kind === "solve" || kind === "judge";
    assert.equal(app.servesPurpose("sol", kind), allowed);
    if (!allowed) {
      const result = app.buildTask(kind, "sol", body, config);
      assert.equal(result.status, 400);
      assert.match(result.error, /only for solving and cross-checking/);
      assert.ok(!app.choicesWith({provider:"sol"}, () => true, kind).some(choice => choice.provider === "sol"));
    }
  }
  assert.equal(app.buildTask("solve", "sol", { ...body, role: "examiner" }, config).status, 400);
});

test("Muse uses Ember for image solves and preserves the names of older runs", () => {
  assert.equal(app.routeStatus("muse", env).model, "muse-ember-1.1");
  assert.equal(app.providerDisplayName("muse"), "Muse Ember 1.1");
  assert.equal(app.recordedProviderName("muse", undefined, "muse-ember-1.1"), "Muse Ember 1.1");
  assert.equal(app.recordedProviderName("muse", undefined, "muse-spark-1.3-contributor"), "Muse Spark");
  assert.equal(app.recordedProviderName("muse"), "Muse");
  const { params } = app.buildTask("solve", "muse", { ...body, effort: "high" }, env);
  const route = app.resolveRoute("muse", env, params.routeOverride);
  assert.equal(route.dialect, "responses");
  const req = app.buildRequest(route, { reasoning: true, schema: "strict" }, params.task, params.effort, true);
  const sent = JSON.parse(req.body);
  assert.equal(sent.model, "muse-ember-1.1");
  assert.equal(sent.stream, true);
  assert.equal(sent.reasoning.effort, "high");
  assert.ok(sent.input[0].content.some(p => p.type === "input_image" && p.image_url === image));
  assert.equal(app.resolveRoute("muse", { ...env, OPENCODE_MUSE_MODEL: "muse-other" }).model, "muse-other");
});

test("all Muse tasks use Ember on Go, including revisions, diagrams and board fixes", () => {
  const revision = { previous: "Original answer", instructions: "Clarify the sign." };
  const board = { title: "Beam", title_zh: "樑", note: "", note_zh: "", html: "<p>Beam</p>" };
  const cases = [
    ["solve", { revision }],
    ["interpret", { mode: "interpret" }],
    ["interpret", { mode: "verify", interpretations: ["First reading", "Second reading"] }],
    ["interpret", { mode: "revise", current: "First reading", instructions: "Check span" }],
    ["judge", {}],
    ["judge", { revision }],
    ["study", { kind: "approach", solutions: [body.solution] }],
    ["study", { kind: "explain", solutions: [body.solution], revision }],
    ["ask", { step: "Take moments." }],
    ["visualize", { solutions: [body.solution] }],
    ["visualize", { solutions: [body.solution], purpose: "diagrams" }],
    ["visualize", { solutions: [body.solution], fix: { board: 0, instructions: "Add units.", boards: [board] } }],
    ["align", {}],
    ["classify", {}],
  ];
  assert.deepEqual(new Set(cases.map(([kind]) => kind)), new Set(app.TASK_KINDS));
  for (const [kind, fields] of cases) {
    const built = app.buildTask(kind, "muse", { ...body, ...fields }, env);
    assert.ok(built.params, `${kind}: ${built.error}`);
    const { routeOverride, task, effort } = built.params;
    const route = app.resolveRoute("muse", env, routeOverride);
    assert.equal(route.channel, "opencode", kind);
    assert.equal(route.dialect, "responses", kind);
    assert.equal(route.startInAlarm, true, kind);
    assert.equal(route.region, "wnam", kind);
    const caps = { reasoning: true, schema: task.startSchema ?? route.startSchema };
    const sent = JSON.parse(app.buildRequest(route, caps, task, effort, true).body);
    assert.equal(sent.model, "muse-ember-1.1", kind);
    assert.equal(sent.text?.format?.type, kind === "visualize" ? undefined : "json_schema", kind);
  }
  assert.equal(app.DEFAULT_ALIGNER.provider, "deepseek");
  assert.equal(app.DEFAULT_CLASSIFIER.provider, "deepseek");
});

test("all ChatGPT task kinds use alarm on OpenCode, while other channels keep HTTP dispatch", () => {
  for (const kind of ["solve", "interpret", "judge", "study", "ask", "align"]) {
    const request = kind === "study" ? { ...body, kind: "explain", solutions: [body.solution] } : body;
    const built = app.buildTask(kind, "chatgpt", request, env);
    assert.ok(built.params, `${kind}: ${built.error}`);
    const resolved = app.resolveRoute("chatgpt", env, built.params.routeOverride);
    assert.equal(resolved.channel, "opencode");
    assert.equal(resolved.model, "gpt-6-luna");
    assert.equal(resolved.startInAlarm, true);
    // Called exactly the way Muse is (18 October 2026): same gateway,
    // protocol, job placement and alarm start.
    const muse = app.resolveRoute("muse", env);
    for (const field of ["channel", "dialect", "endpoint", "region", "startInAlarm"]) {
      assert.equal(resolved[field], muse[field], `${kind}: ${field}`);
    }
    assert.equal(resolved.region, "wnam");
  }
  assert.equal(app.resolveRoute("chatgpt", env, { channel: "poe" }).startInAlarm, undefined);
  assert.equal(app.resolveRoute("chatgpt", env, { channel: "poe" }).region, undefined);
  assert.equal(app.resolveRoute("deepseek", env).startInAlarm, undefined);
});

test("Claude menu has one Haiku and one Opus, with variant-aware credit labels", () => {
  assert.deepEqual(app.MODEL_CHOICES.filter(c => c.provider === "claude").map(app.choiceKey), ["claude:haiku", "claude:opus"]);
  assert.ok(!app.MODEL_CHOICES.some(c => c.provider === "haiku"));
  assert.equal(app.usesMoreCredit("claude", "haiku"), false);
  assert.equal(app.usesMoreCredit("claude", "opus"), true);
  assert.equal(app.usesMoreCredit("grok"), true);
  assert.equal(app.usesMoreCredit("muse"), false);
  assert.equal(app.providerDisplayName("claude", "haiku"), "Claude Haiku");
  assert.equal(app.providerDisplayName("claude", "opus"), "Claude Opus");
});

test("Haiku and Opus use their own channel, dialect, key, model and effort", () => {
  const haiku = route("haiku"), opus = route("opus");
  assert.equal(haiku.channel, "opencode");
  assert.equal(haiku.dialect, "messages");
  assert.equal(haiku.apiKey, env.OPENCODE_API_KEY);
  assert.equal(haiku.model, "claude-haiku-5-5");
  assert.equal(haiku.minEffort, "high");
  assert.equal(haiku.timeoutMs, 20 * 60000);
  assert.equal(opus.channel, "poe");
  assert.equal(opus.dialect, "messages");
  assert.equal(opus.endpoint, "https://api.poe.com/v1/messages");
  assert.equal(opus.apiKey, env.POE_API_KEY);
  assert.equal(opus.model, "claude-opus-4.8");
  assert.equal(opus.minEffort, undefined);
});

test("missing one account disables only its Claude model and reports its effort band", () => {
  for (const [config, available, unavailable] of [[{ OPENCODE_API_KEY: "fake" }, "haiku", "opus"], [{ POE_API_KEY: "fake" }, "opus", "haiku"]]) {
    const status = app.routeStatus("claude", config);
    assert.equal(app.modelStatus(status, available).configured, true);
    assert.equal(app.modelStatus(status, unavailable).configured, false);
  }
  const status = app.routeStatus("claude", env);
  assert.equal(app.effortBand(app.modelStatus(status, "haiku")).clamp("medium"), "high");
  assert.equal(app.effortBand(app.modelStatus(status, "opus")).clamp("medium"), "medium");
  assert.ok(!JSON.stringify(status).includes("fake-"));
});

test("all task kinds honour an explicit Claude variant, including interpretation overrides", () => {
  for (const kind of ["solve", "interpret", "judge", "study", "ask", "align"]) {
    for (const variant of ["haiku", "opus"]) {
      const built = app.buildTask(kind, "claude", { ...body, variant, ...(kind === "study" ? { kind: "explain", solutions: ["A"] } : {}) }, env);
      assert.ok(built.params, `${kind}: ${JSON.stringify(built)}`);
      const resolved = app.resolveRoute("claude", env, built.params.routeOverride);
      assert.equal(resolved.model, variant === "haiku" ? "claude-haiku-5-5" : "claude-opus-4.8");
    }
  }
  for (const [provider, variant] of [["claude", "flash"], ["gemini", "haiku"], ["muse", "opus"]]) {
    assert.equal(app.buildTask("solve", provider, { ...body, variant }, env).status, 400);
  }
});

test("explicit picks keep the right model even with legacy channel and model overrides", () => {
  const custom = { ...env, CLAUDE_CHANNEL: "poe", OPENCODE_HAIKU_MODEL: "haiku-test", POE_CLAUDE_MODEL: "opus-test" };
  assert.equal(route("haiku", custom).model, "haiku-test");
  assert.equal(route("opus", { ...custom, CLAUDE_CHANNEL: "opencode" }).model, "opus-test");
});

test("old Haiku runs and old unversioned Claude picks retain their original models", () => {
  assert.ok(app.buildTask("solve", "haiku", body, env).params);
  assert.equal(app.resolveRoute("haiku", env).model, "claude-haiku-5-5");
  assert.equal(app.resolveRoute("claude", env).model, "claude-opus-4.8");
  assert.equal(app.providerDisplayName("claude"), "Claude Opus");
  assert.deepEqual(app.canonicalChoice({ provider: "haiku" }), { provider: "claude", variant: "haiku" });
  assert.deepEqual(app.canonicalChoice({ provider: "claude" }), { provider: "claude", variant: "opus" });
  const saved = { savedAt: Date.now(), providers: ["haiku", "claude"], solveJobs: { haiku: "old-job", claude: "opus-job" }, judge: null };
  globalThis.window = { localStorage: { getItem: () => JSON.stringify(saved) } };
  try { assert.deepEqual(app.loadRun(), saved); } finally { delete globalThis.window; }
});

test("Poe selects a protocol per bot, including old full endpoint overrides", () => {
  for (const POE_BASE_URL of [undefined, "https://api.poe.com/v1/", "https://api.poe.com/v1/responses"]) {
    const config = { POE_API_KEY: env.POE_API_KEY, POE_BASE_URL };
    const chat = app.resolveRoute("chatgpt", config, { channel: "poe" });
    assert.equal(chat.endpoint, "https://api.poe.com/v1/responses");
    assert.equal(chat.dialect, "responses");
    assert.equal(route("opus", config).endpoint, "https://api.poe.com/v1/messages");
    const { task, routeOverride } = app.buildTask("interpret", "gemini", body, config).params;
    const reader = app.resolveRoute("gemini", config, routeOverride);
    assert.equal(reader.model, "gemini-3.1-pro");
    assert.equal(reader.dialect, "chat-completions");
    assert.equal(reader.endpoint, "https://api.poe.com/v1/chat/completions");
    const req = app.buildRequest(reader, { reasoning: true, schema: reader.startSchema }, task, "high", true);
    const sent = JSON.parse(req.body);
    assert.equal(req.headers.Authorization, "Bearer " + env.POE_API_KEY);
    assert.equal(sent.response_format.type, "json_object");
    assert.equal(sent.messages[1].content[1].image_url.url, image);
    assert.equal(sent.reasoning_effort, "high");
  }
});

test("MiniMax M4 is Go-only even with stale direct credentials, URL and channel settings", () => {
  const old = { MINIMAX_API_KEY: "fake-old", MINIMAX_BASE_URL: "https://old.invalid", MINIMAX_CHANNEL: "minimax" };
  assert.equal(app.routeStatus("minimax", old).configured, false);
  const r = app.resolveRoute("minimax", { ...env, ...old });
  assert.equal(r.channel, "opencode");
  assert.equal(r.apiKey, env.OPENCODE_API_KEY);
  assert.deepEqual(r.fallbackChannels, []);
  assert.equal(r.model, "minimax-m4");
  assert.equal(r.minEffort, "low");
  assert.equal(app.effortBand(app.routeStatus("minimax", env)).clamp("none"), "low");
  assert.equal(r.effort.values.max, "max");
  assert.equal(r.endpoint, "https://opencode.ai/inference/go/openai/v1/chat/completions");
});

test("Kimi K3.1 Pro replaces K2.7 for new requests while Expert keeps K3", () => {
  assert.deepEqual(app.MODEL_CHOICES.filter(c => c.provider === "kimi").map(app.choiceKey), ["kimi:k3.1-pro", "kimi:k3"]);
  assert.deepEqual(app.canonicalChoice({ provider: "kimi", variant: "k2.7" }), { provider: "kimi", variant: "k3.1-pro" });
  assert.equal(app.choiceKey(app.parseChoice("kimi:k2.7")), "kimi:k3.1-pro");
  const status = app.routeStatus("kimi", env);
  assert.equal(status.model, "kimi-k3.1-pro");
  assert.equal(status.variantStatuses.k3.forcedEffort, "max");
  assert.equal(app.PRESETS.quick.expert.variants.kimi, "k3");
  assert.equal(app.PRESETS.careful.expert.reconciler.variant, "k3");
  assert.equal(app.PRESETS.careful.expert.effort, "high");
  for (const variant of [undefined, "k2.7", "k3.1-pro", "k3"]) {
    const { task, routeOverride } = app.buildTask("solve", "kimi", { ...body, variant }, env).params;
    const r = app.resolveRoute("kimi", env, routeOverride);
    assert.equal(r.model, variant === "k3" ? "kimi-k3" : "kimi-k3.1-pro");
    for (const level of ["low", "medium", "high", "max"]) {
      const req = app.buildRequest(r, { reasoning: true, schema: r.startSchema }, task, r.forceEffort ?? level, true);
      assert.equal(JSON.parse(req.body).reasoning_effort, variant === "k3" ? "max" : level === "medium" ? "high" : level);
    }
  }
  assert.equal(app.buildTask("solve", "gemini", { ...body, variant: "k2.7" }, env).status, 400);
});

test("old records, actual fallbacks and new results keep distinct labels", () => {
  for (const [provider, variant, model, name] of [
    ["kimi", "k2.7", "kimi-k2.7-code", "Kimi (K2.7 Code)"],
    ["kimi", "k2.7", "kimi-k3.1-pro", "Kimi (K3.1 Pro)"],
    ["kimi", "k3", "kimi-k3", "Kimi (K3)"],
    ["gemini", "pro", "gemini-4-carbon", "Gemini (4 Carbon)"],
    ["gemini", "pro", "gemini-4-neon", "Gemini (4 Neon)"],
    ["gemini", "pro", "gemini-3.1-pro-preview", "Gemini (3.1 Pro)"],
    ["minimax", undefined, "MiniMax-M3", "MiniMax M3"],
    ["minimax", undefined, "minimax-m4", "MiniMax M4"],
    ["astra", undefined, "gpt-6-astra", "GPT-6 Astra"],
    ["astra", undefined, "gpt-6.3-astra", "GPT-6.3 Astra"],
  ]) assert.equal(app.recordedProviderName(provider, variant, model), name);
});

test("all eligible roles and revisions resolve the upgraded routes with native images", () => {
  const revision = { previous: "Original", instructions: "Check again" };
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", GOOGLE_BACKUP_API_KEY: "fake-backup" };
  const cases = [
    ["solve", {}], ["solve", { revision }], ["interpret", {}],
    ["interpret", { mode: "verify", interpretations: ["A", "B"] }],
    ["interpret", { mode: "revise", current: "A", instructions: "Check span" }],
    ["judge", {}], ["judge", { revision }], ["ask", {}],
    ["study", { kind: "approach", solutions: ["A"] }],
    ["study", { kind: "explain", solutions: ["B"], revision }], ["align", {}], ["classify", {}],
  ];
  for (const [provider, variant, model, channel] of [
    ["astra", undefined, "gpt-6.3-astra", "openai"], ["gemini", "pro", "gemini-4-neon", "google"],
    ["gemini", "argon", "gemini-4-argon", "opencode"], ["claude", "opus", "claude-opus-4.8", "poe"],
    ["minimax", undefined, "minimax-m4", "opencode"], ["kimi", "k3.1-pro", "kimi-k3.1-pro", "opencode"],
    ["kimi", "k3", "kimi-k3", "opencode"],
  ]) {
    for (const [kind, fields] of cases) {
      const request = { ...body, variant, ...fields };
      if (provider === "astra" && kind === "judge") request.independent = true;
      const built = app.buildTask(kind, provider, request, config);
      if (provider === "astra" && !["solve", "interpret", "judge"].includes(kind)) {
        assert.equal(built.status, 400);
        continue;
      }
      assert.ok(built.params, provider + " " + kind + ": " + built.error);
      const { task, effort, routeOverride } = built.params;
      const r = app.resolveRoute(provider, config, routeOverride);
      assert.equal(r.channel, channel);
      assert.equal(r.model, model);
      const req = app.buildRequest(r, { reasoning: true, schema: r.startSchema }, task, r.forceEffort ?? effort, true);
      assert.ok(req.body.includes("aW1hZ2U=") === (kind !== "align"));
      assert.ok(!req.url.includes("fake-"));
      if (channel === "opencode") assert.equal(req.headers["x-opencode-session"], task.session);
    }
    assert.equal(app.buildTask("visualize", provider, { ...body, variant }, config).status, 400);
  }
});

test("Google model eligibility denial falls back on the same key and reports the actual model", async () => {
  const originalFetch = globalThis.fetch;
  const asked = [];
  try {
    globalThis.fetch = async (url, init) => {
      asked.push([String(url).match(/models\/([^:]+):/)[1], init.headers["x-goog-api-key"]]);
      if (asked.length === 1) {
        return Response.json({ error: { message: "Access requires an eligible paid billing account in a supported region, subject to our terms and policies." } }, { status: 403 });
      }
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "A is a pin." }) }] }, finishReason: "STOP" }] });
    };
    const cfg = { ...env, GOOGLE_BACKUP_API_KEY: "fake-backup" };
    const { params } = app.buildTask("ask", "gemini", { ...body, variant: "pro" }, cfg);
    const events = [];
    await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, params);
    assert.deepEqual(asked, [["gemini-4-neon", env.GOOGLE_API_KEY], ["gemini-3.1-pro-preview", env.GOOGLE_API_KEY]]);
    assert.equal(events.at(-1).type, "done");
    assert.equal(events.at(-1).model, "gemini-3.1-pro-preview");
    assert.ok(events.some(event => event.message?.includes("HTTP 403")));
  } finally { globalThis.fetch = originalFetch; }
});

test("China tier: its own solvers and readers, MiMo V2.6 Pro judging with DeepSeek behind it", () => {
  for (const mode of ["quick", "careful"]) {
    assert.deepEqual(app.PRESETS[mode].china.providers, ["deepseek", "minimax", "qwen"]);
    assert.equal(app.choiceKey(app.PRESETS[mode].china.judge), "mimo:pro");
  }
  assert.equal(app.PRESETS.careful.china.autoCheck, true);
  assert.equal(app.PRESETS.quick.china.autoCheck, false);
  assert.deepEqual(app.PRESETS.careful.china.readers.map(app.choiceKey), ["glm", "minimax"]);
  assert.equal(app.choiceKey(app.PRESETS.careful.china.reconciler), "deepseek");
  assert.equal(app.choiceKey(app.JUDGE_FALLBACKS["mimo:pro"]), "deepseek");
  // Tier-only: no card, no reader or judge pick; GLM never solves, Qwen does.
  for (const key of ["qwen", "glm"]) {
    assert.ok(!app.SOLVER_KEYS.includes(key));
    assert.ok(!app.MODEL_CHOICES.some(c => c.provider === key));
  }
  assert.ok(app.buildTask("solve", "glm", body, env).error);
  const qwen = app.buildTask("solve", "qwen", body, env);
  assert.ok(qwen.params, qwen.error);
  const qwenRoute = app.resolveRoute("qwen", env, qwen.params.routeOverride);
  assert.equal(qwenRoute.dialect, "messages");
  assert.equal(qwenRoute.model, "qwen3.7-plus");
  assert.equal(app.resolveRoute("glm", env).model, "glm-5.3-flash");
  const pro = app.resolveRoute("mimo", env, app.variantOverride("mimo", "pro", env));
  assert.equal(pro.model, "mimo-v2.6-pro");
  assert.equal(app.resolveRoute("mimo", env).model, "mimo-v2.6-flash");
});

test("Gemini runs Gemini 4 - Hydrogen, Neon, Argon - with Gemini 3 behind it, and keeps its backup account", () => {
  assert.deepEqual(app.PROVIDER_VARIANTS.gemini.map(v => v.key), ["flash", "pro", "argon"]);
  assert.deepEqual(app.PROVIDER_VARIANTS.gemini.map(v => v.shortLabel), ["4 Hydrogen", "4 Neon", "4 Argon"]);
  assert.equal(app.providerDisplayName("gemini", "flash"), "Gemini (4 Hydrogen)");
  const config = { GOOGLE_BACKUP_API_KEY: "fake-backup" };
  const pro = app.resolveRoute("gemini", config, app.variantOverride("gemini", "pro", config));
  assert.equal(pro.channel, "google-backup");
  assert.equal(pro.model, "gemini-4-neon");
  assert.deepEqual(pro.fallbackModels, ["gemini-3.1-pro-preview"]);
  const flash = app.resolveRoute("gemini", env);
  assert.equal(flash.model, "gemini-4-hydrogen");
  assert.deepEqual(flash.fallbackModels, ["gemini-3.8-flash"]);
  assert.equal(app.routeStatus("gemini", env).variants.flash, "gemini-4-hydrogen");
  assert.equal(app.routeStatus("gemini", env).variants.pro, "gemini-4-neon");
  // The reading pass's Gemini reader too.
  const reader = app.resolveRoute("gemini", env, app.interpretOverride("gemini", env));
  assert.equal(reader.model, "gemini-4-hydrogen");
  assert.deepEqual(reader.fallbackModels, ["gemini-3.8-flash"]);
  // The project's global base, from the secret, carries every model.
  const global = "https://aiplatform.googleapis.com/v1/projects/123/locations/global/publishers/google";
  assert.equal(app.resolveRoute("gemini", { ...env, GOOGLE_BASE_URL: global }).endpoint, global);
});

test("Neon and Argon send native vision with the correct endpoint, schema and authentication", () => {
  for (const variant of ["pro", "argon", "flash"]) {
    const { task, routeOverride } = app.buildTask("solve", "gemini", { ...body, variant }, env).params;
    const route = app.resolveRoute("gemini", env, routeOverride);
    for (const model of [route.model, ...route.fallbackModels]) {
      const req = app.buildRequest({ ...route, model }, { reasoning: true, schema: "strict" }, task, "high", true);
      const sent = JSON.parse(req.body);
      assert.equal(sent.systemInstruction.parts[0].text, task.instructions);
      assert.notEqual(sent.contents[0].parts[0].text, task.instructions);
      assert.ok(sent.contents[0].parts.some(p => p.inline_data?.data === "aW1hZ2U="));
      assert.ok(sent.generationConfig.responseSchema);
      assert.equal(sent.generationConfig.thinkingConfig.thinkingLevel, "high");
      assert.ok(!req.url.includes("fake-"));
      if (variant === "argon") {
        assert.equal(req.url, "https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse");
        assert.equal(req.headers.Authorization, "Bearer " + env.OPENCODE_API_KEY);
        assert.equal(req.headers["x-opencode-session"], task.session);
        assert.equal(req.headers["x-goog-api-key"], undefined);
      } else {
        assert.equal(req.headers["x-goog-api-key"], env.GOOGLE_API_KEY);
        assert.equal(req.headers.Authorization, undefined);
        assert.equal(req.headers["x-opencode-session"], undefined);
      }
    }
  }
  assert.equal(app.PRESETS.careful.expert.readers[1].variant, "argon");
  assert.equal(app.PRESETS.quick.expert.variants.gemini, "argon");
});

test("a model the location does not serve (404) hands over to the next in the chain", async () => {
  const originalFetch = globalThis.fetch;
  const asked = [];
  try {
    globalThis.fetch = async (url) => {
      asked.push(String(url).match(/models\/([^:]+):/)[1]);
      if (asked.length === 1) {
        return Response.json({ error: { code: 404, message: "Publisher model `projects/1/locations/asia-southeast1/publishers/google/models/gemini-4-hydrogen` was not found or your project does not have access to it." } }, { status: 404 });
      }
      return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "The load is balanced." }) }] }, finishReason: "STOP" }] })}\n\n`, { headers: { "content-type": "text/event-stream" } });
    };
    const built = app.buildTask("ask", "gemini", body, env);
    const events = [];
    await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, built.params);
    assert.deepEqual(asked, ["gemini-4-hydrogen", "gemini-3.8-flash"]);
    assert.equal(events.at(-1).type, "done", events.at(-1).message);
    assert.ok(events.some((e) => /gemini-4-hydrogen is not served on this account or location \(HTTP 404\)\. Trying gemini-3\.8-flash/.test(e.message ?? "")));
  } finally { globalThis.fetch = originalFetch; }
});

test("real runner sends native vision through Go and Poe Messages and filters thinking from streamed Opus", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const variant of ["haiku", "opus"]) {
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        calls++;
        const sent = JSON.parse(init.body);
        assert.match(JSON.stringify(sent), /aW1hZ2U=/);
        if (variant === "haiku") {
          assert.match(url, /\/messages$/);
          assert.equal(sent.model, "claude-haiku-5-5");
          assert.equal(sent.output_config.effort, "xhigh");
          assert.equal(sent.messages[0].content[0].type, "image");
          return Response.json({ content: [{ type: "text", text: JSON.stringify({ answer: "The load is balanced." }) }], stop_reason: "end_turn" });
        }
        assert.equal(url, "https://api.poe.com/v1/messages");
        assert.equal(sent.model, "claude-opus-4.8");
        assert.equal(init.headers["x-api-key"], env.POE_API_KEY);
        assert.equal(init.headers["anthropic-version"], "2023-06-01");
        assert.equal(sent.messages[0].content[0].source.data, "aW1hZ2U=");
        assert.equal(sent.output_config.effort, "medium");
        assert.equal(sent.thinking.type, "adaptive");
        assert.equal(sent.stream, true);
        const frames = [
          { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } },
          { type: "content_block_delta", delta: { type: "text_delta", text: JSON.stringify({ answer: "The load is balanced." }) } },
          { type: "message_delta", delta: { stop_reason: "end_turn" } },
          { type: "message_stop" },
        ];
        return new Response(frames.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      };
      const built = app.buildTask("ask", "claude", { ...body, variant, effort: "medium" }, env);
      const events = [];
      await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, built.params);
      assert.equal(events.at(-1).type, "done", events.at(-1).message);
      assert.equal(calls, 1);
      assert.ok(!JSON.stringify(events).includes("hidden"));
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Flagship tier: Astra is the only reader, solver and judge", () => {
  for (const mode of ["quick", "careful"]) {
    assert.deepEqual(app.PRESETS[mode].flagship.providers, ["astra"]);
    assert.equal(app.PRESETS[mode].flagship.effort, "high");
    assert.equal(app.choiceKey(app.PRESETS[mode].flagship.judge), "astra");
  }
  assert.equal(app.PRESETS.careful.flagship.verify, true);
  assert.equal(app.PRESETS.careful.flagship.autoCheck, true);
  assert.equal(app.PRESETS.quick.flagship.verify, false);
  assert.equal(app.PRESETS.quick.flagship.autoCheck, false);
  assert.deepEqual(app.PRESETS.careful.flagship.readers.map(app.choiceKey), ["astra", "astra"]);
  assert.equal(app.choiceKey(app.PRESETS.careful.flagship.reconciler), "astra");
  assert.deepEqual(app.TIERS.map(t => t.key), ["smart", "expert", "china", "flagship"]);
  // Flagship only, never in Custom (the owner's call, 14 November 2026): no
  // card, no reader or judge pick; and the Claude card's Opus is still Poe's.
  for (const key of ["astra", "opus"]) {
    assert.ok(!app.SOLVER_KEYS.includes(key));
    assert.ok(app.TIER_ONLY_PROVIDERS.has(key));
    assert.ok(!app.MODEL_CHOICES.some(c => c.provider === key));
    assert.equal(app.usesMoreCredit(key), true);
  }
  assert.equal(app.resolveRoute("claude", env, app.variantOverride("claude", "opus", env)).model, "claude-opus-4.8");
  assert.equal(app.providerDisplayName("astra"), "GPT-6.3 Astra");
  assert.equal(app.providerDisplayName("opus"), "Claude Opus 5.5");
  assert.equal(app.isSolverKey("opus"), false);
});

test("Flagship pins Astra even with stale overrides, Opus 5.5 is history only", () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const astra = app.resolveRoute("astra", config);
  assert.equal(astra.channel, "openai");
  assert.equal(astra.dialect, "responses");
  assert.equal(astra.endpoint, "https://api.openai.com/v1/responses");
  assert.equal(astra.model, "gpt-6.3-astra");
  assert.equal(astra.apiKey, "fake-openai-key");
  assert.equal(astra.label, "GPT-6.3 Astra (via OpenAI API)");
  assert.equal(app.resolveRoute("opus", config).configured, false);
  const pinned = app.resolveRoute("astra", { ...config, OPENAI_ASTRA_MODEL: "wrong,gpt-6-astra", ASTRA_CHANNEL: "poe" });
  assert.equal(pinned.model, "gpt-6.3-astra");
  assert.deepEqual(pinned.fallbackModels, []);
  for (const resolved of [astra, pinned]) {
    assert.equal(resolved.region, "wnam");
    assert.equal(resolved.startInAlarm, true);
    assert.equal(resolved.timeoutMs, 20 * 60000);
    assert.equal(resolved.configured, true);
    // No "off" on either: None sends nothing, Max sends xhigh.
    assert.equal(app.supportsEffort(resolved, "none"), false);
  }
  // Without its key a Flagship model is unavailable, and nothing else moves.
  const missing = app.resolveRoute("astra", env);
  assert.equal(missing.configured, false);
  assert.match(missing.problem, /OPENAI_API_KEY/);
  assert.equal(app.routeStatus("astra", env).configured, false);
});

test("runner sends images to Astra and Sol with their distinct OpenAI effort settings", async () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const originalFetch = globalThis.fetch;
  try {
    for (const [provider, effort, sentEffort] of [["astra", "high", "high"], ["astra", "max", "xhigh"], ["sol", "high", "xhigh"], ["sol", "none", "xhigh"], ["sol", "max", "xhigh"]]) {
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        calls++;
        const sent = JSON.parse(init.body);
        const headers = init.headers;
        assert.match(JSON.stringify(sent), /aW1hZ2U=/);
        assert.equal(headers["x-opencode-session"], undefined);
        assert.equal(url, "https://api.openai.com/v1/responses");
        assert.equal(headers.Authorization, "Bearer fake-openai-key");
        assert.equal(sent.model, provider === "sol" ? "gpt-6.2-sol" : "gpt-6.3-astra");
        assert.equal(sent.reasoning.effort, sentEffort);
        return Response.json({ output_text: JSON.stringify({ title: "Q1", interpreted_problem: "A beam.", assumptions: "None.", step_by_step: "**Step 1 - Reactions**", final_answer: "R_A = 50 kN", latex_body: "", diagrams: [] }) });
      };
      const built = app.buildTask("solve", provider, { ...body, effort }, config);
      assert.ok(built.params, built.error);
      const events = [];
      await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, built.params);
      assert.equal(events.at(-1).type, "done", events.at(-1).message);
      assert.equal(calls, 1);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Smart sends the image and four anonymous solutions to Sol Max in one judgement", async t => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push({ url, ...JSON.parse(init.body) });
    return Response.json({ output_text: JSON.stringify({
      correct_solutions: ["D"], final_answer: "50 kN", comparison: "D balances the load.",
      verified_solution: "Check equilibrium.", assessments: ["A", "B", "C", "D"],
      assessments_chinese: ["甲", "乙", "丙", "丁"], traditional_chinese: "平衡", confidence: "high",
    }) });
  });
  const solutions = ["first candidate", "second candidate", "third candidate", "fourth candidate"];
  const { params } = app.buildTask("judge", "sol", { ...body, solutions, effort: "low" }, { OPENAI_API_KEY: "fake" });
  const events = [];
  const outcome = await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, params);
  assert.equal(outcome.modelCalls, 1);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.url, "https://api.openai.com/v1/responses");
  assert.equal(request.model, "gpt-6.2-sol");
  assert.equal(request.reasoning.effort, "max");
  assert.ok(JSON.stringify(request.input).includes(image));
  for (const solution of solutions) assert.ok(JSON.stringify(request.input).includes(solution));
  assert.doesNotMatch(JSON.stringify(request.input), /GPT-6.2 Sol|Muse Ember|Claude Haiku|Gemini 4 Hydrogen/);
  assert.deepEqual(events.at(-1).judgement.correct, [3]);
});

test("the official APIs are called exactly as OpenCode Go is: same body, same headers but the gateway's session", () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const caps = { reasoning: true, schema: "strict" };
  const task = app.buildTask("ask", "chatgpt", body, config).params.task;
  const pair = (official, opencode) => {
    const a = app.buildRequest(official, caps, task, "high", true);
    const b = app.buildRequest(opencode, caps, task, "high", true);
    const [bodyA, bodyB] = [JSON.parse(a.body), JSON.parse(b.body)];
    // The model differs, and so may the effort value each model's route maps "high" to.
    for (const sent of [bodyA, bodyB]) {
      delete sent.model;
      if (sent.output_config) delete sent.output_config.effort;
    }
    assert.deepEqual(bodyA, bodyB);
    const { "x-opencode-session": session, ...gatewayHeaders } = b.headers;
    assert.ok(session);
    assert.deepEqual(Object.keys(a.headers).sort(), Object.keys(gatewayHeaders).sort());
  };
  // GPT-6.3 Astra as ChatGPT (Luna) on OpenCode Go: the Responses API.
  pair(app.resolveRoute("astra", config), app.resolveRoute("chatgpt", config));
  for (const key of ["astra"]) {
    const official = app.resolveRoute(key, config), chatgpt = app.resolveRoute("chatgpt", config);
    for (const field of ["region", "startInAlarm", "timeoutMs", "streaming", "structured", "startSchema"]) {
      assert.equal(official[field], chatgpt[field], `${key}: ${field}`);
    }
  }
});

test("Flagship uses independent reader roles, selects a subject in the third call and keeps the examiner blind", () => {
  const config = { OPENAI_API_KEY: "test-only" };
  const pages = { images: [image], notes: "Original notes" };
  const readers = ["literal", "engineering"].map((role) =>
    app.buildTask("interpret", "astra", { ...pages, mode: "interpret", role }, config).params.task);
  assert.match(readers[0].instructions, /Literal reading/);
  assert.match(readers[1].instructions, /Engineering reading/);
  assert.notEqual(readers[0].session, readers[1].session);
  const reading = app.buildTask("interpret", "astra", {
    ...pages, mode: "verify", interpretations: ["First", "Second"],
  }, config).params;
  assert.ok(reading.task.schema.required.includes("subject"));
  const result = reading.finalize(JSON.stringify({
    interpreted_problem: "B.8", required: "Forces", given: "Diameters", subject: "other",
  }), { lastAttempt: true });
  assert.equal(result.interpretation.subject, "other");

  const corrections = app.readingEdits("MODEL-READING\n30 from horizontal", "MODEL-READING\n30 from vertical");
  assert.equal(corrections, "30 from vertical");
  const input = app.examinerRequest({
    ...pages, effort: "high", referenceImages: [image], referenceText: "Lecture reference",
    interpretation: "MODEL-READING", subject: "other", corrections,
    revision: { previous: "SOLUTION", instructions: "Regenerate" },
  });
  assert.equal(input.role, "examiner");
  assert.equal(input.subject, "other");
  assert.doesNotMatch(JSON.stringify(input), /MODEL-READING|SOLUTION|Regenerate/);
  const task = app.buildTask("solve", "astra", input, config).params.task;
  assert.match(task.instructions, /independent examiner/);
  assert.match(task.prompt({ effort: "high" }), /30 from vertical/);
  assert.match(task.prompt({ effort: "high" }), /Lecture reference/);
  assert.deepEqual(task.referenceImages, [image]);
  for (const key of ["interpretation", "revision", "solutions"]) {
    assert.equal(app.buildTask("solve", "astra", { ...input, [key]: "prior work" }, config).status, 400);
  }
  assert.ok(app.isFlagship(["astra"]));
  for (const key of app.PROVIDER_KEYS.filter(key => key !== "astra")) {
    assert.equal(app.isFlagship([key]), false);
    assert.equal(app.isFlagship(["astra", key]), false);
    assert.ok(app.buildTask("solve", key, input, env).error);
    assert.ok(app.buildTask("judge", key, { ...body, independent: true }, env).error);
  }
});

test("Astra audit requires both full calculations, evidence and explicit per-part status", () => {
  const request = { ...body, independent: true, referenceImages: [image], referenceText: "Method in lecture" };
  const buildJudge = (args) => app.buildTask("judge", "astra", args, env);
  for (const solutions of [["A"], ["A","B","C"], ["A","B".repeat(24001)]]) {
    assert.equal(buildJudge({ ...request, solutions }).status, 400);
  }
  assert.equal(buildJudge(body).status, 400);
  const { task, finalize } = buildJudge(request).params;
  assert.deepEqual(task.referenceImages, [image]);
  assert.match(task.prompt({}), /Method in lecture/);
  const grade = (checks) => finalize(JSON.stringify({
    final_answer: "Forces", verified_solution: "Momentum balance", comparison: "Independent substitution",
    traditional_chinese: "核對", confidence: "high", checks,
  }), { lastAttempt: true }).judgement;
  const check = { part: "x", status: "verified", evidence: "Residual 0 N" };
  assert.deepEqual(grade([check]).correct, [0]);
  for (const status of ["corrected", "unresolved", "not_checked"]) {
    const verdict = grade([check, { ...check, part: "y", status }]);
    assert.deepEqual(verdict.correct, []);
    assert.equal(verdict.checks[1].status, status);
  }
  for (const invalid of [[], [{ ...check, evidence: "" }], [{ ...check, status: "maybe" }]]) {
    assert.throws(() => grade(invalid), /incomplete/);
  }
});

for (const [provider, kind] of [["astra", "solve"], ["sol", "solve"], ["sol", "judge"]]) test(provider + " " + kind + " never spends an automatic retry on a failed call or lost job", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(init.method ?? "GET");
    if (url.startsWith("/api/jobs/")) return new Response("", { status: 404 });
    if (url.startsWith("/api/")) return new Response("", { headers: { "Content-Type": "text/event-stream" } });
    return new Response("Unavailable", { status: 503 });
  });
  const { params } = app.buildTask(kind, provider, body, { OPENAI_API_KEY: "fake-key" });
  const result = await app.runTask({ event: async () => {}, heartbeat() {}, close: async () => {} }, params);
  assert.equal(result.outcome, "error");
  assert.equal(result.modelCalls, 1);
  const handle = app.jobHandle();
  const request = () => app.openTaskStream(handle, `/api/${kind}/${provider}`, body, new AbortController().signal);
  await request();
  handle.id = "lost";
  await assert.rejects(request);
  await assert.rejects(request, /duplicate charges/);
  assert.deepEqual(calls, ["POST", "POST", "GET"]);
});

test("OpenAI's country refusal is reported as a country restriction", async () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key" };
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => Response.json(
      { error: { code: "unsupported_country_region_territory", message: "Country, region, or territory not supported", type: "request_forbidden" } },
      { status: 403 },
    );
    const built = app.buildTask("solve", "astra", body, config);
    const events = [];
    await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, built.params);
    assert.equal(events.at(-1).type, "error");
    assert.match(events.at(-1).message, /country restriction/);
  } finally { globalThis.fetch = originalFetch; }
});

test("the Flagship models read, solve and judge, and nothing else", () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const request = { ...body, kind: "explain", solutions: ["A", "B"], answers: ["A", "B"] };
  for (const kind of app.TASK_KINDS) {
    assert.equal(app.servesPurpose("opus", kind), false);
    assert.equal(app.buildTask(kind, "opus", request, config).status, 410);
  }
  for (const provider of ["astra"]) {
    for (const kind of ["interpret", "solve", "judge"]) {
      assert.equal(app.servesPurpose(provider, kind), true);
      const built = app.buildTask(kind, provider, kind === "judge" ? { ...request, independent: true } : request, config);
      assert.ok(built.params, `${provider} ${kind}: ${built.error}`);
    }
    for (const kind of ["study", "ask", "align", "visualize"]) {
      assert.equal(app.servesPurpose(provider, kind), false);
      const built = app.buildTask(kind, provider, request, config);
      assert.equal(built.status, 400, `${provider} ${kind}`);
      assert.match(built.error, /only reads questions, solves them and judges the answers/);
    }
  }
  // Every other model keeps every purpose.
  for (const provider of app.PROVIDER_KEYS.filter((key) => key !== "sol" && !app.FLAGSHIP_PROVIDERS.has(key))) {
    for (const kind of app.TASK_KINDS) assert.equal(app.servesPurpose(provider, kind), true, `${provider} ${kind}`);
  }
});

test("no list offers the Flagship models; a Flagship run's own judge is kept, never for notes or questions", () => {
  const all = () => true;
  const has = (list, key) => list.some((choice) => choice.provider === key);
  for (const key of ["astra", "opus"]) {
    for (const purpose of ["interpret", "judge"]) assert.ok(!has(app.choicesWith(undefined, all, purpose), key), `${key} ${purpose}`);
    // A Flagship run's cross-check keeps its own judge in the list.
    assert.equal(has(app.choicesWith({ provider: key }, all, "judge"), key), key === "astra", `${key} as the run's judge`);
    for (const purpose of ["study", "ask"]) {
      assert.ok(!has(app.choicesWith(undefined, all, purpose), key), `${key} ${purpose}`);
      // Not even as the run's own pick - the solution's writer.
      assert.ok(!has(app.choicesWith({ provider: key }, all, purpose), key), `${key} ${purpose} as current`);
    }
  }
  // A China tier pick the lists leave out is still added for its own run.
  assert.ok(has(app.choicesWith({ provider: "qwen" }, all, "ask"), "qwen"));
});

test("Custom never starts with a Flagship model: leaving Flagship for Custom puts the defaults in their place", () => {
  for (const mode of ["quick", "careful"]) {
    const preset = app.PRESETS[mode].flagship;
    const picks = app.customPicks({
      providers: preset.providers,
      readers: preset.readers ?? app.DEFAULT_INTERPRETERS,
      reconciler: preset.reconciler ?? app.DEFAULT_VERIFIER,
      judge: preset.judge,
    });
    assert.deepEqual(picks.providers, app.DEFAULT_SOLVERS, mode);
    assert.deepEqual(picks.readers.map(app.choiceKey), app.DEFAULT_INTERPRETERS.map(app.choiceKey), mode);
    assert.equal(app.choiceKey(picks.reconciler), app.choiceKey(app.DEFAULT_VERIFIER), mode);
    assert.equal(app.choiceKey(picks.judge), app.choiceKey(app.DEFAULT_JUDGE), mode);
    const flagship = [...picks.providers, ...picks.readers.map((c) => c.provider), picks.reconciler.provider, picks.judge.provider];
    assert.ok(!flagship.some((key) => app.FLAGSHIP_PROVIDERS.has(key)), mode);
  }
  // Custom drops Sol and keeps the regular picks, including China's GLM and Qwen.
  for (const tier of ["smart", "expert", "china"]) {
    const preset = app.PRESETS.careful[tier];
    const before = { providers: preset.providers, readers: preset.readers ?? app.DEFAULT_INTERPRETERS, reconciler: preset.reconciler ?? app.DEFAULT_VERIFIER, judge: preset.judge ?? app.DEFAULT_JUDGE };
    assert.deepEqual(app.customPicks(before), {
      ...before, providers: before.providers.filter(p => p !== "sol"),
      judge: tier === "smart" ? app.DEFAULT_JUDGE : before.judge,
    }, tier);
  }
  // A Flagship model mixed with others: only it goes.
  assert.deepEqual(app.customPicks({ providers: ["muse", "opus"], readers: [{ provider: "chatgpt" }, { provider: "astra" }], reconciler: { provider: "deepseek" }, judge: { provider: "opus" } }), {
    providers: ["muse"],
    readers: [{ provider: "chatgpt" }, app.DEFAULT_INTERPRETERS[1]],
    reconciler: { provider: "deepseek" },
    judge: app.DEFAULT_JUDGE,
  });
});
