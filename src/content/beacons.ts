/**
 * Beacon entries — content for the `/beacon/` page (station survey array).
 *
 * Only real off-site websites get a beacon. The links mirror the friend-link
 * list in `E:\qianhouduan\网页\1\project-blog\src\pages\friends.astro`.
 *
 * `u` / `v` are normalized coordinates inside the survey map (0..1). The 3D
 * field module reads them to seat each wireframe pylon on the contour terrain;
 * the page reads the same entries for the labels, the intro cards, the right
 * rail and the jump links.
 */

export interface BeaconEntry {
  id: string;
  /** Normalized field position, 0..1 (u left→right, v near→far). */
  u: number;
  v: number;
  nameZh: string;
  nameEn: string;
  introZh: string;
  introEn: string;
  href: string;
  /** Preferred side for the callout label: -1 left, 1 right. */
  labelSide: -1 | 1;
}

export const BEACONS: readonly BeaconEntry[] = [
  {
    id: 'manbo',
    u: 0.425,
    v: 0.452,
    nameZh: "曼波's Blog",
    nameEn: "Manbo's Blog",
    introZh: '记录 C++、编程工具与 AI 的独立博客，把折腾过的技术沉淀成清晰易读的笔记。',
    introEn: 'An independent blog on C++, dev tools and AI — tinkering distilled into clear, readable notes.',
    href: 'https://blog.maxqian.cn/',
    labelSide: -1,
  },
  {
    id: 's3loy',
    u: 0.59,
    v: 0.555,
    nameZh: "s3loy's blog",
    nameEn: "s3loy's blog",
    introZh: 's3loy 的个人博客，从旧站友链里留下的一处站外坐标。',
    introEn: "s3loy's personal blog — an off-site coordinate carried over from the old blogroll.",
    href: 'https://blog.s3loy.tech/',
    labelSide: 1,
  },
];