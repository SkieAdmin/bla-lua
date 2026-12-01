/**
 * Rough LLM token estimate for source text.
 *
 * Real tokenizers differ between models, so this is a heuristic calibrated to
 * the usual BPE behaviour: common words are cheap, random identifiers and
 * digit runs are expensive, escape sequences cost about two tokens each.
 * Use it to compare files, not as a bill.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  const re = /([A-Za-z]+)|(\d+)|(\\\d{1,3})|([ \t]+)|(\r\n|\n|\r)|([\x80-\xff]+)|(.)/gs;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] !== undefined) {
      const w = m[1];
      const vowels = (w.match(/[aeiouAEIOU]/g) ?? []).length;
      const caseFlips = (w.match(/[a-z][A-Z]|[A-Z][a-z]/g) ?? []).length;
      const wordLike = vowels / w.length >= 0.2 && caseFlips <= Math.max(1, w.length / 5);
      tokens += Math.ceil(w.length / (wordLike ? 4.5 : 2.2));
    } else if (m[2] !== undefined) tokens += Math.ceil(m[2].length / 3);
    else if (m[3] !== undefined) tokens += 2;
    else if (m[4] !== undefined) tokens += m[4].length > 4 ? 1 : 0.25;
    else if (m[5] !== undefined) tokens += 0.5;
    else if (m[6] !== undefined) tokens += m[6].length;
    else tokens += 1;
  }
  return Math.round(tokens);
}

/** Context window sizes used for the "does it fit" line of reports. */
export const CONTEXT_WINDOWS = [128_000, 200_000, 1_000_000] as const;
