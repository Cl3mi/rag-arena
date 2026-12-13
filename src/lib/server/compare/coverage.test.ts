import { describe, it, expect } from 'vitest';
import { diffCoverage, isNotIngested } from './coverage';
import type { CoverageManifest } from '$lib/types/compare';

const manifest = (label: string, urls: string[]): CoverageManifest => ({
  systemLabel: label,
  ingestedUrls: urls,
  counts: { ingested: urls.length },
});

describe('diffCoverage', () => {
  it('splits URLs into only-in-A, only-in-B and both', () => {
    const r = diffCoverage(
      manifest('a', ['https://x.tld/1', 'https://x.tld/2']),
      manifest('b', ['https://x.tld/2', 'https://x.tld/3']),
      []
    );
    expect(r!.onlyInA).toEqual(['https://x.tld/1']);
    expect(r!.onlyInB).toEqual(['https://x.tld/3']);
    expect(r!.inBoth).toBe(1);
  });

  it('normalises trailing slashes and case before comparing', () => {
    const r = diffCoverage(
      manifest('a', ['https://X.tld/Page/']),
      manifest('b', ['https://x.tld/page']),
      []
    );
    expect(r!.onlyInA).toEqual([]);
    expect(r!.onlyInB).toEqual([]);
    expect(r!.inBoth).toBe(1);
  });

  it('reports ground-truth URLs missing from each system', () => {
    const r = diffCoverage(
      manifest('a', ['https://x.tld/1']),
      manifest('b', ['https://x.tld/2']),
      ['https://x.tld/1', 'https://x.tld/2']
    );
    expect(r!.missingGroundTruthA).toEqual(['https://x.tld/2']);
    expect(r!.missingGroundTruthB).toEqual(['https://x.tld/1']);
  });

  it('returns null when either manifest is missing', () => {
    expect(diffCoverage(null, manifest('b', []), [])).toBeNull();
    expect(diffCoverage(manifest('a', []), null, [])).toBeNull();
  });

  it('does not double-count a page listed twice under different formatting', () => {
    const r = diffCoverage(
      manifest('a', ['https://x.tld/p', 'https://x.tld/p/', 'https://x.tld/only-a']),
      manifest('b', ['https://x.tld/p']),
      []
    );
    expect(r!.inBoth).toBe(1);
    expect(r!.onlyInA).toEqual(['https://x.tld/only-a']);
  });

  it('deduplicates onlyInA so a repeated page is reported once', () => {
    const r = diffCoverage(
      manifest('a', ['https://x.tld/dup', 'https://x.tld/dup/']),
      manifest('b', []),
      []
    );
    expect(r!.onlyInA).toEqual(['https://x.tld/dup']);
    expect(r!.inBoth).toBe(0);
  });
});

describe('isNotIngested', () => {
  const m = manifest('a', ['https://x.tld/1']);

  it('is true when none of the expected URLs were ingested', () => {
    expect(isNotIngested(['https://x.tld/9'], m)).toBe(true);
  });

  it('is false when at least one expected URL was ingested', () => {
    expect(isNotIngested(['https://x.tld/1', 'https://x.tld/9'], m)).toBe(false);
  });

  it('is false without a manifest — absence of data is not evidence', () => {
    expect(isNotIngested(['https://x.tld/9'], null)).toBe(false);
  });

  it('is false when the row has no ground truth to miss', () => {
    expect(isNotIngested([], m)).toBe(false);
  });
});
