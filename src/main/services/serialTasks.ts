export class SerialTasks {
    private last: Promise<unknown> = Promise.resolve();

    run<T>(task: () => Promise<T>): Promise<T> {
        const next = this.last.then(task);
        this.last = next.catch(() => {
            return undefined;
        });
        return next;
    }

    async settled(): Promise<void> {
        await this.last;
    }
}
