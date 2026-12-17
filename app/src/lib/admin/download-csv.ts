/**
 * Hands a CSV text to the browser as a file download. The byte-order mark makes
 * spreadsheet programs read the file as UTF-8.
 *
 * Author: Anton Carlo Santoro
 */
const BOM = String.fromCharCode(0xfeff);

export function downloadCsv(fileName: string, csv: string): void {
  const blob = new Blob([BOM, csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Today's date for file names, in UTC. */
export function csvDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}
