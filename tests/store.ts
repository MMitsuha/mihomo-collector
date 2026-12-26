import type { TestContext } from "node:test";
import { openStore } from "../lib/database.ts";

export function memoryStore(t: TestContext) {
  const store = openStore("");
  t.after(() => store.database.close());
  return store;
}
