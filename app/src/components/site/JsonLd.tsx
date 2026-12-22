/**
 * Structured data of a page. The data comes from files in the repository, never from a visitor.
 * Author: Anton Carlo Santoro
 */
export function JsonLd({ data }: { data: unknown }) {
  const text = JSON.stringify(data).replace(/</g, '\\' + 'u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: text }} />;
}
