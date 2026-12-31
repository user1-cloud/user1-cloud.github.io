import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

/**
 * 文章集合。
 *
 * 属性沿用既有写作习惯：title / description / pubDate / updatedDate /
 * heroImage / dir1 / dir2 / tags；另外为本站双语界面加两个可选字段
 * titleEn / descriptionEn（缺失时回退到中文字段）。
 *
 * 文章文件放在 `src/content/articles/`，文件名即 URL slug
 * （例：`tracing-the-void.md` → `/articles/tracing-the-void/`）。
 * heroImage 写 `/public` 下的路径（或外链），留空则使用文章自身生成的信号地形。
 */
const articles = defineCollection({
  loader: glob({ base: './src/content/articles', pattern: '**/*.{md,mdx}' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    pubDate: z.coerce.date(),
    updatedDate: z.coerce.date().optional(),
    heroImage: z.string().optional(),
    /** 一级目录 / 分类 */
    dir1: z.string().optional(),
    /** 二级目录 / 分类 */
    dir2: z.string().optional(),
    tags: z.array(z.string()).default([]),
    titleEn: z.string().optional(),
    descriptionEn: z.string().optional(),
    draft: z.boolean().default(false),
  }),
});

/**
 * 关于页正文集合。
 *
 * `src/content/about/zh.md` 与 `en.md` 分别存放关于页「观测参数」以上的正文，
 * 用普通 Markdown 书写（可写多个 `##` 标题，页面会自动编号并生成右侧导航）。
 * 两种语言按标题顺序一一对应，`##` 标题数量需保持一致。
 */
const about = defineCollection({
  loader: glob({ base: './src/content/about', pattern: '*.md' }),
  schema: z.object({}),
});

export const collections = { articles, about };
