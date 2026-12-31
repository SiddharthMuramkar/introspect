import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { loadVisitorLiveExamsSafe } from '@/lib/course/page-metadata';
import { renderOpenGraphImage } from '@/lib/og/opengraph-card';

export const dynamic = 'force-dynamic';

const MULTI_EXAM_PNG_PATH = path.join(
  process.cwd(),
  'src/lib/og/assets/opengraph-multi-exam.png'
);

let cachedSingleCoursePng: Promise<Buffer> | null = null;
let cachedMultiExamPng: Promise<Buffer> | null = null;

function readSingleCoursePng(): Promise<Buffer> {
  if (!cachedSingleCoursePng) {
    cachedSingleCoursePng = Promise.resolve()
      .then(() => renderOpenGraphImage())
      .then((res) => res.arrayBuffer())
      .then((buf) => Buffer.from(buf))
      .catch((err) => {
        cachedSingleCoursePng = null;
        throw err;
      });
  }
  return cachedSingleCoursePng;
}

function readMultiExamPng(): Promise<Buffer> {
  if (!cachedMultiExamPng) {
    cachedMultiExamPng = readFile(MULTI_EXAM_PNG_PATH).catch((err) => {
      cachedMultiExamPng = null;
      throw err;
    });
  }
  return cachedMultiExamPng;
}

export async function GET(): Promise<NextResponse> {
  const liveExams = await loadVisitorLiveExamsSafe();
  const bytes =
    liveExams.length >= 2 ? await readMultiExamPng() : await readSingleCoursePng();

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
