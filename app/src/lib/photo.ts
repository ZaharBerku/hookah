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
