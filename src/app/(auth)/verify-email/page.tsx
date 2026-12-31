import type { Metadata } from 'next';
import Link from 'next/link';
import { readPendingVerification } from '@/lib/auth/pending-verification';
import { signInHref, verifyEmailHref } from '@/lib/course/exam-urls';
import { VerifyEmailForm } from '../_components/AuthForms';
import { requireCanonicalHost } from '../_components/guard';
import { Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Verify email',
  robots: { index: false, follow: false },
};

export default async function VerifyEmailPage() {
  await requireCanonicalHost(verifyEmailHref());
  const pending = await readPendingVerification();

  if (!pending) {
    return (
      <>
        <Heading title="Verification code expired">
          There is no code waiting, or it has expired. Sign in again to get a new one.
        </Heading>
        <Link href={signInHref()} className="btn-primary min-h-11 w-full">
          Back to sign in
        </Link>
      </>
    );
  }

  return <VerifyEmailForm email={pending.email} returnTo={pending.returnTo} />;
}
