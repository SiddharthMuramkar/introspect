import type { ExamCode } from '@/lib/content/exam-registry';
import type { TopNavExamOption } from '@/components/chrome/top-nav-exam-options';

/**
 * Client-safe serializable open-Course summary passed from `src/app/page.tsx`
 * to `LandingPage` / `LandingExamList` (never imports `exam-contracts.ts` at runtime).
 */
export interface HomeExamOption extends TopNavExamOption {
  readonly examCode: ExamCode;
  readonly shortName: string;
  readonly fullName: string;
  readonly blueprintLabel: string;
  readonly homeDescription: string;
  readonly questionsPerMock: number;
  readonly timeLimitMinutes: number;
  readonly passMark: number;
  readonly maxScaledScore: number;
  readonly hasPrerequisite: boolean;
}
