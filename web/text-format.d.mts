import type { StructuredAbilities } from "mtg-crucible/parser";

export type TextStyle = { field?: string; text: string; markup: string };
export function plainText(markup: string): string;
export function markupFor(styles: readonly TextStyle[], field: string, text: string): string;
export function mapAbilityText(
  abilities: StructuredAbilities | undefined,
  map: (field: string, text: string) => string,
): StructuredAbilities | undefined;
