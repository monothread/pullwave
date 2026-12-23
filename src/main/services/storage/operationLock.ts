export interface StorageOperationLock {
    isBusy: () => boolean;
    acquire: () => () => void;
    runExclusive: <T>(work: () => Promise<T>) => Promise<T>;
}

export function createStorageOperationLock(): StorageOperationLock {
    let activeCount = 0;
    const acquire = (): (() => void) => {
        activeCount += 1;
        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            activeCount = Math.max(0, activeCount - 1);
        };
    };
    return {
        isBusy: () => {
            return activeCount > 0;
        },
        acquire,
        runExclusive: async <T>(work: () => Promise<T>): Promise<T> => {
            const release = acquire();
            try {
                return await work();
            } finally {
                release();
            }
        }
    };
}
