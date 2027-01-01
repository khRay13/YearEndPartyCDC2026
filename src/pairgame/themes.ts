// Picture sets for 翻牌對對碰. Each folder in public/pairgame/themes/ is one set: drop pictures in, restart, done.
//   theme.json      { "name": "相似國旗", "order": 3, "fit": "contain" | "cover", "easy": 2 }
//                   (easy, optional: how many pictures that look like nothing else go into a big board; half in a small one)
//   群組_名稱.svg    pictures with the same 群組 look alike and are dealt together; 名稱 is shown after a match
//   名稱.jpg         (no underscore: a picture that looks like nothing else)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const THEMES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../public/pairgame/themes');
const PICTURES = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp']);

export interface Picture {
  src: string;
  label: string;
  group: string;
}

export interface Theme {
  id: string;
  name: string;
  order: number;
  /** contain: the whole picture is shown (flags); cover: it fills the card (photos). */
  fit: 'contain' | 'cover';
  /** Pictures without look-alikes to mix into a board of 8 pairs (fewer on a smaller one), to make it easier. */
  easy: number;
  pictures: Picture[];
}

/** Every set with enough pictures for the biggest round, in display order. */
export function loadThemes(minPictures: number, dir = THEMES_DIR): Theme[] {
  if (!existsSync(dir)) return [];
  const themes: Theme[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    try {
      const info = JSON.parse(readFileSync(join(dir, id, 'theme.json'), 'utf8'));
      const pictures = readdirSync(join(dir, id))
        .filter((f) => !f.startsWith('.') && PICTURES.has(extname(f).toLowerCase()))
        .sort()
        .map((f) => {
          const base = f.slice(0, -extname(f).length);
          const cut = base.indexOf('_');
          return {
            src: `/pairgame/themes/${encodeURIComponent(id)}/${encodeURIComponent(f)}`,
            label: cut > 0 ? base.slice(cut + 1) : base,
            group: cut > 0 ? base.slice(0, cut) : base,
          };
        });
      if (pictures.length < minPictures) {
        console.warn(`[pairgame] 題庫 ${id} 只有 ${pictures.length} 張圖，至少需要 ${minPictures} 張，略過`);
        continue;
      }
      themes.push({ id, name: String(info.name ?? id), order: Number(info.order ?? 99), fit: info.fit === 'cover' ? 'cover' : 'contain', easy: Number(info.easy ?? 0), pictures });
    } catch (e) {
      console.warn(`[pairgame] 題庫 ${id} 讀取失敗，略過：`, (e as Error).message);
    }
  }
  return themes.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function shuffle<T>(list: T[], rng: () => number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** n different pictures: the set's easy ones, then whole look-alike groups (at most 3 from each while there are groups left). */
export function pickPictures(theme: Theme, n: number, rng: () => number): Picture[] {
  const groups = new Map<string, Picture[]>();
  for (const p of theme.pictures) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
  const similar: Picture[] = [];
  const rest: Picture[] = [];
  const single: Picture[] = [];
  for (const g of shuffle([...groups.values()], rng)) {
    const mixed = shuffle(g, rng);
    if (mixed.length > 1) {
      similar.push(...mixed.slice(0, 3));
      rest.push(...mixed.slice(3));
    } else single.push(...mixed);
  }
  const easy = single.splice(0, Math.min(theme.easy, Math.floor(n / 4)));
  return shuffle([...easy, ...similar, ...rest, ...single].slice(0, n), rng);
}
