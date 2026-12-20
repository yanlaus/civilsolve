import type { ProviderKey } from "../../shared/providers";
import type { SolveRequestBody } from "../../shared/stream-protocol";

/** Only Astra is eligible for independent checking. Old paired runs keep their history. */
export function isFlagship(providers: readonly ProviderKey[]) {
  return providers.length === 1 && providers[0] === "astra";
}

/** Explicitly allow-list the evidence for a fresh calculation. Never spread
 * a solve body here because it can contain the entire confirmed reading. */
export function examinerRequest(body: SolveRequestBody): SolveRequestBody {
  return {
    role: "examiner",
    images: body.images,
    notes: body.notes,
    effort: "high",
    referenceImages: body.referenceImages,
    referenceText: body.referenceText,
    subject: body.subject,
    corrections: body.corrections,
  };
}

/** Only the student's changed lines accompany the original pages. */
export function readingEdits(original: string, confirmed: string, instructions?: string) {
  const unchanged = new Set(original.split("\n").map((line) => line.trim()));
  return [instructions, ...confirmed.split("\n").filter((line) => !unchanged.has(line.trim()))]
    .filter(Boolean).join("\n").trim();
}
