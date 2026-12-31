/**
 * 台站档案：关于页的站长抬头与站外信道。
 *
 * 站志正文（关于页「观测参数」以上的部分）已迁到 Markdown 内容集合
 * `src/content/about/zh.md` 与 `en.md`，可写多个 `##` 标题。
 * 观测参数与接收频段由文章集合在构建时自动汇总，不在这里手填。
 */

import type { BrandIconName } from '@/components/ui/icons';

export interface StationProfile {
  /** 站长名（中文界面） */
  name: string;
  /** 站长名（英文界面） */
  nameEn: string;
  /** 抬头一句定位语 */
  tagline: string;
  taglineEn: string;
  /** 公开的站点仓库地址 */
  repository: string;
  /**
   * 站外信道：只显示图标，名称仅用于无障碍标签。
   * 账号与链接集中写在这里，页面模板不写死任何地址。
   */
  channels: StationChannel[];
}

export interface StationChannel {
  id: string;
  icon: BrandIconName;
  /** 无障碍名称 / 悬停提示 */
  label: string;
  /** 无障碍名称 / 悬停提示（英文界面） */
  labelEn: string;
  /** 外部链接；与 copy 二选一 */
  href?: string;
  /** 点击后复制的号码；与 href 二选一 */
  copy?: string;
}

export const STATION: StationProfile = {
  name: '静态空洞',
  /** 中文名「静态空洞」的英文暂用译名（非正式定名） */
  nameEn: 'Static Void',
  tagline: '一座只有一位值守人的观测站：收整段静默，也收那些值得反复回听的信号。',
  taglineEn:
    'A one-keeper observatory that listens to long silences and the signals worth replaying.',
  /** Public GitHub repository that hosts this site (also the sidebar repo button). */
  repository: 'https://github.com/user1-cloud/user1-cloud.github.io',
  channels: [
    {
      id: 'bilibili',
      icon: 'bilibili',
      label: '哔哩哔哩',
      labelEn: 'Bilibili',
      href: 'https://space.bilibili.com/1454195719',
    },
    {
      id: 'github',
      icon: 'github',
      label: 'GitHub',
      labelEn: 'GitHub',
      href: 'https://github.com/user1-cloud',
    },
    {
      id: 'qq',
      icon: 'qq',
      label: 'QQ',
      labelEn: 'QQ',
      copy: '2931139019',
    },
  ],
};
