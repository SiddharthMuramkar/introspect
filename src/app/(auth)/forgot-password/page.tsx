import type { Metadata } from 'next';
import { ForgotPasswordForm } from '../_components/AuthForms';
import { requireCanonicalHost } from '../_components/guard';
import { FooterLink, Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Forgot password',
  robots: { index: false, follow: false },
};

export default async function ForgotPasswordPage() {
  await requireCanonicalHost('/forgot-password');
  return (
    <>
      <Heading title="Reset your password">We&apos;ll email you a link.</Heading>
      <ForgotPasswordForm />
      <FooterLink href="/sign-in">Back to sign in</FooterLink>
    </>
  );
}
