export const NO_SPACE_ERROR = /no space left|disk full|disk quota exceeded|not enough space on the disk|insufficient disk space|\benospc\b|\bedquot\b|\berror_disk_full\b/i;

export function errorCodeOf(error: unknown): string {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
        return '';
    }
    return String(error.code);
}

export function isNoSpaceCode(error: unknown): boolean {
    const code = errorCodeOf(error);
    return code === 'ENOSPC' || code === 'EDQUOT';
}

export function isNoSpaceMessage(message: string): boolean {
    return NO_SPACE_ERROR.test(message);
}

export function insufficientSpaceMessage(volumeLabel: string): string {
    return `Insufficient disk space on "${volumeLabel}". Add a new disk in Manage Disks & Storage.`;
}
