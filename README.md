# CivilSolve

CivilSolve solves civil engineering assignments from images and PDFs, with a worked solution per selected model. Nine solver cards are available; selected models solve at the same time.

| Provider | Channel | Models | Default choice |
|---|---|---|---|
| ChatGPT | OpenCode Go | gpt-6-luna (gpt-5.6-luna until 15 October 2026) | reader A, reconciler and judge |
| Muse Ember | OpenCode Go | muse-ember-1.1 | **selected**; first solution tab; Less credit |
| DeepSeek | OpenCode Go | deepseek-v4.1-flash | China tier's solver and reconciler, and its judge's fallback; Less credit |
| Kimi | OpenCode Go | **K3.1 Pro** `kimi-k3.1-pro` and **K3** `kimi-k3` | K3.1 Pro by default in Custom. Expert uses K3 at Max. |
| MiMo | OpenCode Go | **V2.6 Flash**: mimo-v2.6-flash; **V2.6 Pro**: mimo-v2.6-pro | China model; Flash initially; V2.6 Pro is the China tier's judge |
| MiniMax M4 | OpenCode Go | minimax-m4 | China solver and second reader, also in Custom |
| Gemini | Google Vertex AI for Hydrogen and Neon, OpenCode Go for Argon | **4 Hydrogen** `gemini-4-hydrogen` → `gemini-3.8-flash`, **4 Neon** `gemini-4-neon` → `gemini-3.1-pro-preview`, **4 Argon** `gemini-4-argon` | **selected**, 4 Hydrogen. Expert uses Argon. |
| Grok | OpenCode Go | grok-4.7 (grok-4.6 until 15 October 2026) | More credit |
| Claude | Haiku: OpenCode Go; Opus: Poe | **Haiku**: claude-haiku-5-5; **Opus**: claude-opus-4.8 | **selected**, Haiku (in DeepSeek's place since 17 October 2026); More credit only for Opus, Expert's judge |
| Qwen | OpenCode Go | qwen3.7-plus | China tier only: a solver there, with no card of its own |
| GLM | OpenCode Go | glm-5.3-flash | China tier only: its first reader; never solves |
| GPT-6.2 Sol | OpenAI API | gpt-6.2-sol | Solves at xHigh in Smart and Expert. Judges at Max in Smart. |
| GPT-6.3 Astra | OpenAI API | gpt-6.3-astra | Flagship only. |

**Quick** remains the default mode. Quick and Careful in Smart start with GPT-6.2 Sol xHigh alongside the three core models. Smart and the initial Custom selection share Muse Ember, Gemini 4 Hydrogen and Claude Haiku (Haiku in DeepSeek's place since 17 October 2026, the owner's call; DeepSeek solves in the China tier). On 11 October 2026, at the owner's request, Muse returned to the solver card and defaults after alarm dispatch was deployed; Claude Haiku had temporarily occupied that card. Muse's solution is first in the tabs and the default study-note source when available. Careful's reading defaults remain ChatGPT and Gemini Flash, reconciled by ChatGPT. Careful cross-checks by itself; Quick and Custom only on request.

**Claude, Gemini, Kimi and MiMo each have a model switch.** The first model on each card is the Custom default. Claude offers Haiku and Opus, Gemini offers Hydrogen, Neon and Argon, Kimi offers K3.1 Pro and K3, and MiMo offers V2.6 Flash and Pro. The selected variant determines the account, model, availability, thinking range and credit badge. Reader, reconciler, judge, follow-up, study-note and add-solver menus have one entry per eligible model.

**Changes on 19 December 2026.** [Poe retired Responses for non-OpenAI models](https://creator.poe.com/changelog). Claude Opus 4.8 now uses [Messages](https://creator.poe.com/docs/external-applications/anthropic-compatible-api), including Expert cross-checks. The legacy Gemini reader on Poe uses Chat Completions. Google Vertex keeps the saved `pro` selection for [Neon](https://docs.cloud.google.com/gemini/platform/models/gemini/4-neon). Access depends on account eligibility and availability. When Vertex declines a model for eligibility, the Worker can try 3.1 Pro Preview on the same project. The final event and saved results identify which model answered. Historical Carbon, K2.7, M3 and original Astra answers keep their old names when the model id is available. A new request from an older Kimi `k2.7` tab uses K3.1 Pro. Visualize and Diagrams remain on Muse Ember and DeepSeek.

The browser sends the chosen variant explicitly and saves it with the run. The old standalone haiku provider key remains accepted for saved results and retries; old claude requests without a variant still mean Opus. Health responses include variantStatuses because Haiku and Opus have different credentials and effort bands. New UI code must use modelStatus for the selected variant, not the provider's legacy default status. The existing variants model-id map remains for older clients. Run npm run test:models for routing, request-shape, defaults and compatibility regression checks.

Model keys stay server-side. Each card shows the brand, account and model id. More credit appears for Grok and Claude Opus; Less credit for DeepSeek and Muse Ember; China model for Kimi, MiMo and MiniMax. Muse Ember uses the Go allowance. [OpenCode Go](https://opencode.ai/docs/console/go/#privacy) lists 30 days of retention, no training on prompts or completions, and regional restrictions. Every offered model was already verified with native image input; provider measurements and routing history are in AGENTS.md.

Each result includes an interpreted problem, assumptions, step-by-step working and a final answer, rendered with KaTeX in the browser. PDF generation and study notes are optional.

## Architecture

A single **Cloudflare Worker** (on Workers Paid since 22 September 2026) serves everything:

- **Static assets** — the Vite-built React SPA, served by Workers Static Assets with SPA fallback.
- **API** — a [Hono](https://hono.dev) app (`worker/index.ts`) handles `/api/*` via `run_worker_first`.
- **Jobs** — one `TaskJob` Durable Object per task (`worker/jobs.ts`), so a task outlives the page that started it (below).

The solve flow is **streaming over Server-Sent Events**, with each task running in a short-lived **job**:

1. The browser converts uploads to JPEG data URLs client-side (`src/lib/attachments.ts`): images are downscaled on a canvas (max 2048px), PDFs are rasterized page-by-page with pdf.js - every page, or the pages the user chose (see "Upload support").
2. It fires one `POST /api/solve/:provider` request per ticked provider, all at once.
3. The Worker validates the request, then hands it to a **`TaskJob` Durable Object** of its own (`worker/jobs.ts`). The job resolves the provider's **channel**, calls that channel's API with **native vision input** (no OCR) and a strict JSON schema (plus the field list in the prompt on routes that do not hold a schema reliably - see below), and streams progress back; the stream's first event names the job.
4. The provider's tab renders progressively — spinner, then live progress, then the finished solution.

**Leaving the page does not lose the answer.** On a phone, putting the browser in the background makes iOS cut the stream. The job keeps running regardless (a Durable Object outlives its client; a plain Worker request would be cancelled ~30 s after it), stores its final answer, and the page **re-attaches** to it when it is visible again (`GET /api/jobs/:id`, via `withResume` in `src/lib/sse.ts`) - no second model call. A short outage while the page stays open - a phone switching between Wi-Fi and mobile data, a weak signal - is ridden out the same way: the page keeps reconnecting, backing off to one try every 15 s, and gives up only after 2 minutes in which no reconnection got through, telling you to reload to pick the answer up. If the tab was reloaded or discarded, the page recovers the last run from localStorage on load. **Stop** cancels jobs on the server (`DELETE /api/jobs/:id`); closing the tab does not, so a run started and abandoned still finishes and waits for you. Every task has a Stop of its own, beside its clock (since 26 September 2026): each solver's progress box stops that solver and leaves the others running (its tab turns grey, "Stopped - no solution", with **Run it again**); the cross-check's stops the judge and keeps the solutions; the interpretation pass's stops the pass, and each reader's line has one that stops that reader - the other's reading then goes to review alone, flagged as not cross-checked. **Stop all**, under the Solve button, stops everything at once. A Stop pressed before the server has named the job (the upload still on its way) is shown at once and sent the moment the job's first event names it, so the model call is cancelled rather than left running. While work is running the page also holds a screen wake lock, so a phone left on the desk does not lock itself mid-solve. A connection the phone drops without telling the page - no error, no close, the read just waits - is caught too: the server sends a heartbeat every 15 s, and 45 s without a byte (`STREAM_IDLE_MS`) counts as a lost connection and re-attaches.

**Every tab shows its progress while it runs:** the latest status, a running clock (time since the request reached the server - the timeout itself is not shown, by the owner's choice), and every earlier status with the time it came - each retry, model switch, timeout of a model in a chain and reconnect - so a long wait is never one unchanging line. A finished tab says how long it took ("answered in 2 min 15 s"). A task that ran out of time gets an **orange** dot and an orange "Timed out - no solution returned" box, apart from the red of a real failure; the cross-check card and the interpretation step show the same clock. Opening a failed or timed-out tab keeps it open: the page only picks a tab for you until you pick one yourself.

**After a run, without uploading again:** a failed, timed-out or cancelled tab has a **Retry** button, a card under the solutions offers **Add a solver** (any configured provider not yet in the run), and the **Cross-check** section below it (its own section since 3 October 2026, the owner's call - the two shared one panel before) offers **Run the cross-check** (again) over the finished solutions you tick, with its verdict under the controls, with the judge you pick and how hard it thinks (**High** by default; levels the judge's route does not offer - ChatGPT runs at high or max - are greyed out, and the verdict card says which level it ran at). All three reuse the run's images, notes, thinking level and confirmed reading. A verdict given before a solver was added or retried, or finished, says which solutions it did not grade. The cross-check runs as soon as two solutions are in, without waiting for the solvers still running (since 14 October 2026).

**Finding your way: the step bar** (since 3 October 2026, the owner's request - in Careful nothing said the solutions had appeared below the interpreted question). A stepper kept at the top of the screen - a dot per step with its name under it, joined by one track that fills in the theme's accent as the run moves on (since the same evening; short dashes between the steps looked unprofessional to the owner) - shows the run's five steps - **Upload · 上載**, **Check reading · 核對題目**, **Answers · 答案**, **Cross-check · 核對答案** and, since 11 October 2026, **Study notes · 溫習筆記** - each with where it stands ("Reading", "Your turn", "2/3 ready", "Verdict ready"; the cross-check says "Optional" until it is tapped, "Automatic" when Custom runs it by itself; the study notes "Optional" until either kind is asked for, then "Writing" and "Notes ready" - the jump button points at whichever of the verdict and the notes finished last; a step the run leaves out, such as Quick's reading check, is greyed as Skipped), and tapping a step scrolls to it (`src/lib/journey.ts` works the states out of the page's own state; `components/solve/journey-bar.tsx` draws them). The page moves the student along: once a run starts the form folds into one line - the question's pages (since 17 October 2026, the owner's request, they and **Enlarge · 放大** open them in a window over the page - not the whole screen since the same day, the owner's call; a tap outside closes it: page by page with ‹ › or the arrow keys, 1× to 3×, panned by scrolling, pinch-zoom where the browser allows it - `PageViewer` in `components/solve/question-images.tsx`, which the review step and the question above the solutions use too), **Edit · 修改** (the form back, as it was) and **New question · 新題目** (the run cleared - it stays in the history - and the form emptied of the question, its settings kept) - so what comes next is on screen; it scrolls to the reading when it is ready for review, and to the answers on Solve and on Confirm & Solve. The confirmed reading stays open above the answers while the solvers work, and folds once the first solution is in; the question's pages sit folded beside it. When the step to look at now is out of sight, a button at the bottom jumps to it ("↓ Answers · 2/3 ready", "↓ Cross-check · Verdict ready"), until the student has seen it. On a phone the review's Cancel and Confirm & Solve stay at the bottom of the screen while the reading is read. **The section titles and the model tabs stick too** (since 11 October 2026, the owner's requests, so the student always knows where they are and can compare solutions model by model): in each section - **Solutions · 答案**, **Cross-check · 交叉核對**, **Study notes · 溫習筆記** - its title stays right under the step bar until the section has scrolled by (`StickyHeading`, `components/solve/section-heading.tsx`, `--cs-section-h` tall: 2.75rem on a phone, 3rem from `sm`), and reading down a solution, its tab row stays right under the Solutions title (the bar publishes its height as `--cs-journey-h`, so both sit under it on a phone and a desktop alike; the panel clips with `overflow: clip`, since a hidden overflow stops a sticky child), with a soft shadow while stuck. Each tab remembers how far into its solution the student had read: switching mid-solution opens a model seen for the first time at its top and one seen before where they left it, so they can flip between, say, step 5 of two answers. On a phone the tab row scrolls sideways to keep the open tab in sight.

**Reading the answers** (since 3 October 2026). Above the solution tabs, the **answer summary** (`answer-summary.tsx`) puts every solver's final answer side by side, with **核對答案 · Run the cross-check** on a line of its own under them (the preset's judge at its configured level, over the first four finished solutions) until there is a verdict. Before the verdict it makes no comparison of its own (the owner, 4 October 2026: agreement is not proof - on B.8 four models gave the same wrong answer). Once every solver has answered, the answers are compared with each other at once - without waiting for the cross-check and without starting it (since 9 October 2026, the owner's call): the summary says "Comparing the answers... · 比較緊答案", then how far they line up - "The answers: 2 of 3 agree", with a chip per solver (一致 Agree, 部分一致 Partly, 唔同 Differs) and, under an answer that does not line up, a few words on what differs. A model does the comparing (`POST /api/align/:provider`, `hooks/use-align.ts`, `shared/align.ts`): DeepSeek Flash (`DEFAULT_ALIGNER`, on the OpenCode Go subscription) at `low`, sent only the final answers as text and the question in words - no images - so it takes seconds; one model call per comparison. `aligned` when every result matches the others' in value (within rounding), unit and direction - a direction written as a sign by one solver and in words by another being the same direction, the same size pointing the other way not - and results only one solution gives not counting against it; `partial` when some match and some differ in value or direction; `not_aligned` when they do not match; with three or more, each is measured against what most of the others give. It runs again whenever the answers change and none is still running - a solver added, retried or re-generated - but only for answers sent from this page: a run picked back up after a reload re-attaches to a comparison already sent (its job id is in localStorage) and sends nothing new. If it fails, the summary offers **Try again**. Measured on two sets of three answers - the owner's pipe bifurcation, whose forces Muse Spark gave the other way (the support's push on the pipe, upstream and up, against the force on the support, right and down), and a gate with one W different - DeepSeek named both, in 19 s and 7 s, as did Muse Spark (13 s, 5 s). The chips' tooltips say what each means. For a few hours on 9 October 2026 the judge wrote these in its verdict instead (so they waited for a cross-check); before that the page compared the numbers by rule (`shared/answers.ts`, in git history), which kept going wrong on what a reader sees at once - working shown by one answer and not another, a resultant within 2% of a component, directions written as signs by one solver and words by another. Once the verdict is in, the summary also shows "Cross-checked: 2 of 3 correct", a ✓/✗ per solver and a link down to the verified answer - which is shown in the Cross-check section only (since 11 October 2026, the owner's call: in the Solutions section it read as one more solution). Each solution opens on its **Solution** view - the working, step by step - beside Problem, Assumptions and Final Answer. An **All** view, the whole solution in one scroll, came first and open from 3 to 12 October 2026, when the owner took it out: everything in it is in the other views (the History still shows a solution whole). **Charts to draw** (since 12 October 2026, the owner's request): a question that asks the student to draw, sketch or plot something - a shear force or bending moment diagram, a free-body diagram, a graph - gets it described in the working, as the solvers cannot draw, and again in the solution's `diagrams` list: per chart a title, its key points for the student, and a self-contained prompt in plain text, opening "Create an image:", to paste into an AI that draws such as Gemini. Such a solution has a **Diagrams 畫圖** view - each chart's key points, its prompt, **Copy & open Gemini · 複製再開 Gemini** (copies the prompt and opens Gemini in a new tab: the student pastes and sends; on an iPhone or iPad, since 16 October 2026, the owner's request, **Copy & open Gemini app**, to `gemini.google.com/app/download/ios` - a path the Gemini app claims as a universal link in that domain's `apple-app-site-association`, which the plain `/app` is not, so iOS opens the app when it is installed and the App Store's Gemini page when it is not - with **No Gemini app? Copy & open Gemini in the browser** under it) and **Copy prompt** - and a line above its Solution and Final Answer views pointing to it (on a phone, since 16 October 2026, the owner's request: that line's English, its Chinese and its **Open Diagrams** button each on a line of their own, and the two prompt buttons full width, one under the other, each with its English over its Chinese - side by side they were too dense to read; from `sm` up they sit in a row); an AI drawing can get a value wrong, which the view says, with the key points to check it by. The History shows the charts too; the PDF and Print instead show each chart's title and key points but not its Gemini prompt (since 19 October 2026, the owner's request - the prompt is for copying on the page). Since 22 October 2026 (the owner's request) the page also draws them itself, by itself, in a **Diagrams 畫圖** section under the answers - see `POST /api/visualize/:provider` - and the solution's Diagrams view links down to it. **Try it yourself · 先自己諗** shows a solution a little at a time - the question, then the plan (every step's title), then one step at a time, the final answer last - cut out of the working by `shared/steps.ts`, which reads the bold `**Step N - ...**` lines the solve prompt asks for (and `### Q1(a)` headings on a paper with several problems; bold numbered headings from older solutions too). It is off at first; the choice is remembered in this browser, and how far a student has got is kept per solution while the page is open. **The question · 題目原圖** - the pages as the run sent them, from memory or IndexedDB - is a fold above the solutions, and sits beside the reading in the review step (two columns on a wide screen, above it on a phone); a page opens in a window over the page to enlarge. While solvers run, the tab's title counts them ("(2/3) CivilSolve") and says "✓ Done" if they finished while the page was in the background; **Notify me when it's done** under the Solve button adds a browser notification - desktop browsers only (iOS has none outside an installed web app, and Android Chrome needs a service worker, which the app does not have), so the toggle hides where the browser has no notifications.

**Asking about a step · 問呢一步** (since 3 October 2026). Under each finished solution, **唔明？問吓 · Ask about this solution** holds the student's questions about it and their answers, as a thread; **問呢一步 · Ask** beside each step of the working (on the All and Solution views, and in Try it yourself) quotes that step with the question, opens the thread and brings its question box to the middle of the screen, ready to type - every time it is tapped. Each question is a job of its own (`POST /api/ask/:provider`, `hooks/use-ask.ts`, `components/solve/ask-panel.tsx`): the model gets the question images, the notes, the confirmed reading, the solution as text, the quoted step and the earlier questions and answers on the thread (the last six), and answers only what was asked - it does not write the solution again, and says so plainly if the question exposes a mistake. It answers in the language of the question: asked in Chinese, in spoken Cantonese written in Traditional Chinese with the engineering terms in English, like the simple explanation notes. By default the model that wrote the solution answers, at `medium`; the panel offers any configured model and level. Each question has its own Stop; the thread's job ids are saved for the run in localStorage, so a reload picks the answers back up (re-attaching, never re-sending). Measured on 3 October 2026: DeepSeek answered "點解 R_A 同 R_B 會一樣？" about a beam's reactions in 9 s, in Cantonese, with the symmetry argument and the $wL/2$ result. An answer's job has no PDF (`GET /api/pdf/:id` answers 404).

**History · 題目紀錄** (since 3 October 2026). Every question solved is kept in this browser for revision, after the server has deleted its answers (24 hours): a small picture of its first page (about 10 KB), the title, the notes and confirmed reading, every solver's finished solution as text, the verdict and the study notes (`src/lib/history-store.ts`, IndexedDB store `history`, written by `hooks/use-history.ts` a second after an answer comes in - a run picked back up after a reload only ever adds to its entry). The **History · 紀錄** button in the header opens the list - newest first, with each question's solvers and what the verdict said, if there was one - and an entry opens read-only: the verified answer, a tab per solver on the All view, the study notes, and a **PDF** link per answer, which works for good once the PDF was made (R2) and can still be made within 24 hours of solving. **Delete** and **Clear all** remove entries; at most 100 are kept, the oldest dropped first. None of it ever leaves the device. **Solve again · 再解一次** (since 16 October 2026, the owner's request): the latest 30 entries also keep their question - its pages as sent, the notes and the lecture notes (`src/lib/question-store.ts`, IndexedDB store `questions`, the database's version 3) - and an entry that has one offers Solve again. It closes the History, clears the run on the page as New question does, puts the pages, the notes and the lecture notes back in the form ("From your history: ..." above them; the lecture notes as a line of their own, removable, sent again as they were and ahead of any added), and goes to **How should it solve?**: the student picks Careful, Quick or Custom, Smart or Expert, and solves - a new run, with an entry of its own. An older entry says its pages are no longer kept. The question on the page has **Solve again · 再解一次** too, on the folded "Your question" line (since 17 October 2026, the owner's request): the form opens at How should it solve? with the question's files still in it - or, after a reload, refilled from the run's body as from the History - and "Solving this question again" above them; its answers stay on the page until the student solves.

### Smart and Expert

The form opens on **Quick · Smart**. Smart and Expert use **GPT-6.2 Sol xHigh** as the fourth solver in Quick and Careful. Smart uses **GPT-6.2 Sol Max** for cross-checking. Expert keeps **Claude Opus**. Careful submits one judgement automatically. Quick waits for the user to request it.

Both Sol roles use [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) on OpenAI Responses with the original images. The Worker pins the model to `gpt-6.2-sol`. The High preset sends `reasoning.effort: "xhigh"` for `/api/solve/sol`. The Smart judge sends literal `"max"` for `/api/judge/sol`. The role fixes the effort even if a client requests another level. Clients can omit the variant. An explicit variant must match the role.

Each Sol task uses one prepaid OpenAI request with automatic retries disabled. A full Smart run with a cross-check uses two OpenAI requests. If the OpenAI key is missing, the form keeps the other three solvers and shows ChatGPT as Smart's judge. China and Custom do not include Sol.

The selected solvers use the same confirmed reading in Careful and participate in the usual answer comparison and cross-check. The Smart judge sees two to four anonymous solutions, including the Sol xHigh solution when selected. Sol never reads, reconciles, classifies, aligns, answers follow-ups or produces study notes in these tiers. The blind examiner belongs exclusively to standalone Flagship.

| Mode | Read | Solve | Automatic check | Total for these stages |
|---|---|---|---|---|
| Quick | 0 | 4 | 0 | 4 |
| Careful | 3 | 4 | 1 | 8 |

The existing DeepSeek automatic subject detection and comparison calls are separate from these totals. Careful cross-checked by itself for its first hours on 3 October 2026, then left it to a tap until 16 October 2026, when the owner switched it back on; the step bar says "Automatic", the answer summary shows it queued with **Run now** and **Cancel**, and the tap on the Cross-check section still runs one at once. Quick does not cross-check by itself: the cross-check runs once, when the student taps it - and the tap works while the solvers are still going, too (see below). **Custom · 自訂** is the full form: providers, thinking level, the reading check and, new, "Cross-check the answers when the solvers finish" with its judge and level. A preset hides those sections behind a picture of what will run (`components/solve/preset-flow.tsx`, the owner's request the same day): its stages - **Read · 讀題** (the two readers, an arrow, the reconciler), **Solve · 解題** (the solvers and the thinking level) and **Check · 核對** (the judge) - each model shown by its logo, its name as a tooltip and for screen readers; side by side with arrows on a wide screen, stacked on a phone. All three stages are always drawn: one the run leaves out (Quick's reading and check) is greyed and marked **Skipped · 略過**. **Customise** starts Custom from it, and so does picking **Custom** itself: since 16 October 2026 (the owner's request) Custom always starts from the preset picked last - Quick + Smart's models, say - where before it brought back the student's own earlier Custom settings. The page opens on Quick every time - the mode is not remembered (it was until 4 October 2026, so a student who once picked Careful kept getting it; the old `civilsolve:mode` key is cleared) - and the form says how many model calls the run makes. **Smart · 精明, Expert · 專家 or China · 中國** (since 16 October 2026, the owner's request; China since 17 October): under Careful and Quick a second choice says which models the preset runs. **Smart** is the default every time the page opens. **Expert** runs Kimi K3 at Max with Gemini 4 Argon and Grok 4.7 at High on OpenCode Go, alongside Sol xHigh on OpenAI. Careful's reading is read by Grok 4.7 and Gemini 4 Argon and reconciled by Kimi K3; and the cross-check goes to Claude Opus (Poe) - by itself once the answers are in, in Careful (8 calls for the three stages), or when the student taps it, in Quick - the answer summary's one tap and the Cross-check section's starting judge both, for that run, kept with it (`crossCheckJudge` in the saved run) so a reload keeps it too. Expert says it uses more credit and takes longer: those three models each have a small monthly allowance on the Go plan (Kimi K3 about 490 requests, Gemini 4 Argon about 1,060, Grok 4.7 about 845), and Grok is slow (236 s on the pipe bifurcation). **Customise** from Expert copies its core models into Custom and leaves out Sol; Custom itself has no tier, and its own judge pick is the run's cross-check judge. **China** runs DeepSeek V4.1 Flash, MiniMax M4 and Qwen3.7 Plus at High on OpenCode Go. In Careful, GLM-5.3-Flash and MiniMax M4 read, DeepSeek reconciles and the cross-check goes to MiMo V2.6 Pro - by itself in Careful, on a tap in Quick - the highest-scoring of them (46 on the Artificial Analysis index) and the most thorough verdict measured, but slow: 541 s, which the China blurb warns of. MiMo has no timer of its own (the owner's call): Cloudflare sets no wall-clock limit on a job started by a request - the 15-minute limit binds only the alarm routes, Muse and ChatGPT - so it gets the 20-minute safety timeout of every long-thinking route. If it fails - an error, or that timeout; not a Stop, and not a re-generation - the cross-check goes to DeepSeek once, with the same solutions and level (`JUDGE_FALLBACKS` in `shared/providers.ts`, handed over by `use-solve.ts`), and the verdict card says why. Qwen and GLM are China-only (`TIER_ONLY_PROVIDERS`): neither has a solver card or a place in the reader and judge lists, and GLM never solves (`REVIEW_ONLY_PROVIDERS` - right once in three on the pipe bifurcation). Customise from China shows Qwen's card while it is ticked, and the reader picks keep GLM.

### Flagship · 旗艦

Only GPT-6.3 Astra runs in this tier. The Worker pins `astra` to `gpt-6.3-astra` on OpenAI with `OPENAI_API_KEY`. No other account, model override or fallback can replace it. The retired `opus` provider remains a label for saved results. New requests for that provider receive HTTP 410. The separate `claude` variant `opus` still routes to Poe for Expert and Custom.

| Mode | Read | Solve | Check | Initial calls |
|---|---|---|---|---|
| Quick | Skipped. Choose a course explicitly or use Other without a guide. | One high-effort solution | Optional, two additional calls on request | 1 |
| Careful | Literal and engineering readings in parallel, then reconcile and confirm | One high-effort solution | Blind calculation alongside the solve, then final judgement | 6 |

Each stage has its own request and job ID. One task spends at most one upstream call. GET reconnects remain available. A failed stage needs explicit action to spend again. The totals assume a complete run without manual changes, cancellations or retries. Billing depends on tokens. The page offers no model selector or auxiliary model calls during these runs. Switching to Custom restores its ordinary models.

* **Read.** `/api/interpret/astra` takes `role: "literal"` at medium or `"engineering"` at high. Neither sees the other. The high-effort reconciler audits even matching claims against the original images and returns a subject. Auto uses this result without calling DeepSeek. A manual subject wins. The student reviews and confirms the reading.
* **Solve and independent calculation.** `/api/solve/astra` takes the confirmed reading for the visible solution. The separate `role: "examiner"` request receives original images, notes, student corrections and method references, with no earlier reading, revision or solution. The examiner never occupies a solver tab or triggers alignment. If either calculation fails, the main solution remains accessible when available, with no positive verification.
* **Check.** `/api/judge/astra` requires `independent: true` and two complete anonymous calculations. A is the main solution and B the blind calculation. The judge checks both against original evidence and can reject both. It supplies a full solution and a status with evidence for each part of A (`verified`, `corrected`, `unresolved`, `not_checked`). The same model can share mistakes across calls. A reload only reconnects to jobs already dispatched.

The multi-model descriptions below apply to other tiers.

**The cross-check is started from the solutions** (the only way from 26 September to 3 October 2026, and in both presets since; Custom can still switch it on to run by itself). The answer summary is there from the start of a run with **核對答案 · Run the cross-check**, greyed out until two solutions are in (the owner, 4 October 2026), and ready from then on: since 14 October 2026 (the owner: no need to wait for all the solutions) a tap sends it at once over the finished solutions, and the solvers still running are left out - the hint under the button names them, and the verdict says "Not in this verdict: ... still solving", then "... finished after it" once they are in, with **Run the cross-check again** above to include them. (Until then a tap while solvers ran was queued and sent when they were all done - `queueCrossCheck`, removed.) Without a tap no cross-check is made, except Custom's automatic one, which still waits for every solver; the summary shows it queued, with **Run now · 而家核對** (the finished solutions, at once) and **Cancel · 取消**, and a cross-check run before the solvers finish replaces it - the run's wave does not send its own judge after one (`judgeTaken` in `use-solve.ts`). In the Cross-check section the user ticks which finished solutions to grade and picks the judge, also from the second answer on; each solution is ticked as it comes in (since 14 October 2026, up to the four the judge compares), and an untick holds until that solution is replaced - retried, re-generated or a new run. The judge gets the question as uploaded (every page image and the additional instructions), the confirmed interpretation when there was one, and the chosen solutions. The verdict card sits at the bottom, under those controls, and leads with the verdict itself - one line per solution, with its model's logo, **Correct 正確** or **Wrong 錯誤** - then the headline and the verified final answer; the reasoning, each solution's assessment and the Traditional Chinese version are under "Full verdict", which is open to begin with and folds away with its chevron (since 27 September 2026). Since 11 October 2026 (the owner: the verdict read as paragraphs) the reasoning comes first, in a box headed **Why · 原因**, as three short points - **Agree**, **Differ**, **Decisive reason** - and each assessment is short points marked ✓ or ✗: since 14 October 2026 (the owner: on a question in parts the first point was part (a) alone) it opens with one line summing the solution up across every part - `**Overall:** (a) ✓, (b) ✗ wrong sign of F_x, (c) ✓` (`**總結：**` in Chinese) - which the card shows in English and Chinese (`assessments_chinese`), with the details part by part under **More · 詳情**. The verified final answer comes with the judge's **Full solution · 完整解法** under it (`verified_solution`, since 14 October 2026, the owner's request): its own working, laid out like a solver's - `### ` per part, `**Step N - ...**` per step, every substitution a centred `$$...$$` equation - open, and folding away. Measured on the pipe bifurcation with ChatGPT at `high`: 2,800-4,000 characters in seven steps, and the verdict took 94-116 s, as long as before. A verdict from before keeps its prose, shown whole; and **Generate PDF** beside the verified final answer makes a PDF of that answer and its full solution (see below; the answer alone before 14 October 2026).

**PDFs are made by the server** (since 29 September 2026, the owner's call; it was the browser's print dialog, which on an iPhone meant going through the share sheet). **Generate PDF** - on a solution, beside the verdict's verified final answer, and on each kind of study notes (since 30 September 2026) - asks `GET /api/pdf/:id` for the answer's job; the Worker renders it with the page's own Markdown + KaTeX pipeline (`shared/markdown.ts`) and Cloudflare's headless Chrome (Browser Rendering) prints it to A4 with page numbers. The button then offers **Open PDF** (the link; on an iPhone it opens in Safari's PDF viewer, and Share → Save to Files keeps it), **Send to WhatsApp** and **Copy link** (the WhatsApp button was just **WhatsApp** until 15 October 2026, the owner's request). **Send to WhatsApp** (since 4 October 2026, the owner's request, for an iPhone) sits beside **Generate PDF** too: it makes the PDF and sends the file itself. A web page cannot open WhatsApp with a file attached, so it goes through the share sheet (`navigator.share` with the PDF as a file - the file alone, since with text beside it some apps keep the text and drop the file), where the student picks WhatsApp and the chat. iOS opens the sheet only straight from a tap, not after a wait for the server, so the page keeps the PDF it fetched and shares it the moment **Send to WhatsApp** is tapped again; when the PDF took long enough to make that the first tap has expired, the button turns solid green with "The PDF is ready - tap Send to WhatsApp again". **On an iPad it always asks for that tap** (since 17 October 2026, the owner's report): its share sheet is a popover pointing at what opened it, and opened once the PDF had been fetched rather than from a tap it came up in the top left corner, mostly off screen - so the first tap fetches the PDF and the button says "The PDF is ready - tap Send to WhatsApp to share it", and the next tap opens the sheet beside the button (`isTablet` in `pdf-button.tsx`; an iPad that reports itself as a Mac is told apart by its touch screen). A phone browser that cannot share files (`navigator.canShare`) gets **Send link to WhatsApp** instead: a `wa.me` message with the PDF's link. **On a computer** (since 5 October 2026, the owner's request) it works differently, share sheet or not: the PDF is downloaded to the computer, then WhatsApp Web (`web.whatsapp.com`) opens in a new tab, and the page says to open the chat and attach the file - drag it in, or the paperclip. A browser blocks a tab opened long after the click, so when making the PDF took that long the button turns solid green with "Click Send to WhatsApp again". **Every click downloads the PDF** (since 15 October 2026, the owner's request): until then a second click only opened WhatsApp Web, so a student whose first download went missing - blocked, or never saved - could not get the file from that button again. The page cannot tell whether the browser let a download through, so it says "Downloading ..." and, under it, to click again if the file is not in the downloads. A phone or tablet is told apart by its user agent (iPhone, iPad, iPod, Android; an iPad that reports itself as a Mac by its touch screen; Chromium's `userAgentData.mobile`). A PDF someone asks for is **kept for good** in R2 (the `civilsolve-pdfs` bucket, since 30 September 2026, the owner's call), so the link keeps working after the answer itself is deleted (24 hours), and opening it again costs no browser time; the page says "Saved on the server - the link keeps working". Nothing is made, or stored, until someone taps Generate PDF. A PDF kept for good keeps its question's pages for good too ("Question pages" below). If R2 is full (9 GB, below the free 10 GB) new PDFs are still made but kept only while the answer is, and the page says so. If the server cannot make one - the month's allowance used up, the browser service down - the button says why and offers **Print instead**, the old print dialog, which prints on white whatever the theme.

**Anything a model wrote can be asked for again, with your instructions** (since 27 September 2026). Under each finished solution, under the reading in the review step, and under the verdict there is a fold - "Not right? Give ... instructions and re-generate" - with a box for what to change and a **Re-generate** button. The same model gets everything the first request had plus its last version and your instructions, and writes a complete new version: a solution gets the question images, notes, lecture notes and confirmed reading; the reading gets the images, notes, the reading as you left it (your edits included) and both readers' readings; the verdict gets the images, notes, confirmed reading and the graded solutions as they are now. The prompts tell the model to follow the instructions but, where one contradicts the images or the engineering, to do what they require and say why (in `assumptions`, `discrepancies` or `comparison`). The new version says "Re-generated with your instructions: ...". While it runs there is a Stop, and if it fails or is stopped the previous version stays on the page with a note saying so. A solution re-generated after the verdict loses its ✓/✗ on the tab, and the verdict says it graded the version before - re-generate the verdict (or run the cross-check again) to grade the new one.

**Study notes, at the bottom of the page** (since 28 September 2026, the owner's two features). Once there is a finished solution, two cards under the verdict each make one kind of notes on request, by the model and at the thinking level picked on the card - by default the model that wrote the solution it starts from (DeepSeek's solution is explained by DeepSeek, the verified answer by the judge; since 28 September 2026, at the owner's request), and `medium`, which ChatGPT's route raises to `high`: **題型解題思路 · Problem type & approach** - what type of problem it is and the cues that give it away, the general method as numbered steps, the key formulas with what every symbol means and when they apply, and the common mistakes - and **淺白講解 · Explained simply** - the question and its solution talked through the way a tutor would, for a student who has not understood much of the subject yet: an everyday picture of the problem, the one idea it hangs on, each step with its numbers and a line on what each number means, and a short wrap-up with one line to remember. Its style follows an example the owner wrote (28 September 2026): short, conversational, pitched at a secondary-school student - the first version read like a textbook chapter. Since 5 October 2026 (the owner's call) it also builds intuition the way 3Blue1Brown does, balanced against that plain, short style: it opens with a question to be curious about ("which support works harder - and where would the plank crack first?"), shows the one key idea in a picture rather than stating a rule, says what is happening in the picture before each step's numbers ("$60 	imes 3$ is the sandbags' turning push about A"), and ends with one short "what if" (move the load to the middle: both supports share it). Measured on a 6 m beam with DeepSeek at `medium`: the old brief wrote 460 words, stated "the worst bending is where the shear is zero" as a rule, and added a line on bolt spacing the beam does not have; the new one wrote 508 words and 1,403 Chinese characters (the old: 1,594), with the zero-shear point explained from the picture and the "what if" right (40 kN each). Measured on that example (a bolted tension splice, from the textbook's worked solution): DeepSeek at `medium` wrote 442 words and 1,567 Chinese characters in 54 s, going through the bolt's three "死法" one by one; ChatGPT at `high` was accurate but longer (500 words), with English phrases in its Cantonese, in 83 s. Both were first told to point out any error in the solution, and both then "corrected" the textbook's $\sqrt{275/345}$ for the 20 mm plate to 355 - wrongly: S355's design strength is 345 above 16 mm. The notes now take the chosen solution as it stands; checking it is the cross-check's job. Either, both or neither: each is one model call. How they are shown (the owner's layout, 28 September 2026): the approach notes in four tabs - **題型 Problem type**, **解題思路 Approach**, **關鍵公式 Key formulas**, **常見錯誤 Common mistakes** - drawn like a solution's Problem / Assumptions / Solution / Final Answer tabs, each part in written Chinese first and its English in a fold below it that opens and closes on its own (Chinese first since 17 October 2026, the owner's request - the English came first, its Chinese folded, until then; notes whose Chinese cannot be cut into parts show whole, Chinese first, as the simple explanation does) (`splitStudyParts` cuts the notes at their labels; notes it cannot cut are shown whole); the simple explanation in its spoken Cantonese first, with the English in a fold below. Since 12 October 2026 (the owner: the notes were hard to read) both kinds are laid out the way a solution is - its type size and line height, at a line length of about 70 characters - and the prompt asks for each formula with its numbers, and each result, as a displayed `$$...$$` equation, centred on a line of its own with a plain sentence on what it means after it (a `→ ` line per result, asked for on 11 October, was taken out the next day). Measured on the beam's simple explanation with DeepSeek: five displayed equations, no arrows, the Cantonese's longest paragraph 162 characters. In both, a technical term keeps its English the first time. Each card's **Start from** picks what the notes are written from: one solver's finished solution, or - once the cross-check has run - its **verified answer**. The list follows the solution tabs: Muse's solution first and the default when it has one, then the verified answer, then the other solutions; without Muse's the verified answer is the default. The solutions show the verdict's ✓ or ✗ there, and a card started from one judged wrong warns that the notes will follow its mistakes. The model gets the question (images, notes, confirmed reading) and the source: that one solution, or the verdict with the solutions it graded, for their working. (A first version had the model compare the solutions' final answers and refuse to write notes while they disagreed, asking for the cross-check first; the owner replaced that with the choice the same day.) Nothing of the notes is ever sent to the cross-check. Like the verdict, the notes have a Stop, can be re-generated with instructions - from the same source - and are picked back up after a reload. Each kind has its own **Generate PDF** (since 30 September 2026, at the owner's request), made and kept like a solution's (see PDFs above), with every fold open: the approach notes part by part, each part's English under its Chinese, and the simple explanation in Cantonese, then in English (`studyHtml` in `shared/study.ts`, which "Print instead" uses too).

**With the interpretation pass on, nothing is solved until the reading is confirmed.** Submitting clears the previous question's solutions and verdict first (left on screen, they looked like what the new reading was working on), the button says "Reading the question...", and the review step names the solvers that will start on Confirm.

**The reading, and the verdict, are typeset like the solutions** (since 26 September 2026): the readers, the reconciler and the judge are asked for Markdown with every formula, symbol and value-with-unit in `$...$` LaTeX, and the page renders them through the same KaTeX pipeline as a solution (`math-prose.tsx` over `lib/math-markdown.ts`). The review step opens on the rendered reading, with an **Edit** tab for its source (formulas as `$...$`) and **Preview** to check the edit. After **Confirm & Solve** the confirmed reading stays on the page, above the solutions, as "Interpreted question" (what the solvers were given, who read it, the Traditional Chinese a fold away) - it used to disappear. It is kept with the run's body in IndexedDB, so it is back after a reload too. Chinese text keeps its own 已知 / 所求 labels (a solver's stray Chinese labels are still translated), and a Chinese line is never forced into math mode. A unit written half outside the math - `mm$^2$`, `kg/m$^3$`, `kN$\cdot$m` - is typeset too (since 27 September 2026 it showed as typed), while a price like "$5 and $10" stays text. The same day an audit of every saved output fixed the renderer's own repairs, which were breaking correct math: "to the left" inside `\text{}` turned into `\left` (a KaTeX error), thin spaces were stripped so every unit sat against its number, and any sentence with an `=` in it was set in italic math with its spaces gone. Now a sentence stays text, bare `F_x` or `kg/m^3` in it is typeset where it stands, and math cut off with a response is closed (see `AGENTS.md`). The solve prompt asks for `interpreted_problem` (a sentence or two, then a `- ` line per given item and per thing asked) and `assumptions` (a `- ` line each) to be broken into lines, and for every unit to sit inside the math with its number.

**What is stored:** each job's final event - the solution, reading or verdict as text, or its error - and its kind, provider and start time, for **24 hours** after it finishes, then deleted by an alarm. The uploaded images are never written to a job's storage. Since 19 October 2026 (the owner's request) the **question's pages and its lecture notes** are kept on the server instead, in R2, once per question - for as long as its answers or PDFs are kept: 24 hours after the question's last task, or for good once a PDF of one of its answers is made ("Question pages" below). The job id (a random UUID) is the only key; the browser keeps it in localStorage, and whoever has it can read that answer until it expires. The browser also keeps the last run's request body - the prepared page images, notes and confirmed reading, plus the reading's Chinese version and who read it, for display - in its own **IndexedDB** (`src/lib/upload-store.ts`), so Retry, Add a solver and the cross-check still work after a reload. That copy never leaves the device; it is replaced by the next run, deleted by **Clear** and **Stop** (the page keeps it in memory after Stop, and a Retry stores it again), and dropped after 24 hours.

### Providers and channels

A **provider** is what the user picks in the UI. A **channel** is the upstream account the key comes from. One provider can be reachable over several channels, and the channel is resolved per request. The first channel listed is the default (`DEFAULT_CHANNELS` in `worker/channels.ts`); the `*_CHANNEL` var overrides it:

```
chatgpt  ──> opencode | poe     (CHATGPT_CHANNEL)
claude   ──> poe
gemini   ──> google | poe       (GEMINI_CHANNEL)
deepseek ──> opencode
grok     ──> opencode
mimo     ──> opencode
minimax  ──> opencode
kimi     ──> opencode
muse     ──> opencode
haiku    ──> opencode
qwen     ──> opencode
glm      ──> opencode
sol      ──> openai      (Smart and Expert solver at xHigh, Smart judge at Max)
astra    ──> openai      (Flagship only)
```

Channels speak four different API dialects, all handled in `worker/channels.ts`:

| Dialect | Used by | Endpoint shape | Reasoning parameter |
|---|---|---|---|
| `responses` | Poe (OpenAI only), OpenCode Go (Luna, Grok, Muse Ember), OpenAI (GPT-6.2 Sol, GPT-6.3 Astra) | `POST /v1/responses` | `reasoning.effort` |
| `chat-completions` | OpenCode Go (DeepSeek, Kimi, MiMo, MiniMax, GLM), Poe (Gemini) | `POST /v1/chat/completions` | `reasoning_effort` |
| `gemini` | Vertex AI, OpenCode Go (Argon) | `:streamGenerateContent?alt=sse` | `generationConfig.thinkingConfig.thinkingLevel` |
| `messages` | OpenCode Go (Claude Haiku, Qwen), Poe (Opus 4.8) | `POST /v1/messages` | Adaptive thinking with `output_config.effort` |

The `messages` dialect came back on 10 October 2026 for Claude Haiku 5.5 (an Anthropic-protocol dialect served MiniMax and Kimi until 19 September 2026): OpenCode Go serves that model on `/v1/messages` only, and answers `/responses` and `/chat/completions` with `400 ModelProtocolUnsupported`. The question's images go first as base64 `image` blocks, then the prompt; `max_tokens` is 128K (the model's ceiling - at 64K, Haiku at `max` spent it all thinking on the pipe-bifurcation question); thinking deltas are dropped like every other dialect's reasoning; `stop_reason: "max_tokens"` is the output cap and `"refusal"` a declined request. Qwen3.7 Plus (the China tier's, 17 October 2026) is served the same way, and took Haiku's request as it is - adaptive thinking, `output_config.effort` and the JSON schema - so its route copies Haiku's, floor at `high` included.

#### OpenCode Go

OpenCode Go uses one key. Argon uses `/inference/go/google/v1beta` with bearer authentication. Kimi and MiniMax use `/inference/go/openai/v1`. Other Go models keep `/zen/go/v1`. Every request must carry an `x-opencode-session` header (a stable id per conversation; the Worker sends a fresh UUID per solve) or the gateway refuses it with `MissingSessionID`. The China-hosted model `deepseek-v4-pro` requires a workspace opt-in.

**Muse (19 December 2026).** OpenCode Go retired `muse-spark-1.3-contributor` (HTTP 410). The `muse` provider now uses `muse-ember-1.1` on the same Responses endpoint. In `worker/channels.ts`, `MUSE_MODEL` supplies the solver default and the fixed model for Visualize and Diagrams. An `OPENCODE_MUSE_MODEL` override changes only unpinned routes. Remove stale overrides and check the model returned by `/api/health` after deployment. Older History entries retain their provider key. The UI shows Spark when a saved model ID identifies it and Muse when there is no model ID.

The previous Spark contributor tier was served in some countries only. Placement alone (`region: "wnam"`) did not resolve reported 403s: HTTP-context subrequests retained the visitor country. On 11 October 2026 the owner requested alarm dispatch after an isolated probe measured JP in HTTP context and US in alarm context in all six tested objects. Muse's OpenCode route now has `startInAlarm: true`: `TaskJob` opens the same SSE response, keeps the task input only in memory, and starts `runTask` from its platform-triggered `alarm()`. ChatGPT on OpenCode Go is called exactly the same way: alarm start, and since 18 October 2026 (the owner's call) the same `region: "wnam"` placement, for every task kind - solutions, readings, verdicts, notes, questions and answer comparisons. ChatGPT on Poe and every other route keep their HTTP startup near the user. Muse is selectable as a solver again and is one of the default solvers (11 October 2026, the owner's request). This dispatch mechanism does not establish that a restricted-country user has been verified successfully. The measurement is not a Cloudflare country guarantee; any upstream refusal is still reported, without automatically substituting a different model. See [the experiment](experiments/placement/ALARM-RESULTS.md) and [the TaskJob integration test](experiments/placement/TASK-ALARM-RESULTS.md).

The alarm consumes its pending task before awaiting anything, so redelivery does not launch that task again. Stop cancels a queued task without a model call, or aborts an active one. Completed results keep the same 24-hour retention; an `expiresAt` metadata field distinguishes dispatch from cleanup. No images, prompts or request bodies are stored server-side. A reset before dispatch loses the in-memory input and returns the existing job-lost response rather than replaying a model call. Without the `JOBS` binding, Muse returns 503 instead of silently starting from HTTP. Run `npm run test:jobs` for lifecycle and local Workers-runtime checks.

A route can pin its reasoning level with `forceEffort` or set bounds with `minEffort` and `maxEffort`. K3 runs only at Max, without changing the other solvers' level. K3.1 Pro accepts Low, High and Max. The UI's Medium maps to High. MiniMax M4 accepts Low through Max and defaults to Max if the parameter is omitted, so the Worker floors its level at Low. ChatGPT Luna, Claude Haiku and Qwen keep their High floors.

#### Getting structured output out of each dialect

The dialects disagree about how a caller can pin the response shape, so `worker/channels.ts` records what each route can actually do instead of discovering it by trial:

| Dialect | How the shape is pinned |
|---|---|
| `responses`, `chat-completions` | `json_schema` response format |
| `gemini` | `responseSchema` (an OpenAPI subset that rejects `additionalProperties`) |
| `messages` | `output_config.format: { type: "json_schema", schema }`; there is no plain JSON mode, so the `loose` rung sends no format and the prompt carries the fields |

A route can also be flagged `structured: false` when its upstream accepts a schema but cannot be trusted to hold it. The prompt builders then always append the explicit field contract (`enforceShape`). The flag changes the prompt, not the request: on the strict rung the schema is still sent, and the downgrade ladder below drops it if the upstream refuses it. DeepSeek, Kimi, MiniMax and Poe Opus are flagged. Historically, MiniMax answered a two-problem paper as `{"problems": [...]}` with lists where strings belong, and DeepSeek and Kimi each came back once with a blank or empty object under a strict schema. On the since-removed Kimi Code route the contract turned a different envelope on nearly every run into six consecutive runs of the exact six fields.

`shared/solution.ts` remains the safety net behind all of this, including for providers that wrap the answer in the schema name (`{"civil_solution": {…}}`), and for a response that was cut off mid-stream (see below).

### Thinking effort is not portable

The five UI levels (`none`/`low`/`medium`/`high`/`max`) do **not** mean the same thing to every model, so they are mapped per route rather than passed through:

- The route maps each UI level to a provider value. Sol maps High to `xhigh` and uses literal `max` for judging. Other routes keep their own mappings.
- Claude has no "off" enum value — thinking is disabled by omitting the parameter.
- Gemini 3 takes a thinking **level** (`thinkingConfig.thinkingLevel`: low / medium / high; `max` sends high, the top level). It took token budgets until 26 September 2026, when streamed gemini-3.5-flash on Vertex AI refused them on half of all requests ("Thinking budget is not supported for this model"). Pro cannot switch thinking off, so `none` sends nothing and falls back to the model default. The dialect still sends `thinkingBudget` for a route whose effort spec is a budget.

A level with no mapping sends **nothing** rather than a value the model would reject.

Because no vendor publishes a reliable per-model matrix, the Worker also **degrades itself**: if an upstream answers 400/422 complaining about a parameter, the request is retried one rung down a ladder — drop `reasoning`, then relax the strict JSON schema to plain JSON mode, then drop the schema entirely. Each downgrade is reported to the client as a `status` event. The parsing pipeline in `shared/solution.ts` is what makes the lower rungs safe.

A thinking model can also fail by thinking too much: it spends every output token it has on reasoning and stops before writing a single answer character. The OpenCode Go routes do this against the gateway's own default cap, since the Worker sends none there (`incomplete_details.reason: "max_output_tokens"` or `finish_reason: "length"`, depending on the dialect). Retrying that unchanged would repeat it, so the Worker retries **one effort level down** instead, reported as a `status` event too. The step-down goes below the route's `minEffort` on purpose — the floor decides where a solve starts, not what it has to fail at. Raising the cap is not a substitute: measured, a model simply thinks longer to fill the extra room (see `AGENTS.md`).

A stream can also just stop — no terminal frame, no error, nothing received — when the gateway drops the connection mid-reasoning. That is retried once at the same effort. When a stream stops *after* partial answer text, what arrived is a valid prefix of the solution JSON. If that prefix reaches the final answer, `shared/solution.ts` closes the open string and object, keeps every complete field, marks the cut one, and rebuilds the LaTeX body if that was the casualty. If it does not reach the answer, it is retried instead (same effort for a drop, one level down if the output cap was hit), and only when no retry remains is the working delivered with a note in place of the answer.

### Stack

| Layer | Tech |
|---|---|
| Hosting | Cloudflare Workers Paid (static assets + API) + Durable Objects (one `TaskJob` per task) |
| Server | Hono on workerd |
| Frontend | React 19 + Vite 7 + Tailwind CSS 4 |
| Math | KaTeX (lazy-loaded chunk) |
| Markdown | marked + DOMPurify (lazy-loaded chunk) |
| PDF input | pdfjs-dist (lazy-loaded, browser-side rasterization) |
| PDF export | Cloudflare Browser Rendering (`@cloudflare/puppeteer`, `GET /api/pdf/:id`); the browser print stylesheet as the fallback |
| LLM access | Poe, OpenCode Go, Google Vertex AI, OpenAI and Anthropic |

### File structure

```
├── worker/
│   ├── index.ts            # Hono app: rate limit, validation, task endpoints, /api/jobs/:id
│   ├── tasks.ts            # Request body -> task, for solve / interpret / judge / study / ask / align / visualize / classify
│   ├── course-guides.ts    # A subject's course method guide from R2, first in the instructions of solve / judge / study / ask
│   ├── jobs.ts             # TaskJob Durable Object: runs a task, keeps its answer 24 h
│   ├── pdf.ts              # GET /api/pdf/:id: an answer rendered and printed by Browser Rendering; PdfBudget
│   ├── channels.ts         # Routes, per-dialect request building + parsing
│   └── run.ts              # Heartbeats, timeout, retry/downgrade, SSE events to a sink
├── shared/                 # Pure logic shared by worker and client
│   ├── providers.ts        # Provider + channel registry, health payload types
│   ├── solution.ts         # Schema, parsing, repair pipeline, LaTeX helpers
│   ├── interpretation.ts   # Interpret/verify schema and parsing
│   ├── judgement.ts        # Answer cross-check (judge) schema and parsing
│   ├── study.ts            # Study notes (approach, simple explanation): schema, part labels, parsing
│   ├── visual.ts           # Visualize boards: the marker format, parsing, a fixed board merged into its deck
│   ├── subjects.ts         # Course subjects: names, the classifier's topic lists, its schema and parser
│   ├── prompt.ts           # Solve, interpret/verify, judge and study-notes prompts, shape contract
│   ├── markdown.ts         # Markdown + KaTeX rendering pipeline (page and PDF), sanitizer supplied by the caller
│   └── stream-protocol.ts  # SSE event types + request limits
├── src/
│   ├── pages/civil-answer-app.tsx      # Page composition
│   ├── styles.css                      # Tailwind + the four light themes (cs-* tokens)
│   ├── components/
│   │   ├── theme-provider.tsx          # Active theme (data-theme on <html>, localStorage)
│   │   └── theme-switcher.tsx          # Theme picker in the page header
│   ├── components/solve/
│   │   ├── upload-form.tsx             # Dropzone, notes, providers, effort, both optional passes
│   │   ├── provider-logo.tsx           # Official provider logo (src/assets/providers/*.svg)
│   │   ├── interpretation-review.tsx   # Confirm the diagram reading
│   │   ├── subject-badge.tsx           # The run's course subject: being identified, identified, or not
│   │   ├── solution-panel.tsx          # Kept reading, tabs, streaming states, Stop, verdict card, exports (lazy)
│   │   ├── pdf-button.tsx              # Generate PDF -> Open PDF / Copy link, or Print instead
│   │   ├── study-notes.tsx             # The two optional study-notes cards under the verdict (lazy)
│   │   ├── visual-section.tsx          # Visualize 圖解, and Diagrams 畫圖 (purpose "diagrams"): pick a source, draw, progress, the deck (lazy)
│   │   ├── board-viewer.tsx            # A deck of boards, one at a time, in a sandboxed iframe (lazy)
│   │   ├── task-status.tsx             # Progress box, status log and failure colours, shared
│   │   ├── math-prose.tsx              # Markdown + KaTeX for the reading and the verdict (lazy)
│   │   ├── run-actions.tsx             # Add a solver; the cross-check's controls (lazy)
│   │   └── solution-article.tsx        # Markdown + KaTeX rendering
│   ├── hooks/
│   │   ├── use-solve.ts                # Per-provider state machine, solvers -> judge, study notes, restore, retry
│   │   ├── use-interpret.ts            # interpret -> verify -> review
│   │   ├── use-visual.ts               # Visualize and Diagrams (purpose, auto): draw, fix a board, Stop, re-attach after a reload
│   │   ├── use-health.ts               # GET /api/health once for the page
│   │   └── use-wake-lock.ts            # Keep the screen on while a run is in flight
│   └── lib/
│       ├── sse.ts                      # SSE reader, job handles, re-attach, resume on return
│       ├── run-store.ts                # Last run's job ids in localStorage (24 h)
│       ├── upload-store.ts             # Last run's request body (images) in IndexedDB (24 h)
│       ├── progress.ts                 # Per-task timeline: start, deadline, statuses, end
│       ├── effort-band.ts              # The thinking levels a model's route offers, for a picker
│       ├── math-markdown.ts            # The shared renderer + DOMPurify + KaTeX's stylesheet
│       ├── board-document.ts           # A board's iframe document: CSP, theme colours, the error/size bridge
│       ├── attachments.ts              # File -> JPEG data URL conversion
│       ├── page-range.ts               # "1-3, 5" -> the PDF pages to send
│       ├── lecture-notes.ts            # Reference payload from notes files
│       ├── classify.ts                 # The question's subject: the student's pick, or DeepSeek's (POST /api/classify)
│       ├── pdf-to-images.ts            # pdf.js page count + rasterization (dynamic import)
│       └── exports.ts                  # "Print instead": the browser's print dialog
├── course-guides/          # The course method guides, <subject>.md - gitignored, uploaded to R2 (npm run guides:upload)
├── scripts/upload-course-guides.mjs  # course-guides/*.md -> R2 PDFS/course-guides/
├── wrangler.jsonc          # Worker config (assets, JOBS / PDF_BUDGET / BROWSER bindings, limiters); vars only to override
├── .dev.vars.example       # Local secrets template (copy to .dev.vars)
├── .npmrc                  # min-release-age=3: skip package versions under 3 days old
└── vite.config.ts          # @cloudflare/vite-plugin + manualChunks
```

## API

`POST /api/solve`, `/api/interpret`, `/api/judge`, `/api/study`, `/api/ask`, `/api/align`, `/api/visualize` and `/api/classify` are rate limited per client IP: past the limit they answer `429` with `retry-after: 60`, and the page shows that message as the tab's error. There is no sign-in yet - see "Rate limiting" below.

### `GET /api/health`

Reports which providers are usable, without exposing any secret value:

```json
{
  "providers": {
    "chatgpt":  { "channel": "opencode", "model": "gpt-6-luna",                 "configured": true, "minEffort": "high" },
    "haiku":    { "channel": "opencode", "model": "claude-haiku-5-5",           "configured": true, "minEffort": "high" },
    "deepseek": { "channel": "opencode", "model": "deepseek-v4.1-flash",        "configured": true },
    "muse":     { "channel": "opencode", "model": "muse-ember-1.1",             "configured": true },
    "kimi":     { "channel": "opencode", "model": "kimi-k3.1-pro", "configured": true, "minEffort": "low",
                  "variantStatuses": { "k3.1-pro": { "model": "kimi-k3.1-pro", ... }, "k3": { "model": "kimi-k3", "forcedEffort": "max", ... } } },
    "mimo":     { "channel": "opencode", "model": "mimo-v2.6-flash",            "configured": true,
                  "variantStatuses": { "flash": { "model": "mimo-v2.6-flash", ... }, "pro": { "model": "mimo-v2.6-pro", ... } } },
    "minimax":  { "channel": "opencode", "model": "minimax-m4", "configured": true, "minEffort": "low" },
    "grok":     { "channel": "opencode", "model": "grok-4.7",                   "configured": true },
    "claude":   { "channel": "poe",      "model": "claude-opus-4.8",            "configured": true },
    "gemini":   { "channel": "google",   "model": "gemini-4-hydrogen", "configured": true, "fallbackModels": ["gemini-3.8-flash"],
                  "variants": { "flash": "gemini-4-hydrogen", "pro": "gemini-4-neon", "argon": "gemini-4-argon" } },
    "sol":      { "channel": "openai", "model": "gpt-6.2-sol", "configured": true, "forcedEffort": "high",
                  "variants": { "xhigh": "gpt-6.2-sol", "max": "gpt-6.2-sol" },
                  "variantStatuses": {
                    "xhigh": { "channel": "openai", "model": "gpt-6.2-sol", "configured": true, "forcedEffort": "high" },
                    "max": { "channel": "openai", "model": "gpt-6.2-sol", "configured": true, "forcedEffort": "max" }
                  } },
    "astra":    { "channel": "openai", "model": "gpt-6.3-astra", "configured": true },
    "opus":     { "channel": "anthropic", "model": "", "configured": false },
    "qwen":     { "channel": "opencode", "model": "qwen3.7-plus",               "configured": true, "minEffort": "high" },
    "glm":      { "channel": "opencode", "model": "glm-5.3-flash",              "configured": true }
  }
}
```

That is the production default with every key set; the values come from the defaults in `worker/channels.ts` unless a var overrides them. The upload form uses this to disable providers whose key is missing, and to disable effort levels below a route's `minEffort`.

### `POST /api/interpret/:provider`

Optional pre-pass that reads the question without solving it. Body: `{ mode: "interpret" | "verify" | "revise", images, notes, interpretations?, current?, instructions?, effort?, variant? }`. `revise` re-generates the reading under review with the user's `instructions`: `current` is the reading as the user left it, `interpretations` the two readings it came from, when there were two; it answers in the reconciler's shape, Chinese included, with `discrepancies` listing what changed. Returns the same SSE shape with `done → { interpretation }`.

The browser drives it as: two providers run `interpret` in parallel, a third runs `verify` over both readings, and the result pauses for the user to edit before any solving starts. The confirmed text is then sent to `/api/solve` as `interpretation`, where the prompt marks it authoritative over the raw images.

Off by default — it costs three model calls and delays the first solution. The two readers run **at the same time**, then the judge reconciles their readings (it needs both). Until 25 September 2026 all three ran one after another - written for the free plan, where two concurrent streams was exactly the load that tripped the CPU limit - so the pass took the sum of both readers rather than the slower one. If one reader fails, the other's reading still goes to review, flagged as not cross-checked, instead of the whole pass failing. The progress box shows the step ("Step 1 of 2 · Reading the question", then "Step 2 of 2 · Reconciling the two readings"), its elapsed time, and **one line per model** - its name, then what it is doing ("writing... 1,200 characters", "done", or why it failed) - instead of one line joined with dots, which was hard to follow with two readers at once. The judge also writes the reading in **Traditional Chinese** (`traditional_chinese`, verify mode only - `verifiedInterpretationSchema`), shown under the English in the review step for reference; the solvers are only ever given the English. Every field, the Chinese included, is Markdown with `$...$` LaTeX (`READING_FORMAT` in `shared/prompt.ts`), and `interpretationToText` joins them under bold **Diagram:** / **Given:** / **Required:** labels, each on a line of its own so a bullet list after it stays a list. The reconciler and a revision are sent readings already laid out under those labels, and a model that wrote a label into its field again showed it twice (3 October 2026): the prompts now say each part goes in its own field without a label, and `interpretationToText` drops a label a field opens with (`**Diagram:**`, `Given:`, `### Required`, `**To find:**`...) and cuts the problem statement where it repeats the labelled parts - only when each label is there once, in order, and most of what follows is in the fields already, so a paper with a "Given:" line per problem keeps them. Measured on B.8: the Chinese keeps every value (60 mm, 100 kPa, 30°, W = 0.5 kN) and translates the prose, and it made the ChatGPT reconcile take ~150 s at `max` (see the reconciler's level below). Readers without a working strict schema (Kimi, DeepSeek) may answer with arrays, objects, other key names or a wrapper; `parseInterpretation` flattens all of those (`textOf`), and on a last attempt delivers whatever came back rather than an error. The defaults are **ChatGPT** (Luna on OpenCode Go, `gpt-6-luna` since 15 October 2026 and `gpt-5.6-luna` before - since 10 October 2026, the owner's pick, in Muse Spark's place: Muse Spark's free tier refused students abroad by country) and **Gemini Flash** (the `gemini-3.8-flash,gemini-3.5-flash` chain on Vertex AI - a billed call on the prepaid credit per reading) as readers, and **ChatGPT** again as judge, in a call of its own - Muse Spark read from 3 October 2026 (`muse-spark-1.3-contributor`, free, in MiMo's place: on a one-page beam, three runs each, it read in 21-35 s, MiMo in 18-28 s and DeepSeek once in 46 s, every reading correct), MiMo in Kimi's place from 27 September 2026 (Kimi and Gemini Flash read from 26 September; DeepSeek Flash and Muse Spark from 25 September, while Gemini was on a free AI Studio key that failed too often). MiMo read B.8 in LaTeX and bullets at the first attempt, in 109 s - slower than Kimi (~40 s) or Gemini Flash (~15 s), and the pass waits for the slower reader. The reconciler also writes its discrepancies in Traditional Chinese (`discrepancies_chinese`). Since 3 October 2026 it sums the comparison up as well (the owner's request: the student should not have to read the discrepancies to learn whether the readers agreed): `agreement` - `agree`, `minor` (no value, dimension, support, load or requirement changes) or `differ` - and a short `conclusion_chinese` / `conclusion`, one sentence plus at most three bullets naming the key differences and which reading was kept. The review step leads with it, right under its heading - a coloured headline (兩個讀法一致 / 大致一致，有細微分別 / 兩個讀法有分歧 - 請核對), the Chinese conclusion, the English one smaller - and the full discrepancies sit folded under **詳細分歧 · Full details**, Chinese first. A re-generated reading uses the same fields for what changed (冇改動 / 小改動 / 有重要改動). A reading without them (a reconciler on a lower schema rung that left them out) shows the discrepancies unfolded, Chinese first. Each of the three models has its own thinking level, picked under its model on the form (since 26 September 2026; the two readers shared one before): the readers default to `medium`, the reconciler to **`high`**. Levels a model's route does not offer are disabled (Kimi K3 requires `max`, ChatGPT starts at `high`), and a pick outside the band moves to its nearest edge when the model is changed. It ran at `max` until 26 September 2026, when a pass with the new default readers timed out: reconciling a Kimi and a Gemini Flash reading of B.8, ChatGPT at `max` took 223-381 s (5 timed runs; 204-324 s of it thinking, 15-20k reasoning tokens) against a 280 s limit, and it did so with plain-text readings too (246-262 s) - the Markdown + LaTeX format was not the cause (writing took 13-57 s either way). At `high` it took 69-75 s and kept every key fact of the diagram (60 mm, 10 m/s, 100 kPa, 35 mm, 30°, W = 0.5 kN, the inclined jet's speed not given), as every `max` run did; end to end through the page, both readers plus the reconcile took 117 s. `max` is still offered (it warns that it can take 4-6 minutes), and ChatGPT's route now has the 20-minute limit. ChatGPT, Gemini and Claude are pinned to routes chosen for the pass, independent of the solve-time channel (`interpretOverride`): ChatGPT to Luna — it read on Poe's `gpt-5.4-pro` until 22 September 2026, correct but slow (~95 s vs ~5 s for Gemini) and billed to Poe — and legacy Claude requests without a variant to Opus on Poe; an explicit Haiku or Opus choice takes precedence. Measured with the defaults of 22 September 2026 (Gemini and Muse Spark reading): Gemini 39 s and Muse Spark 12 s to read, Luna 31 s to reconcile, with a 1,271-character discrepancies field. The Gemini reader uses a **model chain**, `gemini-3.8-flash,gemini-3.5-flash`: 3.8 first, 3.5 when 3.8 does not answer (see "Model chains" below). If neither Google key is configured the default reader uses Poe's `gemini-3.1-pro` instead, so the pass keeps working. A provider not pinned here (DeepSeek, Muse, Kimi, MiMo, MiniMax, Grok) keeps its normal route if picked.

#### Model chains

Any model var may hold a comma-separated chain, primary first. When an attempt fails in a way worth retrying — 503, 429, a dropped stream, a fragment the parser cannot use — the Worker moves to the next model in the chain instead of repeating the same one, after the same 3 s pause as a transient retry, and reports it as a `status` event ("gemini-3.8-flash did not answer. Trying gemini-3.5-flash..."). The fallback starts with a fresh transient budget. `/api/health` reports the chain as `fallbackModels`, and the picker shows it on the card. Measured on Google the day this was added: `gemini-3.8-flash` closed the socket on a 190 KB request four times out of six and once answered with empty fields; `gemini-3.5-flash` behind it was 4/4.

### `POST /api/judge/:provider`

Optional post-pass, the **answer cross-check**. Body: `{ images, notes, interpretation?, solutions: [text, text, ...], effort?, revision? }` with two to four solutions; `revision: { previous, instructions }` re-generates a verdict - `previous` is the last verdict as text (`judgementToText`). Returns the same SSE shape with `done → { judgement }`: `{ correct: number[], final_answer, assessments: string[], comparison, confidence: "high" | "medium" | "low" }` — `correct` holds the zero-based indices of the solutions the judge found right (empty for none), `assessments` has one entry per solution in order. On the wire the judge answers with letters (`correct_solutions: ["A", "C"]`); the parser maps them to indices and, on schema-less rungs, reads prose ("A and C", "both", "none").

Careful starts the check automatically. The user can also start one from the solutions. The judge gets the selected finished solutions (flattened by `artifactToText`, capped at 24,000 characters each, working cut before the answer) with the same images and the confirmed interpretation if there was one. A solver that returned nothing is left out and named on the verdict card; fewer than two finished solutions and the check is skipped. The solutions are anonymised as Solution A, B, C, D in picker order — the judge never learns which provider wrote which, so it grades the work, not the brand — and the browser maps the letters back to provider names. The prompt tells the judge to re-derive the numbers from the images rather than read the solutions for consistency: every wrong answer seen on the fixtures was internally consistent (a jet velocity assumed instead of derived, a pressure force counted twice), and a consistency check would pass them all.

The judge also writes `traditional_chinese`: the verdict explained again in Traditional Chinese (which solutions are right, the verified answer and the decisive reason), shown under the English in the verdict card, and `assessments_chinese`, each solution's assessment in Chinese (both since the fields were added; a verdict from before has neither per-solution Chinese); measured on B.8, ChatGPT wrote 734 characters starting "解答 A 正確；解答 B 不正確" with the math intact. Smart defaults to Sol Max, Expert to Claude Opus and China to MiMo Pro. Custom keeps its own judge selection, falling back to ChatGPT. The default effort is `high` within the judge's supported range. Sol always judges at `max`. Measured on the B.8 fixture with the first version (two solvers, Gemini judging): Muse ‖ DeepSeek at `low` finished together in 85 s (the slower of the two), Gemini judged in 43 s, verdict **A, high confidence**, with the correct −143 N / −178 N as the verified answer and B's error named to the term (a pressure force of 565.5 N where 282.7 N was right). The three-solver path (Muse, DeepSeek, Grok → Luna) was verified against a scripted upstream: `correct_solutions: ["A", "C"]` came back mapped to Muse and Grok with three assessments. Combining it with the interpretation pass gives the most robust run: a reviewed reading feeds every solver and the judge.

#### How long a task may run

The timeout is a **floor per route plus an allowance per page**, counted across every attempt so a retry cannot extend it.

| Upload | Most providers | DeepSeek, Kimi, MiMo, MiniMax |
|---|---|---|
| 1 question | 4.7 min | 20 min |
| 3 pages | 8.7 min | 24 min |
| 8 pages | 18.7 min | 34 min |
| 16 pages (the cap) | 34.7 min | 45 min (the ceiling) |

`SAFETY_TIMEOUT_MS` in `worker/run.ts` is the 280 s floor; a route overrides it with `timeoutMs`, and four providers set 20 minutes (`LONG_THINKING_TIMEOUT_MS`): Kimi, which as a solver at `high` answered B.8 in 271 s, 9 s short of the floor; MiniMax on both of its routes — on the B.8 fixture it wrote 93–104k characters of reasoning and was still going at 280 s on three production runs out of three, and no effort level shortens that — and DeepSeek and MiMo, which on the two-part B.5 paper at `high` took 249 s and more than 280 s (MiMo timed out without writing a character). `taskTimeoutMs` in `shared/stream-protocol.ts` then adds `PER_EXTRA_PAGE_MS` (2 min) for each assignment page after the first, because a whole exam paper is a dozen questions in one request rather than one long question, and both the reading and the writing grow with it. Lecture-notes pages count half: they are read once as reference and never solved. `MAX_TIMEOUT_MS` (45 min) caps the result so a wedged upstream cannot hold a tab open all day — the heartbeats would otherwise keep it alive indefinitely.

Muse and ChatGPT on OpenCode have an additional **14-minute ceiling**, below Cloudflare's [15-minute alarm wall limit](https://developers.cloudflare.com/durable-objects/platform/limits/#wall-time-limits-by-invocation-type), with dispatch wait included in the original task deadline. Muse's ordinary one-page timeout is still 280 seconds; ChatGPT's effective limit is now 14 minutes instead of 20. Other routes keep their existing limits. Cloudflare enforces no wall-clock limit on an HTTP request while the client stays connected, and time spent waiting on `fetch()` is not billed as CPU (a 77 s solve costs ~3 s of CPU). They encode how long a user should wait before being told nothing is coming; the 15 s heartbeats are what keep the stream itself alive. The 280 s value arrived with the original import and had no recorded reason until this was written.

**ChatGPT alarm dispatch (11 October 2026).** The owner reported Muse working for a student abroad after alarm dispatch, while ChatGPT returned `502: Upstream request failed: Endpoint is unavailable.` for that student and worked in the owner's country. Direct and production control requests also succeeded, including a synthetic beam image solved in 13.5 seconds. This suggests a regional routing difference but does not establish the cause of the 502. The ChatGPT/OpenCode route now uses the existing `startInAlarm` mechanism for solving, reading, reconciliation, judging and follow-ups, with the same model, endpoint, credentials and retry policy. No input is stored and no model fallback is added. Local runtime tests cover streaming, reattachment, Stop and one 502 retry; recovery in the affected country still requires the student's verification after deployment.

### `POST /api/study/:provider`

Optional, the **study notes** (`shared/study.ts`). Body: `{ kind: "approach" | "explain", images, notes, interpretation?, solutions: [text, ...], verdict?, effort?, variant?, revision? }`. The notes start from what the user picked on the card: one solver's solution (`solutions` holds exactly that one, as `artifactToText` writes it), or the cross-check's verified answer - `verdict` as text (`judgementToText`) with the one to four solutions it graded, in its order so its letters still match, and a placeholder for a graded one that is no longer on the page. Without a verdict, more than one solution is a 400. The prompt builds on the verdict's verified answer and the method of the solutions it found correct, or on the one solution, following the correct engineering where it has a clear error - though a misread question is not one it catches: started from the B.8 solution that read the inlet pressure as 200 kPa, DeepSeek explained its wrong −460 N faithfully. `effort` defaults to `medium`: the notes explain a solution, they do not derive one. Returns the same SSE shape with `done → { study, kind }`: `{ guide, traditional_chinese }`, and the kind asked for - stored with the notes for their PDF (since 30 September 2026; for notes stored before, the PDF takes notes that cut into the approach parts as approach notes). Each part of the notes opens with its bold label on a line of its own (`STUDY_PARTS`: Problem type, Approach, Key formulas, Common mistakes; or What's going on, The key idea, Step by step, Wrap-up - each with its Chinese label, 發生咩事, 關鍵諗法, 逐步計 and 總結 for the Cantonese one); `openStudyLabels` puts every label on a line of its own, spelled as in `STUDY_PARTS`, with a blank line around it: models ran the part on after the label (DeepSeek wrote `**Approach** - 1. Identify ...`, which cut the numbered steps' list in two), wrote variants ("Key idea" for "The key idea"), and put "Wrap-up" straight under the numbered steps with no blank line, where Markdown reads it as more of the last step and indents it like one - the owner saw that on every explanation. The parser runs it, and the page again when it renders, for notes stored before. It runs on the provider's normal solve route, like the judge, and the notes are never sent to `/api/judge`. Measured on 28 September 2026 with saved solutions as input: given a verdict, DeepSeek at `low` wrote the approach notes in 103-126 s with B's double-counted pressure force among the common mistakes; the beam explained simply took 59 s (7,077 characters, 3,532 in Chinese); ChatGPT at `high` explained B.8 from one solution in 66 s; a re-generation with instructions took 28 s.

### `POST /api/classify/:provider`

The question's **course subject** (`shared/subjects.ts`, since 14 November 2026, the owner's request), asked by the page before anything is solved when the form's Subject 科目 is left on Auto - in parallel with the reading check in Careful, so it costs no time there; a Quick run waits for it, at most `CLASSIFY_WAIT_MS` (60 s, `src/lib/classify.ts`). Body: `{ images, notes, effort? }`; the page sends it to `DEFAULT_CLASSIFIER` (DeepSeek V4.1 Flash, on the OpenCode Go subscription) at `low`, the default. The prompt lists each subject's topics (`SUBJECT_SCOPES`, generic words only) and the tie-breaks where two share theory (`SUBJECT_TIE_BREAKS`: a propped cofferdam or a trench is temporary works even with earth pressure in it, and a wall asked only for its earth pressures, a sheet-pile wall included, is geotechnical). `done → { subject: { subject: "steelwork" | "temporary-works" | "geotechnical" | "other", confidence: "high" | "medium" | "low", reason } }`; `parseClassification` reads words for a subject ("Temporary Works", "geotech") and, on the last attempt, a subject named in prose. A failure, or no answer in time, leaves the question without a subject: it is solved the usual way, and the badge under the folded form says so.

The subject - the classifier's or the student's pick - then goes in the run's body as `subject`, and from there into every solve, cross-check, set of study notes and question about a solution (`/api/interpret`, `/api/align` and `/api/visualize` ignore it). An unknown subject is a 400. See "Course guides" below for what the Worker does with it.

### `POST /api/align/:provider`

The answers compared with each other (`shared/align.ts`, since 9 October 2026), sent by the page itself once every solver has answered. Body: `{ answers: [text, ...], question?, notes, effort?, variant? }` - two to nine final answers as text, labelled Answer A, B, C... in that order, and the question in words (the confirmed reading, or the first solver's restatement); no images, so it takes seconds. `effort` defaults to `low`. The model does not solve or grade: the `done` event carries `comparison: { alignment: ["aligned" | "partial" | "not_aligned" | null, ...], notes: [text, ...] }`, one per answer, in order. 400 for fewer than two answers or more than nine.

### `POST /api/visualize/:provider`

Optional, **Visualize 圖解** (`shared/visual.ts`, since 19 October 2026, the owner's request): the solution the student picks drawn as a deck of two to four interactive boards, the way Kimi's 可视题解 (visual-solution.app.kimi.com) draws a problem. Two providers are accepted, any other is a 400, and each is pinned to its route on the OpenCode Go subscription (`VISUAL_ROUTES` in `worker/channels.ts`), whatever its channel or model var says: `muse` - **Muse Ember** (`muse-ember-1.1`), the default (Spark until 19 December 2026), with its route's alarm dispatch and North American placement - and `deepseek` - **DeepSeek V4.1 Flash**, the only one from 19 October. The page asks the model the student picks on the card; a fix goes to the model that drew the deck. A deck has a 20-minute timeout floor (`VISUAL_TIMEOUT_MS`, `Task.timeoutMs`) over the route's own - Muse's is the 280 s default - which the alarm ceiling caps at 14 minutes for Muse. Body: `{ images, notes, interpretation?, solutions: [text, ...], verdict?, effort?, fix?, purpose? }` - the sources are those of the study notes: one solver's solution, or the verdict with the one to four solutions it graded. `effort` defaults to `medium`. `fix: { board, instructions, boards }` draws one board of a deck again: the prompt carries only that board's HTML and the instructions (the student's, or the errors the page caught), and the job stores the whole deck with the new board in, so whatever reads the job back gets the deck whole. Returns the same SSE shape with `done → { visual: { boards: [{ title, title_zh, note, note_zh, html }] }, fixed? }`.

**Diagrams 畫圖** (`purpose: "diagrams"`, since 22 October 2026, the owner's request): the same task, endpoint, models, parser, frame and fix, with another prompt - only the diagrams the question asks the student to draw, the ones a solution lists under "Diagrams to draw", one board each in that order, drawn as a full-mark exam answer draws them: to scale, a shear force or bending moment diagram aligned under its beam, every value a marker looks for with its unit (supports, load points, peaks, zero crossings), the sign convention, static SVG with a value readout under the pointer (`DIAGRAM_BOARD_RULES` in `shared/prompt.ts`; Visualize's own prompt is unchanged, `BOARD_RULES`). Any other `purpose` is a 400. The page sends it **by itself**: once the first solution that lists diagrams is in, `use-visual.ts` (`purpose: "diagrams"`, `auto`) asks Muse Ember - DeepSeek when the server has no key for Muse - at `medium`, from that solution; only on the page that sent the run (`sentHere`), once per run (`auto` in `civilsolve:last-diagrams`), never on a reload, which re-attaches. The **Diagrams 畫圖** section (`VisualSection purpose="diagrams"`) sits under the answers, before the cross-check, and shows only when a solution lists diagrams; the student can draw again from another source - the solutions that list diagrams, and the verdict when it graded one - or with the other model, and fix a board. The History keeps the deck (`diagrams` on the entry), and the usage log marks the task `diagrams`. Measured on 22 October 2026 on the beam fixture with "draw the SFD and BMD" in the notes, through `npm run dev`: DeepSeek solved in 91 s, and Muse Spark at `medium` drew the two diagrams as two boards in 48 s, the shear force diagram aligned under the beam with +43.33, +23.33, +3.33 and -36.67 kN and its zero marked, no script error - a label or two overlapping, which "Change this board" is for.

A board is HTML the model wrote - SVG, canvas, KaTeX, GSAP, three.js from jsDelivr - that the page runs as it is, so the answer is **not JSON**: the boards come back as plain text between `<<<BOARD>>>`, `<<<HTML>>>` and `<<<END>>>` markers, and the task starts with no schema (`Task.startSchema: "none"`), so the request carries no `response_format`. JSON would need the HTML escaped a second time, and the repairs every other parser runs would break a script (`fixEscapedNewlines` turns a `"\n"` into a real line break, `restoreSwallowedCommands` a tab before "t" into `\t`). A board without its end marker - cut off with the response - is dropped. Measured on 19 October 2026 on the beam fixture at `medium`: three boards, 17,765 characters of HTML, in 122 s, every board running; asked to redraw board 1 with "a slider that moves the 10 kN load", it came back with a working slider (R_A 0.92 kN and R_B 9.08 kN at a = 5.45 m) and the job stored the deck with boards 2 and 3 untouched; on 21 October Muse Spark at `low` drew the same beam as three boards, 15,328 characters, in 31 s, none with a script error (through `npm run dev`, where a `responses` call silent for ~60 s is cut - test Muse at `low` locally, and higher levels on production); the owner's own rebuild of Kimi's page (`visual-solution-api`) had DeepSeek draw a four-board deck for a sluice-gate question with no script errors. There is no PDF of a deck.

### `GET /api/admin/question/:question` and `GET /api/admin/question/:question/:page`

A question's kept pages, for the usage page (`worker/questions.ts`): the first lists them - `{ pages: ["p01.jpg", ...], notes: ["n01.jpg", ...], kept, deleteAt }` - and the second serves one from R2. `:question` is a 16-hex fingerprint and `:page` a stored name, or `404`. No password; `cache-control: no-store`.

### `GET /api/admin/usage`

The usage page's data (`worker/usage-report.ts`, shape `UsageReport` in `shared/usage-report.ts`): the usage log's totals, each day, each IP, each part and model, and the latest 200 rows, for `days` (default 30; `0` is everything), optionally only one `ip` or `question`. `questions` maps each of the latest rows' questions whose pages are kept to their counts. Each of the latest rows carries its `jobId` and `endedAt`, and `pdf`: whether the log says its PDF was served and R2 still has it (`bucket.head`). No password (the owner's call, 19 October 2026): anyone with the link can read it. `503` when the `USAGE` binding is missing. `cache-control: no-store`.

### `GET /api/pdf/:id`

With `?existing` (the usage page's link) it serves only a PDF already made - from the edge cache or R2 - and answers `404` otherwise: it never renders one, and is not logged as a student's use.

A finished solution, the verdict's verified final answer, or study notes, as an A4 PDF (`worker/pdf.ts`), for the job id the page has for it. It answers `application/pdf` inline with a file name (`pdfFileName`): since 19 October 2026 (the owner's request) a solution - a solver's, or the verdict's verified one, never called a "verified answer" - is named by its Hong Kong date, the model that wrote it, the problem and "Solution", e.g. `2026-10-19_deepseek-v4.1-flash_Q3-Simply-Supported-Beam-with-UDL-and-Point-Load_Solution.pdf` (`shared/file-names.ts`; the date and model from the stored answer, the problem from the solution's title or, for the verdict, which has none, from `?problem=` - the page sends the first graded solution's title; a part left out when unknown); study notes keep their kind's name, `problem-type-approach.pdf` or `explained-simply.pdf`. "Print instead" names the browser's "Save as PDF" the same way. A PDF already kept in R2 keeps the name it was made with. It also answers `x-pdf-kept: forever` (kept in R2) or `24h` (the bucket missing or full), and puts the file in the edge cache - a week for one in R2, else up to the job's remaining retention (the Cache API does nothing on `workers.dev`). Order: the edge cache, then R2 (`pdf/<job id>.pdf`), then rendering; a rendered PDF is put in R2 before the response goes out, with its file name, title, kind and time as metadata, and counted in `PdfBudget` against `PDF_STORE_BYTES` (9 GB). On a cache miss it takes a `PDF_LIMITER` slot (10 per client IP per minute), reads the job's stored final event (`GET /result` on the TaskJob), and asks `PdfBudget` whether the month's browser time is under `PDF_MONTHLY_MS`. It then builds the document with the shared renderer, sanitizes it with `HTMLRewriter` (no script, style, link, frame, embed, form, image, `on*` handler or `href`/`src`), and prints it in a headless browser with JavaScript off that may fetch nothing but KaTeX's stylesheet and fonts from jsDelivr - the worst a hostile answer can do is change how its own PDF looks. Errors: 404 (bad id, answer gone, or a job with no PDF - a reading), 429 (per-IP limit, or the month's allowance used up), 503 (Browser Rendering refused or failed). Measured on 29 September 2026 through `npm run dev` (the remote browser adds a little): a 2-page beam solution in 13.8 s, a one-page verdict answer in 8.5 s, 0.01 s from the cache; KaTeX's fonts embedded, body text in Liberation Sans. Study notes, 30 September 2026, the same way: DeepSeek's approach notes on B.8 in 13.7 s (5 pages), an explanation in 9.4-11.4 s (2 pages), their Chinese in Noto Sans CJK TC, which Cloudflare's browser has and embeds (a PDF of notes is 340-440 KB, against 35-70 KB for a solution). The Chinese is tagged `zh-Hant`, not the page's `zh-Hant-HK`: with Hong Kong forms the printer left characters such as 流 and 體 out of the text a PDF reader copies and searches, though they showed. Some common characters (一, 入, 面) still copy as their look-alike Kangxi radicals - Chrome's PDF writer does that with Noto CJK.

**No time limit** (31 October 2026, the owner's request): a long solution's PDF failed with "Navigation timeout of 20000 ms exceeded" after 22 to 26 s, where a short one takes 5 to 9 s. The cause was not the length itself: the page waited for Chrome's network to go idle (`networkidle0`) while request interception - which kept everything but KaTeX out - left a KaTeX font Chrome asked for twice paused, so the page never went idle, and the more formulas, the more fonts, the likelier that was. Now the document carries a Content-Security-Policy that keeps everything but KaTeX's stylesheet and fonts out, with no interception; `setContent` waits for `load` with no time limit, then for the network to go quiet - KaTeX's fonts load after `load` - at most `FONT_WAIT_MS` (15 s) before printing anyway; `page.pdf` has no time limit (Puppeteer's is 30 s); and the browser is kept for up to 10 minutes without a command (`keep_alive`; Cloudflare closes it after 1 minute otherwise), closed as soon as the PDF is made. Through `npm run dev` on 31 October 2026: a 1,815-character solution in 12 s, a 6,295-character one in 19 s (134 KB), each with KaTeX's fonts embedded.

Cost: Browser Rendering on Workers Paid includes 10 browser hours a month, then US$0.09 an hour (and 10 concurrent browsers, averaged monthly, then US$2 each). `PdfBudget`, one Durable Object for the account, adds up the time from launching each browser to closing it and refuses past 9 hours in the calendar month (UTC), so PDFs never bill beyond the plan - three PDFs used 36.8 s, so the cap is some 2,700 PDFs a month at that rate, more on production.

### Jobs: `GET /api/jobs/:id` and `DELETE /api/jobs/:id`

Every `POST /api/solve`, `/api/interpret`, `/api/judge` and `/api/study` runs in a job, and its SSE stream opens with:

```
event: job      data: {"id":"<uuid>","startedAt":1790347043501,"deadlineAt":1790347323501,"now":1790347043501}
```

`startedAt` and `deadlineAt` are when the job began and when it gives up (its timeout, above), on the server's clock; `now` lets the page correct for its own clock. Through a job every `status`, `done` and `error` carries `at`, the server time it happened, and an `error` carries `timedOut: true` when the task ran out of time rather than failed ("... timed out after 4 min 40 s and returned nothing.").

- `GET /api/jobs/:id` re-attaches: the same `job` event, then either the stored final event (`done` or `error`) and the end of the stream, or - for a run still in progress - every `status` so far (with its original `at`, so the page recognises the ones it already has) followed by everything live. The statuses are held in the object's memory only; what is stored is still the final event alone. `404` with `{"error": ...}` when the job never existed, has expired (24 h after it finished), or was lost mid-run.
- `DELETE /api/jobs/:id` cancels a running job; it ends with `error: Cancelled.`, which is what is then stored. `204` whether or not there was anything to cancel.

Only well-formed UUIDs reach the Durable Object namespace. Without the `JOBS` binding the task endpoints run inline in the Worker, as before jobs existed, and a disconnect then ends the run.

### `POST /api/solve/:provider` (`chatgpt` | `muse` | `haiku` | `deepseek` | `kimi` | `mimo` | `minimax` | `gemini` | `grok` | `claude` | `qwen` | `sol` | `astra`)

A provider listed in `REVIEW_ONLY_PROVIDERS` (GLM, since 17 October 2026; Muse Spark was from 10 to 11 October 2026) answers `400` here, and so does a `variant` the provider does not offer; an unknown provider answers `404`. An optional `revision: { previous, instructions }` (the last solution as text, up to 24,000 characters, and the user's instructions, up to 4,000) re-generates a solution; both are required when it is there.

Request JSON:

```json
{
  "images": ["data:image/jpeg;base64,..."],
  "notes": "optional user instructions",
  "effort": "none | low | medium | high | max",
  "interpretation": "optional confirmed problem statement",
  "referenceText": "optional lecture-notes text",
  "referenceImages": ["optional lecture-notes pages"]
}
```

Limits: 1–16 images (JPEG/PNG/WebP/GIF data URLs), 20 MB body, 4000-char notes.

The body limit is enforced on the bytes actually received, not on `content-length`: the Worker reads the request through a counting reader and abandons it with `413` the moment it passes the cap, so a chunked upload with no declared length cannot slip a huge payload into the JSON parser. The browser also estimates the encoded size before sending and refuses an oversized batch locally, rather than firing one doomed request per provider.

Response is `text/event-stream`:

```
event: job      data: {"id":"<uuid>","startedAt":…,"deadlineAt":…,"now":…}   ← first, names the job
event: status   data: {"message":"Asking Claude Opus (via Poe)...","at":…}   ← sent immediately
event: delta    data: {"text":"<raw model fragment>"}            ← liveness/progress
event: done     data: {"solution":{...}}                         ← parsed + normalized
event: error    data: {"message":"..."}
: heartbeat                                                      ← comment every 15s
```

Only **visible output** is forwarded as `delta`. Reasoning summaries, tool-call arguments, and Gemini "thought" parts are filtered out per dialect — concatenating them would corrupt the JSON the parser expects, and they get more frequent at higher effort levels.

Set the `NO_STREAM` var (production: empty) to make those providers use a non-streamed upstream fetch, still delivered over the same SSE response with heartbeats. The client is agnostic. This is what kept DeepSeek alive on the **free** Workers plan: its `chat-completions` route streams every reasoning token as its own chunk, and the runtime bills each one — a streamed B.8 solve was killed at 2,010 ms of CPU with no answer written, where the same solve non-streamed costs 13 ms. It only suits a model that finishes inside OpenCode's ~100–120 s idle cut. Since the move to Workers Paid (22 September 2026, 30 s of CPU per invocation) it is cleared: the same streamed solve completed for 3,201 ms of CPU, shows progress, and is not exposed to the idle cut. Set it back to `deepseek` if the account ever returns to the free plan.

## Configuration

### Secrets (one per upstream account)

| Variable | Needed for | Where to get it |
|---|---|---|
| `OPENCODE_API_KEY` | ChatGPT, Claude Haiku, DeepSeek, Muse Ember, Kimi, MiMo, Grok, Qwen, GLM, MiniMax M4 and Gemini 4 Argon | <https://opencode.ai/go> |
| `POE_API_KEY` | Claude Opus; Gemini when `GEMINI_CHANNEL=poe` (and as the interpretation reader when neither Google key is set); ChatGPT when `CHATGPT_CHANNEL=poe` | <https://poe.com/api_key> |
| `GOOGLE_API_KEY` | Gemini (its default channel): a **Google Cloud key allowed to call Vertex AI** - AI Studio's endpoint refuses it (`API_KEY_SERVICE_BLOCKED`) | Google Cloud console → APIs & Services → Credentials |
| `GOOGLE_BACKUP_API_KEY` | Gemini's backup: a **second Vertex AI key**, from another project, used when `GOOGLE_API_KEY` is refused (credit used up, key revoked) or Vertex stops answering; Gemini's only channel when `GOOGLE_API_KEY` is unset | Google Cloud console (the other project) → Vertex AI Studio, or APIs & Services → Credentials |
| `OPENAI_API_KEY` | GPT-6.2 Sol for Smart and Expert, GPT-6.3 Astra for Flagship, billed per token | <https://platform.openai.com/api-keys> |

- Local: copy `.dev.vars.example` to `.dev.vars` and fill in the keys you have. `.dev.vars` is gitignored.
- Production: `npx wrangler secret put POE_API_KEY` (repeat per key).

A provider whose key is blank is shown as unavailable in the UI rather than failing mid-solve. You only need the keys for the providers you intend to use.

> `.dev.vars` is read by the **Worker**, not by Vite. Never move these into `.env`, and never prefix them with `VITE_` — anything named `VITE_*` is inlined into the browser bundle.

### Bindings (in `wrangler.jsonc`)

| Binding | Class | Purpose |
|---|---|---|
| `JOBS` | `TaskJob` (`worker/jobs.ts`), SQLite-backed, migration `v1` | One Durable Object per task, so it finishes after the page leaves and keeps its answer 24 hours. Available on Workers Free and Paid; each job is billed for the time it is active (≈ 128 MB × run time), comfortably inside the Paid plan's 400,000 GB-s a month. Without it, ordinary routes run inline; alarm routes (Muse and ChatGPT on OpenCode) return 503 |
| `TASK_LIMITER` | Workers Rate Limiting (`ratelimits`, namespace `2609`) | 20 model-calling requests (solve, interpret, judge) per client IP per minute. A whole run with every option on is about a dozen, so it only stops a runaway client. Re-attaching and cancelling are not counted. Remove it and nothing is limited |
| `BROWSER` | Browser Rendering (`browser`, `remote: true`) | The headless Chrome that prints PDFs (`worker/pdf.ts`); needs the `nodejs_compat` flag for `@cloudflare/puppeteer`. There is no local browser: `npm run dev` uses Cloudflare's, over `npx wrangler login`, and it cannot open `localhost` pages - which is why the Worker hands it the finished HTML instead of a URL. Remove it and `GET /api/pdf` answers 503 |
| `PDF_BUDGET` | `PdfBudget` (`worker/pdf.ts`), SQLite-backed, migration `v2` | The month's browser time for PDFs, one object for the account; refuses past `PDF_MONTHLY_MS` (9 of the 10 included hours). Also counts the bytes of PDF kept in R2 and stops storing past `PDF_STORE_BYTES` (9 GB) |
| `QUESTIONS` | `QuestionStore` (`worker/questions.ts`), SQLite-backed, migration `v3` | One per question: which of its pages are written, deletes them 24 hours after its last task, or keeps them for good once a PDF of one of its answers is made ("Question pages"). Remove it (or `PDFS`) and pages are not kept |
| `PDFS` | R2 bucket `civilsolve-pdfs` (location hint Asia-Pacific) | Every PDF someone asked for, kept for good, at `pdf/<job id>.pdf`; and since 19 October 2026 each question's pages and lecture notes, at `question/<fingerprint>/`, while its answers or PDFs are kept ("Question pages"). R2 includes 10 GB-month, a million writes and ten million reads a month free, and egress is free; a PDF is 35-70 KB, so the 9 GB cap is over 100,000 of them. The app never deletes one - delete by hand in the dashboard (R2 → `civilsolve-pdfs`) if ever needed. `npm run dev` uses a local stand-in in `.wrangler/state`. Remove it and PDFs live only in the edge cache |
| `PDF_LIMITER` | Workers Rate Limiting (`ratelimits`, namespace `2610`) | 10 PDFs made per client IP per minute; one served from the cache is not counted |
| `USAGE` | D1 database `civilsolve-usage` (APAC), table `usage_log` from `migrations/` | The usage log (`worker/usage.ts`, since 18 October 2026): one row per task and per PDF - see "Usage log" below. Workers Paid includes 50 million rows written, 25 billion read and 5 GB a month; a whole run writes about a dozen rows, so it stays far inside that (usage past it is billed). Remove it and nothing is logged |

### Vars (optional overrides, non-secret)

None is set: `wrangler.jsonc` carries an empty `vars` block. The **Default** column is the code default in `worker/channels.ts` (`DEFAULT_CHANNELS`, `ROUTES`, `INTERPRET_MODEL_DEFAULT`), and it is what production runs - the model ids live next to the route flags (`structured`, `timeoutMs`, `minEffort`) that were measured for them, so there is one place to read and change the routing. Set a var in `wrangler.jsonc` `vars` (production) or `.dev.vars` (local) only to depart from a default; `WorkerEnv` in the same file lists every one, and `GET /api/health` reports what is in effect.

| Variable | Default | Purpose |
|---|---|---|
| `CHATGPT_CHANNEL` | `opencode` | `opencode` or `poe` |
| `CLAUDE_CHANNEL` | `poe` | Channel for Claude |
| `GEMINI_CHANNEL` | `google` | `google` or `poe` |
| `DEEPSEEK_CHANNEL` / `GROK_CHANNEL` / `MIMO_CHANNEL` / `KIMI_CHANNEL` / `MUSE_CHANNEL` / `HAIKU_CHANNEL` / `QWEN_CHANNEL` / `GLM_CHANNEL` | `opencode` | Only OpenCode Go serves these |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | OpenAI endpoint. The route adds `/responses`. |
| `OPENCODE_CHATGPT_MODEL` | `gpt-6-luna` | Floored at high effort; max is honoured (`xhigh`, accepted). `gpt-5.6-luna` until 15 October 2026, at twice the price on the Go plan |
| `OPENCODE_DEEPSEEK_MODEL` | `deepseek-v4.1-flash` | Reads diagrams (undocumented) and beat `deepseek-v4-flash-vision-exp` on the fixture; the latter is the documented vision model and the fallback if this regresses |
| `OPENCODE_GROK_MODEL` | `grok-4.7` | `grok-4.6` until 15 October 2026, at the same price. 20-minute timeout: at `high`, 4.7 sent nothing for the default 280 s |
| `OPENCODE_KIMI_MODEL` | `kimi-k3.1-pro` | Kimi default in Custom |
| `OPENCODE_KIMI_K3_MODEL` | `kimi-k3` | Expert solver and reconciler, Max only |
| `OPENCODE_MIMO_MODEL` | `mimo-v2.6-flash` | OpenCode Zen's free tier; Zen lists it as `mimo-v2.6-flash-free`, which the Go gateway rejects |
| `OPENCODE_MIMO_PRO_MODEL` | `mimo-v2.6-pro` | MiMo's "V2.6 Pro" pick (since 17 October 2026), the China tier's judge: right on the pipe bifurcation in 453 s, and the most thorough verdict on it in 541 s |
| `OPENCODE_MINIMAX_MODEL` | `minimax-m4` | OpenCode Go only |
| `OPENCODE_MUSE_MODEL` | `muse-ember-1.1` | OpenCode Go Responses. Visualize and Diagrams always use the code default. |
| `OPENCODE_HAIKU_MODEL` | `claude-haiku-5-5` | Served on the Anthropic Messages API only (the `messages` dialect) |
| `OPENCODE_QWEN_MODEL` | `qwen3.7-plus` | The China tier's third solver (since 17 October 2026), on the `messages` dialect like Haiku, floored at `high`. `qwen3.8-flash`, the cheaper sibling, got the pipe bifurcation wrong in 604 s |
| `OPENCODE_GLM_MODEL` | `glm-5.3-flash` | The China tier's first reader (since 17 October 2026); reads diagrams, but never solves |
| `OPENCODE_BASE_URL` | `https://opencode.ai/zen/go/v1` | Endpoint override |
| `OPENCODE_GEMINI_MODEL` | `gemini-4-argon` | Argon on OpenCode Go |
| `OPENCODE_GEMINI_BASE_URL` | `https://opencode.ai/inference/go/google/v1beta` | Argon GenerateContent base |
| `POE_CHATGPT_MODEL` | `gpt-5.4` | Poe bot handle |
| `POE_CLAUDE_MODEL` | `claude-opus-4.8` | Poe bot handle |
| `POE_GEMINI_MODEL` | `gemini-3.1-pro` | Poe bot handle |
| `GOOGLE_GEMINI_MODEL` | `gemini-4-hydrogen,gemini-3.8-flash` | Gemini's first pick, 4 Hydrogen (variant key `flash`): a model chain on Vertex AI. Gemini 4 Hydrogen since 14 November 2026 (the owner's call) - $1.50 / $7.50 per 1M tokens to 3.8 Flash's $0.75 / $3.75; it read the beam diagram right in 2-3 s and solved it right at `high` in 30 s |
| `GOOGLE_GEMINI_PRO_MODEL` | `gemini-4-neon,gemini-3.1-pro-preview` | Vertex primary and backup projects use this chain for `pro` |
| `INTERPRET_CHATGPT_MODEL` / `INTERPRET_GEMINI_MODEL` / `INTERPRET_CLAUDE_MODEL` | `gpt-6-luna` / `gemini-4-hydrogen,gemini-3.8-flash` / `claude-opus-4.8` | Pinned routes for the interpretation pass; ChatGPT is an OpenCode Go id, Gemini a Google chain, Claude a Poe bot |
| `POE_BASE_URL` | `https://api.poe.com/v1` | The Worker adds the appropriate protocol path. Older overrides ending in `/responses` are accepted. |
| `GOOGLE_BASE_URL` / `GOOGLE_BACKUP_BASE_URL` | `https://aiplatform.googleapis.com/v1/publishers/google` | Production uses a secret for each global project endpoint, `https://aiplatform.googleapis.com/v1/projects/<project number>/locations/global/publishers/google`. |
| `NO_STREAM` | *(empty)* | Providers that skip upstream streaming. Was `deepseek` on the free plan: DeepSeek streams its reasoning token by token, which that plan billed as CPU and killed mid-solve (2,010 ms → `exceededCpu`); non-streamed the same solve costs 13 ms. Only for models that finish inside OpenCode's ~100–120 s idle cut. Cleared on Workers Paid. (`POE_NO_STREAM`, its old name, is no longer read) |

The assignment is always sent as images, so **every model here must be vision-capable**. A text-only model does not necessarily fail: some answer "I cannot view the image" and then invent a plausible solution, which is worse. Verify vision before changing a model id.

Poe bot handles change over time. List the ones your key can actually see with:

```bash
curl -H "Authorization: Bearer $POE_API_KEY" https://api.poe.com/v1/models
```

### MiniMax M4

All MiniMax tasks use OpenCode Go. The Worker ignores a legacy direct API key, URL or channel override. Without an OpenCode Go key, MiniMax is unavailable.

### Gemini's channel

Gemini solves, reads and judges on Google Vertex AI by default (`GOOGLE_API_KEY`, a Google Cloud key; 4 Hydrogen or 4 Neon as picked - the third pick, 4 Argon, runs on OpenCode Go instead, on the subscription), with a **backup key** (`GOOGLE_BACKUP_API_KEY`, channel `google-backup`, since 1 October 2026): the owner's second Vertex AI key, from another Google Cloud project with its own credit. When the first key is **refused** - its credit ran out (403 billing, 429 quota), the key was revoked or deleted (400 "API key not valid") - or Vertex **stops answering** after its retry, the Worker moves that task to the backup key by itself and the tab says so: "Gemini (via Google Vertex AI) refused the account (HTTP 403: This API method requires billing to be enabled…) - its plan or credit may have run out. Trying Gemini (via Google Vertex AI, backup key)…". It covers the Flash and Pro picks and the interpretation pass alike, with the same model (`BACKUP_CHANNELS` in `worker/channels.ts`). Without `GOOGLE_API_KEY` Gemini runs on the backup alone; without `GOOGLE_BACKUP_API_KEY` there is no backup. The backup only helps with credit if its project bills to a different billing account. An AI Studio key ("AIza…") can be the backup too, with `GOOGLE_BACKUP_BASE_URL=https://generativelanguage.googleapis.com/v1beta` - AI Studio names the models alike - but on the free tier it has no quota for Pro. Both of the owner's keys are `AQ.` keys (Vertex AI Studio in the Cloud console): AI Studio's endpoint blocks them (`API_KEY_SERVICE_BLOCKED`). Verified with a stand-in Google on 1 October 2026: a 403 billing refusal, a 429 quota refusal and a 400 invalid key each moved Flash, Pro and the reader to the backup at once, with the backup key and the same model; a 503 moved it after the retry. Then for real: with the stand-in refusing the first key, the owner's backup key solved the beam on Vertex AI with `gemini-3.8-flash` in 21.8 s.

To move Gemini to Poe's `gemini-3.1-pro` (Pro, paid on Poe):

```
GEMINI_CHANNEL=poe
```

Without either Google key, the interpretation pass moves a Gemini reader to Poe by itself (`interpretOverride`); as a judge it shows as unavailable until a Google key is back or `GEMINI_CHANNEL=poe` is set. Either way the dialect, schema translation (Gemini's `responseSchema` rejects `additionalProperties`), and thinking-level mapping are handled in `worker/channels.ts`.

### Adding a channel to a provider

Add an entry under that provider in `ROUTES` (`worker/channels.ts`) naming the dialect, key var, model var, and endpoint, and add those vars to `WorkerEnv`. A new account also needs a `ChannelKey` in `shared/providers.ts`. To make it the default, put it in `DEFAULT_CHANNELS`. If it speaks an existing dialect, that is all.

## Development

```bash
npm install
npm run dev        # Vite dev server + Worker in workerd, with HMR (Generate PDF uses Cloudflare's browser: npx wrangler login first)
npx wrangler d1 migrations apply civilsolve-usage --local   # once, and after a new migration: the local usage-log table
npm run check      # tsc --noEmit for both the SPA and the worker
npm run test:models  # routing, variants, presets and defaults
npm run test:jobs    # TaskJob alarm dispatch, Stop, retention, the usage log
npm run build      # production build (dist/client + worker bundle)
npm run preview    # serve the production build locally
```

Test the API directly:

```bash
curl http://localhost:5173/api/health
```

```bash
curl -N -X POST http://localhost:5173/api/solve/claude -H "content-type: application/json" -d '{"images":["data:image/jpeg;base64,..."],"notes":"","effort":"low"}'
```

## Deployment

```bash
npx wrangler login
npx wrangler secret put POE_API_KEY
npx wrangler secret put GOOGLE_BASE_URL          # each Google key's project, global location (Gemini 4)
npx wrangler secret put GOOGLE_BACKUP_BASE_URL
npx wrangler secret put OPENAI_API_KEY      # GPT-6.2 Sol and GPT-6.3 Astra
npm run deploy     # vite build, then the D1 migrations (the usage log), then wrangler deploy
```

The app deploys to `https://civilsolve.<account>.workers.dev`.

### Rate limiting

The model-calling routes are limited by the `TASK_LIMITER` binding (Workers Rate Limiting, `ratelimits` in `wrangler.jsonc`): 20 solve, interpret and judge requests per client IP (`cf-connecting-ip`) per minute, counted per Cloudflare location. A whole run with every option on is about a dozen, so this only stops a runaway client or script; people on one shared network share the limit. Past it the request gets `429` and the tab says to wait a minute. The period can only be 10 or 60 seconds. Re-attaching to a job (`GET /api/jobs/:id`) and cancelling one are not counted - they call no model.

**There is no sign-in yet: anyone with the URL can use the app and spend the provider subscriptions.** Cloudflare Access sign-in is built - the Worker verifies the Access token on every `/api/*` request and fails closed without one, and the rate limit is then keyed per user rather than per IP - and parked on the `access-sign-in` branch until Access is set up in the Zero Trust dashboard. Merge that branch then; its README has the setup steps. Deploying it before Access is set up closes the API to everyone.

The account is on **Workers Paid** ($5/month) since 22 September 2026, which raises CPU per invocation from 10 ms to 30 s (the default; `limits.cpu_ms` in `wrangler.jsonc` goes to 5 min). Measured on production the same day: MiMo streamed B.8 1,424 ms `ok`; DeepSeek streamed B.8 3,201 ms `ok` in 77 s (the free plan killed it at 63 s); DeepSeek as interpretation judge 1,906 ms `ok`. Nothing else in the plan matters here: a solve is at most 5 requests, static assets are unlimited, and the immediate SSE headers + heartbeats keep long solves alive. Everything below this line was written against the free plan and is kept because it explains why the code was shaped the way it was — the single-choice picker, the sequential interpretation pass, `NO_STREAM`, all since relaxed — and what to re-enable if the account ever drops back.

**Piping the provider stream is I/O-wait, but the upload is not.** Each selected provider gets its own copy of the images. The Worker parses that JSON body to validate it, the task's `TaskJob` parses it again to run it, and every attempt re-serializes it into the upstream request — several full passes over several megabytes, all of it counted as CPU. That is why the body cap is enforced early and why the browser blocks oversized batches before sending. If you raise `MAX_IMAGES` or `MAX_BODY_BYTES` in `shared/stream-protocol.ts`, measure CPU time per invocation before assuming it still fits.

Deduplicating the N uploads by storing them is ruled out by design (see `AGENTS.md`). A single fan-out request - one upload, one Worker handing the images to several jobs, held in memory only - would not break that rule, but it has not been built, so for now the lever is payload size, not request count.

**Every ticked provider runs at once** (`SOLVE_CONCURRENCY` in `use-solve.ts`, 4 — the most the cross-check can grade). The picker was single-choice on the free plan: there each per-token stream (the OpenCode Go routes) draws roughly 300–1800 ms of CPU for its whole duration — versus ~20–50 ms for a Poe-buffered route — and the plan's CPU budget is a rolling, account-wide allowance, so running several heavy streams together, or back-to-back, drains it and the runtime kills a stream mid-flight (the client shows it ended unexpectedly). One at a time kept every solve inside the budget. A stream that is still killed retries once automatically.

**Streaming a thinking model costs CPU the free plan meters.** The runtime charges per upstream chunk read, and per-token streams from OpenCode Go arrive as thousands of tiny chunks — roughly 330–500 ms of CPU per solve for those routes, against ~20–50 ms for Poe routes that buffer upstream. A single five-provider solve (~900 ms total) completes on the free plan when spaced out; back-to-back solves or the interpretation pass on top can exceed the plan's refilling budget, in which case the affected tab shows "ended unexpectedly, please try again". Nothing in the Worker's JavaScript can reduce this further (see `AGENTS.md` for the measurements); the fixes are Workers Paid, fewer providers per solve, or lower thinking on the OpenCode routes.

### Usage log

Since 18 October 2026 (the owner's request) the Worker logs who uses the app and how, in the D1 database `civilsolve-usage` (binding `USAGE`, `worker/usage.ts`, table from `migrations/0001_usage_log.sql`). One row per **task** - each solution, reading step, cross-check, set of study notes, question about a solution and answer comparison - written when it starts (`running`) and completed when it ends; one per **PDF** asked for; and one per request **turned away** (`rate-limited`, or `rejected` with the reason). A task's row records:

- **when** (`started_at`, `ended_at`, `duration_ms` - ms since the epoch, UTC) and **who** (`ip`, `country` - the client IP and country Cloudflare saw);
- **which question**: `question`, the first 16 hex digits of a SHA-256 over its pages - the readings, solutions, cross-check, notes and questions of one run share it, so `count(DISTINCT question)` counts questions - and `pages` / `notes_pages`;
- **which part**: `kind` (`solve`, `interpret`, `judge`, `study`, `ask`, `align`, `pdf`) and `detail` (a reading step: `read`, `reconcile`, `revise`; study notes: `approach`, `explain`; a PDF: `cache`, `kept` or `made`), `revision` (1 for a re-generation), `solutions` (how many a cross-check or notes request was given);
- **which model**: `provider`, `variant`, `effort`, and - once it ends - the `model`, `channel` and thinking level of the last attempt, and **`model_calls`**: every upstream request it made, retries and fallbacks included (`TaskOutcome` from `runTask`);
- **how it ended**: `outcome` (`done`, `error`, `timeout`, `cancelled`) and the start of the `error`.

Never the pages, notes, prompts, readings or answers. Rows are kept for good, IP addresses included (the owner's call); delete by hand if ever needed. A log write that fails is reported in the Worker's logs and never fails or delays a task. A job's row carries the client IP because the Worker hands it to the job in `x-usage-ip` / `x-usage-country` headers - set by the Worker only; a job cannot be reached from a browser. A task lost with its Durable Object (a reset mid-run) stays `running`.

**The usage page** (since 19 October 2026, the owner's request): open `https://civilsolve.<account>.workers.dev/admin/usage`. It shows the totals for a range (last 24 hours, 7, 30 or 90 days, everything), each Hong Kong day, each IP (most model calls first), each part of the page and model (tasks, model calls, done, failed, stopped, average time) and the latest 200 rows; tap an IP or a question to see only its rows. Each of the latest rows links to what the server already keeps, and only while it does - nothing is copied or stored for it (since 19 October 2026, the owner's request): **View** opens the task's answer - the solution, reading, verdict, notes, answer to a question or comparison - read from its job (`GET /api/jobs/:id`) for 24 hours after it finished (`components/usage/answer-viewer.tsx`), and **PDF** opens the PDF the student had made, from R2 (`GET /api/pdf/:id?existing`, which never makes one). **Pages** opens the question's pages and lecture notes while the server keeps them (`components/usage/question-viewer.tsx`, `GET /api/admin/question/:question` and `/:question/:page`), with whether they are kept for good or when they go; the answer window links to them too. `src/pages/usage-page.tsx`, lazy-loaded by `App.tsx` on that path only, reads `GET /api/admin/usage?days=&ip=&question=` (`worker/usage-report.ts`, one D1 batch). It needs no password - the owner's call: anyone who has the link can read the log, students' IP addresses included. The page asks search engines not to index it and the API never caches its answer, but that is all that keeps it private; Cloudflare Access (the parked `access-sign-in` branch) or a password would close it.

Or read it in the Cloudflare dashboard: **Storage & databases → D1 → `civilsolve-usage` → Console**, or `npx wrangler d1 execute civilsolve-usage --remote --command "..."` (`npx.cmd` in PowerShell). Times below are Hong Kong time (`'+8 hours'`).

Questions, users and model calls per day:

```sql
SELECT date(started_at / 1000, 'unixepoch', '+8 hours') AS day,
       count(DISTINCT question) AS questions,
       count(DISTINCT ip) AS users,
       count(*) AS tasks,
       sum(model_calls) AS model_calls
FROM usage_log
WHERE kind != 'pdf'
GROUP BY day ORDER BY day DESC;
```

Each IP over the last 30 days:

```sql
SELECT ip, country,
       count(DISTINCT question) AS questions,
       count(*) AS tasks,
       sum(model_calls) AS model_calls,
       sum(outcome = 'rate-limited') AS rate_limited,
       datetime(max(started_at) / 1000, 'unixepoch', '+8 hours') AS last_seen
FROM usage_log
WHERE started_at > (strftime('%s', 'now') - 30 * 86400) * 1000
GROUP BY ip, country ORDER BY model_calls DESC;
```

Model calls by part of the page and model:

```sql
SELECT kind, detail, provider, variant, model,
       count(*) AS tasks,
       sum(model_calls) AS model_calls,
       sum(outcome = 'done') AS done,
       sum(outcome IN ('error', 'timeout')) AS failed,
       round(avg(duration_ms) / 1000.0) AS avg_seconds
FROM usage_log
WHERE kind != 'pdf' AND outcome NOT IN ('rejected', 'rate-limited')
GROUP BY kind, detail, provider, variant, model
ORDER BY model_calls DESC;
```

Everything asked about one question (its fingerprint from the queries above):

```sql
SELECT datetime(started_at / 1000, 'unixepoch', '+8 hours') AS at,
       ip, kind, detail, provider, variant, model, model_calls, outcome, duration_ms, error
FROM usage_log
WHERE question = '0123456789abcdef'
ORDER BY started_at;
```

### Course guides

A course **method guide** (since 14 November 2026, the owner's request): the methods, code of practice, symbols, factor and table values and solution layout one course's lecture notes teach, distilled once from the notes into 27,000-32,000 characters of Markdown (steelwork and temporary works on 14 November 2026, geotechnical on 15 November; steelwork and temporary works revised on 15 November against the lecturer's tutorial solutions and worked past-paper answers) - read once, so the notes are never sent with each question. For a request whose `subject` has one, `applyCourseGuide` (`worker/course-guides.ts`) puts it **first** in the instructions of a solve, a cross-check, study notes and a question about a solution (`GUIDED_KINDS`), with `courseGuideInstructions` (`shared/prompt.ts`) telling each role what to do with it: solve with the course's method, grade a departure from it as an error when it changes the result, explain with it. One identical prefix for every kind of task, so a model called several times on a run starts each call the same way - which the vendors' prompt caching can reuse. Each such task's status log opens with "Following the <subject> course method guide."

The guides are **not in this repository** - it is public, and they come from the university's lecture notes. They live in `course-guides/<subject>.md` on the owner's machine (gitignored) and in R2, in the `PDFS` bucket under `course-guides/<subject>.md`:

```bash
npm run guides:upload          # production bucket (npx wrangler login first)
```

```bash
npm run guides:upload:local    # the dev server's local bucket
```

Each isolate keeps a guide it read for 5 minutes (`GUIDE_CACHE_MS`), so a replaced guide is in use within that. A subject with no guide in R2 (Other, always) gets none, and nothing fails: R2 that cannot be read, or a missing binding, leaves the task as it was. A guide past `MAX_GUIDE_CHARS` (40,000) is cut. The per-question **Lecture Notes** upload on the form still works alongside, for material the guide does not hold.

### Question pages

Since 19 October 2026 (the owner's request; until then uploads were never stored) the server keeps each question's pages and the lecture notes sent with them (`worker/questions.ts`). When a task starts, its `TaskJob` writes them to the R2 bucket `civilsolve-pdfs` under `question/<fingerprint>/` - `p01.jpg`, `p02.jpg`... for the question, `n01.jpg`... for the notes, decoded from the request's data URLs - once per question: the fingerprint is the usage log's, and a **`QuestionStore`** Durable Object per question (binding `QUESTIONS`, migration `v3`) hands the write to one task, the pages and the notes apart, so the three solvers of a run, or a reading sent without the notes and a solve sent with them, store one copy. The job's own storage keeps only the fingerprint. **How long**: the `QuestionStore`'s alarm deletes the pages `QUESTION_RETENTION_MS` - 24 hours plus the longest a task can run - after the question's last task started, so as long as its answers; when a PDF of one of its answers is made and kept in R2, `GET /api/pdf/:id` calls `keep()` and the pages are kept for good with it, their bytes counted against `PdfBudget`'s 9 GB. A page is a downscaled JPEG, typically 50-500 KB. Writing is best effort: a failure is logged and never touches the task. The owner sees them on the usage page, which has no password (the owner's call) - so anyone with that link can see the pages students uploaded, names or student numbers on them included.

## Upload support

Accepted: JPEG, PNG, WebP, GIF, PDF. HEIC/HEIF/TIFF are no longer accepted (the old server normalized them with ImageMagick; browsers cannot decode them on a canvas). iOS converts HEIC to JPEG automatically when picking photos, so iPhone uploads still work.

**PDFs: every page is sent, or the pages you choose.** When a PDF is added, the form reads its page count and shows it on the file's card, with a field for the pages to send (`1-3, 5`, `8-`; empty means every page). Each image counts one page, and one request carries at most 16 (`MAX_IMAGES`); past that the form says how many pages it has and will not solve until you choose. Until 26 September 2026 every PDF was cut to its first 8 pages without a word, so a 12-page paper lost its last four while the models answered the rest as if that were all. Lecture-notes PDFs are handled separately (`pdfToNotesPayload`): text pages are sent as text, and at most 8 image pages.

## Provider output safety

Provider responses can be messy despite `strict: true`. The pipeline in `shared/solution.ts` handles: control-character stripping, alternate JSON field names, `problems[]`-array shapes (every problem kept under its own heading, with steps, givens and formulas accepted as lists or objects - a whole exam paper comes back this way from models that ignore the schema), `<think>` reasoning left in the content, JSON-blob-inside-a-field repair, plain-text synthesis, LaTeX fence stripping, LaTeX-body-preferred display repair, labels such as "Given:" moved onto a line of their own only when they are run into a sentence (never out of a bullet or a bold), LaTeX commands whose backslash a JSON escape swallowed (`\rho` read as a carriage return and "ho" - `restoreSwallowedCommands`), and line breaks escaped twice (`\\n` in the JSON, which showed on the page as a literal "\n" with the lines run into one paragraph - `fixEscapedNewlines`, which leaves `\nu`, `\neq` and LaTeX's `\\` alone). A provider failure only fails that provider's tab.

Model output is also **untrusted input** — the uploaded images are user-supplied, so anything in them can steer what a model writes. Rendered markdown is sanitized with DOMPurify before it reaches the DOM (`src/lib/math-markdown.ts`), and with `HTMLRewriter` before the PDF browser gets it (`worker/pdf.ts`, which also runs that browser with JavaScript off and fetching nothing but KaTeX - by the document's own Content-Security-Policy, `PDF_CSP`); KaTeX output is spliced in afterwards from placeholders (`shared/markdown.ts`) so the sanitizer never mangles generated math.

A **Visualize board** is model-written HTML and JavaScript that has to run, so it is not sanitized but contained (`src/lib/board-document.ts`, `components/solve/board-viewer.tsx`): it runs only as the `srcdoc` of an iframe sandboxed with `allow-scripts` and nothing else - no same origin, so it cannot read the page's localStorage (the job ids), IndexedDB (the history, the uploads) or cookies, and no popups, forms, dialogs or top navigation. The document wrapped round it opens with a Content-Security-Policy (`BOARD_CSP`): scripts, styles and fonts from `cdn.jsdelivr.net` (and Google Fonts) only, `connect-src 'none'`, images only from `data:`/`blob:`, no nested frames - a policy set first can be tightened by the board but never loosened. A second load of the frame (the board navigating itself) takes it down. Then a bridge script, ahead of the board's code, reports script errors with their line in the board's own HTML, resources that failed, what the policy blocked, an empty board and content wider than the frame, which the page lists under the board and "Fix this board" sends back to DeepSeek. Verified in the browser on 19 October 2026 with a hostile test board: localStorage, `parent.document` and `document.cookie` threw `SecurityError`, `window.open` returned null, top navigation threw, a `fetch` and an image from another host were blocked and reported, and the error came back as "line 11 of the board's HTML". Board HTML is never put in the page's own DOM, the PDF or "Print instead". **Text size** (24 October 2026, the owner: on a computer the labels came out too large): an SVG drawing scaled with the column, so a 520-unit diagram filled a 700 px column at 1.35 times and its 16-unit labels sat over its arrows, and a narrower `viewBox` made them larger still. The bridge now shows each drawing (an `svg` with a `viewBox` at least 160 units wide, not nested) at most one pixel per unit, centred (`fit`: `max-width` from the `viewBox`, auto side margins), and still smaller in a narrower column; the prompt (`SANDBOX_RULES`) tells the model so and asks for a 480 to 560-unit `viewBox` with 14 to 16-unit labels. SVG text also gets a halo of the background (`paint-order: stroke`, at no specificity, so a board's own styles win), so a label crossing a line still reads.

## Maintenance rules

- Keep provider keys server-side only. No key ever reaches the client, and no key ever goes in a URL or query string.
- Keep `/api/solve/:provider` streaming — the immediate SSE response is what makes long solves survivable on Workers.
- Do not turn one provider's failure into a whole-solve failure.
- Keep `delta` events limited to visible output; never forward reasoning/thinking fragments.
- Keep rendered model output sanitized before it hits `dangerouslySetInnerHTML`.
- Keep Visualize boards in their sandboxed iframe (`allow-scripts` only, the CSP first in the document); never render board HTML anywhere else.
- Map thinking effort per route. Never send one enum to every model.
- Update this README whenever architecture, provider behavior, deployment, or error handling changes.
