import { manaCostPieces } from "./mana-pips";

const symbolFiles = import.meta.glob<string>(
  "../node_modules/mtg-crucible/assets/symbols/**/*.svg",
  { eager: true, exhaustive: true, query: "?url", import: "default" },
);

function symbolUrls(): Map<string, string> {
  const urls = new Map<string, string>();
  for (const [path, url] of Object.entries(symbolFiles)) {
    const key = path.split(/[/\\]/).pop()?.replace(/\.svg$/i, "") ?? "";
    if (!key) continue;
    if (urls.has(key)) throw new Error(`Crucible has two mana symbols named ${key}`);
    urls.set(key, url);
  }
  return urls;
}

const symbols = symbolUrls();

export function ManaCost({ cost }: { cost: string }) {
  const pieces = manaCostPieces(cost, (key) => symbols.has(key));
  if (!pieces.length) return null;
  return <span className="mana-cost">
    {pieces.map((piece, index) => {
      if (piece.kind === "text") return <span key={index}>{piece.text}</span>;
      return <span key={index} className={piece.hybrid ? "mana-pip-slot hybrid" : "mana-pip-slot"}>
        <span className="mana-cost-token">{piece.token}</span>
        <img className="mana-pip" alt="" src={symbols.get(piece.key)} data-symbol={piece.key} />
      </span>;
    })}
  </span>;
}
