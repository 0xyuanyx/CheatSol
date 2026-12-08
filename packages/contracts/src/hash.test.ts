import { strict as assert } from "node:assert";
import { test } from "node:test";
import { hashObject, sha256 } from "./index";

test("canonical hashes use recursive lexical key order and preserve array order", async () => {
  const bytes = new TextEncoder().encode('{"entries":[{"10":"a","2":"b"},1]}');
  const value = { intentHash: "excluded", entries: [{ 2: "b", 10: "a" }, 1] };
  assert.equal(await hashObject(value, "intentHash"), await sha256(bytes));
  assert.notEqual(
    await hashObject(value, "intentHash"),
    await hashObject({ entries: [...value.entries].reverse() }),
  );
});

test("missing and non-finite inputs cannot silently hash as valid JSON data", () => {
  for (const invalid of [undefined, NaN, Infinity, 1n, new Array(1)]) {
    assert.throws(() => hashObject({ invalid }), /finite JSON/);
  }
});
