import type { AiImage } from "./providers";

/**
 * Longest side sent to the AI. 1024 px keeps small print on a cover (an author's name) readable,
 * and costs about a third fewer image tokens than 1280 px. The included AI also limits the size of
 * a photo on the server (an admin setting), well above what this produces.
 */
export const MAX_EDGE = 1024;

/**
 * Downscale and re-encode a photo in the browser before it is sent to the AI provider.
 * Re-encoding through a canvas drops EXIF metadata (including GPS location), and the
 * smaller image is cheaper and faster to analyse. The image is never uploaded to us.
 */
export async function prepareImage(file: Blob): Promise<{ image: AiImage; previewUrl: string }> {
  if (!file.type.startsWith("image/")) throw new Error("Please choose an image file.");
  if (file.size > 25 * 1024 * 1024) throw new Error("That image is too large (25 MB max).");
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Your browser couldn't process the image.");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode image."))), "image/jpeg", 0.85),
  );
  const base64 = await blobToBase64(blob);
  return { image: { mediaType: "image/jpeg", base64 }, previewUrl: URL.createObjectURL(blob) };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
