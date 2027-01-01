import type { QueryClient } from "@tanstack/query-core";
import { persistQueryClient } from "@tanstack/query-persist-client-core";
import type { Persister } from "@tanstack/query-persist-client-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import type * as PerQueryModule from "./per-query-client";
import type * as QueryClientModule from "./query-client";
import type * as SessionModule from "./session";
import type * as BundleModule from "../../src/index";
import type { SharedWorkerStorage } from "../../src/shared-worker-storage";

/**
 * Runs the code in docs/logout.md, from the files beside this one that a
 * Node test keeps the same as the guide's listings.
 *
 * Each "tab" is an iframe that imports those files for itself, so it has its own
 * copy of every module, its own connections to the one real worker, and its own
 * channels to the other tabs. The login page it is sent to never replaces it
 * (see `vitest.config.ts`): a page goes on running until its replacement
 * arrives, and what it saves in the meantime is what most of these tests are
 * about.
 */

const SECRET = "the previous user's token";

/** Long enough for a save TanStack has throttled, to one a second, to have been made. */
const SAVED_BY_NOW = 1_300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Reads the worker's store from outside the tabs. */
let store: SharedWorkerStorage;

beforeAll(async () => {
  const url = new URL("../../dist/index.js", import.meta.url).href;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const bundle = (await import(/* @vite-ignore */ url)) as typeof BundleModule;
  store = bundle.createSharedWorkerStorage();
});

/** What the worker holds for `user`, as one string to look for values in. */
async function savedFor(user: string): Promise<string> {
  const entries = await store.entries();
  return JSON.stringify(entries.filter(([key]) => key.startsWith(`MY_AWESOME_APP:${user}`)));
}

/** A user no other test has logged in as, since the worker outlives each test. */
let userSeq = 0;
function newUser(): string {
  userSeq += 1;
  return `user${String(userSeq)}`;
}

interface TabWindow extends Window {
  testApi: Api;
  SharedWorker: typeof SharedWorker;
  eval: (code: string) => unknown;
}

const frames: HTMLIFrameElement[] = [];

/** Open a page for a tab to load into, with the server it talks to. */
async function openPage(api: Api) {
  const frame = document.createElement("iframe");
  frame.src = "/tab";
  const loaded = new Promise((resolve) => {
    frame.addEventListener("load", resolve, { once: true });
  });
  document.body.append(frame);
  frames.push(frame);
  await loaded;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const page = frame.contentWindow as TabWindow;
  page.testApi = api;
  let left = false;
  page.addEventListener("beforeunload", () => {
    left = true;
  });
  return {
    window: page,
    /** Whether the page has been sent somewhere else. */
    hasLeft: () => left,
    /** Import one of the guide's files as the page itself would. */
    load: async <T>(name: string): Promise<T> => {
      const { href } = new URL(`./${name}.ts`, import.meta.url);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return (await page.eval(`import(${JSON.stringify(href)})`)) as T;
    },
  };
}

function serverFor(user: string): Api {
  return { fetchUserId: () => Promise.resolve(user), endSession: () => Promise.resolve() };
}

interface Tab {
  page: Awaited<ReturnType<typeof openPage>>;
  session: typeof SessionModule;
  queryClient: QueryClient;
}

/** How each persister's listing is loaded and started by an application. */
const setups = [
  {
    name: "createSharedWorkerPersister",
    start: async (page: Tab["page"]): Promise<QueryClient> => {
      const { queryClient, persister } = await page.load<typeof QueryClientModule>("query-client");
      await persist(queryClient, persister);
      return queryClient;
    },
  },
  {
    name: "experimental_createSharedWorkerQueryPersister",
    start: async (page: Tab["page"]): Promise<QueryClient> => {
      const { queryClient, queryPersister } =
        await page.load<typeof PerQueryModule>("per-query-client");
      await queryPersister.restoreQueries(queryClient);
      return queryClient;
    },
  },
];

async function persist(queryClient: QueryClient, persister: Persister): Promise<void> {
  const [, restored] = persistQueryClient({ queryClient, persister });
  await restored;
}

/** Fetch `value` into the tab's cache, and so into the shared one. */
async function cache(tab: Tab, name: string, value: string): Promise<void> {
  await tab.queryClient.query({
    queryKey: [name],
    queryFn: () => Promise.resolve(value),
    staleTime: 0,
  });
}

afterEach(() => {
  for (const frame of frames.splice(0)) {
    frame.remove();
  }
});

describe.each(setups)("the logout guide, with $name", ({ start }) => {
  async function openTab(user: string, api: Api = serverFor(user)): Promise<Tab> {
    const page = await openPage(api);
    const queryClient = await start(page);
    const session = await page.load<typeof SessionModule>("session");
    return { page, session, queryClient };
  }

  /** A tab of `user`'s with the secret cached and saved. */
  async function openTabWithSecret(user: string, api?: Api): Promise<Tab> {
    const tab = await openTab(user, api);
    await cache(tab, "token", SECRET);
    await vi.waitFor(async () => {
      expect(await savedFor(user)).toContain(SECRET);
    }, SAVED_BY_NOW * 2);
    return tab;
  }

  it("removes what was saved, and keeps it out of the next user's tab", async () => {
    const user = newUser();
    const tab = await openTabWithSecret(user);

    await tab.session.logout();

    expect(await savedFor(user)).toBe("[]");
    await vi.waitFor(() => {
      expect(tab.page.hasLeft()).toBe(true);
    });
    const next = await openTab(newUser());
    expect(next.queryClient.getQueryCache().getAll()).toEqual([]);
  });

  it("drops a save that is scheduled and a query that is in flight", async () => {
    const user = newUser();
    const tab = await openTabWithSecret(user);
    // Inside the throttle's interval, so this save is still to come...
    await cache(tab, "scheduled", SECRET);
    // ...and this query finishes only after the tab has logged out.
    const response = Promise.withResolvers<string>();
    const inFlight = tab.queryClient.query({
      queryKey: ["in flight"],
      queryFn: () => response.promise,
    });

    await tab.session.logout();
    response.resolve(SECRET);
    await inFlight;
    await sleep(SAVED_BY_NOW);

    expect(await savedFor(user)).toBe("[]");
  });

  it("can no longer save by the time it starts removing", async () => {
    const tab = await openTabWithSecret(newUser());
    const { signal } = tab.session;
    const stoppedFirst: boolean[] = [];
    // A save made while the removal is under way would survive it, but only if
    // it fell in those few milliseconds, so look at the order itself: the
    // removal is the first thing to open another connection.
    tab.page.window.SharedWorker = class extends SharedWorker {
      constructor(url: string | URL, options?: string | WorkerOptions) {
        super(url, options);
        stoppedFirst.push(signal.aborted);
      }
    };

    await tab.session.logout();

    expect(stoppedFirst).toEqual([true]);
  });

  it("stops every other tab saving, and sends it to log in", async () => {
    const user = newUser();
    const tab = await openTabWithSecret(user);
    const other = await openTab(user);

    await tab.session.logout();
    await vi.waitFor(() => {
      expect(other.page.hasLeft()).toBe(true);
    });
    await cache(other, "token", SECRET);
    await sleep(SAVED_BY_NOW);

    expect(await savedFor(user)).toBe("[]");
  });

  it("removes what another tab saved before the message reached it", async () => {
    const user = newUser();
    // The state a tab is in when it has saved after the one logging out removed
    // everything, and only then hears about it.
    const late = await openTabWithSecret(user);
    const sender = new BroadcastChannel("MY_AWESOME_APP:logout");

    sender.postMessage("logout");
    await vi.waitFor(() => {
      expect(late.page.hasLeft()).toBe(true);
    });
    sender.close();

    expect(await savedFor(user)).toBe("[]");
  });

  it("stops a tab that was still asking who the user is", async () => {
    const user = newUser();
    const tab = await openTabWithSecret(user);
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<string>();
    const opening = openTab(user, {
      ...serverFor(user),
      fetchUserId: () => {
        asked.resolve();
        return answer.promise;
      },
    });
    await asked.promise;

    await tab.session.logout();
    // The server answered before the session ended, but the answer arrives late.
    await sleep(100);
    answer.resolve(user);
    const opened = await opening;
    await cache(opened, "token", SECRET);
    await sleep(SAVED_BY_NOW);

    expect(opened.page.hasLeft()).toBe(true);
    expect(await savedFor(user)).toBe("[]");
  });

  it("ends the session before telling anyone, and keeps everything if that fails", async () => {
    const user = newUser();
    const tab = await openTabWithSecret(user, {
      ...serverFor(user),
      endSession: () => Promise.reject(new Error("offline")),
    });
    const other = await openTab(user);

    await expect(tab.session.logout()).rejects.toThrow("offline");
    await sleep(100);

    expect(await savedFor(user)).toContain(SECRET);
    expect(tab.page.hasLeft()).toBe(false);
    expect(other.page.hasLeft()).toBe(false);
  });

  it("starts a page the Back button restored again, and saves nothing from it", async () => {
    const user = newUser();
    const tab = await openTab(user);
    const { signal } = tab.session;

    // Browsers only restore top-level pages, and not reliably under automation,
    // so the event is the browser's and the restoring isn't.
    tab.page.window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

    expect(signal.aborted).toBe(true);
    await vi.waitFor(() => {
      expect(tab.page.hasLeft()).toBe(true);
    });
  });

  it("keeps users apart when a tab never logs out", async () => {
    const [previous, next] = [newUser(), newUser()];
    const forgotten = await openTabWithSecret(previous);

    const tab = await openTab(next);
    await cache(forgotten, "token", `${SECRET}, refreshed`);
    await cache(tab, "profile", "the next user's");
    await sleep(SAVED_BY_NOW);

    expect(
      JSON.stringify(
        tab.queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state),
      ),
    ).not.toContain(SECRET);
    expect(await savedFor(next)).toContain("the next user's");
    expect(await savedFor(next)).not.toContain(SECRET);
    // Neither user's tab removes the other's entries.
    expect(await savedFor(previous)).toContain("refreshed");
  });
});
