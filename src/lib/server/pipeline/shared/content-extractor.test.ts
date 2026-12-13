import { describe, expect, it } from 'vitest';
import { extractContent } from './content-extractor';

describe('extractContent', () => {
  it('retains location details in main content when the introduction is short', () => {
    const html = `<html><head><title>Filiale Graz</title></head><body>
      <header>Site navigation and account links</header>
      <main>
        <article><h1>Filiale Graz</h1><p>Reinigungsmittel shoppen,
        Maschinen testen und sich vor Ort beraten lassen.</p></article>
        <section><h2>Shop und 24/7 Warenabholung</h2>
        <p>Holen Sie Ihre Bestellung rund um die Uhr ab.</p>
        <p>Im Shop sind Produkte sofort verfügbar. Unsere Fachleute beraten
        Sie zu Reinigungsmaschinen, Produkten und deren Anwendung.</p></section>
        <section><h2>Reparatur vor Ort</h2><p>Unser Team repariert
        Reinigungsmaschinen direkt am Standort in Graz.</p></section>
        <section><h2>Kontakt</h2><p>Besuchen Sie die Filiale Graz.
        Wir helfen bei Fragen zu Abholung, Bestellung und Reparatur.</p></section>
      </main><footer>Unrelated footer</footer>
    </body></html>`;

    const result = extractContent(html, 'https://example.com/filialen/graz/');

    expect(result.markdownContent).toContain('24/7 Warenabholung');
    expect(result.markdownContent).toContain('Reparatur vor Ort');
    expect(result.markdownContent).not.toContain('Unrelated footer');
  });
});
