/** New accounts are closed unless the deployment explicitly opens them. */
export function isSignUpEnabled(): boolean {
  return process.env.AUTH_SIGN_UP_ENABLED === 'true';
}
