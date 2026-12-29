/**
 * 台站档案：关于页的站长自述与抬头。
 *
 * 文案不写进 i18n 字典（它属于内容而非界面文案），中英各一份；
 * 观测参数与接收频段则由文章集合在构建时自动汇总，不在这里手填。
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
  /** 站志正文，段落一一对应 */
  log: {
    zh: string[];
    en: string[];
  };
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
  /** 外部链接；与 copy 二选一 */
  href?: string;
  /** 点击后复制的号码；与 href 二选一 */
  copy?: string;
}

export const STATION: StationProfile = {
  name: '静态空洞',
  nameEn: 'STATIC VOID',
  tagline: '一座只有一位值守人的观测站：收整段静默，也收那些值得反复回听的信号。',
  taglineEn:
    'A one-keeper observatory that listens to long silences and the signals worth replaying.',
  /** Public GitHub repository that hosts this site (also the sidebar repo button). */
  repository: 'https://github.com/user1-cloud/user1-cloud.github.io',
  log: {
    zh: [
      '「静态空洞的观测站」由静态空洞一人值守。天线架在一组虚构的坐标上，白天收噪声，夜里收安静，把没算完的题、焊到一半的板和写崩过的页面，一并记进观测日志。',
      '这里不追热点，只留那些值得反复观测的东西：物理与电子里的推导、实验台上的波形，以及前端工程里的取舍。每一条记录都会按文本起伏换算成一张信号地形，收进归档，等下一次回听。',
      '台站常驻静默，偶尔在线。所有读数都随新的记录自动更新，站长只负责值守和记录。',
    ],
    en: [
      'Static Void Observatory is kept by one person, Static Void. The dish stands on a set of invented coordinates: noise by day, quiet by night, and everything half-solved — a problem set, a half-soldered board, a page that once broke — goes into the log.',
      'No hot takes here, only things worth observing twice: derivations from physics and electronics, waveforms from the bench, and trade-offs from front-end work. Every record is turned into a signal terrain computed from its own text, filed in the archive and kept for the next listen.',
      'The station is mostly silent and occasionally online. Every reading below updates itself as new records arrive; the keeper only watches and writes them down.',
    ],
  },
  channels: [
    {
      id: 'bilibili',
      icon: 'bilibili',
      label: '哔哩哔哩',
      href: 'https://space.bilibili.com/1454195719',
    },
    {
      id: 'github',
      icon: 'github',
      label: 'GitHub',
      href: 'https://github.com/user1-cloud',
    },
    {
      id: 'qq',
      icon: 'qq',
      label: 'QQ',
      copy: '2931139019',
    },
  ],
};
