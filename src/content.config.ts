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

export const collections = { articles };
