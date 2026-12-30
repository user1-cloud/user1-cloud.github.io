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
    href: 'https://blog.s3loy.top/',
    labelSide: 1,
  },
  {
    id: 'emmm',
    u: 0.565,
    v: 0.42,
    nameZh: 'emmm',
    nameEn: 'emmm',
    introZh: '记录想法，分享发现，也留下痕迹。',
    introEn: 'Recording thoughts, sharing discoveries, and leaving a trace.',
    href: 'https://blog.zzemy.top/',
    labelSide: 1,
  },
  {
    id: 'mint',
    u: 0.43,
    v: 0.585,
    nameZh: "Mint's Blog",
    nameEn: "Mint's Blog",
    introZh: '记录学习，慢慢走向更好。关于 Unity、C++、计算机基础与 AI 工具实践。',
    introEn: 'Notes on learning, Unity, C++, CS fundamentals and AI tooling.',
    href: 'https://mint-hans.github.io/',
    labelSide: -1,
  },
  {
    id: 'sean',
    u: 0.52,
    v: 0.61,
    nameZh: 'SeanDictionary',
    nameEn: 'SeanDictionary',
    introZh: 'SeanDictionary 的博客小站，记录 CTF、Crypto、网络与 Linux 折腾笔记。',
    introEn: "SeanDictionary's blog — notes on CTF, crypto, networking and Linux tinkering.",
    href: 'https://seandictionary.top/',
    labelSide: 1,
  },
  {
    id: 'william',
    u: 0.4,
    v: 0.5,
    nameZh: "William Wei's Blog",
    nameEn: "William Wei's Blog",
    introZh: 'Everything will be well. Hopefully. 记录技术、学习、生活与音游的个人博客。',
    introEn: 'Everything will be well. Hopefully. Notes on tech, learning, life and rhythm games.',
    href: 'https://williamwei.top/',
    labelSide: 1,
  },
];