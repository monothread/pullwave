import type { AnkiImageFormat, AnkiMediaFile } from '@shared/anki';
import { formatClock } from './VideoControls';

export interface SubtitleToken {
    text: string;
    start: number;
    end: number;
    isWordLike: boolean;
}

export interface ActiveSubtitleSelection {
    term: string;
    lookupText: string;
    sentence: string;
    highlight: [number, number] | null;
    cueStart: number;
    cueEnd: number;
    minedExpression?: string | null;
    parentMinedExpression?: string | null;
}

interface SegmentPart {
    segment: string;
    index: number;
    isWordLike?: boolean;
}

interface SegmenterLike {
    segment: (input: string) => Iterable<SegmentPart>;
}

const MAX_CAPTURE_WIDTH = 960;
const PUNCTUATION_ONLY = /^[\p{P}\p{S}\s]+$/u;
let cachedSegmenter: SegmenterLike | null | undefined;

function getSegmenter(): SegmenterLike | null {
    if (cachedSegmenter !== undefined) {
        return cachedSegmenter;
    }
    const intlWithSegmenter = Intl as unknown as { Segmenter?: new (locales: string, options: { granularity: string }) => SegmenterLike };
    cachedSegmenter = typeof intlWithSegmenter.Segmenter === 'function' ? new intlWithSegmenter.Segmenter('ja', { granularity: 'word' }) : null;
    return cachedSegmenter;
}

function decodeHtmlEntities(text: string): string {
    return text
        .replaceAll('&nbsp;', ' ')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&#x27;', "'")
        .replaceAll('&apos;', "'")
        .replaceAll('&amp;', '&');
}

export function stripVttTags(text: string): string {
    return decodeHtmlEntities(text.replace(/<\/?[a-zA-Z][^>]*>/g, '').replace(/\r\n?/g, '\n')).trim();
}

export function segmentSubtitleTokens(text: string): SubtitleToken[] {
    if (text.length === 0) {
        return [];
    }
    const segmenter = getSegmenter();
    if (segmenter !== null) {
        const tokens: SubtitleToken[] = [];
        for (const part of segmenter.segment(text)) {
            const isWordLike = part.isWordLike === true && !PUNCTUATION_ONLY.test(part.segment);
            tokens.push({
                text: part.segment,
                start: part.index,
                end: part.index + part.segment.length,
                isWordLike
            });
        }
        return tokens;
    }
    const tokens: SubtitleToken[] = [];
    let offset = 0;
    for (const chunk of text.match(/[\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+/gu) ?? [text]) {
        tokens.push({
            text: chunk,
            start: offset,
            end: offset + chunk.length,
            isWordLike: !PUNCTUATION_ONLY.test(chunk)
        });
        offset += chunk.length;
    }
    return tokens;
}

function randomMediaId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${String(Date.now())}-${String(Math.floor(Math.random() * 1_000_000))}`;
}

export function captureVideoFrame(video: HTMLVideoElement, format: AnkiImageFormat): { media: AnkiMediaFile; dataUrl: string } | null {
    const sourceWidth = video.videoWidth;
    const sourceHeight = video.videoHeight;
    if (sourceWidth <= 0 || sourceHeight <= 0 || video.readyState < 2) {
        return null;
    }
    const scale = sourceWidth > MAX_CAPTURE_WIDTH ? MAX_CAPTURE_WIDTH / sourceWidth : 1;
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement('canvas');
    try {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        if (context === null) {
            return null;
        }
        context.drawImage(video, 0, 0, width, height);
        const mime = format === 'webp' ? 'image/webp' : 'image/jpeg';
        const extension = format === 'webp' ? 'webp' : 'jpg';
        const dataUrl = canvas.toDataURL(mime, 0.85);
        const commaIndex = dataUrl.indexOf(',');
        if (commaIndex === -1) {
            return null;
        }
        const data = dataUrl.slice(commaIndex + 1);
        if (data.length === 0) {
            return null;
        }
        return {
            media: { filename: `pullwave-${randomMediaId()}.${extension}`, data },
            dataUrl
        };
    } catch {
        return null;
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }
}

export function createAudioBlobUrl(base64: string, mime: string): string | null {
    try {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch {
        return null;
    }
}

export function formatSourceLabel(animeTitle: string, episodeNumber: string, seconds: number): string {
    return `${animeTitle} - Ep ${episodeNumber} @ ${formatClock(seconds)}`;
}

export function buildSelectionForRange(sentence: string, start: number, end: number, cueStart: number, cueEnd: number): ActiveSubtitleSelection | null {
    let safeStart = Math.max(0, Math.min(sentence.length, start));
    let safeEnd = Math.max(safeStart, Math.min(sentence.length, end));
    while (safeStart < safeEnd && /\s/.test(sentence[safeStart] as string)) {
        safeStart += 1;
    }
    while (safeEnd > safeStart && /\s/.test(sentence[safeEnd - 1] as string)) {
        safeEnd -= 1;
    }
    if (safeStart >= safeEnd) {
        return null;
    }
    const term = sentence.slice(safeStart, safeEnd);
    return {
        term,
        lookupText: sentence.slice(safeStart).trim(),
        sentence,
        highlight: [safeStart, safeEnd],
        cueStart,
        cueEnd
    };
}
