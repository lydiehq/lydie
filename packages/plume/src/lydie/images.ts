// Which embeds are images, by the file name's extension.
const IMAGE = /\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i;

export function isImageTarget(target: string): boolean {
  return IMAGE.test(target.split("#")[0]!.trim());
}

const SIZE = /^\s*(?=0*[1-9])\d{1,5}(?:x\d{1,5})?\s*$/;
const ALIGN = /^\s*(?:left|center|right)\s*$/i;

// The text of an image's alt or alias, without the width and alignment written after it
// (`A cat|right|300`; @lydie/markdown/image-size reads those). `keep`: how many leading parts
// are text whatever they say.
export function imageText(value: unknown, keep: 0 | 1): string {
  const parts = typeof value === "string" ? value.split("|") : [];
  for (const option of [SIZE, ALIGN])
    if (parts.length > keep && option.test(parts[parts.length - 1]!)) parts.pop();
  return parts.join("|");
}
