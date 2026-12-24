import type { AnimeHistoryEntry } from '@shared/anime';
import type { ReadingEntry } from '@shared/manga';
import { machineTimeZone, zonedDayNumber } from '@shared/timezone';
import type { HistoryEntry } from '@shared/types';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_DAYS = 7;

export interface WeekStats {
    downloads: number;
    watched: number;
    read: number;
    streak: number;
}

export interface StatsInput {
    history: readonly HistoryEntry[];
    animeHistory: readonly AnimeHistoryEntry[];
    readingHistory: readonly ReadingEntry[];
    now: number;
    timeZone?: string;
}

export function dayNumber(moment: number, timeZone: string = machineTimeZone()): number {
    return zonedDayNumber(moment, timeZone);
}

export function finishedDownloads(history: readonly HistoryEntry[]): number[] {
    return history
        .filter((entry) => {
            return entry.status === 'done';
        })
        .map((entry) => {
            return entry.finishedAt;
        });
}

export function watchedEpisodes(history: readonly AnimeHistoryEntry[]): number[] {
    return history
        .filter((entry) => {
            return entry.episode !== null;
        })
        .map((entry) => {
            return entry.openedAt;
        });
}

export function chaptersRead(history: readonly ReadingEntry[]): number[] {
    return history.map((entry) => {
        return entry.readAt;
    });
}

export function inLastWeek(moments: readonly number[], now: number): number {
    return moments.filter((moment) => {
        return moment <= now && now - moment < WEEK_DAYS * DAY_MS;
    }).length;
}

export function streakFromDayNumber(moments: readonly number[], today: number, timeZone: string = machineTimeZone()): number {
    const days = new Set(
        moments.map((moment) => {
            return dayNumber(moment, timeZone);
        })
    );
    let cursor = days.has(today) ? today : today - 1;
    let streak = 0;
    while (days.has(cursor)) {
        streak += 1;
        cursor -= 1;
    }
    return streak;
}

export function streakDays(moments: readonly number[], now: number, timeZone: string = machineTimeZone()): number {
    return streakFromDayNumber(moments, dayNumber(now, timeZone), timeZone);
}

export function weekStats({ history, animeHistory, readingHistory, now, timeZone = machineTimeZone() }: StatsInput): WeekStats {
    const downloads = finishedDownloads(history);
    const watched = watchedEpisodes(animeHistory);
    const read = chaptersRead(readingHistory);
    return {
        downloads: inLastWeek(downloads, now),
        watched: inLastWeek(watched, now),
        read: inLastWeek(read, now),
        streak: streakDays([...downloads, ...watched, ...read], now, timeZone)
    };
}

export type GreetingPeriod = 'morning' | 'afternoon' | 'evening' | 'night';

export function greetingPeriod(hour: number): GreetingPeriod {
    if (hour >= 5 && hour < 12) {
        return 'morning';
    }
    if (hour >= 12 && hour < 18) {
        return 'afternoon';
    }
    if (hour >= 18 && hour < 23) {
        return 'evening';
    }
    return 'night';
}
