/** The images the image pane can show. Keep in step with electron/images.ts. */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

const IMAGE_RE = new RegExp(`\\.(${IMAGE_EXTENSIONS.join('|')})$`, 'i');

export function isImagePath(filePath: string): boolean {
  return IMAGE_RE.test(filePath);
}
