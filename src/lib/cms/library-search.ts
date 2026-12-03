/**
 * A second spelling to search when a query mixes digits and letters, where a zero and a letter O are easy to swap:
 * the bourbon is "2XO", and "2X0" found one misnamed file out of two dozen. Zeros become o's and o's become zeros
 * inside such a word; the caller searches both and merges. Returns null when there is nothing to swap.
 */
export function zeroOhVariant(query: string): string | null {
  let changed = false;
  const variant = query.split(/(\s+)/).map(word => {
    if (!/\d/.test(word) || !/[a-z]/i.test(word) || !/[0o]/i.test(word) || word.length > 12) return word;
    changed = true;
    return word.replace(/[0oO]/g, ch => ch === "0" ? "o" : "0");
  }).join("");
  return changed ? variant : null;
}
