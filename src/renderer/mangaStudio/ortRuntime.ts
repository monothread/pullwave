import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

const MAX_THREADS = 4;
const CORES_PER_THREAD = 2;

export function threadCount(isIsolated: boolean, cores: number): number {
    return isIsolated ? Math.min(MAX_THREADS, Math.max(1, Math.floor(cores / CORES_PER_THREAD))) : 1;
}

export function createSession(model: Uint8Array): Promise<ort.InferenceSession> {
    ort.env.wasm.numThreads = threadCount(globalThis.crossOriginIsolated, navigator.hardwareConcurrency);
    ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, document.baseURI).href };
    return ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
}
