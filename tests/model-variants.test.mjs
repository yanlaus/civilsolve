import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const out = resolve(".wrangler/tests/model-variants.mjs");
await mkdir(resolve(".wrangler/tests"), { recursive: true });
await build({
  stdin: { contents: 'export * from "./shared/providers"; export * from "./worker/channels"; export * from "./worker/tasks"; export * from "./src/lib/presets"; export * from "./src/lib/effort-band"; export * from "./worker/run"; export * from "./src/lib/run-store"; export * from "./src/lib/model-choices";', resolveDir: process.cwd() },
  outfile: out, bundle: true, platform: "node", format: "esm",
});
const app = await import(pathToFileURL(out));
const env = { OPENCODE_API_KEY: "fake-go-key", POE_API_KEY: "fake-poe-key", GOOGLE_API_KEY: "fake-google-key" };
const image = "data:image/png;base64,aW1hZ2U=";
const body = { images: [image], solution: "The support balances the load.", question: "Explain the reaction.", solutions: ["A", "B"], answers: ["A", "B"] };
const route = (variant, config = env) => app.resolveRoute("claude", config, app.variantOverride("claude", variant, config));

test("Muse replaces standalone Haiku in both presets and remains an alarm solver", () => {
  assert.deepEqual(app.DEFAULT_SOLVERS, ["muse", "gemini", "claude"]);
  for (const mode of ["quick", "careful"]) assert.deepEqual(app.PRESETS[mode].smart.providers, app.DEFAULT_SOLVERS);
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
  assert.equal(opus.dialect, "responses");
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

test("Gemini runs Gemini 4 - Hydrogen, Carbon, Argon - with Gemini 3 behind it, and keeps its backup account", () => {
  assert.deepEqual(app.PROVIDER_VARIANTS.gemini.map(v => v.key), ["flash", "pro", "argon"]);
  assert.deepEqual(app.PROVIDER_VARIANTS.gemini.map(v => v.shortLabel), ["4 Hydrogen", "4 Carbon", "4 Argon"]);
  assert.equal(app.providerDisplayName("gemini", "flash"), "Gemini (4 Hydrogen)");
  const config = { GOOGLE_BACKUP_API_KEY: "fake-backup" };
  const pro = app.resolveRoute("gemini", config, app.variantOverride("gemini", "pro", config));
  assert.equal(pro.channel, "google-backup");
  assert.equal(pro.model, "gemini-4-carbon");
  assert.deepEqual(pro.fallbackModels, ["gemini-3.1-pro-preview"]);
  const flash = app.resolveRoute("gemini", env);
  assert.equal(flash.model, "gemini-4-hydrogen");
  assert.deepEqual(flash.fallbackModels, ["gemini-3.8-flash"]);
  assert.equal(app.routeStatus("gemini", env).variants.flash, "gemini-4-hydrogen");
  assert.equal(app.routeStatus("gemini", env).variants.pro, "gemini-4-carbon");
  // The reading pass's Gemini reader too.
  const reader = app.resolveRoute("gemini", env, app.interpretOverride("gemini", env));
  assert.equal(reader.model, "gemini-4-hydrogen");
  assert.deepEqual(reader.fallbackModels, ["gemini-3.8-flash"]);
  // The project's global base, from the secret, carries every model.
  const global = "https://aiplatform.googleapis.com/v1/projects/123/locations/global/publishers/google";
  assert.equal(app.resolveRoute("gemini", { ...env, GOOGLE_BASE_URL: global }).endpoint, global);
});

test("Gemini 4 Carbon gets its instructions in the message, every other Gemini as a system instruction", () => {
  const caps = { reasoning: true, schema: "strict" };
  const task = app.buildTask("solve", "gemini", { ...body, variant: "pro" }, env).params.task;
  const pro = app.resolveRoute("gemini", env, app.variantOverride("gemini", "pro", env));
  const carbon = JSON.parse(app.buildRequest(pro, caps, task, "high", true).body);
  assert.equal(carbon.systemInstruction, undefined);
  const parts = carbon.contents[0].parts;
  assert.equal(parts[0].text, task.instructions);
  assert.ok(parts.some((part) => part.inline_data), "the image is still sent");
  assert.ok(carbon.generationConfig.responseSchema, "the schema is still sent");
  assert.equal(carbon.generationConfig.thinkingConfig.thinkingLevel, "high");
  // 3.1 Pro Preview behind it, Hydrogen and 3.8 Flash take one as before.
  for (const model of ["gemini-3.1-pro-preview", "gemini-4-hydrogen", "gemini-3.8-flash"]) {
    const sent = JSON.parse(app.buildRequest({ ...pro, model }, caps, task, "high", true).body);
    assert.equal(sent.systemInstruction.parts[0].text, task.instructions, model);
    assert.notEqual(sent.contents[0].parts[0].text, task.instructions, model);
  }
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

test("real runner sends native vision and Haiku's effort through Messages, Opus through Responses", async () => {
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
        assert.match(url, /poe\.com\/v1\/responses$/);
        assert.equal(sent.model, "claude-opus-4.8");
        return Response.json({ output_text: JSON.stringify({ answer: "The load is balanced." }) });
      };
      const built = app.buildTask("ask", "claude", { ...body, variant, effort: "medium" }, env);
      const events = [];
      await app.runTask({ event: async e => events.push(e), heartbeat() {}, close: async () => {} }, built.params);
      assert.equal(events.at(-1).type, "done", events.at(-1).message);
      assert.equal(calls, 1);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Flagship tier: GPT-6 Astra and Claude Opus 5.5 solve, Astra reconciles, Opus 5.5 judges", () => {
  for (const mode of ["quick", "careful"]) {
    assert.deepEqual(app.PRESETS[mode].flagship.providers, ["astra", "opus"]);
    assert.equal(app.PRESETS[mode].flagship.effort, "high");
    assert.equal(app.choiceKey(app.PRESETS[mode].flagship.judge), "opus");
  }
  assert.equal(app.PRESETS.careful.flagship.verify, true);
  assert.equal(app.PRESETS.careful.flagship.autoCheck, true);
  assert.equal(app.PRESETS.quick.flagship.verify, false);
  assert.equal(app.PRESETS.quick.flagship.autoCheck, false);
  assert.deepEqual(app.PRESETS.careful.flagship.readers.map(app.choiceKey), ["astra", "opus"]);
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
  assert.equal(app.providerDisplayName("astra"), "GPT-6 Astra");
  assert.equal(app.providerDisplayName("opus"), "Claude Opus 5.5");
  // The judge sees Astra as Solution A.
  assert.ok(app.PROVIDER_KEYS.indexOf("astra") < app.PROVIDER_KEYS.indexOf("opus"));
});

test("Flagship routes: the vendors' own APIs, started in the alarm in North America", () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const astra = app.resolveRoute("astra", config);
  assert.equal(astra.channel, "openai");
  assert.equal(astra.dialect, "responses");
  assert.equal(astra.endpoint, "https://api.openai.com/v1/responses");
  assert.equal(astra.model, "gpt-6-astra");
  assert.equal(astra.apiKey, "fake-openai-key");
  assert.equal(astra.label, "GPT-6 Astra (via OpenAI API)");
  const opus = app.resolveRoute("opus", config);
  assert.equal(opus.channel, "anthropic");
  assert.equal(opus.dialect, "messages");
  assert.equal(opus.endpoint, "https://api.anthropic.com/v1/messages");
  assert.equal(opus.model, "claude-opus-5-5");
  assert.equal(opus.apiKey, "fake-anthropic-key");
  assert.equal(opus.label, "Claude Opus 5.5 (via Anthropic API)");
  for (const resolved of [astra, opus]) {
    assert.equal(resolved.region, "wnam");
    assert.equal(resolved.startInAlarm, true);
    assert.equal(resolved.timeoutMs, 20 * 60000);
    assert.equal(resolved.configured, true);
    // No "off" on either: None sends nothing, Max sends xhigh.
    assert.equal(app.supportsEffort(resolved, "none"), false);
  }
  // Without its key a Flagship model is unavailable, and nothing else moves.
  const missing = app.resolveRoute("opus", env);
  assert.equal(missing.configured, false);
  assert.match(missing.problem, /ANTHROPIC_API_KEY/);
  assert.equal(app.routeStatus("astra", env).configured, false);
});

test("real runner sends Astra through OpenAI's Responses API and Opus 5.5 through Anthropic's Messages API", async () => {
  const config = { ...env, OPENAI_API_KEY: "fake-openai-key", ANTHROPIC_API_KEY: "fake-anthropic-key" };
  const originalFetch = globalThis.fetch;
  try {
    for (const [provider, effort, sentEffort] of [["astra", "high", "high"], ["astra", "max", "xhigh"], ["opus", "high", "high"], ["opus", "max", "xhigh"]]) {
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        calls++;
        const sent = JSON.parse(init.body);
        const headers = init.headers;
        assert.match(JSON.stringify(sent), /aW1hZ2U=/);
        assert.equal(headers["x-opencode-session"], undefined);
        if (provider === "astra") {
          assert.equal(url, "https://api.openai.com/v1/responses");
          assert.equal(headers.Authorization, "Bearer fake-openai-key");
          assert.equal(sent.model, "gpt-6-astra");
          assert.equal(sent.reasoning.effort, sentEffort);
          return Response.json({ output_text: JSON.stringify({ title: "Q1", interpreted_problem: "A beam.", assumptions: "None.", step_by_step: "**Step 1 - Reactions**", final_answer: "R_A = 50 kN", latex_body: "", diagrams: [] }) });
        }
        assert.equal(url, "https://api.anthropic.com/v1/messages");
        assert.equal(headers["x-api-key"], "fake-anthropic-key");
        assert.equal(sent.model, "claude-opus-5-5");
        assert.deepEqual(sent.thinking, { type: "adaptive" });
        assert.equal(sent.output_config.effort, sentEffort);
        assert.equal(sent.messages[0].content[0].type, "image");
        return Response.json({ content: [{ type: "text", text: JSON.stringify({ title: "Q1", interpreted_problem: "A beam.", assumptions: "None.", step_by_step: "**Step 1 - Reactions**", final_answer: "R_A = 50 kN", latex_body: "", diagrams: [] }) }], stop_reason: "end_turn" });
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
  // GPT-6 Astra as ChatGPT (Luna) on OpenCode Go: the Responses API.
  pair(app.resolveRoute("astra", config), app.resolveRoute("chatgpt", config));
  // Claude Opus 5.5 as Claude Haiku on OpenCode Go: the Messages API.
  pair(app.resolveRoute("opus", config), route("haiku", config));
  // And dispatched as ChatGPT and Muse on OpenCode Go are: in the alarm, in North America.
  for (const key of ["astra", "opus"]) {
    const official = app.resolveRoute(key, config), chatgpt = app.resolveRoute("chatgpt", config);
    for (const field of ["region", "startInAlarm", "timeoutMs", "streaming", "structured", "startSchema"]) {
      assert.equal(official[field], chatgpt[field], `${key}: ${field}`);
    }
  }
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
  for (const provider of ["astra", "opus"]) {
    for (const kind of ["interpret", "solve", "judge"]) {
      assert.equal(app.servesPurpose(provider, kind), true);
      const built = app.buildTask(kind, provider, request, config);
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
  for (const provider of app.PROVIDER_KEYS.filter((key) => !app.FLAGSHIP_PROVIDERS.has(key))) {
    for (const kind of app.TASK_KINDS) assert.equal(app.servesPurpose(provider, kind), true, `${provider} ${kind}`);
  }
});

test("no list offers the Flagship models; a Flagship run's own judge is kept, never for notes or questions", () => {
  const all = () => true;
  const has = (list, key) => list.some((choice) => choice.provider === key);
  for (const key of ["astra", "opus"]) {
    for (const purpose of ["interpret", "judge"]) assert.ok(!has(app.choicesWith(undefined, all, purpose), key), `${key} ${purpose}`);
    // A Flagship run's cross-check keeps its own judge in the list.
    assert.ok(has(app.choicesWith({ provider: key }, all, "judge"), key), `${key} as the run's judge`);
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
  // Every other tier's picks carry into Custom as they are, China's GLM and Qwen included.
  for (const tier of ["smart", "expert", "china"]) {
    const preset = app.PRESETS.careful[tier];
    const before = { providers: preset.providers, readers: preset.readers ?? app.DEFAULT_INTERPRETERS, reconciler: preset.reconciler ?? app.DEFAULT_VERIFIER, judge: preset.judge ?? app.DEFAULT_JUDGE };
    assert.deepEqual(app.customPicks(before), before, tier);
  }
  // A Flagship model mixed with others: only it goes.
  assert.deepEqual(app.customPicks({ providers: ["muse", "opus"], readers: [{ provider: "chatgpt" }, { provider: "astra" }], reconciler: { provider: "deepseek" }, judge: { provider: "opus" } }), {
    providers: ["muse"],
    readers: [{ provider: "chatgpt" }, app.DEFAULT_INTERPRETERS[1]],
    reconciler: { provider: "deepseek" },
    judge: app.DEFAULT_JUDGE,
  });
});
