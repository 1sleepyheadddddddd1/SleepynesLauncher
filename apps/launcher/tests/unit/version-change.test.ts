import { describe, expect, test } from 'vitest';
import { newProfileName, risksWorlds } from '../../src/renderer/src/version-change';

// Newest first, as Mojang lists them. Year-based ids follow 1.21.x, so comparing the numbers alone isn't enough.
const versions = ['26.1', '1.21.10', '1.21.4', '1.20.1', '1.16.5'].map((id) => ({ id }));
const played = { gameVersion: '1.21.4', lastPlayed: 1 };

describe('risksWorlds', () => {
  test('a played profile going to an older version', () => {
    expect(risksWorlds(played, '1.16.5', versions)).toBe(true);
    expect(risksWorlds({ ...played, gameVersion: '26.1' }, '1.21.10', versions)).toBe(true);
  });
  test('not when going to a newer version, or to the same one', () => {
    expect(risksWorlds(played, '1.21.10', versions)).toBe(false);
    expect(risksWorlds(played, '26.1', versions)).toBe(false);
    expect(risksWorlds(played, '1.21.4', versions)).toBe(false);
  });
  test('not when there are no worlds yet', () => {
    expect(risksWorlds({ ...played, lastPlayed: null }, '1.16.5', versions)).toBe(false);
    expect(risksWorlds({ ...played, gameVersion: null }, '1.16.5', versions)).toBe(false);
  });
  test('warns when the current version is not in the list, since its age is unknown', () => {
    expect(risksWorlds({ ...played, gameVersion: '25w14a' }, '1.21.4', versions)).toBe(true);
  });
});

test('the new profile is named after the old one and its version, within the 32 characters allowed', () => {
  expect(newProfileName('Survival', '1.16.5')).toBe('Survival 1.16.5');
  expect(newProfileName('Survival with my friends 2026 !!', '1.16.5')).toBe('Survival with my friends 1.16.5');
  expect(newProfileName('x'.repeat(32), '1.16.5')).toHaveLength(32);
});
