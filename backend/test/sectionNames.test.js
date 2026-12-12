import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAscSectionName, sectionMatchKey } from '../src/utils/sectionNames.js';

test('normalizes aSc Physics section headers to roster section names', () => {
  assert.equal(normalizeAscSectionName('PHY-BS.PHY1 A M'), 'BS.PHY1-A');
  assert.equal(normalizeAscSectionName('PHY-BS.PHY 1 A M'), 'BS.PHY1-A');
  assert.equal(normalizeAscSectionName('PHY-BS.PHYPHY3 A M'), 'BS.PHY3-A');
  assert.equal(normalizeAscSectionName('PHY-MPHIL.PHY1'), 'MPHIL.PHY1-SS');
  assert.equal(normalizeAscSectionName('PHY-PHD.PHY1'), 'PhD.PHY1-SS');
  assert.equal(normalizeAscSectionName('BS.PHY5-A'), 'BS.PHY5-A');
});

test('matches already-imported duplicate-prefix Physics timetable sections', () => {
  assert.equal(sectionMatchKey('BS.PHYPHY1 A M', 'PHY'), 'BSPHY1A');
  assert.equal(sectionMatchKey('BS.PHYPHY3 A M', 'PHY'), 'BSPHY3A');
  assert.equal(sectionMatchKey('PHY-MPHIL.PHY1', 'PHY'), 'MPHILPHY1SS');
  assert.equal(sectionMatchKey('PHY-PhD.PHY1', 'PHY'), 'PHDPHY1SS');
  assert.equal(sectionMatchKey('BS.PHYPHY1 A M', 'CS'), 'BSPHYPHY1AM');
});
