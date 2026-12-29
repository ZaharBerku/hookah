// "18" counts only beside an age word, so a size such as "44,7 × 18 × 77 мм" does not pass for an age line.
export const AGE_LINE =
  /(?<![\d,])18(?:\s*\+|\s+(?:рок|лет))|(?:виповнил|исполнил)\p{L}*\s+18(?!\d)/iu;
