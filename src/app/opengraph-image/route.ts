import { NextResponse } from 'next/server';
import { loadVisitorLiveExamsSafe } from '@/lib/course/page-metadata';
import {
  MULTI_EXAM_CARD,
  renderOpenGraphImage,
  SINGLE_COURSE_CARD,
  type OpenGraphCard,
} from '@/lib/og/opengraph-card';

export const dynamic = 'force-dynamic';

const renderedCards = new Map<OpenGraphCard, Promise<Buffer>>();

function readCardPng(card: OpenGraphCard): Promise<Buffer> {
  let png = renderedCards.get(card);
  if (!png) {
    png = Promise.resolve()
      .then(() => renderOpenGraphImage(card))
      .then((res) => res.arrayBuffer())
      .then((buf) => Buffer.from(buf))
      .catch((err) => {
        renderedCards.delete(card);
        throw err;
      });
    renderedCards.set(card, png);
  }
  return png;
}

export async function GET(): Promise<NextResponse> {
  const liveExams = await loadVisitorLiveExamsSafe();
  const bytes = await readCardPng(liveExams.length >= 2 ? MULTI_EXAM_CARD : SINGLE_COURSE_CARD);

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
