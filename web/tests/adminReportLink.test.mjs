import test from 'node:test';
import assert from 'node:assert/strict';
import { reportIdFromHash } from '../src/group-site/admin-report-link.ts';

const report = '49e57d83-1a53-4ea1-ab98-53277f198eb8';

test('admin report links resolve the exact canonical report UUID', () => {
  assert.equal(reportIdFromHash(`#report=${report}`), report);
  assert.equal(reportIdFromHash(`#report=${report.toUpperCase()}`), report);
});

test('admin report links ignore malformed fragments and extra instructions', () => {
  for (const hash of ['', '#report=', '#report=../../members', '#report=%2f%2fother.example',
    `#report=${report}&report=${report}`, `#report=${report}/hide`, `#report=${report}%0A`, `#report=${report}\n`]) {
    assert.equal(reportIdFromHash(hash), null, hash);
  }
});
