const READ_PATH = /^\/namespaces\/[^/]+\/documents\/(search|fetch)$/;

/**
 * The document index is shared with Production. This lets a run search it, fetch from it and call
 * the Tutor's model, and refuses every other request, the hosted reranker included.
 */
export function guardOutgoing(send: typeof fetch, allowed: { indexHost: string; tutorUrl: string }): typeof fetch {
  const index = new URL(allowed.indexHost).origin;
  const tutor = new URL(allowed.tutorUrl).origin;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === tutor || (url.origin === index && READ_PATH.test(url.pathname))) return send(input, init);
    // The index host is private, so the message names only the path.
    throw new Error(`A Tutor test may not send this request: ${url.pathname}`);
  };
}
