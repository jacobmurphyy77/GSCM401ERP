import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesBasePath } from '../scripts/pages-path.mjs';
test('an explicit empty custom-domain root never falls back to the repository subdirectory', () => {
  assert.equal(pagesBasePath('jacobmurphyy77/GSCM401ERP',''),'');
});
test('normal project Pages builds keep their repository path when no override is set', () => {
  assert.equal(pagesBasePath('jacobmurphyy77/GSCM401ERP',undefined),'/GSCM401ERP');
  assert.equal(pagesBasePath('jacobmurphyy77/jacobmurphyy77.github.io',undefined),'');
});
test('a configured Pages path is used for links and scripts without changing it', () => {
  assert.equal(pagesBasePath('jacobmurphyy77/GSCM401ERP','/GSCM401ERP'),'/GSCM401ERP');
});
