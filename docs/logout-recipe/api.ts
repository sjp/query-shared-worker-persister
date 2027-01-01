/**
 * Stands in for the application's requests to its server. The test that runs the
 * code beside this file gives each of its tabs a server to talk to.
 */
export interface Api {
  /** The id of the logged-in user. Rejects if nobody is logged in. */
  fetchUserId: () => Promise<string>;
  /** End the session on the server. Rejects if it may still be open. */
  endSession: () => Promise<void>;
}

declare global {
  // `var` is what declares a property of the global object.
  var testApi: Api;
}

export const fetchUserId: Api["fetchUserId"] = () => globalThis.testApi.fetchUserId();
export const endSession: Api["endSession"] = () => globalThis.testApi.endSession();
