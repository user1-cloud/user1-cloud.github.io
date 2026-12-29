/**
 * demo.ts — localised demo content for the ShowcasePanel (not UI chrome, so it
 * lives here instead of in the i18n dictionary). Thumbnails are honest
 * placeholders: each one only carries a deterministic `seed` for its neutral
 * grey tone until a real `src` is supplied.
 */

import type { Locale } from '@/i18n/types';

export interface DemoThumb {
  id: string;
  seed: number;
  /** Real, meaningful title — used as visible label and aria-label (never lorem ipsum). */
  title: string;
  /** Optional real artwork; when omitted the tile renders its placeholder tone. */
  src?: string;
}

export interface DemoCard {
  id: string;
  variant: 'wide' | 'tall';
  eyebrow: string;
  title: string;
  href: string;
  thumbs: DemoThumb[];
}

export interface DemoLinkRow {
  id: string;
  label: string;
  href: string;
  thumbs: DemoThumb[];
}

export interface DemoPanel {
  title: string;
  cards: DemoCard[];
  stripC: DemoThumb[];
  stripD: DemoThumb[];
  links: DemoLinkRow[];
}

/* Shared seeds (identical placeholder tones in both locales) */
const SEEDS = {
  left: [101, 219, 337],
  leftWide: [455],
  right: [512, 640],
  stripC: [721, 833, 941, 1053, 1169],
  stripD: [1277, 1389, 1493, 1601],
  linkA: [1717, 1823],
  linkB: [1931, 2053],
} as const;

type SeedKey = keyof typeof SEEDS;

function thumb(key: SeedKey, index: number, title: string, extra: Partial<DemoThumb> = {}): DemoThumb {
  const seed = SEEDS[key][index] ?? 0;
  return {
    id: `${key}-${index}`,
    seed,
    title,
    ...extra,
  };
}

const zhPanel: DemoPanel = {
  title: '观测样本',
  cards: [
    {
      id: 'card-left',
      variant: 'wide',
      eyebrow: '野外观测',
      title: '描摹空洞',
      href: '#showcase',
      thumbs: [
        thumb('left', 0, '空洞北缘'),
        thumb('left', 1, '北缘阶地'),
        thumb('left', 2, '采样点 07'),
        thumb('leftWide', 0, '野外观测长卷'),
      ],
    },
    {
      id: 'card-right',
      variant: 'tall',
      eyebrow: '夜间信号',
      title: '静默频段',
      href: '#showcase',
      thumbs: [thumb('right', 0, '长波背景'), thumb('right', 1, '短波噪声')],
    },
  ],
  stripC: [
    thumb('stripC', 0, '潮间带'),
    thumb('stripC', 1, '深场切片'),
    thumb('stripC', 2, '沉积剖面'),
    thumb('stripC', 3, '砾石带'),
    thumb('stripC', 4, '暗场'),
  ],
  stripD: [
    thumb('stripD', 0, '断崖面'),
    thumb('stripD', 1, '阶地回声'),
    thumb('stripD', 2, '横向剖面'),
    thumb('stripD', 3, '谷地'),
  ],
  links: [
    {
      id: 'link-a',
      label: '观测档案',
      href: '#showcase',
      thumbs: [thumb('linkA', 0, '索引 A'), thumb('linkA', 1, '索引 B')],
    },
    {
      id: 'link-b',
      label: '信号采样',
      href: '#showcase',
      thumbs: [thumb('linkB', 0, '采样 1'), thumb('linkB', 1, '采样 2')],
    },
  ],
};

const enPanel: DemoPanel = {
  title: 'SHOWCASE',
  cards: [
    {
      id: 'card-left',
      variant: 'wide',
      eyebrow: 'FIELD NOTES',
      title: 'TRACING THE VOID',
      href: '#showcase',
      thumbs: [
        thumb('left', 0, 'VOID NORTH'),
        thumb('left', 1, 'NORTH TERRACE'),
        thumb('left', 2, 'STATION 07'),
        thumb('leftWide', 0, 'FIELD NOTES SCROLL'),
      ],
    },
    {
      id: 'card-right',
      variant: 'tall',
      eyebrow: 'NIGHT SIGNAL',
      title: 'SILENT BAND',
      href: '#showcase',
      thumbs: [thumb('right', 0, 'LONG WAVE'), thumb('right', 1, 'SHORT NOISE')],
    },
  ],
  stripC: [
    thumb('stripC', 0, 'TIDAL FLAT'),
    thumb('stripC', 1, 'DEEP FIELD'),
    thumb('stripC', 2, 'SEDIMENT'),
    thumb('stripC', 3, 'SHINGLE'),
    thumb('stripC', 4, 'DARK FIELD'),
  ],
  stripD: [
    thumb('stripD', 0, 'SCARP'),
    thumb('stripD', 1, 'TERRACE ECHO'),
    thumb('stripD', 2, 'CROSS SECTION'),
    thumb('stripD', 3, 'VALLEY'),
  ],
  links: [
    {
      id: 'link-a',
      label: 'OBSERVATION ARCHIVE',
      href: '#showcase',
      thumbs: [thumb('linkA', 0, 'INDEX A'), thumb('linkA', 1, 'INDEX B')],
    },
    {
      id: 'link-b',
      label: 'SIGNAL SAMPLING',
      href: '#showcase',
      thumbs: [thumb('linkB', 0, 'SAMPLE 1'), thumb('linkB', 1, 'SAMPLE 2')],
    },
  ],
};

const panels: Record<Locale, DemoPanel> = { zh: zhPanel, en: enPanel };

export function getPanelCopy(locale: Locale): DemoPanel {
  return panels[locale] ?? zhPanel;
}

/** Hero coordinate readouts — numbers are never translated, only the prefixes are. */
export const SITE_COORDS = [
  { id: 'lat', value: '46°12′N' },
  { id: 'lon', value: '122°08′E' },
  { id: 'elev', value: '240 m' },
] as const;
