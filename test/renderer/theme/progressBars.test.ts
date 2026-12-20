import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keyframesOf, readStylesheet, splitTopLevel, styleOf } from '../../helpers/cssRules';

const COMPONENTS_DIRECTORY = resolve(__dirname, '../../../src/renderer/components');
const cyberpunk = readStylesheet('cyberpunk.css');
const themes = readStylesheet('themes.css');
const responsive = readStylesheet('responsive.css');
const consoleLayer = readStylesheet('console.css');
const downloadsLayer = readStylesheet('bp-downloads.css');

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const PLAIN_BAR = ".progress:not([class*='progress--']) .progress__bar";
const BAR_SHEETS = [cyberpunk, themes, responsive, consoleLayer, downloadsLayer];
const HEAVY_PROPERTIES = ['filter', 'backdrop-filter', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image', 'mask-position'];

const FILES_WITH_BARS: Record<string, string[]> = {
    'AnimeJobs.tsx': ['progress', 'progress--processing'],
    'AnimeSubtitleJobs.tsx': ['progress'],
    'AutoNextPanel.tsx': ['progress'],
    'ConvertPanel.tsx': ['progress', 'progress--waiting'],
    'CutPanel.tsx': ['progress', 'progress--waiting'],
    'GenerateProgressPanel.tsx': ['progress'],
    'JobProgress.tsx': ['progress', 'progress--verify', 'progress--processing', 'progress--saving', 'progress--merging', 'progress--waiting', 'progress--live'],
    'MangaCloudflareNotice.tsx': ['progress', 'progress--cloudflare'],
    'MangaHelperNotice.tsx': ['progress'],
    'MangaHelperSettings.tsx': ['progress'],
    'MangaJobs.tsx': ['progress'],
    'MangaReader.tsx': ['progress'],
    'MangaSetup.tsx': ['progress'],
    'MangaTranslationJobs.tsx': ['progress'],
    'PartBars.tsx': ['progress'],
    'ProgramsSetup.tsx': ['progress'],
    'ProgramsStatusBlock.tsx': ['progress'],
    'ReaderChapterZone.tsx': ['progress'],
    'VideoControls.tsx': ['player__range', 'player__seek', 'player__volume'],
    'mediaToolHelpers.tsx': ['progress']
};

function componentsWithBars(): string[] {
    return readdirSync(COMPONENTS_DIRECTORY)
        .filter((file) => {
            return /\.tsx$/.test(file) && /progress__bar|player__range/.test(readFileSync(resolve(COMPONENTS_DIRECTORY, file), 'utf-8'));
        })
        .sort();
}

function classesUsedBy(file: string): string[] {
    const source = readFileSync(resolve(COMPONENTS_DIRECTORY, file), 'utf-8');
    return [...new Set([...source.matchAll(/\b(progress--[a-z]+|player__range|player__seek|player__volume)\b/g)].map((match) => { return match[1]!; }))];
}

function layersOf(shadow: string | undefined): string[] {
    return splitTopLevel(shadow ?? '', ',');
}

describe('the map of the progress bars of the app', () => {
    it('lists every file that draws a progress bar, and the kinds of bar it draws', () => {
        expect(componentsWithBars()).toEqual(Object.keys(FILES_WITH_BARS).sort());
    });

    it.each(Object.entries(FILES_WITH_BARS))('%s draws only the kinds of bar the CSS knows', (file, kinds) => {
        const modifiers = classesUsedBy(file).filter((name) => {
            return name.startsWith('progress--');
        });
        expect(modifiers.sort()).toEqual(kinds.filter((kind) => { return kind.startsWith('progress--'); }).sort());
    });

    it('has a rule in the CSS for every kind of bar a file draws', () => {
        const modifiers = [...new Set(Object.values(FILES_WITH_BARS).flat().filter((kind) => { return kind.startsWith('progress--'); }))];
        modifiers.forEach((modifier) => {
            expect(cyberpunk.rules.some((rule) => { return rule.selector.includes(`.${modifier}`); }), modifier).toBe(true);
        });
    });

    it('draws every bar with the track and the bar inside it, with the values for a screen reader', () => {
        Object.keys(FILES_WITH_BARS)
            .filter((file) => { return file !== 'VideoControls.tsx'; })
            .forEach((file) => {
                const source = readFileSync(resolve(COMPONENTS_DIRECTORY, file), 'utf-8');
                expect(source, file).toContain('role="progressbar"');
                expect(source, file).toContain('progress__bar');
                expect(source, file).toMatch(/aria-label=/);
            });
    });
});

describe('the bars of the parts of a download whose video and audio come apart (D-194)', () => {
    it('lays the parts out one under the other, in columns they share: the name as wide as the widest, the bar in the rest and the percentage at the end', () => {
        expect(styleOf(cyberpunk, '.job-parts')).toEqual({
            display: 'grid',
            'grid-template-columns': 'max-content minmax(0, 1fr) 52px',
            'align-items': 'center',
            gap: '6px 10px'
        });
        expect(styleOf(cyberpunk, '.job-part')).toEqual({ display: 'contents' });
    });

    it('writes the name and the percentage of each part small and quiet beside its bar', () => {
        expect(styleOf(cyberpunk, '.job-part__name')).toEqual({ color: 'var(--muted)', 'font-size': '11px', 'font-weight': '700', 'letter-spacing': '2px' });
        expect(styleOf(cyberpunk, '.job-part__percent')).toEqual({ color: 'var(--muted)', 'font-size': '12px', 'font-variant-numeric': 'tabular-nums', 'text-align': 'right' });
    });

    it('draws the bar of each part as the plain bar of a download, still as the one bar is', () => {
        expect(classesUsedBy('PartBars.tsx')).toEqual([]);
        expect(styleOf(cyberpunk, PLAIN_BAR)).toEqual({ background: 'linear-gradient(90deg, var(--cyan), var(--magenta) 50%, var(--cyan))', 'background-size': '100% 100%' });
    });
});

describe('the box of the bars of the parts (D-196)', () => {
    it('keeps the bars of the parts in a plain box, with no joining animated over them', () => {
        const source = readFileSync(resolve(COMPONENTS_DIRECTORY, 'PartsZipper.tsx'), 'utf-8');
        expect(source).toContain('<PartBars');
        expect(source).not.toContain('zipper__joined');
        expect(source).not.toContain('zipper__pull');
        expect(cyberpunk.rules.filter((rule) => { return rule.selector.includes('.zipper'); })).toEqual([]);
        expect(cyberpunk.atRules.filter((block) => { return block.prelude === '@property --zip' || block.prelude.startsWith('@keyframes zipper'); })).toEqual([]);
    });

    it('has no version for reduced motion', () => {
        [cyberpunk, consoleLayer, downloadsLayer].forEach((sheet) => {
            expect(sheet.rules.some((rule) => { return rule.media?.includes('prefers-reduced-motion') === true && /zipper|steps/.test(rule.selector); })).toBe(false);
        });
    });
});

describe('the trail of the steps after the download (D-196)', () => {
    it('lays the steps out in a row that wraps, each joined to the one before by a short line', () => {
        expect(styleOf(cyberpunk, '.steps')).toEqual({ display: 'flex', 'flex-wrap': 'wrap', 'align-items': 'center', gap: '6px 14px', margin: '0', padding: '0', 'list-style': 'none' });
        expect(styleOf(cyberpunk, '.steps__item + .steps__item::after')).toEqual({ content: "''", position: 'absolute', left: '-12px', top: '50%', width: '10px', 'border-top': '1px solid var(--line)' });
        expect(styleOf(cyberpunk, '.steps__item').animation).toBeUndefined();
        expect(keyframesOf(cyberpunk, 'steps-in')).toBeUndefined();
    });

    it('ticks the steps done in green and lights the one going on in the colour of the processing bar, still', () => {
        expect(styleOf(cyberpunk, '.steps__item--done')).toEqual({ color: 'var(--green)', 'border-color': 'color-mix(in srgb, var(--green) 50%, var(--line))' });
        expect(styleOf(cyberpunk, '.steps__item--done::before')).toMatchObject({ content: "'✓'" });
        expect(styleOf(cyberpunk, '.steps__item--now')).toEqual({ color: 'var(--magenta)', 'border-color': 'var(--magenta)', 'font-weight': '700', 'box-shadow': 'var(--glow-hot)' });
        expect(styleOf(cyberpunk, '.steps__item--now::before')).toEqual({ background: 'var(--magenta)', 'border-color': 'var(--magenta)' });
    });

    it('rounds the steps as the badges: pills in the flat themes, square in the neon ones', () => {
        expect(styleOf(consoleLayer, '.steps__item')).toEqual({ 'border-radius': 'var(--bp-radius-pill)' });
        expect(styleOf(consoleLayer, ":root[data-theme-style='neon'] .steps__item")).toEqual({ 'border-radius': '0' });
        expect(styleOf(consoleLayer, '.badge')).toEqual({ 'border-radius': 'var(--bp-radius-pill)' });
    });
});

describe('the download that just ended, in the banner (D-196)', () => {
    it('draws its bar green and still, with no head, as the bar of a card that is complete', () => {
        expect(styleOf(downloadsLayer, '.download-hero--done .progress .progress__bar')).toEqual({ '--bar-glow': 'var(--green)', background: 'var(--green)' });
        expect(styleOf(downloadsLayer, '.download-hero--done .progress__bar::after')).toEqual({});
        expect(styleOf(cyberpunk, '.job--done .progress .progress__bar')).toEqual({ background: 'var(--green)' });
    });
});

describe('the glow of every bar', () => {
    it('keeps every bar inside its track', () => {
        expect(styleOf(cyberpunk, '.progress')).toEqual({ height: '14px', background: 'var(--input-bg)', border: '1px solid var(--line)', overflow: 'hidden' });
        cyberpunk.rules
            .filter((rule) => { return rule.media === null && /^\.progress(--[a-z]+)?$/.test(rule.selector); })
            .forEach((rule) => {
                expect(rule.declarations['overflow'], rule.selector).not.toBe('visible');
            });
    });

    it('gives the bars of the neon themes one soft, still glow in the colour of their state, and none to the flat themes', () => {
        expect(styleOf(cyberpunk, '.progress .progress__bar')).toEqual({ '--bar-glow': 'var(--cyan)', position: 'relative', overflow: 'hidden' });
        expect(styleOf(cyberpunk, ":root[data-theme-style='neon'] .progress .progress__bar")).toEqual({ 'box-shadow': '0 0 8px color-mix(in srgb, var(--bar-glow) 55%, transparent)' });
        expect(styleOf(cyberpunk, '.progress__bar')['box-shadow']).toBeUndefined();
        ['live', 'verify', 'waiting', 'processing', 'saving', 'merging', 'cloudflare'].forEach((kind) => {
            expect(styleOf(cyberpunk, `.progress--${kind} .progress__bar`)['box-shadow'], kind).toBeUndefined();
        });
    });

    it.each([
        ['.job--done .progress__bar', 'var(--green)'],
        ['.progress--merging .progress__bar', 'var(--green)'],
        ['.job--error .progress__bar', 'var(--red)'],
        ['.progress--live .progress__bar', 'var(--red)'],
        ['.progress--verify .progress__bar', 'var(--yellow)'],
        ['.progress--waiting .progress__bar', 'var(--magenta)'],
        ['.progress--processing .progress__bar', 'var(--magenta)']
    ])('makes the glow of %s %s', (selector, colour) => {
        expect(styleOf(cyberpunk, selector)['--bar-glow']).toBe(colour);
    });

    it('filters, blurs and masks no bar, no track and no layer of a bar, in any style sheet', () => {
        BAR_SHEETS.forEach((sheet) => {
            sheet.rules
                .filter((rule) => { return /\.progress|\.player__range|\.player__seek|\.zipper/.test(rule.selector); })
                .forEach((rule) => {
                    HEAVY_PROPERTIES.forEach((property) => {
                        expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
                    });
                });
        });
    });

    it('draws no extra pseudo-element on tracks and uses no removed bar variables', () => {
        BAR_SHEETS.forEach((sheet) => {
            expect(
                sheet.rules
                    .filter((rule) => {
                        return /\.progress/.test(rule.selector) && /::(before|after)/.test(rule.selector) && !/\.progress__bar::(before|after)/.test(rule.selector);
                    })
                    .map((rule) => { return rule.selector; })
            ).toEqual([]);
        });
        expect(cyberpunk.text).not.toMatch(/--bar-pulses|--bar-band|--bar-neon/);
    });
});

describe('the GPU-only effects on active progress bars', () => {
    it('animates no bar or track directly, and restricts bar pseudo-element keyframes to transform and opacity', () => {
        BAR_SHEETS.forEach((sheet) => {
            sheet.rules
                .filter((rule) => { return /\.progress/.test(rule.selector) && !/::(before|after)$/.test(rule.selector); })
                .forEach((rule) => {
                    expect(rule.declarations['animation'], rule.selector).toBeUndefined();
                    expect(rule.declarations['animation-name'], rule.selector).toBeUndefined();
                });
        });
        ['bar-wave-flow', 'live-stripes', 'verify-drain', 'scan-sweep', 'bar-pulse', 'bar-pulse-count', 'badge-blink', 'wait-dots'].forEach((name) => {
            expect(keyframesOf(cyberpunk, name), name).toBeUndefined();
        });
        const shimmer = keyframesOf(cyberpunk, 'progress-shimmer');
        const stripes = keyframesOf(cyberpunk, 'progress-stripes');
        expect(shimmer).toBeDefined();
        expect(stripes).toBeDefined();
        expect(shimmer?.body).toContain('transform');
        expect(shimmer?.body).toContain('opacity');
        expect(shimmer?.body).not.toMatch(/background-position|width|box-shadow|filter|clip-path/);
        expect(stripes?.body).toContain('transform');
        expect(stripes?.body).not.toMatch(/background-position|width|box-shadow|filter|clip-path/);
    });

    it('draws a download that grows with the sliding Cloudflare gradient on ::before and keeps shimmer for verify', () => {
        expect(styleOf(cyberpunk, PLAIN_BAR)).toEqual({ background: 'linear-gradient(90deg, var(--cyan), var(--magenta) 50%, var(--cyan))', 'background-size': '100% 100%' });
        const plainSelector = ".progress:where(:not([class*='progress--']):not(.reader__progress):not(.reader__zone-bar)) .progress__bar";
        expect(styleOf(cyberpunk, plainSelector)).toEqual({ background: 'transparent' });
        expect(styleOf(cyberpunk, `${plainSelector}::before`)).toMatchObject({
            '--bar-stripe-shift': '160px',
            '--bar-stripe-duration': '1.4s',
            background: 'linear-gradient(90deg, var(--cyan), var(--magenta) 35%, color-mix(in srgb, var(--magenta) 80%, white) 50%, var(--magenta) 65%, var(--cyan))',
            'background-size': '160px 100%'
        });
        expect(styleOf(cyberpunk, '.progress--verify .progress__bar::after')).toMatchObject({
            content: "''",
            position: 'absolute',
            inset: '0',
            'pointer-events': 'none',
            animation: 'progress-shimmer 2s ease-in-out infinite'
        });
    });

    it('slides live, waiting, processing, saving, merging, cloudflare and plain patterns on a ::before layer using transform', () => {
        const indeterminate = ':is(.progress--live, .progress--waiting, .progress--processing, .progress--saving, .progress--merging, .progress--cloudflare)';
        const plainBefore = ".progress:where(:not([class*='progress--']):not(.reader__progress):not(.reader__zone-bar)) .progress__bar::before";
        expect(styleOf(cyberpunk, `${indeterminate} .progress__bar`)).toEqual({ width: '100%', background: 'transparent' });
        expect(styleOf(cyberpunk, `${indeterminate} .progress__bar::before`)).toEqual({
            content: "''",
            position: 'absolute',
            top: '0',
            bottom: '0',
            left: '0',
            width: 'calc(100% + var(--bar-stripe-shift))',
            'pointer-events': 'none',
            animation: 'progress-stripes var(--bar-stripe-duration, 1s) linear infinite'
        });
        expect(styleOf(cyberpunk, plainBefore)).toMatchObject({
            content: "''",
            position: 'absolute',
            top: '0',
            bottom: '0',
            left: '0',
            width: 'calc(100% + var(--bar-stripe-shift))',
            'pointer-events': 'none',
            animation: 'progress-stripes var(--bar-stripe-duration, 1s) linear infinite'
        });
        expect(styleOf(cyberpunk, '.progress--live .progress__bar::before')).toMatchObject({
            '--bar-stripe-shift': '28.2843px',
            '--bar-stripe-duration': '0.9s',
            background: 'repeating-linear-gradient(45deg, var(--red) 0 10px, var(--magenta) 10px 20px)'
        });
        expect(styleOf(cyberpunk, '.progress--cloudflare .progress__bar')).toEqual({ opacity: '1' });
        expect(styleOf(cyberpunk, '.progress--cloudflare .progress__bar::before')).toMatchObject({
            '--bar-stripe-shift': '160px',
            '--bar-stripe-duration': '1.4s',
            background: 'linear-gradient(90deg, var(--cyan), var(--magenta) 35%, color-mix(in srgb, var(--magenta) 80%, white) 50%, var(--magenta) 65%, var(--cyan))',
            'background-size': '160px 100%'
        });
        expect(styleOf(cyberpunk, '.progress--waiting .progress__bar::before')).toMatchObject({
            '--bar-stripe-shift': '24px',
            '--bar-stripe-duration': '1.4s',
            background: 'repeating-linear-gradient(90deg, var(--magenta) 0 4px, transparent 4px 12px)'
        });
        ['processing', 'saving', 'merging'].forEach((kind) => {
            const style = styleOf(cyberpunk, `.progress--${kind} .progress__bar::before`);
            expect(style['--bar-stripe-shift'], kind).toBe('28px');
            expect(style['--bar-stripe-duration'], kind).toBe('1s');
            expect(style['background'], kind).toMatch(/^repeating-linear-gradient\(90deg, var\(--(magenta|cyan|green)\) 0 /);
        });
        expect(styleOf(cyberpunk, '.progress--waiting .progress__bar')['opacity']).toBe('0.9');
    });

    it('keeps done, error, paused, cancelled and paused or hidden player bars still with no shimmer or sliding motion', () => {
        expect(styleOf(cyberpunk, ":is(.job--done, .job--error, .job--paused, .job--cancelled, .download-hero--done, .player__controls[data-playing='false'], .player__controls[data-hidden='true']) .progress .progress__bar::after")).toEqual({
            content: 'none',
            animation: 'none'
        });
        expect(styleOf(cyberpunk, ':is(.job--done, .job--error, .download-hero--done) .progress .progress__bar::before')).toEqual({
            content: 'none',
            animation: 'none'
        });
        expect(styleOf(cyberpunk, ':is(.job--paused, .job--cancelled) .progress .progress__bar::before')).toEqual({
            animation: 'none'
        });
        expect(styleOf(cyberpunk, ":is(.player__controls[data-playing='false'], .player__controls[data-hidden='true']) .progress .progress__bar::before")).toEqual({
            'animation-play-state': 'paused'
        });
        expect(styleOf(cyberpunk, '.job--done .progress .progress__bar')).toEqual({ background: 'var(--green)' });
        expect(styleOf(cyberpunk, '.job--error .progress .progress__bar')).toEqual({ background: 'var(--red)' });
    });

    it('moves no bar by a transition of its width, which would lay it out at every frame', () => {
        expect(styleOf(cyberpunk, '.progress__bar')).toEqual({ height: '100%', background: 'repeating-linear-gradient(45deg, var(--cyan) 0 8px, var(--magenta) 8px 16px)' });
        expect(styleOf(cyberpunk, '.progress__bar--smooth')).toEqual({});
        expect(styleOf(cyberpunk, '.progress--verify .progress__bar')).toEqual({ background: 'var(--yellow)', '--bar-glow': 'var(--yellow)' });
    });

    it('stops progress bar animations when reduced motion is preferred, while keeping the player spinner turning', () => {
        const reducedRules = cyberpunk.rules.filter((rule) => {
            return rule.media?.includes(REDUCED_MOTION) === true;
        });
        expect(reducedRules).toEqual([
            { selector: '.progress .progress__bar::before', declarations: { animation: 'none' }, media: '@media (prefers-reduced-motion: reduce)' },
            { selector: '.progress .progress__bar::after', declarations: { content: 'none', animation: 'none' }, media: '@media (prefers-reduced-motion: reduce)' }
        ]);
        [themes, responsive, consoleLayer].forEach((sheet) => {
            expect(sheet.text).not.toContain('prefers-reduced-motion');
        });
        expect(styleOf(cyberpunk, '.player__spinner')['animation']).toBe('player-spin 0.9s linear infinite');
    });
});

describe('the timeline and the volume of the player', () => {
    it('glow like neon, in every theme', () => {
        const layers = layersOf(styleOf(cyberpunk, '.player__range')['box-shadow']);
        expect(layers).toEqual(['0 0 3px var(--cyan)', '0 0 10px var(--cyan)', '0 0 20px color-mix(in srgb, var(--cyan) 60%, transparent)']);
    });

    it('has no rule of its own for the look of the timeline: its frame, glow and wave are the ones of the bar of a download', () => {
        const rules = cyberpunk.rules.filter((rule) => { return rule.selector.includes('.player__seek') || rule.selector.includes('.player__timeline') || rule.selector.includes('.player__wave'); });
        expect(rules.map((rule) => { return rule.selector; })).toEqual(['.player__timeline', '.player__timeline .player__seek']);
        expect(cyberpunk.text).not.toContain('--wave-phase');
        expect(cyberpunk.text).not.toContain('player-wave-phase');
        expect(cyberpunk.text).not.toContain('player-wave-glow-filter');
    });

    it('lays the box of the timeline out as the bar that grows and fills the row, with the slider over it', () => {
        expect(styleOf(cyberpunk, '.player__timeline')).toEqual({ position: 'relative', flex: '1', 'min-width': '80px' });
    });

    it('lets the watched part follow the video with no transition of its width behind it', () => {
        expect(styleOf(cyberpunk, '.player__timeline .progress__bar')).toEqual({});
        expect(styleOf(cyberpunk, '.progress__bar').transition).toBeUndefined();
    });

    it('makes the slider transparent, without frame or glow, as big as the box, so only its thumb is seen over the bar', () => {
        expect(styleOf(cyberpunk, '.player__timeline .player__seek')).toEqual({
            position: 'absolute',
            inset: '0',
            width: '100%',
            height: '100%',
            background: 'transparent',
            border: '0',
            'box-shadow': 'none'
        });
    });

    it('uses the still bar of a download for the timeline, in every state of the video', () => {
        const wave = styleOf(cyberpunk, ".progress:not([class*='progress--']) .progress__bar");
        expect(wave['animation']).toBeUndefined();
        expect(wave['background-size']).toBe('100% 100%');
        expect(styleOf(cyberpunk, '.progress')).toEqual({ height: '14px', background: 'var(--input-bg)', border: '1px solid var(--line)', overflow: 'hidden' });
        expect(cyberpunk.rules.some((rule) => { return rule.media?.includes(REDUCED_MOTION) === true && rule.selector.includes('.player__seek'); })).toBe(false);
    });

    it('does not carry a rule of the timeline in fullscreen: the bar is the one of a download there too', () => {
        expect(cyberpunk.rules.some((rule) => { return rule.selector.includes(':fullscreen') && rule.selector.includes('.player__seek'); })).toBe(false);
        expect(cyberpunk.rules.some((rule) => { return rule.selector.includes(':fullscreen') && rule.selector.includes('.player__timeline'); })).toBe(false);
    });

    it('has the same fullscreen rules in every theme: none of them is for the neon themes only', () => {
        const fullscreenRules = cyberpunk.rules.filter((rule) => { return rule.selector.includes(':fullscreen'); });
        expect(fullscreenRules.length).toBeGreaterThan(6);
        fullscreenRules.forEach((rule) => {
            expect(rule.selector, rule.selector).not.toContain('data-theme');
        });
        expect(cyberpunk.text).not.toMatch(/data-theme-style='neon'\]\s*\.player/);
    });
});

describe('the controls of the player in fullscreen, in every theme', () => {
    it('float over the video with no background and no border, out of the layout, so they take no room', () => {
        expect(styleOf(cyberpunk, '.player__stage:fullscreen .player__controls')).toMatchObject({
            position: 'absolute',
            left: '0',
            right: '0',
            bottom: '0',
            background: 'transparent',
            'border-top': '0'
        });
        expect(styleOf(cyberpunk, '.player__stage:fullscreen')['position']).toBe('relative');
    });

    it('make the buttons and the selects glow with the neon of the theme', () => {
        expect(styleOf(cyberpunk, '.player__stage:fullscreen .player__button')).toMatchObject({
            'border-color': 'var(--cyan)',
            color: 'var(--cyan)',
            'box-shadow': '0 0 6px color-mix(in srgb, var(--cyan) 45%, transparent)'
        });
        expect(styleOf(cyberpunk, '.player__stage:fullscreen .player__select')).toMatchObject({ background: 'transparent', 'border-color': 'var(--cyan)' });
    });

    it('go away when the mouse stands still: they leave the layout, fade out and let the mouse through', () => {
        expect(styleOf(cyberpunk, ".player__controls[data-hidden='true']")).toEqual({
            position: 'absolute',
            left: '0',
            right: '0',
            bottom: '0',
            opacity: '0',
            'pointer-events': 'none'
        });
        expect(styleOf(cyberpunk, '.player__controls')['transition']).toBe('opacity 0.25s ease');
        expect(styleOf(cyberpunk, ".player__stage:has(.player__controls[data-hidden='true']) .player__video")['cursor']).toBe('none');
    });
});
