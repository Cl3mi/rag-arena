/**
 * The shared ground-truth question set bundled into the collector image.
 *
 * Both parties run the same image, so both score against the same questions and
 * the same expected URLs. The host application cannot alter what "correct
 * retrieval" means — it only supplies a `queryId`.
 *
 * Uses `process.env` rather than `$env/dynamic/private` so this module stays
 * importable from unit tests outside the SvelteKit runtime.
 */
import { readFileSync } from 'node:fs';

export interface PublicQuery {
  id: string;
  query: string;
  category: string | null;
  difficulty: string | null;
  expectedUrls: string[];
}

export interface QuestionSetFile {
  version: string;
  queries: PublicQuery[];
}

export class QuestionSet {
  private constructor(
    public readonly version: string,
    private readonly queries: PublicQuery[]
  ) {}

  static fromObject(obj: QuestionSetFile): QuestionSet {
    if (!obj || typeof obj.version !== 'string' || !Array.isArray(obj.queries)) {
      throw new Error('Invalid question set: expected { version, queries[] }');
    }
    const queries = obj.queries.map((q) => ({
      id: q.id,
      query: q.query,
      category: q.category ?? null,
      difficulty: q.difficulty ?? null,
      expectedUrls: q.expectedUrls ?? [],
    }));
    return new QuestionSet(obj.version, queries);
  }

  static fromFile(path: string): QuestionSet {
    return QuestionSet.fromObject(JSON.parse(readFileSync(path, 'utf8')));
  }

  list(): PublicQuery[] {
    return this.queries.map((q) => ({ ...q, expectedUrls: [...q.expectedUrls] }));
  }

  get(queryId: string): PublicQuery | null {
    const q = this.queries.find((x) => x.id === queryId);
    return q ? { ...q, expectedUrls: [...q.expectedUrls] } : null;
  }

  expectedUrls(queryId: string): string[] {
    const q = this.queries.find((x) => x.id === queryId);
    if (!q) throw new Error(`unknown queryId: ${queryId}`);
    return [...q.expectedUrls];
  }
}

let cached: QuestionSet | null = null;

/** Runtime singleton, loaded from QUESTIONS_PATH (default: the bundled seed). */
export function getQuestionSet(): QuestionSet {
  if (cached) return cached;
  const path = process.env.QUESTIONS_PATH || '/app/seed/questions.json';
  cached = QuestionSet.fromFile(path);
  return cached;
}
