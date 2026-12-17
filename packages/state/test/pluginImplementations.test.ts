import { describe, expect, it } from 'vitest';
import { findPluginImplementation, listPluginImplementations, verifiedPluginModel } from '../src';

describe('plugin implementation catalog', () => {
  it('looks up the verified model by implementation hash and core version', () => {
    const hash = '0x132423cedb22807ec61b728465d65a4930628af1135b273bc3a24c7cab733473';
    const entry = findPluginImplementation(hash.toUpperCase());
    expect(entry?.codeHash).toBe(hash);
    expect(entry?.verifiedCoreVersions).toEqual(['1.0']);
    expect(verifiedPluginModel(hash, '1.0')?.kind).toBe('base-plugin-v1');
    expect(verifiedPluginModel(hash, '1.1')).toBeUndefined();
    expect(findPluginImplementation(hash.slice(0, 12))).toBeUndefined();
  });

  it('lets different implementation hashes share a quote model', () => {
    const entries = listPluginImplementations();
    const defaults = entries.filter((entry) => entry.quoteModel.kind === 'default');
    expect(defaults.length).toBeGreaterThan(1);
    for (const entry of entries) {
      expect(entry.codeHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(entry.verifiedCoreVersions.length).toBeGreaterThan(0);
      for (const version of entry.verifiedCoreVersions) {
        expect(verifiedPluginModel(entry.codeHash, version)).toEqual(entry.quoteModel);
      }
    }
  });

  it('uses the same verified model for the shared 1.2.2 and 1.2.3 adapter', () => {
    const nami = listPluginImplementations().find((entry) => entry.quoteModel.kind === 'nami')!;
    expect(nami.verifiedCoreVersions).toEqual(['1.2.3']);
    expect(nami.mevx).toBe(true);
    expect(verifiedPluginModel(nami.codeHash, '1.2.2')).toEqual(nami.quoteModel);
    expect(verifiedPluginModel(nami.codeHash, '1.2.1')).toBeUndefined();
  });
});
