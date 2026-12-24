import { keyedRefresh, type KeyedRefresh } from './keyedRefresh';

export interface LibraryEntrySource<T extends { id: number }> {
    read: (id: number) => Promise<T | null>;
    current: () => readonly T[];
    put: (entry: T) => void;
    refreshAll: () => Promise<void>;
}

export function withEntry<T extends { id: number }>(library: readonly T[], entry: T): T[] {
    return library.map((item) => {
        return item.id === entry.id ? entry : item;
    });
}

export function upsertEntry<T extends { id: number }>(library: readonly T[], entry: T): T[] {
    const index = library.findIndex((item) => {
        return item.id === entry.id;
    });
    if (index === -1) {
        return [...library, entry];
    }
    const next = [...library];
    next[index] = entry;
    return next;
}

export function upsertByKey<T, K>(items: readonly T[], incoming: readonly T[], keyOf: (item: T) => K): T[] {
    if (incoming.length === 0) {
        return [...items];
    }
    const next = [...items];
    const indexByKey = new Map<K, number>();
    next.forEach((candidate, index) => {
        indexByKey.set(keyOf(candidate), index);
    });
    incoming.forEach((item) => {
        const key = keyOf(item);
        const index = indexByKey.get(key);
        if (index === undefined) {
            indexByKey.set(key, next.length);
            next.push(item);
        } else {
            next[index] = item;
        }
    });
    return next;
}

export function libraryEntryRefresh<T extends { id: number }>(source: LibraryEntrySource<T>): KeyedRefresh<number> {
    return keyedRefresh<number>(async (id) => {
        let entry: T | null;
        try {
            entry = await source.read(id);
        } catch {
            await source.refreshAll();
            return;
        }
        const known = source.current().some((item) => {
            return item.id === id;
        });
        if (entry === null || !known) {
            await source.refreshAll();
            return;
        }
        source.put(entry);
    });
}
