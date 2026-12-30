// Sona-chandi ka tola hisaab: 10 gram = 1 tola.
// Andar saara hisaab gram me hi rehta hai; tola sirf dikhane ke liye hai
// taaki rate aur bill total kabhi na bigde.
export const gramsToTola = (grams: number): number => grams / 10;
export const tolaToGrams = (tola: number): number => tola * 10;

// 15 gram -> "(1.5 tola)", 10 gram -> "(1 tola)", khaali/0 -> ""
export function formatTola(grams: number): string {
  if (!Number.isFinite(grams) || grams <= 0) return "";
  const tola = gramsToTola(grams);
  const text = tola
    .toFixed(3)
    .replace(/\.?0+$/, "");
  return `(${text} tola)`;
}
