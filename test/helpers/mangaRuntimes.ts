import { createMangaRuntime, type MangaRuntime, type MangaRuntimeOptions } from '@main/mangaRuntime';

const opened: MangaRuntime[] = [];

export function openMangaRuntime(options: MangaRuntimeOptions): MangaRuntime | null {
    const runtime = createMangaRuntime(options);
    if (runtime !== null) {
        opened.push(runtime);
    }
    return runtime;
}

export async function closeMangaRuntimes(): Promise<void> {
    for (const runtime of opened.splice(0)) {
        await runtime.shutdown();
        runtime.db.close();
    }
}
