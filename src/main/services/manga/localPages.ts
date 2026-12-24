import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import yauzl from 'yauzl';
import { COMIC_INFO_FILE, missingPageIndexes, pageIndexOfFile } from './mangaFiles';

export class LocalPagesError extends Error {}

export const MAX_LOCAL_PAGES = 5000;
export const MAX_LOCAL_PAGE_BYTES = 50 * 1024 * 1024;
export const CACHED_CHAPTERS = 4;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);

export function isImageName(name: string): boolean {
    return IMAGE_EXTENSIONS.has(extname(name).toLowerCase()) && !name.endsWith('/');
}

export function comparePageNames(first: string, second: string): number {
    return first.localeCompare(second, undefined, { numeric: true, sensitivity: 'base' });
}

function openZip(file: string): Promise<yauzl.ZipFile> {
    return new Promise((resolve, reject) => {
        yauzl.open(file, { lazyEntries: true, autoClose: false }, (error, zip) => {
            if (error !== null || zip === undefined) {
                reject(error ?? new LocalPagesError('The file of the chapter could not be opened'));
                return;
            }
            resolve(zip);
        });
    });
}

export async function readCbzEntry(file: string, name: string): Promise<Buffer> {
    const zip = await openZip(file);
    return new Promise((resolve, reject) => {
        const fail = (error: Error): void => {
            zip.close();
            reject(error);
        };
        zip.on('entry', (entry: yauzl.Entry) => {
            if (entry.fileName !== name) {
                zip.readEntry();
                return;
            }
            readZipEntryStream(zip, entry).then(
                (buffer) => {
                    zip.close();
                    resolve(buffer);
                },
                fail
            );
        });
        zip.once('end', () => {
            fail(new LocalPagesError('The page is not in the file'));
        });
        zip.once('error', fail);
        zip.readEntry();
    });
}

async function folderNames(folder: string): Promise<string[]> {
    const entries = await readdir(folder, { withFileTypes: true });
    return entries
        .filter((entry) => {
            return entry.isFile() && isImageName(entry.name);
        })
        .map((entry) => {
            return entry.name;
        })
        .sort(comparePageNames)
        .slice(0, MAX_LOCAL_PAGES);
}

interface Listing {
    modified: number;
    isFolder: boolean;
    names: string[];
    byPlace: Map<number, string> | null;
}

function namesByPlace(names: readonly string[]): Map<number, string> | null {
    const places = names.map(pageIndexOfFile);
    if (places.some((place) => {
        return place === null;
    })) {
        return null;
    }
    return new Map(names.map((name, position) => {
        return [places[position] as number, name];
    }));
}

interface OpenCbz {
    modified: number;
    zip: yauzl.ZipFile;
    entries: Map<string, yauzl.Entry>;
    names: string[];
    byPlace: Map<number, string> | null;
    inUse: number;
    retired: boolean;
}

function readZipEntryStream(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
    if (entry.uncompressedSize > MAX_LOCAL_PAGE_BYTES) {
        return Promise.reject(new LocalPagesError('The page is too large'));
    }
    return new Promise((resolve, reject) => {
        zip.openReadStream(entry, (error, stream) => {
            if (error !== null || stream === undefined) {
                reject(error ?? new LocalPagesError('The page could not be read'));
                return;
            }
            const chunks: Buffer[] = [];
            stream.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            stream.once('error', reject);
            stream.once('end', () => {
                resolve(Buffer.concat(chunks));
            });
        });
    });
}

async function openIndexedCbz(file: string, modified: number): Promise<OpenCbz> {
    const zip = await openZip(file);
    return new Promise((resolve, reject) => {
        const names: string[] = [];
        const entries = new Map<string, yauzl.Entry>();
        zip.on('entry', (entry: yauzl.Entry) => {
            if (isImageName(entry.fileName) && entry.fileName !== COMIC_INFO_FILE && names.length < MAX_LOCAL_PAGES) {
                names.push(entry.fileName);
                entries.set(entry.fileName, entry);
            }
            zip.readEntry();
        });
        zip.once('end', () => {
            const sorted = names.sort(comparePageNames);
            resolve({ modified, zip, entries, names: sorted, byPlace: namesByPlace(sorted), inUse: 0, retired: false });
        });
        zip.once('error', (error) => {
            zip.close();
            reject(error);
        });
        zip.readEntry();
    });
}

function retireCbz(handle: OpenCbz): void {
    handle.retired = true;
    if (handle.inUse === 0) {
        handle.zip.close();
    }
}

export class LocalPages {
    private readonly listings = new Map<string, Listing>();
    private readonly openZips = new Map<string, OpenCbz>();
    private closed = false;

    private async openHandle(path: string, modified: number): Promise<OpenCbz> {
        const cached = this.openZips.get(path);
        if (cached !== undefined && cached.modified === modified) {
            this.openZips.delete(path);
            this.openZips.set(path, cached);
            return cached;
        }
        if (cached !== undefined) {
            this.openZips.delete(path);
            retireCbz(cached);
        }
        const handle = await openIndexedCbz(path, modified);
        if (this.closed) {
            retireCbz(handle);
            throw new LocalPagesError('The reader is closed');
        }
        const raced = this.openZips.get(path);
        if (raced !== undefined) {
            if (raced.modified === modified) {
                retireCbz(handle);
                return raced;
            }
            this.openZips.delete(path);
            retireCbz(raced);
        }
        this.openZips.set(path, handle);
        if (this.openZips.size > CACHED_CHAPTERS) {
            const oldestKey = this.openZips.keys().next().value as string;
            const oldest = this.openZips.get(oldestKey);
            this.openZips.delete(oldestKey);
            if (oldest !== undefined) {
                retireCbz(oldest);
            }
        }
        return handle;
    }

    private async listing(path: string, knownStats?: { modified: number; isDirectory: boolean }): Promise<Listing> {
        let stats: { modified: number; isDirectory: boolean };
        if (knownStats !== undefined) {
            stats = knownStats;
        } else {
            const raw = await stat(path);
            stats = { modified: raw.mtimeMs, isDirectory: raw.isDirectory() };
        }
        if (!stats.isDirectory) {
            const handle = await this.openHandle(path, stats.modified);
            return { modified: handle.modified, isFolder: false, names: handle.names, byPlace: handle.byPlace };
        }
        const cached = this.listings.get(path);
        if (cached !== undefined && cached.modified === stats.modified) {
            this.listings.delete(path);
            this.listings.set(path, cached);
            return cached;
        }
        const names = await folderNames(path);
        const listing: Listing = { modified: stats.modified, isFolder: true, names, byPlace: namesByPlace(names) };
        this.listings.set(path, listing);
        if (this.listings.size > CACHED_CHAPTERS) {
            this.listings.delete(this.listings.keys().next().value as string);
        }
        return listing;
    }

    async count(path: string): Promise<number> {
        return (await this.listing(path)).names.length;
    }

    async missing(path: string, pageCount: number): Promise<number[]> {
        return missingPageIndexes((await this.listing(path)).names, pageCount);
    }

    async read(path: string, index: number): Promise<Buffer> {
        const stats = await stat(path);
        if (stats.isDirectory()) {
            const listing = await this.listing(path, { modified: stats.mtimeMs, isDirectory: true });
            const name = listing.byPlace === null ? listing.names[index] : listing.byPlace.get(index);
            if (!Number.isInteger(index) || name === undefined) {
                throw new LocalPagesError('There is no such page');
            }
            return readFile(join(path, name));
        }
        const handle = await this.openHandle(path, stats.mtimeMs);
        const name = handle.byPlace === null ? handle.names[index] : handle.byPlace.get(index);
        const entry = name === undefined ? undefined : handle.entries.get(name);
        if (!Number.isInteger(index) || entry === undefined) {
            throw new LocalPagesError('There is no such page');
        }
        handle.inUse += 1;
        try {
            return await readZipEntryStream(handle.zip, entry);
        } catch (error) {
            if (this.openZips.get(path) === handle) {
                this.openZips.delete(path);
                retireCbz(handle);
            }
            throw error;
        } finally {
            handle.inUse -= 1;
            if (handle.retired && handle.inUse === 0) {
                handle.zip.close();
            }
        }
    }

    close(): void {
        this.closed = true;
        this.openZips.forEach((handle) => {
            retireCbz(handle);
        });
        this.openZips.clear();
        this.listings.clear();
    }
}
