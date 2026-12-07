import { decodeSubtitle, readLimited } from '@main/services/subtitleText';

describe('decodeSubtitle', () => {
    const LATIN = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nNão é ação, “está” bem\n', 'utf-8');

    it('reads UTF-8, with or without its mark', () => {
        expect(decodeSubtitle(LATIN)).toBe(LATIN.toString('utf-8'));
        expect(decodeSubtitle(Buffer.from('﻿Olá', 'utf-8'))).toBe('Olá');
        expect(decodeSubtitle(new Uint8Array())).toBe('');
    });

    it('reads UTF-16 by its mark', () => {
        const little = Buffer.from('﻿Olá Русский', 'utf16le');
        expect(decodeSubtitle(little)).toBe('Olá Русский');
        expect(decodeSubtitle(Buffer.from(little).swap16())).toBe('Olá Русский');
    });

    it('reads the old encoding of the western languages, whose text is nearly all plain letters', () => {
        expect(decodeSubtitle(Buffer.from('Não é ação, mas está bem assim', 'latin1'))).toBe('Não é ação, mas está bem assim');
        expect(decodeSubtitle(Buffer.from([0x93, ...Buffer.from('Hello there my friend'), 0x94]))).toBe('“Hello there my friend”');
    });

    it('does not guess when most letters are in an encoding it cannot be sure of', () => {
        expect(decodeSubtitle(Buffer.concat([Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x20, 0xec, 0xe8, 0xf0])]))).toBeNull();
    });
});

describe('readLimited', () => {
    function endless(): { response: Response; sent: () => number; stopped: () => boolean } {
        let sent = 0;
        let stopped = false;
        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => {
                sent += 1000;
                controller.enqueue(new Uint8Array(1000));
            },
            cancel: () => {
                stopped = true;
            }
        });
        return {
            response: new Response(body),
            sent: () => {
                return sent;
            },
            stopped: () => {
                return stopped;
            }
        };
    }

    it('gives the whole body when it fits', async () => {
        expect(Buffer.from((await readLimited(new Response('hello'), 5)) ?? []).toString()).toBe('hello');
        expect(await readLimited(new Response(null), 5)).toEqual(new Uint8Array());
    });

    it('stops reading as soon as it is too big, whatever the size it said', async () => {
        const { response, sent, stopped } = endless();
        expect(await readLimited(response, 5000)).toBeNull();
        expect(sent()).toBeLessThan(10_000);
        expect(stopped()).toBe(true);
        expect(await readLimited(new Response('hi', { headers: { 'Content-Length': '6000' } }), 5000)).toBeNull();
    });
});
