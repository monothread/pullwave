const MOST_ACCENTS_OF_A_WESTERN_TEXT = 0.3;
const PLAIN_LETTERS = /[A-Za-z]/g;

function utf16LabelOf(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return 'utf-16le';
    }
    return bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
}

function isWestern(bytes: Uint8Array, text: string): boolean {
    const accents = bytes.reduce((count, byte) => {
        return byte >= 0x80 ? count + 1 : count;
    }, 0);
    const letters = text.match(PLAIN_LETTERS)?.length ?? 0;
    return accents <= (accents + letters) * MOST_ACCENTS_OF_A_WESTERN_TEXT;
}

export function decodeSubtitle(bytes: Uint8Array): string | null {
    const utf16 = utf16LabelOf(bytes);
    if (utf16 !== null) {
        return new TextDecoder(utf16).decode(bytes);
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        const text = new TextDecoder('windows-1252').decode(bytes);
        return isWestern(bytes, text) ? text : null;
    }
}

export async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array | null> {
    if (Number(response.headers.get('content-length') ?? '0') > maxBytes) {
        await response.body?.cancel();
        return null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body ?? []) {
        total += chunk.byteLength;
        if (total > maxBytes) {
            return null;
        }
        chunks.push(chunk);
    }
    return new Uint8Array(Buffer.concat(chunks));
}
