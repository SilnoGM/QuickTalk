import type { FileRow } from '../db/schema.js';

export function fileDto(row: FileRow) {
  return {
    id: row.id,
    name: row.name,
    path: row.relativePath,
    kind: row.kind,
    ext: row.ext,
    size_bytes: row.sizeBytes,
    mtime: row.mtime,
    width: row.width,
    height: row.height,
    thumb_status: row.thumbStatus
  };
}
