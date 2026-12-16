import { useEffect, useState } from 'react';

export const PICTURE_RETRY_MS = 2500;

interface PictureFailure {
    url: string;
    stage: 'waiting' | 'retrying' | 'broken';
}

export interface RetriedPicture {
    visible: boolean;
    onError: () => void;
}

export function useRetriedPicture(url: string | null, onBroken?: () => void): RetriedPicture {
    const [failure, setFailure] = useState<PictureFailure | null>(null);
    const stage = failure !== null && failure.url === url ? failure.stage : null;

    useEffect(() => {
        if (url === null || stage !== 'waiting') {
            return undefined;
        }
        const timer = setTimeout(() => {
            setFailure({ url, stage: 'retrying' });
        }, PICTURE_RETRY_MS);
        return () => {
            clearTimeout(timer);
        };
    }, [url, stage]);

    return {
        visible: url !== null && stage !== 'waiting' && stage !== 'broken',
        onError: () => {
            if (url === null) {
                return;
            }
            if (stage === null) {
                setFailure({ url, stage: 'waiting' });
                return;
            }
            setFailure({ url, stage: 'broken' });
            onBroken?.();
        }
    };
}
