interface LoadingMarkProps {
    label: string;
    centered?: boolean;
}

export function LoadingMark({ label, centered = false }: LoadingMarkProps) {
    return (
        <span className={centered ? 'loading-mark loading-mark--centered' : 'loading-mark'} role="status">
            <span className="loading-mark__ring" aria-hidden="true" />
            <span className="loading-mark__label">{label}</span>
        </span>
    );
}
