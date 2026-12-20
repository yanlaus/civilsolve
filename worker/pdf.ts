// Solutions as PDF files, made on the server (29 September 2026, the owner's
// call: "Generate PDF" replaced the browser's print dialog, which on an
// iPhone was a trip through the share sheet). GET /api/pdf/:jobId renders
// the answer a job stored - a solution, the verdict's verified final answer,
// or study notes (since 30 September 2026) - with the same Markdown + KaTeX
// pipeline as the page
// (shared/markdown.ts), then Cloudflare's headless Chrome (Browser
// Rendering, the BROWSER binding) prints it to A4.
//
// A PDF someone asked for is kept for good, in R2 (the PDFS bucket), from
// 30 September 2026 - the owner's call: the link keeps working after the
// job's answer is deleted (24 hours), and opening it again costs no browser
// time. Nothing is made, or stored, until someone taps Generate PDF; the
// uploaded images are still never stored. Past PDF_STORE_BYTES the PDF is
// still made, but only the edge cache keeps it, for as long as the answer.
// The Cache API does nothing on workers.dev, only on custom domains.
//
// Model output is untrusted. The HTML is built here and handed to the
// browser with setContent, never loaded from a URL: it is sanitized with
// HTMLRewriter, the page runs with JavaScript off, and its Content-Security-
// Policy refuses every request but the KaTeX stylesheet and its fonts - so
// the worst a hostile answer can do is change how its own PDF looks. (Request
// interception refused them until 31 October 2026: a font Chrome asked for
// twice was left paused the second time, the page never went idle, and long
// solutions - more formulas, more fonts - failed with a timeout.)
//
// Cost: Workers Paid includes 10 browser hours a month and bills US$0.09
// an hour beyond. PdfBudget counts the browser time each month and refuses
// past PDF_MONTHLY_MS, below the included hours, so this never bills.

import puppeteer from "@cloudflare/puppeteer";
import { DurableObject } from "cloudflare:workers";
import katex from "katex";
import { solutionFileName } from "../shared/file-names";
import type { JudgementResult } from "../shared/judgement";
import { renderInlineMath, renderMarkdownWith } from "../shared/markdown";
import type { ProviderArtifact } from "../shared/solution";
import {
  isStudyKind,
  splitStudyParts,
  STUDY_TITLES,
  studyHtml,
  type StudyKind,
  type StudyResult,
} from "../shared/study";

/** Browser time allowed per calendar month (UTC): 9 of the 10 included hours. */
export const PDF_MONTHLY_MS = 9 * 60 * 60 * 1000;

/**
 * PDFs kept in R2, in bytes: 9 of the 10 GB-month R2 includes free, so the
 * bucket never bills. Past it new PDFs are not stored (see above).
 */
export const PDF_STORE_BYTES = 9 * 1000 ** 3;

/** Where a job's PDF lives in the bucket. */
export function pdfKey(jobId: string) {
  return `pdf/${jobId}.pdf`;
}

/** KaTeX's stylesheet and fonts, the one thing the page may fetch. */
const KATEX_BASE = `https://cdn.jsdelivr.net/npm/katex@${katex.version}/dist/`;

/** What the PDF's page may load: KaTeX's stylesheet and fonts, and nothing else. */
const PDF_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://cdn.jsdelivr.net",
  "font-src https://cdn.jsdelivr.net data:",
  "img-src data:",
].join("; ");

/**
 * Browser time used this month, and the bytes of PDF kept in R2, in one
 * Durable Object for the account. Each PDF asks before it launches a browser
 * and reports what it took after, and asks before it is stored. PDFs are
 * never deleted by the app; one deleted by hand in the dashboard stays
 * counted, which errs on the safe side.
 */
export class PdfBudget extends DurableObject {
  private async usage() {
    const month = new Date().toISOString().slice(0, 7);
    const stored = await this.ctx.storage.get<{ month: string; ms: number }>("usage");
    return { month, ms: stored?.month === month ? stored.ms : 0 };
  }

  /** Whether another PDF fits in this month's allowance. */
  async allowed(): Promise<boolean> {
    return (await this.usage()).ms < PDF_MONTHLY_MS;
  }

  /** Adds one PDF's browser time; returns the month's total. */
  async add(ms: number): Promise<number> {
    const { month, ms: used } = await this.usage();
    const total = used + Math.max(0, Math.round(ms));
    await this.ctx.storage.put("usage", { month, ms: total });
    return total;
  }

  /** Whether a PDF of `bytes` still fits under PDF_STORE_BYTES. */
  async canStore(bytes: number): Promise<boolean> {
    const stored = (await this.ctx.storage.get<number>("storedBytes")) ?? 0;
    return stored + bytes <= PDF_STORE_BYTES;
  }

  /** Counts a PDF just stored; returns the total kept. */
  async addStored(bytes: number): Promise<number> {
    const total = ((await this.ctx.storage.get<number>("storedBytes")) ?? 0) + Math.max(0, bytes);
    await this.ctx.storage.put("storedBytes", total);
    return total;
  }
}

/** What a PDF is made of: a solver's solution, the verdict's verified answer, or study notes. */
export type PdfContent =
  | { kind: "solution"; solution: ProviderArtifact }
  | { kind: "verdict"; judgement: JudgementResult }
  | { kind: "study"; studyKind: StudyKind; study: StudyResult };

/** The PDF a job's stored final event makes, if any. */
export function pdfContentOf(terminal: unknown): PdfContent | null {
  if (!terminal || typeof terminal !== "object") return null;
  const event = terminal as Record<string, unknown>;
  if (event.type !== "done") return null;
  const solution = event.solution as ProviderArtifact | undefined;
  if (solution && typeof solution === "object" && typeof solution.stepByStep === "string") {
    return { kind: "solution", solution };
  }
  const judgement = event.judgement as JudgementResult | undefined;
  if (judgement && typeof judgement === "object" && judgement.final_answer) {
    return { kind: "verdict", judgement };
  }
  const study = event.study as StudyResult | undefined;
  if (study && typeof study === "object" && typeof study.guide === "string" && study.guide.trim()) {
    // Notes stored before the kind was: the approach notes are the ones
    // that cut into their parts.
    const studyKind = isStudyKind(event.kind)
      ? event.kind
      : splitStudyParts(study.guide, "approach")
        ? "approach"
        : "explain";
    return { kind: "study", studyKind, study };
  }
  return null;
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The PDF's title, which is also its file name. */
export function pdfTitle(content: PdfContent) {
  if (content.kind === "study") return STUDY_TITLES[content.studyKind].title;
  return content.kind === "solution" ? content.solution.title || "Solution"
    : content.judgement.checks ? "Independent check" : "Verified final answer";
}

/**
 * The PDF's file name. A solution - a solver's, or the cross-check's
 * verified one - is named by its date, model, problem and "Solution"
 * (shared/file-names.ts; 19 October 2026, the owner's request): `made` is
 * when the answer was made and by which model, and, for the verdict, which
 * has no title of its own, the problem the page says it is about. Study
 * notes keep their kind's name.
 */
export function pdfFileName(content: PdfContent, made: { at: number; model?: string; problem?: string }) {
  if (content.kind !== "study") {
    const problem = content.kind === "solution" ? content.solution.title : made.problem;
    return `${solutionFileName({ at: made.at, model: made.model, problem })}.pdf`;
  }
  const slug = pdfTitle(content)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "solution"}.pdf`;
}

/**
 * Model-written HTML with everything that could run, load or submit taken
 * out: scripts, styles, frames, embeds, forms, images, links' targets and
 * every on* handler. KaTeX's own markup (spans, SVG, MathML, inline styles)
 * passes untouched.
 */
async function sanitizeHtml(html: string) {
  const removed =
    "script, style, link, meta, base, iframe, frame, frameset, object, embed, applet, form, input, button, textarea, select, option, noscript, template, img, picture, source, video, audio, track, canvas";
  return new HTMLRewriter()
    .on(removed, {
      element: (element) => {
        element.remove();
      },
    })
    .on("*", {
      element: (element) => {
        for (const [name] of [...element.attributes]) {
          if (/^on/i.test(name) || /^(href|src|srcset|action|formaction|xlink:href|background|poster|ping)$/i.test(name)) {
            element.removeAttribute(name);
          }
        }
      },
    })
    .transform(new Response(html))
    .text();
}

// The printed look of the page's old Save as PDF (styles.css, @media print),
// written out: there is no Tailwind here.
const PDF_CSS = `
@page { size: A4; }
html, body { background: #fff; }
body { margin: 0; color: #000; font-family: "Helvetica Neue", Helvetica, Arial, "Noto Sans CJK TC", "Noto Sans TC", sans-serif; font-size: 11pt; line-height: 1.55; }
h1 { font-size: 16pt; line-height: 1.3; border-bottom: 1.5pt solid #000; padding-bottom: 4pt; margin: 0 0 10pt; }
h2 { font-size: 13pt; margin: 14pt 0 5pt; break-after: avoid; }
h3, h4, h5 { font-size: 11.5pt; margin: 10pt 0 4pt; break-after: avoid; }
p { margin: 5pt 0; }
ul, ol { margin: 5pt 0; padding-left: 18pt; }
li { margin: 2pt 0; break-inside: avoid; }
code, pre { font-family: Menlo, Consolas, "DejaVu Sans Mono", monospace; font-size: 0.92em; }
pre { white-space: pre-wrap; break-inside: avoid; }
table { border-collapse: collapse; margin: 6pt 0; break-inside: avoid; }
th, td { border: 0.5pt solid #999; padding: 3pt 6pt; text-align: left; }
hr { border: 0; border-top: 0.5pt solid #999; margin: 10pt 0; }
.katex { font-size: 1.05em; }
.katex-display { margin: 4pt 0; break-inside: avoid; }
/* Each displayed equation comes in a paragraph of its own: without this a
   run of them was spaced like paragraphs of text. */
p:has(> .katex-display) { margin: 2pt 0; }
/* Study notes: the Chinese under each part, set off by a rule. */
.zh { margin: 4pt 0 12pt; padding-left: 9pt; border-left: 1.5pt solid #bbb; }
.zh-label { font-weight: normal; color: #444; }
`;

/** The whole document, sanitized, ready for the browser. */
export async function pdfDocument(content: PdfContent) {
  const render = (value: string, chinese = false) => renderMarkdownWith(value, { chinese }, (html) => html);
  const sections =
    content.kind === "study"
      ? [studyHtml(content.studyKind, content.study, render)]
      : content.kind === "solution"
        ? [
            // Escaped, with its formulas typeset (a title can hold $...$).
            `<h1>${renderInlineMath(pdfTitle(content))}</h1>`,
            "<h2>Interpreted Problem</h2>",
            render(content.solution.interpretedProblem),
            "<h2>Assumptions</h2>",
            render(content.solution.assumptions),
            "<h2>Solution</h2>",
            render(content.solution.stepByStep),
            "<h2>Final Answer</h2>",
            render(content.solution.finalAnswer),
            // The charts the question asks for: their key points (since 12
            // October 2026). Not the prompt for an AI that draws, such as
            // Gemini - that stays on the page (19 October 2026, the owner).
            ...(content.solution.diagrams?.length
              ? [
                  "<h2>Diagrams to draw</h2>",
                  ...content.solution.diagrams.flatMap((diagram) => [
                    `<h3>${renderInlineMath(diagram.title)}</h3>`,
                    render(diagram.description),
                  ]),
                ]
              : []),
          ]
        : [
            content.judgement.checks ? "<h1>Independent check</h1>" : "<h1>Verified final answer</h1>",
            ...(content.judgement.checks ? [render(content.judgement.assessments[0])] : []),
            render(content.judgement.final_answer),
            // The judge's full working behind it, since 14 October 2026.
            ...(content.judgement.verified_solution?.trim()
              ? ["<h2>Full solution</h2>", render(content.judgement.verified_solution)]
              : []),
          ];
  const body = await sanitizeHtml(sections.join("\n"));
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PDF_CSP}">`,
    `<title>${escapeHtml(pdfTitle(content))}</title>`,
    `<link rel="stylesheet" href="${KATEX_BASE}katex.min.css">`,
    `<style>${PDF_CSS}</style>`,
    `</head><body>${body}</body></html>`,
  ].join("\n");
}

/**
 * How long the browser waits for its next command before Cloudflare closes it
 * (1 minute by default). Laying out a long solution can take that long with no
 * command sent, so it gets the most there is; the browser is closed as soon as
 * the PDF is made either way, so this costs nothing unless the Worker dies.
 */
const BROWSER_KEEP_ALIVE_MS = 10 * 60 * 1000;

/** The most the page waits for KaTeX's fonts once the document has loaded. */
const FONT_WAIT_MS = 15_000;

/**
 * Prints `html` to an A4 PDF in a headless browser that runs no script and
 * fetches nothing but KaTeX. The browser is closed at once: its time is
 * what is billed.
 *
 * No time limit on the layout or the printing (31 October 2026, the owner's
 * request): with 20 s for the layout, a long solution failed with
 * "Navigation timeout of 20000 ms exceeded" - after 22 to 26 s, where a
 * short one takes 5 to 9 s - and printing had Puppeteer's 30 s.
 */
export async function printPdf(binding: Fetcher, html: string): Promise<Uint8Array> {
  const browser = await puppeteer.launch(binding, { keep_alive: BROWSER_KEEP_ALIVE_MS });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    // The document, with no time limit; then its fonts. KaTeX's fonts start
    // loading after "load" fires, so the page waits for the network to go
    // quiet - and prints anyway if it does not: Chrome's own network-idle
    // signal ("networkidle0") never came through `npm run dev`, and one
    // that does not come must not cost the student the PDF.
    await page.setContent(html, { waitUntil: "load", timeout: 0 });
    await page.waitForNetworkIdle({ idleTime: 500, timeout: FONT_WAIT_MS }).catch(() => {});
    const pdf = await page.pdf({
      timeout: 0,
      format: "A4",
      printBackground: false,
      margin: { top: "16mm", right: "15mm", bottom: "18mm", left: "15mm" },
      displayHeaderFooter: true,
      headerTemplate: "<div></div>",
      footerTemplate:
        '<div style="width:100%;font-size:8px;color:#666;text-align:center;font-family:Helvetica,Arial,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    return new Uint8Array(pdf);
  } finally {
    await browser.close().catch(() => {});
  }
}
