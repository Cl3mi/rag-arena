import { describe, expect, it } from 'vitest';
import { lexicalPrefix, lexicalTerms, rankEvidencePassages } from './evidence';
import type { SearchResult } from '$lib/types';

function chunk(id: string, documentId: string, url: string, content: string, score = 0.5): SearchResult {
  return { id, documentId, sourceUrl: url, sourceTitle: url, content, score, metadata: {} };
}

describe('rankEvidencePassages', () => {
  it('normalizes contact intent and German noun forms for lexical search', () => {
    expect(lexicalTerms('Wie erreiche ich den Kundendienst?')).toContain('kontakt');
    expect(lexicalPrefix('kontaktieren')).toBe('konta');
    expect(lexicalPrefix('prüfungen')).toBe('prüf');
  });

  it('covers separate requested facts from one source', () => {
    const results = rankEvidencePassages('Kann ich in Wien Produkte sofort mitnehmen und Maschinen reparieren lassen?', [
      chunk('wien', 'wien', 'https://example.com/filialen/wien/',
        'Im Shop Wien sind Produkte sofort verfügbar und können direkt mitgenommen werden.\n\n' +
        'Reinigungsmaschinen reparieren wir direkt vor Ort.\n\n' +
        'Im Shop Wien sind viele Produkte sofort verfügbar.'),
    ], 2);

    expect(results).toHaveLength(2);
    expect(results.some((result) => result.content.includes('reparieren'))).toBe(true);
    expect(results.some((result) => result.content.includes('sofort verfügbar'))).toBe(true);
  });

  it('prefers the named branch and keeps the answer-bearing passage', () => {
    const results = rankEvidencePassages('Kann ich in Graz außerhalb der Öffnungszeiten abholen?', [
      chunk('linz', 'linz', 'https://example.com/filialen/linz/', 'Öffnungszeiten: Mo-Fr 08:00-17:00 Uhr. Abholung nur im Shop.', 0.8),
      chunk('graz-intro', 'graz', 'https://example.com/filialen/graz/', 'Die Filiale Graz bietet Beratung vor Ort.\n\nBestellungen können auch außerhalb der Shop-Öffnungszeiten rund um die Uhr abgeholt werden.', 0.4),
    ], 2);

    expect(results[0].documentId).toBe('graz');
    expect(results[0].content).toContain('außerhalb der Shop-Öffnungszeiten');
  });

  it('keeps table labels with the selected numeric row', () => {
    const results = rankEvidencePassages('Wie viel verbraucht Typ 1000?', [
      chunk('types', 'types', 'https://example.com/modelle/', '| Typ | Verbrauch |\n| --- | --- |\n| Typ 500 | 362 kg/h |\n| Typ 1000 | 705 kg/h |'),
    ], 1);

    expect(results[0].content).toContain('Typ 1000 | 705 kg/h');
    expect(results[0].content).toContain('Typ | Verbrauch');
  });

  it('extracts the matching row from a long type table', () => {
    const rows = Array.from({ length: 90 }, (_, i) => `| Typ ${i + 100} | ${i + 200} kg/h |`);
    rows.push('| Typ 1000 | 705 kg/h |');
    const results = rankEvidencePassages('Verbrauch für Typ 1000', [
      chunk('types', 'types', 'https://example.com/modelle/', ['| Typ | Verbrauch |', '| --- | --- |', ...rows].join('\n')),
    ], 1);

    expect(results[0].content).toContain('Typ 1000 | 705 kg/h');
    expect(results[0].content).not.toContain('Typ 100 |');
    expect(results[0].content).toContain('| Typ | Verbrauch |');
  });

  it('selects the relevant paragraph from a long chunk', () => {
    const results = rankEvidencePassages('Gibt es berührungslose Spender für Waschräume?', [
      chunk('washroom', 'washroom', 'https://example.com/loesungen/waschraum/', 'Die Akademie bietet Kurse für Reinigungskräfte.\n\nIm Waschraum stehen sensorische, berührungslose Spender zur Verfügung.\n\nDas Unternehmen unterstützt Sportvereine.'),
    ], 1);

    expect(results[0].content).toContain('berührungslose Spender');
    expect(results[0].content).not.toContain('Sportvereine');
  });
});
