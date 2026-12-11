/**
 * One normalisation for list, check, import, and the closing look.
 * The owner accepted this order: compatibility decomposition, combining
 * marks removed, `đ` mapped to `d`, lower case, then every run of
 * punctuation or whitespace becomes one space, then trim.
 *
 * `đ` has no compatibility decomposition, and its upper case would become
 * `đ` only after lower case, so both cases are mapped before that step.
 * Otherwise `Đ` and `d` would stay two spellings.
 */
export function normaliseLegacyText(value: string): string {
  const decomposed = value.normalize('NFKD').replace(/\p{M}/gu, '')
  const letters = decomposed.replace(/đ/giu, 'd').toLowerCase()
  return letters.replace(/[\p{P}\s]+/gu, ' ').trim()
}
