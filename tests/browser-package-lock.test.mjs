import assert from "node:assert/strict";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { createBrowserPackageLock, sha256Integrity, validateBrowserPackageLock } from "../src/workspace/browser-package-lock.js";

const module = {
  requested: "https://esm.sh/dayjs@1.11.13/es2022/dayjs.bundle.mjs",
  resolved: "https://esm.sh/dayjs@1.11.13/es2022/dayjs.bundle.mjs",
  integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
};
const transitiveBundle = {
  requested: "https://esm.sh/@vendor/utility@2.0.0/es2022/utility.bundle.mjs",
  resolved: "https://esm.sh/@vendor/utility@2.0.0/es2022/utility.bundle.mjs",
  integrity: "sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB="
};

test("browser package locks pin exact direct versions and hash all resolved transitive bundle modules", () => {
  const dependencies = { dayjs: "1.11.13", react: "18.3.1" };
  const lock = createBrowserPackageLock(dependencies, [transitiveBundle, module]);
  assert.equal(lock.schema, "browser-ide-browser-lock");
  assert.deepEqual(Object.keys(lock.dependencies), ["dayjs", "react"]);
  assert.deepEqual(lock.dependencies.dayjs, {
    version: "1.11.13", source: "esm.sh", resolved: "https://esm.sh/dayjs@1.11.13?bundle&target=es2022"
  });
  assert.equal(lock.dependencies.react.source, "bundled-local");
  assert.deepEqual(validateBrowserPackageLock(JSON.stringify(lock), dependencies), lock);
  assert.deepEqual(lock.modules.map((item) => item.requested), [module.requested, transitiveBundle.requested].sort());
});

test("browser lock rejects version drift, unsafe origins, invalid integrity, and non-exact package versions", () => {
  const lock = createBrowserPackageLock({ dayjs: "1.11.13" }, [module]);
  assert.throws(() => validateBrowserPackageLock(lock, { dayjs: "1.11.14" }), /does not match package\.json/);
  assert.throws(() => createBrowserPackageLock({ dayjs: "^1.11.13" }), /exact version/);
  assert.throws(() => createBrowserPackageLock({ fs: "1.0.0" }, [{ ...module, requested: "https://evil.example/pkg.js" }]), /outside the supported trusted/);
  assert.throws(() => createBrowserPackageLock({ dayjs: "1.11.13" }, [{ ...module, integrity: "sha1-bad" }]), /invalid module integrity/);
  assert.throws(() => validateBrowserPackageLock("{", {}), /not valid JSON/);
});

test("package module lock digests use SHA-256 integrity format", async () => {
  const integrity = await sha256Integrity("export const answer = 42;", webcrypto);
  assert.match(integrity, /^sha256-[A-Za-z0-9+/]{43}=$/);
  assert.equal(integrity, await sha256Integrity("export const answer = 42;", webcrypto));
  assert.notEqual(integrity, await sha256Integrity("export const answer = 43;", webcrypto));
});
