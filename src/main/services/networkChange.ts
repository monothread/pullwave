export const NETWORK_CHANGE_ATTEMPTS = 3;
export const NETWORK_CHANGE_DELAY_MS = 2500;

export function isNetworkChange(error: unknown): boolean {
    return error instanceof Error && error.message.includes('ERR_NETWORK_CHANGED');
}

export async function retryOnNetworkChange<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await work();
        } catch (error) {
            if (attempt === NETWORK_CHANGE_ATTEMPTS || !isNetworkChange(error)) {
                throw error;
            }
            await new Promise((resolve) => {
                setTimeout(resolve, NETWORK_CHANGE_DELAY_MS);
            });
        }
    }
}
