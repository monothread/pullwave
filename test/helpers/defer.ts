export interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: Error) => void;
}

export function defer<T>(): Deferred<T> {
    const handle: Partial<Deferred<T>> = {};
    const promise = new Promise<T>((resolve, reject) => {
        Object.assign(handle, { resolve, reject });
    });
    return Object.assign(handle, { promise }) as Deferred<T>;
}
