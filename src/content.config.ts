import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

/**
 * 文章集合（多语言路由）。
 *
 * - `src/content/articles/zh/<slug>.md`：中文原文，唯一的“文章记录”
 *   （日期、排序、草稿判定、背景地形、归档统计都以它为准）。
 * - `src/content/articles/en/<slug>.md`：英文译文，可选；按同名文件与中文配对。
 *   必填 title / description / tags / dir1 / dir2（英文）；pubDate / updatedDate /
 *   heroImage / draft 可省略，省略时继承中文文件。
 *
 * 英文文件的 `tags` 必须与中文文件等长且按顺序一一对应；`dir1` / `dir2` 有/无需一致。
 * 成对校验与全站标签/分类对照在 `src/lib/contentLocale.ts` 中完成，冲突时构建报错。
 */
const articleShared = {
  description: z.string(),
  pubDate: z.coerce.date(),
  updatedDate: z.coerce.date().optional(),
  heroImage: z.string().optional(),
  /** 一级目录 / 分类 */
  dir1: z.string().optional(),
  /** 二级目录 / 分类 */
  dir2: z.string().optional(),
};

const articles = defineCollection({
  loader: glob({ base: './src/content/articles/zh', pattern: '**/*.{md,mdx}' }),
  schema: z.object({
    ...articleShared,
    title: z.string(),
    tags: z.array(z.string()).default([]),
    draft: z.boolean().default(false),
  }),
});

const articlesEn = defineCollection({
  loader: glob({ base: './src/content/articles/en', pattern: '**/*.{md,mdx}' }),
  schema: z.object({
    description: articleShared.description,
    pubDate: z.coerce.date().optional(),
    updatedDate: z.coerce.date().optional(),
    heroImage: z.string().optional(),
    dir1: z.string().optional(),
    dir2: z.string().optional(),
    draft: z.boolean().optional(),
    title: z.string(),
    tags: z.array(z.string()).default([]),
  }),
});

/**
 * 关于页正文集合。
 *
 * `src/content/about/zh.md` 与 `en.md` 分别存放 `/about/` 与 `/en/about/` 的正文，
 * 用普通 Markdown 书写（可写多个 `##` 标题，页面会自动编号并生成右侧导航）。
 */
const about = defineCollection({
  loader: glob({ base: './src/content/about', pattern: '*.md' }),
  schema: z.object({}),
});

export const collections = { articles, articlesEn, about };
