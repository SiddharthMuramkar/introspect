import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { authMessageFor } from '@/lib/auth/form-state';
import { authReturnTo } from '@/lib/auth/request-context';
import { signInHref, signUpHref } from '@/lib/course/exam-urls';
import { SignInForm } from '../_components/AuthForms';
import { first, redirectIfSignedIn, requireCanonicalHost, type SearchParams } from '../_components/guard';
import { FooterLink, GoogleButton, Heading } from '../_components/parts';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const returnTo = authReturnTo(first(params.returnTo) ?? first(params.next));
  if (first(params.mode) === 'sign-up') redirect(signUpHref(returnTo));

  const error = first(params.error);
  const notice = authMessageFor(error);
  await requireCanonicalHost(signInHref(returnTo, { error: notice ? error : null }));
  await redirectIfSignedIn(returnTo);

  return (
    <>
      <Heading title="Sign in">Continue where you left off in your course.</Heading>
      <SignInForm returnTo={returnTo} notice={notice} />
      <GoogleButton returnTo={returnTo} />
      <FooterLink prompt="New here?" href={signUpHref(returnTo)}>
        Create an account
      </FooterLink>
    </>
  );
}
