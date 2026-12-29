import type { Metadata } from 'next';
import Link from 'next/link';
import { AUTH_MESSAGES } from '@/lib/auth/form-state';
import { ResetPasswordForm } from '../_components/AuthForms';
import { first, requireCanonicalHost, type SearchParams } from '../_components/guard';
import { FooterLink, Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
// The token is in the URL, so it must not travel in a Referer header.
export const metadata: Metadata = {
  title: 'New password',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default async function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const token = first((await searchParams).token);
  await requireCanonicalHost(
    token ? `/reset-password?token=${encodeURIComponent(token)}` : '/reset-password'
  );

  if (!token) {
    return (
      <>
        <Heading title="Reset link expired">{AUTH_MESSAGES.invalid_token}</Heading>
        <Link href="/forgot-password" className="btn-primary min-h-11 w-full">
          Request a new link
        </Link>
        <FooterLink href="/sign-in">Back to sign in</FooterLink>
      </>
    );
  }

  return <ResetPasswordForm token={token} />;
}
