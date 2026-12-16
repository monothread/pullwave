import { isNetworkChange, NETWORK_CHANGE_ATTEMPTS, NETWORK_CHANGE_DELAY_MS, retryOnNetworkChange } from '@main/services/networkChange';

const CHANGED = new Error('net::ERR_NETWORK_CHANGED');

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('isNetworkChange', () => {
    it.each([
        [CHANGED, true],
        [new Error('Cannot download: net::ERR_NETWORK_CHANGED'), true],
        [new Error('net::ERR_INTERNET_DISCONNECTED'), false],
        ['net::ERR_NETWORK_CHANGED', false],
        [null, false]
    ])('for %s it is %s', (error, expected) => {
        expect(isNetworkChange(error)).toBe(expected);
    });
});

describe('retryOnNetworkChange', () => {
    it('gives the answer of the first attempt and does not ask again', async () => {
        const work = vi.fn().mockResolvedValue('0.36.0');
        await expect(retryOnNetworkChange(work)).resolves.toBe('0.36.0');
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('asks again after the wait when the network changed', async () => {
        const work = vi.fn().mockRejectedValueOnce(CHANGED).mockResolvedValueOnce('0.36.0');
        const answer = retryOnNetworkChange(work);
        await vi.advanceTimersByTimeAsync(NETWORK_CHANGE_DELAY_MS - 1);
        expect(work).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(answer).resolves.toBe('0.36.0');
        expect(work).toHaveBeenCalledTimes(2);
    });

    it('gives up with the error after the last attempt', async () => {
        const work = vi.fn().mockRejectedValue(CHANGED);
        const answer = expect(retryOnNetworkChange(work)).rejects.toBe(CHANGED);
        await vi.advanceTimersByTimeAsync(NETWORK_CHANGE_DELAY_MS * NETWORK_CHANGE_ATTEMPTS);
        await answer;
        expect(work).toHaveBeenCalledTimes(NETWORK_CHANGE_ATTEMPTS);
    });

    it('does not ask again for any other error', async () => {
        const offline = new Error('net::ERR_INTERNET_DISCONNECTED');
        const work = vi.fn().mockRejectedValue(offline);
        await expect(retryOnNetworkChange(work)).rejects.toBe(offline);
        expect(work).toHaveBeenCalledTimes(1);
    });
});
