export type OpenEditorPayload = string | { filePath: string; line?: number; column?: number };

export interface NormalizedOpenEditorPayload {
  filePath: string;
  line?: number;
  column?: number;
}

export interface ClampedEditorPosition {
  lineNumber: number;
  columnOffset: number;
}

export function normalizeOpenEditorPayload(
  payload: OpenEditorPayload
): NormalizedOpenEditorPayload {
  if (typeof payload === 'string') {
    return { filePath: payload };
  }
  const normalized: NormalizedOpenEditorPayload = {
    filePath: payload.filePath,
  };
  if (typeof payload.line === 'number' && Number.isFinite(payload.line)) {
    normalized.line = payload.line;
  }
  if (typeof payload.column === 'number' && Number.isFinite(payload.column)) {
    normalized.column = payload.column;
  }
  return normalized;
}

export function clampEditorPosition(
  docLines: number,
  lineLength: number,
  targetLine?: number,
  targetColumn?: number
): ClampedEditorPosition {
  const maxLine = Number.isFinite(docLines) ? Math.max(1, Math.floor(docLines)) : 1;
  const maxColumnOffset = Number.isFinite(lineLength) ? Math.max(0, Math.floor(lineLength)) : 0;

  let lineNumber = 1;
  if (typeof targetLine === 'number' && Number.isFinite(targetLine)) {
    lineNumber = Math.min(maxLine, Math.max(1, Math.floor(targetLine)));
  }

  let columnOffset = 0;
  if (typeof targetColumn === 'number' && Number.isFinite(targetColumn) && targetColumn > 1) {
    columnOffset = Math.min(maxColumnOffset, Math.max(0, Math.floor(targetColumn) - 1));
  }

  return { lineNumber, columnOffset };
}
