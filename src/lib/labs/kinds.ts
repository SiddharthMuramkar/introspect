/** The two lab kinds (#138). An author writes their results, so the Tutor can never open one. */
export const LAB_WIDGET_KINDS = ['request_lab', 'what_if_lab'] as const;
export type LabWidgetKind = (typeof LAB_WIDGET_KINDS)[number];

export function isLabWidgetKind(kind: unknown): kind is LabWidgetKind {
  return kind === 'request_lab' || kind === 'what_if_lab';
}
