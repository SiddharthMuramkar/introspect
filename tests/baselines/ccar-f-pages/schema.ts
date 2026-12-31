export interface RootMetadataSnapshot {
  metadataBase: string;
  title: {
    default: string;
    template: string;
  };
  description: string;
  applicationName: string;
  openGraph: {
    type: string;
    siteName: string;
    title: string;
    description: string;
  };
  twitter: {
    card: string;
    effectiveTitle: string;
    effectiveDescription: string;
  };
  robots: { index: boolean; follow: boolean } | null;
}

export interface RouteMetadataSnapshot {
  title: string;
  resolvedTitle: string;
  description: string | null;
  resolvedDescription: string;
}

export interface RobotsProductionSnapshot {
  rules: {
    userAgent: string;
    allow: string[];
    disallow: string[];
  };
  sitemap: string;
}

export interface RobotsPreviewSnapshot {
  rules: {
    userAgent: string;
    disallow: string;
  };
}

export interface MetadataSitemapRobotsBaseline {
  schemaVersion: 1;
  examCode: 'ccar-f';
  siteOrigin: string;
  rootMetadata: {
    production: RootMetadataSnapshot;
    preview: RootMetadataSnapshot;
  };
  shareImage: {
    altText: string;
    pngPresent: boolean;
  };
  routeMetadata: {
    course: RouteMetadataSnapshot;
    mocks: RouteMetadataSnapshot;
    aboutExam: RouteMetadataSnapshot;
    lesson111: RouteMetadataSnapshot;
  };
  sitemap: {
    productionSignUpClosed: string[];
    productionSignUpOpen: string[];
    preview: string[];
  };
  robots: {
    production: RobotsProductionSnapshot;
    preview: RobotsPreviewSnapshot;
  };
}

export interface HeadMetadataSnapshot {
  title: string;
  description: string | null;
  ogType: string | null;
  ogSiteName: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImageAlt: string | null;
  twitterCard: string | null;
  twitterTitle: string | null;
  twitterDescription: string | null;
  twitterImageAlt: string | null;
}

export interface HeaderLinkSnapshot {
  label: string;
  href: string;
  ariaCurrent: string | null;
}

export interface HeaderSnapshot {
  logo: {
    ariaLabel: string | null;
    href: string | null;
    wordmarkVisible: boolean;
  };
  navLinks: HeaderLinkSnapshot[];
  accountMenuButton: {
    present: boolean;
    visible: boolean;
    ariaLabel: string | null;
  };
}

export interface HeadingSnapshot {
  level: 1 | 2 | 3;
  text: string;
}

export interface LinkSnapshot {
  label: string;
  href: string;
}

export interface FooterSnapshot {
  lines: string[];
  links: LinkSnapshot[];
}

export interface AccountMenuItemSnapshot {
  kind: 'link' | 'button';
  label: string;
  href: string | null;
  ariaCurrent: string | null;
}

export interface OpenAccountMenuSnapshot {
  emailLabel: string | null;
  items: AccountMenuItemSnapshot[];
  examSwitcherEntryCount: number;
}

export interface HomePageSnapshot {
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  headings: HeadingSnapshot[];
  heroSubline: string;
  primaryLinks: LinkSnapshot[];
  noAccountNote: string | null;
  howItWorksSteps: Array<{ title: string; body: string }>;
  domainsSummary: Array<{ plainLine: string; officialTitle: string }>;
  examSummaryFacts: string;
  examSummaryLink: LinkSnapshot;
  multiExamPickerAbsent: boolean;
  footer: FooterSnapshot;
  openAccountMenu?: OpenAccountMenuSnapshot;
}

export interface CourseDomainRowSnapshot {
  domainId: string;
  open: boolean;
  plainLine: string;
  officialTitle: string;
  metaLine: string;
  visibleRightStatus: string | null;
}

export interface CoursePageSnapshot {
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  headings: HeadingSnapshot[];
  primaryAction: {
    priorityKind: string | null;
    label: string;
    headline: string;
    description: string;
    ctaLabel: string;
    ctaHref: string;
  };
  onboardingHeading: string | null;
  onboardingSteps: string[];
  courseTotalsLabel: string | null;
  expandAllButtonLabel: string | null;
  weightJumpButtons: Array<{
    testId: string;
    label: string;
    ariaLabel: string | null;
    ariaPressed: string | null;
  }>;
  domainRows: CourseDomainRowSnapshot[];
  visibleMainLinks: LinkSnapshot[];
  mockExamsSummary: {
    title: string;
    lead: string;
    meta: string;
    href: string;
    openLabelVisible: boolean;
  };
  footer: FooterSnapshot;
  openAccountMenu: OpenAccountMenuSnapshot;
}

export interface MockCardSnapshot {
  formId: string;
  title: string;
  actionLabel: string;
  href: string;
  ariaLabel: string | null;
  scenariosLine: string | null;
  suggested: boolean;
}

export interface MocksPageSnapshot {
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  headings: HeadingSnapshot[];
  leadText: string;
  primaryAction: {
    label: string;
    href: string;
    reassuranceNote: string | null;
  };
  mockCards: MockCardSnapshot[];
  footer: FooterSnapshot;
}

export interface AboutExamPageSnapshot {
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  headings: HeadingSnapshot[];
  subtitle: string;
  examQa: Array<{ question: string; answer: string }>;
  primaryAction: {
    label: string;
    href: string;
    nextStepHeadline: string | null;
  };
  detailSectionSummaries: Array<{
    testId: string;
    open: boolean;
    label: string;
  }>;
  visibleMainLinks: LinkSnapshot[];
  footer: FooterSnapshot;
  openAccountMenu?: OpenAccountMenuSnapshot;
}

export interface LessonBottomButtonSnapshot {
  testId: string | null;
  label: string;
  disabled: boolean;
  isPrimary: boolean;
}

export interface Lesson111PageSnapshot {
  head: HeadMetadataSnapshot;
  header: HeaderSnapshot;
  lessonHeader: {
    topicLabel: string | null;
    topicHref: string | null;
    topicPosition: string | null;
    lessonTitle: string;
    stepIndicatorLabel: string;
    stepIndicatorAriaLabel: string | null;
  };
  step: {
    heading: string;
    tryItVisible: boolean;
  };
  bottomNavButtons: LessonBottomButtonSnapshot[];
  tutorPane: {
    desktopPaneVisible: boolean;
    guestRemainingLabel: string | null;
    starterLabels: string[];
    showAnotherWayVisible: boolean;
  };
  openAccountMenu?: OpenAccountMenuSnapshot;
}

export interface HttpCrawlBaselineSnapshot {
  robotsTxtLines: string[];
  sitemapUrls: string[];
}

export interface SingleCourseViewportBaseline {
  schemaVersion: 1;
  examCode: 'ccar-f';
  viewport: {
    name: 'laptop-1512x850' | 'phone-390x844';
    width: number;
    height: number;
  };
  homeVisitor: HomePageSnapshot;
  homeSignedIn: HomePageSnapshot;
  courseSignedIn: CoursePageSnapshot;
  mocksSignedIn: MocksPageSnapshot;
  aboutExamVisitor: AboutExamPageSnapshot;
  aboutExamSignedIn: AboutExamPageSnapshot;
  lesson111Guest: Lesson111PageSnapshot;
  lesson111SignedIn: Lesson111PageSnapshot;
  httpCrawl: HttpCrawlBaselineSnapshot;
}

/**
 * Pattern matching any multi-exam switcher or non-Architect-Foundations exam copy
 * that must never appear on untouched single-course screens or inside the account menu.
 */
export const MULTI_EXAM_PICKER_PATTERN =
  /switch exam|choose.*exam|select.*exam|other exams|all exams|developer\s*[–-]\s*foundations|architect\s*[–-]\s*professional|developer\s*[–-]\s*professional|\bccdv-f\b|\bccar-p\b|\bccdv-p\b/i;

export function findFirstJsonDiff(
  actual: unknown,
  expected: unknown,
  currentPath = '$'
): string | null {
  if (Object.is(actual, expected)) return null;

  if (
    typeof actual !== typeof expected ||
    actual === null ||
    expected === null ||
    typeof actual !== 'object' ||
    Array.isArray(actual) !== Array.isArray(expected)
  ) {
    return `${currentPath}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }

  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      return `${currentPath}: expected array length ${expected.length}, got ${actual.length}`;
    }
    for (let i = 0; i < expected.length; i += 1) {
      const diff = findFirstJsonDiff(actual[i], expected[i], `${currentPath}[${i}]`);
      if (diff) return diff;
    }
    return null;
  }

  const actualObj = actual as Record<string, unknown>;
  const expectedObj = expected as Record<string, unknown>;
  const actualKeys = Object.keys(actualObj).sort();
  const expectedKeys = Object.keys(expectedObj).sort();

  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(actualObj, key)) {
      return `${currentPath}.${key}: missing expected property`;
    }
  }
  for (const key of actualKeys) {
    if (!Object.prototype.hasOwnProperty.call(expectedObj, key)) {
      return `${currentPath}.${key}: unexpected property with value ${JSON.stringify(actualObj[key])}`;
    }
  }
  for (const key of expectedKeys) {
    const diff = findFirstJsonDiff(actualObj[key], expectedObj[key], `${currentPath}.${key}`);
    if (diff) return diff;
  }
  return null;
}

export function assertStrictBaselineMatch<T>(
  actual: T,
  expected: T,
  baselineLabel: string
): void {
  const diff = findFirstJsonDiff(actual, expected);
  if (diff !== null) {
    throw new Error(`Single-course baseline drift in ${baselineLabel} at ${diff}`);
  }
}
