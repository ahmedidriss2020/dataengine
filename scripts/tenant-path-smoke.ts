/**
 * The storage-key tenancy check.
 *
 * Two routes hand an object key to the service-role client, which bypasses RLS
 * and will sign or record any key in the bucket: the download route signs
 * `result.export_path`, and the agent callback route records
 * `result.parquet_path` as a dataset version. Neither string comes from the
 * caller's session -- both come from whatever completed the job -- so the
 * authorization those routes perform on the *caller* says nothing at all about
 * them. `isInsideTenantPrefix` is the comparison that closes that, and this
 * suite is what stops it being loosened by accident.
 *
 * What is tested here is one sentence: a key is acceptable only if it opens with
 * this job's own org and workspace. Everything below is a way of getting that
 * wrong that a reasonable person might not notice in review.
 *
 * Usage: npm run test:tenant-path
 */

import assert from 'node:assert/strict';

import { isInsideTenantPrefix } from '../apps/web/src/lib/storage';

let failures = 0;

function check(name: string, run: () => void) {
  try {
    run();
    console.log(`  ok    ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error instanceof Error ? error.message : String(error)}`);
  }
}

const ORG = '11111111-1111-4111-8111-111111111111';
const WORKSPACE = '22222222-2222-4222-8222-222222222222';
// Same shape, different firm. The one an attacker would name.
const OTHER_ORG = '33333333-3333-4333-8333-333333333333';
const OTHER_WORKSPACE = '44444444-4444-4444-8444-444444444444';

check('the real export layout is accepted', () => {
  assert.equal(
    isInsideTenantPrefix(`${ORG}/${WORKSPACE}/2026-08/dataset__job__export.xlsx`, ORG, WORKSPACE),
    true,
  );
});

check('the real parquet layout is accepted', () => {
  assert.equal(
    isInsideTenantPrefix(`${ORG}/${WORKSPACE}/dataset-id/job-id.parquet`, ORG, WORKSPACE),
    true,
  );
});

check('a period segment from another month is still accepted', () => {
  // The check must not depend on the clock. A job that runs across midnight on
  // the last of the month reports a key built under the previous period, and a
  // check that rejected it would fire once a month and then be deleted.
  assert.equal(
    isInsideTenantPrefix(`${ORG}/${WORKSPACE}/2019-01/anything.xlsx`, ORG, WORKSPACE),
    true,
  );
});

check("another firm's key is refused", () => {
  assert.equal(
    isInsideTenantPrefix(
      `${OTHER_ORG}/${OTHER_WORKSPACE}/2026-08/dataset__job__export.xlsx`,
      ORG,
      WORKSPACE,
    ),
    false,
  );
});

check('the right org with the wrong workspace is refused', () => {
  // Two clients of the same accounting firm. Sharing an org is not sharing a
  // workspace, and the workspace is what the product meters and isolates on.
  assert.equal(
    isInsideTenantPrefix(`${ORG}/${OTHER_WORKSPACE}/2026-08/export.xlsx`, ORG, WORKSPACE),
    false,
  );
});

check('a traversal out of the tenant prefix is refused', () => {
  assert.equal(
    isInsideTenantPrefix(
      `${ORG}/${WORKSPACE}/../../${OTHER_ORG}/${OTHER_WORKSPACE}/export.xlsx`,
      ORG,
      WORKSPACE,
    ),
    false,
  );
});

check('a bare .. segment anywhere is refused', () => {
  assert.equal(isInsideTenantPrefix(`${ORG}/${WORKSPACE}/2026-08/../x.xlsx`, ORG, WORKSPACE), false);
});

check('a filename merely containing dots is accepted', () => {
  // `..` is refused as a path segment, not as a substring. A customer file
  // called "accounts..2026.xlsx" is a real filename, not a traversal.
  assert.equal(
    isInsideTenantPrefix(`${ORG}/${WORKSPACE}/2026-08/accounts..2026.xlsx`, ORG, WORKSPACE),
    true,
  );
});

check('an id that merely starts with ours is refused', () => {
  // The prefix ends in a slash for this reason. Without it, a workspace whose id
  // began with the target's would pass -- unreachable with uuids, and exactly
  // the assumption that stops holding the day ids are ever anything else.
  assert.equal(isInsideTenantPrefix(`${ORG}/${WORKSPACE}extra/export.xlsx`, ORG, WORKSPACE), false);
});

check('a key with no tenant segments at all is refused', () => {
  assert.equal(isInsideTenantPrefix('export.xlsx', ORG, WORKSPACE), false);
});

check('an absolute-looking key is refused', () => {
  assert.equal(
    isInsideTenantPrefix(`/${ORG}/${WORKSPACE}/2026-08/export.xlsx`, ORG, WORKSPACE),
    false,
  );
});

check('the empty key is refused', () => {
  assert.equal(isInsideTenantPrefix('', ORG, WORKSPACE), false);
});

console.log(failures === 0 ? '\nall checks passed\n' : `\n${failures} check(s) failed\n`);
process.exit(failures === 0 ? 0 : 1);
