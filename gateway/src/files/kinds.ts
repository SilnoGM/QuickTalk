const imageExts = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp']);
const videoExts = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']);
const documentExts = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'md']);

export type FileKind = 'image' | 'video' | 'document' | 'other';

export function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLowerCase() : '';
}

export function fileKind(ext: string): FileKind {
  if (imageExts.has(ext)) return 'image';
  if (videoExts.has(ext)) return 'video';
  if (documentExts.has(ext)) return 'document';
  return 'other';
}

export function isSupportedUpload(ext: string): boolean {
  return imageExts.has(ext) || videoExts.has(ext) || documentExts.has(ext);
}
