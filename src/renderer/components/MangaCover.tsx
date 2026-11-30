import { useState } from 'react';

interface MangaCoverProps {
    url: string | null;
}

export function MangaCover({ url }: MangaCoverProps) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    if (url !== null && url !== failedUrl) {
        return (
            <img
                className="cover"
                src={url}
                alt=""
                loading="lazy"
                width={90}
                height={128}
                onError={() => {
                    setFailedUrl(url);
                }}
            />
        );
    }
    return <span className="cover cover--none" />;
}
