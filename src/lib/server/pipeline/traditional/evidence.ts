/** Select compact, source-attributed passages from traditional chunks. */
import type { SearchResult } from '$lib/types';

const STOPWORDS = new Set([
  'aber', 'auch', 'dann', 'dass', 'dein', 'deine', 'dem', 'den', 'der', 'des',
  'die', 'dies', 'eine', 'einen', 'einer', 'eines', 'für', 'haben', 'hier',
  'ihre', 'ihren', 'ihrem', 'kann', 'können', 'mein', 'meine', 'mich', 'mir',
  'nach', 'noch', 'oder', 'sich', 'sind', 'über', 'und', 'uns', 'von', 'wann',
  'was', 'welche', 'welcher', 'welches', 'werden', 'wie', 'wird', 'wir', 'wo',
  'with', 'what', 'when', 'where', 'which', 'will', 'would', 'your', 'that',
  'this', 'from', 'have', 'does', 'there', 'their', 'about', 'into', 'for',
  'the', 'and', 'are', 'can', 'you', 'our', 'ist', 'bei', 'ein', 'als', 'auf',
  'bietet', 'gibt', 'braucht',
]);

function tokens(text: string): string[] {
  return (text.toLocaleLowerCase('de').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((term) => (term.length >= 3 || /^\d+$/.test(term)) && !STOPWORDS.has(term));
}

export function lexicalTerms(query: string): string[] {
  const terms = tokens(query);
  if (/\b(kontakt\w*|erreich\w*|anfrag\w*|contact\w*|reach\w*|inquir\w*)\b/iu.test(query)) {
    terms.push('kontakt');
  }
  if (/\bnur\s+vor\s+ort\b/iu.test(query)) terms.push('online');
  return [...new Set(terms)].slice(0, 12);
}

export function lexicalPrefix(term: string): string {
  if (term.startsWith('prüf')) return 'prüf';
  return term.length >= 8 ? term.slice(0, 5) : term;
}

function matches(term: string, passage: Set<string>): boolean {
  if (passage.has(term)) return true;
  if (term.startsWith('angab') && (passage.has('infos') || passage.has('informationen'))) return true;
  if (term.startsWith('berührungslos') || term.startsWith('kontaktlos')) {
    if ([...passage].some((word) => word.startsWith('sensorisch') || word.startsWith('sensor'))) return true;
  }
  if (term.length >= 7) {
    const stem = lexicalPrefix(term);
    return [...passage].some((word) => word.startsWith(stem));
  }
  return false;
}

function passages(content: string, contactIntent: boolean): string[] {
  const rawBlocks = content.split(/\n\s*\n+/).map((block) => block.trim()).filter(Boolean);
  const blocks: string[] = [];
  for (let index = 0; index < rawBlocks.length; index++) {
    const block = rawBlocks[index];
    if (/^#{1,6}\s+[^\n]+$/.test(block) && rawBlocks[index + 1]) {
      blocks.push(`${block}\n${rawBlocks[++index]}`);
    } else {
      blocks.push(block);
    }
  }
  const windows = blocks.flatMap((block, index) => {
    if (!contactIntent) {
      const next = blocks[index + 1];
      return block.length < 300 && next && /^\s*[-*]\s/m.test(next)
        ? [`${block}\n${next}`] : [block];
    }
    if (block.length >= 160) return [block];
    let combined = block;
    for (let next = index + 1; next < Math.min(blocks.length, index + 7) && combined.length < 650; next++) {
      combined += `\n${blocks[next]}`;
    }
    return [combined];
  });
  return windows.flatMap((block) => {
    if (/^\s*\|.*\|\s*$/m.test(block)) {
      // Repeat the header for each row of a long table. This keeps values tied
      // to their type and unit while avoiding the entire table in the prompt.
      if (block.length <= 1400) return [block];
      const lines = block.split('\n').filter(Boolean);
      const headerCount = lines[1]?.includes('---') ? 2 : 1;
      const header = lines.slice(0, headerCount).join('\n');
      return lines.slice(headerCount).map((row) => `${header}\n${row}`);
    }
    if (block.length <= 1400) return [block];
    const pieces: string[] = [];
    let remaining = block;
    while (remaining.length > 1400) {
      const boundary = remaining.lastIndexOf(' ', 1400);
      const end = boundary >= 700 ? boundary : 1400;
      pieces.push(remaining.slice(0, end));
      remaining = remaining.slice(end).trimStart();
    }
    if (remaining) pieces.push(remaining);
    return pieces;
  });
}

function evidenceText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .trim();
}

function numericIdentifier(query: string): string | null {
  const identifiers = [...query.toLocaleLowerCase('de').matchAll(/\b(?:typ|type|modell|model)\s*[- ]?\s*(\d+)\b/gu)]
    .map((match) => match[1]);
  const unique = [...new Set(identifiers)];
  return unique.length === 1 ? unique[0] : null;
}

/** Pure ranking function, also used by the retrieval regression tests. */
export function rankEvidencePassages(query: string, chunks: SearchResult[], topK = 5): SearchResult[] {
  if (topK <= 0 || chunks.length === 0) return [];
  const terms = lexicalTerms(query);
  const identifier = numericIdentifier(query);
  const contactIntent = /\b(erreich\w*|anfrag\w*|kontakt\w*|contact\w*|reach\w*|inquir\w*)\b/iu.test(query);
  const generalContact = contactIntent && /\b(allgemein\w*|general\w*)\b/iu.test(query);
  const sources = new Map<string, Set<string>>();
  for (const chunk of chunks) {
    const source = `${chunk.sourceTitle ?? ''} ${chunk.sourceUrl ?? ''}`;
    const sourceWords = new Set(tokens(source));
    for (const term of terms) {
      if (matches(term, sourceWords)) {
        const docs = sources.get(term) ?? new Set<string>();
        docs.add(chunk.documentId);
        sources.set(term, docs);
      }
    }
  }

  const candidates: Array<SearchResult & { matchedTerms: string[]; words: Set<string> }> = [];
  for (const chunk of chunks) {
    const sourceText = `${chunk.sourceTitle ?? ''} ${chunk.sourceUrl ?? ''}`;
    const rareSourceMatches = terms.filter((term) => sources.get(term)?.size === 1
      && matches(term, new Set(tokens(sourceText))));
    for (const passage of passages(chunk.content, contactIntent)) {
      if (/\brequested_url:\s*https?:\/\//i.test(passage) && /\bscraped_at:/i.test(passage)) continue;
      const scorable = evidenceText(passage);
      if (scorable.length < 15 && !passage.includes('|')) continue;
      const passageWords = new Set(tokens(scorable));
      const matchedTerms = terms.filter((term) => matches(term, passageWords));
      const coverage = terms.length ? matchedTerms.length / terms.length : 0;
      const contactSignals = contactIntent ? [
        /\b(?:tel\.?|telefon|phone)\b.{0,35}\d{4}/iu.test(scorable),
        /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(scorable),
        /kontaktformular|contact form/iu.test(scorable),
      ].filter(Boolean).length : 0;
      const sourceBonus = rareSourceMatches.length ? 0.32 : 0;
      const identifierInPassage = identifier ? passageWords.has(identifier) : false;
      const identifierInSource = identifier ? sourceText.includes(identifier) : false;
      const otherType = identifier && /\b(?:typ|type|modell|model)\s*[- ]?\s*\d+\b/iu.test(passage);
      const otherSourceType = identifier && /(?:typ|type|modell|model)\s*[- ]?\s*\d+/iu.test(sourceText)
        && !identifierInSource;
      if (otherSourceType) continue;
      const identifierScore = otherType && !identifierInPassage
        ? -0.4 : identifierInPassage ? 0.15 : identifierInSource ? 0.08 : 0;
      const score = 0.28 * chunk.score + 0.62 * coverage + sourceBonus + identifierScore
        + 0.14 * contactSignals + (contactSignals >= 2 ? 0.2 : 0)
        + (generalContact && /\binfo@[\w.-]+/iu.test(scorable) ? 0.4 : 0)
        + (generalContact && /kontaktformular|contact form/iu.test(scorable) ? 0.2 : 0)
        - (generalContact && /technische servicehotline|akademie|personalabteilung/iu.test(scorable) ? 0.25 : 0);
      candidates.push({ ...chunk, content: scorable, score, matchedTerms, words: passageWords });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const chosen: typeof candidates = [];
  const perDocument = new Map<string, number>();
  const seen = new Set<string>();
  const covered = new Set<string>();
  while (chosen.length < topK) {
    const candidate = candidates
      .filter((entry) => (perDocument.get(entry.documentId) ?? 0) < 2
        && !seen.has(`${entry.documentId}:${entry.content}`))
      .sort((a, b) => {
        const selectionScore = (entry: typeof a) => {
          const newTerms = entry.matchedTerms.filter((term) => !covered.has(term)).length;
          const similar = chosen.some((prior) => {
            if (prior.documentId !== entry.documentId) return false;
            const intersection = [...entry.words].filter((word) => prior.words.has(word)).length;
            const union = entry.words.size + prior.words.size - intersection;
            return union > 0 && intersection / union > 0.5;
          });
          return entry.score + 0.3 * newTerms / Math.max(1, terms.length) - (similar ? 0.5 : 0);
        };
        return selectionScore(b) - selectionScore(a) || a.id.localeCompare(b.id);
      })[0];
    if (!candidate) break;
    const key = `${candidate.documentId}:${candidate.content}`;
    seen.add(key);
    chosen.push(candidate);
    for (const term of candidate.matchedTerms) covered.add(term);
    perDocument.set(candidate.documentId, (perDocument.get(candidate.documentId) ?? 0) + 1);
  }
  return chosen.map(({ matchedTerms: _matchedTerms, words: _words, ...result }) => result);
}

/** One embedding call, then inexpensive full-chunk expansion for the leading pages. */
export async function searchChunkEvidence(query: string, topK = 5): Promise<SearchResult[]> {
  topK = Math.max(1, Math.min(8, Math.floor(topK)));
  const { getChunksByDocumentId, hybridSearch } = await import('./retriever');
  const candidates = await hybridSearch(query, { topK: Math.max(30, topK * 6), minScore: 0.1, maxPerDocument: 3 });
  const documentScores = new Map<string, number>();
  for (const result of candidates) {
    if (!documentScores.has(result.documentId)) documentScores.set(result.documentId, result.score);
  }
  const topDocumentIds = [...documentScores.keys()].slice(0, 8);
  const expanded = await Promise.all(topDocumentIds.map((id) => getChunksByDocumentId(id)));
  const allChunks = expanded.flatMap((chunks, index) => chunks.map((chunk) => ({
    ...chunk,
    score: documentScores.get(topDocumentIds[index]) ?? 0,
  })));
  return rankEvidencePassages(query, allChunks, topK);
}

export function formatEvidenceContext(results: SearchResult[]): string[] {
  return results.map((result, index) => {
    const sectionTitle = result.metadata && 'sectionTitle' in result.metadata
      ? result.metadata.sectionTitle : undefined;
    const section = typeof sectionTitle === 'string' ? ` · ${sectionTitle}` : '';
    return `[${index + 1}] ${result.sourceTitle ?? 'Webseite'}${section}\n${result.sourceUrl ?? ''}\n${result.content}`;
  });
}
