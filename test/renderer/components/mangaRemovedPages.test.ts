import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MangaDb } from '@main/services/manga/mangaDb';
import { pagesOf } from '@renderer/components/mangaText';

it('the cover stops counting the pages of a download that was removed', () => {
    const folder = mkdtempSync(join(tmpdir(), 'pullwave-audit-pages-'));
    const db = new MangaDb(join(folder, 'manga.db'));
    const manga = db.upsertManga({ remoteId: 7, sourceId: '4242', title: 'One Piece', thumbnailUrl: null });
    const chapter = db.ensureChapter(manga.id, { remoteId: 101, name: 'One', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
    expect(pagesOf(db.list())).toBe(0);
    db.markDone(chapter.id, join(folder, 'One'), 100, 20);
    expect(pagesOf(db.list())).toBe(20);
    db.removeDownload(chapter.id);
    const after = pagesOf(db.list());
    db.close();
    rmSync(folder, { recursive: true, force: true });
    expect(after).toBe(0);
});
