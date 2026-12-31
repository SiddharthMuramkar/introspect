import { renderOpenGraphImage } from '@/lib/og/opengraph-card';

export const alt = 'Introclaude: practice for the Claude Certified Architect exam';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function Image() {
  return renderOpenGraphImage();
}
