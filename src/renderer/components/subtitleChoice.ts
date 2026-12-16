import type { AnimeStream, AnimeStreamSubtitle, AnimeSubtitleImportResponse, AnimeSubtitleKind, AnimeSubtitleTrack, TranslationLanguage } from '@shared/anime';
import type { MessageKey, Translator } from '@shared/i18n';
import { findSubtitleIn } from '@shared/subtitleLanguage';
import type { LanguageCode } from '@shared/types';
import { subtitleDisplayNames } from './subtitleName';
import type { SubtitleOption } from './VideoControls';

const STORAGE_PREFIX = 'pullwave-subtitle-';
const OFF = 'off';
export const DEFAULT_OPTION_ID = 'default';

export type SubtitleImportFailure = Exclude<Extract<AnimeSubtitleImportResponse, { ok: false }>['reason'], 'cancelled'>;

const IMPORT_FAILURE_KEYS: Record<SubtitleImportFailure, MessageKey> = {
    unsupported: 'anime.player.subtitleError.unsupported',
    'too-large': 'anime.player.subtitleError.too-large',
    unreadable: 'anime.player.subtitleError.unreadable',
    missing: 'anime.player.subtitleError.missing',
    busy: 'anime.player.subtitleError.busy'
};

const ORIGIN_KEYS: Partial<Record<AnimeSubtitleKind, MessageKey>> = {
    imported: 'anime.player.subtitleOrigin.imported',
    generated: 'anime.player.subtitleOrigin.generated',
    translated: 'anime.player.subtitleOrigin.translated'
};

export function importFailureKey(reason: SubtitleImportFailure): MessageKey {
    return IMPORT_FAILURE_KEYS[reason];
}

export function optionIdOf(track: AnimeSubtitleTrack): string {
    return track.id.length > 0 ? track.id : DEFAULT_OPTION_ID;
}

function labelsOf(tracks: readonly AnimeSubtitleTrack[], language?: LanguageCode): string[] {
    const names = language === undefined ? tracks.map((track) => {
        return track.label;
    }) : subtitleDisplayNames(
        tracks.map((track) => {
            return track.label;
        }),
        language
    );
    return tracks.map((track, position) => {
        return track.kind in ORIGIN_KEYS ? track.label : (names[position] as string);
    });
}

function countOf(labels: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>();
    labels.forEach((label) => {
        counts.set(label, (counts.get(label) ?? 0) + 1);
    });
    return counts;
}

export function optionsOf(tracks: readonly AnimeSubtitleTrack[], language?: LanguageCode, t?: Translator): SubtitleOption[] {
    const labels = labelsOf(tracks, language);
    const counts = countOf(tracks.map((track) => {
        return track.label;
    }));
    return tracks.map((track, position) => {
        const label = labels[position] as string;
        const originKey = ORIGIN_KEYS[track.kind];
        const isAmbiguous = t !== undefined && originKey !== undefined && (counts.get(track.label) ?? 0) > 1;
        return { id: optionIdOf(track), label: isAmbiguous ? t(originKey, { label }) : label };
    });
}

export const STREAM_SUBTITLE_ID = 'stream';

export function streamTracks(stream: AnimeStream): AnimeStreamSubtitle[] {
    if (stream.subtitles.length === 0) {
        return stream.subtitleUrl === null ? [] : [{ id: STREAM_SUBTITLE_ID, label: 'Subtitles', url: stream.subtitleUrl }];
    }
    const picked = stream.subtitles.findIndex((subtitle) => {
        return subtitle.url === stream.subtitleUrl;
    });
    return picked > 0 ? [stream.subtitles[picked] as AnimeStreamSubtitle, ...stream.subtitles.filter((_subtitle, position) => {
        return position !== picked;
    })] : stream.subtitles;
}

export function streamOptionsOf(tracks: readonly AnimeStreamSubtitle[], language: LanguageCode): SubtitleOption[] {
    const listed = tracks.some((track) => {
        return track.id !== STREAM_SUBTITLE_ID;
    });
    const labels = listed
        ? subtitleDisplayNames(
              tracks.map((track) => {
                  return track.label;
              }),
              language
          )
        : tracks.map((track) => {
              return track.label;
          });
    return tracks.map((track, position) => {
        return { id: track.id, label: labels[position] as string };
    });
}

export function readSubtitleChoice(episodeId: number): string | null | undefined {
    try {
        const stored = window.localStorage.getItem(`${STORAGE_PREFIX}${episodeId}`);
        if (stored === null) {
            return undefined;
        }
        return stored === OFF ? null : stored;
    } catch {
        return undefined;
    }
}

export function saveSubtitleChoice(episodeId: number, choice: string | null): void {
    try {
        window.localStorage.setItem(`${STORAGE_PREFIX}${episodeId}`, choice ?? OFF);
    } catch {
        return;
    }
}

export function initialSubtitle(tracks: readonly AnimeSubtitleTrack[], stored: string | null | undefined, language: TranslationLanguage | null): string | null {
    if (stored === null) {
        return null;
    }
    const chosen = tracks.find((track) => {
        return optionIdOf(track) === stored;
    });
    const preferred = language === null ? undefined : findSubtitleIn(tracks, language);
    const track = chosen ?? preferred ?? tracks[0];
    return track === undefined ? null : optionIdOf(track);
}
