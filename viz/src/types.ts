/** Shape of public/data.json, written by viz/prepare.py. Change both together. */

/** 0 present, 1 flashback, 2 fantasy, 3 picture/screen, 4 obscured (silhouette, shadow, voice). */
export type Kind = 0 | 1 | 2 | 3 | 4;

export type Arc = [name: string, firstEpisode: number, lastEpisode: number];

/** Index i is episode i+1. Each cast entry is `characterIndex * 8 + kind`, in order of appearance. */
export type Episode = [title: string, airdate: string | null, arcIndex: number, cast: number[]];

/** A display name the wiki used for a character, the episode it was first used in, and how often. */
export type NameUse = [name: string, firstEpisode: number, count: number];

/** Characters are indexed in order of first appearance. */
export type Character = [wikiId: string, wikiUrl: string | null, names: NameUse[], voiceActors: string[]];

export interface OpData {
  meta: { generated_at: string; attribution: string; kinds: string[] };
  arcs: Arc[];
  episodes: Episode[];
  characters: Character[];
}
