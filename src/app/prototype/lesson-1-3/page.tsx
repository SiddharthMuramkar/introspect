import { redirect } from 'next/navigation';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { LessonWorkspace } from '@/components/lesson/LessonWorkspace';

export const dynamic = 'force-dynamic';

export default async function Lesson13Page() {
  const { user } = await withAuth();

  if (!user) {
    redirect('/sign-in');
  }

  return <LessonWorkspace userEmail={user.email ?? null} />;
}
