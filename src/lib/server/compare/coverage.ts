/**
 * Ingestion coverage comparison.
 *
 * Each system crawls the same sitemap with its own scraper, so the two indexes
 * do not contain the same pages — a scraper may skip English-language pages,
 * for one. A Recall@K of 0 is therefore ambiguous between "never
 * ingested" and "failed to retrieve", and blaming the retriever for a page the
 * crawler never fetched would be wrong. These helpers make the distinction
 * explicit.
 *
 * URLs are normalised with the collector's own `normalizeUrl`, so coverage
 * matching and retrieval scoring agree on what counts as the same page.
 */
import { normalizeUrl } from '$lib/server/collector/scoring';
import type { CoverageManifest, CoverageReport } from '$lib/types/compare';

function normalizedSet(manifest: CoverageManifest): Set<string> {
  return new Set(manifest.ingestedUrls.map(normalizeUrl));
}

export function diffCoverage(
  a: CoverageManifest | null,
  b: CoverageManifest | null,
  groundTruthUrls: string[]
): CoverageReport | null {
  if (!a || !b) return null;

  const setA = normalizedSet(a);
  const setB = normalizedSet(b);

  // Deduplicate before counting. Two manifests are produced by two different
  // drivers, and a page reachable under both `/p` and `/p/` would otherwise be
  // counted twice — inflating the crawl-difference figures shown to the reader,
  // which is precisely the kind of plausible-but-wrong number this panel exists
  // to prevent. Dedupe on the normalised form but report the original URLs.
  const uniqueOriginals = (manifest: CoverageManifest): string[] => {
    const seen = new Set<string>();
    return manifest.ingestedUrls.filter((u) => {
      const key = normalizeUrl(u);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  const urlsA = uniqueOriginals(a);
  const urlsB = uniqueOriginals(b);

  const onlyInA = urlsA.filter((u) => !setB.has(normalizeUrl(u)));
  const onlyInB = urlsB.filter((u) => !setA.has(normalizeUrl(u)));
  const inBoth = urlsA.filter((u) => setB.has(normalizeUrl(u))).length;

  return {
    onlyInA,
    onlyInB,
    inBoth,
    missingGroundTruthA: groundTruthUrls.filter((u) => !setA.has(normalizeUrl(u))),
    missingGroundTruthB: groundTruthUrls.filter((u) => !setB.has(normalizeUrl(u))),
  };
}

/**
 * True when a system's index contains none of a question's ground-truth pages,
 * so retrieval never had a chance. Without a manifest this returns false —
 * missing data is not evidence of a missing page.
 */
export function isNotIngested(
  expectedUrls: string[],
  manifest: CoverageManifest | null | undefined
): boolean {
  if (!manifest || expectedUrls.length === 0) return false;
  const ingested = normalizedSet(manifest);
  return !expectedUrls.some((u) => ingested.has(normalizeUrl(u)));
}
