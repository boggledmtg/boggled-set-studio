import common from "mtg-crucible/assets/symbols/set/set-common.svg?url";
import uncommon from "mtg-crucible/assets/symbols/set/set-uncommon.svg?url";
import rare from "mtg-crucible/assets/symbols/set/set-rare.svg?url";
import mythic from "mtg-crucible/assets/symbols/set/set-mythic.svg?url";

export const defaultSetIcons = { common, uncommon, rare, mythic };
export const setRarities = ["common", "uncommon", "rare", "mythic"] as const;
export type SetRarity = typeof setRarities[number];
export type SetIcons = Partial<Record<SetRarity, string>>;

export function iconBase64(file: File): Promise<string> {
  if (file.size > 1024 * 1024) return Promise.reject(new Error("Set icon must be at most 1 MiB."));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
