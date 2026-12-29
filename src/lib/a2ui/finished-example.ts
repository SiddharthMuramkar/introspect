import type { ConfigFileFormat } from '@/lib/contracts';

export const FINISHED_EXAMPLE_TAB_ID = '__finished_example__' as const;

export const FINISHED_EXAMPLE_DEFAULT_MESSAGE =
  'This file is finished. Click a line with a cream number to see what happens without it. Then open your own file and repair it.' as const;

export const FINISHED_EXAMPLE_ASK_TUTOR_PROMPT = 'Explain this finished example.' as const;

export const FINISHED_EXAMPLE_MAX_LINES = 20 as const;
export const FINISHED_EXAMPLE_MAX_LINE_LENGTH = 80 as const;
export const FINISHED_EXAMPLE_MIN_ANNOTATIONS = 4 as const;
export const FINISHED_EXAMPLE_MAX_ANNOTATIONS = 8 as const;
export const FINISHED_EXAMPLE_MAX_NOTE_WORDS = 25 as const;

export type FinishedExampleLanguage = 'json' | 'markdown' | 'yaml' | 'text';

export interface ConfigInspectorFinishedExampleAnnotation {
  line: number;
  note: string;
}

export interface ConfigInspectorFinishedExampleInput {
  companyLine: string;
  path?: string;
  filePath?: string;
  fileKind: ConfigFileFormat;
  language?: FinishedExampleLanguage;
  content: string;
  annotations: ConfigInspectorFinishedExampleAnnotation[];
}

export interface ConfigInspectorFinishedExampleState {
  companyLine: string;
  filePath: string;
  fileKind: ConfigFileFormat;
  language?: FinishedExampleLanguage;
  content: string;
  annotations: ConfigInspectorFinishedExampleAnnotation[];
}

/**
 * Splits a finished example's content into 1-based display lines.
 * Normalizes CRLF to LF and strips a single trailing newline (produced by YAML `|` scalars)
 * so schema validation, surface compilation, and the read-only code viewer agree on every line number.
 */
export function splitFinishedExampleLines(content: string): string[] {
  return content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
}

export function countFinishedExampleWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}
