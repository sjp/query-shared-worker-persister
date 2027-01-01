/// <reference types="vite/client" />
import { expect, it } from "vitest";
import guide from "../logout.md?raw";

const files = import.meta.glob<string>("./*.ts", { query: "?raw", import: "default", eager: true });

it("is listed in the guide exactly as the browser tests run it", () => {
  const listings = [...guide.matchAll(/^```typescript\n(.*?)^```$/gms)].map(([, code]) => code);

  expect(listings).toEqual([
    files["./session.ts"],
    files["./query-client.ts"],
    files["./per-query-client.ts"],
  ]);
});
