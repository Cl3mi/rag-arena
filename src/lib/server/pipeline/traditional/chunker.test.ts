import { describe, expect, it } from 'vitest';
import { chunkWithSections } from './chunker';

describe('traditional chunk tables', () => {
  it('keeps a short labeled table and its section title', () => {
    const chunks = chunkWithSections('## Typ 1000\n\n| Typ | kg/h |\n|---|---|\n| 1000 | 705 |');
    const table = chunks.find((chunk) => chunk.metadata.hasTable);

    expect(table?.content).toContain('| 1000 | 705 |');
    expect(table?.metadata.sectionTitle).toBe('Typ 1000');
  });
});
