const reportFragment = /^#report=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

export function reportIdFromHash(hash: string): string | null {
  const match = reportFragment.exec(hash);
  return match && match[0] === hash ? match[1].toLowerCase() : null;
}
