import { PartBars, type PartBarsProps } from './PartBars';

export function PartsZipper(props: PartBarsProps) {
    return (
        <div className="zipper" data-testid="parts-zipper">
            <PartBars {...props} />
        </div>
    );
}
