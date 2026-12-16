import { SerialTasks } from '@main/services/serialTasks';
import { defer } from '../../helpers/defer';

describe('SerialTasks', () => {
    it('runs one task at a time, in order, and gives each its own result', async () => {
        const tasks = new SerialTasks();
        const order: string[] = [];
        const first = defer<number>();
        const one = tasks.run(() => {
            order.push('one');
            return first.promise;
        });
        const two = tasks.run(() => {
            order.push('two');
            return Promise.resolve('b');
        });
        await Promise.resolve();
        expect(order).toEqual(['one']);
        first.resolve(1);
        await expect(one).resolves.toBe(1);
        await expect(two).resolves.toBe('b');
        expect(order).toEqual(['one', 'two']);
    });

    it('goes on after a task that fails', async () => {
        const tasks = new SerialTasks();
        const failed = tasks.run(() => {
            return Promise.reject(new Error('no'));
        });
        const next = tasks.run(() => {
            return Promise.resolve(2);
        });
        await expect(failed).rejects.toThrow('no');
        await expect(next).resolves.toBe(2);
    });

    it('tells when everything is over, failed or not', async () => {
        const tasks = new SerialTasks();
        await expect(tasks.settled()).resolves.toBeUndefined();
        const done = vi.fn();
        tasks
            .run(() => {
                return Promise.reject(new Error('no'));
            })
            .catch(done);
        await expect(tasks.settled()).resolves.toBeUndefined();
        expect(done).toHaveBeenCalledTimes(1);
    });
});
