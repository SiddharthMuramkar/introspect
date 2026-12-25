import type { Metadata } from 'next';
import { readPendingVerification } from '@/lib/auth/pending-verification';
import { VerifyEmailForm } from '../_components/AuthForms';
import { requireCanonicalHost } from '../_components/guard';
import { FooterLink, Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Verify email',
  robots: { index: false, follow: false },
};

export default async function VerifyEmailPage() {
  await requireCanonicalHost('/verify-email');
  const pending = await readPendingVerification();

  if (!pending) {
    return (
      <>
        <Heading title="Verify your email">
          There is no code waiting, or it has expired. Sign in again to get a new one.
        </Heading>
        <FooterLink href="/sign-in">Back to sign in</FooterLink>
      </>
    );
  }

  return (
    <>
      <Heading title="Verify your email">
        Enter the code we sent to {pending.email || 'your email'}.
      </Heading>
      <VerifyEmailForm />
      <FooterLink prompt="No code?" href={`/sign-in?returnTo=${encodeURIComponent(pending.returnTo)}`}>
        Sign in again
      </FooterLink>
    </>
  );
}
