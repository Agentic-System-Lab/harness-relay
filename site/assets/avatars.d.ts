export interface AvatarFilterItem {
  species: string;
  outfit: string;
  searchText: string;
}

export interface AvatarFilterCriteria {
  species?: string;
  outfit?: string;
  query?: string;
}

export function safeSpriteSrc(basePath: string, species: string, outfit: string): string | null;
export function filterAvatars<T extends AvatarFilterItem>(items: readonly T[], criteria?: AvatarFilterCriteria): T[];
export function nextTabIndex(current: number, key: string, total: number): number | null;
export function countLabel(shown: number, total: number, template: string): string;
export function wire(doc?: Document | null): void;
