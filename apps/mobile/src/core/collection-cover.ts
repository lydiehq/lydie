export { cardCover, coverSource } from "@lydie/contract/screens";

const IMAGE = /!\[[^\]]*\]\(([^)\s]+)|!\[\[([^\]|#]+\.(?:png|jpe?g|gif|webp|avif))/i;

export function firstImage(markdown: string): string | null {
  const found = IMAGE.exec(markdown);
  return found?.[1] ?? found?.[2] ?? null;
}
