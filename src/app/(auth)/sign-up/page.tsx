import type { Metadata } from 'next';
import { authReturnTo } from '@/lib/auth/request-context';
import { isSignUpEnabled } from '@/lib/auth/sign-up-policy';
import { SignUpForm } from '../_components/AuthForms';
import { first, redirectIfSignedIn, requireCanonicalHost, type SearchParams } from '../_components/guard';
import { FooterLink, GoogleButton, Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Create account' };

export default async function SignUpPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const returnTo = authReturnTo(first(params.returnTo) ?? first(params.next));
  const query = `?returnTo=${encodeURIComponent(returnTo)}`;
  await requireCanonicalHost(`/sign-up${query}`);
  await redirectIfSignedIn(returnTo);

  if (!isSignUpEnabled()) {
    return (
      <>
        <Heading title="Create account">New accounts aren&apos;t open right now.</Heading>
        <FooterLink prompt="Already have one?" href={`/sign-in${query}`}>
          Sign in
        </FooterLink>
      </>
    );
  }

  return (
    <>
      <Heading title="Create account">Save your lessons, quizzes, and mock exams.</Heading>
      <SignUpForm returnTo={returnTo} />
      <GoogleButton returnTo={returnTo} />
      <FooterLink prompt="Already have an account?" href={`/sign-in${query}`}>
        Sign in
      </FooterLink>
    </>
  );
}
