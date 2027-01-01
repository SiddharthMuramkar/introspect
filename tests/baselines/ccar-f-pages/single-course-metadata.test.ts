import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BASELINES_DIR = __dirname;

const realLesson111Yaml = parseYaml(
  fs.readFileSync(
    path.join(REPO_ROOT, 'content/lessons/domain-1/topic-1-1-lesson-1.yaml'),
    'utf8'
  )
) as {
  lesson_id: string;
  title: string;
  learner_title?: string | null;
};

vi.mock('next/font/google', () => ({
  Hanken_Grotesk: () => ({ variable: '--font-hanken-grotesk' }),
  JetBrains_Mono: () => ({ variable: '--font-jetbrains-mono' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock('@/lib/db/pool', () => ({
  getDbPool: vi.fn(async () => ({})),
  dbQuery: vi.fn(async () => ({ rows: [] })),
}));

vi.mock('@/lib/auth/session', () => ({
  getCurrentLearner: vi.fn(async () => null),
}));

vi.mock('@/lib/content/projections', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/content/projections')>();
  return {
    ...actual,
    getActiveReleasePair: vi.fn(async () => ({
      contentReleaseId: 'rel-baseline-203-metadata-check',
      pineconeNamespace: 'ns-baseline-203-metadata-check',
    })),
    getPublicLesson: vi.fn(async (_pool: unknown, lessonId: string) => {
      if (lessonId !== realLesson111Yaml.lesson_id) return null;
      return {
        lessonId: realLesson111Yaml.lesson_id,
        title: realLesson111Yaml.title,
        learnerTitle: realLesson111Yaml.learner_title ?? null,
      };
    }),
  };
});

import { generateMetadata as generateRootMetadata } from '@/app/layout';
import { generateMetadata as generateCourseMetadata } from '@/app/course/page';
import { generateMetadata as generateAboutExamMetadata } from '@/app/course/overview/page';
import { generateMetadata as generateLessonMetadata } from '@/app/lessons/[lessonId]/page';
import { generateMetadata as generateMocksMetadata } from '@/app/mocks/page';
import { GET as getOpenGraphImage } from '@/app/opengraph-image/route';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import {
  MULTI_EXAM_PICKER_PATTERN,
  assertStrictBaselineMatch,
  type MetadataSitemapRobotsBaseline,
  type RobotsPreviewSnapshot,
  type RobotsProductionSnapshot,
  type RootMetadataSnapshot,
  type RouteMetadataSnapshot,
  type SingleCourseViewportBaseline,
} from './schema';

const SAVED_ENV = {
  APP_ORIGIN: process.env.APP_ORIGIN,
  VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
  AUTH_SIGN_UP_ENABLED: process.env.AUTH_SIGN_UP_ENABLED,
};

function restoreEnv(): void {
  for (const [key, value] of Object.entries(SAVED_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function readJsonReadOnly<T>(fileName: string): T {
  const raw = fs.readFileSync(path.join(BASELINES_DIR, fileName), 'utf8');
  return JSON.parse(raw) as T;
}

async function captureRootMetadata(env: {
  vercelEnv?: string;
  appOrigin: string;
}): Promise<{ snapshot: RootMetadataSnapshot; shareImageAlt: string }> {
  process.env.APP_ORIGIN = env.appOrigin;
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (env.vercelEnv === undefined) {
    delete process.env.VERCEL_ENV;
  } else {
    process.env.VERCEL_ENV = env.vercelEnv;
  }

  const meta = await generateRootMetadata();
  const titleObj = meta.title as { default: string; template: string };
  const og = meta.openGraph as {
    type: string;
    siteName: string;
    title: string;
    description: string;
    images?: Array<{ url: string; width?: number; height?: number; alt?: string }>;
  };
  const twitter = meta.twitter as {
    card: string;
    title?: string;
    description?: string;
    images?: Array<{ url: string; width?: number; height?: number; alt?: string }>;
  };
  const robotsField = meta.robots as { index: boolean; follow: boolean } | undefined;

  return {
    snapshot: {
      metadataBase:
        meta.metadataBase instanceof URL ? meta.metadataBase.href : String(meta.metadataBase),
      title: {
        default: titleObj.default,
        template: titleObj.template,
      },
      description: String(meta.description ?? ''),
      applicationName: String(meta.applicationName ?? ''),
      openGraph: {
        type: og.type,
        siteName: og.siteName,
        title: og.title,
        description: og.description,
      },
      twitter: {
        card: twitter.card,
        effectiveTitle: twitter.title ?? og.title ?? titleObj.default,
        effectiveDescription:
          twitter.description ?? og.description ?? String(meta.description ?? ''),
      },
      robots: robotsField ? { index: robotsField.index, follow: robotsField.follow } : null,
    },
    shareImageAlt: String(og.images?.[0]?.alt ?? ''),
  };
}

function resolveRouteMetadata(
  routeMeta: { title?: unknown; description?: unknown },
  root: RootMetadataSnapshot
): RouteMetadataSnapshot {
  const title = typeof routeMeta.title === 'string' ? routeMeta.title : '';
  const description = typeof routeMeta.description === 'string' ? routeMeta.description : null;
  return {
    title,
    resolvedTitle: root.title.template.replace('%s', title),
    description,
    resolvedDescription: description ?? root.description,
  };
}

function collectAllStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectAllStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectAllStrings(v, out);
    }
  }
  return out;
}

describe('Issue #203 Section 4 — Architect Foundations single-course metadata, sitemap, robots & viewport baselines', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('pins root metadata, share picture alt text, route metadata, sitemap URLs, and robots rules by strict equality', async () => {
    const expected = readJsonReadOnly<MetadataSitemapRobotsBaseline>(
      'metadata-sitemap-robots.baseline.json'
    );

    const { snapshot: productionRoot, shareImageAlt: altText } = await captureRootMetadata({
      appOrigin: expected.siteOrigin,
      vercelEnv: 'production',
    });
    const { snapshot: previewRoot } = await captureRootMetadata({
      appOrigin: expected.siteOrigin,
      vercelEnv: 'preview',
    });

    const ogImageRes = await getOpenGraphImage();
    const ogPngBuf = Buffer.from(await ogImageRes.arrayBuffer());
    const ogPngHeader = ogPngBuf.subarray(0, 8);
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngPresent = ogImageRes.status === 200 && ogPngHeader.equals(pngSignature);

    const [courseRouteMetadata, mocksRouteMetadata, aboutExamRouteMetadata, lesson111Meta] =
      await Promise.all([
        generateCourseMetadata(),
        generateMocksMetadata(),
        generateAboutExamMetadata(),
        generateLessonMetadata({
          params: Promise.resolve({ lessonId: 'topic-1-1-lesson-1' }),
        }),
      ]);

    // Sitemap — production signup closed
    process.env.APP_ORIGIN = expected.siteOrigin;
    process.env.VERCEL_ENV = 'production';
    delete process.env.AUTH_SIGN_UP_ENABLED;
    const productionSignUpClosed = (await sitemap()).map((entry) => entry.url);

    // Sitemap — production signup open
    process.env.AUTH_SIGN_UP_ENABLED = 'true';
    const productionSignUpOpen = (await sitemap()).map((entry) => entry.url);

    // Sitemap — preview
    process.env.VERCEL_ENV = 'preview';
    const previewSitemap = (await sitemap()).map((entry) => entry.url);

    // Robots — production
    process.env.VERCEL_ENV = 'production';
    delete process.env.AUTH_SIGN_UP_ENABLED;
    const productionRobots = robots() as RobotsProductionSnapshot;

    // Robots — preview
    process.env.VERCEL_ENV = 'preview';
    const previewRobots = robots() as RobotsPreviewSnapshot;

    const actual: MetadataSitemapRobotsBaseline = {
      schemaVersion: 1,
      examCode: 'ccar-f',
      siteOrigin: expected.siteOrigin,
      rootMetadata: {
        production: productionRoot,
        preview: previewRoot,
      },
      shareImage: {
        altText,
        pngPresent,
      },
      routeMetadata: {
        course: resolveRouteMetadata(courseRouteMetadata, productionRoot),
        mocks: resolveRouteMetadata(mocksRouteMetadata, productionRoot),
        aboutExam: resolveRouteMetadata(aboutExamRouteMetadata, productionRoot),
        lesson111: resolveRouteMetadata(lesson111Meta, productionRoot),
      },
      sitemap: {
        productionSignUpClosed,
        productionSignUpOpen,
        preview: previewSitemap,
      },
      robots: {
        production: productionRobots,
        preview: previewRobots,
      },
    };

    assertStrictBaselineMatch(actual, expected, 'metadata-sitemap-robots.baseline.json');
    expect(actual).toStrictEqual(expected);
  });

  it('keeps committed laptop (1512x850) and phone (390x844) viewport baselines consistent with metadata, robots, sitemap, and single-course invariants', () => {
    const metaBaseline = readJsonReadOnly<MetadataSitemapRobotsBaseline>(
      'metadata-sitemap-robots.baseline.json'
    );
    const laptop = readJsonReadOnly<SingleCourseViewportBaseline>('laptop-1512x850.baseline.json');
    const phone = readJsonReadOnly<SingleCourseViewportBaseline>('phone-390x844.baseline.json');

    expect(laptop.schemaVersion).toBe(1);
    expect(laptop.examCode).toBe('ccar-f');
    expect(laptop.viewport).toStrictEqual({ name: 'laptop-1512x850', width: 1512, height: 850 });

    expect(phone.schemaVersion).toBe(1);
    expect(phone.examCode).toBe('ccar-f');
    expect(phone.viewport).toStrictEqual({ name: 'phone-390x844', width: 390, height: 844 });

    for (const [label, snapshot] of [
      ['laptop', laptop],
      ['phone', phone],
    ] as const) {
      // Zero multi-exam picker text or brand leakage anywhere in the committed single-course baselines
      const allStrings = collectAllStrings(snapshot);
      for (const s of allStrings) {
        expect(s, `${label} baseline must not contain multi-exam picker text: ${s}`).not.toMatch(
          MULTI_EXAM_PICKER_PATTERN
        );
        expect(s, `${label} baseline must not leak internal brand name "introspect"`).not.toMatch(
          /\bintrospect\b/i
        );
      }

      expect(snapshot.homeVisitor.multiExamPickerAbsent).toBe(true);
      expect(snapshot.homeSignedIn.multiExamPickerAbsent).toBe(true);

      // Head metadata across rendered pages agrees 100% with the metadata baseline
      const rootProd = metaBaseline.rootMetadata.production;
      expect(snapshot.homeVisitor.head.title).toBe(rootProd.title.default);
      expect(snapshot.homeVisitor.head.description).toBe(rootProd.description);
      expect(snapshot.homeVisitor.head.ogTitle).toBe(rootProd.openGraph.title);
      expect(snapshot.homeVisitor.head.ogDescription).toBe(rootProd.openGraph.description);
      expect(snapshot.homeVisitor.head.ogImageAlt).toBe(metaBaseline.shareImage.altText);
      expect(snapshot.homeVisitor.head.twitterCard).toBe(rootProd.twitter.card);
      expect(snapshot.homeVisitor.head.twitterTitle).toBe(rootProd.twitter.effectiveTitle);
      expect(snapshot.homeVisitor.head.twitterDescription).toBe(
        rootProd.twitter.effectiveDescription
      );
      expect(snapshot.homeVisitor.head.twitterImageAlt).toBe(metaBaseline.shareImage.altText);

      expect(snapshot.courseSignedIn.head.title).toBe(metaBaseline.routeMetadata.course.resolvedTitle);
      expect(snapshot.courseSignedIn.head.description).toBe(
        metaBaseline.routeMetadata.course.resolvedDescription
      );
      expect(snapshot.mocksSignedIn.head.title).toBe(metaBaseline.routeMetadata.mocks.resolvedTitle);
      expect(snapshot.mocksSignedIn.head.description).toBe(
        metaBaseline.routeMetadata.mocks.resolvedDescription
      );
      expect(snapshot.aboutExamVisitor.head.title).toBe(
        metaBaseline.routeMetadata.aboutExam.resolvedTitle
      );
      expect(snapshot.aboutExamVisitor.head.description).toBe(
        metaBaseline.routeMetadata.aboutExam.resolvedDescription
      );
      expect(snapshot.aboutExamSignedIn.head.title).toBe(
        metaBaseline.routeMetadata.aboutExam.resolvedTitle
      );
      expect(snapshot.lesson111Guest.head.title).toBe(
        metaBaseline.routeMetadata.lesson111.resolvedTitle
      );
      expect(snapshot.lesson111SignedIn.head.title).toBe(
        metaBaseline.routeMetadata.lesson111.resolvedTitle
      );

      // Crawling baseline matches robots() + sitemap()
      expect(snapshot.httpCrawl.sitemapUrls).toStrictEqual(
        metaBaseline.sitemap.productionSignUpClosed.map((u) =>
          u.replace(metaBaseline.siteOrigin, '<SITE_ORIGIN>')
        )
      );
      expect(snapshot.httpCrawl.robotsTxtLines).toContain('Sitemap: <SITE_ORIGIN>/sitemap.xml');

      // Open account menu has zero exam-switcher entries across all signed-in captures
      for (const menu of [
        snapshot.homeSignedIn.openAccountMenu,
        snapshot.courseSignedIn.openAccountMenu,
        snapshot.aboutExamSignedIn.openAccountMenu,
        snapshot.lesson111SignedIn.openAccountMenu,
      ]) {
        expect(menu).toBeDefined();
        expect(menu!.examSwitcherEntryCount).toBe(0);
      }
    }

    // Laptop vs phone responsive account menu & nav split
    expect(laptop.courseSignedIn.header.navLinks.map((l) => l.label)).toStrictEqual([
      'Course',
      'Mock exams',
      'About the exam',
    ]);
    expect(laptop.courseSignedIn.openAccountMenu.items.map((i) => i.label)).toStrictEqual([
      'Sign out',
    ]);

    expect(phone.courseSignedIn.header.navLinks.map((l) => l.label)).toStrictEqual([
      'Course',
      'Mock exams',
    ]);
    expect(phone.courseSignedIn.openAccountMenu.items.map((i) => i.label)).toStrictEqual([
      'About the exam',
      'Sign out',
    ]);
    expect(phone.aboutExamSignedIn.openAccountMenu?.items[0]).toStrictEqual({
      kind: 'link',
      label: 'About the exam',
      href: '/course/overview',
      ariaCurrent: 'page',
    });
  });

  it('fails immediately on a single-character mutation in root metadata, share alt text, sitemap, robots, page data, or open account menu', () => {
    const metaBaseline = readJsonReadOnly<MetadataSitemapRobotsBaseline>(
      'metadata-sitemap-robots.baseline.json'
    );
    const laptop = readJsonReadOnly<SingleCourseViewportBaseline>('laptop-1512x850.baseline.json');

    // 1. Root title mutation
    const badTitle = structuredClone(metaBaseline);
    badTitle.rootMetadata.production.title.default = `${badTitle.rootMetadata.production.title.default}!`;
    expect(() =>
      assertStrictBaselineMatch(badTitle, metaBaseline, 'metadata-sitemap-robots.baseline.json')
    ).toThrow(/rootMetadata\.production\.title\.default/);

    // 2. Share picture alt text mutation
    const badAlt = structuredClone(metaBaseline);
    badAlt.shareImage.altText = `${badAlt.shareImage.altText}.`;
    expect(() =>
      assertStrictBaselineMatch(badAlt, metaBaseline, 'metadata-sitemap-robots.baseline.json')
    ).toThrow(/shareImage\.altText/);

    // 3. Sitemap URL mutation
    const badSitemap = structuredClone(metaBaseline);
    badSitemap.sitemap.productionSignUpClosed[0] = `${badSitemap.sitemap.productionSignUpClosed[0]}x`;
    expect(() =>
      assertStrictBaselineMatch(badSitemap, metaBaseline, 'metadata-sitemap-robots.baseline.json')
    ).toThrow(/sitemap\.productionSignUpClosed\[0\]/);

    // 4. Robots rule mutation
    const badRobots = structuredClone(metaBaseline);
    badRobots.robots.production.rules.disallow[0] = '/api-changed/';
    expect(() =>
      assertStrictBaselineMatch(badRobots, metaBaseline, 'metadata-sitemap-robots.baseline.json')
    ).toThrow(/robots\.production\.rules\.disallow\[0\]/);

    // 5. Home exam summary mutation
    const badHome = structuredClone(laptop);
    badHome.homeVisitor.examSummaryFacts = `${badHome.homeVisitor.examSummaryFacts} `;
    expect(() =>
      assertStrictBaselineMatch(badHome, laptop, 'laptop-1512x850.baseline.json')
    ).toThrow(/homeVisitor\.examSummaryFacts/);

    // 6. Open account menu extra exam-switcher item mutation
    const badMenu = structuredClone(laptop);
    badMenu.courseSignedIn.openAccountMenu.items.unshift({
      kind: 'link',
      label: 'Switch exam',
      href: '/exams',
      ariaCurrent: null,
    });
    expect(() =>
      assertStrictBaselineMatch(badMenu, laptop, 'laptop-1512x850.baseline.json')
    ).toThrow(/courseSignedIn\.openAccountMenu\.items/);
  });
});
