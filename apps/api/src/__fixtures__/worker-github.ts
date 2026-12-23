/**
 * Loaded before the integrations worker in a process of its own (004 task 9.1). The hosts of GitHub
 * are written in the code, so here `fetch` takes them to the stub. Any other host is refused.
 */
const stub = process.env['TEST_GITHUB_STUB'] ?? '';
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== 'https://api.github.com') {
    return Promise.reject(new Error('The worker may only call the API of GitHub'));
  }
  return realFetch(new URL(`${url.pathname}${url.search}`, stub), init);
};
