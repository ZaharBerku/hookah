export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

const MAX_FILE = 5 * 1024 * 1024;
const MAX_UPLOAD = 160 * 1024;
const SIDE = 512;

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("INVALID_IMAGE"));
    reader.readAsDataURL(blob);
  });

const PNG = "\x89PNG\r\n\x1a\n";
const ascii = (data: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...data.subarray(from, to));

/** Lists the blocks a PNG or WebP file consists of, because their data may contain any of these names. */
function* blocks(data: Uint8Array, start: number, sizeFirst: boolean) {
  const view = new DataView(data.buffer);
  for (let at = start; at + 8 <= data.length; ) {
    const size = view.getUint32(at + (sizeFirst ? 0 : 4), !sizeFirst);
    const name = ascii(
      data,
      at + (sizeFirst ? 4 : 0),
      at + (sizeFirst ? 8 : 4)
    );
    yield { name, at: at + 8 };
    at += 8 + size + (sizeFirst ? 4 : size % 2);
  }
}

/** The canvas keeps only the first frame, so the store could not tell that the photo was animated. */
function isStillPhoto(data: Uint8Array) {
  if (ascii(data, 0, 3) === "\xff\xd8\xff") return true;
  if (ascii(data, 0, 8) === PNG) {
    for (const { name } of blocks(data, 8, true)) {
      if (name === "acTL") return false;
      if (name === "IDAT") return true;
    }
    return false;
  }
  if (ascii(data, 0, 4) !== "RIFF" || ascii(data, 8, 12) !== "WEBP")
    return false;
  for (const { name, at } of blocks(data, 12, false))
    if (name === "ANMF" || (name === "VP8X" && data[at] & 2)) return false;
  return true;
}

async function openPhoto(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new Error("INVALID_IMAGE");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Crops the middle square of a photo and compresses it to the size the store accepts. */
export async function compressPhoto(file: File) {
  if (!PHOTO_TYPES.includes(file.type)) throw new Error("INVALID_IMAGE");
  if (file.size > MAX_FILE) throw new Error("IMAGE_TOO_LARGE");
  if (!isStillPhoto(new Uint8Array(await file.arrayBuffer())))
    throw new Error("INVALID_IMAGE");
  const image = await openPhoto(file);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("INVALID_IMAGE");
  const { naturalWidth: width, naturalHeight: height } = image;
  const crop = Math.min(width, height);
  canvas.width = canvas.height = SIDE;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, SIDE, SIDE);
  context.drawImage(
    image,
    (width - crop) / 2,
    (height - crop) / 2,
    crop,
    crop,
    0,
    0,
    SIDE,
    SIDE
  );
  for (const quality of [0.86, 0.7, 0.5]) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    if (blob && blob.size <= MAX_UPLOAD) return toBase64(blob);
  }
  throw new Error("INVALID_IMAGE");
}
