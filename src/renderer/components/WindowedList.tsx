import type { ReactNode } from 'react';
import { useBlockWindow, WINDOW_ROWS_PER_BLOCK } from '../hooks/useBlockWindow';

interface WindowedListProps<T> {
    items: readonly T[];
    listKey: string;
    as: 'ul' | 'div';
    className?: string;
    renderItem: (item: T) => ReactNode;
    rowsPerBlock?: number;
}

export function WindowedList<T>({ items, listKey, as, className, renderItem, rowsPerBlock = WINDOW_ROWS_PER_BLOCK }: WindowedListProps<T>) {
    const { containerRef, slots } = useBlockWindow(items, listKey, rowsPerBlock);
    const Container = as;
    const Spacer = as === 'ul' ? 'li' : 'div';
    return (
        <Container ref={containerRef} className={className}>
            {slots.flatMap<ReactNode>((slot) => {
                if (slot.kind === 'spacer') {
                    return [<Spacer key={`spacer-${String(slot.block)}`} className="list-window__spacer" aria-hidden="true" data-testid="list-window-spacer" style={{ height: `${String(slot.height)}px` }} />];
                }
                return slot.items.map(renderItem);
            })}
        </Container>
    );
}
