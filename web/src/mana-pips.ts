// Crucible looks symbols up by a lowercase key with slashes removed and infinity aliased.
export function normalizeManaKey(symbol: string): string {
  return symbol.toLowerCase().replaceAll("/", "").replace(/∞|infinity/g, "inf");
}

export type ManaPiece =
  | { kind: "text"; text: string }
  | { kind: "symbol"; token: string; key: string; hybrid: boolean };

export function manaCostPieces(cost: string, known: (key: string) => boolean): ManaPiece[] {
  const pieces: ManaPiece[] = [];
  const pattern = /\{([^}]+)\}/g;
  let cursor = 0;
  for (const match of cost.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) pieces.push({ kind: "text", text: cost.slice(cursor, start) });
    const body = match[1];
    const key = normalizeManaKey(body);
    if (known(key)) pieces.push({ kind: "symbol", token: match[0], key, hybrid: body.includes("/") });
    else pieces.push({ kind: "text", text: match[0] });
    cursor = start + match[0].length;
  }
  if (cursor < cost.length) pieces.push({ kind: "text", text: cost.slice(cursor) });
  return pieces;
}
