export interface StorageOperationLock {
    isBusy: () => boolean;
    acquire: () => () => void;
    runExclusive: <T>(work: () => Promise<T>) => Promise<T>;
    waitForIdle: () => Promise<void>;
}

export function createStorageOperationLock(): StorageOperationLock {
    let activeCount = 0;
    const waiters: Array<() => void> = [];
    const flushWaiters = (): void => {
        if (activeCount > 0 || waiters.length === 0) {
            return;
        }
        const pending = waiters.splice(0, waiters.length);
        pending.forEach((resolve) => {
            resolve();
        });
    };
    const acquire = (): (() => void) => {
        activeCount += 1;
        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            activeCount = Math.max(0, activeCount - 1);
            flushWaiters();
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
        },
        waitForIdle: () => {
            if (activeCount === 0) {
                return Promise.resolve();
            }
            return new Promise<void>((resolve) => {
                waiters.push(resolve);
            });
        }
    };
}
