import { notFound, redirect } from 'next/navigation';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { LessonWorkspace } from '@/components/lesson/LessonWorkspace';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export default async function Lesson13Page() {
  if (!isTestAdaptersEnabled()) {
    notFound();
  }

  const { user } = await withAuth();

  if (!user) {
    redirect('/sign-in');
  }

  return <LessonWorkspace userEmail={user.email ?? null} />;
}
