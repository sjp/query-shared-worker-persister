// session.ts
import { endSession, fetchUserId } from "./api"; // requests to your own server

const session = new AbortController();
const logoutChannel = new BroadcastChannel("MY_AWESOME_APP:logout");
let removeSavedQueries: () => void | PromiseLike<void> = () => {};

async function leave(): Promise<void> {
  // Closes the persister's connection, so nothing scheduled or in flight here can be saved.
  session.abort();
  await removeSavedQueries();
  location.replace("/login");
}

logoutChannel.addEventListener("message", () => void leave());

// A page restored by the Back button was frozen, and may have missed a message.
addEventListener("pageshow", (event) => {
  if (event.persisted) {
    session.abort();
    location.reload();
  }
});

// Asked only now that this tab is listening, so a tab opened during a logout can't miss it.
const userId = await fetchUserId();

export const cacheName = `MY_AWESOME_APP:${userId}`;
export const signal = session.signal;

export function onLogout(remove: () => void | PromiseLike<void>): void {
  removeSavedQueries = remove;
}

export async function logout(): Promise<void> {
  await endSession();
  logoutChannel.postMessage("logout");
  await leave();
}
