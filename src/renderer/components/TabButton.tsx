import type { ReactNode } from 'react';

export const SETTINGS_ICON = '⚙︎';

interface TabButtonProps {
    label: string;
    active: boolean;
    icon?: string;
    decoration?: ReactNode;
    sectionId?: string;
    pill?: boolean;
    onClick: () => void;
}

function TabContent({ label, icon, decoration }: Pick<TabButtonProps, 'label' | 'icon' | 'decoration'>) {
    if (icon !== undefined) {
        return <span aria-hidden="true">{icon}</span>;
    }
    if (decoration === undefined) {
        return label;
    }
    return (
        <>
            <span className="tab__decoration" aria-hidden="true">
                {decoration}
            </span>
            <span className="tab__label">{label}</span>
        </>
    );
}

export function TabButton({ label, active, icon, decoration, sectionId, pill = false, onClick }: TabButtonProps) {
    const classes = ['tab', icon === undefined ? '' : 'tab--icon', active ? 'tab--active' : ''].filter(Boolean).join(' ');
    return (
        <button
            type="button"
            className={classes}
            aria-current={active ? 'page' : undefined}
            data-section-id={sectionId}
            aria-label={icon === undefined ? undefined : label}
            title={icon === undefined ? undefined : label}
            onClick={onClick}
        >
            {active && pill && <span className="tab__pill" aria-hidden="true" />}
            <TabContent label={label} icon={icon} decoration={decoration} />
        </button>
    );
}
